"""Asynchronous transcode and sanitize job runner for corru Web UI."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
from typing import Any

from .config import (
    BASELINE_DIR,
    HOOK_ENV_MAP,
    HOOK_FIELDS,
    JOBS_WORK_DIR,
    MAX_JOBS,
    MAX_UI_OUTPUTS,
    PRESETS_PATH,
    REPO_ROOT,
    SYSTEM_FFMPEG,
    UI_OUTPUTS_DIR,
)
from .media import (
    get_media_duration,
    measure_audio_rms,
    measure_psnr_ssim,
    probe_media,
    run_ffmpeg_streaming,
    run_piped_ffmpeg_streaming,
    sanitize_media_file,
)
from .timeline import (
    assemble_nle_timeline,
    build_nle_ffmpeg_command,
    concat_mosh_inputs,
    concat_sequence_clips,
    expand_segments_spec,
    is_nle_fast_path,
)

INIT_LOCK = threading.Lock()
JOBS_COND = threading.Condition()
JOBS_LOCK = JOBS_COND
JOBS: dict[str, dict[str, Any]] = {}

_PREMUX_HOOKS = frozenset({"datamosh", "demux_rot", "nal_smash", "bitstream_chop", "packet_nibble"})


def _import_elf_lab():
    tools_dir = str(REPO_ROOT / "tools")
    if tools_dir not in sys.path:
        sys.path.insert(0, tools_dir)
    import elf_lab  # type: ignore[import-not-found]
    return elf_lab


def _prune_ui_outputs() -> None:
    """Prune stale output files and orphaned temp files in UI_OUTPUTS_DIR."""
    if not UI_OUTPUTS_DIR.exists():
        return
    now = time.time()
    outputs: list[tuple[float, Path]] = []
    try:
        for entry in UI_OUTPUTS_DIR.iterdir():
            if not entry.is_file():
                continue
            try:
                st = entry.stat()
            except OSError:
                continue
            if entry.name.startswith("_"):
                if now - st.st_mtime > 3600.0:
                    entry.unlink(missing_ok=True)
            elif entry.name.startswith(("out_", "san_")):
                outputs.append((st.st_mtime, entry))
    except OSError:
        return

    if len(outputs) > MAX_UI_OUTPUTS:
        outputs.sort(key=lambda item: item[0])
        for _, old_path in outputs[: len(outputs) - MAX_UI_OUTPUTS]:
            old_path.unlink(missing_ok=True)


def prune_jobs_locked() -> None:
    """Prune oldest finished jobs when JOBS exceeds MAX_JOBS. Caller must hold JOBS_LOCK."""
    if len(JOBS) > MAX_JOBS:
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
    _prune_ui_outputs()


def update_job(job_id: str, **fields: Any) -> None:
    """Update fields on an active job record under JOBS_COND and wake SSE listeners."""
    with JOBS_COND:
        job = JOBS.get(job_id)
        if job is not None:
            job.update(fields)
            job["_seq"] = int(job.get("_seq", 0)) + 1
            JOBS_COND.notify_all()


def ensure_baseline_initialized() -> None:
    """Ensure work/baseline/ and build/libcorru.so exist under INIT_LOCK."""
    libcorru = REPO_ROOT / "build" / "libcorru.so"
    if (BASELINE_DIR / "ffmpeg").exists() and libcorru.exists():
        return
    with INIT_LOCK:
        if not (BASELINE_DIR / "ffmpeg").exists():
            _import_elf_lab().copy_baseline_libs(verbose=False)
        if not libcorru.exists():
            subprocess.run(
                ["make"],
                cwd=REPO_ROOT,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )


def populate_job_dir(job_dir: Path) -> None:
    """Populate an isolated job directory from work/baseline/ via hardlinks or copy."""
    ensure_baseline_initialized()
    _import_elf_lab().reset_libraries(patched_dir=job_dir)


def _fail_job(job_id: str, error_msg: str, stderr_text: str = "") -> None:
    result: dict[str, Any] = {"ok": False, "error": error_msg}
    if stderr_text:
        result["stderr"] = stderr_text
    update_job(job_id, status="error", stage="error", result=result)


def _requires_premuxed_input(
    use_hooks: bool,
    hooks: dict[str, Any],
    segments_str: str,
    mosh_cut: float | None,
    mosh_cuts_str: str | None,
    measure_metrics: bool,
) -> bool:
    """Return True if any active hook or option requires a pre-muxed H.264/AAC file."""
    if measure_metrics or mosh_cut is not None or bool(mosh_cuts_str):
        return True
    if not use_hooks:
        return False
    for key in _PREMUX_HOOKS:
        val = hooks.get(key, hooks.get(f"CORRU_{key.upper()}"))
        if val is not None and float(val) > 0.0:
            return True
    if segments_str:
        presets = json.loads(PRESETS_PATH.read_text(encoding="utf-8")) if PRESETS_PATH.exists() else {}
        try:
            expanded = expand_segments_spec(segments_str, presets)
        except ValueError:
            expanded = segments_str
        for key in _PREMUX_HOOKS:
            if key in expanded:
                return True
    return False


def _build_corru_runtime_env(
    *,
    job_work_dir: Path,
    seed: int,
    use_hooks: bool,
    hooks: dict[str, Any],
    segments_str: str,
    mosh_cut: float | None,
    mosh_cuts_str: str | None,
) -> dict[str, str]:
    """Build subprocess environment for direct ffmpeg execution with libcorru.so."""
    env = os.environ.copy()
    existing_ld_path = env.get("LD_LIBRARY_PATH", "")
    env["LD_LIBRARY_PATH"] = (
        f"{job_work_dir}:{existing_ld_path}" if existing_ld_path else str(job_work_dir)
    )

    active_hooks = use_hooks or mosh_cut is not None or bool(mosh_cuts_str)
    if not active_hooks:
        env.pop("LD_PRELOAD", None)
        return env

    libcorru = REPO_ROOT / "build" / "libcorru.so"
    existing_preload = env.get("LD_PRELOAD", "")
    env["LD_PRELOAD"] = f"{libcorru}:{existing_preload}" if existing_preload else str(libcorru)
    env["CORRU_SEED"] = str(seed)
    env["CORRU_VERBOSE"] = "1"

    if not use_hooks:
        env["CORRU_INTENSITY"] = "0"
    else:
        global_int = hooks.get("intensity", hooks.get("CORRU_INTENSITY"))
        if global_int is not None:
            env["CORRU_INTENSITY"] = str(float(global_int))
        for field in HOOK_FIELDS:
            val = hooks.get(field, hooks.get(f"CORRU_{field.upper()}"))
            if val is not None:
                env[HOOK_ENV_MAP[field]] = str(float(val))
        if segments_str:
            presets = json.loads(PRESETS_PATH.read_text(encoding="utf-8")) if PRESETS_PATH.exists() else {}
            expanded = expand_segments_spec(segments_str, presets)
            if expanded:
                env["CORRU_SEGMENTS"] = expanded

    if mosh_cut is not None and mosh_cut >= 0.0:
        env["CORRU_MOSH_CUT"] = f"{mosh_cut:.6f}"
    if mosh_cuts_str:
        env["CORRU_MOSH_CUTS"] = mosh_cuts_str

    return env


def run_transcode_job(job_id: str, params: dict[str, Any]) -> None:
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
    measure_metrics: bool = bool(params.get("measure_metrics", False))

    UI_OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    ts_ms = int(time.time() * 1000)
    ext = "webm" if codec == "libvpx" else "mp4"
    out_name = f"out_{ts_ms}_{job_id[:6]}_{seed}.{ext}"
    out_path = UI_OUTPUTS_DIR / out_name

    concat_path: Path | None = None
    job_work_dir = JOBS_WORK_DIR / job_id
    transcode_input: Path | None = None
    nle_pipe_cmd: list[str] | None = None
    mosh_cut: float | None = None
    mosh_cuts_str: str | None = None
    transcode_start_prog = 0.05

    try:
        update_job(job_id, stage="preparing", progress=0.01)

        def _on_concat_progress(frac: float) -> None:
            update_job(job_id, progress=round(0.01 + 0.04 * frac, 4))

        def _on_nle_progress(frac: float) -> None:
            update_job(job_id, progress=round(0.02 + 0.23 * frac, 4))

        muted_tracks: dict[str, bool] = params.get("muted_tracks") or {}

        if nle_tracks is not None:
            v1 = nle_tracks["v1"]
            v2 = nle_tracks["v2"]
            a1 = nle_tracks["a1"]
            a2 = nle_tracks["a2"]
            a3 = nle_tracks["a3"]
            if is_nle_fast_path(v1, v2, a1, a2, a3, muted_tracks):
                transcode_input = v1[0]["path"]
            else:
                has_v1_mosh = any(c.get("mosh_after") for c in v1)
                needs_premux = has_v1_mosh or _requires_premuxed_input(
                    use_hooks, hooks, segments_str, None, None, measure_metrics
                )
                if not needs_premux:
                    nle_cmd, mosh_cuts_str, _, nle_err = build_nle_ffmpeg_command(
                        v1,
                        v2,
                        a1,
                        a2,
                        a3,
                        nut_pipe=True,
                        muted_tracks=muted_tracks,
                    )
                    if nle_err is not None:
                        _fail_job(job_id, "NLE assembly failed", nle_err)
                        return
                    if mosh_cuts_str:
                        needs_premux = True
                    else:
                        nle_pipe_cmd = nle_cmd
                        transcode_start_prog = 0.05

                if needs_premux:
                    update_job(job_id, stage="preparing", progress=0.02)
                    concat_path = UI_OUTPUTS_DIR / f"_nle_{job_id}.mp4"
                    try:
                        mosh_cuts_str, nle_err = assemble_nle_timeline(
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
                        _fail_job(job_id, f"NLE assembly failed: {exc}")
                        return
                    if nle_err is not None:
                        _fail_job(job_id, "NLE assembly failed", nle_err)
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
                    mosh_cuts_str, seq_err = concat_sequence_clips(
                        parsed_clips, concat_path, on_progress=_on_concat_progress
                    )
                except (subprocess.SubprocessError, ValueError, OSError) as exc:
                    _fail_job(job_id, f"Sequence pre-concat failed: {exc}")
                    return
                if seq_err is not None:
                    _fail_job(job_id, "Sequence pre-concat failed", seq_err)
                    return
                transcode_input = concat_path
        else:
            assert input_path is not None
            transcode_input = input_path
            if mosh_b_path is not None:
                concat_path = UI_OUTPUTS_DIR / f"_mosh_concat_{job_id}.mp4"
                try:
                    dur_a, concat_err = concat_mosh_inputs(
                        input_path, mosh_b_path, concat_path, on_progress=_on_concat_progress
                    )
                except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
                    _fail_job(job_id, f"A->B pre-concat failed: {exc}")
                    return
                if concat_err is not None:
                    _fail_job(job_id, "A->B pre-concat failed", concat_err)
                    return
                transcode_input = concat_path
                mosh_cut = dur_a

        populate_job_dir(job_work_dir)
        elf_lab = _import_elf_lab()

        if isinstance(elf_mode, list):
            modes = [str(m).strip() for m in elf_mode if str(m).strip() and str(m).strip() != "none"]
        else:
            modes = [m.strip() for m in str(elf_mode or "").split(",") if m.strip() and m.strip() != "none"]

        libs_list = [str(lib) for lib in elf_libs] if isinstance(elf_libs, list) and elf_libs else None
        if modes and elf_intensity > 0.0:
            for idx, mode in enumerate(modes):
                elf_lab.patch_libraries(
                    mode,
                    intensity=elf_intensity,
                    seed=seed + idx,
                    libs=libs_list,
                    stack=(idx > 0),
                    patched_dir=job_work_dir,
                )

        corru_env = _build_corru_runtime_env(
            job_work_dir=job_work_dir,
            seed=seed,
            use_hooks=use_hooks,
            hooks=hooks,
            segments_str=segments_str,
            mosh_cut=mosh_cut,
            mosh_cuts_str=mosh_cuts_str,
        )

        if codec == "libx264":
            ff_codec = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-b:v", "1200k", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
        elif codec == "mpeg4":
            ff_codec = ["-c:v", "mpeg4", "-q:v", "5", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
        else:
            ff_codec = ["-c:v", "libvpx", "-b:v", "1200k", "-c:a", "libvorbis", "-b:a", "128k"]

        ffmpeg_bin = job_work_dir / "ffmpeg"
        if not ffmpeg_bin.exists():
            ffmpeg_bin = SYSTEM_FFMPEG

        if nle_pipe_cmd is not None:
            input_args = ["-f", "nut", "-i", "pipe:0"]
        else:
            assert transcode_input is not None
            input_args = ["-i", str(transcode_input)]

        ff_cmd = [
            str(ffmpeg_bin),
            "-hide_banner",
            "-stats",
            "-stats_period",
            "0.25",
            "-y",
            *input_args,
            *ff_codec,
            str(out_path),
        ]

        update_job(job_id, stage="transcoding", progress=transcode_start_prog)
        transcode_end_prog = 0.82 if sanitize else 0.92

        def _on_transcode_progress(frac: float) -> None:
            span = transcode_end_prog - transcode_start_prog
            update_job(job_id, progress=round(transcode_start_prog + span * frac, 4))

        try:
            if nle_pipe_cmd is not None:
                returncode, combined_output = run_piped_ffmpeg_streaming(
                    nle_pipe_cmd,
                    ff_cmd,
                    cwd=REPO_ROOT,
                    consumer_env=corru_env,
                    timeout=120.0,
                    expected_duration=expected_duration,
                    on_progress=_on_transcode_progress,
                )
            else:
                returncode, combined_output = run_ffmpeg_streaming(
                    ff_cmd,
                    cwd=REPO_ROOT,
                    env=corru_env,
                    timeout=60.0,
                    expected_duration=expected_duration,
                    on_progress=_on_transcode_progress,
                )
        except subprocess.TimeoutExpired as exc:
            raw_out = exc.output
            stderr = raw_out.decode("utf-8", errors="replace") if isinstance(raw_out, bytes) else (raw_out or "")
            _fail_job(job_id, "Transcode timed out", stderr)
            return

        if returncode != 0 or not out_path.is_file():
            _fail_job(job_id, f"FFmpeg exited with code {returncode}", combined_output)
            return

        if sanitize:
            update_job(job_id, stage="sanitizing", progress=0.82)
            san_tmp = UI_OUTPUTS_DIR / f"_san_{job_id}.mp4"
            try:
                san_rc, san_output = sanitize_media_file(
                    out_path,
                    san_tmp,
                    expected_dur=expected_duration,
                    progress_start=0.82,
                    progress_end=0.95,
                    on_progress=lambda p: update_job(job_id, progress=p),
                )
            except subprocess.TimeoutExpired as exc:
                san_tmp.unlink(missing_ok=True)
                raw_out = exc.output
                stderr = raw_out.decode("utf-8", errors="replace") if isinstance(raw_out, bytes) else (raw_out or "")
                _fail_job(job_id, "Sanitize timed out after 120s", stderr)
                return

            if san_output:
                combined_output = f"{combined_output}\n--- sanitize ---\n{san_output}" if combined_output else san_output

            if san_rc != 0 or not san_tmp.is_file():
                san_tmp.unlink(missing_ok=True)
                _fail_job(job_id, f"Sanitize FFmpeg exited with code {san_rc}", combined_output)
                return

            final_path = out_path.with_suffix(".mp4")
            if final_path != out_path:
                out_path.unlink(missing_ok=True)
                out_path = final_path
                out_name = out_path.name
            os.replace(san_tmp, out_path)

        update_job(job_id, stage="analyzing", progress=0.95)

        probe: dict[str, Any] = {}
        duration = None
        try:
            probe = probe_media(out_path)
            raw_dur = probe.get("format", {}).get("duration")
            duration = round(float(raw_dur), 3) if raw_dur is not None else None
        except (subprocess.SubprocessError, ValueError, json.JSONDecodeError):
            pass

        if measure_metrics:
            psnr_db, ssim = measure_psnr_ssim(out_path, transcode_input)
            aud_rms = measure_audio_rms(out_path, transcode_input)
        else:
            psnr_db, ssim, aud_rms = None, None, None

        rel_out = out_path.relative_to(REPO_ROOT).as_posix()
        update_job(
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
        _fail_job(job_id, f"Unexpected transcode error: {exc}")
    finally:
        if concat_path is not None:
            concat_path.unlink(missing_ok=True)
        shutil.rmtree(job_work_dir, ignore_errors=True)


def run_sanitize_job(job_id: str, src_path: Path) -> None:
    """Execute a standalone Discord-safe sanitize job asynchronously."""
    UI_OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    dst_name = f"san_{src_path.stem}.mp4"
    dst_path = UI_OUTPUTS_DIR / dst_name
    tmp_path = UI_OUTPUTS_DIR / f"_san_{job_id}.mp4"

    try:
        update_job(job_id, stage="sanitizing", progress=0.05)
        expected_dur = get_media_duration(src_path) or 0.0

        try:
            returncode, combined_output = sanitize_media_file(
                src_path,
                tmp_path,
                expected_dur=expected_dur,
                progress_start=0.05,
                progress_end=0.92,
                on_progress=lambda p: update_job(job_id, progress=p),
            )
        except subprocess.TimeoutExpired as exc:
            raw_out = exc.output
            stderr = raw_out.decode("utf-8", errors="replace") if isinstance(raw_out, bytes) else (raw_out or "")
            _fail_job(job_id, "Sanitize timed out after 120s", stderr)
            return

        if returncode != 0 or not tmp_path.is_file():
            _fail_job(job_id, f"Sanitize FFmpeg exited with code {returncode}", combined_output)
            return

        os.replace(tmp_path, dst_path)
        update_job(job_id, stage="analyzing", progress=0.95)

        probe: dict[str, Any] = {}
        duration = None
        try:
            probe = probe_media(dst_path)
            raw_dur = probe.get("format", {}).get("duration")
            duration = round(float(raw_dur), 3) if raw_dur is not None else None
        except (subprocess.SubprocessError, ValueError, json.JSONDecodeError):
            pass

        rel_out = dst_path.relative_to(REPO_ROOT).as_posix()
        update_job(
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
        _fail_job(job_id, f"Unexpected sanitize error: {exc}")
    finally:
        tmp_path.unlink(missing_ok=True)
