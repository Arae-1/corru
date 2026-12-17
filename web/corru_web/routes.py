"""HTTP request handler, routing, streaming upload/download, and server entrypoint."""

from __future__ import annotations

import argparse
import gzip
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any
from urllib.parse import unquote, urlparse
import uuid

from .config import (
    AUDIO_EXTS,
    AUTOSAVE_DIR,
    BASELINE_DIR,
    ELF_MODES,
    HOOK_FIELDS,
    HOOK_SCHEMA,
    IMAGE_EXTS,
    PRESETS_PATH,
    PROJECTS_DIR,
    REPO_ROOT,
    SAMPLES_DIR,
    SID_RE,
    UPLOADS_DIR,
    UI_OUTPUTS_DIR,
    WEB_DIR,
    atomic_write_json,
    resolve_sample_path,
    resolve_target_libs,
    resolve_under,
    safe_filename,
)
from .jobs import (
    INIT_LOCK,
    JOBS,
    JOBS_COND,
    JOBS_LOCK,
    prune_jobs_locked,
    run_sanitize_job,
    run_transcode_job,
)
from .media import extract_media_details, get_media_duration, list_inputs, probe_media
from .timeline import (
    parse_audio_clip,
    parse_v1_clip,
    parse_v2_clip,
    serialize_segments,
    v1_total_end,
)

_PROJECT_CACHE_LOCK = threading.Lock()
_PROJECT_CACHE: dict[str, tuple[int, int, dict[str, Any]]] = {}
_BOUNDARY_RE = re.compile(r'boundary=(?:"([^"]+)"|([^;\s]+))', re.IGNORECASE)
_FILENAME_RE = re.compile(rb'filename="([^"]*)"', re.IGNORECASE)
_DISP_NAME_RE = re.compile(rb'name="([^"]*)"', re.IGNORECASE)
_STATIC_ETAG_EXTS = {".html", ".css", ".js", ".json"}
_GZIP_MIN_BYTES = 1024
_GZIP_MAX_STATIC_BYTES = 8 * 1024 * 1024


def _is_compressible_type(ctype: str) -> bool:
    base = ctype.split(";", 1)[0].strip().lower()
    return base.startswith("text/") or base in ("application/javascript", "application/json")


def _resolve_project_path(raw_name: str) -> tuple[str, Path] | tuple[None, None]:
    cleaned = str(raw_name or "").strip()
    if not cleaned:
        return None, None
    stem = cleaned[:-5] if cleaned.lower().endswith(".json") else cleaned
    safe_stem = safe_filename(stem, default="project")
    filename = f"{safe_stem}.json"
    target = resolve_under(PROJECTS_DIR, filename)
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


def list_projects() -> list[dict[str, Any]]:
    """Return sorted project metadata list, caching parsed JSON per (mtime_ns, size)."""
    if not PROJECTS_DIR.exists():
        return []
    entries: list[dict[str, Any]] = []
    seen_names: set[str] = set()

    for path in PROJECTS_DIR.glob("*.json"):
        if not path.is_file():
            continue
        try:
            st = path.stat()
        except OSError:
            continue
        fname = path.name
        seen_names.add(fname)

        with _PROJECT_CACHE_LOCK:
            cached = _PROJECT_CACHE.get(fname)
            if cached is not None and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
                entries.append(cached[2])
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
            updated_at = st.st_mtime
        entry = {
            "name": str(data.get("name") or path.stem),
            "filename": fname,
            "updated_at": float(updated_at),
            "v1_count": len(v1) if isinstance(v1, list) else 0,
            "v2_count": len(v2) if isinstance(v2, list) else 0,
            "a1_count": len(a1) if isinstance(a1, list) else 0,
            "fx_count": len(fx) if isinstance(fx, list) else 0,
            "duration": _compute_project_duration(proj),
        }
        with _PROJECT_CACHE_LOCK:
            _PROJECT_CACHE[fname] = (st.st_mtime_ns, st.st_size, entry)
        entries.append(entry)

    with _PROJECT_CACHE_LOCK:
        stale = [k for k in _PROJECT_CACHE if k not in seen_names]
        for k in stale:
            _PROJECT_CACHE.pop(k, None)

    entries.sort(key=lambda item: item["updated_at"], reverse=True)
    return entries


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


