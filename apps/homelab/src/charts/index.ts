import { createContext } from "cdk-typed-context";
import { type ChartProps } from "cdk8s";
import { Construct } from "constructs";
import { ImageBuilder, setupImageBuilderContext } from "../constructs/image-builder";
import { SSOGate } from "../constructs/sso-gate";
import { setupConfigContext, type Config } from "../schema/config";
import { commonLabels } from "../utils/common-metadata";
import { setupEnvironmentContext, type Environment } from "../utils/environment";
import { AppsChartsConstruct } from "./apps";
import { CoreChartsConstruct } from "./core";
import { SystemChartsConstruct } from "./system";
import { setupCertificateStoreChartContext } from "./system/certificate-store";
import { setupFluxChartContext } from "./system/flux";
import { setupNamespacesChartContext } from "./system/namespaces";

const RootConstructContext = createContext<RootConstruct>("RootConstruct");
export function getRootConstruct(scope: Construct): RootConstruct {
	return RootConstructContext.get(scope);
}

/**
 * The system charts, for charts built after them (core, apps). Inside the system charts they're still being
 * constructed, so pass what's needed through props instead.
 */
export function getSystemCharts(scope: Construct): SystemChartsConstruct {
	// Assigned once SystemChartsConstruct's constructor returns, so it's unset while the system charts are built.
	const system: SystemChartsConstruct | undefined = getRootConstruct(scope).system;
	if (!system) {
		throw new Error(
			"System charts aren't available while they're being constructed: pass what you need through props.",
		);
	}
	return system;
}

/** The core charts, for charts built after them (apps). */
export function getCoreCharts(scope: Construct): CoreChartsConstruct {
	// Assigned once CoreChartsConstruct's constructor returns, like `system` above.
	const core: CoreChartsConstruct | undefined = getRootConstruct(scope).core;
	if (!core) {
		throw new Error("Core charts are only available to charts built after them: pass what you need through props.");
	}
	return core;
}

export interface RootConstructProps {
	config: Config;
	environment: Environment;
	defaultChartProps?: ChartProps;
	defaultNamespaceName?: string;
}

export class RootConstruct extends Construct {
	system: SystemChartsConstruct;
	core: CoreChartsConstruct;
	apps: AppsChartsConstruct;

	imageBuilder: ImageBuilder;

	constructor(
		scope: Construct,
		{ config, environment, defaultNamespaceName, defaultChartProps }: RootConstructProps,
	) {
		super(scope, "default");

		defaultChartProps = {
			...defaultChartProps,
			labels: { ...commonLabels.cdk(), ...defaultChartProps?.labels },
		};

		RootConstructContext.set(this, this);

		setupConfigContext(this, config);
		setupEnvironmentContext(this, environment);
		setupImageBuilderContext(this);
		setupNamespacesChartContext(this, { defaultNamespaceName });
		setupFluxChartContext(this);
		setupCertificateStoreChartContext(this);

		this.system = new SystemChartsConstruct(this, "sys", { defaultChartProps });
		this.core = new CoreChartsConstruct(this, "core", { defaultChartProps });
		this.apps = new AppsChartsConstruct(this, "apps", { defaultChartProps });

		// Longhorn's UI has no sign-in of its own, and Pocket ID only exists once the core charts do.
		if (this.system.longhorn) {
			new SSOGate(this.system.longhorn, "sso", {
				route: this.system.longhorn.route,
				hostname: this.system.longhorn.hostname,
				displayName: "Longhorn",
				logoName: "longhorn",
				allowedGroups: [],
			});
		}

		// The gateways and the tunnel are system charts, and Alloy, which receives traces, and Prometheus only exist once
		// the core charts do.
		const gateways = this.system.envoyGateway;
		if (this.core.logs) {
			gateways.traceTo(this.core.logs.otlpServiceRefFrom(gateways.namespace ?? "default"));
		}
		if (this.core.metrics) {
			gateways.allowScrapesFrom(this.core.metrics.prometheus.pods);
			this.system.cloudflareTunnel?.allowScrapesFrom(this.core.metrics.prometheus.pods);
		}

		this.imageBuilder = new ImageBuilder(this, "kbld-config", defaultChartProps);

		// Last, once every resource exists: resources a release's webhook validates wait for that release.
		this.system.orderAfterReleases(this);
	}
}
