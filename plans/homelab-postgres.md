# Homelab Postgres

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: homelab-secrets.md

## Goal

Update CloudNativePG and make `PostgresCluster` the one way apps get a database: generated credentials (no secrets in `dist/`), PostgreSQL 19, sensible HA defaults, and optional backups.

## Decisions so far

- CloudNativePG 1.31.0 (10 Dec 2026), the latest, which supports PostgreSQL 19 (its default operand is `19.0-system-trixie`).
- Backups use the **Barman Cloud plugin**: 1.31 is the last release with built-in Barman Cloud, and the plugin is the only officially supported backup plugin. Dalibo's pgBackRest plugin (incrementals) is experimental and S3-only; revisit when it's stable.
- The backup target is the NAS (an S3 server on the Synology, whose own off-site backup covers it). It isn't set up yet, so **backups are optional**: no target configured, no backup resources.

## Proposal

### Operator

- `system.cnpg: CNPGChart`: `crds: Include` (filtered to CRDs) + `release: HelmRelease` (chart for 1.31.0), plus the Barman Cloud plugin (its release manifest or chart; it needs cert-manager, which we have).
- `cdk8s.yaml` imports `cnpg-1.31.0.yaml` and the plugin's `ObjectStore` CRD; `src/imports/` is regenerated.

### Construct tree

```text
PostgresCluster (id)
├─ superuser: GeneratedSecret ("superuser")
├─ app: GeneratedSecret ("app")
├─ cluster: Cluster ("default")
├─ objectStore: ObjectStore ("backups")          // only when a backup target is configured
└─ scheduledBackup: ScheduledBackup ("backup")   // likewise
   props: {
     version?: 19;
     instances?;                                 // default 3 in prod, 1 locally; pods spread across nodes
     storage?: { size; storageClass? };          // default local-path: CloudNativePG replicates itself,
                                                 // and its docs advise local storage over replicated volumes
     resources?;
     databases?: [...];                          // extra databases via the Database CRD
     backup?: { schedule?; retention? };         // defaults, used only if the target exists
     pooler?: boolean;                           // PgBouncer, off by default
   }
   exposes: serviceRefs (rw/r/ro), connection details (host, port, database, user),
            and the app credentials through the shared secret interface
```

### Configuration

The backup target goes in the config schema as optional: `backups?: { s3: { endpoint; bucket; credentials: <1Password item> } }`. `PostgresCluster` reads it from the config context.

### Later

A PodMonitor once Prometheus exists.

## Done when

- CloudNativePG 1.31 and the Barman Cloud plugin are installed via Flux.
- `PostgresCluster` has the props above, no hardcoded passwords, and backs up when a target is configured.
- A local cluster runs a `PostgresCluster` with one instance.
