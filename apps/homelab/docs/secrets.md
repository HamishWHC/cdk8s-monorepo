# Secrets

## The Talos secrets bundle

`talos/secrets.sops.yaml` is the cluster's secrets bundle from `talosctl gen secrets`: the Talos, Kubernetes and etcd CAs and their keys, the bootstrap token, the secretbox key that encrypts Kubernetes Secrets in etcd, and the cluster ID and secret. Every machine config, talosconfig and kubeconfig derives from it, so it's the one Talos secret worth keeping. It's encrypted with [sops](https://getsops.io) and committed: keys are readable, values aren't.

- `.sops.yaml` encrypts it to my personal MacBook's age key, the same recipient as home-network's secrets. sops finds the private key in `~/.config/sops/age/keys.txt` (via `XDG_CONFIG_HOME`).
- `just talos-gen-secrets` creates it, once per cluster, and refuses to overwrite it (a new bundle is a new cluster).
- `talos/render.sh` decrypts it into a temporary directory, only for as long as it takes to render configs.
- Machine configs are never stored: they contain the whole bundle. The talosconfig and kubeconfig in `.talos/` (gitignored, mode 0600) are client credentials, and can be regenerated with `just talos-config` and `just kubeconfig`.

To read or edit it: `sops talos/secrets.sops.yaml`.

Adding a recipient means adding its age public key to `.sops.yaml`, then `sops updatekeys talos/secrets.sops.yaml`.

## Everything else

Not decided yet: see [plans/homelab-secrets.md](../../../plans/homelab-secrets.md). Until then, nothing the cdk8s app synthesises may contain a secret, because `dist/` is plain files.
