import { Chart, JsonPatch } from "cdk8s";
import type { Construct } from "constructs";
import { GeneratedSecret } from "../../constructs/generated-secret";
import { VirtualHost } from "../../constructs/virtual-host";
import { IdPGroup } from "../../constructs/idp-group";
import { PostgresCluster } from "../../constructs/postgres-cluster";
import { HttpRoute, ReferenceGrant } from "../../imports/gateway.networking.k8s.io";
import { ServiceMonitor } from "../../imports/monitoring.coreos.com";
import { PocketIdInstance, PocketIdUser } from "../../imports/pocketid.internal";
import { getConfig } from "../../schema/config";
import { makeHostname } from "../../utils/hostnames";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "../system/namespaces";

const PORT = 1411;

/** The groups everyone is in, which apps' own groups inherit from. Members are managed in Pocket ID's UI. */
export interface BaseGroups {
	family: IdPGroup;
	extendedFamily: IdPGroup;
	friends: IdPGroup;
}

/**
 * Pocket ID, the cluster's identity provider, run by pocket-id-operator (charts/system/pocket-id-operator.ts). Apps
 * define their own clients and groups with `OIDCClient`, `SSOGate` and `IdPGroup`. See docs/identity.md.
 */
export class PocketIDChart extends Chart {
	/** The issuer URL. */
	readonly url: string;
	/** Pocket ID's Service, for apps in the cluster to reach its token and userinfo endpoints without the gateway. */
	readonly internalUrl: string;
	database: PostgresCluster;
	encryptionKey: GeneratedSecret<"key">;
	instance: PocketIdInstance;
	vhost: VirtualHost;
	route: HttpRoute;
	/** Me, declared so nobody else can claim Pocket ID's first-run setup page. */
	admin: PocketIdUser;
	/** Allowed into every client. Pocket ID admins aren't a group, so admins are in this one too. */
	admins: IdPGroup;
	groups: BaseGroups;
	/** Only once `enableTelemetry` is called. */
	metrics?: ServiceMonitor;
	/** Lets Envoy Gateway policies in other namespaces use Pocket ID's Service, one per namespace. */
	private serviceGrants = new Map<string, ReferenceGrant>();

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		const hostname = makeHostname(this, "auth", "main");
		this.url = `https://${hostname}`;

		this.database = new PostgresCluster(this, "db");
		// Encrypts what Pocket ID stores: losing it loses the data, so prod backs it up to 1Password.
		this.encryptionKey = new GeneratedSecret(this, "encryption-key", { keys: { key: {} } });

		this.instance = new PocketIdInstance(this, "default", {
			metadata: { name: "pocket-id" },
			spec: {
				appUrl: this.url,
				encryptionKey: { valueFrom: { secretKeyRef: this.encryptionKey.keyRef("key") } },
				databaseUrl: { valueFrom: { secretKeyRef: this.database.app.keyRef("uri") } },
				// Uploaded files (logos) go in Postgres too, so the pod needs no volume.
				fileBackend: "database",
				analyticsDisabled: true,
			},
		});

		this.internalUrl = `http://${this.instance.name}.${props.namespace}.svc:${PORT}`;

		this.vhost = new VirtualHost(this, "vhost", { hostnames: [hostname], access: "public" });
		this.route = new HttpRoute(this, "route", {
			spec: {
				parentRefs: this.vhost.refs.https,
				rules: [{ backendRefs: [{ name: this.instance.name, port: PORT }] }],
			},
		});

		const { admin } = getConfig(this).identity;
		this.admin = new PocketIdUser(this, "admin", {
			metadata: { name: admin.username },
			spec: {
				admin: true,
				username: { value: admin.username },
				email: { value: admin.email },
				emailVerified: true,
				firstName: admin.firstName ? { value: admin.firstName } : undefined,
				lastName: admin.lastName ? { value: admin.lastName } : undefined,
				// Written to the Secret `<username>-login-code` and valid for an hour; see docs/identity.md.
				loginCodeOnCreate: true,
			},
		});

		this.admins = new IdPGroup(this, "admins", { name: "admins", displayName: "Admins" });
		const family = new IdPGroup(this, "family", { name: "family", displayName: "Family" });
		this.groups = {
			family,
			extendedFamily: new IdPGroup(this, "extended-family", {
				name: "extended-family",
				displayName: "Extended family",
				inherits: [family],
			}),
			friends: new IdPGroup(this, "friends", { name: "friends", displayName: "Friends" }),
		};
	}

	/**
	 * Traces requests to `otlpHttpEndpoint` (OTLP over HTTP, without the path), and serves Prometheus metrics, scraped
	 * by a ServiceMonitor. The core charts call it once the observability charts exist.
	 */
	enableTelemetry(otlpHttpEndpoint: string) {
		this.instance.addJsonPatch(
			JsonPatch.add("/spec/tracing", { endpoint: `${otlpHttpEndpoint}/v1/traces` }),
			JsonPatch.add("/spec/metrics", { enabled: true }),
		);
		// The operator adds a `metrics` port to the instance's Service.
		this.metrics = new ServiceMonitor(this, "metrics", {
			metadata: { name: this.instance.name },
			spec: {
				selector: { matchLabels: { "app.kubernetes.io/instance": this.instance.name } },
				endpoints: [{ port: "metrics" }],
			},
		});
	}

	/**
	 * Pocket ID's Service, for an Envoy Gateway `SecurityPolicy` in `namespace` to reach it without the gateway.
	 */
	serviceRefFrom(namespace: string) {
		if (namespace !== this.namespace && !this.serviceGrants.has(namespace)) {
			this.serviceGrants.set(
				namespace,
				new ReferenceGrant(this, `service-grant-${namespace}`, {
					metadata: { name: `pocket-id-from-${namespace}` },
					spec: {
						from: [{ group: "gateway.envoyproxy.io", kind: "SecurityPolicy", namespace }],
						to: [{ group: "", kind: "Service", name: this.instance.name }],
					},
				}),
			);
		}
		return { name: this.instance.name, namespace: this.namespace, port: PORT };
	}
}
