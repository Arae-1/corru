"""Tests for web/corru_web/timeline.py command building and segment expansion."""

from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
if str(WEB_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_DIR))

from corru_web.timeline import (  # noqa: E402
    atempo_chain,
    build_audio_prep_chain,
    build_nle_ffmpeg_command,
    expand_segments_spec,
    is_nle_fast_path,
    parse_base_clip,
    serialize_segments,
)


def _make_v1_clip(path: str = "/tmp/sample.mp4") -> dict:
    return {
        "path": Path(path),
        "width": 640,
        "height": 360,
        "dur": 2.0,
        "has_video": True,
        "has_audio": True,
        "fps": 30.0,
        "pix_fmt": "yuv420p",
        "in_sec": 0.0,
        "out_sec": 2.0,
        "seg_dur": 2.0,
        "speed": 1.0,
        "reverse": False,
        "volume": 1.0,
        "timeline_start": 0.0,
        "repeat": 1,
        "pingpong": False,
        "flip_h": False,
        "flip_v": False,
        "mute": False,
        "mosh_after": False,
        "bloom": 0.75,
        "effective_dur": 2.0,
    }


class TestTimeline(unittest.TestCase):
    """Verify expand_segments_spec and build_nle_ffmpeg_command."""

    def test_expand_segments_spec(self) -> None:
        presets = {
            "vhs": {
                "use_hooks": True,
                "hooks": {
                    "CORRU_CHROMA_SHIFT": 0.8,
                    "CORRU_SCANLINE_TEAR": 0.4,
                },
            },
            "clean": {
                "use_hooks": False,
                "hooks": {"CORRU_CHROMA_SHIFT": 1.0},
            },
        }
        spec = "0-2:preset=vhs; 2-4:none; 4-6:preset=clean; 6-8:luma_quant=0.5,preset=vhs"
        expanded = expand_segments_spec(spec, presets)
        self.assertEqual(
            expanded,
            "0-2:chroma_shift=0.8,scanline_tear=0.4;"
            "2-4:none;"
            "4-6:none;"
            "6-8:luma_quant=0.5,chroma_shift=0.8,scanline_tear=0.4",
        )

    def test_expand_segments_spec_unknown_preset_raises(self) -> None:
        with self.assertRaises(ValueError):
            expand_segments_spec("0-1:preset=does_not_exist", {})

    def test_build_nle_ffmpeg_command_nut_pipe_true(self) -> None:
        v1 = [_make_v1_clip()]
        cmd, cut_specs, total_dur, err = build_nle_ffmpeg_command(
            v1, [], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertIsNone(cut_specs)
        self.assertAlmostEqual(total_dur, 2.0)
        self.assertIn("-filter_complex", cmd)
        self.assertEqual(
            cmd[-9:],
            ["-c:v", "rawvideo", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-f", "nut", "pipe:1"],
        )

    def test_build_nle_ffmpeg_command_nut_pipe_false(self) -> None:
        v1 = [_make_v1_clip()]
        out_path = Path("/tmp/nle_out.mp4")
        cmd, cut_specs, total_dur, err = build_nle_ffmpeg_command(
            v1, [], [], [], [], out_path=out_path, nut_pipe=False
        )
        self.assertIsNone(err)
        self.assertIsNone(cut_specs)
        self.assertAlmostEqual(total_dur, 2.0)
        self.assertIn("-filter_complex", cmd)
        self.assertNotIn("pipe:1", cmd)
        self.assertNotIn("nut", cmd)
        self.assertEqual(cmd[-1], str(out_path))

    def test_build_nle_ffmpeg_command_empty_timeline(self) -> None:
        cmd, cut_specs, total_dur, err = build_nle_ffmpeg_command([], [], [], [], [], nut_pipe=True)
        self.assertEqual(cmd, [])
        self.assertIsNone(cut_specs)
        self.assertEqual(total_dur, 0.0)
        self.assertEqual(err, "Timeline has zero duration")

    def test_parse_base_clip_preserves_volume_up_to_12(self) -> None:
        details = {
            "width": 640,
            "height": 360,
            "dur": 2.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
        }
        with tempfile.NamedTemporaryFile(suffix=".mp4") as tmp:
            tmp_path = Path(tmp.name)
            with (
                patch("corru_web.timeline.resolve_sample_path", return_value=tmp_path),
                patch("corru_web.timeline.extract_media_details", return_value=details),
            ):
                clip_12 = parse_base_clip("V1 clip 0", {"path": tmp.name, "volume": 12.0})
                self.assertEqual(clip_12["volume"], 12.0)

                clip_over = parse_base_clip("V1 clip 0", {"path": tmp.name, "volume": 15.0})
                self.assertEqual(clip_over["volume"], 12.0)

                clip_neg = parse_base_clip("V1 clip 0", {"path": tmp.name, "volume": -1.0})
                self.assertEqual(clip_neg["volume"], 0.0)

    def test_build_audio_prep_chain_earrape(self) -> None:
        clean = build_audio_prep_chain(0, 0.0, 1.0, False, 1.0, 1.0, earrape=0.0)
        self.assertNotIn("asoftclip", clean)
        self.assertNotIn("volume=", clean)

        overdrive = build_audio_prep_chain(0, 0.0, 1.0, False, 1.0, 1.0, earrape=6.0)
        self.assertIn("volume=6.0000,asoftclip=type=hard:threshold=1:output=1", overdrive)

        clamped = build_audio_prep_chain(0, 0.0, 1.0, False, 1.0, 0.5, earrape=45.0)
        self.assertIn("volume=30.0000,asoftclip=type=hard:threshold=1:output=1,volume=0.500000", clamped)

    def test_nle_command_and_fast_path_with_earrape(self) -> None:
        v1 = [_make_v1_clip()]
        self.assertTrue(is_nle_fast_path(v1, [], []))
        v1[0]["earrape"] = 12.0
        self.assertFalse(is_nle_fast_path(v1, [], []))

        cmd, _, _, err = build_nle_ffmpeg_command(v1, [], [], [], [], nut_pipe=True)
        self.assertIsNone(err)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("volume=12.0000,asoftclip=type=hard:threshold=1:output=1", fc)

    def test_atempo_chain_and_parse_base_clip_extended_speeds(self) -> None:
        self.assertEqual(atempo_chain(1.0), "")
        self.assertEqual(atempo_chain(0.25), "atempo=0.5,atempo=0.500000")
        self.assertEqual(atempo_chain(0.1), "atempo=0.5,atempo=0.5,atempo=0.5,atempo=0.800000")
        self.assertEqual(atempo_chain(8.0), "atempo=2.0,atempo=2.0,atempo=2.000000")
        self.assertEqual(atempo_chain(16.0), "atempo=2.0,atempo=2.0,atempo=2.0,atempo=2.000000")

        details = {
            "width": 640,
            "height": 360,
            "dur": 2.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
        }
        with tempfile.NamedTemporaryFile(suffix=".mp4") as tmp:
            tmp_path = Path(tmp.name)
            with (
                patch("corru_web.timeline.resolve_sample_path", return_value=tmp_path),
                patch("corru_web.timeline.extract_media_details", return_value=details),
            ):
                clip_01 = parse_base_clip("V1 clip 0", {"path": tmp.name, "speed": 0.1})
                self.assertAlmostEqual(clip_01["speed"], 0.1)

                clip_025 = parse_base_clip("V1 clip 0", {"path": tmp.name, "speed": 0.25})
                self.assertAlmostEqual(clip_025["speed"], 0.25)

                clip_8 = parse_base_clip("V1 clip 0", {"path": tmp.name, "speed": 8.0})
                self.assertAlmostEqual(clip_8["speed"], 8.0)

                clip_16 = parse_base_clip("V1 clip 0", {"path": tmp.name, "speed": 16.0})
                self.assertAlmostEqual(clip_16["speed"], 16.0)

                clip_under = parse_base_clip("V1 clip 0", {"path": tmp.name, "speed": 0.01})
                self.assertAlmostEqual(clip_under["speed"], 0.05)

                clip_over = parse_base_clip("V1 clip 0", {"path": tmp.name, "speed": 25.0})
                self.assertAlmostEqual(clip_over["speed"], 16.0)

    def test_serialize_segments_preserves_global_keyframes_under_fx_segment(self) -> None:
        global_keyframes = [
            {"t": 0.0, "hooks": {"audio_crush": 0.0}, "ease": "linear"},
            {"t": 4.0, "hooks": {"audio_crush": 0.8}, "ease": "linear"},
        ]
        raw_segments = [
            {
                "start": 1.0,
                "end": 3.0,
                "mode": "custom",
                "hooks": {"chroma_shift": 0.6},
            }
        ]
        spec = serialize_segments(raw_segments, {}, global_keyframes=global_keyframes, total_dur=4.0)
        parts = spec.split(";")
        self.assertIn("0-4:audio_crush=0~0.8", parts)
        self.assertIn("1-3:chroma_shift=0.6", parts)


if __name__ == "__main__":
    unittest.main()
