import { Construct } from "constructs";
import { getSystemCharts } from "../charts";
import { BARMAN_CLOUD_PLUGIN } from "../charts/system/cnpg";
import { namespaceOf } from "../charts/system/namespaces";
import {
	ObjectStore,
	ObjectStoreSpecConfigurationDataCompression,
	ObjectStoreSpecConfigurationWalCompression,
} from "../imports/barmancloud.cnpg.io";
import { PodMonitor } from "../imports/monitoring.coreos.com";
import {
	Cluster,
	type ClusterSpecResources,
	ClusterSpecManagedRolesEnsure,
	Database,
	Pooler,
	PoolerSpecPgbouncerPoolMode,
	PoolerSpecType,
	ScheduledBackup,
	ScheduledBackupSpecBackupOwnerReference,
	ScheduledBackupSpecMethod,
} from "../imports/postgresql.cnpg.io";
import { getConfig } from "../schema/config";
import { isLocal } from "../utils/environment";
import type { StorageClassName } from "../utils/storage-class-names";
import { GeneratedSecret } from "./generated-secret";
import type { SharedSecretCopy } from "./shared-secret";

export interface PostgresClusterProps {
	/** The Cluster's name, which its Services and Secrets are named after. @default the construct's id */
	name?: string;
	/** PostgreSQL's major version. @default 19 */
	version?: 19;
	/** @default 3 on the real cluster (one per node), 1 on local clusters */
	instances?: number;
	storage?: {
		/** @default "10Gi" */
		size?: string;
		/**
		 * @default "local-path": CloudNativePG replicates the data itself, and its docs advise local storage over
		 * replicated volumes.
		 */
		storageClass?: StorageClassName;
	};
	resources?: ClusterSpecResources;
	/** Databases besides `app`, owned by the `app` user. */
	databases?: string[];
	/** Put PgBouncer in front of the primary, and point `host` at it. @default false */
	pooler?: boolean;
	/** Used only when the config has a backup target (`backups`). */
	backup?: {
		/** A six-field cron schedule (seconds first). @default "0 0 3 * * *": 3am daily */
		schedule?: string;
		/** @default "30d" */
		retention?: string;
	};
}

export type PostgresServiceKey = "rw" | "r" | "ro";
export interface PostgresServiceRef {
	name: string;
	kind: string;
	group: string;
}

const PORT = 5432;

/**
 * A CloudNativePG cluster with generated credentials. Apps connect as `app` to the database `app`: the `app` Secret
 * holds `username`, `password`, `host`, `port`, `dbname` and `uri`. Backs up through the Barman Cloud plugin when the
 * config has a backup target. See docs/postgres.md.
 */
export class PostgresCluster extends Construct {
	readonly name: string;
	/** Where apps connect: the primary's Service, or the pooler's. */
	readonly host: string;
	readonly port = PORT;
	readonly database = "app";

	superuser: GeneratedSecret<"password", "username">;
	app: GeneratedSecret<"password", "username" | "host" | "port" | "dbname", "uri">;
	cluster: Cluster;
	databases: Database[];
	pooler?: Pooler;
	backupCredentials?: SharedSecretCopy<"accessKeyId" | "secretAccessKey">;
	objectStore?: ObjectStore;
	scheduledBackup?: ScheduledBackup;
	/** The instances' metrics (and the pooler's), with `features.monitoring`. */
	monitor?: PodMonitor;
	poolerMonitor?: PodMonitor;

	serviceRefs: Record<PostgresServiceKey, PostgresServiceRef>;

