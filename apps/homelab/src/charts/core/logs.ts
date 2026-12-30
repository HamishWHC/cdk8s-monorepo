import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import type { OTLPServiceRef } from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import { ReferenceGrant } from "../../imports/gateway.networking.k8s.io";
import { IntOrString, KubeService } from "../../imports/k8s";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "../system/namespaces";

const LOKI_VERSION = "22.8.1";
const ALLOY_VERSION = "1.17.0";
const LOKI_PORT = 3100;
const OTLP_GRPC_PORT = 4317;
const OTLP_HTTP_PORT = 4318;

/**
 * Alloy's OTLP gRPC endpoint for the kubelet and etcd, which run on the host network without the cluster's DNS: a fixed
 * address in the service subnet (Talos's default, 10.96.0.0/12), the same on every node. talos/patches/controlplane.yaml
 * uses it.
 */
export const NODE_OTLP_IP = "10.96.0.43";

export interface LogsChartProps extends NamespacedChartProps {
	/** prometheus-operator's CRDs, for the charts' ServiceMonitors. */
	monitoringCRDs: HelmRelease;
	/** Where Alloy forwards the traces it receives (Tempo's OTLP gRPC endpoint). */
	tempoOtlpEndpoint: string;
	/** @default "336h" (14 days) */
	retention?: string;
}

/**
 * Logs: Loki, as a single binary on a Longhorn volume, and Alloy on every node, which tails the pods' logs into it.
 * Alloy is also everything's OTLP endpoint for traces (`otlpGrpcAddress`, `otlpHttpEndpoint`), which it labels with Kubernetes metadata and
 * forwards to Tempo (the traces chart). Only with `features.monitoring`. See docs/observability.md.
 */
export class LogsChart extends Chart {
	/** For Grafana. */
	readonly lokiUrl: string;
	/** Where apps send traces: OTLP over gRPC (plaintext), as `host:port`. */
	readonly otlpGrpcAddress: string;
	/** Where apps send traces: OTLP over HTTP. */
	readonly otlpHttpEndpoint: string;
	loki: HelmRelease;
	alloy: HelmRelease;
	/** See `NODE_OTLP_IP`. */
	nodeOtlpService: KubeService;
	/** Lets Envoy Gateway's proxies in other namespaces send traces to Alloy, one per namespace. */
	private otlpGrants = new Map<string, ReferenceGrant>();

	constructor(scope: Construct, id: string, props: LogsChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });
		this.lokiUrl = `http://loki.${props.namespace}.svc:${LOKI_PORT}`;
		this.otlpGrpcAddress = `alloy.${props.namespace}.svc:${OTLP_GRPC_PORT}`;
		this.otlpHttpEndpoint = `http://alloy.${props.namespace}.svc:${OTLP_HTTP_PORT}`;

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
				monitoring: {
					serviceMonitor: { enabled: true },
					dashboards: { enabled: true, annotations: { grafana_folder: "loki" } },
				},
			},
		});

		this.alloy = new HelmRelease(this, "alloy", {
			repository: { url: "https://grafana.github.io/helm-charts" },
			chart: "alloy",
			version: ALLOY_VERSION,
			dependsOn: [props.monitoringCRDs],
			values: {
				alloy: {
					configMap: { content: alloyConfig(`${this.lokiUrl}/loki/api/v1/push`, props.tempoOtlpEndpoint) },
					extraPorts: [
						// Envoy Gateway speaks HTTP/2 to a backend only when its port says so.
						{
							name: "otlp-grpc",
							port: OTLP_GRPC_PORT,
							targetPort: OTLP_GRPC_PORT,
							protocol: "TCP",
							appProtocol: "kubernetes.io/h2c",
						},
						{ name: "otlp-http", port: OTLP_HTTP_PORT, targetPort: OTLP_HTTP_PORT, protocol: "TCP" },
					],
					// The kubelet writes pods' logs to the node's /var/log/pods. How far Alloy has read each file is kept on
					// the node too, so a restarted Alloy carries on rather than sending every file again.
					mounts: { varlog: true, extra: [{ name: "data", mountPath: "/var/lib/alloy" }] },
					storagePath: "/var/lib/alloy",
					extraEnv: [{ name: "NODE_NAME", valueFrom: { fieldRef: { fieldPath: "spec.nodeName" } } }],
					enableReporting: false,
				},
				controller: {
					type: "daemonset",
					volumes: {
						extra: [{ name: "data", hostPath: { path: "/var/lib/alloy", type: "DirectoryOrCreate" } }],
					},
				},
				serviceMonitor: { enabled: true },
			},
		});

		this.nodeOtlpService = new KubeService(this, "node-otlp", {
			metadata: {
				name: "alloy-node-otlp",
				// kapp adds its app label to selectors by default, which pods Helm made lack.
				annotations: { "kapp.k14s.io/disable-default-label-scoping-rules": "" },
			},
			spec: {
				clusterIp: NODE_OTLP_IP,
				// Each node's kubelet and etcd send to that node's Alloy.
				internalTrafficPolicy: "Local",
				selector: { "app.kubernetes.io/name": "alloy", "app.kubernetes.io/instance": "alloy" },
				ports: [
					{
						name: "otlp-grpc",
						port: OTLP_GRPC_PORT,
						targetPort: IntOrString.fromNumber(OTLP_GRPC_PORT),
						appProtocol: "kubernetes.io/h2c",
					},
				],
			},
		});
	}

	/** Alloy's OTLP gRPC Service, for an Envoy Gateway `EnvoyProxy` in `namespace` to send traces to. */
	otlpServiceRefFrom(namespace: string): OTLPServiceRef {
		const ns = this.namespace ?? "default";
		if (namespace !== ns && !this.otlpGrants.has(namespace)) {
			this.otlpGrants.set(
				namespace,
				new ReferenceGrant(this, `otlp-grant-${namespace}`, {
					metadata: { name: `alloy-otlp-from-${namespace}` },
					spec: {
						from: [{ group: "gateway.envoyproxy.io", kind: "EnvoyProxy", namespace }],
						to: [{ group: "", kind: "Service", name: "alloy" }],
					},
				}),
			);
		}
		return { name: "alloy", namespace: ns, port: OTLP_GRPC_PORT };
	}
}

/**
 * Alloy's pipelines: every container's log on this node, labelled with where it came from, into Loki; and traces from
 * anywhere, labelled with the pod that sent them, into Tempo.
 */
function alloyConfig(lokiPushUrl: string, tempoOtlpEndpoint: string) {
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

otelcol.receiver.otlp "default" {
  grpc {
    endpoint = "0.0.0.0:${OTLP_GRPC_PORT}"
  }
  http {
    endpoint = "0.0.0.0:${OTLP_HTTP_PORT}"
  }
  output {
    traces = [otelcol.processor.k8sattributes.default.input]
  }
}

otelcol.processor.k8sattributes "default" {
  extract {
    metadata = ["k8s.namespace.name", "k8s.pod.name", "k8s.deployment.name", "k8s.statefulset.name", "k8s.daemonset.name", "k8s.node.name"]
  }
  output {
    traces = [otelcol.processor.batch.default.input]
  }
}

otelcol.processor.batch "default" {
  output {
    traces = [otelcol.exporter.otlp.tempo.input]
  }
}

otelcol.exporter.otlp "tempo" {
  client {
    endpoint = "${tempoOtlpEndpoint}"
    tls {
      insecure = true
    }
  }
}
`;
}
