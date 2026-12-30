import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "../system/namespaces";

const LOKI_VERSION = "22.8.1";
const ALLOY_VERSION = "1.17.0";
const LOKI_PORT = 3100;

export interface LogsChartProps extends NamespacedChartProps {
	/** prometheus-operator's CRDs, for the charts' ServiceMonitors. */
	monitoringCRDs: HelmRelease;
	/** @default "336h" (14 days) */
	retention?: string;
}

/**
 * Logs: Loki, as a single binary on a Longhorn volume, and Alloy on every node, which tails the pods' logs into it.
 * Only with `features.monitoring`. See docs/observability.md.
 */
export class LogsChart extends Chart {
	/** For Grafana. */
	readonly lokiUrl: string;
	loki: HelmRelease;
	alloy: HelmRelease;

	constructor(scope: Construct, id: string, props: LogsChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });
		this.lokiUrl = `http://loki.${props.namespace}.svc:${LOKI_PORT}`;

		this.loki = new HelmRelease(this, "loki", {
			repository: { url: "https://grafana-community.github.io/helm-charts" },
			chart: "loki",
			version: LOKI_VERSION,
			dependsOn: [props.monitoringCRDs],
			values: {
				deploymentMode: "Monolithic",
				loki: {
					// One tenant: everything is mine.
					auth_enabled: false,
					commonConfig: { replication_factor: 1 },
					// Until the NAS's S3 exists (see the TODO).
					storage: { type: "filesystem" },
					schemaConfig: {
						configs: [
							{
								from: "2026-12-01",
								store: "tsdb",
								object_store: "filesystem",
								schema: "v13",
								index: { prefix: "index_", period: "24h" },
							},
						],
					},
					limits_config: { retention_period: props.retention ?? "336h" },
					compactor: { retention_enabled: true, delete_request_store: "filesystem" },
				},
				singleBinary: { replicas: 1, persistence: { storageClass: "replicated", size: "50Gi" } },
				// The simple-scalable targets, which the single binary replaces.
				read: { replicas: 0 },
				write: { replicas: 0 },
				backend: { replicas: 0 },
				// Alloy and Grafana talk to Loki's Service directly, and a single binary needs no caches.
				gateway: { enabled: false },
				chunksCache: { enabled: false },
				resultsCache: { enabled: false },
				lokiCanary: { enabled: false },
				test: { enabled: false },
				monitoring: { serviceMonitor: { enabled: true }, dashboards: { enabled: true } },
			},
		});

		this.alloy = new HelmRelease(this, "alloy", {
			repository: { url: "https://grafana.github.io/helm-charts" },
			chart: "alloy",
			version: ALLOY_VERSION,
			dependsOn: [props.monitoringCRDs],
			values: {
				alloy: {
					configMap: { content: alloyConfig(`${this.lokiUrl}/loki/api/v1/push`) },
					// The kubelet writes pods' logs to the node's /var/log/pods.
					mounts: { varlog: true },
					extraEnv: [{ name: "NODE_NAME", valueFrom: { fieldRef: { fieldPath: "spec.nodeName" } } }],
					enableReporting: false,
				},
				controller: { type: "daemonset" },
				serviceMonitor: { enabled: true },
			},
		});
	}
}

/** Alloy's pipeline: every container's log on this node, labelled with where it came from, into Loki. */
function alloyConfig(lokiPushUrl: string) {
	return `
discovery.kubernetes "pods" {
  role = "pod"
  selectors {
    role  = "pod"
    field = "spec.nodeName=" + sys.env("NODE_NAME")
  }
}

discovery.relabel "pods" {
  targets = discovery.kubernetes.pods.targets
  rule {
    source_labels = ["__meta_kubernetes_namespace"]
    target_label  = "namespace"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_name"]
    target_label  = "pod"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_container_name"]
    target_label  = "container"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_node_name"]
    target_label  = "node"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_label_app_kubernetes_io_name", "__meta_kubernetes_pod_label_app", "__meta_kubernetes_pod_container_name"]
    regex         = "^;*([^;]+).*$"
    target_label  = "app"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_uid", "__meta_kubernetes_pod_container_name"]
    separator     = "/"
    target_label  = "__path__"
    replacement   = "/var/log/pods/*$1/*.log"
  }
}

local.file_match "pods" {
  path_targets = discovery.relabel.pods.output
}

loki.source.file "pods" {
  targets    = local.file_match.pods.targets
  forward_to = [loki.process.pods.receiver]
}

loki.process "pods" {
  stage.cri {}
  forward_to = [loki.write.default.receiver]
}

loki.write "default" {
  endpoint {
    url = "${lokiPushUrl}"
  }
}
`;
}