def _stream_raw_to_file(rfile: io.BufferedIOBase, length: int, dst_path: Path) -> None:
    """Stream exact `length` bytes from rfile into dst_path in 64KB chunks."""
    remaining = length
    with dst_path.open("wb") as fh:
        while remaining > 0:
            chunk = rfile.read(min(65536, remaining))
            if not chunk:
                break
            fh.write(chunk)
            remaining -= len(chunk)


def _stream_multipart_to_file(
    rfile: io.BufferedIOBase,
    length: int,
    boundary: bytes,
    dst_path: Path,
) -> tuple[bool, str | None]:
    """Stream the first file part from a multipart/form-data body directly to dst_path."""
    delim = b"--" + boundary
    end_marker = b"\r\n" + delim
    tail_keep = len(end_marker) + 4
    remaining = length
    buf = b""
    in_file = False
    found_file = False
    filename: str | None = None

    with dst_path.open("wb") as fh:
        while remaining > 0 or buf:
            if remaining > 0:
                chunk = rfile.read(min(65536, remaining))
                if chunk:
                    buf += chunk
                    remaining -= len(chunk)
                else:
                    remaining = 0

            if not in_file:
                idx = buf.find(delim)
                if idx == -1:
                    if remaining == 0:
                        break
                    if len(buf) > len(delim):
                        buf = buf[-(len(delim)):]
                    continue
                hdr_start = idx + len(delim)
                if buf[hdr_start : hdr_start + 2] == b"--":
                    break
                hdr_end = buf.find(b"\r\n\r\n", hdr_start)
                if hdr_end == -1:
                    if remaining == 0:
                        break
                    continue
                headers_bytes = buf[hdr_start:hdr_end]
                fn_match = _FILENAME_RE.search(headers_bytes)
                name_match = _DISP_NAME_RE.search(headers_bytes)
                is_file_part = fn_match is not None or (
                    name_match is not None and name_match.group(1) == b"file"
                )
                buf = buf[hdr_end + 4 :]
                if is_file_part:
                    if fn_match is not None:
                        filename = fn_match.group(1).decode("utf-8", errors="replace")
                    in_file = True
                    found_file = True
                else:
                    continue

            if in_file:
                end_idx = buf.find(end_marker)
                if end_idx != -1:
                    fh.write(buf[:end_idx])
                    # Drain any remaining request bytes cleanly for HTTP/1.1 keep-alive.
                    while remaining > 0:
                        drain = rfile.read(min(65536, remaining))
                        if not drain:
                            break
                        remaining -= len(drain)
                    return True, filename
                if remaining == 0:
                    fh.write(buf)
                    return True, filename
                if len(buf) > tail_keep:
                    flush_len = len(buf) - tail_keep
                    fh.write(buf[:flush_len])
                    buf = buf[flush_len:]

    return found_file, filename


