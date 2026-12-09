# corru

> **THIS IS VIBECODED SOFTWARE. ALL DIRECTION WAS CHOSEN BY ME BUT ALL IMPLEMENTATION WAS WRITTEN BY AI. IF YOU DO NOT LIKE THIS, DO NOT USE THIS SOFTWARE.**

`corru` is a web-based NLE and YTP/glitch video editor powered by FFmpeg, WebGL shaders, and binary/runtime corruption hooks.

> **Note:** `corru` is explicitly a video corruption and YTP tool. If you are looking for a regular web-based NLE, this is not the right software for you.

## Prerequisites & Quick Start

### Prerequisites

Install these tools on a Linux `x86_64` system before building or running `corru`:
- `gcc`, `make`, and `pkg-config`
- `python3`
- `ffmpeg` and `ffprobe`
- `binutils` (`/usr/bin/objdump`, used by `text-nudge` ELF mutation indexing)
- FFmpeg development headers (`libavcodec`, `libswscale`, `libswresample`, `libavformat`, `libavutil`, resolved via `pkg-config` with `-I/usr/include/ffmpeg` fallback in `Makefile`)

See [BUILDING.md](BUILDING.md) for Fedora, Arch Linux, and Debian/Ubuntu package commands and custom FFmpeg header instructions.

### Build & Launch the Web UI

1. Build `build/libcorru.so`:

```bash
make
```

2. Copy the baseline FFmpeg binary and shared libraries into `work/baseline/` and `work/patched/`:

```bash
python3 tools/elf_lab.py copy-libs
```

3. Start the local Web UI server:

```bash
./corru ui
```

Open `http://127.0.0.1:8765` in your browser.

`./corru ui` options:
- `--host <address>`: Bind IP address (default: `127.0.0.1`).
- `--port <int>`: Bind TCP port (default: `8765`).

---

## Web UI (Primary Interface)

The Web UI is the main workspace for assembling timelines, authoring YTP edits, previewing WebGL shaders, and driving ELF + `LD_PRELOAD` corruption renders.

### Media Bin & Projects

- **Media Import (`+ Upload`)**: Upload video (`.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`) and audio (`.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.opus`) into `samples/uploads/`. Audio assets display a `♪` badge. Drag assets directly onto timeline tracks or double-click to preview.
- **Projects & Autosave**: Automatic per-browser server autosave (`corru_sid` cookie) plus full server-side project management (`Projects` tab or `File` menu) to save, load, delete, import `.json`, and export `.json` sequences (preserving tracks, hooks, ELF settings, codec, and seed).
- **Themes & Keybinds**: Customize shortcuts in the Help/Keybinds editor, or open `View -> Custom CSS Theme...` to pick from 5 presets (`Default`, `OLED`, `Slate`, `Light`, `Phosphor`), set a custom accent color, edit live CSS, and import/export `.css` files.

### 6-Track NLE Timeline

- **`V2` (Overlay Video)**: Layer video clips with blend modes (`normal`, `difference`, `screen`, `multiply`, `addition`, `overlay`, `exclusion`), opacity, scale, X/Y position (draggable directly on the preview canvas), rotation, and transform keyframes (`Linear`, `Ease In`, `Ease Out`, `Hold`).
- **`V1` (Main Video)**: Sequential video clips with trim, speed, reverse, horizontal/vertical flip, repeat, ping-pong, and `Auto-YTP Chop`.
- **`A1`–`A3` (Audio Tracks)**: Three independent audio tracks with start offset, trim, speed, reverse, mute, and volume controls.
- **`FX` & `G-FX` (Keyframed FX)**: Non-overlapping `FX` segments for all 34 runtime hooks with Fade In/Out ramps (`+ FX` or `F`), paired with `G-FX` global keyframes (`K` to add/update, `Shift+K` to delete) supporting ramp envelopes and easing across the entire sequence.
- **Timeline Controls**: Cross-track drag between `V1`, `V2`, and `A1`–`A3`, magnetic snap (`N` to toggle, `Alt+drag` to bypass), zoom from `1.0×` to `10.0×` (`-`, `=`, `Fit`, or wheel), track header mute / `FX` bypass toggles, and right-click context menus on clips, seams, FX segments, keyframes, and empty track space.

