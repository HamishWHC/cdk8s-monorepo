# Postgres

Databases run on [CloudNativePG](https://cloudnative-pg.io) (CNPG), and every app gets its own cluster through the `PostgresCluster` construct (`src/constructs/postgres-cluster.ts`).

## The operator

`charts/system/cnpg.ts` installs CNPG 1.31 and the [Barman Cloud plugin](https://cloudnative-pg.io/plugin-barman-cloud/) in `cnpg-system` (the plugin must share the operator's namespace), both through Flux, each with its CRDs. The plugin gets its TLS certificates from cert-manager, so its release depends on cert-manager's. CNPG 1.31 is the last release with built-in Barman Cloud support; the plugin replaces it.

## `PostgresCluster`

```ts
const db = new PostgresCluster(this, "db", { databases: ["analytics"], pooler: true });
container.env.addVariable("DATABASE_URL", db.app.envValue("uri"));
```

- **PostgreSQL 19** (`ghcr.io/cloudnative-pg/postgresql:19-minimal-trixie`).
- **Three instances on the real cluster** (one per node: pod anti-affinity on the hostname), one on local clusters.
- **Storage on `local-path`** (10Gi by default). CNPG replicates the data itself, and its docs advise local storage over replicated volumes.
- **Credentials are `GeneratedSecret`s** (`docs/secrets.md`): `<name>-superuser` and `<name>-app`, both basic-auth. The app Secret also has `host`, `port`, `dbname` and `uri`, so apps take `db.app.envValue("uri")` or its parts. The `app` role is managed by CNPG with that Secret, so its password follows the Secret after bootstrap, not just at `initdb`.
- **Databases:** `app`, owned by `app`, plus any in `databases` (CNPG `Database` resources, also owned by `app`).
- **Pooler:** `pooler: true` puts PgBouncer (session mode) in front of the primary, and `host` and `uri` point at it.
- `serviceRefs` names the `rw`, `r` and `ro` Services, e.g. for routes.

## Backups

Backups are off until the config has a target:

```yaml
backups:
    s3:
        endpoint: https://nas.example:9000
        bucket: cnpg
```

With one, each `PostgresCluster` copies the shared `barman-cloud-s3` item's credentials into its namespace, and adds a Barman Cloud `ObjectStore` (WAL archiving and base backups to `s3://<bucket>/<namespace>/<name>`, gzip-compressed, 30 days' retention by default) and a daily `ScheduledBackup` at 3am (`backup.schedule` and `backup.retention` change them). The target will be the NAS's S3 server, whose own off-site backup covers it. Local clusters never back up.
