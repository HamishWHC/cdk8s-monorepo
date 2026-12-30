#!/usr/bin/env bash
# Places the 1Password service account's token in the cluster, the one secret not managed by External Secrets
# (src/charts/system/external-secrets.ts). secretspec reads the token (secretspec.toml, the environment's profile),
# and it goes straight into the Secret: it's never printed or written to disk. Does nothing if the Secret exists,
# unless --force.
#
# Usage: scripts/bootstrap-secrets.sh <prod|local> --kubeconfig <file> [--context <name>] [--force]
#
# `just bootstrap-secrets` runs it for the real cluster; `just local` runs it for the local cluster before deploying.
set -euo pipefail

# Must match ONEPASSWORD_TOKEN_SECRET in src/charts/system/external-secrets.ts.
namespace="external-secrets"
name="onepassword-service-account"
key="token"

env="${1:-}"
[[ "$env" == prod || "$env" == local ]] || {
	echo "Usage: $0 <prod|local> --kubeconfig <file> [--context <name>] [--force]" >&2
	exit 2
}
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

# Before the first deploy the namespace doesn't exist yet; kapp adopts it when it deploys.
kubectl "${kubectl_args[@]}" get namespace "$namespace" >/dev/null 2>&1 ||
	kubectl "${kubectl_args[@]}" create namespace "$namespace" >/dev/null
# shellcheck disable=SC2016 # expanded by the inner shell, which secretspec gives the token
secretspec run --file "$(dirname "$0")/../secretspec.toml" --profile "$env" \
	--reason "Placing the External Secrets 1Password token in the $env cluster" -- \
	bash -c 'printf %s "$ONEPASSWORD_SERVICE_ACCOUNT_TOKEN" |
		kubectl "${@:4}" --namespace "$1" create secret generic "$2" --from-file "$3=/dev/stdin" --dry-run=client --output yaml |
		kubectl "${@:4}" apply --filename - >/dev/null' \
	bash "$namespace" "$name" "$key" "${kubectl_args[@]}"
echo "Placed Secret $namespace/$name ($env service account)."
