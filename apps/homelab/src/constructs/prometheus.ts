import type { Include } from "cdk8s";
import { Construct } from "constructs";
import { KubeClusterRole, KubeClusterRoleBinding, KubeServiceAccount } from "../imports/k8s";
import {
	PodMonitor,
	Prometheus as PrometheusResource,
	PrometheusSpecAlertingAlertmanagersPort,
	PrometheusSpecStorageVolumeClaimTemplateSpecResourcesRequests,
} from "../imports/monitoring.coreos.com";
import { namespaceOf } from "../charts/system/namespaces";
import type { PodSelector } from "../utils/types";
import { kubePrometheusRules } from "../utils/kube-prometheus";
import type { StorageClassName } from "../utils/storage-class-names";

const PORT = 9090;

export interface PrometheusProps {
	/** @default "30d" */
	retention?: string;
	/** The TSDB volume's size. @default "50Gi" */
	storage?: string;
	/** Accept remote writes at `<url>/api/v1/write`, e.g. from Tempo's metrics generator. @default false */
	remoteWriteReceiver?: boolean;
	/** Where firing alerts go. @default nowhere */
	alertmanager?: { name: string; namespace: string; port: string };
}

/**
 * A Prometheus run by prometheus-operator (charts/system/prometheus-operator.ts) that scrapes every `ServiceMonitor`,
 * `PodMonitor`, `Probe` and `ScrapeConfig` and evaluates every `PrometheusRule`, in any namespace.
 */
export class Prometheus extends Construct {
	/** For Grafana and anything else that queries it. The operator creates the `prometheus-operated` Service. */
	readonly url: string;
	readonly remoteWriteUrl: string;
	/** Prometheus's pods, for network policies to let it scrape. */
	readonly pods: PodSelector;
	serviceAccount: KubeServiceAccount;
	clusterRole: KubeClusterRole;
	clusterRoleBinding: KubeClusterRoleBinding;
	prometheus: PrometheusResource;
	/** Prometheus scrapes itself, as the job `prometheus`, with kube-prometheus's alerts for it. */
	monitor: PodMonitor;
	rules: Include;

	constructor(scope: Construct, id: string, props: PrometheusProps = {}) {
		super(scope, id);

		const name = "prometheus";
		const namespace = namespaceOf(this);
		this.url = `http://prometheus-operated.${namespace}.svc:${PORT}`;
		this.remoteWriteUrl = `${this.url}/api/v1/write`;
		this.pods = { namespace, labels: { "app.kubernetes.io/name": name, "app.kubernetes.io/instance": name } };

		this.serviceAccount = new KubeServiceAccount(this, "service-account", { metadata: { name } });
		// What it needs to discover targets, and to scrape the kubelet and `/metrics` on the API server.
		this.clusterRole = new KubeClusterRole(this, "cluster-role", {
			metadata: { name },
			rules: [
				{
					apiGroups: [""],
					resources: ["nodes", "nodes/metrics", "services", "endpoints", "pods"],
					verbs: ["get", "list", "watch"],
				},
				{ apiGroups: ["discovery.k8s.io"], resources: ["endpointslices"], verbs: ["get", "list", "watch"] },
				{ apiGroups: ["networking.k8s.io"], resources: ["ingresses"], verbs: ["get", "list", "watch"] },
				{ apiGroups: [""], resources: ["configmaps"], verbs: ["get"] },
				{ nonResourceUrLs: ["/metrics", "/metrics/slis"], verbs: ["get"] },
			],
		});
		this.clusterRoleBinding = new KubeClusterRoleBinding(this, "cluster-role-binding", {
			metadata: { name },
			roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name: this.clusterRole.name },
			subjects: [{ kind: "ServiceAccount", name: this.serviceAccount.name, namespace }],
		});

		const everything = {};
		this.prometheus = new PrometheusResource(this, "default", {
			metadata: { name },
			spec: {
				replicas: 1,
				enableRemoteWriteReceiver: props.remoteWriteReceiver ?? false,
				// Exemplars link metrics to the traces they came from (e.g. Hubble's HTTP metrics, Tempo's span metrics).
				enableFeatures: ["exemplar-storage"],
				serviceAccountName: this.serviceAccount.name,
				alerting: props.alertmanager
					? {
							alertmanagers: [
								{
									...props.alertmanager,
									port: PrometheusSpecAlertingAlertmanagersPort.fromString(props.alertmanager.port),
								},
							],
						}
					: undefined,
				retention: props.retention ?? "30d",
				storage: {
					volumeClaimTemplate: {
						spec: {
							storageClassName: "replicated" satisfies StorageClassName,
							accessModes: ["ReadWriteOnce"],
							resources: {
								requests: {
									storage: PrometheusSpecStorageVolumeClaimTemplateSpecResourcesRequests.fromString(
										props.storage ?? "50Gi",
									),
								},
							},
						},
					},
				},
				// An empty selector matches everything, in every namespace.
				serviceMonitorSelector: everything,
				serviceMonitorNamespaceSelector: everything,
				podMonitorSelector: everything,
				podMonitorNamespaceSelector: everything,
				probeSelector: everything,
				probeNamespaceSelector: everything,
				scrapeConfigSelector: everything,
				scrapeConfigNamespaceSelector: everything,
				ruleSelector: everything,
				ruleNamespaceSelector: everything,
				securityContext: { runAsNonRoot: true, runAsUser: 65534, runAsGroup: 65534, fsGroup: 65534 },
			},
		});

		this.monitor = selfMonitor(this, "prometheus", name);
		this.rules = kubePrometheusRules(this, "rules", "prometheus", { "prometheus-k8s": "prometheus" });
	}
}

/**
 * A `PodMonitor` for a Prometheus or Alertmanager the operator runs, named `app` (the `job`), and its config reloader.
 */
export function selfMonitor(scope: Construct, app: "prometheus" | "alertmanager", instance: string): PodMonitor {
	return new PodMonitor(scope, "monitor", {
		metadata: { name: instance },
		spec: {
			selector: { matchLabels: { "app.kubernetes.io/name": app, "app.kubernetes.io/instance": instance } },
			jobLabel: "app.kubernetes.io/name",
			podMetricsEndpoints: [{ port: "web" }, { port: "reloader-web" }],
		},
	});
}
