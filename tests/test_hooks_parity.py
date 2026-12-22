"""Parity tests for the 50 corruption & effect hooks across schema, C header, Web UI, and CLI."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import json
from pathlib import Path
import re
import sys
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
if str(WEB_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_DIR))

import corru_web.config as web_config  # noqa: E402

REQUIRED_SCHEMA_FIELDS = {
    "key",
    "env",
    "label",
    "category",
    "default",
    "min",
    "max",
    "step",
    "live_fx",
    "description",
}

NON_HOOK_C_FIELDS = {"intensity", "mosh_cut"}
_X_MACRO_RE = re.compile(
    r'X\(\s*([a-z0-9_]+)\s*,\s*"(CORRU_[A-Z0-9_]+)"\s*,'
)


def _load_corru_cli():
    cli_path = REPO_ROOT / "corru"
    loader = importlib.machinery.SourceFileLoader("corru_cli_mod", str(cli_path))
    spec = importlib.util.spec_from_loader("corru_cli_mod", loader)
    assert spec is not None
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def _parse_c_double_fields() -> list[tuple[str, str]]:
    header = (REPO_ROOT / "src" / "corru_internal.h").read_text(encoding="utf-8")
    start = header.index("#define CORRU_DOUBLE_FIELDS(X)")
    end = header.index("typedef struct {", start)
    block = header[start:end]
    return _X_MACRO_RE.findall(block)


class TestHooksParity(unittest.TestCase):
    """Verify 100% parity of all 50 hooks across every layer."""

    @classmethod
    def setUpClass(cls) -> None:
        schema_path = WEB_DIR / "hooks_schema.json"
        cls.raw_schema = json.loads(schema_path.read_text(encoding="utf-8"))
        cls.hooks: list[dict] = cls.raw_schema["hooks"]
        cls.cli_mod = _load_corru_cli()
        cls.c_fields = _parse_c_double_fields()

    def test_schema_count_and_fields(self) -> None:
        self.assertEqual(len(self.hooks), 50)
        keys = []
        envs = []
        for entry in self.hooks:
            self.assertEqual(set(entry.keys()), REQUIRED_SCHEMA_FIELDS)
            self.assertIsInstance(entry["key"], str)
            self.assertEqual(entry["env"], f"CORRU_{entry['key'].upper()}")
            self.assertIsInstance(entry["label"], str)
            self.assertTrue(entry["label"])
            self.assertIn(entry["category"], {"video", "audio", "stream"})
            self.assertIsInstance(entry["live_fx"], bool)
            self.assertIsInstance(entry["description"], str)
            self.assertTrue(entry["description"])
            self.assertLessEqual(entry["min"], entry["default"])
            self.assertLessEqual(entry["default"], entry["max"])
            self.assertGreater(entry["step"], 0)
            keys.append(entry["key"])
            envs.append(entry["env"])

        self.assertEqual(len(set(keys)), 50)
        self.assertEqual(len(set(envs)), 50)

    def test_c_header_parity(self) -> None:
        c_hooks = [(k, e) for (k, e) in self.c_fields if k not in NON_HOOK_C_FIELDS]
        schema_hooks = [(h["key"], h["env"]) for h in self.hooks]
        self.assertEqual(len(c_hooks), 50)
        self.assertEqual(c_hooks, schema_hooks)

    def test_web_config_parity(self) -> None:
        expected_keys = [h["key"] for h in self.hooks]
        expected_map = {h["key"]: h["env"] for h in self.hooks}
        self.assertEqual(web_config.HOOK_FIELDS, expected_keys)
        self.assertEqual(web_config.HOOK_ENV_MAP, expected_map)

    def test_cli_parity(self) -> None:
        expected_map = {h["key"]: h["env"] for h in self.hooks}
        self.assertEqual(self.cli_mod.HOOK_FIELDS, expected_map)
        self.assertEqual(self.cli_mod._FALLBACK_HOOK_FIELDS, expected_map)

    def test_non_zero_default_and_bipolar_hooks(self) -> None:
        unity_keys = {"audio_volume", "video_contrast", "video_saturation"}
        bipolar_keys = {"audio_pan", "audio_bass", "audio_treble", "video_brightness"}
        for key in unity_keys:
            entry = web_config.HOOK_BY_KEY[key]
            self.assertEqual(entry["default"], 1.0)
            self.assertEqual(entry["min"], 0.0)
            self.assertEqual(entry["max"], 2.0)
            self.assertEqual(web_config.hook_default(key), 1.0)
        for key in bipolar_keys:
            entry = web_config.HOOK_BY_KEY[key]
            self.assertEqual(entry["default"], 0.0)
            self.assertEqual(entry["min"], -1.0)
            self.assertEqual(entry["max"], 1.0)
            self.assertEqual(web_config.hook_default(key), 0.0)


if __name__ == "__main__":
    unittest.main()