### Datamosh Seam Cuts

Click any cut seam between two adjacent `V1` clips—or press `M`—to toggle between a clean cut (`✂`) and a datamosh cut (`⚡`), and dial in `Bloom` (`0.00` to `1.00`). During render, `corru` drops keyframes at those seam timestamps and blooms Clip A motion vectors into Clip B (equivalent to `--mosh-cuts` on the CLI).

### YTP Actions & YTP Keyframes (`kA` → `kB`)

Open the `YTP` dock tab (`4`) to chop and mangle clips around the playhead or between YTP Keyframe markers:
- **YTP Keyframes (`kA` → `kB`)**: Press `Y` to drop `kA`/`kB` markers (`Shift+Y` to delete, `Alt+[` / `Alt+]` to jump between markers) and toggle `Apply actions to kA -> kB`, or target a configurable snippet window (`0.05s` to `5.0s`) around the playhead.
- **11 Playhead Actions**: `Stutter ×3` (`T`), `Stutter ×4`, `Ping-Pong` (`P`), `Reverse`, `Earrape` (`E`), `0.5× Slow`, `2.0× Fast`, `Flip H`, `Mute`, `Split at Playhead` (`S`), and `Expand Repeats` (`Shift+E`, which materializes repeat/ping-pong metadata into individual editable clips).
- **Sentence-Mix & Auto-YTP Chop**: Slice and permute speech/beats with configurable `Reverse %`, `Stutter %`, and `Shuffle`, or run `Auto-YTP Chop` to split a `V1` clip into 5–7 randomized slices with varied speed, reverse, repeat, flip, and datamosh settings.

### Live WebGL FX & Preview

- **Live FX (`Shift+F`)**: Toggle `Live FX` in the transport bar to preview spatial and pixel hooks (such as `chroma_shift`, `luma_quant`, `color_matrix`, `slice_jitter`, `scanline_tear`, `bitplane_rot`, `block_scramble`, `pixel_melt`, `edge_ring`, `feedback_trail`, `chroma_swap`, and `interlace_hell`) in real time on the WebGL canvas.
- **Sync A/B**: Toggle the in-monitor split wipe to scrub between `SOURCE` and `OUTPUT` (`ArrowLeft`/`ArrowRight` or drag handle).

### ELF Mutations, Runtime Hooks & Export

- **Hooks & Presets (`2`)**: Load any of the 17 built-in presets, adjust all 34 runtime hook sliders, or hit `Randomize` / `Chaos` to scramble parameters and seed values.
- **ELF & Codec (`3`)**: Configure ELF binary mutations (`quant-skew`, `zigzag-swap`, `float-drift`, `rodata-nudge`, `raw-rodata`, `text-nudge`, `simd-warp`, `all`), mutation intensity (`0.0`–`1.0`), target libraries, seed, and output codec options.
- **Render & Output (`Ctrl+Enter`)**: Render via FFmpeg, play back the full-size result, inspect PSNR/SSIM metrics and the FFmpeg log, download the output, or run `Sanitize` for a clean second-pass H.264/AAC MP4 re-encode.

---

## How It Works (Under the Hood)

`corru` combines two complementary corruption layers:
1. **ELF Binary Mutations (`tools/elf_lab.py`)**: Patches `.rodata` lookup tables/constants (`quant-skew`, `zigzag-swap`, `float-drift`, `rodata-nudge`, `raw-rodata`) and `.text` instructions/SIMD operations (`text-nudge`, `simd-warp`) inside copied FFmpeg and x264 shared libraries in `work/patched/`, leaving system binaries untouched.
2. **Runtime DSP & Codec Hooks (`build/libcorru.so`)**: Loaded via `LD_PRELOAD` to intercept video frames, audio samples, timestamps, and compressed packets/NAL units in real time.

