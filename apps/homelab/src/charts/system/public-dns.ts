import { Chart, Include, type ChartProps } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { SharedSecret } from "../../constructs/shared-secret";
import { getConfig } from "../../schema/config";
import { makeExternalDNS } from "../../utils/dns";
import type { CloudflareChart } from "./cloudflare";
import { addNamespace } from "./namespaces";

const EXTERNAL_DNS_VERSION = "1.24.0";
const CRDS_URL =
	"https://raw.githubusercontent.com/kubernetes-sigs/external-dns/v0.24.0/config/crd/standard/dnsendpoints.externaldns.k8s.io.yaml";

export interface PublicDNSChartProps extends Omit<ChartProps, "namespace"> {
	cloudflare: CloudflareChart;
	/** The tunnel's 1Password item (`CloudflareTunnelChart`), for its ID. */
	tunnel: SharedSecret<"token" | "tunnelId">;
	/** prometheus-operator's CRDs: with them (`features.monitoring`), external-dns gets a ServiceMonitor. */
	monitoringCRDs?: HelmRelease;
}

/**
 * Public DNS in Cloudflare: external-dns publishes the DNSEndpoints (`VirtualHost`'s public records) as proxied CNAMEs
 * to the tunnel. The records have no target, so they get `--default-targets`, built from the tunnel's ID in
 * 1Password: no ID in the repo or the manifests.
 */
export class PublicDNSChart extends Chart {
	/** external-dns's DNSEndpoint CRD. */
	crds: Include;
	externalDNS: HelmRelease;

	constructor(scope: Construct, id: string, { cloudflare, tunnel, monitoringCRDs, ...props_ }: PublicDNSChartProps) {
		const props = { ...props_, namespace: "public-dns" };
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });
		const { domain, credentials } = getConfig(this).domains.main;
		if (!credentials) throw new Error(`Public DNS needs DNS credentials for ${domain}.`);

		this.crds = new Include(this, "crds", { url: CRDS_URL });

		const provider = makeExternalDNS(this, credentials, { cloudflare: cloudflare.token });
		const tunnelCopy = tunnel.copyToNamespace(this, "tunnel");
		this.externalDNS = new HelmRelease(this, "external-dns", {
			repository: { url: "https://kubernetes-sigs.github.io/external-dns/" },
			chart: "external-dns",
			version: EXTERNAL_DNS_VERSION,
			dependsOn: monitoringCRDs ? [monitoringCRDs] : undefined,
			values: {
				provider: { name: provider.provider },
				sources: ["crd"],
				// Deletes the records of apps that are gone, but only its own (the TXT registry's ownership records).
				policy: "sync",
				registry: "txt",
				txtOwnerId: "homelab",
				domainFilters: [domain],
				triggerLoopOnEvent: true,
				env: [
					...provider.env,
					{ name: "TUNNEL_ID", valueFrom: { secretKeyRef: tunnelCopy.keyRef("tunnelId") } },
					// Kubernetes expands $(TUNNEL_ID), defined above. external-dns reads every flag from EXTERNAL_DNS_<FLAG>.
					{ name: "EXTERNAL_DNS_DEFAULT_TARGETS", value: "$(TUNNEL_ID).cfargotunnel.com" },
				],
				extraArgs: [...provider.extraArgs, "--cloudflare-proxied"],
				serviceMonitor: { enabled: monitoringCRDs !== undefined },
			},
		});
	}
}
