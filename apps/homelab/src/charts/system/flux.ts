import { createContext } from "cdk-typed-context";
import { ApiObject, Chart, Include, JsonPatch } from "cdk8s";
import type { Construct } from "constructs";
import { PodMonitor } from "../../imports/monitoring.coreos.com";
import { HelmRepository } from "../../imports/source.toolkit.fluxcd.io";
import { getConfig } from "../../schema/config";
import { sanitiseRFC1123Label } from "../../utils/sanitise-rfc1123-label";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "v2.10.2";
const INSTALL_URL = `https://github.com/fluxcd/flux2/releases/download/${VERSION}/install.yaml`;

interface ControllerPorts {
	storage?: number;
	metrics: number;
	health: number;
}

/**
 * The Flux controllers installed (only what HelmReleases need), and their host ports: they run on the host network
 * (see below), where Flux's defaults (8080, 9090, 9440) would clash between them and with anything else on the node.
 */
const CONTROLLERS = new Map<string, ControllerPorts>([
	["source-controller", { storage: 9790, metrics: 9791, health: 9792 }],
	["helm-controller", { metrics: 9793, health: 9794 }],
]);

export const FluxChartContext = createContext<{ chart: FluxChart | null }>("FluxChart", {
	errorOnMissing: "`FluxChart` has not been setup for this construct tree.",
});

export function setupFluxChartContext(scope: Construct) {
	FluxChartContext.set(scope, { chart: null });
}

/** The shared `HelmRepository` for a chart repository URL, created on first use. */
export function getOrCreateHelmRepository(scope: Construct, url: string): HelmRepository {
	const ctx = FluxChartContext.get(scope);
	if (!ctx.chart) {
		throw new Error("`FluxChart` has not been setup for this construct tree.");
	}
	return ctx.chart.getOrCreateHelmRepository(url);
}

/**
 * Flux's source-controller and helm-controller, which install every Helm chart in the cluster (see the `HelmRelease`
 * construct).
 *
 * They run on the host network, because they have to install Cilium, the CNI: until it runs, pods get no network, and
 * with kube-proxy disabled not even the Kubernetes Service works. So they reach the API server through KubePrism
 * (`localhost:7445`, as Cilium does), resolve names with the node's resolver, tolerate not-ready nodes, and
 * helm-controller fetches charts from source-controller at its node's address.
 */
export class FluxChart extends Chart {
	install: Include;
	kappConfig: ApiObject;
	repositories = new Map<string, HelmRepository>();
	/** The controllers' metrics, with `features.monitoring`. */
	monitor?: PodMonitor;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		// Host networking is forbidden by Talos's default PodSecurity level (baseline).
		addNamespace(this, { name: props.namespace, labels: { "pod-security.kubernetes.io/enforce": "privileged" } });

		const ctx = FluxChartContext.get(scope);
		if (ctx.chart) {
			throw new Error("`FluxChart` has already been setup for this construct tree.");
		}
		ctx.chart = this;

		this.install = new Include(this, "install", { url: INSTALL_URL });
		for (const object of this.install.apiObjects) {
			if (!keep(object)) {
				this.install.node.tryRemoveChild(object.node.id);
			} else if (object.kind === "Deployment") {
				patchController(object);
			}
		}

		// kapp waits for Flux's resources to be ready, so `kapp deploy` finishes when every chart is installed, and
		// resources can be ordered after a release (see `after` in constructs/helm-release.ts).
		this.kappConfig = new ApiObject(this, "kapp-config", {
			apiVersion: "kapp.k14s.io/v1alpha1",
			kind: "Config",
			waitRules: [
				{
					supportsObservedGeneration: true,
					conditionMatchers: [
						{ type: "Stalled", status: "True", failure: true },
						{ type: "Ready", status: "True", success: true },
					],
					resourceMatchers: [
						{ apiVersionKindMatcher: { apiVersion: "helm.toolkit.fluxcd.io/v2", kind: "HelmRelease" } },
						{
							apiVersionKindMatcher: {
								apiVersion: "source.toolkit.fluxcd.io/v1",
								kind: "HelmRepository",
							},
						},
						{ apiVersionKindMatcher: { apiVersion: "source.toolkit.fluxcd.io/v1", kind: "OCIRepository" } },
					],
				},
			],
		});

