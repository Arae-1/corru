"""Configuration, constants, path helpers, and easing math for corru Web UI."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import sys
import tempfile
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
WEB_DIR = REPO_ROOT / "web"
HOOKS_SCHEMA_PATH = WEB_DIR / "hooks_schema.json"
PRESETS_PATH = REPO_ROOT / "presets" / "presets.json"
CORRU_CLI = REPO_ROOT / "corru"
SAMPLES_DIR = REPO_ROOT / "samples"
UPLOADS_DIR = SAMPLES_DIR / "uploads"
UI_OUTPUTS_DIR = SAMPLES_DIR / "ui_outputs"
PROJECTS_DIR = REPO_ROOT / "projects"
AUTOSAVE_DIR = PROJECTS_DIR / ".autosave"
WORK_DIR = REPO_ROOT / "work"
BASELINE_DIR = WORK_DIR / "baseline"
JOBS_WORK_DIR = WORK_DIR / "jobs"
SYSTEM_FFMPEG = Path("/usr/bin/ffmpeg")
SYSTEM_FFPROBE = Path("/usr/bin/ffprobe")

SID_RE = re.compile(r"^[a-f0-9]{16,32}$")
FFMPEG_TIME_RE = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")

MAX_JOBS = 50
MAX_UI_OUTPUTS = 50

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

def load_hooks_schema() -> list[dict[str, Any]]:
    """Load the authoritative 50-hook schema from web/hooks_schema.json."""
    raw = json.loads(HOOKS_SCHEMA_PATH.read_text(encoding="utf-8"))
    hooks = raw.get("hooks", raw) if isinstance(raw, dict) else raw
    if not isinstance(hooks, list):
        raise ValueError(f"Invalid hooks schema in {HOOKS_SCHEMA_PATH}")
    return hooks


HOOK_SCHEMA: list[dict[str, Any]] = load_hooks_schema()
HOOK_BY_KEY: dict[str, dict[str, Any]] = {entry["key"]: entry for entry in HOOK_SCHEMA}
HOOK_ENV_MAP: dict[str, str] = {entry["key"]: entry["env"] for entry in HOOK_SCHEMA}
HOOK_FIELDS: list[str] = [entry["key"] for entry in HOOK_SCHEMA]


def hook_default(field: str) -> float:
    """Return the schema default value for a hook field (0.0 if unknown)."""
    entry = HOOK_BY_KEY.get(field)
    return float(entry.get("default", 0.0)) if entry else 0.0

VIDEO_EXTS = {".mp4", ".mkv", ".webm", ".mov", ".avi"}
AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}
MEDIA_EXTS = VIDEO_EXTS | AUDIO_EXTS | IMAGE_EXTS


def resolve_target_libs(requested: list[str] | None = None) -> list[str]:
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


def apply_ease(u: float, ease: str) -> float:
    """Apply a normalized easing curve (linear, ease_in, ease_out, hold) to u in [0, 1]."""
    u = max(0.0, min(1.0, float(u)))
    if ease == "ease_in":
        return u * u
    if ease == "ease_out":
        return 1.0 - (1.0 - u) * (1.0 - u)
    if ease == "hold":
        return 1.0 if u >= 0.9999 else 0.0
    return u


def safe_filename(name: str, default: str = "upload.mp4") -> str:
    """Sanitize a filename to ASCII alphanumerics, dots, underscores, and hyphens."""
    base = Path(name).name
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return cleaned or default


def resolve_under(base_dir: Path, rel_path: str) -> Path | None:
    """Resolve rel_path under base_dir, returning None if it escapes base_dir."""
    try:
        candidate = (base_dir / rel_path).resolve()
        base_resolved = base_dir.resolve()
        if candidate == base_resolved or base_resolved in candidate.parents:
            return candidate
    except OSError:
        return None
    return None


def resolve_sample_path(rel_path: str) -> Path | None:
    """Resolve a relative sample path under SAMPLES_DIR."""
    cleaned = str(rel_path or "").strip().lstrip("/")
    if not cleaned:
        return None
    if cleaned.startswith("samples/"):
        cleaned = cleaned.removeprefix("samples/")
    return resolve_under(SAMPLES_DIR, cleaned)


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    """Atomically write a JSON-serializable dict to path."""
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
