import { Chart, type ChartProps } from "cdk8s";
import type { Construct } from "constructs";
import { BindServer, tsigKeyConfig } from "../../constructs/bind-server";
import { GeneratedSecret } from "../../constructs/generated-secret";
import { HelmRelease } from "../../constructs/helm-release";
import { GATEWAY_ACCESS_LABEL } from "../../constructs/virtual-host";
import { PasswordSpecEncoding } from "../../imports/generators.external-secrets.io";
import { getConfig } from "../../schema/config";
import { addNamespace } from "./namespaces";

const EXTERNAL_DNS_VERSION = "1.24.0";
const TSIG_KEY_NAME = "external-dns";

export interface LANDNSChartProps extends Omit<ChartProps, "namespace"> {
	/** prometheus-operator's CRDs: with them (`features.monitoring`), external-dns gets a ServiceMonitor. */
	monitoringCRDs?: HelmRelease;
}

/**
 * The LAN's DNS for the main domain: UniFi forwards the domain to `bind`, which external-dns fills with every app's
 * hostnames, pointing at the gateway's LAN address. Only the `lan` Gateways' hostnames (every app has one, public
 * ones too), so the LAN-only page's catch-all doesn't become a wildcard record.
 */
export class LANDNSChart extends Chart {
	/** The key external-dns signs its updates with. Generated: only BIND and external-dns need it. */
	tsigKey: GeneratedSecret<"secret", never, "key.conf">;
	bind: BindServer;
	externalDNS: HelmRelease;

	constructor(scope: Construct, id: string, { monitoringCRDs, ...props_ }: LANDNSChartProps) {
		const props = { ...props_, namespace: "lan-dns" };
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });
		const config = getConfig(this);
		const zone = config.domains.main.domain;

		this.tsigKey = new GeneratedSecret(this, "tsig-key", {
			keys: { secret: { encoding: PasswordSpecEncoding.BASE64 } },
			templates: { "key.conf": tsigKeyConfig(TSIG_KEY_NAME, "{{ .secret }}") },
		});

		this.bind = new BindServer(this, "bind", {
			zone,
			tsig: { name: TSIG_KEY_NAME, secret: this.tsigKey, configKey: "key.conf" },
			address: config.network.loadBalancer?.dnsAddress,
		});

		this.externalDNS = new HelmRelease(this, "external-dns", {
			repository: { url: "https://kubernetes-sigs.github.io/external-dns/" },
			chart: "external-dns",
			version: EXTERNAL_DNS_VERSION,
			dependsOn: monitoringCRDs ? [monitoringCRDs] : undefined,
			values: {
				provider: { name: "rfc2136" },
				sources: ["gateway-httproute"],
				// Deletes the records of routes that are gone, but only its own (the TXT registry's ownership records).
				policy: "sync",
				registry: "txt",
				txtOwnerId: "homelab",
				domainFilters: [zone],
				// The zone is empty after BIND restarts: resync soon after changes, not only every minute.
				triggerLoopOnEvent: true,
				env: [
					{
						// external-dns reads every flag from EXTERNAL_DNS_<FLAG> too.
						name: "EXTERNAL_DNS_RFC2136_TSIG_SECRET",
						valueFrom: { secretKeyRef: this.tsigKey.keyRef("secret") },
					},
				],
				extraArgs: [
					`--gateway-label-filter=${GATEWAY_ACCESS_LABEL}=lan`,
					`--rfc2136-host=${this.bind.service.name}.${props.namespace}.svc.cluster.local`,
					`--rfc2136-port=${this.bind.port}`,
					`--rfc2136-zone=${zone}`,
					`--rfc2136-tsig-keyname=${TSIG_KEY_NAME}`,
					"--rfc2136-tsig-secret-alg=hmac-sha256",
					// Reads the zone's records by transferring it, which BIND allows only with the key.
					"--rfc2136-tsig-axfr",
					// Routes don't set a TTL, and 0 would stop clients caching.
					"--rfc2136-min-ttl=60s",
				],
				serviceMonitor: { enabled: monitoringCRDs !== undefined },
			},
		});
	}
}
