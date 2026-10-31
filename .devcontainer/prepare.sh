#!/usr/bin/env bash
# Prepares the DEMO preview's code: the libraries and the screens. Codespaces runs it when the
# codespace is made, after each update of its code, and in a prebuild (docs/ops/demo_preview.md),
# so a new codespace finds this work already done and start.sh only starts the ERP.
# Every step prints a progress line with its time, and has a time limit: nothing waits forever.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-env.sh"
cd "$DEMO_ROOT"
demo_steps 2

demo_step "Installing the libraries (npm ci)…"
demo_run 600 "installing the libraries" npm ci --no-audit --no-fund --loglevel=error

demo_step "Preparing the screens…"
source_fp="$(demo_web_fingerprint)"
demo_run 300 "preparing the screens" npm run --silent build --workspace web
demo_mark_built "$source_fp"

demo_done "Prepared"
