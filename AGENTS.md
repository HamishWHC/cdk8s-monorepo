# AGENTS.md: cdk8s-monorepo

Things you must know that aren't obvious from the code.

## Documentation

- **Docs describe the current state only, one file per subject.** Library internals and contributing are in `docs/development/`. The homelab's are in `apps/homelab/docs/`, written in the owner's voice ("my cluster"), since it's a personal setup.
- **Plans** for future or in-progress work go in `plans/` (versioned; header convention and index in `plans/README.md`). Delete a plan when it's completed or cancelled; anything still worth knowing goes into the docs or the code. `_scratch/` (gitignored) is for session-local notes.

## Safety (homelab)

- **The real cluster is the user's live homelab.** Never run anything that changes it without an explicit request for that run. That includes `just talos-install`, `talos-apply`, `talos-upgrade`, `talos-bootstrap` and `deploy`, and any `talosctl`, `kubectl` or `kapp` write against it. Read-only is fine without asking: `just talos-diff`, `talos-health`, `talosctl get`, `kubectl get`, `kapp inspect`.
- **Test against the local cluster** (`just local`: Talos in Docker, see `apps/homelab/docs/talos.md`). The user dislikes VM-based tooling: keep local and test setups Docker-only (not talosctl's QEMU provisioner).
- **Never commit or keep plaintext secrets.** Rendered machine configs contain the whole Talos secrets bundle: render into a temporary directory and delete it. Nothing the cdk8s app synthesises may contain a secret (`dist/` is plain files). See `apps/homelab/docs/secrets.md`.
- **Never change the user's current kubectl or talosctl context.** Target clusters explicitly (`--kubeconfig`/`--context`, `--talosconfig`), as cdk8s-local does: several local clusters (one per worktree) may exist at once.

## Talos (homelab)

- **Versions are pinned in `apps/homelab/talos/cluster.yaml`**, which the local cluster reads too. `talosctl` must be the same version (`render.sh` checks): bump it in the root `flake.nix` (the dev shell, which has every tool) alongside. Kubernetes stays at the newest minor KubeVirt is tested on, not Talos's default.
- **Machine config is multi-document** (Talos 1.15+): patch the documents (`KubeProxyConfig`, `UserVolumeConfig`, …), not the legacy `machine:`/`cluster:` sections. Validate patches with `talosctl machineconfig patch` + `talosctl validate`. Control-plane-only documents go in `patches/controlplane.yaml`: `--config-patch` also patches worker configs, and the local cluster has workers.

## Working with the user

- **Architecture changes:** write or update a plan first, and let the user review it before implementing.
- **Construct trees (homelab):** before adding or restructuring constructs, show the user the planned construct tree (scopes, ids, classes, and which custom constructs wrap what) and wait for approval; the user has preferences on structure. Wrap repeated construct trees in custom constructs, especially CRD resources (raw imports from `src/imports/`), so charts get a typed, higher-level API.
- **Ask when something is genuinely unclear.** Otherwise pick the sensible default and say so.
- **Breaking commits are fine on branches; keep `main` working** (`pnpm check` passes, the homelab synthesises).
- **Stack preferences:** infrastructure as real code, not Terraform; Node only; latest stable pnpm; Docker over VMs for anything local.

## Homelab app

- **Install third-party charts with the `HelmRelease` construct** (Flux's helm-controller), never cdk8s's `Helm`. CRDs come with the component they belong to, in its own chart, not from a separate CRD-syncing construct. See `apps/homelab/docs/helm-charts.md`.

## Generated code

- **`apps/homelab/src/imports/` is generated** by `cdk8s import` (`pnpm --filter homelab import`, from `cdk8s.yaml`). Never edit it. It uses `enum`s and value imports of types, which is why homelab runs under tsx and turns off `verbatimModuleSyntax`.
- **`packages/cdk8s-local/src/k3d-config/v1alpha5.ts` is generated** from `v1alpha5.json` (`pnpm --filter cdk8s-local generate-config-types`).

## Conventions and preferences

- **Node only** for running and building (Node 22+ for consumers, 24 in CI). No Bun APIs: shell out with execa, YAML with `yaml`.
- **pnpm 12**, with the catalog in `pnpm-workspace.yaml`. Published packages' `dependencies` and `peerDependencies` use literal ranges (a consumer can't resolve `catalog:`); `devDependencies` use the catalog; `workspace:*` between our own packages (pnpm rewrites it on publish).
- **`cdk8s` and `constructs` are peer dependencies** of the libraries, so consumers have one instance of each (constructs are matched with `instanceof`).
- **`exports` point at `dist/`**, with an `@hamishwhc/cdk8s-source` condition pointing at `src/`. `customConditions` in `tsconfig.base.json` and tsx's `--conditions` in homelab enable it, so nothing needs building first.
- **Declarations must resolve with `moduleResolution: "NodeNext"`**, which the smoke test checks. cmd-ts has no `exports` map, so deep imports of its types need `.js` (`cmd-ts/dist/cjs/argparser.js`), and anything whose inferred type would mention cmd-ts internals gets an explicit annotation (e.g. `BooleanFlag`).
- **Releases** use pnpm's built-in versioning (`pnpm change`, `pnpm version -r`), not changesets. Record **one change intent per package**, with a summary written for that package's users (it becomes that package's changelog entry). See `docs/development/releasing.md`.
- **Fix lint errors in the code; don't disable rules.** The scoped `oxlint-disable-next-line` comments in the CLI packages' generic plumbing are the agreed exceptions, until those types are reworked. `no-new` is off because constructs attach themselves to their scope.
