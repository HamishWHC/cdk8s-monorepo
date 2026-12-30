import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import { HTTPGateway } from "../../constructs/http-gateway";
import { IdPGroup } from "../../constructs/idp-group";
import { OIDCClient } from "../../constructs/oidc-client";
import { PostgresCluster } from "../../constructs/postgres-cluster";
import { HttpRoute } from "../../imports/gateway.networking.k8s.io";
import { makeHostname } from "../../utils/hostnames";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "../system/namespaces";
import type { PocketIDChart } from "./pocket-id";

const VERSION = "15.7.1";
const PORT = 80;

/** Dashboards from grafana.com, which Grafana downloads when it starts: [name, ID, revision]. */
const DASHBOARDS: [string, number, number][] = [
	// dotdc's Kubernetes views (https://github.com/dotdc/grafana-dashboards-kubernetes).
	["kubernetes-global", 15757, 47],
	["kubernetes-namespaces", 15758, 48],
	["kubernetes-nodes", 15759, 40],
	["kubernetes-pods", 15760, 43],
	["kubernetes-api-server", 15761, 22],
	["kubernetes-coredns", 15762, 22],
	["node-exporter-full", 1860, 46],
];

/** A JMESPath test for membership of a Pocket ID group, on the `groups` claim. */
const has = (group: IdPGroup) => `contains(groups[*], '${group.name}')`;

export interface GrafanaChartProps extends NamespacedChartProps {
	/** Where the provisioned datasources are. */
	datasources: { prometheus: string; alertmanager: string; loki: string; tempo: string };
	/** Where Grafana sends its own traces: an OTLP gRPC endpoint, as `host:port`. */
	otlpEndpoint: string;
	pocketId: PocketIDChart;
}

/** Who may use Grafana, and as what. Pocket ID admins are Grafana server admins. Members are set in Pocket ID's UI. */
export interface GrafanaRoles {
	viewers: IdPGroup;
	editors: IdPGroup;
	admins: IdPGroup;
}

/**
 * Grafana, signed in to with Pocket ID. Its dashboard sidecar loads every ConfigMap labelled `grafana_dashboard`, in
 * any namespace, which is how charts ship theirs. Only with `features.monitoring`. See docs/observability.md.
 */
export class GrafanaChart extends Chart {
	readonly url: string;
	roles: GrafanaRoles;
	oidc: OIDCClient;
	database: PostgresCluster;
	release: HelmRelease;
	gateway: HTTPGateway;
	route: HttpRoute;

