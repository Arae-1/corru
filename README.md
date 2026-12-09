# corru

> **THIS IS VIBECODED SOFTWARE. ALL DIRECTION WAS CHOSEN BY ME BUT ALL IMPLEMENTATION WAS WRITTEN BY AI. IF YOU DO NOT LIKE THIS, DO NOT USE THIS SOFTWARE.**

`corru` is a web-based NLE and YTP/glitch video editor powered by FFmpeg, WebGL shaders, and binary/runtime corruption hooks.

> **Note:** `corru` is explicitly a video corruption and YTP tool. If you are looking for a regular web-based NLE, this is not the right software for you.

It combines two mechanisms:
- Binary table and instruction mutations in FFmpeg and x264 shared libraries (`tools/elf_lab.py`).
- Runtime hooks in `build/libcorru.so` loaded via `LD_PRELOAD`.

## Prerequisites

Install these tools on a Linux x86_64 system before building or running `corru`:
- `gcc`, `make`, and `pkg-config`
- `python3`
- `ffmpeg` and `ffprobe`
- `binutils` (`/usr/bin/objdump`, used by `text-nudge` ELF mutation indexing)
- FFmpeg development headers (`libavcodec`, `libswscale`, `libswresample`, `libavformat`, `libavutil`, resolved via `pkg-config` with `-I/usr/include/ffmpeg` fallback in `Makefile`)

See [BUILDING.md](BUILDING.md) for Fedora, Arch Linux, and Debian/Ubuntu package commands and custom FFmpeg header instructions.

## Setup

1. Build `build/libcorru.so` with `make`:

```bash
make
```

2. Copy the baseline FFmpeg binary and shared libraries into `work/baseline/` and `work/patched/`:

```bash
python3 tools/elf_lab.py copy-libs
```

The `./corru run` command runs both setup steps automatically when `work/baseline/ffmpeg` or `build/libcorru.so` is absent.

## Subcommands

### `list`

List all presets, descriptions, ELF settings, and hook settings:

```bash
./corru list
```

### `scan`

Scan `.rodata` sections in `work/baseline/` for codec tables and math constants:

```bash
./corru scan
```

### `reset`

Restore all files in `work/patched/` from `work/baseline/`:

```bash
./corru reset
```

### `run`

Run FFmpeg with a preset or custom options:

```bash
./corru run --preset subtle-rot -- -i input.mp4 -c:v libx264 -c:a aac output.mp4
```

Pass `--` before all FFmpeg arguments.

