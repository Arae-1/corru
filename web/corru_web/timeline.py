"""Timeline parsing, segment serialization, and FFmpeg NLE/datamosh graph builder."""

from __future__ import annotations

import json
import math
from pathlib import Path
import subprocess
from typing import Any, Callable

from .config import HOOK_FIELDS, IMAGE_EXTS, SYSTEM_FFMPEG, apply_ease, hook_default, resolve_sample_path
from .media import extract_media_details, run_ffmpeg_streaming

NLE_BLEND_MODES = frozenset(
    {"normal", "difference", "screen", "multiply", "addition", "overlay", "exclusion"}
)


def serialize_flat_hooks(seg_hooks: dict[str, Any]) -> str:
    """Serialize a static hook dict into CORRU_SEGMENTS key=value format."""
    kvs: list[str] = []
    intensity_val = seg_hooks.get("intensity", seg_hooks.get("CORRU_INTENSITY"))
    if intensity_val is not None:
        kvs.append(f"intensity={float(intensity_val)}")
    for field in HOOK_FIELDS:
        val = seg_hooks.get(field, seg_hooks.get(f"CORRU_{field.upper()}"))
        if val is not None and abs(float(val) - hook_default(field)) > 1e-4:
            kvs.append(f"{field}={float(val)}")
    return ",".join(kvs) if kvs else "none"


def serialize_ramp_hooks(hooks_a: dict[str, Any], hooks_b: dict[str, Any]) -> str:
    """Serialize a start->end hook ramp into CORRU_SEGMENTS a~b format."""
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
        default_v = hook_default(field)
        raw_a = hooks_a.get(field, hooks_a.get(f"CORRU_{field.upper()}"))
        raw_b = hooks_b.get(field, hooks_b.get(f"CORRU_{field.upper()}"))
        va = float(raw_a) if raw_a is not None else default_v
        vb = float(raw_b) if raw_b is not None else default_v
        if abs(va - default_v) <= 1e-4 and abs(vb - default_v) <= 1e-4:
            continue
        if abs(va - vb) < 1e-4:
            kvs.append(f"{field}={va:g}")
        else:
            kvs.append(f"{field}={va:g}~{vb:g}")
    return ",".join(kvs) if kvs else "none"


def lerp_hooks(hooks_a: dict[str, Any], hooks_b: dict[str, Any], alpha: float) -> dict[str, float]:
    """Linearly interpolate all active hook fields between hooks_a and hooks_b."""
    u = max(0.0, min(1.0, float(alpha)))
    int_a = float(hooks_a.get("intensity", hooks_a.get("CORRU_INTENSITY", 1.0)))
    int_b = float(hooks_b.get("intensity", hooks_b.get("CORRU_INTENSITY", 1.0)))
    out: dict[str, float] = {"intensity": int_a + (int_b - int_a) * u}
    for field in HOOK_FIELDS:
        default_v = hook_default(field)
        raw_a = hooks_a.get(field, hooks_a.get(f"CORRU_{field.upper()}"))
        raw_b = hooks_b.get(field, hooks_b.get(f"CORRU_{field.upper()}"))
        va = float(raw_a) if raw_a is not None else default_v
        vb = float(raw_b) if raw_b is not None else default_v
        val = va + (vb - va) * u
        if abs(val - default_v) > 1e-4:
            out[field] = val
    return out


def _serialize_sparse_ramp_hooks(
    hooks_a: dict[str, Any],
    hooks_b: dict[str, Any],
    ramp_hooks: list[str],
) -> str:
    """Serialize only the specified ramp_hooks keys into sparse a~b format."""
    kvs: list[str] = []
    for field in ramp_hooks:
        default_v = hook_default(field)
        raw_a = hooks_a.get(field, hooks_a.get(f"CORRU_{field.upper()}"))
        raw_b = hooks_b.get(field, hooks_b.get(f"CORRU_{field.upper()}"))
        va = float(raw_a) if raw_a is not None else default_v
        vb = float(raw_b) if raw_b is not None else default_v
        if abs(va - default_v) <= 1e-4 and abs(vb - default_v) <= 1e-4:
            continue
        if abs(va - vb) < 1e-4:
            kvs.append(f"{field}={va:g}")
        else:
            kvs.append(f"{field}={va:g}~{vb:g}")
    return ",".join(kvs)


def _normalize_kf_ease(raw_ease: Any) -> str:
    ease_val = str(raw_ease or "linear").strip().lower()
    return ease_val if ease_val in ("linear", "ease_in", "ease_out", "hold") else "linear"


def _build_keyframe_spans(
    raw_kfs: list[tuple[float, dict[str, Any], str]],
    end_dur: float,
) -> list[tuple[float, float, dict[str, Any], dict[str, Any], str]]:
    """Clamp, sort, deduplicate keyframes and build [0..end_dur] spans."""
    if not raw_kfs or end_dur <= 1e-4:
        return []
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

    spans: list[tuple[float, float, dict[str, Any], dict[str, Any], str]] = []
    if len(kfs) == 1:
        spans.append((0.0, end_dur, kfs[0][1], kfs[0][1], "linear"))
    else:
        if kfs[0][0] > 1e-4:
            spans.append((0.0, kfs[0][0], kfs[0][1], kfs[0][1], "linear"))
        for idx in range(len(kfs) - 1):
            t_a, hooks_a, ease_a = kfs[idx]
            t_b, hooks_b, _ = kfs[idx + 1]
            if t_b > t_a + 1e-4:
                spans.append((t_a, t_b, hooks_a, hooks_b, ease_a))
        if kfs[-1][0] < end_dur - 1e-4:
            spans.append((kfs[-1][0], end_dur, kfs[-1][1], kfs[-1][1], "linear"))
    return spans


def _fmt_sec(v: float) -> str:
    """Format a timestamp in seconds with up to 6 decimal places without trailing zeros."""
    s = f"{v:.6f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def extend_trailing_segments(
    raw_segments: Any,
    raw_fx_tracks: Any,
    expected_duration: float,
) -> tuple[Any, Any, float]:
    """Extend FX segments ending at expected_duration by +0.05s to prevent tail flashes."""
    if expected_duration <= 0:
        return raw_segments, raw_fx_tracks, expected_duration

    target_fx_end = expected_duration + 0.05

    def _extend_end_segments(segs: list[Any]) -> list[Any]:
        extended: list[Any] = []
        for seg in segs:
            if isinstance(seg, dict) and seg.get("end") is not None:
                end_val = float(seg["end"])
                if end_val >= expected_duration - 0.04:
                    extended.append({**seg, "end": max(end_val, target_fx_end)})
                    continue
            extended.append(seg)
        return extended

    extended_segments = (
        _extend_end_segments(raw_segments)
        if isinstance(raw_segments, list)
        else raw_segments
    )
    extended_fx_tracks = (
        [
            {**tr, "segments": _extend_end_segments(tr["segments"])}
            if isinstance(tr, dict) and isinstance(tr.get("segments"), list)
            else tr
            for tr in raw_fx_tracks
        ]
        if isinstance(raw_fx_tracks, list)
        else raw_fx_tracks
    )
    return extended_segments, extended_fx_tracks, target_fx_end


