#!/usr/bin/env bash
# dxd-ci: CI.yml verify bun
# Only for signed main pushes in the offline DXD device container.
set -euo pipefail
bun install --frozen-lockfile
bun run verify
