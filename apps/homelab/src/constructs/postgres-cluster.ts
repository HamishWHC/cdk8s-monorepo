import { Names } from "cdk8s";
import { Construct } from "constructs";
import { Cluster } from "../imports/postgresql.cnpg.io";
import { GeneratedSecret } from "./generated-secret";

export interface PostgresClusterProps {}

export type PostgresServiceKey = "rw" | "r" | "ro";
export interface PostgresServiceRef {
	name: string;
	kind: string;
	group: string;
}

export class PostgresCluster extends Construct {
	cluster: Cluster;

	appUserCredentialsSecret: GeneratedSecret<"password", "username">;
	postgresUserCredentialsSecret: GeneratedSecret<"password", "username">;

	serviceRefs: Record<PostgresServiceKey, PostgresServiceRef>;

	// backup: ScheduledBackup;

	constructor(scope: Construct, id: string, _props: PostgresClusterProps = {}) {
		super(scope, id);

		const name = Names.toDnsLabel(this);
		// CloudNativePG reads both as basic-auth Secrets.
		this.appUserCredentialsSecret = new GeneratedSecret(this, "app-credentials", {
			name: `${name}-app`,
			keys: { password: {} },
			static: { username: "app" },
			type: "kubernetes.io/basic-auth",
		});
		this.postgresUserCredentialsSecret = new GeneratedSecret(this, "postgres-credentials", {
			name: `${name}-superuser`,
			keys: { password: {} },
			static: { username: "postgres" },
			type: "kubernetes.io/basic-auth",
		});

		this.cluster = new Cluster(this, "default", {
			metadata: {},
			spec: {
				imageName: "ghcr.io/cloudnative-pg/postgresql:17-minimal-trixie",
				instances: 1,
				storage: {
					size: "1Gi",
				},
				enableSuperuserAccess: true,
				superuserSecret: {
					name: this.postgresUserCredentialsSecret.secretName,
				},
				bootstrap: {
					initdb: {
						secret: {
							name: this.appUserCredentialsSecret.secretName,
						},
					},
				},
				// backup: {
				//     retentionPolicy: "4w",
				//     barmanObjectStore: {

				//     }
				// }
			},
		});

		this.serviceRefs = {
			rw: {
				name: `${this.cluster.name}-rw`,
				kind: "Service",
				group: "",
			},
			r: {
				name: `${this.cluster.name}-r`,
				kind: "Service",
				group: "",
			},
			ro: {
				name: `${this.cluster.name}-ro`,
				kind: "Service",
				group: "",
			},
		};

		// this.backup = new ScheduledBackup(this, "backup", {
		// 	metadata: {},
		// 	spec: {
		// 		schedule: "@weekly",
		// 		backupOwnerReference: ScheduledBackupSpecBackupOwnerReference.SELF,
		// 		cluster: {
		// 			name: this.cluster.name,
		// 		},
		// 	},
		// });
	}
}