def serialize_segments(
    raw_segments: Any,
    global_hooks: dict[str, Any],
    global_keyframes: Any = None,
    total_dur: float = 0.0,
    fx_ramps: Any = None,
    fx_tracks: Any = None,
) -> str:
    """Serialize request segments, global keyframes, FX ramps, and FX tracks into CORRU_SEGMENTS format."""
    if isinstance(raw_segments, str):
        return raw_segments.strip()
    if raw_segments is None:
        raw_segments = []
    if not isinstance(raw_segments, list):
        raise ValueError("segments must be a list or string")

    if global_keyframes is not None and not isinstance(global_keyframes, list):
        raise ValueError("global_keyframes must be a list")
    if fx_ramps is not None and not isinstance(fx_ramps, list):
        raise ValueError("fx_ramps must be a list")
    if fx_tracks is not None and not isinstance(fx_tracks, list):
        raise ValueError("fx_tracks must be a list")

    raw_kfs: list[tuple[float, dict[str, Any], str]] = []
    for kf in (global_keyframes or []):
        if not isinstance(kf, dict):
            continue
        t_val = max(0.0, float(kf.get("t", 0.0)))
        kf_hooks = kf.get("hooks") if isinstance(kf.get("hooks"), dict) else {}
        raw_kfs.append((t_val, kf_hooks, _normalize_kf_ease(kf.get("ease"))))

    active_ramps: list[tuple[list[str], list[tuple[float, dict[str, Any], str]]]] = []
    for ramp in (fx_ramps or []):
        if not isinstance(ramp, dict) or not ramp.get("enabled", True):
            continue
        ramp_hooks = [str(h) for h in (ramp.get("hooks") or []) if h]
        if not ramp_hooks:
            continue
        ramp_kfs: list[tuple[float, dict[str, Any], str]] = []
        for kf in (ramp.get("keyframes") or []):
            if not isinstance(kf, dict):
                continue
            t_val = max(0.0, float(kf.get("t", 0.0)))
            kf_vals = kf.get("values") if isinstance(kf.get("values"), dict) else {}
            ramp_kfs.append((t_val, kf_vals, _normalize_kf_ease(kf.get("ease"))))
        if ramp_kfs:
            active_ramps.append((ramp_hooks, ramp_kfs))

    active_fx_tracks: list[list[tuple[float, dict[str, Any], str]]] = []
    for track in (fx_tracks or []):
        if not isinstance(track, dict) or track.get("muted"):
            continue
        track_kfs: list[tuple[float, dict[str, Any], str]] = []
        for kf in (track.get("keyframes") or []):
            if not isinstance(kf, dict):
                continue
            t_val = max(0.0, float(kf.get("t", 0.0)))
            kf_hooks = kf.get("hooks") if isinstance(kf.get("hooks"), dict) else {}
            track_kfs.append((t_val, kf_hooks, _normalize_kf_ease(kf.get("ease"))))
        if track_kfs:
            active_fx_tracks.append(track_kfs)

    if not raw_kfs and not raw_segments and not active_ramps and not active_fx_tracks:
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
            raw_seg_kfs = seg.get("keyframes")
            if isinstance(raw_seg_kfs, list) and len(raw_seg_kfs) > 0:
                seg_kfs: list[tuple[float, dict[str, Any], str]] = []
                for kf in raw_seg_kfs:
                    if not isinstance(kf, dict):
                        continue
                    t_val = max(0.0, float(kf.get("t", 0.0)))
                    kf_hooks = kf.get("hooks") if isinstance(kf.get("hooks"), dict) else {}
                    seg_kfs.append((t_val, kf_hooks, _normalize_kf_ease(kf.get("ease"))))
                if seg_kfs:
                    seg_len = end - start
                    for a, b, ha, hb, ez in _build_keyframe_spans(seg_kfs, seg_len):
                        if b - a > 1e-4:
                            body = serialize_ramp_hooks(ha, hb)
                            if body and body != "none":
                                if ez != "linear":
                                    body = f"ease={ez},{body}"
                                explicit_segs.append((start + a, start + b, body))
                    continue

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
                and abs(float(val) - hook_default(field)) > 1e-4
                for field in HOOK_FIELDS
            )

            if (fade_in > 1e-4 or fade_out > 1e-4) and has_active_hooks:
                intensity_val = seg_hooks.get("intensity", seg_hooks.get("CORRU_INTENSITY"))
                if intensity_val is None:
                    intensity_val = 1.0
                zero_hooks: dict[str, Any] = {"intensity": intensity_val}
                for field in HOOK_FIELDS:
                    zero_hooks[field] = hook_default(field)

                mid_start = start + fade_in if fade_in > 1e-4 else start
                mid_end = end - fade_out if fade_out > 1e-4 else end

                if fade_in > 1e-4:
                    explicit_segs.append((start, mid_start, serialize_ramp_hooks(zero_hooks, seg_hooks)))
                if mid_end - mid_start > 1e-4:
                    explicit_segs.append((mid_start, mid_end, serialize_flat_hooks(seg_hooks)))
                if fade_out > 1e-4:
                    explicit_segs.append((mid_end, end, serialize_ramp_hooks(seg_hooks, zero_hooks)))
            else:
                explicit_segs.append((start, end, serialize_flat_hooks(seg_hooks)))
        else:
            raise ValueError(f"unknown segment mode: {mode}")

    if not raw_kfs and not active_ramps and not active_fx_tracks:
        explicit_segs.sort(key=lambda item: item[0])
        return ";".join(f"{_fmt_sec(s)}-{_fmt_sec(e)}:{body}" for s, e, body in explicit_segs)

    end_dur = float(total_dur) if total_dur and total_dur > 0.0 else 0.0
    if end_dur <= 0.0:
        ramp_times = [t for _, rkfs in active_ramps for t, _, _ in rkfs]
        fx_track_times = [t for tkfs in active_fx_tracks for t, _, _ in tkfs]
        end_dur = max([t for t, _, _ in raw_kfs] + ramp_times + fx_track_times + [e for _, e, _ in explicit_segs] + [0.0])

    base_spans = _build_keyframe_spans(raw_kfs, end_dur)

    combined: list[tuple[float, str]] = []
    for a, b, ha, hb, ez in base_spans:
        if b - a > 1e-4:
            body = serialize_ramp_hooks(ha, hb)
            if body != "none" and ez != "linear":
                body = f"ease={ez},{body}"
            combined.append((a, f"{_fmt_sec(a)}-{_fmt_sec(b)}:{body}"))

    for ramp_hooks, ramp_kfs in active_ramps:
        for a, b, ha, hb, ez in _build_keyframe_spans(ramp_kfs, end_dur):
            if b - a > 1e-4:
                body = _serialize_sparse_ramp_hooks(ha, hb, ramp_hooks)
                if not body:
                    continue
                if ez != "linear":
                    body = f"ease={ez},{body}"
                combined.append((a, f"{_fmt_sec(a)}-{_fmt_sec(b)}:{body}"))

    for track_kfs in active_fx_tracks:
        for a, b, ha, hb, ez in _build_keyframe_spans(track_kfs, end_dur):
            if b - a > 1e-4:
                body = serialize_ramp_hooks(ha, hb)
                if body and body != "none":
                    if ez != "linear":
                        body = f"ease={ez},{body}"
                    combined.append((a, f"{_fmt_sec(a)}-{_fmt_sec(b)}:{body}"))

    for s, e, body in explicit_segs:
        combined.append((s, f"{_fmt_sec(s)}-{_fmt_sec(e)}:{body}"))
    combined.sort(key=lambda item: item[0])
    return ";".join(part for _, part in combined)


