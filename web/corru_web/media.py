"""Media probing, caching, sanitization, and quality metrics for corru Web UI."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import select
import subprocess
import threading
import time
from typing import Any, Callable

from .config import (
    AUDIO_EXTS,
    FFMPEG_TIME_RE,
    IMAGE_EXTS,
    MEDIA_EXTS,
    REPO_ROOT,
    SAMPLES_DIR,
    SYSTEM_FFMPEG,
    SYSTEM_FFPROBE,
    UPLOADS_DIR,
)

_CACHE_LOCK = threading.Lock()
_MAX_CACHE_ENTRIES = 512
_PROBE_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}
_DURATION_CACHE: dict[tuple[str, int, int], float | None] = {}

_ASTATS_RMS_RE = re.compile(r"RMS level dB:\s*([-+]?[0-9]+(?:\.[0-9]+)?|-inf)")


def _stat_key(path: Path) -> tuple[str, int, int] | None:
    try:
        st = path.stat()
        return (str(path), st.st_size, st.st_mtime_ns)
    except OSError:
        return None


def _parse_fps(raw_rate: Any) -> float | None:
    if not raw_rate or not isinstance(raw_rate, str):
        return None
    if "/" in raw_rate:
        num_s, _, den_s = raw_rate.partition("/")
        try:
            num, den = float(num_s), float(den_s)
            return (num / den) if den > 0.0 and num > 0.0 else None
        except ValueError:
            return None
    try:
        val = float(raw_rate)
        return val if val > 0.0 else None
    except ValueError:
        return None


def run_ffmpeg_streaming(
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
                    match = FFMPEG_TIME_RE.search(line)
                    if match:
                        h, m, s = match.groups()
                        secs = int(h) * 3600 + int(m) * 60 + float(s)
                        frac = min(1.0, max(0.0, secs / expected_duration))
                        on_progress(frac)
    finally:
        proc.stdout.close()

    returncode = proc.wait()
    if on_progress is not None and expected_duration and expected_duration > 0.0 and buf:
        match = FFMPEG_TIME_RE.search(buf)
        if match:
            h, m, s = match.groups()
            secs = int(h) * 3600 + int(m) * 60 + float(s)
            frac = min(1.0, max(0.0, secs / expected_duration))
            on_progress(frac)

    return returncode, "".join(collected)


def run_piped_ffmpeg_streaming(
    producer_cmd: list[str],
    consumer_cmd: list[str],
    *,
    cwd: Path | None = None,
    consumer_env: dict[str, str] | None = None,
    timeout: float = 120.0,
    expected_duration: float | None = None,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[int, str]:
    """Pipe producer_cmd stdout directly into consumer_cmd stdin and stream consumer progress."""
    producer = subprocess.Popen(
        producer_cmd,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert producer.stdout is not None
    assert producer.stderr is not None

    prod_err_chunks: list[bytes] = []

    def _drain_producer_stderr() -> None:
        try:
            while True:
                chunk = producer.stderr.read(4096)  # type: ignore[union-attr]
                if not chunk:
                    break
                prod_err_chunks.append(chunk)
        except OSError:
            pass

    err_thread = threading.Thread(target=_drain_producer_stderr, daemon=True)
    err_thread.start()

    consumer = subprocess.Popen(
        consumer_cmd,
        cwd=cwd,
        env=consumer_env,
        stdin=producer.stdout,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    # Close parent's copy of producer stdout so consumer owns the pipe and producer gets SIGPIPE if consumer exits.
    producer.stdout.close()
    assert consumer.stdout is not None
    fd = consumer.stdout.fileno()

    collected: list[str] = []
    buf = ""
    deadline = time.monotonic() + timeout

    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                consumer.kill()
                producer.kill()
                consumer.wait()
                producer.wait()
                raise subprocess.TimeoutExpired(consumer_cmd, timeout, output="".join(collected))

            ready, _, _ = select.select([fd], [], [], min(0.25, remaining))
            if not ready:
                if consumer.poll() is not None:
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
                    match = FFMPEG_TIME_RE.search(line)
                    if match:
                        h, m, s = match.groups()
                        secs = int(h) * 3600 + int(m) * 60 + float(s)
                        frac = min(1.0, max(0.0, secs / expected_duration))
                        on_progress(frac)
    finally:
        consumer.stdout.close()

    consumer_rc = consumer.wait()
    if producer.poll() is None and consumer_rc != 0:
        producer.terminate()
    try:
        producer_rc = producer.wait(timeout=10.0)
    except subprocess.TimeoutExpired:
        producer.kill()
        producer_rc = producer.wait()
    err_thread.join(timeout=2.0)

    if on_progress is not None and expected_duration and expected_duration > 0.0 and buf:
        match = FFMPEG_TIME_RE.search(buf)
        if match:
            h, m, s = match.groups()
            secs = int(h) * 3600 + int(m) * 60 + float(s)
            frac = min(1.0, max(0.0, secs / expected_duration))
            on_progress(frac)

    combined = "".join(collected)
    if producer_rc != 0 and consumer_rc == 0:
        prod_err = b"".join(prod_err_chunks).decode("utf-8", errors="replace").strip()
        if prod_err:
            combined = f"{prod_err}\n{combined}" if combined else prod_err
        return producer_rc, combined
    if producer_rc != 0 and consumer_rc != 0:
        prod_err = b"".join(prod_err_chunks).decode("utf-8", errors="replace").strip()
        if prod_err:
            combined = f"{prod_err}\n{combined}" if combined else prod_err
    return consumer_rc, combined


def ensure_sample_source() -> None:
    """Create a default samples/source.mp4 test clip if no MP4 inputs exist."""
    SAMPLES_DIR.mkdir(parents=True, exist_ok=True)
    has_mp4 = any(SAMPLES_DIR.glob("*.mp4")) or (
        UPLOADS_DIR.exists() and any(UPLOADS_DIR.glob("*.mp4"))
    )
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


def probe_media(path: Path) -> dict[str, Any]:
    """Run ffprobe on path with thread-safe stat-keyed caching."""
    key = _stat_key(path)
    if key is not None:
        with _CACHE_LOCK:
            cached = _PROBE_CACHE.get(key)
            if cached is not None:
                return cached

    cmd = [
        str(SYSTEM_FFPROBE),
        "-v",
        "error",
        "-show_entries",
        "format=duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,sample_aspect_ratio,r_frame_rate,pix_fmt,sample_rate,channels:stream_side_data=rotation:stream_tags=rotate",
        "-of",
        "json",
        str(path),
    ]
    res = subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=15)
    data = json.loads(res.stdout)

    if key is not None:
        raw_dur = data.get("format", {}).get("duration")
        dur = round(float(raw_dur), 3) if raw_dur is not None else None
        with _CACHE_LOCK:
            if len(_PROBE_CACHE) >= _MAX_CACHE_ENTRIES:
                _PROBE_CACHE.pop(next(iter(_PROBE_CACHE)))
            _PROBE_CACHE[key] = data
            if len(_DURATION_CACHE) >= _MAX_CACHE_ENTRIES:
                _DURATION_CACHE.pop(next(iter(_DURATION_CACHE)))
            _DURATION_CACHE[key] = dur

    return data


def get_media_duration(path: Path) -> float | None:
    """Return cached media duration in seconds, probing only on cache miss."""
    key = _stat_key(path)
    if key is None:
        return None
    with _CACHE_LOCK:
        if key in _DURATION_CACHE:
            return _DURATION_CACHE[key]
        cached_probe = _PROBE_CACHE.get(key)
        if cached_probe is not None:
            raw_dur = cached_probe.get("format", {}).get("duration")
            dur = round(float(raw_dur), 3) if raw_dur is not None else None
            _DURATION_CACHE[key] = dur
            return dur

    dur = None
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

    with _CACHE_LOCK:
        if len(_DURATION_CACHE) >= _MAX_CACHE_ENTRIES:
            _DURATION_CACHE.pop(next(iter(_DURATION_CACHE)))
        _DURATION_CACHE[key] = dur
    return dur


def _extract_display_dimensions(v_stream: dict[str, Any] | None) -> tuple[int, int]:
    """Return even display (width, height) applying SAR and stream rotation, or (0, 0)."""
    if not v_stream:
        return 0, 0
    try:
        w = int(v_stream.get("width") or 0)
        h = int(v_stream.get("height") or 0)
    except (TypeError, ValueError):
        return 0, 0
    if w <= 0 or h <= 0:
        return 0, 0

    sar_raw = str(v_stream.get("sample_aspect_ratio") or "").strip()
    if sar_raw and sar_raw not in ("0:1", "N/A", "1:1") and ":" in sar_raw:
        try:
            num_s, den_s = sar_raw.split(":", 1)
            num, den = float(num_s), float(den_s)
            if num > 0 and den > 0 and abs(num / den - 1.0) > 0.01:
                w = max(2, int(round(w * num / den)))
        except (ValueError, ZeroDivisionError):
            pass

    rot_val: float | None = None
    for sd in v_stream.get("side_data_list") or []:
        if isinstance(sd, dict) and sd.get("rotation") is not None:
            try:
                rot_val = float(sd["rotation"])
                break
            except (TypeError, ValueError):
                pass
    if rot_val is None:
        tags = v_stream.get("tags")
        if isinstance(tags, dict) and tags.get("rotate") is not None:
            try:
                rot_val = float(tags["rotate"])
            except (TypeError, ValueError):
                pass

    if rot_val is not None and abs(round(rot_val)) % 180 == 90:
        w, h = h, w

    w = max(2, int(round(w)) & ~1)
    h = max(2, int(round(h)) & ~1)
    return w, h


def _safe_probe_media(path: Path) -> dict[str, Any] | None:
    """Probe media file and return cached dict, or None on error."""
    try:
        return probe_media(path)
    except (subprocess.SubprocessError, ValueError, OSError):
        return None


def extract_media_details(path: Path) -> dict[str, Any]:
    """Extract normalized video/audio stream metadata from probe_media."""
    probe = probe_media(path)
    streams = probe.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    has_video = v_stream is not None
    w, h = _extract_display_dimensions(v_stream)
    raw_dur = probe.get("format", {}).get("duration")
    dur = float(raw_dur) if raw_dur is not None else 0.0
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    fps = _parse_fps((v_stream or {}).get("r_frame_rate"))
    pix_fmt = (v_stream or {}).get("pix_fmt")
    return {
        "width": w,
        "height": h,
        "dur": dur,
        "has_video": has_video,
        "has_audio": has_audio,
        "is_image": path.suffix.lower() in IMAGE_EXTS,
        "fps": fps,
        "pix_fmt": str(pix_fmt) if pix_fmt else None,
    }


def extract_media_info(path: Path) -> tuple[int, int, float, bool, bool]:
    """Return (width, height, duration, has_video, has_audio) for path."""
    info = extract_media_details(path)
    return info["width"], info["height"], info["dur"], info["has_video"], info["has_audio"]


def list_inputs() -> list[dict[str, Any]]:
    """List available sample and uploaded media files with cached metadata."""
    ensure_sample_source()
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

    valid_paths: list[Path] = []
    for path in candidates:
        if not path.is_file() or path.suffix.lower() not in MEDIA_EXTS or path in seen:
            continue
        seen.add(path)
        valid_paths.append(path)

    uncached: list[Path] = []
    with _CACHE_LOCK:
        for path in valid_paths:
            key = _stat_key(path)
            if key is not None and key not in _PROBE_CACHE:
                uncached.append(path)

    if len(uncached) == 1:
        _safe_probe_media(uncached[0])
    elif len(uncached) > 1:
        with ThreadPoolExecutor(max_workers=min(8, len(uncached))) as pool:
            list(pool.map(_safe_probe_media, uncached))

    for path in valid_paths:
        rel = path.relative_to(REPO_ROOT).as_posix()
        ext = path.suffix.lower()
        w = 0
        h = 0
        if ext not in AUDIO_EXTS:
            key = _stat_key(path)
            probe = None
            if key is not None:
                with _CACHE_LOCK:
                    probe = _PROBE_CACHE.get(key)
            if probe is not None:
                v_stream = next(
                    (s for s in probe.get("streams", []) if s.get("codec_type") == "video"),
                    None,
                )
                w, h = _extract_display_dimensions(v_stream)
        items.append(
            {
                "name": path.name if path.parent == SAMPLES_DIR else f"uploads/{path.name}",
                "path": rel,
                "url": f"/{rel}",
                "size": path.stat().st_size,
                "duration": 3.0 if ext in IMAGE_EXTS else get_media_duration(path),
                "width": w,
                "height": h,
                "media_type": "image" if ext in IMAGE_EXTS else ("audio" if ext in AUDIO_EXTS else "video"),
            }
        )
    return items


def sanitize_media_file(
    src_path: Path,
    dst_path: Path,
    expected_dur: float = 0.0,
    progress_start: float = 0.82,
    progress_end: float = 0.95,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[int, str]:
    """Re-encode media with clean system ffmpeg (no LD_PRELOAD/LD_LIBRARY_PATH) for browser/Discord compatibility."""
    clean_env = os.environ.copy()
    clean_env.pop("LD_PRELOAD", None)
    clean_env.pop("LD_LIBRARY_PATH", None)

    dur = float(expected_dur or 0.0)
    if dur <= 0.0:
        dur = get_media_duration(src_path) or 0.0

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
        "-threads",
        "0",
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

    def _scaled_progress(frac: float) -> None:
        if on_progress is not None:
            on_progress(round(progress_start + (progress_end - progress_start) * frac, 4))

    return run_ffmpeg_streaming(
        cmd,
        cwd=REPO_ROOT,
        env=clean_env,
        timeout=120.0,
        expected_duration=dur,
        on_progress=_scaled_progress if on_progress is not None else None,
    )


def measure_psnr_ssim(distorted: Path, reference: Path) -> tuple[float | None, float | None]:
    """Compute PSNR (dB) and SSIM between distorted and reference videos."""
    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-threads",
        "0",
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
    psnr_match = re.search(
        r"PSNR\s+y:[0-9.]+\s+u:[0-9.]+\s+v:[0-9.]+\s+average:([0-9.]+|inf)",
        res.stderr,
    )
    ssim_match = re.search(
        r"SSIM\s+Y:[0-9.]+\s+\([^)]+\)\s+U:[0-9.]+\s+\([^)]+\)\s+V:[0-9.]+\s+\([^)]+\)\s+All:([0-9.]+)",
        res.stderr,
    )
    psnr_val: float | None = None
    if psnr_match:
        raw = psnr_match.group(1)
        psnr_val = None if raw == "inf" else round(float(raw), 3)
    ssim_val = round(float(ssim_match.group(1)), 5) if ssim_match else None
    return psnr_val, ssim_val


def measure_audio_rms(distorted: Path, reference: Path) -> float | None:
    """Compute linear RMS difference between distorted and reference audio via FFmpeg astats."""
    cmd = [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-threads",
        "0",
        "-i",
        str(distorted),
        "-i",
        str(reference),
        "-filter_complex",
        "[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono[a0];"
        "[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,volume=-1[a1];"
        "[a0][a1]amix=inputs=2:duration=shortest:normalize=0,"
        "astats=measure_perchannel=0:measure_overall=RMS_level",
        "-vn",
        "-f",
        "null",
        "-",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if res.returncode != 0:
        return None
    matches = _ASTATS_RMS_RE.findall(res.stderr)
    if not matches:
        return None
    raw_db = matches[-1]
    if raw_db == "-inf":
        return 0.0
    try:
        db = float(raw_db)
    except ValueError:
        return None
    return round(10.0 ** (db / 20.0), 6)
