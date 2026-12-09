# Building corru

This document gives the build and setup instructions for `corru`.

## System Requirements

You shall use a Linux x86_64 system with these tools:
- `gcc`
- `make`
- `pkg-config`
- `python3`
- `ffmpeg` and `ffprobe`
- `binutils` (`/usr/bin/objdump`)
- FFmpeg development headers (`libavcodec`, `libswscale`, `libswresample`, `libavformat`, `libavutil`)

### Fedora

Install the required packages on Fedora:

```bash
sudo dnf install gcc make pkgconf-pkg-config python3 ffmpeg ffmpeg-devel binutils
```

### Arch Linux

Install the required packages on Arch Linux:

```bash
sudo pacman -S gcc make pkgconf python ffmpeg binutils
```

### Debian and Ubuntu

Install the required packages on Debian or Ubuntu:

```bash
sudo apt update
sudo apt install gcc make pkg-config python3 ffmpeg libavcodec-dev libswscale-dev libswresample-dev libavformat-dev libavutil-dev binutils
```

## FFmpeg Header Paths

`Makefile` runs `pkg-config --cflags libavcodec libswscale libswresample libavformat libavutil`.
`Makefile` also passes `-I/usr/include/ffmpeg` to `gcc`.
Do not edit `Makefile` if `pkg-config` finds your headers.
If your system installs FFmpeg headers in a custom directory, pass `FFMPEG_CFLAGS` to `make`:

```bash
make FFMPEG_CFLAGS="-I/path/to/ffmpeg/include"
```

## Build the Shared Library

1. Remove old build files:

```bash
make clean
```

2. Compile `build/libcorru.so`:

```bash
make
```

## Copy Baseline Libraries

Copy the system `ffmpeg` binary and shared libraries into `work/baseline/` and `work/patched/`:

```bash
python3 tools/elf_lab.py copy-libs
```

The `./corru run` command runs `make` and `copy-libs` automatically if `build/libcorru.so` or `work/baseline/ffmpeg` is absent.

## Run the Test Suite

Run all unit tests in `tests/` after you build `build/libcorru.so`:

```bash
python3 -m unittest discover -s tests -v
```

The test suite verifies four areas:
- `tests/test_elf_lab.py`: Verifies ELF section scanning, patching, reset, and cache behavior.
- `tests/test_hooks_parity.py`: Verifies parity across `web/hooks_schema.json`, `src/corru_internal.h`, `corru`, and `web/corru_web/config.py`.
- `tests/test_timeline.py`: Verifies segment expansion, clip parsing, and NLE FFmpeg command generation.
- `tests/test_web_api.py`: Verifies HTTP routes, static assets, ETags, gzip responses, and SSE job events.
