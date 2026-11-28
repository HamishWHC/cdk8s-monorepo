#!/usr/bin/env bash
# Packs every published package (`packages/*`) into the given directory as `<n>-<dir>.tgz`, numbered in dependency
# order, so publishing the tarballs in that order publishes each package's dependencies first. Run after `pnpm build`.
# Usage: scripts/pack.sh <destination>
set -euo pipefail
mkdir -p "$1"
dest="$(cd "$1" && pwd)"
cd "$(dirname "$0")/.."

i=0
while read -r dir; do
	i=$((i + 1))
	(cd "$dir" && pnpm pack --silent --out "$dest/$i-$(basename "$dir").tgz" >/dev/null)
done < <(pnpm -r --filter "./packages/*" --workspace-concurrency=1 exec pwd)
ls "$dest"