def expand_segments_spec(segments_str: str, presets: dict[str, dict[str, Any]]) -> str:
    """Expand preset=<name> tokens in a CORRU_SEGMENTS schedule string."""
    expanded_segments: list[str] = []
    for raw_seg in segments_str.split(";"):
        seg = raw_seg.strip()
        if not seg:
            continue
        if ":" not in seg:
            expanded_segments.append(seg)
            continue
        time_part, spec_part = seg.split(":", 1)
        time_part = time_part.strip()
        spec_part = spec_part.strip()
        if not spec_part or spec_part == "none":
            expanded_segments.append(f"{time_part}:{spec_part or 'none'}")
            continue

        items: list[str] = []
        for raw_kv in spec_part.split(","):
            kv = raw_kv.strip()
            if not kv or "=" not in kv:
                continue
            key, val = kv.split("=", 1)
            key = key.strip()
            val = val.strip()
            if key == "preset":
                if val not in presets:
                    raise ValueError(f"unknown preset '{val}' in segments")
                preset = presets[val]
                if not preset.get("use_hooks", True):
                    continue
                for env_key, pval in preset.get("hooks", {}).items():
                    field_name = env_key.removeprefix("CORRU_").lower()
                    items.append(f"{field_name}={pval}")
            else:
                items.append(f"{key}={val}")

        resolved_spec = ",".join(items) if items else "none"
        expanded_segments.append(f"{time_part}:{resolved_spec}")
    return ";".join(expanded_segments)


def _ffmpeg_base_cmd() -> list[str]:
    """Return base FFmpeg command with multi-threading enabled."""
    return [
        str(SYSTEM_FFMPEG),
        "-hide_banner",
        "-stats",
        "-stats_period",
        "0.25",
        "-y",
        "-threads",
        "0",
        "-filter_complex_threads",
        "0",
    ]


def _intermediate_encode_args(out_path: Path) -> list[str]:
    """Return shared high-speed intermediate encode arguments for pre-corru assembly."""
    return [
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
        "-threads",
        "0",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        str(out_path),
    ]


