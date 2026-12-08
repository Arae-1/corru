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
import subprocess
import sys
import threading
import time
from typing import Any
from urllib.parse import unquote, urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
PRESETS_PATH = REPO_ROOT / "presets" / "presets.json"
CORRU_CLI = REPO_ROOT / "corru"
SAMPLES_DIR = REPO_ROOT / "samples"
UPLOADS_DIR = SAMPLES_DIR / "uploads"
UI_OUTPUTS_DIR = SAMPLES_DIR / "ui_outputs"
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
    "audio_packet",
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

MEDIA_EXTS = {".mp4", ".mkv", ".webm", ".mov", ".avi"}
CORRU_LOCK = threading.Lock()
_INPUT_DURATION_CACHE: dict[tuple[str, int, int], float | None] = {}


def _serialize_segments(raw_segments: Any, global_hooks: dict[str, Any]) -> str:
    """Serialize request segments list or string into CORRU_SEGMENTS format."""
    if not raw_segments:
        return ""
    if isinstance(raw_segments, str):
        return raw_segments.strip()
    if not isinstance(raw_segments, list):
        raise ValueError("segments must be a list or string")

    parts: list[str] = []
    for seg in raw_segments:
        if not isinstance(seg, dict):
            raise ValueError("each segment must be an object")
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", 0.0))
        if end <= start:
            raise ValueError(f"segment end ({end}) must be greater than start ({start})")

        mode = str(seg.get("mode", "none")).strip()
        if mode == "none":
            spec = "none"
        elif mode == "preset":
            preset_name = str(seg.get("preset") or "").strip()
            if not preset_name:
                raise ValueError("preset segment requires a preset name")
            spec = f"preset={preset_name}"
        elif mode in ("sliders", "current", "custom"):
            seg_hooks = seg.get("hooks") if isinstance(seg.get("hooks"), dict) else global_hooks
            kvs: list[str] = []
            intensity_val = seg_hooks.get("intensity", seg_hooks.get("CORRU_INTENSITY"))
            if intensity_val is not None:
                kvs.append(f"intensity={float(intensity_val)}")
            for field in HOOK_FIELDS:
                val = seg_hooks.get(field, seg_hooks.get(f"CORRU_{field.upper()}"))
                if val is not None and float(val) > 0.0:
                    kvs.append(f"{field}={float(val)}")
            spec = ",".join(kvs) if kvs else "none"
        else:
            raise ValueError(f"unknown segment mode: {mode}")

        parts.append(f"{start:g}-{end:g}:{spec}")
    return ";".join(parts)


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


def _extract_media_info(path: Path) -> tuple[int, int, float, bool]:
    probe = _probe_media(path)
    streams = probe.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), {})
    w = int(v_stream.get("width") or 640)
    h = int(v_stream.get("height") or 360)
    w = max(2, w & ~1)
    h = max(2, h & ~1)
    raw_dur = probe.get("format", {}).get("duration")
    dur = float(raw_dur) if raw_dur is not None else 0.0
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    return w, h, dur, has_audio


def _concat_mosh_inputs(clip_a: Path, clip_b: Path, out_path: Path) -> tuple[float, str | None]:
    w_a, h_a, dur_a, has_aud_a = _extract_media_info(clip_a)
    _w_b, _h_b, dur_b, has_aud_b = _extract_media_info(clip_b)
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
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if res.returncode != 0 or not out_path.is_file():
        return dur_a, res.stderr or res.stdout or f"Pre-concat ffmpeg exited with code {res.returncode}"
    return dur_a, None


def _concat_sequence_clips(
    parsed_clips: list[dict[str, Any]], out_path: Path
) -> tuple[str | None, str | None]:
    w0 = parsed_clips[0]["width"]
    h0 = parsed_clips[0]["height"]

    cmd: list[str] = [str(SYSTEM_FFMPEG), "-hide_banner", "-y"]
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
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if res.returncode != 0 or not out_path.is_file():
        return None, res.stderr or res.stdout or f"Sequence pre-concat ffmpeg exited with code {res.returncode}"

    cum_t = 0.0
    cut_specs: list[str] = []
    for idx, c in enumerate(parsed_clips):
        cum_t += c["clip_dur"]
        if c["mosh_after"] and idx < n - 1:
            cut_specs.append(f"{cum_t:.3f}:{c['bloom']:.2f}")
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
        items.append(
            {
                "name": path.name if path.parent == SAMPLES_DIR else f"uploads/{path.name}",
                "path": rel,
                "url": f"/{rel}",
                "size": path.stat().st_size,
                "duration": _get_media_duration(path),
            }
        )
    return items


class CorruHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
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
        elif req_path == "/api/reset":
            self._handle_reset()
        else:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Unknown endpoint"})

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
        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "filename": safe_name,
                "path": rel,
                "url": f"/{rel}",
                "size": dest.stat().st_size,
                "probe": probe,
            },
        )

    def _handle_transcode(self) -> None:
        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        clips_raw = body.get("clips")
        if clips_raw is not None and not isinstance(clips_raw, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "'clips' must be an array"})
            return

        parsed_clips: list[dict[str, Any]] = []
        if isinstance(clips_raw, list) and len(clips_raw) >= 1:
            for idx, item in enumerate(clips_raw):
                if not isinstance(item, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} must be an object"})
                    return
                clip_rel = str(item.get("path") or "").strip().lstrip("/")
                if not clip_rel:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} missing path"})
                    return
                if clip_rel.startswith("samples/"):
                    clip_path = _resolve_under(SAMPLES_DIR, clip_rel.removeprefix("samples/"))
                else:
                    clip_path = _resolve_under(SAMPLES_DIR, clip_rel)
                if clip_path is None or not clip_path.is_file():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} not found: {clip_rel}"})
                    return
                try:
                    w, h, dur, has_audio = _extract_media_info(clip_path)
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
        else:
            input_rel = str(body.get("input", "samples/source.mp4")).lstrip("/")
            if input_rel.startswith("samples/"):
                input_path = _resolve_under(SAMPLES_DIR, input_rel.removeprefix("samples/"))
            else:
                input_path = _resolve_under(SAMPLES_DIR, input_rel)
            if input_path is None or not input_path.is_file():
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Input file not found: {input_rel}"})
                return

            mosh_b_rel = str(body.get("mosh_b") or "").strip().lstrip("/")
            mosh_b_path: Path | None = None
            if mosh_b_rel:
                if mosh_b_rel.startswith("samples/"):
                    mosh_b_path = _resolve_under(SAMPLES_DIR, mosh_b_rel.removeprefix("samples/"))
                else:
                    mosh_b_path = _resolve_under(SAMPLES_DIR, mosh_b_rel)
                if mosh_b_path is None or not mosh_b_path.is_file():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip B file not found: {mosh_b_rel}"})
                    return

        codec = str(body.get("codec", "libx264"))
        if codec not in ("libx264", "mpeg4", "libvpx"):
            codec = "libx264"

        seed = int(body.get("seed", 42))
        elf_mode = body.get("elf_mode", "none")
        elf_intensity = float(body.get("elf_intensity", 0.25))
        elf_libs = body.get("elf_libs")
        use_hooks = bool(body.get("use_hooks", True))
        hooks = body.get("hooks") or {}
        try:
            segments_str = _serialize_segments(body.get("segments"), hooks)
        except (TypeError, ValueError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid segments: {exc}"})
            return

        UI_OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
        ts_ms = int(time.time() * 1000)
        ext = "webm" if codec == "libvpx" else "mp4"
        out_name = f"out_{ts_ms}_{seed}.{ext}"
        out_path = UI_OUTPUTS_DIR / out_name

        concat_path: Path | None = None
        transcode_input: Path
        mosh_cut: float | None = None
        mosh_cuts_str: str | None = None
        try:
            if parsed_clips:
                if (
                    len(parsed_clips) == 1
                    and parsed_clips[0]["in_sec"] <= 0.01
                    and parsed_clips[0]["out_sec"] >= parsed_clips[0]["dur"] - 0.01
                ):
                    transcode_input = parsed_clips[0]["path"]
                else:
                    concat_path = UI_OUTPUTS_DIR / f"_seq_{ts_ms}.mp4"
                    try:
                        mosh_cuts_str, seq_err = _concat_sequence_clips(parsed_clips, concat_path)
                    except (subprocess.SubprocessError, ValueError, OSError) as exc:
                        self._send_json(HTTPStatus.OK, {"ok": False, "error": f"Sequence pre-concat failed: {exc}"})
                        return
                    if seq_err is not None:
                        self._send_json(HTTPStatus.OK, {"ok": False, "error": "Sequence pre-concat failed", "stderr": seq_err})
                        return
                    transcode_input = concat_path
            else:
                transcode_input = input_path
                if mosh_b_path is not None:
                    concat_path = UI_OUTPUTS_DIR / f"_mosh_concat_{ts_ms}_{seed}.mp4"
                    try:
                        dur_a, concat_err = _concat_mosh_inputs(input_path, mosh_b_path, concat_path)
                    except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
                        self._send_json(HTTPStatus.OK, {"ok": False, "error": f"A->B pre-concat failed: {exc}"})
                        return
                    if concat_err is not None:
                        self._send_json(HTTPStatus.OK, {"ok": False, "error": "A->B pre-concat failed", "stderr": concat_err})
                        return
                    transcode_input = concat_path
                    mosh_cut = dur_a

            cmd = [sys.executable, str(CORRU_CLI), "run", "--seed", str(seed), "--verbose"]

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

            if not use_hooks:
                cmd.append("--no-hooks")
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

            cmd.extend(["--", "-hide_banner", "-y", "-i", str(transcode_input), *ff_codec, str(out_path)])

            with CORRU_LOCK:
                try:
                    proc = subprocess.run(cmd, cwd=REPO_ROOT, capture_output=True, text=True, timeout=60)
                except subprocess.TimeoutExpired as exc:
                    stderr = exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
                    self._send_json(HTTPStatus.OK, {"ok": False, "error": "Transcode timed out after 60s", "stderr": stderr})
                    return

            if proc.returncode != 0 or not out_path.is_file():
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": False,
                        "error": f"FFmpeg exited with code {proc.returncode}",
                        "stderr": proc.stderr or proc.stdout or "",
                    },
                )
                return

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

            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "output_url": f"/{rel_out}",
                    "filename": out_name,
                    "size": out_path.stat().st_size,
                    "duration": duration,
                    "probe": probe,
                    "stderr": proc.stderr or "",
                    "metrics": {
                        "psnr_db": psnr_db,
                        "ssim": ssim,
                        "aud_rms": aud_rms,
                    },
                },
            )
        finally:
            if concat_path is not None:
                concat_path.unlink(missing_ok=True)

    def _handle_reset(self) -> None:
        with CORRU_LOCK:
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
