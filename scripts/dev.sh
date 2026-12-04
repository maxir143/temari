#!/usr/bin/env bash
# One command for local development: Postgres + migrations + four watchers.
set -euo pipefail
exec bash "$(dirname "$0")/stack.sh" dev
