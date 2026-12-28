# My CDK8s Monorepo

This repository is my monorepo for my projects (currently just my homelab) using [CDK8s](https://cdk8s.io/).
I'm using this to develop a series of opinionated tools and libraries around CDK8s that I continually find myself re-creating for each project.

The packages run on Node 22 or later. They're plain ESM, so other runtimes that can run Node packages should work too.

## Packages

- [cdk-typed-context](./packages/cdk-typed-context) - A library for any `constructs` based project for strongly typed contexts. I use this in all my CDK8s/AWS CDK projects to provide type-safe context values, like global configuration, environment context, parent constructs, etc.
- [cdk8s-kbld2](./packages/cdk8s-kbld2) - A CDK8s construct for [kbld](https://carvel.dev/kbld/) to enable emitting a `kbld` configuration alongside your CDK8s manifests, so you can pipe your output directly into `kbld` for image locking and building. This avoids the need for building images _during_ the CDK8s synthesis step, like in `cdk8s-image`.
- [cdk8s-local](./packages/cdk8s-local) - A library for wrapping your CDK8s app with local development tooling, enabling deploying your app to a [`k3d`](https://k3d.io/) or Talos-in-Docker cluster with automatic image building with `kbld`, pushing to local registry, and deploying to the local cluster with [`kapp`](https://carvel.dev/kapp/).
- [cdk8s-opinionated-cli](./packages/cdk8s-opinionated-cli) - A library for wrapping your CDK8s apps with an opinionated CLI for synthesis, image building, deploying. It also includes `cdk8s-local` for local development support.

### Internal Packages

- [@hamishwhc/cdk8s-monorepo-utils](./packages/utils) - A collection of utilities used throughout this repository.

## Development

`nix develop` (or direnv, via `.envrc`) gives a shell with every tool, including the homelab's: Node 24, pnpm (`devEngines` fetches the version it asks for), just, kubectl, helm, kapp, kbld, talosctl (pinned to the cluster's Talos version), sops, age, yq and jq. Docker comes from your own install. `pnpm install`, then:

- `pnpm check`: typecheck, lint (oxlint) and format check (oxfmt). lefthook runs them on commit.
- `pnpm build`: builds the packages with tsdown.
- `scripts/smoke/run.sh`: installs the packed packages into a fresh npm project, then typechecks and runs a consumer.
- `pnpm --filter homelab cli synth --env prod --no-build`: synthesises the homelab app from the packages' source.

Workspace packages resolve to each other's source through the `@hamishwhc/cdk8s-source` export condition (set in `tsconfig.base.json`, and passed to tsx by homelab), so nothing needs building first.

## Versioning and Publishing

Releases use pnpm's built-in versioning: record a change intent with each user-visible change, one per package, summarised for that package's users:

```sh
pnpm change cdk8s-local --bump minor --summary "Add \`--foo\`."
```

Every push to `main` publishes a nightly under the `nightly` dist-tag, and running the Release workflow on `main` publishes a release. Both use npm trusted publishing, so there are no tokens. See [docs/development/releasing.md](./docs/development/releasing.md).
