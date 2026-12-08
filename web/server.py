#!/usr/bin/env python3
"""Local HTTP server for the corru Web UI."""

from __future__ import annotations

import argparse
from array import array
from email.parser import BytesParser
from email.policy import default as email_policy
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable
from urllib.parse import unquote, urlparse
import uuid

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
PRESETS_PATH = REPO_ROOT / "presets" / "presets.json"
CORRU_CLI = REPO_ROOT / "corru"
SAMPLES_DIR = REPO_ROOT / "samples"
UPLOADS_DIR = SAMPLES_DIR / "uploads"
UI_OUTPUTS_DIR = SAMPLES_DIR / "ui_outputs"
PROJECTS_DIR = REPO_ROOT / "projects"
AUTOSAVE_DIR = PROJECTS_DIR / ".autosave"
SID_RE = re.compile(r"^[a-f0-9]{16,32}$")
WORK_DIR = REPO_ROOT / "work"
BASELINE_DIR = WORK_DIR / "baseline"
JOBS_WORK_DIR = WORK_DIR / "jobs"
SYSTEM_FFMPEG = Path("/usr/bin/ffmpeg")
SYSTEM_FFPROBE = Path("/usr/bin/ffprobe")

ELF_MODES = [
    "none",
    "quant-skew",
    "zigzag-swap",
    "float-drift",
    "rodata-nudge",
    "raw-rodata",
    "text-nudge",
    "simd-warp",
    "all",
]

TARGET_LIBS = [
    "libswscale.so.9",
    "libswresample.so.6",
    "libavcodec.so.62",
    "libx264.so.165",
]


def _resolve_target_libs(requested: list[str] | None = None) -> list[str]:
    """Resolve library names against work/baseline/*.so* on the host machine."""
    tools_dir = str(REPO_ROOT / "tools")
    if tools_dir not in sys.path:
        sys.path.insert(0, tools_dir)
    import elf_lab  # type: ignore[import-not-found]

    available = elf_lab.discover_baseline_libs()
    target = requested if requested is not None else TARGET_LIBS
    if not available:
        return list(target)
    return elf_lab._resolve_lib_names(target, available)

HOOK_FIELDS = [
    "chroma_shift",
    "luma_quant",
    "color_matrix",
    "slice_jitter",
    "temporal_echo",
    "bitplane_rot",
    "block_scramble",
    "scanline_tear",
    "frame_chaos",
    "header_pts",
    "header_meta",
    "audio_drift",
    "audio_crush",
    "audio_stutter",
    "audio_feedback",
    "audio_fold",
    "audio_stereo",
    "audio_pitch",
    "packet_nibble",
    "chroma_swap",
    "feedback_trail",
    "edge_ring",
    "pixel_melt",
    "interlace_hell",
    "audio_robot",
    "audio_reverse",
    "audio_clip",
    "demux_rot",
    "decode_skip",
    "nal_smash",
    "ref_desync",
    "bitstream_chop",
    "mem_poison",
    "datamosh",
]

VIDEO_EXTS = {".mp4", ".mkv", ".webm", ".mov", ".avi"}
AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"}
MEDIA_EXTS = VIDEO_EXTS | AUDIO_EXTS
INIT_LOCK = threading.Lock()
JOBS_LOCK = threading.Lock()
JOBS: dict[str, dict[str, Any]] = {}
MAX_JOBS = 50
_INPUT_DURATION_CACHE: dict[tuple[str, int, int], float | None] = {}
_FFMPEG_TIME_RE = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")


def _prune_jobs_locked() -> None:
    """Prune oldest finished jobs when JOBS exceeds MAX_JOBS. Caller must hold JOBS_LOCK."""
    if len(JOBS) <= MAX_JOBS:
        return
    finished = [
        (jid, job.get("created_at", 0.0))
        for jid, job in JOBS.items()
        if job.get("status") in ("done", "error")
    ]
    finished.sort(key=lambda item: item[1])
    for jid, _ in finished:
        if len(JOBS) <= MAX_JOBS:
            break
        JOBS.pop(jid, None)


def _update_job(job_id: str, **fields: Any) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if job is not None:
            job.update(fields)


def _run_ffmpeg_streaming(
    cmd: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    timeout: float = 120.0,
    expected_duration: float | None = None,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[int, str]:
    """Run an ffmpeg/corru command and stream stderr/stdout for time=HH:MM:SS.xx progress."""
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    assert proc.stdout is not None
    fd = proc.stdout.fileno()
    collected: list[str] = []
    buf = ""
    deadline = time.monotonic() + timeout

    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                proc.kill()
                proc.wait()
                raise subprocess.TimeoutExpired(cmd, timeout, output="".join(collected))

            ready, _, _ = select.select([fd], [], [], min(0.25, remaining))
            if not ready:
                if proc.poll() is not None:
                    break
                continue

            chunk = os.read(fd, 4096)
            if not chunk:
                break

            text = chunk.decode("utf-8", errors="replace")
            collected.append(text)
            buf += text.replace("\r", "\n")
            lines = buf.split("\n")
            buf = lines.pop()

            if on_progress is not None and expected_duration and expected_duration > 0.0:
                for line in lines:
                    match = _FFMPEG_TIME_RE.search(line)
                    if match:
                        h, m, s = match.groups()
                        secs = int(h) * 3600 + int(m) * 60 + float(s)
                        frac = min(1.0, max(0.0, secs / expected_duration))
                        on_progress(frac)
    finally:
        proc.stdout.close()

    returncode = proc.wait()
    if on_progress is not None and expected_duration and expected_duration > 0.0 and buf:
        match = _FFMPEG_TIME_RE.search(buf)
        if match:
            h, m, s = match.groups()
            secs = int(h) * 3600 + int(m) * 60 + float(s)
            frac = min(1.0, max(0.0, secs / expected_duration))
            on_progress(frac)

    return returncode, "".join(collected)


def _serialize_flat_hooks(seg_hooks: dict[str, Any]) -> str:
    kvs: list[str] = []
    intensity_val = seg_hooks.get("intensity", seg_hooks.get("CORRU_INTENSITY"))
    if intensity_val is not None:
        kvs.append(f"intensity={float(intensity_val)}")
    for field in HOOK_FIELDS:
        val = seg_hooks.get(field, seg_hooks.get(f"CORRU_{field.upper()}"))
        if val is not None and float(val) > 0.0:
            kvs.append(f"{field}={float(val)}")
    return ",".join(kvs) if kvs else "none"


def _serialize_ramp_hooks(hooks_a: dict[str, Any], hooks_b: dict[str, Any]) -> str:
    kvs: list[str] = []
    int_a = hooks_a.get("intensity", hooks_a.get("CORRU_INTENSITY"))
    int_b = hooks_b.get("intensity", hooks_b.get("CORRU_INTENSITY"))
    if int_a is not None or int_b is not None:
        va = float(int_a if int_a is not None else 1.0)
        vb = float(int_b if int_b is not None else 1.0)
        if abs(va - vb) < 1e-4:
            kvs.append(f"intensity={va:g}")
        else:
            kvs.append(f"intensity={va:g}~{vb:g}")
    for field in HOOK_FIELDS:
        raw_a = hooks_a.get(field, hooks_a.get(f"CORRU_{field.upper()}"))
        raw_b = hooks_b.get(field, hooks_b.get(f"CORRU_{field.upper()}"))
        va = float(raw_a) if raw_a is not None else 0.0
        vb = float(raw_b) if raw_b is not None else 0.0
        if va <= 0.0 and vb <= 0.0:
            continue
        if abs(va - vb) < 1e-4:
            kvs.append(f"{field}={va:g}")
        else:
            kvs.append(f"{field}={va:g}~{vb:g}")
    return ",".join(kvs) if kvs else "none"


def _apply_ease(u: float, ease: str) -> float:
    u = max(0.0, min(1.0, float(u)))
    if ease == "ease_in":
        return u * u
    if ease == "ease_out":
        return 1.0 - (1.0 - u) * (1.0 - u)
    if ease == "hold":
        return 1.0 if u >= 0.9999 else 0.0
    return u


def _lerp_hooks(hooks_a: dict[str, Any], hooks_b: dict[str, Any], alpha: float) -> dict[str, float]:
    u = max(0.0, min(1.0, float(alpha)))
    int_a = float(hooks_a.get("intensity", hooks_a.get("CORRU_INTENSITY", 1.0)))
    int_b = float(hooks_b.get("intensity", hooks_b.get("CORRU_INTENSITY", 1.0)))
    out: dict[str, float] = {"intensity": int_a + (int_b - int_a) * u}
    for field in HOOK_FIELDS:
        raw_a = hooks_a.get(field, hooks_a.get(f"CORRU_{field.upper()}"))
        raw_b = hooks_b.get(field, hooks_b.get(f"CORRU_{field.upper()}"))
        va = float(raw_a) if raw_a is not None else 0.0
        vb = float(raw_b) if raw_b is not None else 0.0
        val = va + (vb - va) * u
        if val > 0.0:
            out[field] = val
    return out


def _serialize_segments(
    raw_segments: Any,
    global_hooks: dict[str, Any],
    global_keyframes: Any = None,
    total_dur: float = 0.0,
) -> str:
    """Serialize request segments and global keyframes into CORRU_SEGMENTS format."""
    if isinstance(raw_segments, str):
        return raw_segments.strip()
    if raw_segments is None:
        raw_segments = []
    if not isinstance(raw_segments, list):
        raise ValueError("segments must be a list or string")

    if global_keyframes is not None and not isinstance(global_keyframes, list):
        raise ValueError("global_keyframes must be a list")

    raw_kfs: list[tuple[float, dict[str, Any], str]] = []
    for kf in (global_keyframes or []):
        if not isinstance(kf, dict):
            continue
        t_val = max(0.0, float(kf.get("t", 0.0)))
        kf_hooks = kf.get("hooks") if isinstance(kf.get("hooks"), dict) else {}
        ease_val = str(kf.get("ease") or "linear").strip().lower()
        if ease_val not in ("linear", "ease_in", "ease_out", "hold"):
            ease_val = "linear"
        raw_kfs.append((t_val, kf_hooks, ease_val))

    if len(raw_kfs) <= 1 and len(raw_segments) == 0:
        return ""

    explicit_segs: list[tuple[float, float, str]] = []
    for seg in raw_segments:
        if not isinstance(seg, dict):
            raise ValueError("each segment must be an object")
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", 0.0))
        if end <= start:
            raise ValueError(f"segment end ({end}) must be greater than start ({start})")

        mode = str(seg.get("mode", "none")).strip()
        if mode == "none":
            explicit_segs.append((start, end, "none"))
        elif mode == "preset":
            preset_name = str(seg.get("preset") or "").strip()
            if not preset_name:
                raise ValueError("preset segment requires a preset name")
            explicit_segs.append((start, end, f"preset={preset_name}"))
        elif mode in ("sliders", "current", "custom"):
            seg_hooks = seg.get("hooks") if isinstance(seg.get("hooks"), dict) else global_hooks
            fade_in = max(0.0, float(seg.get("fade_in") or 0.0)) if mode == "custom" else 0.0
            fade_out = max(0.0, float(seg.get("fade_out") or 0.0)) if mode == "custom" else 0.0
            seg_len = end - start
            total_fade = fade_in + fade_out
            if total_fade > seg_len:
                scale = seg_len / total_fade
                fade_in *= scale
                fade_out *= scale

            has_active_hooks = any(
                (val := seg_hooks.get(field, seg_hooks.get(f"CORRU_{field.upper()}"))) is not None
                and float(val) > 0.0
                for field in HOOK_FIELDS
            )

            if (fade_in > 1e-4 or fade_out > 1e-4) and has_active_hooks:
                intensity_val = seg_hooks.get("intensity", seg_hooks.get("CORRU_INTENSITY"))
                if intensity_val is None:
                    intensity_val = 1.0
                zero_hooks: dict[str, Any] = {"intensity": intensity_val}
                for field in HOOK_FIELDS:
                    zero_hooks[field] = 0.0

                mid_start = start + fade_in if fade_in > 1e-4 else start
                mid_end = end - fade_out if fade_out > 1e-4 else end

                if fade_in > 1e-4:
                    explicit_segs.append((start, mid_start, _serialize_ramp_hooks(zero_hooks, seg_hooks)))
                if mid_end - mid_start > 1e-4:
                    explicit_segs.append((mid_start, mid_end, _serialize_flat_hooks(seg_hooks)))
                if fade_out > 1e-4:
                    explicit_segs.append((mid_end, end, _serialize_ramp_hooks(seg_hooks, zero_hooks)))
            else:
                explicit_segs.append((start, end, _serialize_flat_hooks(seg_hooks)))
        else:
            raise ValueError(f"unknown segment mode: {mode}")

    if len(raw_kfs) == 0:
        return ";".join(f"{s:g}-{e:g}:{body}" for s, e, body in explicit_segs)

    end_dur = float(total_dur) if total_dur and total_dur > 0.0 else 0.0
    if end_dur <= 0.0:
        end_dur = max([t for t, _, _ in raw_kfs] + [e for _, e, _ in explicit_segs] + [0.0])

    clamped_kfs = sorted(
        ((min(end_dur, max(0.0, t)), h, ez) for t, h, ez in raw_kfs),
        key=lambda item: item[0],
    )
    kfs: list[tuple[float, dict[str, Any], str]] = []
    for t_val, h_val, ez_val in clamped_kfs:
        if kfs and abs(t_val - kfs[-1][0]) <= 1e-4:
            kfs[-1] = (kfs[-1][0], h_val, ez_val)
        else:
            kfs.append((t_val, h_val, ez_val))

    base_spans: list[tuple[float, float, dict[str, Any], dict[str, Any], str]] = []
    if len(kfs) == 1:
        if end_dur > 1e-4:
            base_spans.append((0.0, end_dur, kfs[0][1], kfs[0][1], "linear"))
    else:
        if kfs[0][0] > 1e-4:
            base_spans.append((0.0, kfs[0][0], kfs[0][1], kfs[0][1], "linear"))
        for idx in range(len(kfs) - 1):
            t_a, hooks_a, ease_a = kfs[idx]
            t_b, hooks_b, _ = kfs[idx + 1]
            if t_b > t_a + 1e-4:
                base_spans.append((t_a, t_b, hooks_a, hooks_b, ease_a))
        if kfs[-1][0] < end_dur - 1e-4:
            base_spans.append((kfs[-1][0], end_dur, kfs[-1][1], kfs[-1][1], "linear"))

    for seg_s, seg_e, _ in explicit_segs:
        next_spans: list[tuple[float, float, dict[str, Any], dict[str, Any], str]] = []
        for a, b, ha, hb, ez in base_spans:
            if seg_e <= a + 1e-4 or seg_s >= b - 1e-4:
                next_spans.append((a, b, ha, hb, ez))
                continue
            span = b - a
            if a < seg_s - 1e-4:
                u_s = _apply_ease((seg_s - a) / span, ez)
                next_spans.append((a, seg_s, ha, _lerp_hooks(ha, hb, u_s), ez))
            if seg_e < b - 1e-4:
                u_e = _apply_ease((seg_e - a) / span, ez)
                next_spans.append((seg_e, b, _lerp_hooks(ha, hb, u_e), hb, ez))
        base_spans = next_spans

    combined: list[tuple[float, str]] = []
    for a, b, ha, hb, ez in base_spans:
        if b - a > 1e-4:
            body = _serialize_ramp_hooks(ha, hb)
            if body != "none" and ez != "linear":
                body = f"ease={ez},{body}"
            combined.append((a, f"{a:g}-{b:g}:{body}"))
    for s, e, body in explicit_segs:
        combined.append((s, f"{s:g}-{e:g}:{body}"))
    combined.sort(key=lambda item: item[0])
    return ";".join(part for _, part in combined)


def _safe_filename(name: str, default: str = "upload.mp4") -> str:
    base = Path(name).name
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return cleaned or default


def _resolve_under(base_dir: Path, rel_path: str) -> Path | None:
    try:
        candidate = (base_dir / rel_path).resolve()
        base_resolved = base_dir.resolve()
        if candidate == base_resolved or base_resolved in candidate.parents:
            return candidate
    except OSError:
        return None
    return None


def _resolve_sample_path(rel_path: str) -> Path | None:
    cleaned = str(rel_path or "").strip().lstrip("/")
    if not cleaned:
        return None
    if cleaned.startswith("samples/"):
        cleaned = cleaned.removeprefix("samples/")
    return _resolve_under(SAMPLES_DIR, cleaned)


def _ensure_sample_source() -> None:
    SAMPLES_DIR.mkdir(parents=True, exist_ok=True)
    has_mp4 = any(SAMPLES_DIR.glob("*.mp4")) or any(UPLOADS_DIR.glob("*.mp4")) if UPLOADS_DIR.exists() else any(SAMPLES_DIR.glob("*.mp4"))
    if has_mp4:
        return
    source_path = SAMPLES_DIR / "source.mp4"
    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=30:duration=3",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=3",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        "-shortest",
        str(source_path),
    ]
    subprocess.run(cmd, check=True, capture_output=True, timeout=30)


