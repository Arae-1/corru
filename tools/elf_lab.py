#!/usr/bin/env python3
"""Pure-Python ELF64 inspection and binary table-modification tool for FFmpeg/x264."""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
from typing import Callable, Iterable

REPO_ROOT = Path(__file__).resolve().parent.parent
WORK_DIR = REPO_ROOT / "work"
BASELINE_DIR = WORK_DIR / "baseline"
PATCHED_DIR = WORK_DIR / "patched"
CACHE_DIR = WORK_DIR / "cache"
MANIFEST_PATH = PATCHED_DIR / "manifest.json"

DEFAULT_TEXT_LIBS = (
    "libswscale",
    "libswresample",
    "libavcodec",
    "libx264",
    "libavfilter",
)

TARGET_LIB_PREFIXES = (
    "libavcodec.so",
    "libavfilter.so",
    "libavformat.so",
    "libswscale.so",
    "libswresample.so",
    "libavutil.so",
    "libx264.so",
)

TARGET_SECTIONS = (".rodata", ".data", ".data.rel.ro", ".text")

ELF_MAGIC = b"\x7fELF"
ELFCLASS64 = 2
ELFDATA2LSB = 1
ELFDATA2MSB = 2
SHN_XINDEX = 0xFFFF

_CACHE_LOCK = threading.Lock()
_ELF_SECTIONS_CACHE: dict[tuple[str, int, int, tuple[str, ...]], dict[str, "ElfSection"]] = {}
_RODATA_SCAN_CACHE: dict[tuple[str, int, int], list["ScanTarget"]] = {}
_TEXT_INDEX_CACHE: dict[tuple[str, int, int], list[list[object]]] = {}


@dataclass(frozen=True)
class ElfSection:
    """Metadata for a single ELF64 section."""

    name: str
    offset: int
    vaddr: int
    size: int
    sh_type: int
    sh_flags: int


@dataclass(frozen=True)
class ScanTarget:
    """A discovered table or constant inside an ELF section."""

    library: str
    section: str
    offset: int
    size: int
    category: str
    elem_type: str
    count: int
    description: str
    sample_bytes: str


def read_elf_sections(
    path: str | Path,
    section_names: Iterable[str] = TARGET_SECTIONS,
) -> dict[str, ElfSection]:
    """Parse ELF64 section headers in pure Python and return requested sections."""
    file_path = Path(path)
    wanted = set(section_names)
    cache_key: tuple[str, int, int, tuple[str, ...]] | None = None
    try:
        st = file_path.stat()
        cache_key = (str(file_path), st.st_size, st.st_mtime_ns, tuple(sorted(wanted)))
        with _CACHE_LOCK:
            cached = _ELF_SECTIONS_CACHE.get(cache_key)
            if cached is not None:
                return dict(cached)
    except OSError:
        cache_key = None

    with file_path.open("rb") as f:
        ehdr = f.read(64)
        if len(ehdr) < 64 or ehdr[:4] != ELF_MAGIC:
            raise ValueError(f"{file_path} is not a valid ELF file")
        if ehdr[4] != ELFCLASS64:
            raise ValueError(f"{file_path} is not ELF64 (EI_CLASS={ehdr[4]})")

        ei_data = ehdr[5]
        if ei_data == ELFDATA2LSB:
            endian = "<"
        elif ei_data == ELFDATA2MSB:
            endian = ">"
        else:
            raise ValueError(f"{file_path} has unsupported endianness ({ei_data})")

        e_shoff, = struct.unpack_from(f"{endian}Q", ehdr, 40)
        e_shentsize, e_shnum, e_shstrndx = struct.unpack_from(f"{endian}HHH", ehdr, 58)
        if e_shoff == 0 or e_shentsize < 64:
            return {}

        if e_shnum == 0:
            f.seek(e_shoff)
            sh0 = f.read(e_shentsize)
            e_shnum, = struct.unpack_from(f"{endian}Q", sh0, 32)

        if e_shstrndx == SHN_XINDEX:
            f.seek(e_shoff)
            sh0 = f.read(e_shentsize)
            e_shstrndx, = struct.unpack_from(f"{endian}I", sh0, 44)

        shstr_hdr_off = e_shoff + e_shstrndx * e_shentsize
        f.seek(shstr_hdr_off)
        shstr_hdr = f.read(e_shentsize)
        shstr_off, shstr_size = struct.unpack_from(f"{endian}QQ", shstr_hdr, 24)

        f.seek(shstr_off)
        shstrtab = f.read(shstr_size)

        f.seek(e_shoff)
        sh_table = f.read(e_shnum * e_shentsize)

    sections: dict[str, ElfSection] = {}
    for idx in range(e_shnum):
        base = idx * e_shentsize
        sh_name, sh_type, sh_flags, sh_addr, sh_offset, sh_size = struct.unpack_from(
            f"{endian}IIQQQQ", sh_table, base
        )
        end = shstrtab.find(b"\x00", sh_name)
        name = (
            shstrtab[sh_name:end] if end != -1 else shstrtab[sh_name:]
        ).decode("ascii", errors="replace")
        if not wanted or name in wanted:
            sections[name] = ElfSection(
                name=name,
                offset=sh_offset,
                vaddr=sh_addr,
                size=sh_size,
                sh_type=sh_type,
                sh_flags=sh_flags,
            )
    if cache_key is not None:
        with _CACHE_LOCK:
            _ELF_SECTIONS_CACHE[cache_key] = dict(sections)
    return sections


def _resolve_ldd_paths(ffmpeg_path: Path) -> dict[str, Path]:
    """Resolve shared library paths using ldd as a fallback."""
    resolved: dict[str, Path] = {}
    try:
        proc = subprocess.run(
            ["ldd", str(ffmpeg_path)],
            check=True,
            capture_output=True,
            text=True,
        )
    except (OSError, subprocess.SubprocessError):
        return resolved

    for line in proc.stdout.splitlines():
        if "=>" not in line:
            continue
        left, right = line.split("=>", 1)
        lib_name = left.strip()
        path_part = right.strip().split(" ", 1)[0]
        if path_part.startswith("/"):
            resolved[lib_name] = Path(path_part)
    return resolved