class CorruHandler(BaseHTTPRequestHandler):
    """HTTP request handler for the corru Web UI and API."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _accepts_gzip(self) -> bool:
        accept_enc = self.headers.get("Accept-Encoding", "")
        if not accept_enc:
            return False
        for part in accept_enc.split(","):
            token = part.split(";", 1)[0].strip().lower()
            if token == "gzip":
                return True
        return False

    def _send_json(
        self,
        status: int,
        payload: dict[str, Any],
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload).encode("utf-8")
        use_gzip = len(body) > _GZIP_MIN_BYTES and self._accepts_gzip()
        if use_gzip:
            body = gzip.compress(body, compresslevel=6)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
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

        st = path.stat()
        file_size = st.st_size
        ctype, _ = mimetypes.guess_type(str(path))
        if not ctype:
            ctype = "application/octet-stream"

        is_static_asset = path.suffix.lower() in _STATIC_ETAG_EXTS
        etag = f'W/"{file_size}-{st.st_mtime_ns}"' if is_static_asset else None

        range_header = self.headers.get("Range")
        if etag and not range_header:
            inm = self.headers.get("If-None-Match", "")
            if inm:
                tags = {t.strip() for t in inm.split(",")}
                if "*" in tags or etag in tags:
                    self.send_response(HTTPStatus.NOT_MODIFIED)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return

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
        use_gzip = (
            status == HTTPStatus.OK
            and not range_header
            and _GZIP_MIN_BYTES < file_size <= _GZIP_MAX_STATIC_BYTES
            and _is_compressible_type(ctype)
            and self._accepts_gzip()
        )
        compressed_body: bytes | None = None
        if use_gzip:
            compressed_body = gzip.compress(path.read_bytes(), compresslevel=6)
            content_len = len(compressed_body)

        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(content_len))
        if etag:
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.end_headers()

        if head_only or content_len == 0:
            return

        if compressed_body is not None:
            try:
                self.wfile.write(compressed_body)
            except BrokenPipeError:
                pass
            return

        with path.open("rb") as fh:
            try:
                self.wfile.flush()
                out_fd = self.wfile.fileno()
                in_fd = fh.fileno()
                offset = start
                remaining = content_len
                while remaining > 0:
                    sent = os.sendfile(out_fd, in_fd, offset, remaining)
                    if sent <= 0:
                        break
                    offset += sent
                    remaining -= sent
                return
            except (AttributeError, io.UnsupportedOperation, OSError):
                pass

            fh.seek(start)
            remaining = content_len
            while remaining > 0:
                chunk = fh.read(min(65536, remaining))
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
                    "inputs": list_inputs(),
                    "elf_modes": ELF_MODES,
                    "libs": resolve_target_libs(),
                    "hooks": HOOK_FIELDS,
                    "hook_schema": HOOK_SCHEMA,
                },
            )
            return

        if req_path == "/api/autosave":
            self._handle_autosave_get()
            return

        if req_path == "/api/projects":
            self._send_json(HTTPStatus.OK, {"ok": True, "projects": list_projects()})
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
            rest = req_path.removeprefix("/api/jobs/").strip("/")
            if rest.endswith("/events"):
                job_id = rest.removesuffix("/events").strip("/")
                self._handle_job_events(job_id)
                return
            job_id = rest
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
            target = resolve_under(SAMPLES_DIR, rel)
            if target is None:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self._serve_file(target, head_only=head_only)
            return

        if req_path == "/":
            target = WEB_DIR / "index.html"
        else:
            rel = req_path.lstrip("/")
            target = resolve_under(WEB_DIR, rel)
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
        target = resolve_under(UPLOADS_DIR, sub_rel)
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

        content_type = self.headers.get("Content-Type", "")
        filename = self.headers.get("X-Filename", "")
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

        fd, tmp_name = tempfile.mkstemp(prefix=".upload_", dir=str(UPLOADS_DIR))
        os.close(fd)
        tmp_path = Path(tmp_name)

        try:
            if content_type.startswith("multipart/form-data"):
                b_match = _BOUNDARY_RE.search(content_type)
                if not b_match:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing multipart boundary"})
                    return
                boundary = (b_match.group(1) or b_match.group(2)).encode("utf-8")
                found, part_filename = _stream_multipart_to_file(self.rfile, length, boundary, tmp_path)
                if not found:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "No file part in multipart upload"})
                    return
                filename = part_filename or filename or "upload.mp4"
            else:
                _stream_raw_to_file(self.rfile, length, tmp_path)

            safe_name = safe_filename(filename or "upload.mp4")
            dest = UPLOADS_DIR / safe_name
            os.replace(tmp_path, dest)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

        try:
            probe = probe_media(dest)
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
                "media_type": "image" if ext in IMAGE_EXTS else ("audio" if ext in AUDIO_EXTS else "video"),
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
        for track_key, track_val in (("v1", v1_raw), ("v2", v2_raw), ("a1", a1_raw), ("a2", a2_raw), ("a3", a3_raw)):
            if track_val is not None and not isinstance(track_val, list):
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"'{track_key}' must be an array"})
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
                parsed_v1 = [parse_v1_clip(i, item) for i, item in enumerate(v1_raw or [])]
                parsed_v2 = [parse_v2_clip(i, item) for i, item in enumerate(v2_raw or [])]
                parsed_a1 = [parse_audio_clip("A1", i, item) for i, item in enumerate(a1_raw or [])]
                parsed_a2 = [parse_audio_clip("A2", i, item) for i, item in enumerate(a2_raw or [])]
                parsed_a3 = [parse_audio_clip("A3", i, item) for i, item in enumerate(a3_raw or [])]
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
            v1_dur = v1_total_end(parsed_v1)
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
                clip_path = resolve_sample_path(clip_rel)
                if clip_path is None or not clip_path.is_file():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip {idx} not found: {clip_rel}"})
                    return
                try:
                    details = extract_media_details(clip_path)
                except (subprocess.SubprocessError, ValueError, OSError, json.JSONDecodeError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Failed to probe clip {idx}: {exc}"})
                    return
                dur = details["dur"]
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
                        "width": details["width"],
                        "height": details["height"],
                        "dur": dur,
                        "has_audio": details["has_audio"],
                        "fps": details["fps"],
                        "pix_fmt": details["pix_fmt"],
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
            input_path = resolve_sample_path(input_rel)
            if input_path is None or not input_path.is_file():
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Input file not found: {input_rel}"})
                return
            expected_duration = get_media_duration(input_path) or 0.0

            mosh_b_rel = str(body.get("mosh_b") or "").strip()
            if mosh_b_rel:
                mosh_b_path = resolve_sample_path(mosh_b_rel)
                if mosh_b_path is None or not mosh_b_path.is_file():
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Clip B file not found: {mosh_b_rel}"})
                    return
                expected_duration += get_media_duration(mosh_b_path) or 0.0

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
                raw_segments = body.get("segments")
                raw_fx_tracks = body.get("fx_tracks")
                seg_total_dur = expected_duration
                if nle_tracks is not None and nle_tracks.get("v1"):
                    v1_clips = nle_tracks["v1"]
                    raw_v1_dur = sum(
                        float(c.get("crash_dur", 0.0) or 0.0)
                        if float(c.get("crash_dur", 0.0) or 0.0) > 0.0
                        else (c["seg_dur"] / c["speed"]) * ((2 if c["pingpong"] else 1) * c["repeat"])
                        for c in v1_clips
                    )
                    snap_end = min(expected_duration, raw_v1_dur)
                    target_fx_end = expected_duration + 0.05

                    def _extend_end_segments(segs: list[Any]) -> list[Any]:
                        extended: list[Any] = []
                        for seg in segs:
                            if isinstance(seg, dict) and seg.get("end") is not None:
                                end_val = float(seg["end"])
                                if end_val >= snap_end - 0.04:
                                    extended.append({**seg, "end": max(end_val, target_fx_end)})
                                    continue
                            extended.append(seg)
                        return extended

                    if isinstance(raw_segments, list):
                        raw_segments = _extend_end_segments(raw_segments)
                    if isinstance(raw_fx_tracks, list):
                        raw_fx_tracks = [
                            {**tr, "segments": _extend_end_segments(tr["segments"])}
                            if isinstance(tr, dict) and isinstance(tr.get("segments"), list)
                            else tr
                            for tr in raw_fx_tracks
                        ]
                    if expected_duration > 0:
                        seg_total_dur = target_fx_end
                segments_str = serialize_segments(
                    raw_segments,
                    hooks,
                    total_dur=seg_total_dur,
                    fx_tracks=raw_fx_tracks,
                )
            except (TypeError, ValueError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid segments: {exc}"})
                return

        job_id = uuid.uuid4().hex[:12]
        with JOBS_LOCK:
            prune_jobs_locked()
            JOBS[job_id] = {
                "job_id": job_id,
                "status": "running",
                "stage": "preparing",
                "progress": 0.0,
                "result": None,
                "created_at": time.time(),
                "_seq": 0,
            }
            JOBS_COND.notify_all()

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
            "measure_metrics": bool(body.get("measure_metrics", False)),
        }
        worker = threading.Thread(target=run_transcode_job, args=(job_id, params), daemon=True)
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

        src_path = resolve_under(UI_OUTPUTS_DIR, raw_filename)
        if src_path is None or not src_path.is_file():
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Output file not found: {raw_filename}"})
            return

        job_id = uuid.uuid4().hex[:12]
        with JOBS_LOCK:
            prune_jobs_locked()
            JOBS[job_id] = {
                "job_id": job_id,
                "status": "running",
                "stage": "sanitizing",
                "progress": 0.0,
                "result": None,
                "created_at": time.time(),
                "_seq": 0,
            }
            JOBS_COND.notify_all()

        worker = threading.Thread(target=run_sanitize_job, args=(job_id, src_path), daemon=True)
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
        atomic_write_json(target, payload)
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
        atomic_write_json(target, payload)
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
        with _PROJECT_CACHE_LOCK:
            _PROJECT_CACHE.pop(filename, None)
        self._send_json(HTTPStatus.OK, {"ok": True, "filename": filename})

    def _handle_job_events(self, job_id: str) -> None:
        with JOBS_COND:
            if job_id not in JOBS:
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Job not found: {job_id}"})
                return

        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        last_seq = -1
        while True:
            with JOBS_COND:
                job = JOBS.get(job_id)
                if job is None:
                    break
                seq = int(job.get("_seq", 0))
                if seq == last_seq and job.get("status") not in ("done", "error"):
                    JOBS_COND.wait(timeout=15.0)
                    job = JOBS.get(job_id)
                    if job is None:
                        break
                    seq = int(job.get("_seq", 0))
                snapshot = {
                    "ok": True,
                    "job_id": job["job_id"],
                    "status": job["status"],
                    "progress": job["progress"],
                    "stage": job["stage"],
                    "result": job["result"],
                }

            try:
                if seq != last_seq:
                    last_seq = seq
                    payload = f"data: {json.dumps(snapshot)}\n\n".encode("utf-8")
                    self.wfile.write(payload)
                    self.wfile.flush()
                else:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                break

            if snapshot["status"] in ("done", "error"):
                break

    def _handle_reset(self) -> None:
        tools_dir = str(REPO_ROOT / "tools")
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import elf_lab  # type: ignore[import-not-found]

        with INIT_LOCK:
            try:
                restored = elf_lab.reset_libraries()
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "stdout": f"Restored {restored} file(s) from {BASELINE_DIR} to {elf_lab.PATCHED_DIR}.\n",
                        "stderr": "",
                    },
                )
            except (FileNotFoundError, OSError) as exc:
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": False,
                        "stdout": "",
                        "stderr": str(exc),
                    },
                )


def _warm_caches() -> None:
    """Warm media input list and elf_lab scan caches in the background."""
    try:
        list_inputs()
    except Exception:
        pass
    try:
        tools_dir = str(REPO_ROOT / "tools")
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import elf_lab  # type: ignore[import-not-found]

        libs = resolve_target_libs()
        if elf_lab.BASELINE_DIR.is_dir():
            elf_lab.scan_directory(elf_lab.BASELINE_DIR, libs)
            for lib_name in libs:
                elf_lab.load_text_candidates(lib_name)
    except Exception:
        pass


def run_server(host: str = "127.0.0.1", port: int = 8765) -> int:
    """Start the ThreadingHTTPServer for the corru Web UI."""
    server = ThreadingHTTPServer((host, port), CorruHandler)
    threading.Thread(target=_warm_caches, name="corru-cache-warmup", daemon=True).start()
    print(f"[corru] Web UI listening on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[corru] Shutting down Web UI server.", flush=True)
    finally:
        server.server_close()
    return 0


def main() -> int:
    """CLI entrypoint for launching the corru Web UI server."""
    parser = argparse.ArgumentParser(description="Run the corru Web UI HTTP server.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    args = parser.parse_args()
    return run_server(host=args.host, port=args.port)