	constructor(scope: Construct, id: string, props: PostgresClusterProps = {}) {
		super(scope, id);
		this.name = props.name ?? id;
		const namespace = namespaceOf(this);
		const poolerName = `${this.name}-pooler`;
		this.host = `${props.pooler ? poolerName : `${this.name}-rw`}.${namespace}.svc`;

		// CloudNativePG reads both as basic-auth Secrets.
		this.superuser = new GeneratedSecret(this, "superuser", {
			name: `${this.name}-superuser`,
			keys: { password: {} },
			static: { username: "postgres" },
			type: "kubernetes.io/basic-auth",
		});
		this.app = new GeneratedSecret(this, "app", {
			name: `${this.name}-app`,
			keys: { password: {} },
			static: { username: "app", host: this.host, port: String(PORT), dbname: this.database },
			templates: { uri: `postgresql://app:{{ .password | urlquery }}@${this.host}:${PORT}/${this.database}` },
			type: "kubernetes.io/basic-auth",
		});

		const backupTarget = getConfig(this).backups;
		if (backupTarget) {
			this.backupCredentials = getSystemCharts(this).cnpg.backupCredentials.copyToNamespace(
				this,
				"backup-credentials",
			);
			this.objectStore = new ObjectStore(this, "backups", {
				metadata: { name: `${this.name}-backups` },
				spec: {
					// Barman adds the cluster's name, so each cluster gets s3://<bucket>/<namespace>/<name>.
					configuration: {
						destinationPath: `s3://${backupTarget.s3.bucket}/${namespace}`,
						endpointUrl: backupTarget.s3.endpoint,
						s3Credentials: {
							accessKeyId: this.backupCredentials.keyRef("accessKeyId"),
							secretAccessKey: this.backupCredentials.keyRef("secretAccessKey"),
						},
						wal: { compression: ObjectStoreSpecConfigurationWalCompression.GZIP },
						data: { compression: ObjectStoreSpecConfigurationDataCompression.GZIP },
					},
					retentionPolicy: props.backup?.retention ?? "30d",
				},
			});
		}

		this.cluster = new Cluster(this, "default", {
			metadata: { name: this.name },
			spec: {
				imageName: `ghcr.io/cloudnative-pg/postgresql:${props.version ?? 19}-minimal-trixie`,
				instances: props.instances ?? (isLocal(this) ? 1 : 3),
				// One instance per node where possible (the default is a preference, not a requirement).
				affinity: { enablePodAntiAffinity: true, topologyKey: "kubernetes.io/hostname" },
				storage: {
					size: props.storage?.size ?? "10Gi",
					storageClass: props.storage?.storageClass ?? ("local-path" satisfies StorageClassName),
				},
				resources: props.resources,
				enableSuperuserAccess: true,
				superuserSecret: { name: this.superuser.secretName },
				bootstrap: {
					initdb: { database: this.database, owner: "app", secret: { name: this.app.secretName } },
				},
				// initdb only reads the app Secret once; as a managed role, the password follows the Secret.
				managed: {
					roles: [
						{
							name: "app",
							ensure: ClusterSpecManagedRolesEnsure.PRESENT,
							login: true,
							passwordSecret: { name: this.app.secretName },
						},
					],
				},
				plugins: this.objectStore
					? [
							{
								name: BARMAN_CLOUD_PLUGIN,
								isWalArchiver: true,
								parameters: { barmanObjectName: this.objectStore.name },
							},
						]
					: undefined,
			},
		});

		this.databases = (props.databases ?? []).map(
			(database) =>
				new Database(this, `database-${database}`, {
					metadata: { name: `${this.name}-${database}` },
					spec: { name: database, owner: "app", cluster: { name: this.name } },
				}),
		);

		if (props.pooler) {
			this.pooler = new Pooler(this, "pooler", {
				metadata: { name: poolerName },
				spec: {
					cluster: { name: this.name },
					type: PoolerSpecType.RW,
					instances: isLocal(this) ? 1 : 2,
					pgbouncer: { poolMode: PoolerSpecPgbouncerPoolMode.SESSION },
				},
			});
		}

		if (this.objectStore) {
			this.scheduledBackup = new ScheduledBackup(this, "backup", {
				metadata: { name: this.name },
				spec: {
					schedule: props.backup?.schedule ?? "0 0 3 * * *",
					cluster: { name: this.name },
					method: ScheduledBackupSpecMethod.PLUGIN,
					pluginConfiguration: { name: BARMAN_CLOUD_PLUGIN },
					backupOwnerReference: ScheduledBackupSpecBackupOwnerReference.SELF,
				},
			});
		}

		if (getConfig(this).features.monitoring.enable) {
			this.monitor = new PodMonitor(this, "monitor", {
				metadata: { name: this.name },
				spec: {
					selector: { matchLabels: { "cnpg.io/cluster": this.name, "cnpg.io/podRole": "instance" } },
					podMetricsEndpoints: [{ port: "metrics" }],
				},
			});
			if (this.pooler) {
				this.poolerMonitor = new PodMonitor(this, "pooler-monitor", {
					metadata: { name: poolerName },
					spec: {
						selector: { matchLabels: { "cnpg.io/poolerName": poolerName } },
						podMetricsEndpoints: [{ port: "metrics" }],
					},
				});
			}
		}

		this.serviceRefs = {
			rw: { name: `${this.name}-rw`, kind: "Service", group: "" },
			r: { name: `${this.name}-r`, kind: "Service", group: "" },
			ro: { name: `${this.name}-ro`, kind: "Service", group: "" },
		};
	}
}