def _probe_media(path: Path) -> dict[str, Any]:
    cmd = [
        str(SYSTEM_FFPROBE),
        "-v",
        "error",
        "-show_entries",
        "format=duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
        "-of",
        "json",
        str(path),
    ]
    res = subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=15)
    return json.loads(res.stdout)


def _sanitize_media_file(
    src_path: Path,
    dst_path: Path,
    job: str | dict[str, Any] | None = None,
    expected_dur: float = 0.0,
    progress_start: float = 0.82,
    progress_end: float = 0.95,
) -> tuple[int, str]:
    """Re-encode media with clean system ffmpeg (no LD_PRELOAD/LD_LIBRARY_PATH) for Discord/browser compatibility."""
    clean_env = os.environ.copy()
    clean_env.pop("LD_PRELOAD", None)
    clean_env.pop("LD_LIBRARY_PATH", None)

    dur = float(expected_dur or 0.0)
    if dur <= 0.0:
        dur = _get_media_duration(src_path) or 0.0

    if dst_path.suffix.lower() == ".webm":
        codec_args = [
            "-c:v",
            "libvpx",
            "-b:v",
            "1200k",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "libopus",
            "-b:a",
            "128k",
            "-ar",
            "48000",
            "-ac",
            "2",
        ]
    else:
        codec_args = [
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-profile:v",
            "high",
            "-level:v",
            "4.1",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
        ]

    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-stats",
        "-stats_period",
        "0.25",
        "-y",
        "-err_detect",
        "ignore_err",
        "-fflags",
        "+genpts",
        "-i",
        str(src_path),
        "-map",
        "0:v:0?",
        "-map",
        "0:a:0?",
        "-vf",
        "fps=30,format=yuv420p,setsar=1",
        *codec_args,
        str(dst_path),
    ]

    def _on_progress(frac: float) -> None:
        if job is None:
            return
        prog = round(progress_start + (progress_end - progress_start) * frac, 4)
        if isinstance(job, str):
            _update_job(job, progress=prog)
        elif isinstance(job, dict):
            jid = job.get("job_id")
            if jid:
                _update_job(str(jid), progress=prog)
            else:
                job["progress"] = prog

    return _run_ffmpeg_streaming(
        cmd,
        cwd=REPO_ROOT,
        env=clean_env,
        timeout=120.0,
        expected_duration=dur,
        on_progress=_on_progress,
    )


def _measure_psnr_ssim(distorted: Path, reference: Path) -> tuple[float | None, float | None]:
    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-i",
        str(distorted),
        "-i",
        str(reference),
        "-lavfi",
        "[0:v][1:v]psnr;[0:v][1:v]ssim",
        "-f",
        "null",
        "-",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if res.returncode != 0:
        return None, None
    psnr_match = re.search(r"PSNR\s+y:[0-9.]+\s+u:[0-9.]+\s+v:[0-9.]+\s+average:([0-9.]+|inf)", res.stderr)
    ssim_match = re.search(r"SSIM\s+Y:[0-9.]+\s+\([^)]+\)\s+U:[0-9.]+\s+\([^)]+\)\s+V:[0-9.]+\s+\([^)]+\)\s+All:([0-9.]+)", res.stderr)
    psnr_val: float | None = None
    if psnr_match:
        raw = psnr_match.group(1)
        psnr_val = None if raw == "inf" else round(float(raw), 3)
    ssim_val = round(float(ssim_match.group(1)), 5) if ssim_match else None
    return psnr_val, ssim_val


def _decode_pcm_s16le(path: Path) -> array:
    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(path),
        "-vn",
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "-ar",
        "48000",
        "-ac",
        "1",
        "pipe:1",
    ]
    res = subprocess.run(cmd, capture_output=True, timeout=30)
    if res.returncode != 0:
        return array("h")
    pcm = array("h")
    usable = len(res.stdout) - (len(res.stdout) % 2)
    pcm.frombytes(res.stdout[:usable])
    return pcm


def _measure_audio_rms(distorted: Path, reference: Path) -> float | None:
    a = _decode_pcm_s16le(distorted)
    b = _decode_pcm_s16le(reference)
    n = min(len(a), len(b))
    if n == 0:
        return None
    sq_sum = 0.0
    for i in range(n):
        diff = a[i] - b[i]
        sq_sum += diff * diff
    rms = math.sqrt(sq_sum / n) / 32768.0
    return round(rms, 6)


