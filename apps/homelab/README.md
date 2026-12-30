# Homelab

The cdk8s app for my homelab: three Dell R730s running Talos Linux. It's also the testbed for the cdk8s packages in this repo.

`just` lists the tasks (`justfile`). The common ones:

```sh
just local          # Talos in Docker, with the real cluster's versions and patches; synth, build and deploy to it
just synth          # manifests for the real cluster, into dist/
just talos-diff rigil
```

- [docs/talos.md](docs/talos.md): the Talos config, installing and upgrading nodes, the disk layout, and the local cluster.
- [docs/helm-charts.md](docs/helm-charts.md): how third-party charts are installed (Flux's helm-controller) and ordered.
- [docs/secrets.md](docs/secrets.md): where secrets live.
- [docs/postgres.md](docs/postgres.md): databases (CloudNativePG and `PostgresCluster`) and their backups.
- [docs/identity.md](docs/identity.md): sign-in (Pocket ID), groups, `OIDCClient` and `SSOGate`.
- [docs/observability.md](docs/observability.md): metrics, logs, traces, alerts and Grafana.
- Plans for what's next are in the repo's [plans/](../../plans/README.md).

Tools: the repo's `flake.nix` dev shell (`nix develop`) has them all, with `talosctl` pinned to the version in `talos/cluster.yaml`. Docker comes separately.
