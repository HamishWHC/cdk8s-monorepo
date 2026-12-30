import { Construct } from "constructs";
import { IntOrString, KubeService } from "../imports/k8s";
import {
	ScrapeConfig,
	ScrapeConfigSpecKubernetesSdConfigsRole,
	ScrapeConfigSpecRelabelingsAction,
	ServiceMonitor,
	ServiceMonitorSpecEndpointsScheme,
} from "../imports/monitoring.coreos.com";

const SERVICE_ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount";

/** Talos's static pods, which serve metrics on the host network once bound to every address (talos/patches/controlplane.yaml). */
const COMPONENTS = [
	{ name: "kube-controller-manager", port: 10257 },
	{ name: "kube-scheduler", port: 10259 },
];

/**
 * Scrapes the control plane: the API server, controller manager and scheduler, and etcd. etcd is a Talos service
 * rather than a pod, so it's found through the control plane nodes.
 */
export class ControlPlaneMonitors extends Construct {
	apiServer: ServiceMonitor;
	services: KubeService[] = [];
	monitors: ServiceMonitor[] = [];
	etcd: ScrapeConfig;

	constructor(scope: Construct, id: string) {
		super(scope, id);

		this.apiServer = new ServiceMonitor(this, "kube-apiserver", {
			metadata: { name: "kube-apiserver" },
			spec: {
				namespaceSelector: { matchNames: ["default"] },
				selector: { matchLabels: { component: "apiserver", provider: "kubernetes" } },
				jobLabel: "component",
				endpoints: [
					{
						port: "https",
						scheme: ServiceMonitorSpecEndpointsScheme.HTTPS,
						bearerTokenFile: `${SERVICE_ACCOUNT}/token`,
						tlsConfig: { caFile: `${SERVICE_ACCOUNT}/ca.crt`, serverName: "kubernetes" },
					},
				],
			},
		});

		for (const { name, port } of COMPONENTS) {
			const labels = { "app.kubernetes.io/name": name };
			// Static pods have no Service, so this gives the ServiceMonitor one to find them by.
			this.services.push(
				new KubeService(this, `${name}-service`, {
					metadata: {
						name,
						namespace: "kube-system",
						labels,
						// kapp adds its app label to selectors by default, which pods it didn't create (these are Talos's) lack.
						annotations: { "kapp.k14s.io/disable-default-label-scoping-rules": "" },
					},
					spec: {
						clusterIp: "None",
						selector: { "k8s-app": name },
						ports: [{ name: "https-metrics", port, targetPort: IntOrString.fromNumber(port) }],
					},
				}),
			);
			this.monitors.push(
				new ServiceMonitor(this, name, {
					metadata: { name },
					spec: {
						namespaceSelector: { matchNames: ["kube-system"] },
						selector: { matchLabels: labels },
						jobLabel: "app.kubernetes.io/name",
						endpoints: [
							{
								port: "https-metrics",
								scheme: ServiceMonitorSpecEndpointsScheme.HTTPS,
								bearerTokenFile: `${SERVICE_ACCOUNT}/token`,
								// They serve self-signed certificates.
								tlsConfig: { insecureSkipVerify: true },
							},
						],
					},
				}),
			);
		}

		this.etcd = new ScrapeConfig(this, "etcd", {
			metadata: { name: "etcd" },
			spec: {
				jobName: "etcd",
				kubernetesSdConfigs: [{ role: ScrapeConfigSpecKubernetesSdConfigsRole.NODE }],
				relabelings: [
					{
						action: ScrapeConfigSpecRelabelingsAction.KEEP,
						sourceLabels: ["__meta_kubernetes_node_labelpresent_node_role_kubernetes_io_control_plane"],
						regex: "true",
					},
					{
						action: ScrapeConfigSpecRelabelingsAction.REPLACE,
						sourceLabels: ["__meta_kubernetes_node_address_InternalIP"],
						targetLabel: "__address__",
						replacement: "$1:2381",
					},
					{
						action: ScrapeConfigSpecRelabelingsAction.REPLACE,
						sourceLabels: ["__meta_kubernetes_node_name"],
						targetLabel: "node",
					},
				],
			},
		});
	}
}
