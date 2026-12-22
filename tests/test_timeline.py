"""Tests for web/corru_web/timeline.py command building and segment expansion."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch
import ctypes
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
if str(WEB_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_DIR))

from corru_web.jobs import _requires_premuxed_input  # noqa: E402
from corru_web.media import extract_media_details  # noqa: E402
from corru_web.timeline import (  # noqa: E402
    atempo_chain,
    build_audio_prep_chain,
    build_crop_filter,
    build_nle_ffmpeg_command,
    expand_segments_spec,
    extend_trailing_segments,
    has_crop,
    is_nle_fast_path,
    parse_audio_clip,
    parse_base_clip,
    parse_crop_fields,
    parse_v1_clip,
    parse_v2_clip,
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

        clamped = build_audio_prep_chain(0, 0.0, 1.0, False, 1.0, 0.5, earrape=250.0)
        self.assertIn("volume=100.0000,asoftclip=type=hard:threshold=1:output=1,volume=0.500000", clamped)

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
            "audio_volume", "audio_pan", "audio_reverb", "audio_delay",
            "audio_lowpass", "audio_highpass", "audio_bass", "audio_treble",
            "audio_compressor", "audio_chorus", "audio_tremolo",
            "video_brightness", "video_contrast", "video_saturation",
            "video_blur", "video_grayscale",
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
            unity_fields = {"audio_volume", "video_contrast", "video_saturation"}
            for f in hook_fields:
                expected = 1.0 if f in unity_fields else 0.0
                self.assertEqual(getattr(cfg_none, f), expected, msg=f"expected {f} == {expected}")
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
            "audio_volume", "audio_pan", "audio_reverb", "audio_delay",
            "audio_lowpass", "audio_highpass", "audio_bass", "audio_treble",
            "audio_compressor", "audio_chorus", "audio_tremolo",
            "video_brightness", "video_contrast", "video_saturation",
            "video_blur", "video_grayscale",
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

    def test_v1_crash_loop_high_repeat_uses_o1_loop_filters(self) -> None:
        base = {
            "path": Path("/tmp/sample.mp4"),
            "width": 640,
            "height": 360,
            "dur": 5.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
            "in_sec": 0.0,
            "out_sec": 0.05,
            "seg_dur": 0.05,
            "speed": 1.0,
            "reverse": False,
            "volume": 1.0,
            "earrape": 0.0,
        }
        with patch("corru_web.timeline.parse_base_clip", side_effect=lambda *_a, **_kw: dict(base)):
            clip = parse_v1_clip(0, {"path": "/tmp/sample.mp4", "repeat": 30})
            self.assertEqual(clip["repeat"], 30)
            clip_max = parse_v1_clip(1, {"path": "/tmp/sample.mp4", "repeat": 999})
            self.assertEqual(clip_max["repeat"], 250)

        cmd, _, _, err = build_nle_ffmpeg_command(
            [clip], [], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("loop=loop=29:size=32767:start=0", fc)
        self.assertIn("aloop=loop=29:size=2147483647:start=0", fc)

    def test_a1_crash_loop_repeat_and_adelay(self) -> None:
        base = {
            "path": Path("/tmp/sample.mp4"),
            "width": 640,
            "height": 360,
            "dur": 5.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
            "in_sec": 0.5,
            "out_sec": 0.55,
            "seg_dur": 0.05,
            "speed": 1.0,
            "reverse": False,
            "volume": 1.0,
            "earrape": 0.0,
        }
        with patch("corru_web.timeline.parse_base_clip", side_effect=lambda *_a, **_kw: dict(base)):
            a_clip = parse_audio_clip("A1", 0, {"path": "/tmp/sample.mp4", "timeline_start": 0.5, "repeat": 30})
            self.assertEqual(a_clip["repeat"], 30)
            self.assertAlmostEqual(a_clip["effective_dur"], 1.5)
            a_clip_max = parse_audio_clip("A1", 1, {"path": "/tmp/sample.mp4", "repeat": 999})
            self.assertEqual(a_clip_max["repeat"], 250)

        v1_clip = _make_v1_clip()
        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [], [a_clip], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 2.0)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("aloop=loop=29:size=2147483647:start=0,asetpts=N/SR/TB[a1a_loop_0]", fc)
        self.assertIn("[a1a_loop_0]adelay=500|500[a1a_0]", fc)

    def test_v1_crash_clip_first_class_loop_filters(self) -> None:
        base = {
            "path": Path("/tmp/sample.mp4"),
            "width": 640,
            "height": 360,
            "dur": 5.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
            "in_sec": 1.0,
            "out_sec": 1.05,
            "seg_dur": 0.05,
            "speed": 1.0,
            "reverse": False,
            "volume": 1.0,
            "earrape": 0.0,
        }
        with patch("corru_web.timeline.parse_base_clip", side_effect=lambda *_a, **_kw: dict(base)):
            clip = parse_v1_clip(
                0,
                {
                    "path": "/tmp/sample.mp4",
                    "crash_dur": 1.5,
                    "crash_frag_ms": 25,
                    "crash_mode": "both",
                },
            )
            self.assertAlmostEqual(clip["crash_dur"], 1.5)
            self.assertAlmostEqual(clip["crash_frag_ms"], 25.0)
            self.assertEqual(clip["crash_mode"], "both")
            self.assertAlmostEqual(clip["effective_dur"], 1.5)

        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [clip], [], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 1.5)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("trim=end_frame=1,setpts=PTS-STARTPTS,loop=loop=44:size=1:start=0,trim=duration=1.500000", fc)
        self.assertIn("atrim=0:0.025000,asetpts=PTS-STARTPTS,aloop=loop=59", fc)

    def test_a1_crash_clip_first_class_and_adelay(self) -> None:
        base = {
            "path": Path("/tmp/sample.mp4"),
            "width": 640,
            "height": 360,
            "dur": 5.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
            "in_sec": 0.5,
            "out_sec": 0.55,
            "seg_dur": 0.05,
            "speed": 1.0,
            "reverse": False,
            "volume": 1.0,
            "earrape": 0.0,
        }
        with patch("corru_web.timeline.parse_base_clip", side_effect=lambda *_a, **_kw: dict(base)):
            a_clip = parse_audio_clip(
                "A1",
                0,
                {
                    "path": "/tmp/sample.mp4",
                    "timeline_start": 2.0,
                    "crash_dur": 1.5,
                    "crash_frag_ms": 25,
                    "crash_mode": "audio",
                },
            )
            self.assertAlmostEqual(a_clip["crash_dur"], 1.5)
            self.assertAlmostEqual(a_clip["crash_frag_ms"], 25.0)
            self.assertEqual(a_clip["crash_mode"], "audio")
            self.assertAlmostEqual(a_clip["effective_dur"], 1.5)

        v1_clip = _make_v1_clip()
        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [], [a_clip], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 3.5)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("aloop=loop=59:size=2147483647:start=0,atrim=0:1.500000,asetpts=N/SR/TB,adelay=2000|2000[a1a_0]", fc)

    def test_crash_frag_ms_accepts_2ms(self) -> None:
        base = {
            "path": Path("/tmp/sample.mp4"),
            "width": 640,
            "height": 360,
            "dur": 5.0,
            "has_video": True,
            "has_audio": True,
            "fps": 30.0,
            "pix_fmt": "yuv420p",
            "in_sec": 0.5,
            "out_sec": 0.55,
            "seg_dur": 0.05,
            "speed": 1.0,
            "reverse": False,
            "volume": 1.0,
            "earrape": 0.0,
        }
        with patch("corru_web.timeline.parse_base_clip", side_effect=lambda *_a, **_kw: dict(base)):
            clip = parse_v1_clip(
                0,
                {
                    "path": "/tmp/sample.mp4",
                    "crash_dur": 1.5,
                    "crash_frag_ms": 2.0,
                    "crash_mode": "both",
                },
            )
            self.assertAlmostEqual(clip["crash_frag_ms"], 2.0)

        cmd, _, _, err = build_nle_ffmpeg_command(
            [clip], [], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("duration=0.002000", fc)
        self.assertIn("atrim=0:0.002000,asetpts=PTS-STARTPTS,aloop=loop=749", fc)

    def test_v1_image_clip_parse_and_build_command(self) -> None:
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            img_path = Path(tmp.name)
            details = {
                "width": 1280,
                "height": 720,
                "dur": 0.0,
                "has_video": True,
                "has_audio": False,
                "is_image": True,
                "fps": 25.0,
                "pix_fmt": "rgba",
            }
            with (
                patch("corru_web.timeline.resolve_sample_path", return_value=img_path),
                patch("corru_web.timeline.extract_media_details", return_value=details),
            ):
                v1_clip = parse_v1_clip(0, {"path": tmp.name, "out_sec": 4.5})

        self.assertTrue(v1_clip["is_image"])
        self.assertFalse(v1_clip["has_audio"])
        self.assertAlmostEqual(v1_clip["in_sec"], 0.0)
        self.assertAlmostEqual(v1_clip["out_sec"], 4.5)
        self.assertAlmostEqual(v1_clip["effective_dur"], 4.5)
        self.assertFalse(is_nle_fast_path([v1_clip], [], []))

        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 4.5)
        cmd_str = " ".join(cmd)
        self.assertIn(f"-loop 1 -framerate 30 -t 4.500000 -i {tmp.name}", cmd_str)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("trim=0:4.500000,setpts=PTS-STARTPTS", fc)
        self.assertIn("anullsrc=r=48000:cl=stereo:d=4.500000", fc)

    def test_v2_image_clip_parse_and_build_command(self) -> None:
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            img_path = Path(tmp.name)
            details = {
                "width": 800,
                "height": 600,
                "dur": 0.0,
                "has_video": True,
                "has_audio": False,
                "is_image": True,
                "fps": 25.0,
                "pix_fmt": "rgba",
            }
            with (
                patch("corru_web.timeline.resolve_sample_path", return_value=img_path),
                patch("corru_web.timeline.extract_media_details", return_value=details),
            ):
                v2_clip = parse_v2_clip(
                    0,
                    {
                        "path": tmp.name,
                        "timeline_start": 0.5,
                        "out_sec": 2.5,
                        "blend": "normal",
                        "opacity": 1.0,
                        "scale": 0.5,
                        "x": 0.25,
                        "y": 0.75,
                    },
                )

        self.assertTrue(v2_clip["is_image"])
        self.assertFalse(v2_clip["has_audio"])
        self.assertAlmostEqual(v2_clip["effective_dur"], 2.5)

        v1_clip = _make_v1_clip()
        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [v2_clip], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 3.0)
        cmd_str = " ".join(cmd)
        self.assertIn(f"-loop 1 -framerate 30 -t 2.500000 -i {tmp.name}", cmd_str)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("overlay=x=(W-w)*0.2500:y=(H-h)*0.7500", fc)

    def test_corru_active_cfg_end_tolerance_and_serialize_precision(self) -> None:
        seg_spec = serialize_segments(
            [{"start": 0.0, "end": 10.333333, "mode": "custom", "hooks": {"chroma_shift": 0.5}}],
            {},
        )
        self.assertEqual(seg_spec, "0-10.333333:chroma_shift=0.5")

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
            "audio_volume", "audio_pan", "audio_reverb", "audio_delay",
            "audio_lowpass", "audio_highpass", "audio_bass", "audio_treble",
            "audio_compressor", "audio_chorus", "audio_tremolo",
            "video_brightness", "video_contrast", "video_saturation",
            "video_blur", "video_grayscale",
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

        prev_segs = os.environ.get("CORRU_SEGMENTS")
        prev_chroma = os.environ.get("CORRU_CHROMA_SHIFT")
        try:
            os.environ["CORRU_CHROMA_SHIFT"] = "0.0"
            os.environ["CORRU_SEGMENTS"] = "0-1.5:chroma_shift=0.2~0.8"
            lib.corru_init_config()

            cfg_end_tol = lib.corru_active_cfg(1.51).contents
            self.assertAlmostEqual(cfg_end_tol.chroma_shift, 0.8)

            cfg_past_tol = lib.corru_active_cfg(1.53).contents
            self.assertAlmostEqual(cfg_past_tol.chroma_shift, 0.0)
        finally:
            if prev_segs is None:
                os.environ.pop("CORRU_SEGMENTS", None)
            else:
                os.environ["CORRU_SEGMENTS"] = prev_segs
            if prev_chroma is None:
                os.environ.pop("CORRU_CHROMA_SHIFT", None)
            else:
                os.environ["CORRU_CHROMA_SHIFT"] = prev_chroma

    def test_v2_overlay_to_end_pads_and_extends_enable(self) -> None:
        v1_clip = _make_v1_clip()
        v2_clip = {
            "path": Path("/tmp/v2_end.mp4"),
            "width": 640,
            "height": 360,
            "fps": 30.0,
            "in_sec": 0.0,
            "out_sec": 2.0,
            "effective_dur": 2.0,
            "timeline_start": 1.0,
            "speed": 1.0,
            "reverse": False,
            "flip_h": False,
            "flip_v": False,
            "has_video": True,
            "has_audio": False,
            "mute": False,
            "volume": 1.0,
            "is_image": False,
            "blend": "normal",
            "opacity": 1.0,
            "scale": 1.0,
            "x": 0.5,
            "y": 0.5,
            "keyframes": [],
        }
        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [v2_clip], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 3.0)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("tpad=stop_mode=clone:stop_duration=2.050000,trim=duration=2.050000", fc)
        self.assertIn("setpts=N/(30*TB)+1.000000/TB", fc)
        self.assertIn("enable='between(t,1.000000,3.050000)'", fc)

    def test_v2_overlay_snapped_to_raw_v1_end_extends_past_snapped_v1_dur(self) -> None:
        v1_clip = _make_v1_clip()
        v1_clip.update(
            {
                "out_sec": 0.25,
                "seg_dur": 0.25,
                "pingpong": True,
                "repeat": 2,
                "effective_dur": (8.0 / 30.0) * 4.0,
            }
        )
        v2_clip = {
            "path": Path("/tmp/v2_snap.mp4"),
            "width": 640,
            "height": 360,
            "fps": 30.0,
            "in_sec": 0.0,
            "out_sec": 1.0,
            "effective_dur": 1.0,
            "timeline_start": 0.0,
            "speed": 1.0,
            "reverse": False,
            "flip_h": False,
            "flip_v": False,
            "has_video": True,
            "has_audio": False,
            "mute": False,
            "volume": 1.0,
            "is_image": False,
            "blend": "normal",
            "opacity": 1.0,
            "scale": 1.0,
            "x": 0.5,
            "y": 0.5,
            "keyframes": [],
        }
        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [v2_clip], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, (8.0 / 30.0) * 4.0)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("tpad=stop_mode=clone:stop_duration=1.116667,trim=duration=1.116667", fc)
        self.assertIn("enable='between(t,0.000000,1.116667)'", fc)

    def test_v1_tail_padding_uses_concat_instead_of_tpad_add(self) -> None:
        v1_clip = _make_v1_clip()
        v2_clip = {
            "path": Path("/tmp/v2_tail.mp4"),
            "width": 640,
            "height": 360,
            "fps": 30.0,
            "in_sec": 0.0,
            "out_sec": 2.0,
            "effective_dur": 2.0,
            "timeline_start": 2.0,
            "speed": 1.0,
            "reverse": False,
            "flip_h": False,
            "flip_v": False,
            "has_video": True,
            "has_audio": False,
            "mute": False,
            "volume": 1.0,
            "is_image": False,
            "blend": "difference",
            "opacity": 0.8,
            "scale": 1.0,
            "x": 0.5,
            "y": 0.5,
            "keyframes": [],
        }
        cmd, _, total_dur, err = build_nle_ffmpeg_command(
            [v1_clip], [v2_clip], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 4.0)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertNotIn("tpad=stop_mode=add", fc)
        self.assertIn("fps=30,format=yuv420p,setsar=1[v1_tail_pre]", fc)
        self.assertIn(
            "color=c=black:s=640x360:r=30:d=2.000000,format=yuv420p,setsar=1[v1_tail_pad]",
            fc,
        )
        self.assertIn(
            "[v1_tail_pre][v1_tail_pad]concat=n=2:v=1:a=0,setpts=N/(30*TB)[v_base]",
            fc,
        )

    def test_parse_crop_fields_defaults_clamping_and_errors(self) -> None:
        self.assertEqual(
            parse_crop_fields("V1 clip 0", {}),
            {"crop_l": 0.0, "crop_r": 0.0, "crop_t": 0.0, "crop_b": 0.0},
        )
        self.assertEqual(
            parse_crop_fields("V1 clip 0", {"crop_l": -0.2, "crop_r": 1.5, "crop_t": 0.123456}),
            {"crop_l": 0.0, "crop_r": 0.92, "crop_t": 0.1235, "crop_b": 0.0},
        )
        capped = parse_crop_fields(
            "V1 clip 0", {"crop_l": 0.6, "crop_r": 0.6, "crop_t": 0.5, "crop_b": 0.6}
        )
        self.assertAlmostEqual(capped["crop_l"], 0.46)
        self.assertAlmostEqual(capped["crop_r"], 0.46)
        self.assertLessEqual(capped["crop_l"] + capped["crop_r"], 0.92)
        self.assertAlmostEqual(capped["crop_t"], 0.4182)
        self.assertAlmostEqual(capped["crop_b"], 0.5018)
        self.assertLessEqual(capped["crop_t"] + capped["crop_b"], 0.92)

        with self.assertRaises(ValueError):
            parse_crop_fields("V1 clip 0", {"crop_l": "bad"})
        with self.assertRaises(ValueError):
            parse_crop_fields("V1 clip 0", {"crop_t": float("nan")})

    def test_has_crop_and_build_crop_filter(self) -> None:
        self.assertFalse(has_crop({}))
        self.assertFalse(has_crop({"crop_l": 0.0005}))
        self.assertIsNone(build_crop_filter({"crop_l": 0.0005}))

        clip = {"crop_l": 0.1, "crop_r": 0.2, "crop_t": 0.05, "crop_b": 0.15}
        self.assertTrue(has_crop(clip))
        self.assertEqual(
            build_crop_filter(clip),
            r"crop=w=max(2\,trunc(iw*(1-0.1000-0.2000)/2)*2)"
            r":h=max(2\,trunc(ih*(1-0.0500-0.1500)/2)*2)"
            r":x=trunc(iw*0.1000/2)*2"
            r":y=trunc(ih*0.0500/2)*2",
        )

    def test_crop_disables_fast_path_and_emits_filters_for_v1_and_v2(self) -> None:
        uncropped = _make_v1_clip()
        self.assertTrue(is_nle_fast_path([uncropped], [], []))
        cmd_clean, _, _, err = build_nle_ffmpeg_command(
            [uncropped], [], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        fc_clean = cmd_clean[cmd_clean.index("-filter_complex") + 1]
        self.assertNotIn("crop=", fc_clean)

        base = {
            "path": Path("/tmp/sample.mp4"),
            "width": 640,
            "height": 360,
            "dur": 2.0,
            "is_image": False,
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
            "earrape": 0.0,
        }
        with patch("corru_web.timeline.parse_base_clip", side_effect=lambda *_a, **_kw: dict(base)):
            v1_cropped = parse_v1_clip(
                0,
                {
                    "path": "/tmp/sample.mp4",
                    "crop_l": 0.1,
                    "crop_r": 0.1,
                    "crop_t": 0.05,
                    "crop_b": 0.05,
                    "flip_h": True,
                },
            )
            v2_cropped = parse_v2_clip(
                0,
                {
                    "path": "/tmp/v2.mp4",
                    "crop_l": 0.2,
                    "crop_r": 0.0,
                    "crop_t": 0.0,
                    "crop_b": 0.2,
                    "flip_v": True,
                    "scale": 1.0,
                },
            )

        self.assertFalse(is_nle_fast_path([v1_cropped], [], []))
        cmd, _, _, err = build_nle_ffmpeg_command(
            [v1_cropped], [v2_cropped], [], [], [], nut_pipe=True
        )
        self.assertIsNone(err)
        fc = cmd[cmd.index("-filter_complex") + 1]

        expected_v1_crop = build_crop_filter(v1_cropped)
        expected_v2_crop = build_crop_filter(v2_cropped)
        assert expected_v1_crop is not None and expected_v2_crop is not None

        v1_part = fc.split(";")[0]
        self.assertIn(expected_v1_crop, v1_part)
        self.assertLess(v1_part.index(expected_v1_crop), v1_part.index("scale=512:324:force_original_aspect_ratio=decrease,pad=512:324:(ow-iw)/2:(oh-ih)/2"))
        self.assertLess(v1_part.index(expected_v1_crop), v1_part.index("hflip"))

        v2_part = next(p for p in fc.split(";") if p.startswith("[1:v]"))
        self.assertIn(expected_v2_crop, v2_part)
        self.assertLess(v2_part.index(expected_v2_crop), v2_part.index("scale=512:"))
        self.assertLess(v2_part.index(expected_v2_crop), v2_part.index("vflip"))

    def test_crop_first_v1_sets_output_canvas_dimensions(self) -> None:
        clip = _make_v1_clip()
        clip["width"] = 720
        clip["height"] = 1280
        clip["crop_l"] = 0.0
        clip["crop_r"] = 0.0
        clip["crop_t"] = 0.35
        clip["crop_b"] = 0.35

        cmd, _, _, err = build_nle_ffmpeg_command([clip], [], [], [], [], nut_pipe=True)
        self.assertIsNone(err)
        fc = cmd[cmd.index("-filter_complex") + 1]
        v1_part = fc.split(";")[0]
        self.assertIn("crop=", v1_part)
        self.assertIn(
            "scale=720:384:force_original_aspect_ratio=decrease,pad=720:384:(ow-iw)/2:(oh-ih)/2",
            v1_part,
        )
        self.assertNotIn("720:1280", fc)

    def test_extend_trailing_segments_does_not_stretch_mid_timeline_fx_over_trailing_audio(self) -> None:
        raw_segments = [
            {"start": 2.2, "end": 2.8, "mode": "custom", "hooks": {"audio_crush": 0.8}},
            {"start": 1.5, "end": 2.2, "mode": "custom", "hooks": {"chroma_shift": 0.5}},
        ]
        kfs = [{"t": 0.5, "hooks": {"luma_quant": 0.2}}]
        raw_fx_tracks = [
            {"id": "fx1", "segments": list(raw_segments), "keyframes": kfs},
        ]
        ext_segs, ext_tracks, seg_total_dur = extend_trailing_segments(
            raw_segments, raw_fx_tracks, expected_duration=4.2
        )
        self.assertAlmostEqual(ext_segs[0]["end"], 2.8)
        self.assertAlmostEqual(ext_segs[1]["end"], 2.2)
        self.assertAlmostEqual(ext_tracks[0]["segments"][0]["end"], 2.8)
        self.assertAlmostEqual(ext_tracks[0]["segments"][1]["end"], 2.2)
        self.assertEqual(ext_tracks[0]["keyframes"], kfs)
        self.assertAlmostEqual(seg_total_dur, 4.25)

    def test_extend_trailing_segments_extends_actual_end_segment(self) -> None:
        raw_segments = [
            {"start": 3.5, "end": 4.18, "mode": "custom", "hooks": {"chroma_shift": 0.6}},
        ]
        raw_fx_tracks = [
            {"id": "fx1", "segments": list(raw_segments), "keyframes": []},
        ]
        ext_segs, ext_tracks, seg_total_dur = extend_trailing_segments(
            raw_segments, raw_fx_tracks, expected_duration=4.2
        )
        self.assertAlmostEqual(ext_segs[0]["end"], 4.25)
        self.assertAlmostEqual(ext_tracks[0]["segments"][0]["end"], 4.25)
        self.assertAlmostEqual(seg_total_dur, 4.25)

        # When expected_duration <= 0, return inputs unchanged
        unchanged_segs, unchanged_tracks, unchanged_dur = extend_trailing_segments(
            raw_segments, raw_fx_tracks, expected_duration=0.0
        )
        self.assertIs(unchanged_segs, raw_segments)
        self.assertIs(unchanged_tracks, raw_fx_tracks)
        self.assertEqual(unchanged_dur, 0.0)

    def test_v2_third_image_after_v1_end_with_difference_blend_has_valid_filtergraph(self) -> None:
        def _cropped_v1(path: str, dur: float) -> dict:
            c = _make_v1_clip(path)
            c.update({
                "width": 640,
                "height": 480,
                "dur": dur,
                "in_sec": 0.0,
                "out_sec": dur,
                "seg_dur": dur,
                "effective_dur": dur,
                "crop_l": 0.1,
                "crop_r": 0.1,
                "crop_t": 0.0,
                "crop_b": 0.0,
            })
            return c

        v1 = [
            _cropped_v1("/tmp/v1_0.mp4", 0.7),
            _cropped_v1("/tmp/v1_1.mp4", 0.8),
            _cropped_v1("/tmp/v1_2.mp4", 0.7),
        ]

        def _img_v2(path: str, start: float, dur: float, blend: str, opacity: float) -> dict:
            return {
                "path": Path(path),
                "width": 512,
                "height": 384,
                "dur": dur,
                "has_video": True,
                "has_audio": False,
                "is_image": True,
                "fps": 30.0,
                "pix_fmt": "rgba",
                "in_sec": 0.0,
                "out_sec": dur,
                "seg_dur": dur,
                "speed": 1.0,
                "reverse": False,
                "volume": 1.0,
                "timeline_start": start,
                "repeat": 1,
                "pingpong": False,
                "flip_h": False,
                "flip_v": False,
                "mute": True,
                "effective_dur": dur,
                "scale": 1.0,
                "blend": blend,
                "opacity": opacity,
                "x": 0.5,
                "y": 0.5,
            }

        v2 = [
            _img_v2("/tmp/img1.png", 0.2, 0.5, "normal", 1.0),
            _img_v2("/tmp/img2.png", 1.0, 0.6, "normal", 1.0),
            _img_v2("/tmp/img3.jpg", 2.3, 0.4, "difference", 0.8),
        ]
        a1 = [{
            "path": Path("/tmp/Lord_Verity.flac"),
            "width": 0,
            "height": 0,
            "dur": 4.2,
            "has_video": False,
            "has_audio": True,
            "fps": 0.0,
            "pix_fmt": "",
            "in_sec": 0.0,
            "out_sec": 4.2,
            "seg_dur": 4.2,
            "speed": 1.0,
            "reverse": False,
            "volume": 1.0,
            "timeline_start": 0.0,
            "repeat": 1,
            "pingpong": False,
            "flip_h": False,
            "flip_v": False,
            "mute": False,
            "effective_dur": 4.2,
        }]

        cmd, _, total_dur, err = build_nle_ffmpeg_command(v1, v2, a1, [], [], nut_pipe=True)
        self.assertIsNone(err)
        self.assertAlmostEqual(total_dur, 4.2, places=2)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("v1_tail_pad", fc)
        self.assertIn("blend=all_mode=difference:all_opacity=0.8000", fc)
        self.assertIn("between(t,2.300000,", fc)
        self.assertIn("[v_after_v2_2]", fc)

    def test_serialize_segments_turns_off_audio_crush_after_segment_end(self) -> None:
        raw_segments = [
            {"start": 2.2, "end": 2.8, "mode": "custom", "hooks": {"audio_crush": 0.8}},
        ]
        ext_segs, ext_tracks, seg_total_dur = extend_trailing_segments(
            raw_segments, None, expected_duration=4.2
        )
        spec = serialize_segments(ext_segs, {}, total_dur=seg_total_dur, fx_tracks=ext_tracks)
        self.assertIn("2.2-2.8:", spec)
        self.assertIn("audio_crush=0.8", spec)
        self.assertNotIn("4.25", spec)

    def test_extract_media_details_rotation_and_sar(self) -> None:
        cases = [
            (
                {
                    "streams": [
                        {
                            "codec_type": "video",
                            "width": 1280,
                            "height": 720,
                            "r_frame_rate": "30/1",
                            "pix_fmt": "yuv420p",
                            "side_data_list": [{"rotation": -90}],
                        }
                    ],
                    "format": {"duration": "2.0"},
                },
                (720, 1280),
            ),
            (
                {
                    "streams": [
                        {
                            "codec_type": "video",
                            "width": 1280,
                            "height": 720,
                            "r_frame_rate": "30/1",
                            "pix_fmt": "yuv420p",
                            "tags": {"rotate": "90"},
                        }
                    ],
                    "format": {"duration": "2.0"},
                },
                (720, 1280),
            ),
            (
                {
                    "streams": [
                        {
                            "codec_type": "video",
                            "width": 720,
                            "height": 480,
                            "sample_aspect_ratio": "4:3",
                            "r_frame_rate": "30/1",
                            "pix_fmt": "yuv420p",
                        }
                    ],
                    "format": {"duration": "2.0"},
                },
                (960, 480),
            ),
        ]
        for probe_payload, expected_dims in cases:
            with patch("corru_web.media.probe_media", return_value=probe_payload):
                details = extract_media_details(Path("/tmp/test_clip.mp4"))
                self.assertEqual((details["width"], details["height"]), expected_dims)

    def test_v2_blend_converts_b_sub_to_rgb24_before_crop_and_emits_setsar1(self) -> None:
        v1 = [_make_v1_clip("/tmp/v1.mp4")]
        v2 = [
            {
                "path": Path("/tmp/v2.mp4"),
                "width": 640,
                "height": 360,
                "dur": 2.0,
                "has_video": True,
                "has_audio": False,
                "is_image": False,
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
                "mute": True,
                "effective_dur": 2.0,
                "scale": 1.0,
                "blend": "difference",
                "opacity": 0.8,
                "x": 0.5,
                "y": 0.5,
            }
        ]
        cmd, _, _, err = build_nle_ffmpeg_command(v1, v2, [], [], [], nut_pipe=True)
        self.assertIsNone(err)
        fc = cmd[cmd.index("-filter_complex") + 1]
        self.assertIn("[b_sub_0]format=rgb24,crop=w=", fc)
        self.assertNotIn("[b_sub_0]crop=w=", fc)
        v2_part = next(p for p in fc.split(";") if "[v2_0]" in p)
        self.assertIn("setsar=1", v2_part)


if __name__ == "__main__":
    unittest.main()