def _build_video_norm_filters(
    src_w: int,
    src_h: int,
    target_w: int,
    target_h: int,
    fps: float | None = None,
    pix_fmt: str | None = None,
    force_fps: bool = False,
    force_scale: bool = False,
) -> list[str]:
    """Build minimal video normalization filters, skipping redundant scale/pad/fps/format."""
    filters: list[str] = []
    if force_scale or src_w != target_w or src_h != target_h:
        filters.append(f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease")
        filters.append(f"pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2")
        filters.append("setsar=1")
    if force_fps or fps is None or abs(fps - 30.0) > 0.05:
        filters.append("fps=30")
    if pix_fmt != "yuv420p":
        filters.append("format=yuv420p")
    return filters


def atempo_chain(speed: float) -> str:
    """Build chained FFmpeg atempo filters (each in [0.5, 2.0]) for speed in [0.05, 16.0]."""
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


def parse_crop_fields(label: str, item: dict[str, Any]) -> dict[str, float]:
    """Parse and clamp normalized crop margins (crop_l, crop_r, crop_t, crop_b)."""
    max_crop = 0.92
    vals: list[float] = []
    for key in ("crop_l", "crop_r", "crop_t", "crop_b"):
        raw = item.get(key)
        try:
            val = float(raw) if raw is not None else 0.0
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid {label} {key}: {exc}") from exc
        if not math.isfinite(val):
            raise ValueError(f"Invalid {label} {key}: must be finite")
        vals.append(max(0.0, min(max_crop, val)))
    crop_l, crop_r, crop_t, crop_b = vals
    if crop_l + crop_r > max_crop:
        scale = max_crop / (crop_l + crop_r)
        crop_l *= scale
        crop_r *= scale
    if crop_t + crop_b > max_crop:
        scale = max_crop / (crop_t + crop_b)
        crop_t *= scale
        crop_b *= scale
    return {
        "crop_l": round(crop_l, 4),
        "crop_r": round(crop_r, 4),
        "crop_t": round(crop_t, 4),
        "crop_b": round(crop_b, 4),
    }


def has_crop(clip: dict[str, Any]) -> bool:
    """Return True if any normalized crop margin exceeds 0.0005."""
    return any(
        float(clip.get(k, 0.0) or 0.0) > 0.0005
        for k in ("crop_l", "crop_r", "crop_t", "crop_b")
    )


def build_crop_filter(clip: dict[str, Any]) -> str | None:
    """Build an FFmpeg even-pixel source-space crop filter string, or None when uncropped."""
    if not has_crop(clip):
        return None
    l = max(0.0, float(clip.get("crop_l", 0.0) or 0.0))
    r = max(0.0, float(clip.get("crop_r", 0.0) or 0.0))
    t = max(0.0, float(clip.get("crop_t", 0.0) or 0.0))
    b = max(0.0, float(clip.get("crop_b", 0.0) or 0.0))
    return (
        f"crop=w=max(2\\,trunc(iw*(1-{l:.4f}-{r:.4f})/2)*2)"
        f":h=max(2\\,trunc(ih*(1-{t:.4f}-{b:.4f})/2)*2)"
        f":x=trunc(iw*{l:.4f}/2)*2"
        f":y=trunc(ih*{t:.4f}/2)*2"
    )


def _parse_crash_fields(label: str, item: dict[str, Any]) -> dict[str, Any]:
    """Parse and clamp crash-loop fields for V1 and audio-track clips."""
    try:
        crash_dur_raw = float(item["crash_dur"]) if item.get("crash_dur") is not None else 0.0
        crash_frag_raw = float(item["crash_frag_ms"]) if item.get("crash_frag_ms") is not None else 25.0
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {label} crash_dur/crash_frag_ms: {exc}") from exc

    crash_dur = max(0.0, min(30.0, crash_dur_raw))
    crash_frag_ms = max(1.0, min(200.0, crash_frag_raw))
    raw_mode = str(item.get("crash_mode") or "both").strip().lower()
    crash_mode = raw_mode if raw_mode in ("both", "video", "audio") else "both"
    return {
        "crash_dur": crash_dur,
        "crash_frag_ms": crash_frag_ms,
        "crash_mode": crash_mode,
    }


def _build_crash_audio_chain(
    inp_idx: int,
    in_s: float,
    frag_s: float,
    crash_dur: float,
    volume: float,
    earrape: float = 0.0,
    timeline_start: float = 0.0,
) -> str:
    """Build an FFmpeg crash-loop audio chain that loops a short fragment for crash_dur."""
    frag_s = max(0.001, float(frag_s))
    n_aloops = max(1, math.ceil(crash_dur / frag_s))
    chain = (
        f"[{inp_idx}:a]atrim=start={in_s:.6f}:duration={frag_s:.6f},asetpts=PTS-STARTPTS,"
        f"aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"
    )
    earrape_val = max(0.0, min(100.0, float(earrape or 0.0)))
    if earrape_val > 0.0:
        chain += f",volume={earrape_val:.4f},asoftclip=type=hard:threshold=1:output=1"
    if abs(volume - 1.0) > 1e-4:
        chain += f",volume={volume:.6f}"
    chain += (
        f",apad,atrim=0:{frag_s:.6f},asetpts=PTS-STARTPTS,"
        f"aloop=loop={n_aloops - 1}:size=2147483647:start=0,atrim=0:{crash_dur:.6f},asetpts=N/SR/TB"
    )
    if timeline_start > 0.001:
        delay_ms = int(round(timeline_start * 1000.0))
        if delay_ms > 0:
            chain += f",adelay={delay_ms}|{delay_ms}"
    return chain


def build_audio_prep_chain(
    inp_idx: int,
    in_s: float,
    out_s: float,
    reverse: bool,
    speed: float,
    volume: float,
    timeline_start: float = 0.0,
    earrape: float = 0.0,
) -> str:
    """Build an FFmpeg audio filter chain for trim, reverse, speed, earrape, volume, and delay."""
    chain = (
        f"[{inp_idx}:a]atrim=start={in_s:.6f}:end={out_s:.6f},asetpts=PTS-STARTPTS,"
        f"aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"
    )
    if reverse:
        chain += ",areverse,asetpts=PTS-STARTPTS"
    atempo = atempo_chain(speed)
    if atempo:
        chain += f",{atempo}"
    earrape_val = max(0.0, min(100.0, float(earrape or 0.0)))
    if earrape_val > 0.0:
        chain += f",volume={earrape_val:.4f},asoftclip=type=hard:threshold=1:output=1"
    if abs(volume - 1.0) > 1e-4:
        chain += f",volume={volume:.6f}"
    if timeline_start > 0.0:
        delay_ms = int(round(timeline_start * 1000.0))
        if delay_ms > 0:
            chain += f",adelay={delay_ms}|{delay_ms}"
    return chain


def is_nle_fast_path(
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
        and not c.get("is_image")
        and c.get("has_video", True)
        and c["in_sec"] <= 0.01
        and c["out_sec"] >= c["dur"] - 0.01
        and abs(c["speed"] - 1.0) <= 1e-4
        and not c["reverse"]
        and c["repeat"] == 1
        and not c["pingpong"]
        and not c["flip_h"]
        and not c["flip_v"]
        and not has_crop(c)
        and not c["mute"]
        and abs(c["volume"] - 1.0) <= 1e-4
        and float(c.get("earrape", 0.0) or 0.0) <= 0.0
        and float(c.get("crash_dur", 0.0) or 0.0) <= 0.0
    )


def parse_base_clip(label: str, item: Any) -> dict[str, Any]:
    """Parse and probe common clip fields for V1, V2, and A1-A3 tracks."""
    if not isinstance(item, dict):
        raise ValueError(f"{label} must be an object")
    clip_rel = str(item.get("path") or "").strip()
    if not clip_rel:
        raise ValueError(f"{label} missing path")
    clip_path = resolve_sample_path(clip_rel)
    if clip_path is None or not clip_path.is_file():
        raise ValueError(f"{label} not found: {clip_rel}")
    try:
        details = extract_media_details(clip_path)
    except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Failed to probe {label}: {exc}") from exc
    is_image = bool(item.get("is_image")) or clip_path.suffix.lower() in IMAGE_EXTS
    dur = details["dur"]
    if not is_image and dur <= 0.0:
        raise ValueError(f"{label} has invalid duration")

    try:
        if is_image:
            in_sec = 0.0
            out_val = item.get("out_sec")
            out_sec = max(0.05, min(600.0, float(out_val if out_val is not None else 3.0)))
            dur = out_sec
        else:
            in_sec = max(0.0, float(item["in_sec"]) if item.get("in_sec") is not None else 0.0)
            out_val = item.get("out_sec")
            out_sec = dur if out_val is None else min(dur, float(out_val))
        speed_raw = float(item["speed"]) if item.get("speed") is not None else 1.0
        volume_raw = float(item["volume"]) if item.get("volume") is not None else 1.0
        earrape_raw = float(item["earrape"]) if item.get("earrape") is not None else 0.0
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {label} timing/speed/volume: {exc}") from exc

    if out_sec <= in_sec + 0.01:
        raise ValueError(f"{label} out_sec ({out_sec:.3f}) must exceed in_sec ({in_sec:.3f})")

    speed = max(0.05, min(16.0, speed_raw))
    seg_dur = out_sec - in_sec
    has_audio = False if is_image else details["has_audio"]
    min_effective = 0.04
    if seg_dur / speed < min_effective:
        needed_seg = min_effective * speed
        if out_sec < dur:
            out_sec = min(dur, in_sec + needed_seg)
            seg_dur = out_sec - in_sec
        if seg_dur / speed < min_effective and in_sec > 0.0:
            in_sec = max(0.0, out_sec - needed_seg)
            seg_dur = out_sec - in_sec
        if seg_dur / speed < min_effective:
            speed = max(0.05, seg_dur / min_effective)

    return {
        "path": clip_path,
        "width": details["width"],
        "height": details["height"],
        "dur": dur,
        "is_image": is_image,
        "has_video": details["has_video"],
        "has_audio": has_audio,
        "fps": details["fps"],
        "pix_fmt": details["pix_fmt"],
        "in_sec": in_sec,
        "out_sec": out_sec,
        "seg_dur": seg_dur,
        "speed": speed,
        "reverse": bool(item.get("reverse", False)),
        "volume": max(0.0, min(12.0, volume_raw)),
        "earrape": max(0.0, min(100.0, earrape_raw)),
    }


def parse_v1_clip(idx: int, item: Any) -> dict[str, Any]:
    """Parse a V1 main-track clip dict."""
    base = parse_base_clip(f"V1 clip {idx}", item)
    try:
        t_start_raw = item.get("timeline_start")
        t_start = max(0.0, float(t_start_raw)) if t_start_raw is not None else None
        repeat_raw = int(item["repeat"]) if item.get("repeat") is not None else 1
        bloom_raw = float(item["bloom"]) if item.get("bloom") is not None else 0.75
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid V1 clip {idx} timeline_start/repeat/bloom: {exc}") from exc

    crash = _parse_crash_fields(f"V1 clip {idx}", item)
    crop = parse_crop_fields(f"V1 clip {idx}", item)
    repeat = max(1, min(250, repeat_raw))
    pingpong = bool(item.get("pingpong", False))
    raw_unit_dur = base["seg_dur"] / base["speed"]
    unit_dur = max(1.0 / 30.0, round(raw_unit_dur * 30.0) / 30.0)
    passes = (2 if pingpong else 1) * repeat
    effective_dur = crash["crash_dur"] if crash["crash_dur"] > 0.0 else unit_dur * passes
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
            **crop,
            **crash,
            "effective_dur": effective_dur,
        }
    )
    return base