For multi-track Web UI renders, `corru` streams the NLE filtergraph through a single-pass `nut` pipe to avoid intermediate files, or falls back to a packet-hook pre-mux stage when `nut` piping is disabled.

---

## CLI (Advanced / Headless Usage)

You can also drive `corru` directly from the command line for scripted or headless workflows. Note that `./corru run` automatically runs `make` and `python3 tools/elf_lab.py copy-libs` if `build/libcorru.so` or `work/baseline/ffmpeg` is missing.

### `./corru run`

Run FFmpeg with a preset or custom options (pass `--` before all FFmpeg arguments):

```bash
./corru run --preset subtle-rot -- -i input.mp4 -c:v libx264 -c:a aac output.mp4
```

Key options:
- `--preset <name>`: Load a preset from `presets/presets.json`.
- `--seed <int>`: PRNG seed for ELF mutations and runtime hooks (default: `42`).
- `--intensity <float>`: Global `CORRU_INTENSITY` multiplier (`0.0` to `4.0`).
- `--elf-mode <mode>`: `quant-skew`, `zigzag-swap`, `rodata-nudge`, `float-drift`, `raw-rodata`, `text-nudge`, `simd-warp`, `all`, or a comma-separated list.
- `--elf-intensity <float>`: ELF mutation intensity (`0.0` to `1.0`).
- `--elf-libs <libs>`: Comma-separated target libraries for ELF mutations.
- `--no-elf` / `--no-hooks`: Disable ELF mutations or runtime hooks independently.
- `--segments <str>`: Time-segment schedule (`CORRU_SEGMENTS`), formatted as `<start>-<end>:<spec>` items separated by `;` (where `<spec>` is `none`, `preset=<name>`, or comma-separated `key=val` pairs):
  ```bash
  ./corru run --segments "0-1.5:none;1.5-3.0:preset=bitstream-rot" -- -i input.mp4 -c:v libx264 -c:a aac output.mp4
  ```
- `--mosh-cut <float>` / `--mosh-cuts <str>`: Single A-to-B datamosh cut timestamp in seconds (`CORRU_MOSH_CUT`) or multi-cut schedule `'t1:bloom1,t2:bloom2,...'` (`CORRU_MOSH_CUTS`):
  ```bash
  ./corru run --mosh-cuts "3.0:0.85,6.5:0.60" --hook-datamosh 0.85 -- -i concat_ab.mp4 -c:v libx264 -c:a aac output.mp4
  ```
- `--work-dir <dir>`: Isolated patched binary/library directory (default: `work/patched`).
- `--verbose`: Print resolved configuration and enable `CORRU_VERBOSE=1`.
- `--hook-<name> <float>`: Override any of the 34 runtime hooks (e.g., `--hook-chroma-shift`, `--hook-luma-quant`, `--hook-datamosh`, `--hook-audio-stutter`).

### Other Subcommands

- `./corru list`: List all presets, descriptions, ELF settings, and hook settings.
- `./corru scan`: Scan `.rodata` sections in `work/baseline/` for codec tables and math constants.
- `./corru reset`: Restore all files in `work/patched/` from `work/baseline/`.
- `./corru demo`: Generate a 3-second synthetic test video, transcode 3 presets, verify containers with `ffprobe`, and measure PSNR, SSIM, and audio PCM difference against a clean transcode.

---

## Presets

`presets/presets.json` defines 17 presets:

