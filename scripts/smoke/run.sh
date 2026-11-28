#!/usr/bin/env bash
# Consumer smoke test: installs the packed packages into a fresh npm project (outside the workspace, as a user would),
# typechecks `project/` against their declarations (including the dependencies' own, `skipLibCheck: false`), then runs
# it with Node. Set PACKED_DIR to test tarballs already packed (as CI does) instead of building and packing.
# Usage: scripts/smoke/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ -n "${PACKED_DIR:-}" ]; then
	cp "$PACKED_DIR"/*.tgz "$work/"
else
	pnpm build >/dev/null
	scripts/pack.sh "$work" >/dev/null
fi

# The packages' peers at the ranges they declare, plus what the project itself uses.
peers="$(node -p 'const p = require("./packages/cdk8s-local/package.json"); Object.entries(p.peerDependencies).map(([n, r]) => `${n}@${r}`).join(" ")')"
cmdTs="cmd-ts@$(node -p 'require("./packages/cdk8s-local/package.json").dependencies["cmd-ts"]')"

cp -R scripts/smoke/project/. "$work/project"
cd "$work/project"
# shellcheck disable=SC2086 # peers is a list
npm install --no-audit --no-fund --loglevel=error "$work"/*.tgz $peers "$cmdTs" typescript @types/node
npx tsc -p tsconfig.json
echo "smoke: typecheck passed"
node main.ts