def _get_media_duration(path: Path) -> float | None:
    try:
        st = path.stat()
    except OSError:
        return None
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key in _INPUT_DURATION_CACHE:
        return _INPUT_DURATION_CACHE[key]
    dur: float | None = None
    try:
        res = subprocess.run(
            [
                str(SYSTEM_FFPROBE),
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
        raw = res.stdout.strip()
        if raw:
            dur = round(float(raw), 3)
    except (subprocess.SubprocessError, ValueError):
        dur = None
    _INPUT_DURATION_CACHE[key] = dur
    return dur


def _extract_media_info(path: Path) -> tuple[int, int, float, bool, bool]:
    probe = _probe_media(path)
    streams = probe.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    has_video = v_stream is not None
    w = int((v_stream or {}).get("width") or 640)
    h = int((v_stream or {}).get("height") or 360)
    w = max(2, w & ~1)
    h = max(2, h & ~1)
    raw_dur = probe.get("format", {}).get("duration")
    dur = float(raw_dur) if raw_dur is not None else 0.0
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    return w, h, dur, has_video, has_audio


def _concat_mosh_inputs(
    clip_a: Path,
    clip_b: Path,
    out_path: Path,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[float, str | None]:
    w_a, h_a, dur_a, _has_vid_a, has_aud_a = _extract_media_info(clip_a)
    _w_b, _h_b, dur_b, _has_vid_b, has_aud_b = _extract_media_info(clip_b)
    if dur_a <= 0.0 or dur_b <= 0.0:
        raise ValueError("Clip A and Clip B must both have valid non-zero durations")

    v_filter = (
        f"[0:v]scale={w_a}:{h_a}:force_original_aspect_ratio=decrease,"
        f"pad={w_a}:{h_a}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0];"
        f"[1:v]scale={w_a}:{h_a}:force_original_aspect_ratio=decrease,"
        f"pad={w_a}:{h_a}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v1];"
        f"[v0][v1]concat=n=2:v=1:a=0[vout]"
    )
    a0 = (
        "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[a0]"
        if has_aud_a
        else f"anullsrc=r=48000:cl=stereo:d={dur_a:.6f}[a0]"
    )
    a1 = (
        "[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[a1]"
        if has_aud_b
        else f"anullsrc=r=48000:cl=stereo:d={dur_b:.6f}[a1]"
    )
    filter_complex = f"{v_filter};{a0};{a1};[a0][a1]concat=n=2:v=0:a=1[aout]"

    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-stats",
        "-stats_period",
        "0.25",
        "-y",
        "-i",
        str(clip_a),
        "-i",
        str(clip_b),
        "-filter_complex",
        filter_complex,
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "10",
        "-g",
        "9999",
        "-keyint_min",
        "9999",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        str(out_path),
    ]
    returncode, output = _run_ffmpeg_streaming(
        cmd,
        timeout=60.0,
        expected_duration=dur_a + dur_b,
        on_progress=on_progress,
    )
    if returncode != 0 or not out_path.is_file():
        return dur_a, output or f"Pre-concat ffmpeg exited with code {returncode}"
    return dur_a, None


def _concat_sequence_clips(
    parsed_clips: list[dict[str, Any]],
    out_path: Path,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[str | None, str | None]:
    w0 = parsed_clips[0]["width"]
    h0 = parsed_clips[0]["height"]

    cmd: list[str] = [str(SYSTEM_FFMPEG), "-hide_banner", "-stats", "-stats_period", "0.25", "-y"]
    filter_parts: list[str] = []
    concat_inputs: list[str] = []

    for i, c in enumerate(parsed_clips):
        cmd.extend(["-i", str(c["path"])])
        in_s = c["in_sec"]
        out_s = c["out_sec"]
        clip_dur = c["clip_dur"]
        filter_parts.append(
            f"[{i}:v]trim=start={in_s:.6f}:end={out_s:.6f},setpts=PTS-STARTPTS,"
            f"scale={w0}:{h0}:force_original_aspect_ratio=decrease,"
            f"pad={w0}:{h0}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v{i}]"
        )
        if c["has_audio"]:
            filter_parts.append(
                f"[{i}:a]atrim=start={in_s:.6f}:end={out_s:.6f},asetpts=PTS-STARTPTS,"
                f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[a{i}]"
            )
        else:
            filter_parts.append(f"anullsrc=r=48000:cl=stereo:d={clip_dur:.6f}[a{i}]")
        concat_inputs.append(f"[v{i}][a{i}]")

    n = len(parsed_clips)
    filter_parts.append(f"{''.join(concat_inputs)}concat=n={n}:v=1:a=1[vout][aout]")
    filter_complex = ";".join(filter_parts)

    cmd.extend(
        [
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "10",
            "-g",
            "9999",
            "-keyint_min",
            "9999",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(out_path),
        ]
    )
    total_dur = sum(float(c["clip_dur"]) for c in parsed_clips)
    returncode, output = _run_ffmpeg_streaming(
        cmd,
        timeout=120.0,
        expected_duration=total_dur,
        on_progress=on_progress,
    )
    if returncode != 0 or not out_path.is_file():
        return None, output or f"Sequence pre-concat ffmpeg exited with code {returncode}"

    cum_t = 0.0
    cut_specs: list[str] = []
    for idx, c in enumerate(parsed_clips):
        cum_t += c["clip_dur"]
        if c["mosh_after"] and idx < n - 1:
            cut_specs.append(f"{cum_t:.3f}:{c['bloom']:.2f}")
    return (",".join(cut_specs) if cut_specs else None), None


_NLE_BLEND_MODES = frozenset(
    {"normal", "difference", "screen", "multiply", "addition", "overlay", "exclusion"}
)


def _atempo_chain(speed: float) -> str:
    """Build chained FFmpeg atempo filters (each in [0.5, 2.0]) for speed in [0.25, 4.0]."""
    if abs(speed - 1.0) <= 1e-4:
        return ""
    parts: list[str] = []
    s = float(speed)
    while s > 2.0:
        parts.append("atempo=2.0")
        s /= 2.0
    while s < 0.5:
        parts.append("atempo=0.5")
        s *= 2.0
    if abs(s - 1.0) > 1e-4:
        parts.append(f"atempo={s:.6f}")
    return ",".join(parts)


def _build_audio_prep_chain(
    inp_idx: int,
    in_s: float,
    out_s: float,
    reverse: bool,
    speed: float,
    volume: float,
    timeline_start: float = 0.0,
) -> str:
    """Build an FFmpeg audio filter chain for trim, reverse, speed, volume, and delay."""
    chain = (
        f"[{inp_idx}:a]atrim=start={in_s:.6f}:end={out_s:.6f},asetpts=PTS-STARTPTS,"
        f"aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"
    )
    if reverse:
        chain += ",areverse,asetpts=PTS-STARTPTS"
    atempo = _atempo_chain(speed)
    if atempo:
        chain += f",{atempo}"
    if abs(volume - 1.0) > 1e-4:
        chain += f",volume={volume:.6f}"
    if timeline_start > 0.0:
        delay_ms = int(round(timeline_start * 1000.0))
        if delay_ms > 0:
            chain += f",adelay={delay_ms}|{delay_ms}"
    return chain


def _is_nle_fast_path(
    v1: list[dict[str, Any]],
    v2: list[dict[str, Any]],
    a1: list[dict[str, Any]],
    a2: list[dict[str, Any]] | None = None,
    a3: list[dict[str, Any]] | None = None,
    muted_tracks: dict[str, bool] | None = None,
) -> bool:
    """Return True if single unmodified V1 clip can be passed directly to ./corru run."""
    if (
        len(v1) != 1
        or len(v2) != 0
        or len(a1) != 0
        or bool(a2)
        or bool(a3)
        or bool(muted_tracks and any(muted_tracks.values()))
    ):
        return False
    c = v1[0]
    t_start = c.get("timeline_start")
    return (
        (t_start is None or t_start <= 0.02)
        and c.get("has_video", True)
        and c["in_sec"] <= 0.01
        and c["out_sec"] >= c["dur"] - 0.01
        and abs(c["speed"] - 1.0) <= 1e-4
        and not c["reverse"]
        and c["repeat"] == 1
        and not c["pingpong"]
        and not c["flip_h"]
        and not c["flip_v"]
        and not c["mute"]
        and abs(c["volume"] - 1.0) <= 1e-4
    )


def _parse_base_clip(label: str, item: Any) -> dict[str, Any]:
    """Parse and probe common clip fields for V1, V2, and A1 tracks."""
    if not isinstance(item, dict):
        raise ValueError(f"{label} must be an object")
    clip_rel = str(item.get("path") or "").strip()
    if not clip_rel:
        raise ValueError(f"{label} missing path")
    clip_path = _resolve_sample_path(clip_rel)
    if clip_path is None or not clip_path.is_file():
        raise ValueError(f"{label} not found: {clip_rel}")
    try:
        w, h, dur, has_video, has_audio = _extract_media_info(clip_path)
    except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Failed to probe {label}: {exc}") from exc
    if dur <= 0.0:
        raise ValueError(f"{label} has invalid duration")

    try:
        in_sec = max(0.0, float(item["in_sec"]) if item.get("in_sec") is not None else 0.0)
        out_val = item.get("out_sec")
        out_sec = dur if out_val is None else min(dur, float(out_val))
        speed_raw = float(item["speed"]) if item.get("speed") is not None else 1.0
        volume_raw = float(item["volume"]) if item.get("volume") is not None else 1.0
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {label} timing/speed/volume: {exc}") from exc

    if out_sec <= in_sec + 0.01:
        raise ValueError(f"{label} out_sec ({out_sec:.3f}) must exceed in_sec ({in_sec:.3f})")

    return {
        "path": clip_path,
        "width": w,
        "height": h,
        "dur": dur,
        "has_video": has_video,
        "has_audio": has_audio,
        "in_sec": in_sec,
        "out_sec": out_sec,
        "seg_dur": out_sec - in_sec,
        "speed": max(0.25, min(4.0, speed_raw)),
        "reverse": bool(item.get("reverse", False)),
        "volume": max(0.0, min(4.0, volume_raw)),
    }


def _parse_v1_clip(idx: int, item: Any) -> dict[str, Any]:
    """Parse a V1 main-track clip dict."""
    base = _parse_base_clip(f"V1 clip {idx}", item)
    try:
        t_start_raw = item.get("timeline_start")
        t_start = max(0.0, float(t_start_raw)) if t_start_raw is not None else None
        repeat_raw = int(item["repeat"]) if item.get("repeat") is not None else 1
        bloom_raw = float(item["bloom"]) if item.get("bloom") is not None else 0.75
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid V1 clip {idx} timeline_start/repeat/bloom: {exc}") from exc

    repeat = max(1, min(12, repeat_raw))
    pingpong = bool(item.get("pingpong", False))
    effective_dur = base["seg_dur"] * (2 if pingpong else 1) * repeat / base["speed"]
    base.update(
        {
            "timeline_start": t_start,
            "repeat": repeat,
            "pingpong": pingpong,
            "flip_h": bool(item.get("flip_h", False)),
            "flip_v": bool(item.get("flip_v", False)),
            "mute": bool(item.get("mute", False)),
            "mosh_after": bool(item.get("mosh_after", False)),
            "bloom": max(0.0, min(1.0, bloom_raw)),
            "effective_dur": effective_dur,
        }
    )
    return base


def _order_v1_clips(v1: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Sort V1 clips by timeline_start when provided, preserving sequential order otherwise."""
    if any(c.get("timeline_start") is not None for c in v1):
        return sorted(
            v1,
            key=lambda c: (0, c["timeline_start"]) if c.get("timeline_start") is not None else (1, 0.0),
        )
    return list(v1)


def _v1_total_end(v1: list[dict[str, Any]]) -> float:
    """Return total V1 duration including any gaps before timeline_start positions."""
    cursor = 0.0
    for c in _order_v1_clips(v1):
        t_start = c.get("timeline_start")
        if t_start is not None and t_start > cursor + 0.02:
            cursor = t_start
        cursor += c["effective_dur"]
    return cursor


def _parse_v2_clip(idx: int, item: Any) -> dict[str, Any]:
    """Parse a V2 overlay-track clip dict."""
    base = _parse_base_clip(f"V2 clip {idx}", item)
    try:
        t_start = max(0.0, float(item["timeline_start"]) if item.get("timeline_start") is not None else 0.0)
        opacity = float(item["opacity"]) if item.get("opacity") is not None else 1.0
        scale = float(item["scale"]) if item.get("scale") is not None else 1.0
        x_pos = float(item["x"]) if item.get("x") is not None else 0.5
        y_pos = float(item["y"]) if item.get("y") is not None else 0.5
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid V2 clip {idx} overlay parameters: {exc}") from exc

    blend = str(item.get("blend") or "normal").strip().lower()
    if blend not in _NLE_BLEND_MODES:
        raise ValueError(f"V2 clip {idx} has unsupported blend mode: {blend}")

    raw_kfs = item.get("keyframes")
    keyframes: list[dict[str, Any]] = []
    if raw_kfs is not None:
        if not isinstance(raw_kfs, list):
            raise ValueError(f"V2 clip {idx} keyframes must be a list")
        for kf_idx, kf in enumerate(raw_kfs):
            if not isinstance(kf, dict):
                raise ValueError(f"V2 clip {idx} keyframe {kf_idx} must be an object")
            try:
                kf_t = max(0.0, float(kf.get("t", 0.0)))
                kf_x = float(kf["x"]) if kf.get("x") is not None else x_pos
                kf_y = float(kf["y"]) if kf.get("y") is not None else y_pos
                kf_op = float(kf["opacity"]) if kf.get("opacity") is not None else opacity
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Invalid V2 clip {idx} keyframe {kf_idx}: {exc}") from exc
            kf_ease = str(kf.get("ease") or "linear").strip().lower()
            if kf_ease not in ("linear", "ease_in", "ease_out", "hold"):
                kf_ease = "linear"
            keyframes.append(
                {
                    "t": kf_t,
                    "x": max(0.0, min(1.0, kf_x)),
                    "y": max(0.0, min(1.0, kf_y)),
                    "opacity": max(0.0, min(1.0, kf_op)),
                    "ease": kf_ease,
                }
            )
        keyframes.sort(key=lambda k: k["t"])

    effective_dur = base["seg_dur"] / base["speed"]
    base.update(
        {
            "timeline_start": t_start,
            "flip_h": bool(item.get("flip_h", False)),
            "flip_v": bool(item.get("flip_v", False)),
            "blend": blend,
            "opacity": max(0.0, min(1.0, opacity)),
            "scale": max(0.1, min(2.0, scale)),
            "x": max(0.0, min(1.0, x_pos)),
            "y": max(0.0, min(1.0, y_pos)),
            "keyframes": keyframes,
            "mute": bool(item.get("mute", False)),
            "effective_dur": effective_dur,
        }
    )
    return base


def _parse_audio_clip(track_label: str, idx: int, item: Any) -> dict[str, Any]:
    """Parse an audio-track clip dict (A1, A2, or A3)."""
    base = _parse_base_clip(f"{track_label} clip {idx}", item)
    try:
        t_start = max(0.0, float(item["timeline_start"]) if item.get("timeline_start") is not None else 0.0)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {track_label} clip {idx} timeline_start: {exc}") from exc

    base.update(
        {
            "timeline_start": t_start,
            "mute": bool(item.get("mute", False)),
            "effective_dur": base["seg_dur"] / base["speed"],
        }
    )
    return base


def _build_piecewise_expr(
    kfs: list[dict[str, Any]],
    field: str,
    t_start: float,
    t_end: float,
    ease_aware: bool = True,
    time_var: str = "t",
) -> str:
    """Build an FFmpeg piecewise if(between(...)) expression for a V2 keyframed field."""
    pts: list[tuple[float, float, str]] = []
    for kf in kfs:
        t_abs = min(t_end, max(t_start, t_start + float(kf["t"])))
        val = float(kf[field])
        ez = str(kf.get("ease") or "linear") if ease_aware else "linear"
        if pts and abs(t_abs - pts[-1][0]) <= 1e-4:
            pts[-1] = (pts[-1][0], val, ez)
        else:
            pts.append((t_abs, val, ez))

    if not pts:
        return "0.0"
    vals = [p[1] for p in pts]
    if len(pts) == 1 or (max(vals) - min(vals)) < 1e-5:
        return f"{pts[0][1]:.6f}"

    expr = f"{pts[-1][1]:.6f}"
    for idx in range(len(pts) - 2, -1, -1):
        t_a, v_a, ez_a = pts[idx]
        t_b, v_b, _ = pts[idx + 1]
        dt = t_b - t_a
        if dt <= 1e-4:
            continue
        dv = v_b - v_a
        if abs(dv) < 1e-5 or ez_a == "hold":
            seg_expr = f"{v_a:.6f}"
        else:
            norm = f"(({time_var}-{t_a:.6f})/{dt:.6f})"
            if ez_a == "ease_in":
                u_expr = f"pow({norm},2)"
            elif ez_a == "ease_out":
                u_expr = f"(1-pow(1-{norm},2))"
            else:
                u_expr = norm
            seg_expr = f"({v_a:.6f}+({dv:.6f})*{u_expr})"
        expr = f"if(between({time_var},{t_a:.6f},{t_b:.6f}),{seg_expr},{expr})"

    if pts[0][0] > t_start + 1e-4:
        expr = f"if(lt({time_var},{pts[0][0]:.6f}),{pts[0][1]:.6f},{expr})"
    return expr


def _assemble_nle_timeline(
    v1: list[dict[str, Any]],
    v2: list[dict[str, Any]],
    a1: list[dict[str, Any]],
    a2: list[dict[str, Any]],
    a3: list[dict[str, Any]],
    out_path: Path,
    muted_tracks: dict[str, bool] | None = None,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[str | None, str | None]:
    """Assemble V1, V2 overlay/blend, and A1/A2/A3 audio tracks into an intermediate MP4."""
    muted = muted_tracks or {}
    v1_ordered = _order_v1_clips(v1)
    canvas_w = v1_ordered[0]["width"] if v1_ordered else 640
    canvas_h = v1_ordered[0]["height"] if v1_ordered else 360
    canvas_w = max(2, canvas_w & ~1)
    canvas_h = max(2, canvas_h & ~1)

    v1_dur = _v1_total_end(v1_ordered)
    max_v2_end = max((c["timeline_start"] + c["effective_dur"] for c in v2), default=0.0)
    max_a1_end = max((c["timeline_start"] + c["effective_dur"] for c in a1), default=0.0)
    max_a2_end = max((c["timeline_start"] + c["effective_dur"] for c in a2), default=0.0)
    max_a3_end = max((c["timeline_start"] + c["effective_dur"] for c in a3), default=0.0)
    total_dur = max(v1_dur, max_v2_end, max_a1_end, max_a2_end, max_a3_end)
    if total_dur <= 0.0:
        return None, "Timeline has zero duration"

    cmd: list[str] = [str(SYSTEM_FFMPEG), "-hide_banner", "-stats", "-stats_period", "0.25", "-y"]
    filter_parts: list[str] = []
    inp_idx = 0

    # --- V1 main track ---
    v1_concat_inputs: list[str] = []
    v1_v_labels: list[str] = []
    v1_a_labels: list[str] = []
    cursor = 0.0
    cut_specs: list[str] = []
    n_v1 = len(v1_ordered)

    for i, c in enumerate(v1_ordered):
        t_start = c.get("timeline_start")
        clip_start = t_start if t_start is not None else cursor
        if clip_start > cursor + 0.02:
            gap = clip_start - cursor
            gap_v_lbl = f"[v1v_gap_{i}]"
            gap_a_lbl = f"[v1a_gap_{i}]"
            filter_parts.append(
                f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={gap:.6f},format=yuv420p,setsar=1{gap_v_lbl}"
            )
            filter_parts.append(
                f"anullsrc=r=48000:cl=stereo,atrim=0:{gap:.6f},asetpts=PTS-STARTPTS{gap_a_lbl}"
            )
            v1_v_labels.append(gap_v_lbl)
            v1_a_labels.append(gap_a_lbl)
            v1_concat_inputs.append(f"{gap_v_lbl}{gap_a_lbl}")
            cursor += gap

        cmd.extend(["-i", str(c["path"])])
        in_s = c["in_sec"]
        out_s = c["out_sec"]
        speed = c["speed"]
        repeat = c["repeat"]
        pingpong = c["pingpong"]

        if c.get("has_video", True):
            v_chain = (
                f"[{inp_idx}:v]trim=start={in_s:.6f}:end={out_s:.6f},setpts=PTS-STARTPTS,"
                f"scale={canvas_w}:{canvas_h}:force_original_aspect_ratio=decrease,"
                f"pad={canvas_w}:{canvas_h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p"
            )
        else:
            seg_dur = out_s - in_s
            v_chain = (
                f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={seg_dur:.6f},"
                f"format=yuv420p,setsar=1"
            )
        if c["reverse"]:
            v_chain += ",reverse,setpts=PTS-STARTPTS"
        if abs(speed - 1.0) > 1e-4:
            v_chain += f",setpts=PTS/{speed:.6f},fps=30"
        if c["flip_h"]:
            v_chain += ",hflip"
        if c["flip_v"]:
            v_chain += ",vflip"
        v_chain += f"[v1v_base_{i}]"
        filter_parts.append(v_chain)

        v_unit_lbl = f"[v1v_base_{i}]"
        if pingpong:
            filter_parts.append(
                f"{v_unit_lbl}split=2[v1v_fwd_{i}][v1v_revin_{i}];"
                f"[v1v_revin_{i}]reverse,setpts=PTS-STARTPTS[v1v_rev_{i}];"
                f"[v1v_fwd_{i}][v1v_rev_{i}]concat=n=2:v=1:a=0[v1v_unit_{i}]"
            )
            v_unit_lbl = f"[v1v_unit_{i}]"

        v_final_lbl = v_unit_lbl
        if repeat > 1:
            split_lbls = "".join(f"[v1v_r{i}_{r}]" for r in range(repeat))
            filter_parts.append(
                f"{v_unit_lbl}split={repeat}{split_lbls};"
                f"{split_lbls}concat=n={repeat}:v=1:a=0[v1v_{i}]"
            )
            v_final_lbl = f"[v1v_{i}]"

        if not muted.get("v1") and c["has_audio"] and not c["mute"] and c["volume"] > 0.0:
            a_chain = _build_audio_prep_chain(
                inp_idx, in_s, out_s, c["reverse"], speed, c["volume"]
            )
            filter_parts.append(f"{a_chain}[v1a_base_{i}]")
            a_unit_lbl = f"[v1a_base_{i}]"
            if pingpong:
                filter_parts.append(
                    f"{a_unit_lbl}asplit=2[v1a_fwd_{i}][v1a_revin_{i}];"
                    f"[v1a_revin_{i}]areverse,asetpts=PTS-STARTPTS[v1a_rev_{i}];"
                    f"[v1a_fwd_{i}][v1a_rev_{i}]concat=n=2:v=0:a=1[v1a_unit_{i}]"
                )
                a_unit_lbl = f"[v1a_unit_{i}]"
            a_final_lbl = a_unit_lbl
            if repeat > 1:
                asplit_lbls = "".join(f"[v1a_r{i}_{r}]" for r in range(repeat))
                filter_parts.append(
                    f"{a_unit_lbl}asplit={repeat}{asplit_lbls};"
                    f"{asplit_lbls}concat=n={repeat}:v=0:a=1[v1a_{i}]"
                )
                a_final_lbl = f"[v1a_{i}]"
        else:
            a_final_lbl = f"[v1a_{i}]"
            filter_parts.append(
                f"anullsrc=r=48000:cl=stereo:d={c['effective_dur']:.6f}{a_final_lbl}"
            )

        v1_v_labels.append(v_final_lbl)
        v1_a_labels.append(a_final_lbl)
        v1_concat_inputs.append(f"{v_final_lbl}{a_final_lbl}")
        inp_idx += 1
        cursor += c["effective_dur"]

        if c["mosh_after"] and i < n_v1 - 1:
            next_start = v1_ordered[i + 1].get("timeline_start")
            next_gap = (next_start - cursor) if next_start is not None else 0.0
            if next_gap <= 0.05:
                cut_specs.append(f"{cursor:.3f}:{c['bloom']:.2f}")

    if len(v1_concat_inputs) > 1:
        filter_parts.append(
            f"{''.join(v1_concat_inputs)}concat=n={len(v1_concat_inputs)}:v=1:a=1[v1_v_raw][v1_a_raw]"
        )
        v_cur = "[v1_v_raw]"
        a_v1 = "[v1_a_raw]"
    elif len(v1_concat_inputs) == 1:
        v_cur = v1_v_labels[0]
        a_v1 = v1_a_labels[0]
    else:
        filter_parts.append(
            f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={total_dur:.6f},format=yuv420p,setsar=1[v_base]"
        )
        filter_parts.append(f"anullsrc=r=48000:cl=stereo:d={total_dur:.6f}[a_v1]")
        v_cur = "[v_base]"
        a_v1 = "[a_v1]"

    if len(v1_concat_inputs) > 0 and total_dur > v1_dur + 0.001:
        pad_dur = total_dur - v1_dur
        filter_parts.append(
            f"{v_cur}tpad=stop_mode=add:stop_duration={pad_dur:.6f}:color=black[v_base]"
        )
        filter_parts.append(f"{a_v1}apad=whole_dur={total_dur:.6f}[a_v1]")
        v_cur = "[v_base]"
        a_v1 = "[a_v1]"

    audio_mix_inputs: list[str] = [a_v1]

    # --- V2 overlay/blend track ---
    for j, c in enumerate(v2):
        cmd.extend(["-i", str(c["path"])])
        in_s = c["in_sec"]
        out_s = c["out_sec"]
        speed = c["speed"]
        t_start = c["timeline_start"]
        t_end = t_start + c["effective_dur"]
        has_vid = c.get("has_video", True)
        v2_src_w = c["width"] if has_vid else canvas_w
        v2_src_h = c["height"] if has_vid else canvas_h
        scaled_w = max(2, (int(round(canvas_w * c["scale"])) // 2) * 2)
        scaled_h = max(2, (int(round(scaled_w * v2_src_h / max(1, v2_src_w))) // 2) * 2)
        blend = c["blend"]
        opacity = c["opacity"]
        x_pos = c["x"]
        y_pos = c["y"]

        if has_vid:
            v2_chain = (
                f"[{inp_idx}:v]trim=start={in_s:.6f}:end={out_s:.6f},setpts=PTS-STARTPTS,"
                f"scale={scaled_w}:{scaled_h},setsar=1,fps=30"
            )
        else:
            seg_dur = out_s - in_s
            v2_chain = (
                f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={seg_dur:.6f},"
                f"format=yuv420p,scale={scaled_w}:{scaled_h},setsar=1,fps=30"
            )
        if c["reverse"]:
            v2_chain += ",reverse,setpts=PTS-STARTPTS"
        if abs(speed - 1.0) > 1e-4:
            v2_chain += f",setpts=PTS/{speed:.6f},fps=30"
        if c["flip_h"]:
            v2_chain += ",hflip"
        if c["flip_v"]:
            v2_chain += ",vflip"

        v2_lbl = f"[v2_{j}]"
        v_next = f"[v_after_v2_{j}]"
        kfs = c.get("keyframes") or []
        has_kfs = len(kfs) > 0
        if has_kfs:
            op_vals = [float(k["opacity"]) for k in kfs]
            op_varies = (max(op_vals) - min(op_vals)) >= 1e-5
            x_vals = [float(k["x"]) for k in kfs]
            y_vals = [float(k["y"]) for k in kfs]
            xy_varies = (max(x_vals) - min(x_vals)) >= 1e-5 or (max(y_vals) - min(y_vals)) >= 1e-5
            expr_x = _build_piecewise_expr(kfs, "x", t_start, t_end, ease_aware=True, time_var="t")
            expr_y = _build_piecewise_expr(kfs, "y", t_start, t_end, ease_aware=True, time_var="t")
            expr_op_t = _build_piecewise_expr(kfs, "opacity", t_start, t_end, ease_aware=True, time_var="T")
            const_op = op_vals[0]
        else:
            op_varies = False
            xy_varies = False
            expr_x = f"{x_pos:.4f}"
            expr_y = f"{y_pos:.4f}"
            expr_op_t = f"{opacity:.4f}"
            const_op = opacity

        if blend == "normal" or xy_varies:
            v2_chain += ",format=rgba"
            if op_varies:
                v2_chain += (
                    f",setpts=PTS-STARTPTS+{t_start:.6f}/TB,"
                    f"geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({expr_op_t})'{v2_lbl}"
                )
            else:
                v2_chain += (
                    f",colorchannelmixer=aa={const_op:.4f},"
                    f"setpts=PTS-STARTPTS+{t_start:.6f}/TB{v2_lbl}"
                )
            filter_parts.append(v2_chain)
            fmt_opt = ":format=rgb" if blend != "normal" else ""
            if has_kfs:
                ov_x = f"'(W-w)*{expr_x}'"
                ov_y = f"'(H-h)*{expr_y}'"
            else:
                ov_x = f"(W-w)*{x_pos:.4f}"
                ov_y = f"(H-h)*{y_pos:.4f}"
            filter_parts.append(
                f"{v_cur}{v2_lbl}overlay=x={ov_x}:y={ov_y}{fmt_opt}:"
                f"eof_action=pass:enable='between(t,{t_start:.6f},{t_end:.6f})'{v_next}"
            )
        else:
            # Blend in rgb24 on the exact V2 bounding box so YUV padding never shifts chroma green.
            static_x = float(kfs[0]["x"]) if has_kfs else x_pos
            static_y = float(kfs[0]["y"]) if has_kfs else y_pos
            box_w = min(scaled_w, canvas_w)
            box_h = min(scaled_h, canvas_h)
            if box_w < scaled_w or box_h < scaled_h:
                crop_x = max(0, int(round((scaled_w - box_w) * static_x)))
                crop_y = max(0, int(round((scaled_h - box_h) * static_y)))
                v2_chain += f",crop={box_w}:{box_h}:{crop_x}:{crop_y}"
            ox = max(0, min(canvas_w - box_w, int(round((canvas_w - box_w) * static_x))))
            oy = max(0, min(canvas_h - box_h, int(round((canvas_h - box_h) * static_y))))
            v2_chain += f",format=rgb24,setpts=PTS-STARTPTS+{t_start:.6f}/TB{v2_lbl}"
            filter_parts.append(v2_chain)
            b_main = f"[b_main_{j}]"
            b_main_rgb = f"[b_main_rgb_{j}]"
            b_sub = f"[b_sub_{j}]"
            sub_rgb = f"[sub_rgb_{j}]"
            blended_rgb = f"[blended_rgb_{j}]"
            filter_parts.append(f"{v_cur}split=2{b_main}{b_sub}")
            filter_parts.append(f"{b_main}format=rgb24{b_main_rgb}")
            filter_parts.append(
                f"{b_sub}crop=w={box_w}:h={box_h}:x={ox}:y={oy},format=rgb24{sub_rgb}"
            )
            filter_parts.append(
                f"{sub_rgb}{v2_lbl}blend=all_mode={blend}:all_opacity={const_op:.4f}:"
                f"eof_action=pass:enable='between(t,{t_start:.6f},{t_end:.6f})'{blended_rgb}"
            )
            filter_parts.append(
                f"{b_main_rgb}{blended_rgb}overlay=x={ox}:y={oy}:format=rgb:"
                f"eof_action=pass:enable='between(t,{t_start:.6f},{t_end:.6f})',format=yuv420p{v_next}"
            )
        v_cur = v_next

        if not muted.get("v2") and c["has_audio"] and not c["mute"] and c["volume"] > 0.0:
            v2a_lbl = f"[v2a_{j}]"
            a_chain = _build_audio_prep_chain(
                inp_idx, in_s, out_s, c["reverse"], speed, c["volume"], timeline_start=t_start
            )
            filter_parts.append(f"{a_chain}{v2a_lbl}")
            audio_mix_inputs.append(v2a_lbl)

        inp_idx += 1

    # --- A1 / A2 / A3 audio tracks ---
    for track_name, track_clips in (("a1", a1), ("a2", a2), ("a3", a3)):
        if muted.get(track_name):
            continue
        for k, c in enumerate(track_clips):
            if c["mute"] or not c["has_audio"] or c["volume"] <= 0.0:
                continue
            cmd.extend(["-i", str(c["path"])])
            a_lbl = f"[{track_name}a_{k}]"
            a_chain = _build_audio_prep_chain(
                inp_idx,
                c["in_sec"],
                c["out_sec"],
                c["reverse"],
                c["speed"],
                c["volume"],
                timeline_start=c["timeline_start"],
            )
            filter_parts.append(f"{a_chain}{a_lbl}")
            audio_mix_inputs.append(a_lbl)
            inp_idx += 1

    # --- Final video & audio mix ---
    filter_parts.append(f"{v_cur}format=yuv420p[vout]")
    if len(audio_mix_inputs) == 1:
        filter_parts.append(f"{audio_mix_inputs[0]}anull[aout]")
    else:
        filter_parts.append(
            f"{''.join(audio_mix_inputs)}amix=inputs={len(audio_mix_inputs)}:duration=first:normalize=0[aout]"
        )

    filter_complex = ";".join(filter_parts)
    cmd.extend(
        [
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "10",
            "-g",
            "9999",
            "-keyint_min",
            "9999",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(out_path),
        ]
    )

    returncode, output = _run_ffmpeg_streaming(
        cmd,
        timeout=180.0,
        expected_duration=total_dur,
        on_progress=on_progress,
    )
    if returncode != 0 or not out_path.is_file():
        return None, output or f"NLE pre-assembly ffmpeg exited with code {returncode}"

    return (",".join(cut_specs) if cut_specs else None), None


def _list_inputs() -> list[dict[str, Any]]:
    _ensure_sample_source()
    items: list[dict[str, Any]] = []
    seen: set[Path] = set()

    candidates: list[Path] = []
    if UPLOADS_DIR.exists():
        candidates.extend(sorted(UPLOADS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True))
    if SAMPLES_DIR.exists():
        for p in sorted(SAMPLES_DIR.iterdir()):
            if p.is_file() and p.suffix.lower() in MEDIA_EXTS:
                if p.name.startswith(("out_", "probe", "clean.")):
                    continue
                candidates.append(p)

    for path in candidates:
        if not path.is_file() or path.suffix.lower() not in MEDIA_EXTS or path in seen:
            continue
        seen.add(path)
        rel = path.relative_to(REPO_ROOT).as_posix()
        ext = path.suffix.lower()
        items.append(
            {
                "name": path.name if path.parent == SAMPLES_DIR else f"uploads/{path.name}",
                "path": rel,
                "url": f"/{rel}",
                "size": path.stat().st_size,
                "duration": _get_media_duration(path),
                "media_type": "audio" if ext in AUDIO_EXTS else "video",
            }
        )
    return items


def _ensure_baseline_initialized() -> None:
    """Ensure work/baseline/ and build/libcorru.so exist under INIT_LOCK."""
    libcorru = REPO_ROOT / "build" / "libcorru.so"
    if (BASELINE_DIR / "ffmpeg").exists() and libcorru.exists():
        return
    with INIT_LOCK:
        if not (BASELINE_DIR / "ffmpeg").exists():
            subprocess.run(
                [sys.executable, str(REPO_ROOT / "tools" / "elf_lab.py"), "copy-libs"],
                cwd=REPO_ROOT,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        if not libcorru.exists():
            subprocess.run(
                ["make"],
                cwd=REPO_ROOT,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )


def _populate_job_dir(job_dir: Path) -> None:
    """Populate an isolated job directory from work/baseline/ via hardlinks or copy."""
    _ensure_baseline_initialized()
    job_dir.mkdir(parents=True, exist_ok=True)
    for src in BASELINE_DIR.iterdir():
        if not src.is_file():
            continue
        dst = job_dir / src.name
        if dst.exists() or dst.is_symlink():
            dst.unlink()
        try:
            os.link(src, dst)
        except OSError:
            shutil.copy2(src, dst)


def _run_transcode_job(job_id: str, params: dict[str, Any]) -> None:
    """Execute a transcode job asynchronously and update JOBS progress/result."""
    nle_tracks: dict[str, list[dict[str, Any]]] | None = params.get("nle_tracks")
    parsed_clips: list[dict[str, Any]] = params["parsed_clips"]
    input_path: Path | None = params["input_path"]
    mosh_b_path: Path | None = params["mosh_b_path"]
    codec: str = params["codec"]
    seed: int = params["seed"]
    elf_mode: Any = params["elf_mode"]
    elf_intensity: float = params["elf_intensity"]
    elf_libs: Any = params["elf_libs"]
    use_hooks: bool = params["use_hooks"]
    hooks: dict[str, Any] = params["hooks"]
    segments_str: str = params["segments_str"]
    expected_duration: float = params["expected_duration"]
    sanitize: bool = bool(params.get("sanitize", False))

    UI_OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    ts_ms = int(time.time() * 1000)
    ext = "webm" if codec == "libvpx" else "mp4"
    out_name = f"out_{ts_ms}_{job_id[:6]}_{seed}.{ext}"
    out_path = UI_OUTPUTS_DIR / out_name

    concat_path: Path | None = None
    job_work_dir = JOBS_WORK_DIR / job_id
    transcode_input: Path
    mosh_cut: float | None = None
    mosh_cuts_str: str | None = None
    transcode_start_prog = 0.05

    def _fail(error_msg: str, stderr_text: str = "") -> None:
        result: dict[str, Any] = {"ok": False, "error": error_msg}
        if stderr_text:
            result["stderr"] = stderr_text
        _update_job(job_id, status="error", stage="error", result=result)

    try:
        _update_job(job_id, stage="preparing", progress=0.01)

        def _on_concat_progress(frac: float) -> None:
            _update_job(job_id, progress=round(0.01 + 0.04 * frac, 4))

        def _on_nle_progress(frac: float) -> None:
            _update_job(job_id, progress=round(0.02 + 0.23 * frac, 4))

        muted_tracks: dict[str, bool] = params.get("muted_tracks") or {}

        if nle_tracks is not None:
            v1 = nle_tracks["v1"]
            v2 = nle_tracks["v2"]
            a1 = nle_tracks["a1"]
            a2 = nle_tracks["a2"]
            a3 = nle_tracks["a3"]
            if _is_nle_fast_path(v1, v2, a1, a2, a3, muted_tracks):
                transcode_input = v1[0]["path"]
            else:
                _update_job(job_id, stage="preparing", progress=0.02)
                concat_path = UI_OUTPUTS_DIR / f"_nle_{job_id}.mp4"
                try:
                    mosh_cuts_str, nle_err = _assemble_nle_timeline(
                        v1,
                        v2,
                        a1,
                        a2,
                        a3,
                        concat_path,
                        muted_tracks=muted_tracks,
                        on_progress=_on_nle_progress,
                    )
                except (subprocess.SubprocessError, ValueError, OSError) as exc:
                    _fail(f"NLE assembly failed: {exc}")
                    return
                if nle_err is not None:
                    _fail("NLE assembly failed", nle_err)
                    return
                transcode_input = concat_path
                transcode_start_prog = 0.25
        elif parsed_clips:
            if (
                len(parsed_clips) == 1
                and parsed_clips[0]["in_sec"] <= 0.01
                and parsed_clips[0]["out_sec"] >= parsed_clips[0]["dur"] - 0.01
            ):
                transcode_input = parsed_clips[0]["path"]
            else:
                concat_path = UI_OUTPUTS_DIR / f"_seq_{job_id}.mp4"
                try:
                    mosh_cuts_str, seq_err = _concat_sequence_clips(
                        parsed_clips, concat_path, on_progress=_on_concat_progress
                    )
                except (subprocess.SubprocessError, ValueError, OSError) as exc:
                    _fail(f"Sequence pre-concat failed: {exc}")
                    return
                if seq_err is not None:
                    _fail("Sequence pre-concat failed", seq_err)
                    return
                transcode_input = concat_path
        else:
            assert input_path is not None
            transcode_input = input_path
            if mosh_b_path is not None:
                concat_path = UI_OUTPUTS_DIR / f"_mosh_concat_{job_id}.mp4"
                try:
                    dur_a, concat_err = _concat_mosh_inputs(
                        input_path, mosh_b_path, concat_path, on_progress=_on_concat_progress
                    )
                except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
                    _fail(f"A->B pre-concat failed: {exc}")
                    return
                if concat_err is not None:
                    _fail("A->B pre-concat failed", concat_err)
                    return
                transcode_input = concat_path
                mosh_cut = dur_a

        _populate_job_dir(job_work_dir)
        cmd = [
            sys.executable,
            str(CORRU_CLI),
            "run",
            "--seed",
            str(seed),
            "--work-dir",
            str(job_work_dir),
            "--verbose",
        ]

        if isinstance(elf_mode, list):
            mode_str = ",".join(str(m) for m in elf_mode if str(m) != "none")
        else:
            mode_str = str(elf_mode or "").strip()
        if not mode_str or mode_str == "none" or elf_intensity <= 0.0:
            cmd.append("--no-elf")
        else:
            cmd.extend(["--elf-mode", mode_str, "--elf-intensity", str(elf_intensity)])
            if isinstance(elf_libs, list) and elf_libs:
                cmd.extend(["--elf-libs", ",".join(str(lib) for lib in elf_libs)])

        if not use_hooks and not mosh_cuts_str and mosh_cut is None:
            cmd.append("--no-hooks")
        elif not use_hooks:
            cmd.extend(["--intensity", "0"])
            if mosh_cut is not None:
                cmd.extend(["--mosh-cut", f"{mosh_cut:.6f}"])
            if mosh_cuts_str:
                cmd.extend(["--mosh-cuts", mosh_cuts_str])
        else:
            global_int = hooks.get("intensity", hooks.get("CORRU_INTENSITY"))
            if global_int is not None:
                cmd.extend(["--intensity", str(float(global_int))])
            for field in HOOK_FIELDS:
                val = hooks.get(field, hooks.get(f"CORRU_{field.upper()}"))
                if val is not None:
                    cmd.extend([f"--hook-{field.replace('_', '-')}", str(float(val))])
            if segments_str:
                cmd.extend(["--segments", segments_str])
            if mosh_cut is not None:
                cmd.extend(["--mosh-cut", f"{mosh_cut:.6f}"])
            if mosh_cuts_str:
                cmd.extend(["--mosh-cuts", mosh_cuts_str])

        if codec == "libx264":
            ff_codec = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-b:v", "1200k", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
        elif codec == "mpeg4":
            ff_codec = ["-c:v", "mpeg4", "-q:v", "5", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
        else:
            ff_codec = ["-c:v", "libvpx", "-b:v", "1200k", "-c:a", "libvorbis", "-b:a", "128k"]

        cmd.extend(
            [
                "--",
                "-hide_banner",
                "-stats",
                "-stats_period",
                "0.25",
                "-y",
                "-i",
                str(transcode_input),
                *ff_codec,
                str(out_path),
            ]
        )

        _update_job(job_id, stage="transcoding", progress=transcode_start_prog)

        transcode_end_prog = 0.82 if sanitize else 0.92

        def _on_transcode_progress(frac: float) -> None:
            span = transcode_end_prog - transcode_start_prog
            _update_job(job_id, progress=round(transcode_start_prog + span * frac, 4))

        try:
            returncode, combined_output = _run_ffmpeg_streaming(
                cmd,
                cwd=REPO_ROOT,
                timeout=60.0,
                expected_duration=expected_duration,
                on_progress=_on_transcode_progress,
            )
        except subprocess.TimeoutExpired as exc:
            raw_out = exc.output
            stderr = raw_out.decode("utf-8", errors="replace") if isinstance(raw_out, bytes) else (raw_out or "")
            _fail("Transcode timed out after 60s", stderr)
            return

        if returncode != 0 or not out_path.is_file():
            _fail(f"FFmpeg exited with code {returncode}", combined_output)
            return

        if sanitize:
            _update_job(job_id, stage="sanitizing", progress=0.82)
            san_tmp = UI_OUTPUTS_DIR / f"_san_{job_id}.mp4"
            try:
                san_rc, san_output = _sanitize_media_file(
                    out_path,
                    san_tmp,
                    job=job_id,
                    expected_dur=expected_duration,
                    progress_start=0.82,
                    progress_end=0.95,
                )
            except subprocess.TimeoutExpired as exc:
                san_tmp.unlink(missing_ok=True)
                raw_out = exc.output
                stderr = raw_out.decode("utf-8", errors="replace") if isinstance(raw_out, bytes) else (raw_out or "")
                _fail("Sanitize timed out after 120s", stderr)
                return

            if san_output:
                combined_output = f"{combined_output}\n--- sanitize ---\n{san_output}" if combined_output else san_output

            if san_rc != 0 or not san_tmp.is_file():
                san_tmp.unlink(missing_ok=True)
                _fail(f"Sanitize FFmpeg exited with code {san_rc}", combined_output)
                return

            final_path = out_path.with_suffix(".mp4")
            if final_path != out_path:
                out_path.unlink(missing_ok=True)
                out_path = final_path
                out_name = out_path.name
            os.replace(san_tmp, out_path)

        _update_job(job_id, stage="analyzing", progress=0.95)

        probe: dict[str, Any] = {}
        duration = None
        try:
            probe = _probe_media(out_path)
            raw_dur = probe.get("format", {}).get("duration")
            duration = round(float(raw_dur), 3) if raw_dur is not None else None
        except (subprocess.SubprocessError, ValueError, json.JSONDecodeError):
            pass

        psnr_db, ssim = _measure_psnr_ssim(out_path, transcode_input)
        aud_rms = _measure_audio_rms(out_path, transcode_input)
        rel_out = out_path.relative_to(REPO_ROOT).as_posix()

        _update_job(
            job_id,
            status="done",
            stage="done",
            progress=1.0,
            result={
                "ok": True,
                "output_url": f"/{rel_out}",
                "filename": out_name,
                "size": out_path.stat().st_size,
                "duration": duration,
                "probe": probe,
                "stderr": combined_output,
                "metrics": {
                    "psnr_db": psnr_db,
                    "ssim": ssim,
                    "aud_rms": aud_rms,
                },
            },
        )
    except Exception as exc:
        _fail(f"Unexpected transcode error: {exc}")
    finally:
        if concat_path is not None:
            concat_path.unlink(missing_ok=True)
        shutil.rmtree(job_work_dir, ignore_errors=True)


def _run_sanitize_job(job_id: str, src_path: Path) -> None:
    """Execute a standalone Discord-safe sanitize job asynchronously."""
    UI_OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    dst_name = f"san_{src_path.stem}.mp4"
    dst_path = UI_OUTPUTS_DIR / dst_name
    tmp_path = UI_OUTPUTS_DIR / f"_san_{job_id}.mp4"

    def _fail(error_msg: str, stderr_text: str = "") -> None:
        result: dict[str, Any] = {"ok": False, "error": error_msg}
        if stderr_text:
            result["stderr"] = stderr_text
        _update_job(job_id, status="error", stage="error", result=result)

    try:
        _update_job(job_id, stage="sanitizing", progress=0.05)
        expected_dur = _get_media_duration(src_path) or 0.0

        try:
            returncode, combined_output = _sanitize_media_file(
                src_path,
                tmp_path,
                job=job_id,
                expected_dur=expected_dur,
                progress_start=0.05,
                progress_end=0.92,
            )
        except subprocess.TimeoutExpired as exc:
            raw_out = exc.output
            stderr = raw_out.decode("utf-8", errors="replace") if isinstance(raw_out, bytes) else (raw_out or "")
            _fail("Sanitize timed out after 120s", stderr)
            return

        if returncode != 0 or not tmp_path.is_file():
            _fail(f"Sanitize FFmpeg exited with code {returncode}", combined_output)
            return

        os.replace(tmp_path, dst_path)
        _update_job(job_id, stage="analyzing", progress=0.95)

        probe: dict[str, Any] = {}
        duration = None
        try:
            probe = _probe_media(dst_path)
            raw_dur = probe.get("format", {}).get("duration")
            duration = round(float(raw_dur), 3) if raw_dur is not None else None
        except (subprocess.SubprocessError, ValueError, json.JSONDecodeError):
            pass

        rel_out = dst_path.relative_to(REPO_ROOT).as_posix()
        _update_job(
            job_id,
            status="done",
            stage="done",
            progress=1.0,
            result={
                "ok": True,
                "output_url": f"/{rel_out}",
                "filename": dst_name,
                "size": dst_path.stat().st_size,
                "duration": duration,
                "probe": probe,
                "stderr": combined_output,
            },
        )
    except Exception as exc:
        _fail(f"Unexpected sanitize error: {exc}")
    finally:
        tmp_path.unlink(missing_ok=True)


def _resolve_project_path(raw_name: str) -> tuple[str, Path] | tuple[None, None]:
    cleaned = str(raw_name or "").strip()
    if not cleaned:
        return None, None
    stem = cleaned[:-5] if cleaned.lower().endswith(".json") else cleaned
    safe_stem = _safe_filename(stem, default="project")
    filename = f"{safe_stem}.json"
    target = _resolve_under(PROJECTS_DIR, filename)
    if target is None:
        return None, None
    return filename, target


def _compute_project_duration(proj: dict[str, Any]) -> float:
    raw_dur = proj.get("duration")
    if isinstance(raw_dur, (int, float)) and raw_dur >= 0:
        return float(raw_dur)
    max_end = 0.0
    for key in ("v1", "v2", "a1", "a2", "a3"):
        clips = proj.get(key)
        if not isinstance(clips, list):
            continue
        cursor = 0.0
        for item in clips:
            if not isinstance(item, dict):
                continue
            t_start = item.get("timeline_start")
            dur = item.get("effective_dur") or item.get("duration")
            if dur is None and item.get("out_sec") is not None:
                in_s = float(item.get("in_sec") or 0.0)
                dur = max(0.0, float(item["out_sec"]) - in_s)
            clip_dur = float(dur) if dur is not None else 0.0
            start = float(t_start) if t_start is not None else cursor
            end = start + clip_dur
            if end > max_end:
                max_end = end
            cursor = end
    return round(max_end, 3)


def _list_projects() -> list[dict[str, Any]]:
    if not PROJECTS_DIR.exists():
        return []
    entries: list[dict[str, Any]] = []
    for path in PROJECTS_DIR.glob("*.json"):
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(data, dict):
            continue
        proj = data.get("project") if isinstance(data.get("project"), dict) else data
        v1 = proj.get("v1")
        v2 = proj.get("v2")
        a1 = proj.get("a1")
        fx = proj.get("fx") or proj.get("fx_clips") or proj.get("effects")
        updated_at = data.get("updated_at")
        if not isinstance(updated_at, (int, float)):
            updated_at = path.stat().st_mtime
        entries.append(
            {
                "name": str(data.get("name") or path.stem),
                "filename": path.name,
                "updated_at": float(updated_at),
                "v1_count": len(v1) if isinstance(v1, list) else 0,
                "v2_count": len(v2) if isinstance(v2, list) else 0,
                "a1_count": len(a1) if isinstance(a1, list) else 0,
                "fx_count": len(fx) if isinstance(fx, list) else 0,
                "duration": _compute_project_duration(proj),
            }
        )
    entries.sort(key=lambda item: item["updated_at"], reverse=True)
    return entries


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        os.close(fd)
        tmp_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp_path, path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _get_or_create_sid(handler: BaseHTTPRequestHandler) -> tuple[str, str | None]:
    cookie_header = handler.headers.get("Cookie", "")
    raw_sid = ""
    if cookie_header:
        for part in cookie_header.split(";"):
            name, sep, val = part.strip().partition("=")
            if sep and name.strip() == "corru_sid":
                raw_sid = val.strip().strip('"')
                break
    if raw_sid and SID_RE.fullmatch(raw_sid):
        return raw_sid, None
    sid = secrets.token_hex(12)
    set_cookie = f"corru_sid={sid}; Path=/; Max-Age=31536000; SameSite=Lax"
    return sid, set_cookie


class CorruHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(
        self,
        status: int,
        payload: dict[str, Any],
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def _serve_file(self, path: Path, head_only: bool = False) -> None:
        if not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        file_size = path.stat().st_size
        ctype, _ = mimetypes.guess_type(str(path))
        if not ctype:
            ctype = "application/octet-stream"

        range_header = self.headers.get("Range")
        start = 0
        end = file_size - 1
        status = HTTPStatus.OK

        if range_header and file_size > 0:
            match = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if not match:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            raw_start, raw_end = match.group(1), match.group(2)
            if raw_start == "" and raw_end == "":
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            if raw_start == "":
                suffix_len = int(raw_end)
                start = max(0, file_size - suffix_len)
                end = file_size - 1
            else:
                start = int(raw_start)
                end = int(raw_end) if raw_end else file_size - 1

            if start >= file_size or end < start:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            end = min(end, file_size - 1)
            status = HTTPStatus.PARTIAL_CONTENT

        content_len = (end - start + 1) if file_size > 0 else 0
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(content_len))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.end_headers()

        if head_only or content_len == 0:
            return

        chunk_size = 65536
        remaining = content_len
        with path.open("rb") as fh:
            fh.seek(start)
            while remaining > 0:
                chunk = fh.read(min(chunk_size, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except BrokenPipeError:
                    break
                remaining -= len(chunk)

    def do_HEAD(self) -> None:
        self._handle_get(head_only=True)

    def do_GET(self) -> None:
        self._handle_get(head_only=False)

    def _handle_get(self, head_only: bool) -> None:
        parsed = urlparse(self.path)
        req_path = unquote(parsed.path)

        if req_path == "/api/state":
            presets = json.loads(PRESETS_PATH.read_text(encoding="utf-8")) if PRESETS_PATH.exists() else {}
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "presets": presets,
                    "inputs": _list_inputs(),
                    "elf_modes": ELF_MODES,
                    "libs": _resolve_target_libs(),
                    "hooks": HOOK_FIELDS,
                },
            )
            return

        if req_path == "/api/autosave":
            self._handle_autosave_get()
            return

        if req_path == "/api/projects":
            self._send_json(HTTPStatus.OK, {"ok": True, "projects": _list_projects()})
            return

        if req_path.startswith("/api/projects/"):
            raw_name = req_path.removeprefix("/api/projects/").strip("/")
            filename, target = _resolve_project_path(raw_name)
            if target is None or not target.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Project not found: {raw_name}"})
                return
            try:
                data = json.loads(target.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": f"Failed to read project: {exc}"})
                return
            proj = data.get("project") if isinstance(data, dict) and isinstance(data.get("project"), dict) else data
            name = str(data.get("name") or target.stem) if isinstance(data, dict) else target.stem
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "name": name,
                    "filename": filename,
                    "project": proj,
                },
            )
            return

        if req_path.startswith("/api/jobs/"):
            job_id = req_path.removeprefix("/api/jobs/").strip("/")
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                snapshot = dict(job) if job is not None else None
            if snapshot is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Job not found: {job_id}"})
                return
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "job_id": snapshot["job_id"],
                    "status": snapshot["status"],
                    "progress": snapshot["progress"],
                    "stage": snapshot["stage"],
                    "result": snapshot["result"],
                },
            )
            return

        if req_path.startswith("/samples/"):
            rel = req_path.removeprefix("/samples/")
            target = _resolve_under(SAMPLES_DIR, rel)
            if target is None:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._serve_file(target, head_only=head_only)
            return

        if req_path == "/":
            target = WEB_DIR / "index.html"
        else:
            rel = req_path.lstrip("/")
            target = _resolve_under(WEB_DIR, rel)
        if target is None:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        self._serve_file(target, head_only=head_only)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        req_path = unquote(parsed.path)

        if req_path == "/api/upload":
            self._handle_upload()
        elif req_path == "/api/transcode":
            self._handle_transcode()
        elif req_path == "/api/sanitize":
            self._handle_sanitize()
        elif req_path == "/api/media/delete":
            self._handle_media_delete()
        elif req_path == "/api/autosave":
            self._handle_autosave_post()
        elif req_path == "/api/projects":
            self._handle_project_save()
        elif req_path == "/api/projects/delete":
            self._handle_project_delete()
        elif req_path == "/api/reset":
            self._handle_reset()
        else:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Unknown endpoint"})

    def _handle_media_delete(self) -> None:
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        raw_path = str(body.get("path") or "").strip().lstrip("/")
        if not raw_path.startswith("samples/uploads/"):
            self._send_json(
                HTTPStatus.FORBIDDEN,
                {"ok": False, "error": "Only files under samples/uploads/ may be deleted"},
            )
            return

        sub_rel = raw_path.removeprefix("samples/uploads/")
        target = _resolve_under(UPLOADS_DIR, sub_rel)
        if target is None or target == UPLOADS_DIR.resolve() or target.is_dir():
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Invalid delete target"})
            return

        target.unlink(missing_ok=True)
        self._send_json(HTTPStatus.OK, {"ok": True, "deleted": raw_path})

    def _handle_upload(self) -> None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Empty upload body"})
            return

        raw_body = self.rfile.read(length)
        content_type = self.headers.get("Content-Type", "")
        filename = self.headers.get("X-Filename", "")
        file_bytes = raw_body

        if content_type.startswith("multipart/form-data"):
            header_block = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
            msg = BytesParser(policy=email_policy).parsebytes(header_block + raw_body)
            found = False
            for part in msg.iter_parts():
                part_name = part.get_filename()
                if part_name is not None or part.get_param("name", header="Content-Disposition") == "file":
                    filename = part_name or filename or "upload.mp4"
                    file_bytes = part.get_payload(decode=True) or b""
                    found = True
                    break
            if not found:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "No file part in multipart upload"})
                return

        safe_name = _safe_filename(filename or "upload.mp4")
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        dest = UPLOADS_DIR / safe_name
        dest.write_bytes(file_bytes)

        try:
            probe = _probe_media(dest)
        except (subprocess.SubprocessError, json.JSONDecodeError) as exc:
            dest.unlink(missing_ok=True)
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid media file: {exc}"})
            return

        rel = dest.relative_to(REPO_ROOT).as_posix()
        ext = dest.suffix.lower()
        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "filename": safe_name,
                "path": rel,
                "url": f"/{rel}",
                "size": dest.stat().st_size,
                "media_type": "audio" if ext in AUDIO_EXTS else "video",
                "probe": probe,
            },
        )

    def _handle_transcode(self) -> None:
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        v1_raw = body.get("v1")
        v2_raw = body.get("v2")
        a1_raw = body.get("a1")
        a2_raw = body.get("a2")
        a3_raw = body.get("a3")
        if v1_raw is not None and not isinstance(v1_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'v1' must be an array"})
            return
        if v2_raw is not None and not isinstance(v2_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'v2' must be an array"})
            return
        if a1_raw is not None and not isinstance(a1_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'a1' must be an array"})
            return
        if a2_raw is not None and not isinstance(a2_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'a2' must be an array"})
            return
        if a3_raw is not None and not isinstance(a3_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'a3' must be an array"})
            return

        muted_tracks_raw = body.get("muted_tracks")
        if muted_tracks_raw is not None and not isinstance(muted_tracks_raw, dict):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'muted_tracks' must be an object"})
            return
        muted_tracks = {
            k: bool((muted_tracks_raw or {}).get(k, False))
            for k in ("v1", "v2", "a1", "a2", "a3", "fx")
        }

        clips_raw = body.get("clips")
        if clips_raw is not None and not isinstance(clips_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'clips' must be an array"})
            return

        nle_tracks: dict[str, list[dict[str, Any]]] | None = None
        parsed_clips: list[dict[str, Any]] = []
        input_path: Path | None = None
        mosh_b_path: Path | None = None
        expected_duration = 0.0

        use_nle = v1_raw is not None or bool(v2_raw) or bool(a1_raw) or bool(a2_raw) or bool(a3_raw)
        if use_nle:
            try:
                parsed_v1 = [_parse_v1_clip(i, item) for i, item in enumerate(v1_raw or [])]
                parsed_v2 = [_parse_v2_clip(i, item) for i, item in enumerate(v2_raw or [])]
                parsed_a1 = [_parse_audio_clip("A1", i, item) for i, item in enumerate(a1_raw or [])]
                parsed_a2 = [_parse_audio_clip("A2", i, item) for i, item in enumerate(a2_raw or [])]
                parsed_a3 = [_parse_audio_clip("A3", i, item) for i, item in enumerate(a3_raw or [])]
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
                return
            if not parsed_v1 and not parsed_v2 and not parsed_a1 and not parsed_a2 and not parsed_a3:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "NLE timeline has no clips"})
                return
            nle_tracks = {
                "v1": parsed_v1,
                "v2": parsed_v2,
                "a1": parsed_a1,
                "a2": parsed_a2,
                "a3": parsed_a3,
            }
            v1_dur = _v1_total_end(parsed_v1)
            v2_end = max((c["timeline_start"] + c["effective_dur"] for c in parsed_v2), default=0.0)
            a1_end = max((c["timeline_start"] + c["effective_dur"] for c in parsed_a1), default=0.0)
            a2_end = max((c["timeline_start"] + c["effective_dur"] for c in parsed_a2), default=0.0)
            a3_end = max((c["timeline_start"] + c["effective_dur"] for c in parsed_a3), default=0.0)
            expected_duration = max(v1_dur, v2_end, a1_end, a2_end, a3_end)
        elif isinstance(clips_raw, list) and len(clips_raw) >= 1:
            for idx, item in enumerate(clips_raw):
                if not isinstance(item, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} must be an object"})
                    return
                clip_rel = str(item.get("path") or "").strip()
                if not clip_rel:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} missing path"})
                    return
                clip_path = _resolve_sample_path(clip_rel)
                if clip_path is None or not clip_path.is_file():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} not found: {clip_rel}"})
                    return
                try:
                    w, h, dur, _has_video, has_audio = _extract_media_info(clip_path)
                except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Failed to probe clip {idx}: {exc}"})
                    return
                if dur <= 0.0:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} has invalid duration"})
                    return
                try:
                    in_sec = max(0.0, float(item.get("in_sec") if item.get("in_sec") is not None else 0.0))
                    out_val = item.get("out_sec")
                    out_sec = dur if out_val is None else min(dur, float(out_val))
                    bloom = float(item.get("bloom") if item.get("bloom") is not None else 0.75)
                except (TypeError, ValueError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid clip {idx} timing/bloom: {exc}"})
                    return
                if out_sec <= in_sec + 0.01:
                    self._send_json(
                        HTTPStatus.BAD_REQUEST,
                        {"ok": False, "error": f"Clip {idx} out_sec ({out_sec:.3f}) must exceed in_sec ({in_sec:.3f})"},
                    )
                    return
                parsed_clips.append(
                    {
                        "path": clip_path,
                        "width": w,
                        "height": h,
                        "dur": dur,
                        "has_audio": has_audio,
                        "in_sec": in_sec,
                        "out_sec": out_sec,
                        "clip_dur": out_sec - in_sec,
                        "mosh_after": bool(item.get("mosh_after", False)),
                        "bloom": max(0.0, min(1.0, bloom)),
                    }
                )
            expected_duration = sum(c["clip_dur"] for c in parsed_clips)
        else:
            input_rel = str(body.get("input", "samples/source.mp4")).lstrip("/")
            input_path = _resolve_sample_path(input_rel)
            if input_path is None or not input_path.is_file():
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Input file not found: {input_rel}"})
                return
            expected_duration = _get_media_duration(input_path) or 0.0

            mosh_b_rel = str(body.get("mosh_b") or "").strip()
            if mosh_b_rel:
                mosh_b_path = _resolve_sample_path(mosh_b_rel)
                if mosh_b_path is None or not mosh_b_path.is_file():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip B file not found: {mosh_b_rel}"})
                    return
                expected_duration += _get_media_duration(mosh_b_path) or 0.0

        codec = str(body.get("codec", "libx264"))
        if codec not in ("libx264", "mpeg4", "libvpx"):
            codec = "libx264"

        try:
            seed = int(body.get("seed", 42))
            elf_intensity = float(body.get("elf_intensity", 0.25))
        except (TypeError, ValueError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid numeric parameter: {exc}"})
            return

        elf_mode = body.get("elf_mode", "none")
        elf_libs = body.get("elf_libs")
        fx_muted = muted_tracks.get("fx", False)
        use_hooks = False if fx_muted else bool(body.get("use_hooks", True))
        hooks = {} if fx_muted else (body.get("hooks") or {})
        if fx_muted:
            segments_str = ""
        else:
            try:
                segments_str = _serialize_segments(
                    body.get("segments"),
                    hooks,
                    global_keyframes=body.get("global_keyframes"),
                    total_dur=expected_duration,
                )
            except (TypeError, ValueError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid segments: {exc}"})
                return

        job_id = uuid.uuid4().hex[:12]
        with JOBS_LOCK:
            _prune_jobs_locked()
            JOBS[job_id] = {
                "job_id": job_id,
                "status": "running",
                "stage": "preparing",
                "progress": 0.0,
                "result": None,
                "created_at": time.time(),
            }

        params = {
            "nle_tracks": nle_tracks,
            "muted_tracks": muted_tracks,
            "parsed_clips": parsed_clips,
            "input_path": input_path,
            "mosh_b_path": mosh_b_path,
            "codec": codec,
            "seed": seed,
            "elf_mode": elf_mode,
            "elf_intensity": elf_intensity,
            "elf_libs": elf_libs,
            "use_hooks": use_hooks,
            "hooks": hooks,
            "segments_str": segments_str,
            "expected_duration": expected_duration,
            "sanitize": bool(body.get("sanitize", False)),
        }
        worker = threading.Thread(target=_run_transcode_job, args=(job_id, params), daemon=True)
        worker.start()

        self._send_json(HTTPStatus.OK, {"ok": True, "job_id": job_id})

    def _handle_sanitize(self) -> None:
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        raw_filename = str(body.get("filename") or "").strip().lstrip("/")
        if raw_filename.startswith("samples/ui_outputs/"):
            raw_filename = raw_filename.removeprefix("samples/ui_outputs/")
        if not raw_filename:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing 'filename'"})
            return

        src_path = _resolve_under(UI_OUTPUTS_DIR, raw_filename)
        if src_path is None or not src_path.is_file():
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Output file not found: {raw_filename}"})
            return

        job_id = uuid.uuid4().hex[:12]
        with JOBS_LOCK:
            _prune_jobs_locked()
            JOBS[job_id] = {
                "job_id": job_id,
                "status": "running",
                "stage": "sanitizing",
                "progress": 0.0,
                "result": None,
                "created_at": time.time(),
            }

        worker = threading.Thread(target=_run_sanitize_job, args=(job_id, src_path), daemon=True)
        worker.start()
        self._send_json(HTTPStatus.OK, {"ok": True, "job_id": job_id})

    def _handle_autosave_get(self) -> None:
        sid, set_cookie = _get_or_create_sid(self)
        headers = {"Set-Cookie": set_cookie} if set_cookie else None
        target = AUTOSAVE_DIR / f"{sid}.json"
        project: dict[str, Any] | None = None
        if target.is_file():
            try:
                data = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    inner = data.get("project")
                    project = inner if isinstance(inner, dict) else data
            except (OSError, json.JSONDecodeError):
                project = None
        self._send_json(HTTPStatus.OK, {"ok": True, "project": project}, extra_headers=headers)

    def _handle_autosave_post(self) -> None:
        sid, set_cookie = _get_or_create_sid(self)
        headers = {"Set-Cookie": set_cookie} if set_cookie else None
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"}, extra_headers=headers)
            return

        project = body.get("project") if isinstance(body, dict) else None
        if not isinstance(project, dict):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'project' must be an object"}, extra_headers=headers)
            return

        target = AUTOSAVE_DIR / f"{sid}.json"
        payload = {
            "updated_at": time.time(),
            "project": project,
        }
        _atomic_write_json(target, payload)
        self._send_json(HTTPStatus.OK, {"ok": True}, extra_headers=headers)

    def _handle_project_save(self) -> None:
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        raw_name = str(body.get("name") or "").strip()
        project = body.get("project")
        if not raw_name:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing project name"})
            return
        if not isinstance(project, dict):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'project' must be an object"})
            return

        filename, target = _resolve_project_path(raw_name)
        if filename is None or target is None:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid project name"})
            return

        payload = {
            "name": raw_name,
            "updated_at": time.time(),
            "project": project,
        }
        _atomic_write_json(target, payload)
        self._send_json(HTTPStatus.OK, {"ok": True, "name": raw_name, "filename": filename})

    def _handle_project_delete(self) -> None:
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        raw_name = str(body.get("name") or "").strip()
        filename, target = _resolve_project_path(raw_name)
        if filename is None or target is None:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid project name"})
            return

        target.unlink(missing_ok=True)
        self._send_json(HTTPStatus.OK, {"ok": True, "filename": filename})

    def _handle_reset(self) -> None:
        with INIT_LOCK:
            proc = subprocess.run(
                [sys.executable, str(CORRU_CLI), "reset"],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                timeout=30,
            )
        self._send_json(
            HTTPStatus.OK,
            {
                "ok": proc.returncode == 0,
                "stdout": proc.stdout or "",
                "stderr": proc.stderr or "",
            },
        )


def run_server(host: str = "127.0.0.1", port: int = 8765) -> int:
    server = ThreadingHTTPServer((host, port), CorruHandler)
    print(f"[corru] Web UI listening on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[corru] Shutting down Web UI server.", flush=True)
    finally:
        server.server_close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the corru Web UI HTTP server.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    args = parser.parse_args()
    return run_server(host=args.host, port=args.port)


if __name__ == "__main__":
    raise SystemExit(main())