| Preset | Summary |
| --- | --- |
| `subtle-rot` | Light `quant-skew` + `float-drift` with mild `temporal_echo`, `chroma_shift`, `luma_quant`, `audio_drift`, `audio_crush`. |
| `chroma-bleed` | `libswscale.so.9` `rodata-nudge` with `color_matrix`, `chroma_shift`, and light `audio_drift`. |
| `quant-melt` | `quant-skew` + `zigzag-swap` with `luma_quant`, `audio_crush`, and `packet_nibble`. |
| `tape-ghost` | `float-drift` with `temporal_echo`, `slice_jitter`, `chroma_shift`, and audio hooks. |
| `codec-bruise` | `all` ELF table mutations at `0.20` intensity with no runtime hooks. |
| `audio-warp` | `libswresample.so.6` `float-drift` with all 7 core audio runtime hooks. |
| `full-spectrum` | `all` ELF table mutations at `0.25` intensity with 19 runtime hooks. |
| `tape-chew` | `libswresample.so.6` `float-drift` with heavy `audio_pitch`, `audio_stutter`, `audio_feedback`, `audio_fold`, `audio_stereo`, and light `temporal_echo` + `slice_jitter`. |
| `vhs-tear` | `rodata-nudge` with `scanline_tear`, `chroma_shift`, `temporal_echo`, `audio_pitch`, and `audio_drift`. |
| `bit-rot` | `quant-skew` + `zigzag-swap` with `bitplane_rot`, `block_scramble`, `luma_quant`, `audio_fold`, and `packet_nibble`. |
| `header-crime` | `float-drift` with `header_pts`, `header_meta`, `frame_chaos`, and `audio_stutter`. |
| `datamosh` | Removes subsequent keyframes and duplicates P-frame motion vectors with `CORRU_DATAMOSH`. |
| `datamosh-rot` | `quant-skew` + `zigzag-swap` with `datamosh`, `demux_rot`, `decode_skip`, `frame_chaos`, `packet_nibble`, and `audio_stutter`. |
| `acid-melt` | `simd-warp` with `pixel_melt`, `feedback_trail`, `chroma_swap`, `edge_ring`, `audio_reverse`, and `audio_pitch`. |
| `interlace-cursed` | `rodata-nudge` with `interlace_hell`, `scanline_tear`, `block_scramble`, `audio_robot`, and `audio_clip`. |
| `bitstream-rot` | `quant-skew` + `zigzag-swap` with `nal_smash`, `ref_desync`, `bitstream_chop`, and `mem_poison`. |
| `nuclear` | `all` ELF table mutations at `0.35` intensity with all 34 runtime hooks. |

---

## Runtime Hook Environment Variables

`build/libcorru.so` reads the following environment variables:

### Core Controls

- `CORRU_SEED`: Integer seed for the runtime PRNG.
- `CORRU_INTENSITY`: Global multiplier (`0.0` to `4.0`).
- `CORRU_MOSH_CUT`: Timestamp in seconds for a single A-to-B datamosh cut bloom.
- `CORRU_MOSH_CUTS`: Multi-cut datamosh schedule (`t1:bloom1,t2:bloom2,...`).
- `CORRU_SEGMENTS`: Time-segment schedule (`<start>-<end>:<spec>` items separated by `;`).
- `CORRU_VERBOSE`: Set to `1` to print hook initialization details to `stderr`.

### Video Hooks