	constructor(scope: Construct, id: string, props: GrafanaChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		const hostname = makeHostname(this, "grafana", "main");
		this.url = `https://${hostname}`;
		const { pocketId } = props;

		this.roles = {
			viewers: new IdPGroup(this, "viewers", { name: "grafana-viewers", displayName: "Grafana viewers" }),
			editors: new IdPGroup(this, "editors", { name: "grafana-editors", displayName: "Grafana editors" }),
			admins: new IdPGroup(this, "admins", { name: "grafana-admins", displayName: "Grafana admins" }),
		};
		this.oidc = new OIDCClient(this, "oidc", {
			displayName: "Grafana",
			logoName: "grafana",
			callbackUrls: [`${this.url}/login/generic_oauth`],
			logoutCallbackUrls: [this.url],
			launchUrl: this.url,
			allowedGroups: [this.roles.viewers, this.roles.editors, this.roles.admins],
			pocketId,
		});
		// The highest role wins. Anyone without one is refused (`role_attribute_strict`).
		const roleAttributePath = [
			`${has(pocketId.admins)} && 'GrafanaAdmin'`,
			`${has(this.roles.admins)} && 'Admin'`,
			`${has(this.roles.editors)} && 'Editor'`,
			`${has(this.roles.viewers)} && 'Viewer'`,
		].join(" || ");

		// Users, preferences and the dashboards editors make.
		this.database = new PostgresCluster(this, "db");

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://grafana-community.github.io/helm-charts" },
			chart: "grafana",
			version: VERSION,
			values: {
				"grafana.ini": {
					server: { root_url: this.url },
					analytics: { reporting_enabled: false, check_for_updates: false },
					// Its own requests and queries, as traces.
					"tracing.opentelemetry": { sampler_type: "const", sampler_param: 1 },
					"tracing.opentelemetry.otlp": { address: props.otlpEndpoint, propagation: "w3c" },
					auth: {
						disable_login_form: true,
						signout_redirect_url: `${pocketId.url}/api/oidc/end-session?post_logout_redirect_uri=${encodeURIComponent(this.url)}`,
					},
					"auth.basic": { enabled: false },
					"auth.generic_oauth": {
						enabled: true,
						name: "Pocket ID",
						auto_login: true,
						allow_sign_up: true,
						client_id: this.oidc.clientId,
						scopes: "openid profile email groups",
						use_pkce: true,
						// The browser goes to Pocket ID's public URL; Grafana itself talks to its Service.
						auth_url: `${pocketId.url}/authorize`,
						token_url: `${pocketId.internalUrl}/api/oidc/token`,
						api_url: `${pocketId.internalUrl}/api/oidc/userinfo`,
						login_attribute_path: "preferred_username",
						email_attribute_path: "email",
						name_attribute_path: "name",
						groups_attribute_path: "groups",
						role_attribute_path: roleAttributePath,
						role_attribute_strict: true,
						allow_assign_grafana_admin: true,
					},
					database: {
						type: "postgres",
						host: `${this.database.host}:${this.database.port}`,
						name: this.database.database,
						user: "app",
						ssl_mode: "require",
					},
				},
				envValueFrom: {
					GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET: {
						secretKeyRef: this.oidc.credentials.keyRef("client_secret"),
					},
					GF_DATABASE_PASSWORD: { secretKeyRef: this.database.app.keyRef("password") },
				},
				// Stateless: everything is in Postgres.
				persistence: { enabled: false },
				datasources: {
					"datasources.yaml": {
						apiVersion: 1,
						datasources: [
							{
								name: "Prometheus",
								uid: "prometheus",
								type: "prometheus",
								url: props.datasources.prometheus,
								isDefault: true,
								jsonData: {
									timeInterval: "30s",
									exemplarTraceIdDestinations: [{ name: "trace_id", datasourceUid: "tempo" }],
								},
							},
							{
								name: "Alertmanager",
								uid: "alertmanager",
								type: "alertmanager",
								url: props.datasources.alertmanager,
								jsonData: { implementation: "prometheus", handleGrafanaManagedAlerts: false },
							},
							{
								name: "Loki",
								uid: "loki",
								type: "loki",
								url: props.datasources.loki,
								jsonData: {
									derivedFields: [
										{
											name: "Trace",
											matcherRegex: '(?:trace_?id|traceID)["=:\\s]+"?(\\w+)',
											// `$$` is a literal `$` in Grafana's provisioning files.
											url: "$${__value.raw}",
											datasourceUid: "tempo",
										},
									],
								},
							},
							{
								name: "Tempo",
								uid: "tempo",
								type: "tempo",
								url: props.datasources.tempo,
								jsonData: {
									// Alloy labels spans with the k8s.* attributes, and logs with namespace and pod.
									tracesToLogsV2: {
										datasourceUid: "loki",
										spanStartTimeShift: "-5m",
										spanEndTimeShift: "5m",
										filterByTraceID: true,
										tags: [
											{ key: "k8s.namespace.name", value: "namespace" },
											{ key: "k8s.pod.name", value: "pod" },
										],
									},
									tracesToMetrics: { datasourceUid: "prometheus" },
									serviceMap: { datasourceUid: "prometheus" },
									nodeGraph: { enabled: true },
								},
							},
						],
					},
				},
				sidecar: {
					dashboards: {
						enabled: true,
						searchNamespace: "ALL",
						label: "grafana_dashboard",
						folderAnnotation: "grafana_folder",
						provider: { foldersFromFilesStructure: true },
					},
				},
				dashboardProviders: {
					"dashboardproviders.yaml": {
						apiVersion: 1,
						providers: [
							{
								name: "kubernetes",
								folder: "Kubernetes",
								type: "file",
								disableDeletion: true,
								options: { path: "/var/lib/grafana/dashboards/kubernetes" },
							},
						],
					},
				},
				dashboards: {
					kubernetes: Object.fromEntries(
						DASHBOARDS.map(([name, gnetId, revision]) => [
							name,
							{ gnetId, revision, datasource: [{ name: "DS_PROMETHEUS", value: "prometheus" }] },
						]),
					),
				},
			},
		});

		this.gateway = new HTTPGateway(this, "gateway", { hostnames: [hostname] });
		this.route = new HttpRoute(this, "route", {
			spec: {
				parentRefs: this.gateway.refs.https,
				rules: [{ backendRefs: [{ name: "grafana", port: PORT }] }],
			},
		});
	}
}
