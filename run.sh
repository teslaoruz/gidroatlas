#!/usr/bin/env bash
# One-command demo: venv, database, server on http://localhost:${PORT:-8000}
set -euo pipefail
cd "$(dirname "$0")"
[ -x .venv/bin/python ] || { uv venv .venv && uv pip install --python .venv/bin/python -r requirements.txt; }
[ -f data/gidroatlas.db ] || .venv/bin/python scripts/build_seed.py
exec .venv/bin/uvicorn app:app --app-dir backend --host 0.0.0.0 --port "${PORT:-8000}"
