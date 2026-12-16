#!/usr/bin/env bash
# Create a ready-to-use linked worktree with the local untracked files.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(dirname "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)")"

if (( $# != 1 )); then
  echo "usage: pnpm worktree <name>" >&2
  exit 1
fi

name="$1"
DEST="$(dirname "$ROOT")/worktrees/temari/$name"

if [[ -e "$DEST" ]]; then
  echo "worktree: $DEST already exists" >&2
  exit 1
fi
if git -C "$ROOT" show-ref --verify --quiet "refs/heads/$name"; then
  echo "worktree: branch $name already exists" >&2
  exit 1
fi

mkdir -p "$(dirname "$DEST")"
git -C "$ROOT" worktree add -b "$name" "$DEST" main

for item in .env .env.dev .claude .agents skills-lock.json apps/landing/.impeccable; do
  if [[ -e "$ROOT/$item" ]]; then
    cp -a "$ROOT/$item" "$DEST/$item"
  fi
done
if [[ -d "$ROOT/plan" ]]; then
  ln -s "$ROOT/plan" "$DEST/plan"
fi

(cd "$DEST" && pnpm install --frozen-lockfile)

echo "worktree: $DEST"
echo "ports are shared: run pnpm down in the other worktree before pnpm dev here"