		if (getConfig(this).features.monitoring.enable) {
			this.monitor = new PodMonitor(this, "monitor", {
				metadata: { name: "flux" },
				spec: {
					selector: { matchLabels: { "app.kubernetes.io/part-of": "flux" } },
					podMetricsEndpoints: [{ port: "http-prom" }],
				},
			});
		}
	}

	getOrCreateHelmRepository(url: string): HelmRepository {
		let repository = this.repositories.get(url);
		if (!repository) {
			const name = sanitiseRFC1123Label(new URL(url).host.replace(/^www\./, ""));
			repository = new HelmRepository(this, `repository-${name}`, {
				metadata: { name },
				spec: { url, interval: "1h" },
			});
			this.repositories.set(url, repository);
		}
		return repository;
	}
}

/** Whether to keep an object from Flux's install manifest. */
function keep(object: ApiObject): boolean {
	switch (object.kind) {
		// The Namespace comes from the namespaces chart, with its PodSecurity label.
		case "Namespace":
			return false;
		// Host-network pods ignore NetworkPolicies, and they'd only restrict the controllers dropped here.
		case "NetworkPolicy":
			return false;
		case "CustomResourceDefinition":
			return object.name.endsWith(".source.toolkit.fluxcd.io") || object.name.endsWith(".helm.toolkit.fluxcd.io");
		case "ServiceAccount":
		case "Deployment":
		case "Service":
			return CONTROLLERS.has(object.name);
		default:
			return true;
	}
}

function patchController(object: ApiObject) {
	const name = object.name;
	const ports = CONTROLLERS.get(name);
	if (!ports) {
		throw new Error(`No ports for Flux controller ${name}`);
	}
	const container = "/spec/template/spec/containers/0";

	const args = [
		"--watch-all-namespaces",
		"--log-level=info",
		"--log-encoding=json",
		"--enable-leader-election",
		`--metrics-addr=:${ports.metrics}`,
		`--health-addr=:${ports.health}`,
		...(ports.storage
			? [
					"--storage-path=/data",
					`--storage-addr=:${ports.storage}`,
					`--storage-adv-addr=$(HOST_IP):${ports.storage}`,
				]
			: []),
	];
	const env = [
		{ name: "RUNTIME_NAMESPACE", valueFrom: { fieldRef: { fieldPath: "metadata.namespace" } } },
		{ name: "HOST_IP", valueFrom: { fieldRef: { fieldPath: "status.hostIP" } } },
		{ name: "KUBERNETES_SERVICE_HOST", value: "localhost" },
		{ name: "KUBERNETES_SERVICE_PORT", value: "7445" },
		{
			name: "GOMEMLIMIT",
			valueFrom: { resourceFieldRef: { containerName: "manager", resource: "limits.memory" } },
		},
		...(name === "source-controller" ? [{ name: "TUF_ROOT", value: "/tmp/.sigstore" }] : []),
	];
	const containerPorts = [
		...(ports.storage ? [{ containerPort: ports.storage, name: "http", protocol: "TCP" }] : []),
		{ containerPort: ports.metrics, name: "http-prom", protocol: "TCP" },
		{ containerPort: ports.health, name: "healthz", protocol: "TCP" },
	];

	object.addJsonPatch(
		JsonPatch.add("/spec/template/spec/hostNetwork", true),
		JsonPatch.add("/spec/template/spec/dnsPolicy", "Default"),
		JsonPatch.add("/spec/template/spec/tolerations", [
			{ key: "node.kubernetes.io/not-ready", operator: "Exists", effect: "NoSchedule" },
		]),
		// Not `--events-addr`: there's no notification-controller.
		JsonPatch.replace(`${container}/args`, args),
		JsonPatch.replace(`${container}/env`, env),
		JsonPatch.replace(`${container}/ports`, containerPorts),
	);
}
