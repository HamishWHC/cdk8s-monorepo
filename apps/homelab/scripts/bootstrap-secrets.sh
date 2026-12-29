#!/usr/bin/env bash
# Places the 1Password service account's token in the cluster, the one secret not managed by External Secrets
# (src/charts/system/external-secrets.ts). The token goes from `op read` straight into the Secret: it's never printed
# or written to disk. Does nothing if the Secret exists, unless --force.
#
# Usage: scripts/bootstrap-secrets.sh <prod|local> --kubeconfig <file> [--context <name>] [--force]
#
# `just bootstrap-secrets` runs it for the real cluster; `just local` runs it for the local cluster before deploying.
set -euo pipefail

# Must match ONEPASSWORD_TOKEN_SECRET in src/charts/system/external-secrets.ts.
namespace="external-secrets"
name="onepassword-service-account"
key="token"

# The tokens' items, in the `Secrets` vault of the 1Password account `op` uses: set OP_ACCOUNT if you have several.
env="${1:-}"
case "$env" in
prod) token="op://Secrets/1Password Service Account (Homelab)/credential" ;;
local) token="op://Secrets/5f5lnizhmhrlqvo3pa2k5wks2m/credential" ;;
*)
	echo "Usage: $0 <prod|local> --kubeconfig <file> [--context <name>] [--force]" >&2
	exit 2
	;;
esac
shift
kubectl_args=()
force=false
while (($#)); do
	case "$1" in
	--kubeconfig | --context)
		kubectl_args+=("$1" "$2")
		shift 2
		;;
	--force)
		force=true
		shift
		;;
	*)
		echo "Unknown argument: $1" >&2
		exit 2
		;;
	esac
done
[[ " ${kubectl_args[*]} " == *" --kubeconfig "* ]] || {
	echo "--kubeconfig is required: this never uses the current kubectl context." >&2
	exit 2
}

if ! $force && kubectl "${kubectl_args[@]}" --namespace "$namespace" get secret "$name" >/dev/null 2>&1; then
	echo "Secret $namespace/$name exists; pass --force to replace it."
	exit 0
fi

# kapp adopts the namespace when it deploys.
kubectl "${kubectl_args[@]}" create namespace "$namespace" --dry-run=client --output yaml |
	kubectl "${kubectl_args[@]}" apply --filename - >/dev/null
op read --no-newline "$token" |
	kubectl "${kubectl_args[@]}" --namespace "$namespace" create secret generic "$name" \
		--from-file "$key=/dev/stdin" --dry-run=client --output yaml |
	kubectl "${kubectl_args[@]}" apply --filename - >/dev/null
echo "Placed Secret $namespace/$name ($env service account)."