- `CORRU_CHROMA_SHIFT`: Chroma plane shift strength (`0.0` to `2.0`).
- `CORRU_LUMA_QUANT`: Luma quantization bitcrush strength (`0.0` to `1.0`).
- `CORRU_COLOR_MATRIX`: YUV color matrix warp strength (`0.0` to `2.0`).
- `CORRU_SLICE_JITTER`: Horizontal slice jitter strength (`0.0` to `2.0`).
- `CORRU_TEMPORAL_ECHO`: Frame echo blend strength (`0.0` to `1.0`).
- `CORRU_BITPLANE_ROT`: Bitplane XOR and mask corruption strength (`0.0` to `1.0`).
- `CORRU_BLOCK_SCRAMBLE`: Macroblock swap strength (`0.0` to `1.0`).
- `CORRU_SCANLINE_TEAR`: Horizontal scanline wave and tear strength (`0.0` to `1.0`).
- `CORRU_FRAME_CHAOS`: Video frame freeze and skip strength (`0.0` to `1.0`).
- `CORRU_CHROMA_SWAP`: Chroma plane swap, rotation, and luma bleed strength (`0.0` to `1.0`).
- `CORRU_FEEDBACK_TRAIL`: Nonlinear bright-pixel feedback persistence and smear strength (`0.0` to `1.0`).
- `CORRU_EDGE_RING`: 8x8 block boundary discontinuity and edge ringing strength (`0.0` to `1.0`).
- `CORRU_PIXEL_MELT`: Luma-driven pixel gravity drip strength (`0.0` to `1.0`).
- `CORRU_INTERLACE_HELL`: Alternating row temporal mixing and field jitter strength (`0.0` to `1.0`).

### Audio Hooks

- `CORRU_AUDIO_DRIFT`: Audio sample drift strength (`0.0` to `2.0`).
- `CORRU_AUDIO_CRUSH`: Audio sample-hold and bit-depth crush strength (`0.0` to `1.0`).
- `CORRU_AUDIO_STUTTER`: Audio micro-buffer stutter, skip, and reverse-grain strength (`0.0` to `1.0`).
- `CORRU_AUDIO_FEEDBACK`: Audio comb-filter feedback delay strength (`0.0` to `1.0`).
- `CORRU_AUDIO_FOLD`: Audio wavefolder, asymmetric overdrive, and bit-XOR strength (`0.0` to `1.0`).
- `CORRU_AUDIO_STEREO`: Audio stereo phase wobble, cross-bleed, and delay skew strength (`0.0` to `1.0`).
- `CORRU_AUDIO_PITCH`: Audio varispeed pitch wobble strength (`0.0` to `1.0`).
- `CORRU_AUDIO_ROBOT`: Periodic ring modulation and square-wave gating strength (`0.0` to `1.0`).
- `CORRU_AUDIO_REVERSE`: Intermittent reverse-tape burst and stereo ping-pong echo strength (`0.0` to `1.0`).
- `CORRU_AUDIO_CLIP`: Asymmetric clipping and sub-harmonic rectifier strength (`0.0` to `1.0`).

### Stream, Packet & Header Hooks

- `CORRU_HEADER_PTS`: Packet and frame timestamp jitter strength (`0.0` to `1.0`).
- `CORRU_HEADER_META`: Frame color metadata, container metadata, and keyframe flag skew strength (`0.0` to `1.0`).
- `CORRU_PACKET_NIBBLE`: Encoded packet nibble flip strength (`0.0` to `1.0`).
- `CORRU_DEMUX_ROT`: Incoming non-keyframe video packet payload corruption strength (`0.0` to `1.0`).
- `CORRU_DECODE_SKIP`: Decoded video frame slice shift and frame hold strength (`0.0` to `1.0`).
- `CORRU_NAL_SMASH`: Encoded NAL unit payload corruption strength (`0.0` to `1.0`).
- `CORRU_REF_DESYNC`: Reference frame and packet timestamp desync strength (`0.0` to `1.0`).
- `CORRU_BITSTREAM_CHOP`: Compressed bitstream packet truncation and bitflip strength (`0.0` to `1.0`).
- `CORRU_MEM_POISON`: Decoded frame buffer memory poison strength (`0.0` to `1.0`).
- `CORRU_DATAMOSH`: Keyframe removal and P-frame bloom strength (`0.0` to `1.0`).

---

## Testing

Build `build/libcorru.so` and run the unit test suite:

```bash
make
python3 -m unittest discover -s tests -v
```

## License

`corru` is licensed under the GNU General Public License v3.0. See [LICENSE](LICENSE) for the full text.
