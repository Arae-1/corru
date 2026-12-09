#!/usr/bin/env python3
"""Thin entrypoint for the corru Web UI HTTP server."""

from __future__ import annotations

from pathlib import Path
import sys

_WEB_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _WEB_DIR.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from web.corru_web.routes import CorruHandler, main, run_server

__all__ = ["CorruHandler", "run_server", "main"]

if __name__ == "__main__":
    raise SystemExit(main())