def _link_or_copy(src: Path, dst: Path) -> None:
    """Hardlink src to dst, falling back to atomic copy if hardlinking fails."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() or dst.is_symlink():
        dst.unlink()
    try:
        os.link(src, dst)
    except OSError:
        _atomic_copy(src, dst)


def _populate_dir_from_baseline(
    target_dir: Path,
    only_missing: bool = False,
    baseline_dir: Path = BASELINE_DIR,
) -> int:
    """Populate target_dir from baseline_dir using hardlinks with copy fallback.

    When resetting (only_missing=False), skips files that are already hardlinked
    to the exact same baseline inode or have matching size/mtime and are not
    listed as modified in manifest.json.
    """
    target_dir.mkdir(parents=True, exist_ok=True)
    touched_libs: set[str] | None = None
    if not only_missing:
        manifest_path = target_dir / "manifest.json"
        if manifest_path.exists():
            try:
                manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
                raw_touched = manifest_data.get("touched_libs")
                if isinstance(raw_touched, list):
                    touched_libs = {str(x) for x in raw_touched}
                elif isinstance(manifest_data.get("mutations"), list):
                    touched_libs = {
                        str(m["library"])
                        for m in manifest_data["mutations"]
                        if isinstance(m, dict) and "library" in m
                    }
            except (OSError, json.JSONDecodeError, TypeError, ValueError):
                touched_libs = None

    count = 0
    for src in sorted(baseline_dir.iterdir()):
        if not src.is_file():
            continue
        dst = target_dir / src.name
        if dst.exists() and not dst.is_symlink():
            if only_missing:
                continue
            try:
                src_st = src.stat()
                dst_st = dst.stat()
                if src_st.st_dev == dst_st.st_dev and src_st.st_ino == dst_st.st_ino:
                    continue
                if (
                    touched_libs is not None
                    and src.name not in touched_libs
                    and src_st.st_size == dst_st.st_size
                    and src_st.st_mtime_ns == dst_st.st_mtime_ns
                ):
                    continue
            except OSError:
                pass
        _link_or_copy(src, dst)
        count += 1
    return count


def _atomic_replace(
    dst: Path,
    writer: Callable[[Path], None],
    mode_src: Path | None = None,
    preserve_existing_mode: bool = True,
) -> None:
    """Write to dst via a temporary file + os.replace to avoid ETXTBSY."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dst.name}.", dir=str(dst.parent))
    tmp_path = Path(tmp_name)
    try:
        os.close(fd)
        writer(tmp_path)
        if mode_src is not None:
            shutil.copymode(mode_src, tmp_path)
        elif preserve_existing_mode and dst.exists():
            shutil.copymode(dst, tmp_path)
        os.replace(tmp_path, dst)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def _atomic_copy(src: Path, dst: Path) -> None:
    """Copy src to dst via a temporary file + os.replace to avoid ETXTBSY."""
    _atomic_replace(dst, lambda tmp: shutil.copy2(src, tmp), preserve_existing_mode=False)


def _atomic_write_bytes(dst: Path, data: bytes | bytearray, mode_src: Path | None = None) -> None:
    """Write bytes to dst via a temporary file + os.replace to avoid ETXTBSY."""
    _atomic_replace(dst, lambda tmp: tmp.write_bytes(data), mode_src=mode_src)


def _atomic_write_text(
    dst: Path,
    text: str,
    encoding: str = "utf-8",
    mode_src: Path | None = None,
) -> None:
    """Write text to dst via a temporary file + os.replace."""
    _atomic_replace(dst, lambda tmp: tmp.write_text(text, encoding=encoding), mode_src=mode_src)


def discover_baseline_libs(base_dir: Path = BASELINE_DIR) -> list[str]:
    """Return sorted shared library filenames present in base_dir."""
    if not base_dir.exists():
        return []
    return sorted(p.name for p in base_dir.glob("*.so*") if p.is_file())


def _resolve_lib_names(
    requested_libs: Iterable[str],
    available_libs: Iterable[str],
) -> list[str]:
    """Resolve requested library names against available .so filenames.

    Exact matches are kept as-is. Otherwise, names are matched by base prefix
    (``name.split('.so', 1)[0]``) so e.g. ``libavcodec.so.62`` or ``libavcodec``
    resolves to ``libavcodec.so.61`` on another distro.
    """
    avail_list = list(available_libs)
    avail_set = set(avail_list)
    resolved: list[str] = []
    seen: set[str] = set()

    for req in requested_libs:
        req_clean = req.strip()
        if not req_clean:
            continue
        if req_clean in avail_set:
            matches = [req_clean]
        else:
            req_prefix = req_clean.split(".so", 1)[0]
            matches = [a for a in avail_list if a.split(".so", 1)[0] == req_prefix]
            if not matches:
                matches = [req_clean]
        for match in matches:
            if match not in seen:
                seen.add(match)
                resolved.append(match)
    return resolved


def copy_baseline_libs(verbose: bool = False) -> list[tuple[str, Path]]:
    """Copy ffmpeg binary and target shared libraries to baseline and patched dirs."""
    ffmpeg_bin = shutil.which("ffmpeg")
    ffmpeg_path = Path(ffmpeg_bin) if ffmpeg_bin else Path("/usr/bin/ffmpeg")
    if not ffmpeg_path.exists():
        raise FileNotFoundError(f"ffmpeg binary not found at {ffmpeg_path}")

    BASELINE_DIR.mkdir(parents=True, exist_ok=True)
    PATCHED_DIR.mkdir(parents=True, exist_ok=True)

    ldd_map = _resolve_ldd_paths(ffmpeg_path)
    matched_libs = sorted(
        (lib_name, path)
        for lib_name, path in ldd_map.items()
        if lib_name.startswith(TARGET_LIB_PREFIXES) and path.exists()
    )
    if not matched_libs:
        raise RuntimeError(f"no target FFmpeg/x264 shared libraries found via ldd {ffmpeg_path}")

    sources: list[tuple[str, Path]] = [("ffmpeg", ffmpeg_path), *matched_libs]
    copied: list[tuple[str, Path]] = []

    for name, src in sources:
        real_src = src.resolve()
        baseline_dst = BASELINE_DIR / name
        _atomic_copy(real_src, baseline_dst)
        _link_or_copy(baseline_dst, PATCHED_DIR / name)
        copied.append((name, real_src))
        if verbose:
            size_kb = real_src.stat().st_size / 1024.0
            print(f"Copied {name:<20} <- {real_src} ({size_kb:,.1f} KiB)")

    if MANIFEST_PATH.exists():
        MANIFEST_PATH.unlink()

    return copied


