#!/usr/bin/env python3
"""Pure-Python ELF64 inspection and binary table-modification tool for FFmpeg/x264."""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import random
import shutil
import struct
import subprocess
import sys
from typing import Iterable

REPO_ROOT = Path(__file__).resolve().parent.parent
WORK_DIR = REPO_ROOT / "work"
BASELINE_DIR = WORK_DIR / "baseline"
PATCHED_DIR = WORK_DIR / "patched"
MANIFEST_PATH = PATCHED_DIR / "manifest.json"

TARGET_LIBS = (
    "libavcodec.so.62",
    "libavfilter.so.11",
    "libavformat.so.62",
    "libswscale.so.9",
    "libswresample.so.6",
    "libavutil.so.60",
    "libx264.so.165",
)

TARGET_SECTIONS = (".rodata", ".data", ".data.rel.ro", ".text")

ELF_MAGIC = b"\x7fELF"
ELFCLASS64 = 2
ELFDATA2LSB = 1
ELFDATA2MSB = 2
SHN_XINDEX = 0xFFFF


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


def cmd_copy_libs(_args: argparse.Namespace) -> int:
    """Copy ffmpeg binary and target shared libraries to baseline and patched dirs."""
    ffmpeg_bin = shutil.which("ffmpeg")
    ffmpeg_path = Path(ffmpeg_bin) if ffmpeg_bin else Path("/usr/bin/ffmpeg")
    if not ffmpeg_path.exists():
        print(f"Error: ffmpeg binary not found at {ffmpeg_path}", file=sys.stderr)
        return 1

    BASELINE_DIR.mkdir(parents=True, exist_ok=True)
    PATCHED_DIR.mkdir(parents=True, exist_ok=True)

    ldd_map = _resolve_ldd_paths(ffmpeg_path)
    sources: list[tuple[str, Path]] = [("ffmpeg", ffmpeg_path)]

    for lib in TARGET_LIBS:
        candidate = Path("/lib64") / lib
        if not candidate.exists() and lib in ldd_map:
            candidate = ldd_map[lib]
        if not candidate.exists():
            print(f"Error: required library {lib} not found in /lib64 or ldd", file=sys.stderr)
            return 1
        sources.append((lib, candidate))

    for name, src in sources:
        real_src = src.resolve()
        for dst_dir in (BASELINE_DIR, PATCHED_DIR):
            dst = dst_dir / name
            shutil.copy2(real_src, dst)
        size_kb = real_src.stat().st_size / 1024.0
        print(f"Copied {name:<20} <- {real_src} ({size_kb:,.1f} KiB)")

    if MANIFEST_PATH.exists():
        MANIFEST_PATH.unlink()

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
    sections = read_elf_sections(path, (".rodata",))
    ro_sec = sections.get(".rodata")
    if ro_sec is None or ro_sec.size == 0:
        return []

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
    unique: list[ScanTarget] = []
    for target in sorted(targets, key=lambda t: (t.offset, -t.size)):
        key = (target.offset, target.elem_type)
        if key not in seen:
            seen.add(key)
            unique.append(target)
    return unique


def scan_directory(base_dir: Path, libs: list[str] | None = None) -> list[ScanTarget]:
    """Scan all .so files (or selected libs) in base_dir."""
    if libs:
        paths = [base_dir / name for name in libs]
    else:
        paths = sorted(base_dir.glob("*.so*"))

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
    "all": {"quant", "zigzag", "int_coeff", "float"},
}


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
        "before_sample": _format_sample(before),
        "after_sample": _format_sample(after),
    }


def cmd_patch(args: argparse.Namespace) -> int:
    """Apply reproducible seeded mutations to work/patched/ libraries."""
    if not (0.0 <= args.intensity <= 1.0):
        print("Error: --intensity must be between 0.0 and 1.0", file=sys.stderr)
        return 1
    if not BASELINE_DIR.exists():
        print(f"Error: baseline directory missing: {BASELINE_DIR}", file=sys.stderr)
        return 1

    PATCHED_DIR.mkdir(parents=True, exist_ok=True)
    allowed_cats = _MODE_CATEGORIES[args.mode]
    rng = random.Random(args.seed)

    # Always discover targets from baseline so offsets remain authoritative.
    targets = [
        t for t in scan_directory(BASELINE_DIR, args.lib) if t.category in allowed_cats
    ]
    by_lib: dict[str, list[ScanTarget]] = {}
    for t in targets:
        by_lib.setdefault(t.library, []).append(t)

    # Ensure all baseline .so files are present in patched unless --stack is used
    baseline_sos = sorted(BASELINE_DIR.glob("*.so*"))
    if args.lib:
        selected = set(args.lib)
        baseline_sos = [p for p in baseline_sos if p.name in selected]

    mutations: list[dict[str, object]] = []
    for base_path in baseline_sos:
        patched_path = PATCHED_DIR / base_path.name
        src_path = patched_path if (args.stack and patched_path.exists()) else base_path
        data = bytearray(src_path.read_bytes())

        lib_targets = by_lib.get(base_path.name, [])
        for t in lib_targets:
            rec = _mutate_target(data, t, args.intensity, rng)
            if rec is not None:
                mutations.append(rec)

        patched_path.write_bytes(data)
        shutil.copymode(base_path, patched_path)

    manifest = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "mode": args.mode,
        "intensity": args.intensity,
        "seed": args.seed,
        "stacked": bool(args.stack),
        "mutation_count": len(mutations),
        "mutations": mutations,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    print(
        f"Patched {len(mutations)} table(s) across {len(by_lib)} library/libraries "
        f"(mode={args.mode}, intensity={args.intensity}, seed={args.seed}, stack={args.stack})."
    )
    print(f"Manifest written to {MANIFEST_PATH}")
    return 0


def cmd_reset(_args: argparse.Namespace) -> int:
    """Restore work/patched/ from work/baseline/."""
    if not BASELINE_DIR.exists():
        print(f"Error: baseline directory missing: {BASELINE_DIR}", file=sys.stderr)
        return 1

    PATCHED_DIR.mkdir(parents=True, exist_ok=True)
    restored = 0
    for src in sorted(BASELINE_DIR.iterdir()):
        if src.is_file():
            shutil.copy2(src, PATCHED_DIR / src.name)
            restored += 1

    if MANIFEST_PATH.exists():
        MANIFEST_PATH.unlink()

    print(f"Restored {restored} file(s) from {BASELINE_DIR} to {PATCHED_DIR}.")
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
    p_patch.add_argument("--stack", action="store_true", help="Stack onto existing work/patched/ instead of baseline")
    p_patch.set_defaults(func=cmd_patch)

    p_reset = sub.add_parser("reset", help="Restore work/patched/ from work/baseline/")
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