def order_v1_clips(v1: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Sort V1 clips by timeline_start when provided, preserving sequential order otherwise."""
    if any(c.get("timeline_start") is not None for c in v1):
        return sorted(
            v1,
            key=lambda c: (0, c["timeline_start"]) if c.get("timeline_start") is not None else (1, 0.0),
        )
    return list(v1)


def v1_total_end(v1: list[dict[str, Any]]) -> float:
    """Return total V1 duration including any gaps before timeline_start positions."""
    cursor = 0.0
    for c in order_v1_clips(v1):
        t_start = c.get("timeline_start")
        if t_start is not None and t_start > cursor + 0.02:
            cursor = t_start
        cursor += c["effective_dur"]
    return cursor


def parse_v2_clip(idx: int, item: Any) -> dict[str, Any]:
    """Parse a V2 overlay-track clip dict."""
    base = parse_base_clip(f"V2 clip {idx}", item)
    try:
        t_start = max(0.0, float(item["timeline_start"]) if item.get("timeline_start") is not None else 0.0)
        opacity = float(item["opacity"]) if item.get("opacity") is not None else 1.0
        scale = float(item["scale"]) if item.get("scale") is not None else 1.0
        x_pos = float(item["x"]) if item.get("x") is not None else 0.5
        y_pos = float(item["y"]) if item.get("y") is not None else 0.5
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid V2 clip {idx} overlay parameters: {exc}") from exc

    blend = str(item.get("blend") or "normal").strip().lower()
    if blend not in NLE_BLEND_MODES:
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

    crop = parse_crop_fields(f"V2 clip {idx}", item)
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
            **crop,
            "effective_dur": effective_dur,
        }
    )
    return base


def parse_audio_clip(track_label: str, idx: int, item: Any) -> dict[str, Any]:
    """Parse an audio-track clip dict (A1, A2, or A3)."""
    base = parse_base_clip(f"{track_label} clip {idx}", item)
    try:
        t_start = max(0.0, float(item["timeline_start"]) if item.get("timeline_start") is not None else 0.0)
        repeat_raw = int(item["repeat"]) if item.get("repeat") is not None else 1
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {track_label} clip {idx} timeline_start/repeat: {exc}") from exc

    crash = _parse_crash_fields(f"{track_label} clip {idx}", item)
    repeat = max(1, min(250, repeat_raw))
    effective_dur = (
        crash["crash_dur"]
        if crash["crash_dur"] > 0.0
        else (base["seg_dur"] * repeat) / base["speed"]
    )
    base.update(
        {
            "timeline_start": t_start,
            "repeat": repeat,
            "mute": bool(item.get("mute", False)),
            **crash,
            "effective_dur": effective_dur,
        }
    )
    return base


def build_piecewise_expr(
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


def _build_opacity_sendcmd(
    kfs: list[dict[str, Any]],
    effective_dur: float,
    filter_name: str,
) -> tuple[str, float]:
    """Build a per-frame sendcmd script for colorchannelmixer alpha scaling."""
    pts: list[tuple[float, float, str]] = []
    for kf in kfs:
        t_loc = min(effective_dur, max(0.0, float(kf["t"])))
        val = max(0.0, min(1.0, float(kf["opacity"])))
        ez = str(kf.get("ease") or "linear")
        if pts and abs(t_loc - pts[-1][0]) <= 1e-4:
            pts[-1] = (pts[-1][0], val, ez)
        else:
            pts.append((t_loc, val, ez))

    if not pts:
        return "", 1.0

    initial_op = pts[0][1]
    cmds: list[tuple[float, float]] = [(0.0, initial_op)]
    last_val = initial_op
    step = 1.0 / 30.0

    for idx in range(len(pts) - 1):
        t_a, v_a, ez_a = pts[idx]
        t_b, v_b, _ = pts[idx + 1]
        dt = t_b - t_a
        if dt <= 1e-4:
            continue
        if abs(v_a - last_val) >= 1e-3:
            cmds.append((t_a, v_a))
            last_val = v_a
        if ez_a == "hold" or abs(v_b - v_a) < 1e-3:
            continue
        t_cur = t_a + step
        while t_cur < t_b - 1e-4:
            u = apply_ease((t_cur - t_a) / dt, ez_a)
            val = v_a + (v_b - v_a) * u
            if abs(val - last_val) >= 1e-3:
                cmds.append((t_cur, val))
                last_val = val
            t_cur += step

    t_end_kf, v_end_kf, _ = pts[-1]
    if abs(v_end_kf - last_val) >= 1e-3:
        cmds.append((t_end_kf, v_end_kf))

    cmd_str = ";".join(f"{t:.4f} {filter_name} aa {val:.4f}" for t, val in cmds)
    return cmd_str, initial_op


def concat_mosh_inputs(
    clip_a: Path,
    clip_b: Path,
    out_path: Path,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[float, str | None]:
    """Concatenate Clip A and Clip B for A->B datamoshing."""
    info_a = extract_media_details(clip_a)
    info_b = extract_media_details(clip_b)
    w_a, h_a, dur_a = info_a["width"], info_a["height"], info_a["dur"]
    dur_b = info_b["dur"]
    if dur_a <= 0.0 or dur_b <= 0.0:
        raise ValueError("Clip A and Clip B must both have valid non-zero durations")

    norm_a = _build_video_norm_filters(w_a, h_a, w_a, h_a, info_a["fps"], info_a["pix_fmt"])
    norm_b = _build_video_norm_filters(
        info_b["width"], info_b["height"], w_a, h_a, info_b["fps"], info_b["pix_fmt"]
    )
    v0_chain = f"[0:v]{','.join(norm_a)}[v0]" if norm_a else "[0:v]null[v0]"
    v1_chain = f"[1:v]{','.join(norm_b)}[v1]" if norm_b else "[1:v]null[v1]"

    a0 = (
        "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[a0]"
        if info_a["has_audio"]
        else f"anullsrc=r=48000:cl=stereo:d={dur_a:.6f}[a0]"
    )
    a1 = (
        "[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[a1]"
        if info_b["has_audio"]
        else f"anullsrc=r=48000:cl=stereo:d={dur_b:.6f}[a1]"
    )
    filter_complex = f"{v0_chain};{v1_chain};[v0][v1]concat=n=2:v=1:a=0[vout];{a0};{a1};[a0][a1]concat=n=2:v=0:a=1[aout]"

    cmd = [
        *_ffmpeg_base_cmd(),
        "-i",
        str(clip_a),
        "-i",
        str(clip_b),
        "-filter_complex",
        filter_complex,
        *_intermediate_encode_args(out_path),
    ]
    returncode, output = run_ffmpeg_streaming(
        cmd,
        timeout=60.0,
        expected_duration=dur_a + dur_b,
        on_progress=on_progress,
    )
    if returncode != 0 or not out_path.is_file():
        return dur_a, output or f"Pre-concat ffmpeg exited with code {returncode}"
    return dur_a, None


def concat_sequence_clips(
    parsed_clips: list[dict[str, Any]],
    out_path: Path,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[str | None, str | None]:
    """Concatenate legacy sequence clips and return CORRU_MOSH_CUTS string."""
    w0 = parsed_clips[0]["width"]
    h0 = parsed_clips[0]["height"]

    cmd = _ffmpeg_base_cmd()
    filter_parts: list[str] = []
    concat_inputs: list[str] = []

    for i, c in enumerate(parsed_clips):
        cmd.extend(["-i", str(c["path"])])
        in_s = c["in_sec"]
        out_s = c["out_sec"]
        clip_dur = c["clip_dur"]
        norm = _build_video_norm_filters(
            c["width"], c["height"], w0, h0, c.get("fps"), c.get("pix_fmt")
        )
        norm_str = f",{','.join(norm)}" if norm else ""
        filter_parts.append(
            f"[{i}:v]trim=start={in_s:.6f}:end={out_s:.6f},setpts=PTS-STARTPTS{norm_str}[v{i}]"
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

    cmd.extend(["-filter_complex", filter_complex, *_intermediate_encode_args(out_path)])
    total_dur = sum(float(c["clip_dur"]) for c in parsed_clips)
    returncode, output = run_ffmpeg_streaming(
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


def _even_dim(val: float) -> int:
    """Round a dimension to the nearest even integer >= 2."""
    return max(2, int(round(val)) & ~1)


def _image_input_args(path: Path, loop_dur: float) -> list[str]:
    """Return FFmpeg input arguments for looping an image or animated GIF."""
    if path.suffix.lower() == ".gif":
        return ["-ignore_loop", "0", "-t", f"{loop_dur:.6f}", "-i", str(path)]
    return ["-loop", "1", "-framerate", "30", "-t", f"{loop_dur:.6f}", "-i", str(path)]


def build_nle_ffmpeg_command(
    v1: list[dict[str, Any]],
    v2: list[dict[str, Any]],
    a1: list[dict[str, Any]],
    a2: list[dict[str, Any]],
    a3: list[dict[str, Any]],
    *,
    out_path: Path | None = None,
    nut_pipe: bool = False,
    muted_tracks: dict[str, bool] | None = None,
) -> tuple[list[str], str | None, float, str | None]:
    """Build the FFmpeg command for NLE timeline assembly (file or raw nut pipe)."""
    muted = muted_tracks or {}
    v1_ordered = order_v1_clips(v1)
    if v1_ordered:
        first_v1 = v1_ordered[0]
        if has_crop(first_v1):
            canvas_w = _even_dim(first_v1["width"] * (1.0 - first_v1["crop_l"] - first_v1["crop_r"]))
            canvas_h = _even_dim(first_v1["height"] * (1.0 - first_v1["crop_t"] - first_v1["crop_b"]))
        else:
            canvas_w = _even_dim(first_v1["width"])
            canvas_h = _even_dim(first_v1["height"])
    else:
        canvas_w = 640
        canvas_h = 360

    v1_dur = v1_total_end(v1_ordered)
    max_v2_end = max((c["timeline_start"] + c["effective_dur"] for c in v2), default=0.0)
    max_a1_end = max((c["timeline_start"] + c["effective_dur"] for c in a1), default=0.0)
    max_a2_end = max((c["timeline_start"] + c["effective_dur"] for c in a2), default=0.0)
    max_a3_end = max((c["timeline_start"] + c["effective_dur"] for c in a3), default=0.0)
    total_dur = max(v1_dur, max_v2_end, max_a1_end, max_a2_end, max_a3_end)
    if total_dur <= 0.0:
        return [], None, 0.0, "Timeline has zero duration"

    if nut_pipe:
        cmd = [
            str(SYSTEM_FFMPEG),
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostats",
            "-y",
            "-threads",
            "0",
            "-filter_complex_threads",
            "0",
        ]
    else:
        cmd = _ffmpeg_base_cmd()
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

        in_s = c["in_sec"]
        out_s = c["out_sec"]
        speed = c["speed"]
        repeat = c["repeat"]
        pingpong = c["pingpong"]
        crash_dur = float(c.get("crash_dur", 0.0) or 0.0)
        crash_frag_ms = float(c.get("crash_frag_ms", 25.0) or 25.0)
        crash_mode = str(c.get("crash_mode") or "both")
        is_image = bool(c.get("is_image"))

        if is_image:
            raw_u = (out_s - in_s) / speed
            loop_dur = crash_dur if crash_dur > 0.0 else max(1.0 / 30.0, round(raw_u * 30.0) / 30.0)
            cmd.extend(_image_input_args(c["path"], loop_dur))
        else:
            cmd.extend(["-i", str(c["path"])])

        crop_filter = build_crop_filter(c)
        if crash_dur > 0.0:
            effective_dur = crash_dur
            v_final_lbl = f"[v1v_{i}]"
            if c.get("has_video", True):
                norm = _build_video_norm_filters(
                    c["width"],
                    c["height"],
                    canvas_w,
                    canvas_h,
                    c.get("fps"),
                    c.get("pix_fmt"),
                    force_scale=bool(crop_filter),
                )
                if crop_filter:
                    norm.insert(0, crop_filter)
                norm_str = f",{','.join(norm)}" if norm else ""
                n_frames = max(1, round(crash_dur * 30.0))
                v_chain = (
                    f"[{inp_idx}:v]trim=start={in_s:.6f}:duration=0.10,trim=end_frame=1,setpts=PTS-STARTPTS,"
                    f"loop=loop={n_frames - 1}:size=1:start=0,trim=duration={crash_dur:.6f},setpts=N/(30*TB)"
                    f"{norm_str}"
                )
            else:
                v_chain = (
                    f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={crash_dur:.6f},"
                    f"format=yuv420p,setsar=1"
                )
            if c["flip_h"]:
                v_chain += ",hflip"
            if c["flip_v"]:
                v_chain += ",vflip"
            filter_parts.append(f"{v_chain}{v_final_lbl}")

            a_final_lbl = f"[v1a_{i}]"
            if (
                not muted.get("v1")
                and c["has_audio"]
                and not c["mute"]
                and c["volume"] > 0.0
                and crash_mode == "both"
            ):
                frag_s = crash_frag_ms / 1000.0
                a_chain = _build_crash_audio_chain(
                    inp_idx,
                    in_s,
                    frag_s,
                    crash_dur,
                    c["volume"],
                    earrape=c.get("earrape", 0.0),
                )
                filter_parts.append(f"{a_chain}{a_final_lbl}")
            else:
                filter_parts.append(
                    f"anullsrc=r=48000:cl=stereo:d={crash_dur:.6f}{a_final_lbl}"
                )
        else:
            raw_unit_dur = (out_s - in_s) / speed
            unit_dur = max(1.0 / 30.0, round(raw_unit_dur * 30.0) / 30.0)
            passes = (2 if pingpong else 1) * repeat
            effective_dur = unit_dur * passes

            if c.get("has_video", True):
                norm = _build_video_norm_filters(
                    c["width"],
                    c["height"],
                    canvas_w,
                    canvas_h,
                    c.get("fps"),
                    c.get("pix_fmt"),
                    force_scale=bool(crop_filter),
                )
                if crop_filter:
                    norm.insert(0, crop_filter)
                norm_str = f",{','.join(norm)}" if norm else ""
                if is_image:
                    v_chain = f"[{inp_idx}:v]trim=0:{unit_dur:.6f},setpts=PTS-STARTPTS{norm_str}"
                else:
                    v_chain = f"[{inp_idx}:v]trim=start={in_s:.6f}:end={out_s:.6f},setpts=PTS-STARTPTS{norm_str}"
            else:
                seg_dur = out_s - in_s
                v_chain = (
                    f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={seg_dur:.6f},"
                    f"format=yuv420p,setsar=1"
                )
            if not is_image:
                if c["reverse"]:
                    v_chain += ",reverse,setpts=PTS-STARTPTS"
                if abs(speed - 1.0) > 1e-4:
                    v_chain += f",setpts=PTS/{speed:.6f},fps=30"
            if c["flip_h"]:
                v_chain += ",hflip"
            if c["flip_v"]:
                v_chain += ",vflip"
            v_chain += f",tpad=stop_mode=clone:stop_duration={unit_dur:.6f},trim=duration={unit_dur:.6f},setpts=PTS-STARTPTS"
            v_chain += f"[v1v_base_{i}]"
            filter_parts.append(v_chain)

            v_unit_lbl = f"[v1v_base_{i}]"
            if pingpong:
                filter_parts.append(
                    f"{v_unit_lbl}split=2[v1v_fwd_{i}][v1v_revin_{i}];"
                    f"[v1v_revin_{i}]reverse,setpts=PTS-STARTPTS[v1v_rev_{i}];"
                    f"[v1v_fwd_{i}][v1v_rev_{i}]concat=n=2:v=1:a=0,setpts=N/(30*TB)[v1v_unit_{i}]"
                )
                v_unit_lbl = f"[v1v_unit_{i}]"

            v_final_lbl = v_unit_lbl
            if repeat > 1:
                if repeat <= 12:
                    split_lbls = "".join(f"[v1v_r{i}_{r}]" for r in range(repeat))
                    filter_parts.append(
                        f"{v_unit_lbl}split={repeat}{split_lbls};"
                        f"{split_lbls}concat=n={repeat}:v=1:a=0,setpts=N/(30*TB)[v1v_{i}]"
                    )
                else:
                    filter_parts.append(
                        f"{v_unit_lbl}loop=loop={repeat - 1}:size=32767:start=0,setpts=N/(30*TB)[v1v_{i}]"
                    )
                v_final_lbl = f"[v1v_{i}]"

            if not muted.get("v1") and c["has_audio"] and not c["mute"] and c["volume"] > 0.0:
                a_chain = build_audio_prep_chain(
                    inp_idx,
                    in_s,
                    out_s,
                    c["reverse"],
                    speed,
                    c["volume"],
                    earrape=c.get("earrape", 0.0),
                )
                a_chain += f",apad,atrim=0:{unit_dur:.6f},asetpts=PTS-STARTPTS"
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
                    if repeat <= 12:
                        asplit_lbls = "".join(f"[v1a_r{i}_{r}]" for r in range(repeat))
                        filter_parts.append(
                            f"{a_unit_lbl}asplit={repeat}{asplit_lbls};"
                            f"{asplit_lbls}concat=n={repeat}:v=0:a=1[v1a_{i}]"
                        )
                    else:
                        filter_parts.append(
                            f"{a_unit_lbl}aloop=loop={repeat - 1}:size=2147483647:start=0,asetpts=N/SR/TB[v1a_{i}]"
                        )
                    a_final_lbl = f"[v1a_{i}]"
            else:
                a_final_lbl = f"[v1a_{i}]"
                filter_parts.append(
                    f"anullsrc=r=48000:cl=stereo:d={effective_dur:.6f}{a_final_lbl}"
                )

        v1_v_labels.append(v_final_lbl)
        v1_a_labels.append(a_final_lbl)
        v1_concat_inputs.append(f"{v_final_lbl}{a_final_lbl}")
        inp_idx += 1
        cursor += effective_dur

        if c["mosh_after"] and i < n_v1 - 1:
            next_start = v1_ordered[i + 1].get("timeline_start")
            next_gap = (next_start - cursor) if next_start is not None else 0.0
            if next_gap <= 0.05:
                cut_specs.append(f"{cursor:.3f}:{c['bloom']:.2f}")

    if len(v1_concat_inputs) > 1:
        filter_parts.append(
            f"{''.join(v1_concat_inputs)}concat=n={len(v1_concat_inputs)}:v=1:a=1[v1_v_pre][v1_a_raw];"
            f"[v1_v_pre]setpts=N/(30*TB)[v1_v_raw]"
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
        # Concatenate an explicit black color source instead of tpad=stop_mode=add;
        # FFmpeg 7.1.x tpad with stop_duration can emit 0 pad frames and cut off V2.
        filter_parts.append(f"{v_cur}fps=30,format=yuv420p,setsar=1[v1_tail_pre]")
        filter_parts.append(
            f"color=c=black:s={canvas_w}x{canvas_h}:r=30:d={pad_dur:.6f},format=yuv420p,setsar=1[v1_tail_pad]"
        )
        filter_parts.append(
            "[v1_tail_pre][v1_tail_pad]concat=n=2:v=1:a=0,setpts=N/(30*TB)[v_base]"
        )
        filter_parts.append(f"{a_v1}apad=whole_dur={total_dur:.6f}[a_v1]")
        v_cur = "[v_base]"
        a_v1 = "[a_v1]"

    audio_mix_inputs: list[str] = [a_v1]

    # --- V2 overlay/blend track ---
    v1_total_dur = v1_dur
    raw_v1_total_dur = sum(
        float(c.get("crash_dur", 0.0) or 0.0)
        if float(c.get("crash_dur", 0.0) or 0.0) > 0.0
        else (c["seg_dur"] / c["speed"]) * ((2 if c["pingpong"] else 1) * c["repeat"])
        for c in v1
    )
    for j, c in enumerate(v2):
        is_image = bool(c.get("is_image"))
        if is_image:
            cmd.extend(_image_input_args(c["path"], c["effective_dur"]))
        else:
            cmd.extend(["-i", str(c["path"])])
        in_s = c["in_sec"]
        out_s = c["out_sec"]
        speed = c["speed"]
        effective_dur = c["effective_dur"]
        t_start = c["timeline_start"]
        t_end = t_start + effective_dur
        if v1 and t_end >= min(v1_total_dur, raw_v1_total_dur) - 0.04:
            target_end = max(v1_total_dur, t_end) + 0.05
            v2_pad_dur = max(effective_dur, target_end - t_start)
            t_end_expr = target_end
        else:
            v2_pad_dur = effective_dur
            t_end_expr = t_end
        has_vid = c.get("has_video", True)
        crop_filter = build_crop_filter(c) if has_vid else None
        v2_src_w = c["width"] if has_vid else canvas_w
        v2_src_h = c["height"] if has_vid else canvas_h
        if crop_filter:
            crop_l = max(0.0, float(c.get("crop_l", 0.0) or 0.0))
            crop_r = max(0.0, float(c.get("crop_r", 0.0) or 0.0))
            crop_t = max(0.0, float(c.get("crop_t", 0.0) or 0.0))
            crop_b = max(0.0, float(c.get("crop_b", 0.0) or 0.0))
            eff_src_w = _even_dim(v2_src_w * (1.0 - crop_l - crop_r))
            eff_src_h = _even_dim(v2_src_h * (1.0 - crop_t - crop_b))
        else:
            eff_src_w = _even_dim(v2_src_w)
            eff_src_h = _even_dim(v2_src_h)
        scaled_w = _even_dim(canvas_w * c["scale"])
        scaled_h = _even_dim(scaled_w * eff_src_h / max(1, eff_src_w))
        blend = c["blend"]
        opacity = c["opacity"]
        x_pos = c["x"]
        y_pos = c["y"]

        if has_vid:
            v2_norm: list[str] = []
            if crop_filter:
                v2_norm.append(crop_filter)
            if crop_filter or v2_src_w != scaled_w or v2_src_h != scaled_h:
                v2_norm.append(f"scale={scaled_w}:{scaled_h}")
            v2_norm.append("setsar=1")
            if c.get("fps") is None or abs(c["fps"] - 30.0) > 0.05:
                v2_norm.append("fps=30")
            v2_norm_str = f",{','.join(v2_norm)}" if v2_norm else ""
            if is_image:
                v2_chain = f"[{inp_idx}:v]trim=0:{c['effective_dur']:.6f},setpts=PTS-STARTPTS{v2_norm_str}"
            else:
                v2_chain = f"[{inp_idx}:v]trim=start={in_s:.6f}:end={out_s:.6f},setpts=PTS-STARTPTS{v2_norm_str}"
        else:
            seg_dur = out_s - in_s
            v2_chain = (
                f"color=c=black:s={scaled_w}x{scaled_h}:r=30:d={seg_dur:.6f},"
                f"format=yuv420p,setsar=1"
            )
        if not is_image:
            if c["reverse"]:
                v2_chain += ",reverse,setpts=PTS-STARTPTS"
            if abs(speed - 1.0) > 1e-4:
                v2_chain += f",setpts=PTS/{speed:.6f},fps=30"
        if c["flip_h"]:
            v2_chain += ",hflip"
        if c["flip_v"]:
            v2_chain += ",vflip"
        v2_chain += f",tpad=stop_mode=clone:stop_duration={v2_pad_dur:.6f},trim=duration={v2_pad_dur:.6f}"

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
            expr_x = build_piecewise_expr(kfs, "x", t_start, t_end, ease_aware=True, time_var="t")
            expr_y = build_piecewise_expr(kfs, "y", t_start, t_end, ease_aware=True, time_var="t")
            const_op = op_vals[0]
        else:
            op_varies = False
            xy_varies = False
            expr_x = f"{x_pos:.4f}"
            expr_y = f"{y_pos:.4f}"
            const_op = opacity

        if blend == "normal" or xy_varies:
            v2_chain += ",format=rgba"
            if op_varies:
                ccm_name = f"colorchannelmixer@v2op{j}"
                sendcmd_str, init_op = _build_opacity_sendcmd(kfs, c["effective_dur"], ccm_name)
                if sendcmd_str:
                    v2_chain += f",sendcmd=c='{sendcmd_str}',{ccm_name}=aa={init_op:.4f}"
                else:
                    v2_chain += f",colorchannelmixer=aa={init_op:.4f}"
            else:
                v2_chain += f",colorchannelmixer=aa={const_op:.4f}"
            v2_chain += f",setpts=N/(30*TB)+{t_start:.6f}/TB{v2_lbl}"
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
                f"eof_action=pass:enable='between(t,{t_start:.6f},{t_end_expr:.6f})'{v_next}"
            )
        else:
            # Blend in rgb24 on the exact V2 bounding box so YUV padding never shifts chroma green.
            static_x = float(kfs[0]["x"]) if has_kfs else x_pos
            static_y = float(kfs[0]["y"]) if has_kfs else y_pos
            box_w = max(2, min(scaled_w, canvas_w))
            box_h = max(2, min(scaled_h, canvas_h))
            v2_chain += ",format=rgb24"
            if box_w < scaled_w or box_h < scaled_h:
                crop_x = max(0, min(scaled_w - box_w, int(round((scaled_w - box_w) * static_x))))
                crop_y = max(0, min(scaled_h - box_h, int(round((scaled_h - box_h) * static_y))))
                v2_chain += f",crop={box_w}:{box_h}:{crop_x}:{crop_y}"
            ox = max(0, min(canvas_w - box_w, int(round((canvas_w - box_w) * static_x))))
            oy = max(0, min(canvas_h - box_h, int(round((canvas_h - box_h) * static_y))))
            v2_chain += f",setpts=N/(30*TB)+{t_start:.6f}/TB{v2_lbl}"
            filter_parts.append(v2_chain)
            b_main = f"[b_main_{j}]"
            b_main_rgb = f"[b_main_rgb_{j}]"
            b_sub = f"[b_sub_{j}]"
            sub_rgb = f"[sub_rgb_{j}]"
            blended_rgb = f"[blended_rgb_{j}]"
            filter_parts.append(f"{v_cur}split=2{b_main}{b_sub}")
            filter_parts.append(f"{b_main}format=rgb24{b_main_rgb}")
            filter_parts.append(
                f"{b_sub}format=rgb24,crop=w={box_w}:h={box_h}:x={ox}:y={oy}{sub_rgb}"
            )
            filter_parts.append(
                f"{sub_rgb}{v2_lbl}blend=all_mode={blend}:all_opacity={const_op:.4f}:"
                f"eof_action=pass:enable='between(t,{t_start:.6f},{t_end_expr:.6f})'{blended_rgb}"
            )
            filter_parts.append(
                f"{b_main_rgb}{blended_rgb}overlay=x={ox}:y={oy}:format=rgb:"
                f"eof_action=pass:enable='between(t,{t_start:.6f},{t_end_expr:.6f})',format=yuv420p{v_next}"
            )
        v_cur = v_next

        if not muted.get("v2") and c["has_audio"] and not c["mute"] and c["volume"] > 0.0:
            v2a_lbl = f"[v2a_{j}]"
            a_chain = build_audio_prep_chain(
                inp_idx,
                in_s,
                out_s,
                c["reverse"],
                speed,
                c["volume"],
                timeline_start=t_start,
                earrape=c.get("earrape", 0.0),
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
            crash_dur = float(c.get("crash_dur", 0.0) or 0.0)
            crash_frag_ms = float(c.get("crash_frag_ms", 25.0) or 25.0)
            repeat = max(1, int(c.get("repeat") or 1))
            if crash_dur > 0.0:
                frag_s = crash_frag_ms / 1000.0
                a_chain = _build_crash_audio_chain(
                    inp_idx,
                    c["in_sec"],
                    frag_s,
                    crash_dur,
                    c["volume"],
                    earrape=c.get("earrape", 0.0),
                    timeline_start=c["timeline_start"],
                )
                filter_parts.append(f"{a_chain}{a_lbl}")
            elif repeat > 1:
                unit_dur = c["seg_dur"] / c["speed"]
                a_chain = build_audio_prep_chain(
                    inp_idx,
                    c["in_sec"],
                    c["out_sec"],
                    c["reverse"],
                    c["speed"],
                    c["volume"],
                    timeline_start=0.0,
                    earrape=c.get("earrape", 0.0),
                )
                a_chain += f",apad,atrim=0:{unit_dur:.6f},asetpts=PTS-STARTPTS"
                unit_lbl = f"[{track_name}a_unit_{k}]"
                filter_parts.append(f"{a_chain}{unit_lbl}")
                has_delay = c["timeline_start"] > 0.001
                loop_lbl = f"[{track_name}a_loop_{k}]" if has_delay else a_lbl
                if repeat <= 12:
                    asplit_lbls = "".join(f"[{track_name}a_r{k}_{r}]" for r in range(repeat))
                    filter_parts.append(
                        f"{unit_lbl}asplit={repeat}{asplit_lbls};"
                        f"{asplit_lbls}concat=n={repeat}:v=0:a=1{loop_lbl}"
                    )
                else:
                    filter_parts.append(
                        f"{unit_lbl}aloop=loop={repeat - 1}:size=2147483647:start=0,asetpts=N/SR/TB{loop_lbl}"
                    )
                if has_delay:
                    delay_ms = int(round(c["timeline_start"] * 1000.0))
                    filter_parts.append(f"{loop_lbl}adelay={delay_ms}|{delay_ms}{a_lbl}")
            else:
                a_chain = build_audio_prep_chain(
                    inp_idx,
                    c["in_sec"],
                    c["out_sec"],
                    c["reverse"],
                    c["speed"],
                    c["volume"],
                    timeline_start=c["timeline_start"],
                    earrape=c.get("earrape", 0.0),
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
    if nut_pipe:
        cmd.extend([
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "rawvideo",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "pcm_s16le",
            "-f",
            "nut",
            "pipe:1",
        ])
    else:
        assert out_path is not None
        cmd.extend(["-filter_complex", filter_complex, *_intermediate_encode_args(out_path)])

    return cmd, (",".join(cut_specs) if cut_specs else None), total_dur, None


def assemble_nle_timeline(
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
    cmd, mosh_cuts_str, total_dur, err = build_nle_ffmpeg_command(
        v1,
        v2,
        a1,
        a2,
        a3,
        out_path=out_path,
        nut_pipe=False,
        muted_tracks=muted_tracks,
    )
    if err is not None:
        return None, err

    returncode, output = run_ffmpeg_streaming(
        cmd,
        timeout=180.0,
        expected_duration=total_dur,
        on_progress=on_progress,
    )
    if returncode != 0 or not out_path.is_file():
        return None, output or f"NLE pre-assembly ffmpeg exited with code {returncode}"

    return mosh_cuts_str, None
