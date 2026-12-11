"""Tests for web/corru_web/timeline.py command building and segment expansion."""

from __future__ import annotations

from pathlib import Path
import ctypes
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
if str(WEB_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_DIR))

from corru_web.jobs import _requires_premuxed_input  # noqa: E402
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

    def test_serialize_segments_single_global_keyframe_emits_flat_span(self) -> None:
        global_keyframes = [
            {"t": 0.0, "hooks": {"audio_crush": 0.7}, "ease": "linear"},
        ]
        spec = serialize_segments([], {}, global_keyframes=global_keyframes, total_dur=4.0)
        self.assertEqual(spec, "0-4:audio_crush=0.7")

    def test_serialize_segments_fx_ramps_independent_sparse_clusters(self) -> None:
        fx_ramps = [
            {
                "id": 1,
                "name": "Color",
                "enabled": True,
                "hooks": ["chroma_shift", "luma_quant"],
                "keyframes": [
                    {
                        "t": 1.0,
                        "ease": "ease_in",
                        "values": {"chroma_shift": 0.2, "luma_quant": 0.0, "audio_crush": 0.9},
                    },
                    {
                        "t": 3.0,
                        "ease": "linear",
                        "values": {"chroma_shift": 0.8, "luma_quant": 0.0, "audio_crush": 0.9},
                    },
                ],
            },
            {
                "id": 2,
                "name": "Audio",
                "enabled": True,
                "hooks": ["audio_crush"],
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "values": {"audio_crush": 0.0}},
                    {"t": 4.0, "ease": "linear", "values": {"audio_crush": 0.6}},
                ],
            },
        ]
        spec = serialize_segments([], {}, total_dur=4.0, fx_ramps=fx_ramps)
        parts = spec.split(";")
        self.assertEqual(
            parts,
            [
                "0-1:chroma_shift=0.2",
                "0-4:audio_crush=0~0.6",
                "1-3:ease=ease_in,chroma_shift=0.2~0.8",
                "3-4:chroma_shift=0.8",
            ],
        )

    def test_serialize_segments_fx_ramps_skips_disabled_and_zero_spans(self) -> None:
        fx_ramps = [
            {
                "id": 1,
                "enabled": False,
                "hooks": ["chroma_shift"],
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "values": {"chroma_shift": 0.5}},
                    {"t": 2.0, "ease": "linear", "values": {"chroma_shift": 1.0}},
                ],
            },
            {
                "id": 2,
                "enabled": True,
                "hooks": ["scanline_tear"],
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "values": {"scanline_tear": 0.0}},
                    {"t": 1.0, "ease": "linear", "values": {"scanline_tear": 0.0}},
                    {"t": 3.0, "ease": "linear", "values": {"scanline_tear": 0.7}},
                ],
            },
        ]
        spec = serialize_segments([], {}, total_dur=4.0, fx_ramps=fx_ramps)
        self.assertEqual(spec, "1-3:scanline_tear=0~0.7;3-4:scanline_tear=0.7")

    def test_requires_premuxed_input_expands_preset_segments(self) -> None:
        presets = {
            "bitstream-rot": {
                "use_hooks": True,
                "hooks": {"CORRU_NAL_SMASH": 0.6},
            },
            "clean": {
                "use_hooks": False,
                "hooks": {"CORRU_NAL_SMASH": 0.9},
            },
        }
        with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8") as tmp:
            json.dump(presets, tmp)
            tmp.flush()
            with patch("corru_web.jobs.PRESETS_PATH", Path(tmp.name)):
                self.assertTrue(
                    _requires_premuxed_input(
                        True, {}, "0-2:preset=bitstream-rot", None, None, False
                    )
                )
                self.assertFalse(
                    _requires_premuxed_input(
                        True, {}, "0-2:preset=clean", None, None, False
                    )
                )

    def test_corru_active_cfg_none_segment_suppresses_g_cfg_and_ramps(self) -> None:
        lib_path = REPO_ROOT / "build" / "libcorru.so"
        if not lib_path.exists():
            self.skipTest("build/libcorru.so not built")

        hook_fields = [
            "chroma_shift", "luma_quant", "color_matrix", "slice_jitter",
            "temporal_echo", "bitplane_rot", "block_scramble", "scanline_tear",
            "frame_chaos", "header_pts", "header_meta", "audio_drift",
            "audio_crush", "audio_stutter", "audio_feedback", "audio_fold",
            "audio_stereo", "audio_pitch", "packet_nibble", "chroma_swap",
            "feedback_trail", "edge_ring", "pixel_melt", "interlace_hell",
            "audio_robot", "audio_reverse", "audio_clip", "demux_rot",
            "decode_skip", "nal_smash", "ref_desync", "bitstream_chop",
            "mem_poison", "datamosh",
        ]

        class CorruConfig(ctypes.Structure):
            _fields_ = (
                [("seed", ctypes.c_uint64), ("intensity", ctypes.c_double)]
                + [(f, ctypes.c_double) for f in hook_fields]
                + [("mosh_cut", ctypes.c_double), ("verbose", ctypes.c_int)]
            )

        lib = ctypes.CDLL(str(lib_path))
        lib.corru_init_config.argtypes = []
        lib.corru_init_config.restype = None
        lib.corru_active_cfg.argtypes = [ctypes.c_double]
        lib.corru_active_cfg.restype = ctypes.POINTER(CorruConfig)

        prev_crush = os.environ.get("CORRU_AUDIO_CRUSH")
        prev_segs = os.environ.get("CORRU_SEGMENTS")
        try:
            os.environ["CORRU_AUDIO_CRUSH"] = "0.8"
            os.environ["CORRU_SEGMENTS"] = "0-4:audio_crush=0~0.8;1-2:none"
            lib.corru_init_config()

            cfg_before = lib.corru_active_cfg(0.5).contents
            self.assertAlmostEqual(cfg_before.audio_crush, 0.8)

            cfg_none = lib.corru_active_cfg(1.5).contents
            for f in hook_fields:
                self.assertEqual(getattr(cfg_none, f), 0.0, msg=f"expected {f} == 0.0")
            self.assertEqual(cfg_none.mosh_cut, -1.0)
            self.assertEqual(cfg_none.seed, 0x434F525255)

            cfg_after = lib.corru_active_cfg(2.5).contents
            self.assertAlmostEqual(cfg_after.audio_crush, 0.8)
        finally:
            if prev_crush is None:
                os.environ.pop("CORRU_AUDIO_CRUSH", None)
            else:
                os.environ["CORRU_AUDIO_CRUSH"] = prev_crush
            if prev_segs is None:
                os.environ.pop("CORRU_SEGMENTS", None)
            else:
                os.environ["CORRU_SEGMENTS"] = prev_segs
            lib.corru_init_config()

    def test_serialize_segments_segment_keyframes_spans_and_easing(self) -> None:
        raw_segments = [
            {
                "start": 1.0,
                "end": 5.0,
                "mode": "custom",
                "keyframes": [
                    {"t": 2.5, "ease": "linear", "hooks": {"chroma_shift": 0.8}},
                    {"t": 0.5, "ease": "ease_in", "hooks": {"chroma_shift": 0.2}},
                ],
            }
        ]
        spec = serialize_segments(raw_segments, {}, total_dur=6.0)
        self.assertEqual(
            spec,
            "1-1.5:chroma_shift=0.2;1.5-3.5:ease=ease_in,chroma_shift=0.2~0.8;3.5-5:chroma_shift=0.8",
        )

    def test_serialize_segments_segment_keyframes_single_and_clamped(self) -> None:
        raw_segments = [
            {
                "start": 2.0,
                "end": 4.5,
                "mode": "custom",
                "keyframes": [
                    {"t": 1.0, "ease": "linear", "hooks": {"scanline_tear": 0.6}},
                ],
            },
            {
                "start": 5.0,
                "end": 7.0,
                "mode": "custom",
                "keyframes": [
                    {"t": -1.0, "ease": "linear", "hooks": {}},
                    {"t": 5.0, "ease": "linear", "hooks": {"luma_quant": 0.5}},
                ],
            },
        ]
        spec = serialize_segments(raw_segments, {}, total_dur=8.0)
        self.assertEqual(spec, "2-4.5:scanline_tear=0.6;5-7:luma_quant=0~0.5")

        empty_spec = serialize_segments(
            [
                {
                    "start": 0.0,
                    "end": 2.0,
                    "mode": "custom",
                    "keyframes": [
                        {"t": 0.0, "ease": "linear", "hooks": {}},
                        {"t": 2.0, "ease": "linear", "hooks": {}},
                    ],
                }
            ],
            {},
            total_dur=2.0,
        )
        self.assertEqual(empty_spec, "")

    def test_serialize_segments_overlapping_segments_different_tracks(self) -> None:
        raw_segments = [
            {
                "trackId": 2,
                "start": 1.0,
                "end": 3.0,
                "mode": "custom",
                "keyframes": [
                    {"t": 0.0, "ease": "ease_out", "hooks": {"chroma_shift": 0.2}},
                    {"t": 2.0, "ease": "linear", "hooks": {"chroma_shift": 0.9}},
                ],
            },
            {
                "trackId": 1,
                "start": 0.0,
                "end": 4.0,
                "mode": "custom",
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "hooks": {"audio_crush": 0.0}},
                    {"t": 4.0, "ease": "linear", "hooks": {"audio_crush": 0.8}},
                ],
            },
        ]
        spec = serialize_segments(raw_segments, {}, total_dur=4.0)
        self.assertEqual(
            spec,
            "0-4:audio_crush=0~0.8;1-3:ease=ease_out,chroma_shift=0.2~0.9",
        )

    def test_serialize_segments_segment_keyframes_hard_stop_outside_bounds(self) -> None:
        lib_path = REPO_ROOT / "build" / "libcorru.so"
        if not lib_path.exists():
            self.skipTest("build/libcorru.so not built")

        hook_fields = [
            "chroma_shift", "luma_quant", "color_matrix", "slice_jitter",
            "temporal_echo", "bitplane_rot", "block_scramble", "scanline_tear",
            "frame_chaos", "header_pts", "header_meta", "audio_drift",
            "audio_crush", "audio_stutter", "audio_feedback", "audio_fold",
            "audio_stereo", "audio_pitch", "packet_nibble", "chroma_swap",
            "feedback_trail", "edge_ring", "pixel_melt", "interlace_hell",
            "audio_robot", "audio_reverse", "audio_clip", "demux_rot",
            "decode_skip", "nal_smash", "ref_desync", "bitstream_chop",
            "mem_poison", "datamosh",
        ]

        class CorruConfig(ctypes.Structure):
            _fields_ = (
                [("seed", ctypes.c_uint64), ("intensity", ctypes.c_double)]
                + [(f, ctypes.c_double) for f in hook_fields]
                + [("mosh_cut", ctypes.c_double), ("verbose", ctypes.c_int)]
            )

        lib = ctypes.CDLL(str(lib_path))
        lib.corru_init_config.argtypes = []
        lib.corru_init_config.restype = None
        lib.corru_active_cfg.argtypes = [ctypes.c_double]
        lib.corru_active_cfg.restype = ctypes.POINTER(CorruConfig)

        raw_segments = [
            {
                "start": 1.0,
                "end": 3.0,
                "mode": "custom",
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "hooks": {"chroma_shift": 0.2}},
                    {"t": 2.0, "ease": "linear", "hooks": {"chroma_shift": 0.8}},
                ],
            }
        ]
        spec = serialize_segments(raw_segments, {}, total_dur=4.0)
        self.assertEqual(spec, "1-3:chroma_shift=0.2~0.8")

        prev_segs = os.environ.get("CORRU_SEGMENTS")
        try:
            os.environ["CORRU_SEGMENTS"] = spec
            lib.corru_init_config()

            self.assertAlmostEqual(lib.corru_active_cfg(0.5).contents.chroma_shift, 0.0)
            self.assertAlmostEqual(lib.corru_active_cfg(2.0).contents.chroma_shift, 0.5)
            self.assertAlmostEqual(lib.corru_active_cfg(3.5).contents.chroma_shift, 0.0)
        finally:
            if prev_segs is None:
                os.environ.pop("CORRU_SEGMENTS", None)
            else:
                os.environ["CORRU_SEGMENTS"] = prev_segs
            lib.corru_init_config()

    def test_serialize_segments_fx_tracks_independent_spans_and_muted_skipped(self) -> None:
        fx_tracks = [
            {
                "id": 1,
                "name": "FX 1",
                "muted": False,
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "hooks": {"chroma_shift": 0.2}},
                    {"t": 2.0, "ease": "linear", "hooks": {"chroma_shift": 0.8}},
                ],
            },
            {
                "id": 2,
                "name": "FX 2",
                "muted": False,
                "keyframes": [
                    {"t": 1.0, "ease": "ease_out", "hooks": {"scanline_tear": 0.1}},
                    {"t": 3.0, "ease": "linear", "hooks": {"scanline_tear": 0.7}},
                ],
            },
            {
                "id": 3,
                "name": "FX 3 (Muted)",
                "muted": True,
                "keyframes": [
                    {"t": 0.0, "ease": "linear", "hooks": {"luma_quant": 0.9}},
                    {"t": 4.0, "ease": "linear", "hooks": {"luma_quant": 0.9}},
                ],
            },
        ]
        spec = serialize_segments([], {}, total_dur=4.0, fx_tracks=fx_tracks)
        self.assertEqual(
            spec,
            "0-2:chroma_shift=0.2~0.8;"
            "0-1:scanline_tear=0.1;"
            "1-3:ease=ease_out,scanline_tear=0.1~0.7;"
            "2-4:chroma_shift=0.8;"
            "3-4:scanline_tear=0.7",
        )
        self.assertNotIn("luma_quant", spec)

    def test_serialize_segments_fx_tracks_combined_with_explicit_segments(self) -> None:
        fx_tracks = [
            {
                "id": 1,
                "name": "FX 1",
                "muted": False,
                "keyframes": [
                    {"t": 1.0, "ease": "linear", "hooks": {"chroma_shift": 0.5}},
                ],
            },
        ]
        raw_segments = [
            {
                "start": 0.5,
                "end": 1.5,
                "mode": "custom",
                "hooks": {"audio_crush": 0.4},
            }
        ]
        spec = serialize_segments(raw_segments, {}, total_dur=3.0, fx_tracks=fx_tracks)
        self.assertEqual(
            spec,
            "0-3:chroma_shift=0.5;0.5-1.5:audio_crush=0.4",
        )


if __name__ == "__main__":
    unittest.main()
