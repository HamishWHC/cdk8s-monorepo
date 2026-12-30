#!/usr/bin/env bash
# Renders each node's machine config, and a talosconfig, into <out-dir>, from cluster.yaml, schematic.yaml, the
# patches, and the sops-encrypted secrets bundle. The output holds every cluster secret: callers render into a
# temporary directory and delete it (see the justfile). See docs/talos.md.
#
# Usage: talos/render.sh <out-dir>
set -euo pipefail

out="${1:?usage: render.sh <out-dir>}"
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

for tool in talosctl sops secretspec yq jq curl; do
	command -v "$tool" >/dev/null || { echo "render.sh: $tool is not installed" >&2; exit 1; }
done

name="$(yq -r .name cluster.yaml)"
endpoint="$(yq -r .endpoint cluster.yaml)"
talos_version="$(yq -r .talos.version cluster.yaml)"
kubernetes_version="$(yq -r .kubernetes.version cluster.yaml)"

client_version="$(talosctl version --client --short 2>/dev/null | awk '/Talos/ { print $2 }')"
if [[ "$client_version" != "$talos_version" ]]; then
	echo "render.sh: talosctl is $client_version, but cluster.yaml pins Talos $talos_version." >&2
	echo "render.sh: install talosctl $talos_version, so configs are generated for that version." >&2
	exit 1
fi

[[ -f secrets.sops.yaml ]] || { echo "render.sh: no talos/secrets.sops.yaml; run \`just talos-gen-secrets\` first" >&2; exit 1; }

# The schematic's ID is a hash of its content, so uploading it again is harmless and always gives the same ID.
schematic="$(curl -fsS -X POST --data-binary @schematic.yaml https://factory.talos.dev/schematics | jq -r .id)"

mkdir -p "$out"
chmod 700 "$out"
trap 'rm -f "$out/secrets.yaml" "$out/controlplane.yaml"' EXIT
# The age key is in 1Password, read through secretspec (1Password asks to approve it).
(umask 077 && secretspec run --file ../secretspec.toml --profile prod --reason "Rendering the Talos machine configs" -- \
	sops decrypt secrets.sops.yaml >"$out/secrets.yaml")

talosctl gen config "$name" "$endpoint" \
	--with-secrets "$out/secrets.yaml" \
	--talos-version "$talos_version" \
	--kubernetes-version "$kubernetes_version" \
	--install-image "factory.talos.dev/metal-installer/$schematic:$talos_version" \
	--config-patch @patches/metal.yaml \
	--config-patch-control-plane @patches/controlplane.yaml \
	--with-docs=false --with-examples=false \
	--output-types controlplane,talosconfig \
	--output "$out" --force >/dev/null

# Talk to the nodes directly, not through the VIP, which only exists once the cluster is up.
# shellcheck disable=SC2046 # one word per address
talosctl --talosconfig "$out/talosconfig" config endpoint $(yq -r '.nodes[].ip' cluster.yaml)

while read -r node; do
	talosctl machineconfig patch "$out/controlplane.yaml" --patch "@nodes/$node.yaml" --output "$out/$node.yaml"
	talosctl validate --config "$out/$node.yaml" --mode metal --strict >/dev/null
done < <(yq -r '.nodes[].name' cluster.yaml)

echo "$schematic" >"$out/schematic-id"
