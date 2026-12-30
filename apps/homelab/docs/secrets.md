# Secrets

## The Talos secrets bundle

`talos/secrets.sops.yaml` is the cluster's secrets bundle from `talosctl gen secrets`: the Talos, Kubernetes and etcd CAs and their keys, the bootstrap token, the secretbox key that encrypts Kubernetes Secrets in etcd, and the cluster ID and secret. Every machine config, talosconfig and kubeconfig derives from it, so it's the one Talos secret worth keeping. It's encrypted with [sops](https://getsops.io) and committed: keys are readable, values aren't.

- `.sops.yaml` encrypts it to the homelab's own age key (a post-quantum hybrid `age1pq1…` key, which sops 3.13 handles). The private key lives only in 1Password, in my `Secrets` vault (the `key` field of the item `secretspec.toml` references), not in `Homelab`, where the cluster's service account could read it. secretspec hands it to sops as `SOPS_AGE_KEY` (`secretspec.toml`'s prod profile, not cached), so 1Password asks me to approve every decryption. Losing the laptop loses nothing: any machine signed in to 1Password can decrypt the bundle.
- `just talos-gen-secrets` creates it, once per cluster, and refuses to overwrite it (a new bundle is a new cluster).
- `talos/render.sh` decrypts it (through secretspec) into a temporary directory, only for as long as it takes to render configs.
- Machine configs are never stored: they contain the whole bundle. The talosconfig and kubeconfig in `.talos/` (gitignored, mode 0600) are client credentials, and can be regenerated with `just talos-config` and `just kubeconfig`.

To read or edit it: `just talos-edit-secrets`.

Adding a recipient means adding its age public key to `.sops.yaml`, then `secretspec run --profile prod -- sops updatekeys talos/secrets.sops.yaml`.

## App secrets: 1Password and External Secrets

Everything else lives in 1Password (my Families account) and reaches the cluster through [External Secrets Operator](https://external-secrets.io) (ESO). cdk8s only synthesises references, so `dist/` never holds a secret value.

- **Vaults.** The real cluster uses the `Homelab` vault, through a service account with read and write access to it alone. Local clusters use `Homelab Dev`, through a read-only service account. The config names the vault (`secrets.onePassword.vault`); `src/cli.ts` switches it for local clusters.
- **The store.** `charts/system/external-secrets.ts` installs ESO (through Flux) and one `ClusterSecretStore`, `onepassword`, using ESO's 1Password SDK provider. It caches reads for an hour, since service accounts are rate-limited (about 1,000 reads a day on Families).
- **Bootstrap.** The service account's token is the one secret placed by hand. `scripts/bootstrap-secrets.sh` reads it through [secretspec](https://secretspec.dev) (`secretspec.toml`, with my usual `onepassword` provider alias, so the repo holds no account details) and pipes it straight into the `external-secrets/onepassword-service-account` Secret. It does nothing if the Secret exists, unless `--force`.
    - `just bootstrap-secrets` does the real cluster, once, before the first deploy. 1Password asks me to approve every read.
    - `just local` does the local cluster before each deploy. The `Homelab Dev` token is cached in the keychain for a week, so it doesn't ask every time.
- **Reloader** restarts workloads opted in with `reloadOnChange(workload)` when a Secret or ConfigMap they use changes (`charts/system/reloader.ts`).

### Using secrets in charts

**Item names follow one convention**, which nothing in the config can change: an item belonging to one namespace is `<namespace>/<name>`, after the Secret it fills; a shared item is just `<name>`. Field labels are the Secret's keys.

Three constructs, all with `secretName`, `keyRef(key)` (for raw specs and CRDs) and `envValue(key)` (for cdk8s-plus containers):

- **`OnePasswordSecret`**: values I keep in 1Password by hand, from the item `<namespace>/<name>`. The whole item is read by title (ESO's single-field references, `op://<vault>/<item>/<field>`, can't contain the title's `/`) and templated down to the declared keys, so other fields (notes, usernames) don't leak into the Secret. The item must exist in each environment's vault that uses it.
- **`GeneratedSecret`**: values nobody needs to know, e.g. database passwords. Each key gets its own `Password` generator; `static` adds fixed keys (e.g. a username), `templates` adds keys built from the others with ESO's templates (e.g. a connection URI), and `type` sets the Secret type.
    - **Real cluster** (`secrets.onePassword.push`): the values are generated once into a staging Secret (`<name>-generated`) and pushed to 1Password with `updatePolicy: IfNotExists`, then the Secret is read back from 1Password. After a rebuild the generators make new values, the push is skipped because the item exists, and apps get the original values, which still match restored data. Templated keys are added to the final Secret, so they're never pushed.
    - **Local clusters** don't push: the Secret comes straight from the generators, once. Any number of local clusters can run without writing to 1Password.
- **`SharedSecret`**: one item several namespaces use, e.g. the Cloudflare token. It's declared next to its owner (`SharedSecret.onePassword(...)`, with `OnePasswordSecret`'s props) and is a `ClusterExternalSecret` that copies the item into every namespace with the label `secrets.homelab.hamishwhc.com/<name>: "true"`. `copyToNamespace(scope, id)` adds that label to `scope`'s namespace (which must be managed by `NamespacesChart`) and returns a reference to the copy, which adds nothing to the manifests. The copy appears shortly after the label, like any ExternalSecret's Secret. Generated shared secrets aren't supported yet; they'd copy an explicitly created `GeneratedSecret`.

The hand-kept items so far:

| Item               | Fields                           | Used by                                                                                            |
| ------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `cloudflare-token` | `apiToken`                       | cert-manager's ACME DNS-01 challenges (`charts/system/cloudflare.ts`), and the public external-dns |
| `barman-cloud-s3`  | `accessKeyId`, `secretAccessKey` | database backups, when the config has a backup target (`docs/postgres.md`)                         |

One item isn't kept by hand but written by apps/edge's deploy script (`pnpm run deploy` there), from the edge's Alchemy stack:

| Item                | Fields              | Used by                                                                                          |
| ------------------- | ------------------- | ------------------------------------------------------------------------------------------------ |
| `cloudflare-tunnel` | `token`, `tunnelId` | `cloudflared` (`charts/system/cloudflare-tunnel.ts`) and the public external-dns's record target |

A pushed item is a **Server** item in `Homelab`, titled `<namespace>/<name>`, tagged `homelab`, `generated` and `ns:<namespace>`, with one concealed field per key. Editing a field changes the cluster's value at the next refresh (24 hours, or sooner by forcing one). Deleting the item makes the next push create it with the current values.

Refresh intervals are 24 hours. To apply a change sooner, force a refresh: `kubectl annotate externalsecret <name> force-sync=$(date +%s) --overwrite`.