Available options for `run`:
- `--preset <name>`: Load a preset from `presets/presets.json`.
- `--seed <int>`: Set the random seed for ELF mutations and runtime hooks (default: `42`).
- `--intensity <float>`: Set `CORRU_INTENSITY` between `0.0` and `4.0`.
- `--elf-mode <mode>`: Set the ELF mutation mode (`quant-skew`, `zigzag-swap`, `rodata-nudge`, `float-drift`, `raw-rodata`, `text-nudge`, `simd-warp`, `all`, or a comma-separated list).
- `--elf-intensity <float>`: Set the ELF mutation intensity between `0.0` and `1.0`.
- `--elf-libs <libs>`: Comma-separated target libraries for ELF mutations.
- `--no-elf`: Disable ELF table mutations.
- `--no-hooks`: Disable runtime hooks.
- `--segments <str>`: Set a time-segment schedule for `CORRU_SEGMENTS`.
- `--mosh-cut <float>`: Set a single A-to-B datamosh cut timestamp in seconds (`CORRU_MOSH_CUT`).
- `--mosh-cuts <str>`: Set a multi-cut datamosh schedule `'t1:bloom1,t2:bloom2,...'` (`CORRU_MOSH_CUTS`).
- `--work-dir <dir>`: Use an isolated patched binary/library directory (default: `work/patched`).
- `--verbose`: Print the resolved configuration and enable `CORRU_VERBOSE`.
- `--hook-chroma-shift <float>`: Override `CORRU_CHROMA_SHIFT`.
- `--hook-luma-quant <float>`: Override `CORRU_LUMA_QUANT`.
- `--hook-color-matrix <float>`: Override `CORRU_COLOR_MATRIX`.
- `--hook-slice-jitter <float>`: Override `CORRU_SLICE_JITTER`.
- `--hook-temporal-echo <float>`: Override `CORRU_TEMPORAL_ECHO`.
- `--hook-bitplane-rot <float>`: Override `CORRU_BITPLANE_ROT`.
- `--hook-block-scramble <float>`: Override `CORRU_BLOCK_SCRAMBLE`.
- `--hook-scanline-tear <float>`: Override `CORRU_SCANLINE_TEAR`.
- `--hook-frame-chaos <float>`: Override `CORRU_FRAME_CHAOS`.
- `--hook-header-pts <float>`: Override `CORRU_HEADER_PTS`.
- `--hook-header-meta <float>`: Override `CORRU_HEADER_META`.
- `--hook-audio-drift <float>`: Override `CORRU_AUDIO_DRIFT`.
- `--hook-audio-crush <float>`: Override `CORRU_AUDIO_CRUSH`.
- `--hook-audio-stutter <float>`: Override `CORRU_AUDIO_STUTTER`.
- `--hook-audio-feedback <float>`: Override `CORRU_AUDIO_FEEDBACK`.
- `--hook-audio-fold <float>`: Override `CORRU_AUDIO_FOLD`.
- `--hook-audio-stereo <float>`: Override `CORRU_AUDIO_STEREO`.
- `--hook-audio-pitch <float>`: Override `CORRU_AUDIO_PITCH`.
- `--hook-packet-nibble <float>`: Override `CORRU_PACKET_NIBBLE`.
- `--hook-chroma-swap <float>`: Override `CORRU_CHROMA_SWAP`.
- `--hook-feedback-trail <float>`: Override `CORRU_FEEDBACK_TRAIL`.
- `--hook-edge-ring <float>`: Override `CORRU_EDGE_RING`.
- `--hook-pixel-melt <float>`: Override `CORRU_PIXEL_MELT`.
- `--hook-interlace-hell <float>`: Override `CORRU_INTERLACE_HELL`.
- `--hook-audio-robot <float>`: Override `CORRU_AUDIO_ROBOT`.
- `--hook-audio-reverse <float>`: Override `CORRU_AUDIO_REVERSE`.
- `--hook-audio-clip <float>`: Override `CORRU_AUDIO_CLIP`.
- `--hook-demux-rot <float>`: Override `CORRU_DEMUX_ROT`.
- `--hook-decode-skip <float>`: Override `CORRU_DECODE_SKIP`.
- `--hook-nal-smash <float>`: Override `CORRU_NAL_SMASH`.
- `--hook-ref-desync <float>`: Override `CORRU_REF_DESYNC`.
- `--hook-bitstream-chop <float>`: Override `CORRU_BITSTREAM_CHOP`.
- `--hook-mem-poison <float>`: Override `CORRU_MEM_POISON`.
- `--hook-datamosh <float>`: Override `CORRU_DATAMOSH`.

#### Time-Segment Schedules (`--segments`)

Use `--segments` to apply different hook settings across time ranges in seconds:

```bash
./corru run --segments "0-1.5:none;1.5-3.0:preset=bitstream-rot" -- -i input.mp4 -c:v libx264 -c:a aac output.mp4
```

Separate segments with `;`, formatted as `<start>-<end>:<spec>`.
Set `<spec>` to `none`, `preset=<name>`, or comma-separated `key=val` pairs.
`corru` expands `preset=<name>` into `key=val` pairs before running FFmpeg.

#### Datamosh Cuts (`--mosh-cut` and `--mosh-cuts`)

Use `--mosh-cut` with `--hook-datamosh` to bloom Clip A motion vectors into Clip B at a scene cut.
Concatenate Clip A and Clip B into one input file with `ffmpeg`, then pass the duration of Clip A in seconds to `--mosh-cut`:

```bash
./corru run --mosh-cut 3.0 --hook-datamosh 0.85 -- -i concat_ab.mp4 -c:v libx264 -c:a aac output.mp4
```

For multiple cuts with individual bloom strengths, pass `--mosh-cuts "3.0:0.85,6.5:0.60"`.

### `demo`

Generate a 3-second test video, transcode 3 presets, verify containers with `ffprobe`, and measure PSNR, SSIM, and audio PCM difference against a clean transcode:

```bash
./corru demo
```

### `ui`

Start the local HTTP server for the Web UI:

```bash
./corru ui --host 127.0.0.1 --port 8765
```

Available options for `ui`:
- `--host <address>`: Set the bind IP address (default: `127.0.0.1`).
- `--port <int>`: Set the bind TCP port (default: `8765`).

Open `http://127.0.0.1:8765` in a browser to use the interface.
Click `Randomize` to set random hook sliders, ELF modes, ELF intensity, and seed values.
Toggle `Live FX` in the transport bar to preview spatial and pixel hooks in real time on the WebGL canvas.

#### Media Bin and Audio Uploads

