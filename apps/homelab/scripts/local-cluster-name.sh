#!/usr/bin/env bash
# Prints the local cluster's name for a checkout (default: this one), so each git worktree gets its own cluster:
# `homelab-dev` for the main checkout, `homelab-<worktree directory>` for a linked worktree. Used by src/cli.ts and
# the justfile.
#
# Usage: scripts/local-cluster-name.sh [<checkout dir>]
set -euo pipefail

dir="${1:-$(dirname "$0")}"
git_dir="$(git -C "$dir" rev-parse --path-format=absolute --git-dir)"
common_dir="$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir)"

if [[ "$git_dir" == "$common_dir" ]]; then
	echo homelab-dev
else
	# A DNS label: lowercase letters, digits and dashes; short enough for `<name>-controlplane-1` node names.
	worktree="$(basename "$(git -C "$dir" rev-parse --show-toplevel)" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '-')"
	echo "homelab-${worktree:0:40}" | sed 's/-*$//'
fi
