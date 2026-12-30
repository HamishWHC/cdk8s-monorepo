import { Construct } from "constructs";
import { KubeClusterRole, KubeClusterRoleBinding, KubeServiceAccount } from "../imports/k8s";
import {
	Prometheus as PrometheusResource,
	PrometheusSpecStorageVolumeClaimTemplateSpecResourcesRequests,
} from "../imports/monitoring.coreos.com";
import { namespaceOf } from "../charts/system/namespaces";
import type { StorageClassName } from "../utils/storage-class-names";

const PORT = 9090;

export interface PrometheusProps {
	/** @default "30d" */
	retention?: string;
	/** The TSDB volume's size. @default "50Gi" */
	storage?: string;
}

/**
 * A Prometheus run by prometheus-operator (charts/system/prometheus-operator.ts) that scrapes every `ServiceMonitor`,
 * `PodMonitor`, `Probe` and `ScrapeConfig` and evaluates every `PrometheusRule`, in any namespace.
 */
export class Prometheus extends Construct {
	/** For Grafana and anything else that queries it. The operator creates the `prometheus-operated` Service. */
	readonly url: string;
	serviceAccount: KubeServiceAccount;
	clusterRole: KubeClusterRole;
	clusterRoleBinding: KubeClusterRoleBinding;
	prometheus: PrometheusResource;

	constructor(scope: Construct, id: string, props: PrometheusProps = {}) {
		super(scope, id);

		const name = "prometheus";
		const namespace = namespaceOf(this);
		this.url = `http://prometheus-operated.${namespace}.svc:${PORT}`;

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
				serviceAccountName: this.serviceAccount.name,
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
	}
}