Click `+ Upload` to upload video or audio files into `samples/uploads/`.
Supported formats include `.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, and `.opus`.
Audio files display a `♪` badge in the Media Bin.

#### 6-Track NLE Timeline

- `V2`: Overlay video clips with blend mode (`normal`, `difference`, `screen`, `multiply`, `addition`, `overlay`, `exclusion`), opacity, scale, X/Y position, and transform keyframes (`Linear`, `Ease In`, `Ease Out`, `Hold`).
- `V1`: Sequential video clips with trim, speed, reverse, horizontal/vertical flip, repeat, ping-pong, and Auto-YTP Chop. Click a cut seam between two adjacent `V1` clips to toggle between a clean cut (`✂`) and a datamosh cut (`⚡`), and adjust `Bloom` (`0.00` to `1.00`).
- `A1` to `A3`: Three audio tracks with start offset, trim, speed, reverse, mute, and volume controls.
- `FX`: Non-overlapping runtime hook segments with fade-in/fade-out ramps, plus global `G-FX` keyframe automation across the sequence.
- Click a track header icon to mute track audio on `V2`, `V1`, and `A1` to `A3`, or to bypass `FX`.
- Use `-`, `+`, `Fit`, or `Ctrl+Wheel` / `Alt+Wheel` to zoom the timeline between `1.0×` and `10.0×`.

#### Server-Side Projects

Open the `Projects` tab or use the `File` menu to manage NLE projects:
- Enter a name and click `Save Current Project` to save the project JSON file to `projects/`.
- Click `Load` on a saved project to restore all tracks, hooks, ELF settings, codec, and seed.
- Click `Import .json` to load a project JSON file from disk.
- Click `Export` to download a project JSON file.
- Click `Delete` to remove a saved project from `projects/`.

## Testing

Build `build/libcorru.so` first, then run the unit test suite:

```bash
make
python3 -m unittest discover -s tests -v
```

## Presets

`presets/presets.json` defines 17 presets:
- `subtle-rot`: Combines light `quant-skew` and `float-drift` with mild `temporal_echo`, `chroma_shift`, `luma_quant`, `audio_drift`, and `audio_crush`.
- `chroma-bleed`: Combines `libswscale.so.9` `rodata-nudge` with `color_matrix`, `chroma_shift`, and light `audio_drift`.
- `quant-melt`: Combines `quant-skew` and `zigzag-swap` with `luma_quant`, `audio_crush`, and `packet_nibble`.
- `tape-ghost`: Combines `float-drift` with `temporal_echo`, `slice_jitter`, `chroma_shift`, and audio hooks.
- `codec-bruise`: Applies `all` ELF table mutations at `0.20` intensity with no runtime hooks.
- `audio-warp`: Combines `libswresample.so.6` `float-drift` with all 7 audio runtime hooks.
- `full-spectrum`: Combines `all` ELF table mutations at `0.25` intensity with 19 runtime hooks.
- `tape-chew`: Combines `libswresample.so.6` `float-drift` with heavy `audio_pitch`, `audio_stutter`, `audio_feedback`, `audio_fold`, `audio_stereo`, and light `temporal_echo` and `slice_jitter`.
- `vhs-tear`: Combines `rodata-nudge` with `scanline_tear`, `chroma_shift`, `temporal_echo`, `audio_pitch`, and `audio_drift`.
- `bit-rot`: Combines `quant-skew` and `zigzag-swap` with `bitplane_rot`, `block_scramble`, `luma_quant`, `audio_fold`, and `packet_nibble`.
- `header-crime`: Combines `float-drift` with `header_pts`, `header_meta`, `frame_chaos`, and `audio_stutter`.
- `datamosh`: Removes subsequent keyframes and duplicates P-frame motion vectors with `CORRU_DATAMOSH`.
- `datamosh-rot`: Combines `quant-skew` and `zigzag-swap` with `datamosh`, `demux_rot`, `decode_skip`, `frame_chaos`, `packet_nibble`, and `audio_stutter`.
- `acid-melt`: Combines `simd-warp` with `pixel_melt`, `feedback_trail`, `chroma_swap`, `edge_ring`, `audio_reverse`, and `audio_pitch`.
- `interlace-cursed`: Combines `rodata-nudge` with `interlace_hell`, `scanline_tear`, `block_scramble`, `audio_robot`, and `audio_clip`.
- `bitstream-rot`: Combines `quant-skew` and `zigzag-swap` with `nal_smash`, `ref_desync`, `bitstream_chop`, and `mem_poison`.
- `nuclear`: Combines `all` ELF table mutations at `0.35` intensity with all 34 runtime hooks.

## Environment Variables

`build/libcorru.so` reads these environment variables:
- `CORRU_SEED`: Integer seed for the runtime PRNG.
- `CORRU_INTENSITY`: Global multiplier from `0.0` to `4.0`.
- `CORRU_CHROMA_SHIFT`: Chroma plane shift strength from `0.0` to `2.0`.
- `CORRU_LUMA_QUANT`: Luma quantization bitcrush strength from `0.0` to `1.0`.
- `CORRU_COLOR_MATRIX`: YUV color matrix warp strength from `0.0` to `2.0`.
- `CORRU_SLICE_JITTER`: Horizontal slice jitter strength from `0.0` to `2.0`.
- `CORRU_TEMPORAL_ECHO`: Frame echo blend strength from `0.0` to `1.0`.
- `CORRU_BITPLANE_ROT`: Bitplane XOR and mask corruption strength from `0.0` to `1.0`.
- `CORRU_BLOCK_SCRAMBLE`: Macroblock swap strength from `0.0` to `1.0`.
- `CORRU_SCANLINE_TEAR`: Horizontal scanline wave and tear strength from `0.0` to `1.0`.
- `CORRU_FRAME_CHAOS`: Video frame freeze and skip strength from `0.0` to `1.0`.
- `CORRU_HEADER_PTS`: Packet and frame timestamp jitter strength from `0.0` to `1.0`.
- `CORRU_HEADER_META`: Frame color metadata, container metadata, and keyframe flag skew strength from `0.0` to `1.0`.
- `CORRU_AUDIO_DRIFT`: Audio sample drift strength from `0.0` to `2.0`.
- `CORRU_AUDIO_CRUSH`: Audio sample-hold and bit-depth crush strength from `0.0` to `1.0`.
- `CORRU_AUDIO_STUTTER`: Audio micro-buffer stutter, skip, and reverse-grain strength from `0.0` to `1.0`.
- `CORRU_AUDIO_FEEDBACK`: Audio comb-filter feedback delay strength from `0.0` to `1.0`.
- `CORRU_AUDIO_FOLD`: Audio wavefolder, asymmetric overdrive, and bit-XOR strength from `0.0` to `1.0`.
- `CORRU_AUDIO_STEREO`: Audio stereo phase wobble, cross-bleed, and delay skew strength from `0.0` to `1.0`.
- `CORRU_AUDIO_PITCH`: Audio varispeed pitch wobble strength from `0.0` to `1.0`.
- `CORRU_PACKET_NIBBLE`: Encoded packet nibble flip strength from `0.0` to `1.0`.
- `CORRU_CHROMA_SWAP`: Chroma plane swap, rotation, and luma bleed strength from `0.0` to `1.0`.
- `CORRU_FEEDBACK_TRAIL`: Nonlinear bright-pixel feedback persistence and smear strength from `0.0` to `1.0`.
- `CORRU_EDGE_RING`: 8x8 block boundary discontinuity and edge ringing strength from `0.0` to `1.0`.
- `CORRU_PIXEL_MELT`: Luma-driven pixel gravity drip strength from `0.0` to `1.0`.
- `CORRU_INTERLACE_HELL`: Alternating row temporal mixing and field jitter strength from `0.0` to `1.0`.
- `CORRU_AUDIO_ROBOT`: Periodic ring modulation and square-wave gating strength from `0.0` to `1.0`.
- `CORRU_AUDIO_REVERSE`: Intermittent reverse-tape burst and stereo ping-pong echo strength from `0.0` to `1.0`.
- `CORRU_AUDIO_CLIP`: Asymmetric clipping and sub-harmonic rectifier strength from `0.0` to `1.0`.
- `CORRU_DEMUX_ROT`: Incoming non-keyframe video packet payload corruption strength from `0.0` to `1.0`.
- `CORRU_DECODE_SKIP`: Decoded video frame slice shift and frame hold strength from `0.0` to `1.0`.
- `CORRU_NAL_SMASH`: Encoded NAL unit payload corruption strength from `0.0` to `1.0`.
- `CORRU_REF_DESYNC`: Reference frame and packet timestamp desync strength from `0.0` to `1.0`.
- `CORRU_BITSTREAM_CHOP`: Compressed bitstream packet truncation and bitflip strength from `0.0` to `1.0`.
- `CORRU_MEM_POISON`: Decoded frame buffer memory poison strength from `0.0` to `1.0`.
- `CORRU_DATAMOSH`: Keyframe removal and P-frame bloom strength from `0.0` to `1.0`.
- `CORRU_MOSH_CUT`: Timestamp in seconds for a single A-to-B datamosh cut bloom.
- `CORRU_MOSH_CUTS`: Multi-cut datamosh schedule formatted as `t1:bloom1,t2:bloom2,...`.
- `CORRU_SEGMENTS`: Time-segment schedule formatted as `<start>-<end>:<spec>` items separated by `;`.
- `CORRU_VERBOSE`: Set to `1` to print hook initialization details to `stderr`.

## License

`corru` is licensed under the GNU General Public License v3.0. See [LICENSE](LICENSE) for the full text.
