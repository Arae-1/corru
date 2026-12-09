"""Tests for tools/elf_lab.py ELF parsing, patching, selective reset, and caching."""

from __future__ import annotations

from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = REPO_ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import elf_lab  # noqa: E402


def _find_test_ffmpeg() -> Path | None:
    for candidate in (REPO_ROOT / "work" / "baseline" / "ffmpeg", Path("/usr/bin/ffmpeg")):
        if candidate.is_file():
            return candidate
    return None


def _find_small_baseline_so() -> Path | None:
    base_dir = REPO_ROOT / "work" / "baseline"
    if not base_dir.is_dir():
        return None
    sos = sorted(
        (p for p in base_dir.glob("*.so*") if p.is_file()),
        key=lambda p: p.stat().st_size,
    )
    return sos[0] if sos else None


class TestElfLab(unittest.TestCase):
    """Verify ELF section parsing, isolated patching/reset, and cache reuse."""

    def test_read_elf_sections_on_ffmpeg(self) -> None:
        ffmpeg = _find_test_ffmpeg()
        if ffmpeg is None:
            self.skipTest("Neither work/baseline/ffmpeg nor /usr/bin/ffmpeg is present")

        sections = elf_lab.read_elf_sections(ffmpeg)
        self.assertIn(".text", sections)
        self.assertIn(".rodata", sections)
        self.assertGreater(sections[".text"].size, 0)
        self.assertGreater(sections[".rodata"].size, 0)
        self.assertGreater(sections[".text"].offset, 0)

        # Second call should return identical sections via in-memory cache.
        sections_cached = elf_lab.read_elf_sections(ffmpeg)
        self.assertEqual(sections_cached, sections)

    def test_patch_reset_and_cache_in_temp_dir(self) -> None:
        src_so = _find_small_baseline_so()
        if src_so is None:
            self.skipTest("No baseline .so libraries available under work/baseline/")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            tmp_base = tmp_root / "baseline"
            tmp_patched = tmp_root / "patched"
            tmp_cache = tmp_root / "cache"
            tmp_base.mkdir()
            base_copy = tmp_base / src_so.name
            shutil.copy2(src_so, base_copy)
            orig_bytes = base_copy.read_bytes()

            with mock.patch.object(elf_lab, "CACHE_DIR", tmp_cache):
                manifest = elf_lab.patch_libraries(
                    "raw-rodata",
                    intensity=0.5,
                    seed=123,
                    count=3,
                    baseline_dir=tmp_base,
                    patched_dir=tmp_patched,
                )

                manifest_path = tmp_patched / "manifest.json"
                self.assertTrue(manifest_path.is_file())
                self.assertEqual(manifest["mode"], "raw-rodata")
                self.assertEqual(manifest["seed"], 123)
                self.assertGreater(manifest["mutation_count"], 0)
                self.assertEqual(manifest["touched_libs"], [src_so.name])

                patched_so = tmp_patched / src_so.name
                self.assertTrue(patched_so.is_file())
                self.assertNotEqual(patched_so.read_bytes(), orig_bytes)

                # Reset restores modified file and removes manifest.json.
                restored_first = elf_lab.reset_libraries(
                    patched_dir=tmp_patched,
                    baseline_dir=tmp_base,
                )
                self.assertEqual(restored_first, 1)
                self.assertFalse(manifest_path.exists())
                self.assertEqual(patched_so.read_bytes(), orig_bytes)

                # Selective reset: calling again when unchanged replaces 0 files.
                restored_second = elf_lab.reset_libraries(
                    patched_dir=tmp_patched,
                    baseline_dir=tmp_base,
                )
                self.assertEqual(restored_second, 0)

                # Verify scan_library disk & memory cache reuse.
                targets_1 = elf_lab.scan_library(base_copy)
                rodata_cache = tmp_cache / f"{base_copy.name}.rodata.json"
                self.assertTrue(rodata_cache.is_file())

                # Memory cache hit.
                targets_2 = elf_lab.scan_library(base_copy)
                self.assertEqual(targets_2, targets_1)

                # Disk cache hit after clearing memory cache entry.
                st = base_copy.stat()
                mem_key = (str(base_copy), st.st_size, st.st_mtime_ns)
                with elf_lab._CACHE_LOCK:
                    elf_lab._RODATA_SCAN_CACHE.pop(mem_key, None)
                targets_3 = elf_lab.scan_library(base_copy)
                self.assertEqual(targets_3, targets_1)


if __name__ == "__main__":
    unittest.main()