def cmd_copy_libs(_args: argparse.Namespace) -> int:
    """Copy ffmpeg binary and target shared libraries to baseline and patched dirs."""
    try:
        copy_baseline_libs(verbose=True)
    except (FileNotFoundError, RuntimeError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    print(f"\nBaseline: {BASELINE_DIR}")
    print(f"Patched:  {PATCHED_DIR}")
    return 0


def _find_all(haystack: bytes, needle: bytes) -> list[int]:
    """Return all byte offsets where needle occurs in haystack."""
    offsets: list[int] = []
    start = 0
    while True:
        idx = haystack.find(needle, start)
        if idx == -1:
            break
        offsets.append(idx)
        start = idx + 1
    return offsets


# Known quantization matrices (prefix or full patterns)
_QUANT_SIGNATURES: tuple[tuple[str, tuple[int, ...], int], ...] = (
    (
        "MPEG default intra quant matrix",
        (8, 16, 19, 22, 26, 27, 29, 34, 16, 16, 22, 24, 27, 29, 34, 37),
        64,
    ),
    (
        "JPEG Annex K luminance quant matrix",
        (16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55),
        64,
    ),
    (
        "JPEG Annex K chrominance quant matrix",
        (17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99),
        64,
    ),
    (
        "H.264 default 4x4 intra scaling list",
        (6, 13, 20, 28, 13, 20, 28, 32, 20, 28, 32, 37, 28, 32, 37, 42),
        16,
    ),
    (
        "H.264 default 4x4 inter scaling list",
        (10, 14, 20, 24, 14, 20, 24, 27, 20, 24, 27, 30, 24, 27, 30, 34),
        16,
    ),
    (
        "H.264 default 8x8 intra scaling list",
        (6, 10, 13, 16, 18, 23, 25, 27, 10, 11, 16, 18, 23, 25, 27, 29),
        64,
    ),
    (
        "H.264 default 8x8 inter scaling list",
        (9, 13, 15, 17, 19, 21, 22, 24, 13, 13, 17, 19, 21, 22, 24, 25),
        64,
    ),
)

# Known zigzag / scan order tables
_ZIGZAG_SIGNATURES: tuple[tuple[str, tuple[int, ...], int], ...] = (
    (
        "8x8 standard zigzag scan",
        (0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5),
        64,
    ),
    (
        "8x8 MPEG-2 alternate scan",
        (0, 8, 16, 24, 1, 9, 2, 10, 17, 25, 32, 40, 48, 56, 57, 49),
        64,
    ),
    (
        "8x8 H.264 field scan",
        (0, 8, 16, 1, 9, 24, 32, 17, 2, 25, 40, 48, 56, 33, 10, 3),
        64,
    ),
    (
        "4x4 zigzag scan",
        (0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15),
        16,
    ),
)

# Known swscale / YUV<->RGB int32 coefficient tuples
_INT_COEFF_SIGNATURES: tuple[tuple[str, tuple[int, ...]], ...] = (
    ("swscale BT.601 YUV->RGB coeffs", (104597, 132201, 25675, 53279)),
    ("swscale BT.709 YUV->RGB coeffs", (117489, 138438, 13975, 34925)),
    ("swscale FCC YUV->RGB coeffs", (104448, 132798, 24759, 53109)),
    ("swscale BT.2020 YUV->RGB coeffs", (120557, 154600, 13479, 46722)),
    ("swscale 0x4000 fixed-point identity tuple", (16384, 0, 0, 16384)),
)

# Known IEEE-754 float/double math and audio/DCT constants
_FLOAT_SIGNATURES: tuple[tuple[str, float], ...] = (
    ("sqrt(2)/2 (DCT/FFT scale)", math.sqrt(2.0) / 2.0),
    ("1/(2*sqrt(2)) (DCT scale)", 1.0 / (2.0 * math.sqrt(2.0))),
    ("sqrt(2) (resampler/FFT)", math.sqrt(2.0)),
    ("pi", math.pi),
    ("2*pi (filter/window)", 2.0 * math.pi),
    ("pi/2 (MDCT/window)", math.pi / 2.0),
    ("pi/4 (MDCT/window)", math.pi / 4.0),
    ("ln(2) (psychoacoustic)", math.log(2.0)),
    ("ln(10) (dB/resampler)", math.log(10.0)),
    ("cos(pi/16) (DCT)", math.cos(math.pi / 16.0)),
    ("cos(pi/8) (DCT)", math.cos(math.pi / 8.0)),
    ("cos(3*pi/16) (DCT)", math.cos(3.0 * math.pi / 16.0)),
    ("AAC scalefactor 2^(1/4)", 2.0 ** 0.25),
    ("AAC inv scalefactor 2^(-1/4)", 2.0 ** -0.25),
    ("MP3 pow43 2^(3/4)", 2.0 ** 0.75),
    ("Hamming window 0.54", 0.54),
    ("Hamming window 0.46", 0.46),
    ("Blackman window 0.42", 0.42),
    ("PCM s16 norm 1/32767", 1.0 / 32767.0),
)


def _format_sample(data: bytes, max_bytes: int = 12) -> str:
    chunk = data[:max_bytes]
    hex_str = " ".join(f"{b:02x}" for b in chunk)
    return f"{hex_str}..." if len(data) > max_bytes else hex_str


def _scan_packed_tuples(
    rodata: bytes,
    base_off: int,
    lib_name: str,
    signatures: tuple[tuple[str, tuple[int, ...], int], ...],
    category: str,
) -> list[ScanTarget]:
    """Scan .rodata for uint8 and uint16-LE packed integer tables."""
    found: list[ScanTarget] = []
    for desc, prefix, total_len in signatures:
        u8_pat = bytes(prefix)
        for rel in _find_all(rodata, u8_pat):
            byte_len = total_len
            if rel + byte_len <= len(rodata):
                found.append(
                    ScanTarget(
                        library=lib_name,
                        section=".rodata",
                        offset=base_off + rel,
                        size=byte_len,
                        category=category,
                        elem_type="u8",
                        count=total_len,
                        description=f"{desc} (u8[{total_len}])",
                        sample_bytes=_format_sample(rodata[rel : rel + byte_len]),
                    )
                )

        u16_pat = struct.pack(f"<{len(prefix)}H", *prefix)
        for rel in _find_all(rodata, u16_pat):
            byte_len = total_len * 2
            if rel + byte_len <= len(rodata):
                found.append(
                    ScanTarget(
                        library=lib_name,
                        section=".rodata",
                        offset=base_off + rel,
                        size=byte_len,
                        category=category,
                        elem_type="u16",
                        count=total_len,
                        description=f"{desc} (u16[{total_len}])",
                        sample_bytes=_format_sample(rodata[rel : rel + byte_len]),
                    )
                )
    return found


def _scan_int_coeffs(rodata: bytes, base_off: int, lib_name: str) -> list[ScanTarget]:
    """Scan .rodata for YUV<->RGB int32 tuples and 0x4000 fixed-point blocks."""
    found: list[ScanTarget] = []
    for desc, vals in _INT_COEFF_SIGNATURES:
        pat = struct.pack(f"<{len(vals)}i", *vals)
        byte_len = len(vals) * 4
        for rel in _find_all(rodata, pat):
            found.append(
                ScanTarget(
                    library=lib_name,
                    section=".rodata",
                    offset=base_off + rel,
                    size=byte_len,
                    category="int_coeff",
                    elem_type="i32",
                    count=len(vals),
                    description=f"{desc} (i32[{len(vals)}])",
                    sample_bytes=_format_sample(rodata[rel : rel + byte_len]),
                )
            )
    return found


def _scan_float_constants(rodata: bytes, base_off: int, lib_name: str) -> list[ScanTarget]:
    """Scan .rodata for IEEE-754 float64 and float32 math/DCT constants."""
    found: list[ScanTarget] = []
    for desc, val in _FLOAT_SIGNATURES:
        f64_pat = struct.pack("<d", val)
        for rel in _find_all(rodata, f64_pat):
            found.append(
                ScanTarget(
                    library=lib_name,
                    section=".rodata",
                    offset=base_off + rel,
                    size=8,
                    category="float",
                    elem_type="f64",
                    count=1,
                    description=f"f64 {desc} ({val:.8g})",
                    sample_bytes=_format_sample(rodata[rel : rel + 8]),
                )
            )

        f32_pat = struct.pack("<f", val)
        for rel in _find_all(rodata, f32_pat):
            found.append(
                ScanTarget(
                    library=lib_name,
                    section=".rodata",
                    offset=base_off + rel,
                    size=4,
                    category="float",
                    elem_type="f32",
                    count=1,
                    description=f"f32 {desc} ({val:.6g})",
                    sample_bytes=_format_sample(rodata[rel : rel + 4]),
                )
            )
    return found


def scan_library(path: Path) -> list[ScanTarget]:
    """Scan a single ELF64 shared library's .rodata for known codec/math tables."""
    stat = path.stat()
    mem_key = (str(path), stat.st_size, stat.st_mtime_ns)
    with _CACHE_LOCK:
        mem_cached = _RODATA_SCAN_CACHE.get(mem_key)
        if mem_cached is not None:
            return list(mem_cached)

    cache_path = CACHE_DIR / f"{path.name}.rodata.json"
    if cache_path.exists():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            if (
                cached.get("file_size") == stat.st_size
                and cached.get("mtime_ns") == stat.st_mtime_ns
                and isinstance(cached.get("targets"), list)
            ):
                targets_cached = [ScanTarget(**item) for item in cached["targets"]]
                with _CACHE_LOCK:
                    _RODATA_SCAN_CACHE[mem_key] = targets_cached
                return list(targets_cached)
        except (OSError, json.JSONDecodeError, TypeError, KeyError, ValueError):
            pass

    sections = read_elf_sections(path, (".rodata",))
    ro_sec = sections.get(".rodata")
    if ro_sec is None or ro_sec.size == 0:
        unique: list[ScanTarget] = []
    else:
        with path.open("rb") as f:
            f.seek(ro_sec.offset)
            rodata = f.read(ro_sec.size)

        lib_name = path.name
        targets: list[ScanTarget] = []
        targets.extend(
            _scan_packed_tuples(rodata, ro_sec.offset, lib_name, _QUANT_SIGNATURES, "quant")
        )
        targets.extend(
            _scan_packed_tuples(rodata, ro_sec.offset, lib_name, _ZIGZAG_SIGNATURES, "zigzag")
        )
        targets.extend(_scan_int_coeffs(rodata, ro_sec.offset, lib_name))
        targets.extend(_scan_float_constants(rodata, ro_sec.offset, lib_name))

        # Deduplicate by (offset, elem_type) and sort by offset
        seen: set[tuple[int, str]] = set()
        unique = []
        for target in sorted(targets, key=lambda t: (t.offset, -t.size)):
            key = (target.offset, target.elem_type)
            if key not in seen:
                seen.add(key)
                unique.append(target)

    payload = {
        "library": path.name,
        "file_size": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "count": len(unique),
        "targets": [asdict(t) for t in unique],
    }
    try:
        _atomic_write_text(cache_path, json.dumps(payload, separators=(",", ":")))
    except OSError:
        pass
    with _CACHE_LOCK:
        _RODATA_SCAN_CACHE[mem_key] = unique
    return list(unique)


def scan_directory(base_dir: Path, libs: list[str] | None = None) -> list[ScanTarget]:
    """Scan all .so files (or selected libs) in base_dir."""
    available = discover_baseline_libs(base_dir)
    if libs:
        resolved = _resolve_lib_names(libs, available)
        paths = [base_dir / name for name in resolved]
    else:
        paths = [base_dir / name for name in available]

    all_targets: list[ScanTarget] = []
    for p in paths:
        if p.is_file():
            all_targets.extend(scan_library(p))
    return all_targets


def cmd_scan(args: argparse.Namespace) -> int:
    """Scan baseline libraries and print discovered tables."""
    scan_dir = Path(args.dir) if args.dir else BASELINE_DIR
    if not scan_dir.exists():
        print(f"Error: directory not found: {scan_dir}. Run copy-libs first.", file=sys.stderr)
        return 1

    targets = scan_directory(scan_dir, args.lib)
    if args.json:
        print(json.dumps([asdict(t) for t in targets], indent=2))
        return 0

    if not targets:
        print(f"No matching tables found in {scan_dir}")
        return 0

    header = (
        f"{'Library':<20} {'Section':<8} {'Offset':<10} {'Size':>5}  "
        f"{'Category':<10} {'Description':<42} {'Sample Bytes'}"
    )
    print(header)
    print("-" * len(header))
    for t in targets:
        print(
            f"{t.library:<20} {t.section:<8} 0x{t.offset:08x} {t.size:>5}  "
            f"{t.category:<10} {t.description:<42} {t.sample_bytes}"
        )
    print(f"\nTotal targets discovered: {len(targets)}")
    return 0


_MODE_CATEGORIES: dict[str, set[str]] = {
    "quant-skew": {"quant"},
    "zigzag-swap": {"zigzag"},
    "rodata-nudge": {"int_coeff"},
    "float-drift": {"float"},
    "raw-rodata": {"raw_rodata"},
    "text-nudge": {"text_nudge"},
    "simd-warp": {"text_simd"},
    "all": {"quant", "zigzag", "int_coeff", "float"},
}

_SP_REGS = ("%rsp", "%rbp", "%esp", "%ebp", "%spl", "%bpl")

_REG_REG_FLIP: dict[int, tuple[int, str, str]] = {
    0x01: (0x29, "add", "sub"),
    0x29: (0x01, "sub", "add"),
    0x03: (0x2B, "add", "sub"),
    0x2B: (0x03, "sub", "add"),
    0x31: (0x09, "xor", "or"),
    0x09: (0x31, "or", "xor"),
}

_JCC_SHORT_FLIP: dict[int, tuple[int, str, str]] = {
    0x74: (0x75, "je", "jne"),
    0x75: (0x74, "jne", "je"),
    0x7C: (0x7D, "jl", "jge"),
    0x7D: (0x7C, "jge", "jl"),
    0x7E: (0x7F, "jle", "jg"),
    0x7F: (0x7E, "jg", "jle"),
}

_JCC_NEAR_FLIP: dict[int, tuple[int, str, str]] = {
    0x84: (0x85, "je", "jne"),
    0x85: (0x84, "jne", "je"),
    0x8C: (0x8D, "jl", "jge"),
    0x8D: (0x8C, "jge", "jl"),
    0x8E: (0x8F, "jle", "jg"),
    0x8F: (0x8E, "jg", "jle"),
}

_SSE_OPCODE_FLIP: dict[int, tuple[int, str, str]] = {
    0x58: (0x5C, "add", "sub"),
    0x5C: (0x58, "sub", "add"),
    0xFC: (0xF8, "paddb", "psubb"),
    0xF8: (0xFC, "psubb", "paddb"),
    0xFD: (0xF9, "paddw", "psubw"),
    0xF9: (0xFD, "psubw", "paddw"),
    0xFE: (0xFA, "paddd", "psubd"),
    0xFA: (0xFE, "psubd", "paddd"),
}

_SSE_MNEMONICS = {
    "addss", "subss", "vaddss", "vsubss",
    "addsd", "subsd", "vaddsd", "vsubsd",
    "paddb", "psubb", "vpaddb", "vpsubb",
    "paddw", "psubw", "vpaddw", "vpsubw",
    "paddd", "psubd", "vpaddd", "vpsubd",
}

_SHIFT_NAMES = {4: "shl", 5: "shr", 7: "sar"}


def _parse_text_candidate(
    raw: bytes,
    file_off: int,
    mnemonic: str,
    operands: str,
) -> tuple[int, str, str, str, str] | None:
    """Return (file_off, orig_hex, new_hex, category, description) if safe to mutate."""
    if any(reg in operands for reg in _SP_REGS):
        return None
    if len(raw) < 2:
        return None

    # Short conditional jumps: 0x74/0x75, 0x7C/0x7D, 0x7E/0x7F
    if len(raw) == 2 and raw[0] in _JCC_SHORT_FLIP:
        new_op, src_n, dst_n = _JCC_SHORT_FLIP[raw[0]]
        mut = bytearray(raw)
        mut[0] = new_op
        return (file_off, raw.hex(), bytes(mut).hex(), "text_jcc", f"{src_n} -> {dst_n} ({mnemonic} {operands})")

    # Near conditional jumps: 0x0F 0x84/0x85, 0x8C/0x8D, 0x8E/0x8F
    if len(raw) == 6 and raw[0] == 0x0F and raw[1] in _JCC_NEAR_FLIP:
        new_op, src_n, dst_n = _JCC_NEAR_FLIP[raw[1]]
        mut = bytearray(raw)
        mut[1] = new_op
        return (file_off, raw.hex(), bytes(mut).hex(), "text_jcc", f"{src_n} -> {dst_n} ({mnemonic} {operands})")

    # AVX VEX-encoded scalar/packed math
    if mnemonic in _SSE_MNEMONICS:
        if raw[0] == 0xC5 and len(raw) >= 4 and raw[2] in _SSE_OPCODE_FLIP:
            new_op, src_n, dst_n = _SSE_OPCODE_FLIP[raw[2]]
            mut = bytearray(raw)
            mut[2] = new_op
            return (file_off, raw.hex(), bytes(mut).hex(), "text_simd", f"{mnemonic} -> flip({src_n}/{dst_n}) {operands}")
        if raw[0] == 0xC4 and len(raw) >= 5 and (raw[1] & 0x1F) == 1 and raw[3] in _SSE_OPCODE_FLIP:
            new_op, src_n, dst_n = _SSE_OPCODE_FLIP[raw[3]]
            mut = bytearray(raw)
            mut[3] = new_op
            return (file_off, raw.hex(), bytes(mut).hex(), "text_simd", f"{mnemonic} -> flip({src_n}/{dst_n}) {operands}")

    # Skip segment/lock/rep prefixes for integer/legacy SSE matching below
    idx = 0
    while idx < len(raw) and raw[idx] in (0x66, 0x67, 0xF2, 0xF3):
        idx += 1
    while idx < len(raw) and 0x40 <= raw[idx] <= 0x4F:
        idx += 1
    if idx >= len(raw):
        return None

    # Legacy SSE/MMX scalar & packed math: [F2/F3/66] [REX] 0x0F <op>
    if mnemonic in _SSE_MNEMONICS and idx + 1 < len(raw) and raw[idx] == 0x0F and raw[idx + 1] in _SSE_OPCODE_FLIP:
        new_op, src_n, dst_n = _SSE_OPCODE_FLIP[raw[idx + 1]]
        mut = bytearray(raw)
        mut[idx + 1] = new_op
        return (file_off, raw.hex(), bytes(mut).hex(), "text_simd", f"{mnemonic} -> flip({src_n}/{dst_n}) {operands}")

    # Reject F2/F3 prefixes for general integer arithmetic
    if any(b in (0xF2, 0xF3, 0xF0) for b in raw[:idx]):
        return None

    op = raw[idx]

    # Integer reg-reg add<->sub, xor<->or
    if op in _REG_REG_FLIP and mnemonic in ("add", "addl", "addq", "addw", "sub", "subl", "subq", "subw", "xor", "xorl", "xorq", "xorw", "or", "orl", "orq", "orw"):
        new_op, src_n, dst_n = _REG_REG_FLIP[op]
        mut = bytearray(raw)
        mut[idx] = new_op
        return (file_off, raw.hex(), bytes(mut).hex(), "text_alu", f"{src_n} -> {dst_n} ({mnemonic} {operands})")

    # 0x83 add/sub imm8 (/0 <-> /5)
    if op == 0x83 and idx + 2 < len(raw) and mnemonic in ("add", "addl", "addq", "addw", "sub", "subl", "subq", "subw"):
        modrm = raw[idx + 1]
        reg = (modrm >> 3) & 7
        if reg in (0, 5):
            mut = bytearray(raw)
            mut[idx + 1] = modrm ^ 0x28
            src_n, dst_n = ("add", "sub") if reg == 0 else ("sub", "add")
            return (file_off, raw.hex(), bytes(mut).hex(), "text_imm", f"{src_n} -> {dst_n} ({mnemonic} {operands})")

    # 0xC1 shift imm8 (shl/shr/sar /4 <-> /5 <-> /7)
    if op == 0xC1 and idx + 2 < len(raw):
        modrm = raw[idx + 1]
        reg = (modrm >> 3) & 7
        if reg in _SHIFT_NAMES:
            alt_reg = 5 if reg == 4 else (7 if reg == 5 else 4)
            mut = bytearray(raw)
            mut[idx + 1] = (modrm & 0xC7) | (alt_reg << 3)
            return (
                file_off,
                raw.hex(),
                bytes(mut).hex(),
                "text_shift",
                f"{_SHIFT_NAMES[reg]} -> {_SHIFT_NAMES[alt_reg]} ({mnemonic} {operands})",
            )

    return None


def index_text_library(lib_path: Path, force: bool = False) -> Path:
    """Index safe-to-mutate x86_64 instructions in .text via objdump and cache in work/cache/."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"{lib_path.name}.text.json"
    stat = lib_path.stat()

    if cache_path.exists() and not force:
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            if (
                cached.get("file_size") == stat.st_size
                and cached.get("mtime_ns") == stat.st_mtime_ns
            ):
                return cache_path
        except (OSError, json.JSONDecodeError):
            pass

    sections = read_elf_sections(lib_path, (".text",))
    text_sec = sections.get(".text")
    if text_sec is None or text_sec.size == 0:
        raise ValueError(f"Missing .text section in {lib_path}")

    proc = subprocess.run(
        ["/usr/bin/objdump", "-d", "-j", ".text", str(lib_path)],
        check=True,
        capture_output=True,
        text=True,
    )

    candidates: list[list[object]] = []
    for line in proc.stdout.splitlines():
        if "\t" not in line:
            continue
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        addr_str = parts[0].strip().rstrip(":")
        if not addr_str:
            continue
        try:
            vaddr = int(addr_str, 16)
        except ValueError:
            continue

        hex_tokens = parts[1].strip().split()
        if not hex_tokens:
            continue
        try:
            raw = bytes(int(tok, 16) for tok in hex_tokens)
        except ValueError:
            continue

        asm_part = parts[2].split("#", 1)[0].strip()
        if not asm_part:
            continue
        asm_tokens = asm_part.split(None, 1)
        mnemonic = asm_tokens[0]
        operands = asm_tokens[1].strip() if len(asm_tokens) > 1 else ""

        file_off = text_sec.offset + (vaddr - text_sec.vaddr)
        if file_off < text_sec.offset or file_off + len(raw) > text_sec.offset + text_sec.size:
            continue

        cand = _parse_text_candidate(raw, file_off, mnemonic, operands)
        if cand is not None:
            candidates.append(list(cand))

    payload = {
        "library": lib_path.name,
        "file_size": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "text_offset": text_sec.offset,
        "text_vaddr": text_sec.vaddr,
        "count": len(candidates),
        "candidates": candidates,
    }
    _atomic_write_text(cache_path, json.dumps(payload, separators=(",", ":")))
    return cache_path


def load_text_candidates(lib_name: str, force: bool = False) -> list[list[object]]:
    """Load cached .text mutation candidates for lib_name, indexing if needed."""
    resolved_names = _resolve_lib_names([lib_name], discover_baseline_libs(BASELINE_DIR))
    resolved_name = resolved_names[0] if resolved_names else lib_name
    lib_path = BASELINE_DIR / resolved_name
    if not lib_path.exists():
        raise FileNotFoundError(f"Baseline library not found: {lib_path}")

    stat = lib_path.stat()
    mem_key = (str(lib_path), stat.st_size, stat.st_mtime_ns)
    if not force:
        with _CACHE_LOCK:
            cached = _TEXT_INDEX_CACHE.get(mem_key)
            if cached is not None:
                return cached

    cache_path = index_text_library(lib_path, force=force)
    data = json.loads(cache_path.read_text(encoding="utf-8"))
    candidates = data.get("candidates", [])
    with _CACHE_LOCK:
        _TEXT_INDEX_CACHE[mem_key] = candidates
    return candidates


def cmd_index_text(args: argparse.Namespace) -> int:
    """Index .text instruction candidates for target libraries and cache them."""
    if not BASELINE_DIR.exists():
        print(f"Error: baseline directory missing: {BASELINE_DIR}", file=sys.stderr)
        return 1

    available = discover_baseline_libs(BASELINE_DIR)
    requested = args.lib if args.lib else list(DEFAULT_TEXT_LIBS)
    libs = _resolve_lib_names(requested, available)
    for lib_name in libs:
        lib_path = BASELINE_DIR / lib_name
        if not lib_path.exists():
            print(f"Warning: {lib_path} missing, skipping.", file=sys.stderr)
            continue
        cache_path = index_text_library(lib_path, force=args.force)
        data = json.loads(cache_path.read_text(encoding="utf-8"))
        print(f"Indexed {lib_name:<20} -> {data['count']:>7} candidates ({cache_path.relative_to(REPO_ROOT)})")
    return 0


def _mutate_target(
    buf: bytearray,
    target: ScanTarget,
    intensity: float,
    rng: random.Random,
) -> dict[str, object] | None:
    """Apply a seeded mutation to a single target in buf; return mutation record."""
    off = target.offset
    end = off + target.size
    before = bytes(buf[off:end])

    if target.category == "quant":
        fmt = f"<{target.count}{'B' if target.elem_type == 'u8' else 'H'}"
        max_val = 255 if target.elem_type == "u8" else 65535
        vals = list(struct.unpack(fmt, before))
        for i, v in enumerate(vals):
            if rng.random() <= max(0.15, intensity):
                factor = 1.0 + rng.uniform(-intensity, intensity) * 1.5
                vals[i] = max(1, min(max_val, int(round(v * factor))))
        after = struct.pack(fmt, *vals)

    elif target.category == "zigzag":
        fmt = f"<{target.count}{'B' if target.elem_type == 'u8' else 'H'}"
        vals = list(struct.unpack(fmt, before))
        swaps = max(1, int(round((target.count // 2) * intensity)))
        for _ in range(swaps):
            a = rng.randrange(1, target.count)
            b = rng.randrange(1, target.count)
            vals[a], vals[b] = vals[b], vals[a]
        after = struct.pack(fmt, *vals)

    elif target.category == "int_coeff":
        fmt = f"<{target.count}i"
        vals = list(struct.unpack(fmt, before))
        for i, v in enumerate(vals):
            if v == 0 and rng.random() > intensity * 0.25:
                continue
            delta = int(round(max(1, abs(v)) * intensity * rng.uniform(-0.75, 0.75)))
            if delta == 0:
                delta = rng.choice((-1, 1))
            vals[i] = max(-0x7FFFFFFF, min(0x7FFFFFFF, v + delta))
        after = struct.pack(fmt, *vals)

    elif target.category == "float":
        fmt = "<d" if target.elem_type == "f64" else "<f"
        val, = struct.unpack(fmt, before)
        if not math.isfinite(val):
            return None
        drift = 1.0 + rng.uniform(-intensity, intensity) * 0.5
        offset = rng.uniform(-intensity, intensity) * 0.05 if abs(val) >= 0.1 else 0.0
        new_val = val * drift + offset
        after = struct.pack(fmt, new_val)

    else:
        return None

    if after == before:
        return None

    buf[off:end] = after
    return {
        "library": target.library,
        "section": target.section,
        "offset": f"0x{off:08x}",
        "size": target.size,
        "category": target.category,
        "description": target.description,
        "orig_hex": before.hex(),
        "new_hex": after.hex(),
        "before_sample": _format_sample(before),
        "after_sample": _format_sample(after),
    }


def _is_printable_ascii(byte_val: int) -> bool:
    return (0x20 <= byte_val <= 0x7E) or byte_val in (9, 10, 13)


def _is_ascii_string_slot(buf: bytearray, off: int, size: int) -> bool:
    """Return True if [off:off+size] is all-zero or appears to be inside a printable C string."""
    chunk = buf[off : off + size]
    if all(b == 0 for b in chunk):
        return True
    printable_in_slot = sum(1 for b in chunk if _is_printable_ascii(b))
    if printable_in_slot >= max(3, size - 1):
        return True

    # Check if preceded by a printable ASCII run without a NUL terminator
    run = 0
    pos = off - 1
    limit = max(0, off - 32)
    while pos >= limit:
        b = buf[pos]
        if b == 0:
            break
        if _is_printable_ascii(b):
            run += 1
            pos -= 1
        else:
            break
    return run >= 4


def _perturb_raw_float(
    before: bytes,
    fmt: str,
    label: str,
    min_abs: float,
    max_abs: float,
    scale: float,
    rng: random.Random,
) -> tuple[bytes, str] | None:
    """Perturb an IEEE-754 float32 or float64 value if it is finite and in range."""
    val, = struct.unpack(fmt, before)
    if not (math.isfinite(val) and min_abs <= abs(val) <= max_abs):
        return None
    factor = 1.0 + rng.uniform(-0.4, 0.4) * scale
    if abs(factor - 1.0) < 0.02:
        factor = 1.0 + rng.choice((-0.15, 0.15)) * scale
    new_val = val * factor
    return struct.pack(fmt, new_val), f"raw {label} {val:.6g} -> {new_val:.6g}"


def _mutate_raw_rodata_one(
    buf: bytearray,
    ro_sec: ElfSection,
    lib_name: str,
    intensity: float,
    rng: random.Random,
) -> dict[str, object] | None:
    """Pick a random aligned 4- or 8-byte non-string slot in .rodata and perturb it."""
    if ro_sec.size < 8:
        return None

    scale = max(0.15, intensity)
    for _ in range(128):
        use_8 = rng.random() < 0.35
        size = 8 if use_8 else 4
        start_aligned = (ro_sec.offset + size - 1) & ~(size - 1)
        end_aligned = (ro_sec.offset + ro_sec.size) & ~(size - 1)
        if end_aligned <= start_aligned:
            continue
        slots = (end_aligned - start_aligned) // size
        off = start_aligned + rng.randrange(slots) * size
        if _is_ascii_string_slot(buf, off, size):
            continue

        before = bytes(buf[off : off + size])
        if use_8:
            res = _perturb_raw_float(before, "<d", "f64", 1e-9, 1e9, scale, rng)
            if res is None:
                continue
            after, desc = res
        else:
            res = _perturb_raw_float(before, "<f", "f32", 1e-7, 1e7, scale, rng)
            if res is not None:
                after, desc = res
            else:
                ival, = struct.unpack("<i", before)
                delta = int(round(max(1, abs(ival)) * scale * rng.uniform(-0.5, 0.5)))
                if delta == 0:
                    delta = rng.choice((-1, 1)) * rng.randint(1, 16)
                new_ival = max(-0x7FFFFFFF, min(0x7FFFFFFF, ival + delta))
                after = struct.pack("<i", new_ival)
                desc = f"raw i32 {ival} -> {new_ival}"

        if after != before:
            buf[off : off + size] = after
            return {
                "library": lib_name,
                "section": ".rodata",
                "offset": f"0x{off:08x}",
                "size": size,
                "category": "raw_rodata",
                "description": desc,
                "orig_hex": before.hex(),
                "new_hex": after.hex(),
                "before_sample": _format_sample(before),
                "after_sample": _format_sample(after),
            }
    return None


def _mutate_text_nudge_one(
    buf: bytearray,
    lib_name: str,
    candidates: list[list[object]],
    rng: random.Random,
) -> dict[str, object] | None:
    """Pick a random cached .text instruction site and apply a length-preserving mutation."""
    if not candidates:
        return None
    for _ in range(min(64, len(candidates))):
        off_obj, orig_hex, new_hex, cat, desc = rng.choice(candidates)
        off = int(off_obj)  # type: ignore[arg-type]
        orig = bytes.fromhex(str(orig_hex))
        new_bytes = bytes.fromhex(str(new_hex))
        if len(orig) != len(new_bytes) or off + len(orig) > len(buf):
            continue
        if bytes(buf[off : off + len(orig)]) != orig:
            continue
        buf[off : off + len(new_bytes)] = new_bytes
        return {
            "library": lib_name,
            "section": ".text",
            "offset": f"0x{off:08x}",
            "size": len(new_bytes),
            "category": str(cat),
            "description": str(desc),
            "orig_hex": str(orig_hex),
            "new_hex": str(new_hex),
            "before_sample": _format_sample(orig),
            "after_sample": _format_sample(new_bytes),
        }
    return None


def patch_libraries(
    mode: str,
    *,
    intensity: float = 0.25,
    seed: int = 42,
    libs: Iterable[str] | None = None,
    count: int | None = None,
    stack: bool = False,
    patched_dir: Path | None = None,
    baseline_dir: Path | None = None,
    write_manifest: bool = True,
) -> dict[str, object]:
    """Apply reproducible seeded mutations to patched libraries in-process."""
    if not (0.0 <= intensity <= 1.0):
        raise ValueError("intensity must be between 0.0 and 1.0")
    base_dir = Path(baseline_dir) if baseline_dir is not None else BASELINE_DIR
    if not base_dir.exists():
        raise FileNotFoundError(f"baseline directory missing: {base_dir}")

    valid_modes = set(_MODE_CATEGORIES.keys()) | {"raw-rodata", "text-nudge", "simd-warp"}
    if mode not in valid_modes:
        raise ValueError(f"unknown ELF patch mode: {mode}")

    target_dir = Path(patched_dir) if patched_dir is not None else PATCHED_DIR
    manifest_path = target_dir / "manifest.json"
    _populate_dir_from_baseline(target_dir, only_missing=True, baseline_dir=base_dir)
    rng = random.Random(seed)

    available = discover_baseline_libs(base_dir)
    lib_list = list(libs) if libs else []
    if lib_list:
        selected = set(_resolve_lib_names(lib_list, available))
        baseline_sos = [base_dir / name for name in available if name in selected]
    else:
        baseline_sos = [base_dir / name for name in available]

    mutations: list[dict[str, object]] = []
    touched_libs: set[str] = set()

    if mode in ("raw-rodata", "text-nudge", "simd-warp"):
        count_per_lib = count if count is not None else max(1, int(round(1 + intensity * 7)))
        for base_path in baseline_sos:
            patched_path = target_dir / base_path.name
            src_path = patched_path if (stack and patched_path.exists()) else base_path
            data = bytearray(src_path.read_bytes())
            lib_mutations: list[dict[str, object]] = []

            if mode == "raw-rodata":
                ro_sec = read_elf_sections(base_path, (".rodata",)).get(".rodata")
                if ro_sec is not None:
                    for _ in range(count_per_lib):
                        rec = _mutate_raw_rodata_one(data, ro_sec, base_path.name, intensity, rng)
                        if rec is not None:
                            lib_mutations.append(rec)
            else:
                candidates = load_text_candidates(base_path.name)
                if mode == "simd-warp":
                    candidates = [c for c in candidates if len(c) >= 4 and c[3] == "text_simd"]
                for _ in range(count_per_lib):
                    rec = _mutate_text_nudge_one(data, base_path.name, candidates, rng)
                    if rec is not None:
                        lib_mutations.append(rec)

            if lib_mutations:
                mutations.extend(lib_mutations)
                touched_libs.add(base_path.name)
                _atomic_write_bytes(patched_path, data, mode_src=base_path)
    else:
        allowed_cats = _MODE_CATEGORIES[mode]
        # Always discover targets from baseline so offsets remain authoritative.
        targets = [
            t for t in scan_directory(base_dir, lib_list or None) if t.category in allowed_cats
        ]
        by_lib: dict[str, list[ScanTarget]] = {}
        for t in targets:
            by_lib.setdefault(t.library, []).append(t)

        for base_path in baseline_sos:
            patched_path = target_dir / base_path.name
            lib_targets = by_lib.get(base_path.name, [])
            if not lib_targets:
                continue
            src_path = patched_path if (stack and patched_path.exists()) else base_path
            data = bytearray(src_path.read_bytes())
            lib_mutations = []

            for t in lib_targets:
                rec = _mutate_target(data, t, intensity, rng)
                if rec is not None:
                    lib_mutations.append(rec)

            if lib_mutations:
                mutations.extend(lib_mutations)
                touched_libs.add(base_path.name)
                _atomic_write_bytes(patched_path, data, mode_src=base_path)

    manifest: dict[str, object] = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "mode": mode,
        "intensity": intensity,
        "seed": seed,
        "stacked": bool(stack),
        "touched_libs": sorted(touched_libs),
        "mutation_count": len(mutations),
        "mutations": mutations,
    }
    if write_manifest:
        _atomic_write_text(manifest_path, json.dumps(manifest, indent=2) + "\n")
    return manifest


def cmd_patch(args: argparse.Namespace) -> int:
    """Apply reproducible seeded mutations to patched libraries."""
    patched_dir = Path(args.patched_dir) if getattr(args, "patched_dir", None) else PATCHED_DIR
    try:
        manifest = patch_libraries(
            args.mode,
            intensity=args.intensity,
            seed=args.seed,
            libs=args.lib,
            count=args.count,
            stack=bool(args.stack),
            patched_dir=patched_dir,
        )
    except (ValueError, FileNotFoundError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    touched = manifest.get("touched_libs", [])
    touched_count = len(touched) if isinstance(touched, list) else 0
    print(
        f"Patched {manifest['mutation_count']} site(s) across {touched_count} library/libraries "
        f"(mode={args.mode}, intensity={args.intensity}, seed={args.seed}, stack={args.stack})."
    )
    print(f"Manifest written to {patched_dir / 'manifest.json'}")
    return 0


def apply_manifest_file(manifest_path: Path, reset: bool = True) -> list[dict[str, object]]:
    """Apply an exact list of (library, offset, orig_hex, new_hex, description) patches to work/patched/."""
    if not BASELINE_DIR.exists():
        raise FileNotFoundError(f"Baseline directory missing: {BASELINE_DIR}")
    if not manifest_path.exists():
        raise FileNotFoundError(f"Manifest file not found: {manifest_path}")

    payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = payload.get("mutations", payload) if isinstance(payload, dict) else payload
    if not isinstance(entries, list):
        raise ValueError(f"Invalid manifest format in {manifest_path}")

    if reset:
        _populate_dir_from_baseline(PATCHED_DIR, only_missing=False)

    by_lib: dict[str, list[dict[str, object]]] = {}
    for entry in entries:
        lib = str(entry["library"])
        by_lib.setdefault(lib, []).append(entry)

    applied: list[dict[str, object]] = []
    for lib_name, lib_entries in by_lib.items():
        target_path = PATCHED_DIR / lib_name
        if not target_path.exists():
            raise FileNotFoundError(f"Target library missing in {PATCHED_DIR}: {lib_name}")
        data = bytearray(target_path.read_bytes())

        for entry in lib_entries:
            raw_off = entry["offset"]
            off = int(raw_off, 16) if isinstance(raw_off, str) else int(raw_off)
            orig = bytes.fromhex(str(entry["orig_hex"]))
            new_bytes = bytes.fromhex(str(entry["new_hex"]))
            if len(orig) != len(new_bytes):
                raise ValueError(f"Length mismatch in {lib_name} at 0x{off:08x}")
            current = bytes(data[off : off + len(orig)])
            if current != orig:
                raise ValueError(
                    f"Byte mismatch in {lib_name} at 0x{off:08x}: expected {orig.hex()}, found {current.hex()}"
                )
            data[off : off + len(new_bytes)] = new_bytes
            applied.append(entry)

        _atomic_write_bytes(target_path, data)

    out_manifest = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "mode": "apply-manifest",
        "source_manifest": str(manifest_path),
        "mutation_count": len(applied),
        "mutations": applied,
    }
    _atomic_write_text(MANIFEST_PATH, json.dumps(out_manifest, indent=2) + "\n")
    return applied


def cmd_apply_manifest(args: argparse.Namespace) -> int:
    """Re-apply a saved mutation manifest onto work/patched/."""
    manifest_path = Path(args.manifest)
    try:
        applied = apply_manifest_file(manifest_path, reset=not args.no_reset)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"Error applying manifest: {exc}", file=sys.stderr)
        return 1
    print(f"Applied {len(applied)} mutation(s) from {manifest_path} onto {PATCHED_DIR}.")
    return 0


def reset_libraries(
    patched_dir: Path | None = None,
    baseline_dir: Path | None = None,
) -> int:
    """Restore patched_dir from baseline_dir, only replacing modified/missing files."""
    base_dir = Path(baseline_dir) if baseline_dir is not None else BASELINE_DIR
    if not base_dir.exists():
        raise FileNotFoundError(f"baseline directory missing: {base_dir}")

    target_dir = Path(patched_dir) if patched_dir is not None else PATCHED_DIR
    restored = _populate_dir_from_baseline(target_dir, only_missing=False, baseline_dir=base_dir)

    manifest_path = target_dir / "manifest.json"
    if manifest_path.exists():
        manifest_path.unlink()
    return restored


def cmd_reset(args: argparse.Namespace) -> int:
    """Restore patched directory from work/baseline/."""
    patched_dir = Path(args.patched_dir) if getattr(args, "patched_dir", None) else PATCHED_DIR
    try:
        restored = reset_libraries(patched_dir=patched_dir)
    except (FileNotFoundError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    print(f"Restored {restored} file(s) from {BASELINE_DIR} to {patched_dir}.")
    return 0


def cmd_sections(args: argparse.Namespace) -> int:
    """Display ELF64 sections for a given binary."""
    path = Path(args.path)
    sections = read_elf_sections(path)
    print(f"ELF64 sections for {path}:")
    for name in TARGET_SECTIONS:
        sec = sections.get(name)
        if sec is None:
            print(f"  {name:<14} (missing)")
        else:
            print(
                f"  {sec.name:<14} offset=0x{sec.offset:08x}  "
                f"vaddr=0x{sec.vaddr:08x}  size={sec.size}"
            )
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Build the CLI argument parser."""
    parser = argparse.ArgumentParser(
        prog="elf_lab.py",
        description="ELF64 inspection and binary table-modification tool for FFmpeg/x264.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_copy = sub.add_parser("copy-libs", help="Copy ffmpeg and shared libs into work/baseline and work/patched")
    p_copy.set_defaults(func=cmd_copy_libs)

    p_scan = sub.add_parser("scan", help="Scan .rodata of shared libraries for known codec/math tables")
    p_scan.add_argument("--dir", help="Directory to scan (default: work/baseline)")
    p_scan.add_argument("--lib", action="append", help="Specific library filename(s) to scan")
    p_scan.add_argument("--json", action="store_true", help="Output scan results as JSON")
    p_scan.set_defaults(func=cmd_scan)

    p_patch = sub.add_parser("patch", help="Apply reproducible seeded mutations to work/patched/")
    p_patch.add_argument(
        "--mode",
        choices=sorted(_MODE_CATEGORIES.keys()),
        default="all",
        help="Mutation mode (default: all)",
    )
    p_patch.add_argument("--intensity", type=float, default=0.25, help="Mutation intensity 0.0-1.0 (default: 0.25)")
    p_patch.add_argument("--seed", type=int, default=42, help="PRNG seed (default: 42)")
    p_patch.add_argument("--lib", action="append", help="Restrict patching to specific library filename(s)")
    p_patch.add_argument("--count", type=int, help="Number of mutations per library for raw-rodata/text-nudge/simd-warp")
    p_patch.add_argument("--stack", action="store_true", help="Stack onto existing patched dir instead of baseline")
    p_patch.add_argument(
        "--patched-dir",
        default=str(PATCHED_DIR),
        help="Target directory for patched binaries (default: work/patched)",
    )
    p_patch.set_defaults(func=cmd_patch)

    p_idx = sub.add_parser("index-text", help="Index .text instruction mutation candidates and cache in work/cache/")
    p_idx.add_argument("--lib", action="append", help="Specific library filename(s) to index")
    p_idx.add_argument("--force", action="store_true", help="Rebuild cache even if already present")
    p_idx.set_defaults(func=cmd_index_text)

    p_apply = sub.add_parser("apply-manifest", help="Re-apply a saved mutation manifest onto work/patched/")
    p_apply.add_argument("manifest", help="Path to saved mutation manifest JSON")
    p_apply.add_argument("--no-reset", action="store_true", help="Apply on top of current work/patched/ without resetting")
    p_apply.set_defaults(func=cmd_apply_manifest)

    p_reset = sub.add_parser("reset", help="Restore work/patched/ from work/baseline/")
    p_reset.add_argument(
        "--patched-dir",
        default=str(PATCHED_DIR),
        help="Target directory to restore (default: work/patched)",
    )
    p_reset.set_defaults(func=cmd_reset)

    p_sec = sub.add_parser("sections", help="Inspect ELF64 sections (.rodata, .data, .data.rel.ro, .text)")
    p_sec.add_argument("path", help="Path to ELF64 binary or shared library")
    p_sec.set_defaults(func=cmd_sections)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
