# Homelab secrets

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: none

## Goal

One way to hold every homelab secret (Talos, in-cluster apps, and any automation), so that no secret is ever in git or `dist/` in plaintext, the laptop can be lost without losing the cluster, and a fresh cluster can be stood up from git plus one sign-in.

## Decisions so far

- **The Talos secrets bundle is sops+age, committed** (done; `apps/homelab/docs/secrets.md`). It's big, changes almost never, must be versioned with the cluster's config, and only the laptop needs it. This mirrors home-network.
- The tools on hand are sops, age, secretspec (0.22, with 1Password and sops providers) and the 1Password CLI.

## Proposal

1. **App secrets live in 1Password**, in a dedicated `Homelab` vault, one item per secret (Cloudflare API token, OIDC client secrets, …). 1Password is already where I keep secrets by hand, so it's the source of truth; nothing new to back up.
2. **The cluster reads them with External Secrets Operator** (v3, `external-secrets.io/v1`) and its `onepasswordSDK` provider. That provider authenticates with a 1Password service account; the Connect provider is deprecated. cdk8s only synthesises `ClusterSecretStore`s and `ExternalSecret`s, which hold references, so `dist/` stays secret-free and stays GitOps-ready.
    - The service account is read-only, scoped to the `Homelab` vault.
    - 1Password rate-limits service accounts: about 1,000 reads a day on Families plans. So refresh intervals are long (24h), with the SDK's cache on. Rotations are applied by forcing a refresh.
3. **Bootstrap is one recipe:** `just bootstrap-secrets` copies the service account token from 1Password (`op read`) into a Secret in the `external-secrets` namespace. It's the only secret placed by hand.
4. **Locally**, the same `ExternalSecret`s read a separate `Homelab Dev` vault, with its own service account. Local and real secrets never mix, and local clusters can be recreated freely.
5. **secretspec isn't needed for the cluster.** It stays the way to give a _process_ secrets (e.g. a Cloudflare token for a future DNS script), with the `onepassword` provider and a keyring cache, as in cyca-tracker.
6. **Disaster recovery:**
    - Add a second age recipient to `.sops.yaml`: an offline break-glass key, on paper or a YubiKey with age-plugin-yubikey. Without it, losing the MacBook means losing the Talos bundle.
    - Keep a copy of the MacBook's age private key in 1Password.
    - Keep regular etcd snapshots (`just etcd-snapshot`) somewhere off the cluster.

## Alternatives considered

- **sops for everything** (Flux's sops decryption, or KSOPS): secrets are versioned with the code, and only the age key needs placing. But it needs a GitOps controller, which I don't run yet, and every rotation is a commit. It's the natural move if I adopt Flux: keep the age key as the one bootstrap secret.
- **Sealed Secrets:** its controller's key becomes another thing to back up, and values can't be read back from git.
- **1Password Operator:** 1Password-only and narrower than ESO. ESO can later push secrets (PushSecret) and supports other stores.
- **Self-hosted stores (OpenBao, Infisical, Vaultwarden):** running a secret store on the cluster it serves is a bootstrap loop, and it's more to operate.
- **The secretspec Node SDK at synth time:** cdk8s would write the values into `dist/`. No.

## Open questions

- Is the 1Password account Families or Individual? Service accounts and their limits depend on the plan.
- Paper or YubiKey for the break-glass age key?

## Done when

- ESO is deployed from cdk8s, with a `ClusterSecretStore` per environment.
- `just bootstrap-secrets` exists.
- cert-manager's Cloudflare token comes from 1Password; `config.prod.yaml`'s `$CLOUDFLARE_API_TOKEN` placeholder goes.
- The break-glass recipient is in `.sops.yaml`.
- `apps/homelab/docs/secrets.md` describes it.
