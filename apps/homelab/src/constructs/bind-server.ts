import { Duration } from "cdk8s";
import { ConfigMap, Deployment, Probe, Protocol, Secret, Service, ServiceType, Volume } from "cdk8s-plus-37";
import { Construct } from "constructs";
import {
	CiliumNetworkPolicy,
	CiliumNetworkPolicySpecIngressFromEntities,
	CiliumNetworkPolicySpecIngressToPortsPortsProtocol,
} from "../imports/network-policy-cilium.io";
import { reloadOnChange } from "../charts/system/reloader";
import { containerDefaults } from "../utils/container-defaults";
import { workloadDefaults } from "../utils/pod-defaults";
import type { SecretSource } from "./secret-source";

// Canonical's image: multi-arch, unlike ISC's (amd64 only), so it runs on local clusters too.
const IMAGE = "ubuntu/bind9:9.20-26.04_stable";
// The BIND image has no shell, so another copies the zone file into place.
const INIT_IMAGE = "busybox:1.37";
/** Unprivileged, so not 53: the Service maps 53 to it. */
const CONTAINER_PORT = 5353;
const ZONE_DIR = "/var/lib/bind";
const TSIG_DIR = "/etc/bind/tsig";
const TSIG_ALGORITHM = "hmac-sha256";
/** busybox runs as root by default, which the non-root rule refuses. Both use the same user, so BIND can write the copied zone file. */
const SECURITY_CONTEXT = { user: 65532, group: 65532 };

/**
 * A BIND `key` statement, for a Secret key `tsig.configKey` names. `secret` is the key's base64 value, or a template
 * that fills it in (e.g. `GeneratedSecret`'s `{{ .secret }}`).
 */
export function tsigKeyConfig(name: string, secret: string) {
	return `key "${name}" { algorithm ${TSIG_ALGORITHM}; secret "${secret}"; };\n`;
}

export interface BindServerProps {
	/** The zone it's authoritative for, e.g. `homelab.example.com`. */
	zone: string;
	/** The one key allowed to change the zone and transfer it (which external-dns needs to read its records). */
	tsig: {
		/** The key's name, as in its `key` statement. */
		name: string;
		/** The Secret holding the `key` statement (`tsigKeyConfig`). */
		secret: SecretSource;
		configKey: string;
	};
	/** The Service's LoadBalancer address, from Cilium's LB IPAM. @default one from the pool (or a node's, locally) */
	address?: string;
}

/**
 * An authoritative DNS server for one zone, which only `tsig`'s key may update (RFC2136), e.g. external-dns.
 *
 * The zone starts empty on every start, in memory: whatever updates it must restore its records, as external-dns does
 * each sync. It doesn't recurse, so it answers nothing outside the zone.
 */
export class BindServer extends Construct {
	readonly zone: string;
	readonly port = 53;
	config: ConfigMap;
	deployment: Deployment;
	service: Service;
	/** DNS from anywhere: it's the LAN's, through the LoadBalancer. Updates need the key anyway. */
	ingress: CiliumNetworkPolicy;

	constructor(scope: Construct, id: string, props: BindServerProps) {
		super(scope, id);
		this.zone = props.zone;
		const zoneFile = `${ZONE_DIR}/${props.zone}.zone`;

		this.config = new ConfigMap(this, "config", {
			data: {
				"named.conf": namedConf(props.zone, zoneFile, props.tsig.name),
				// Only the SOA and NS records it needs to load. NS has to name a host, but nothing looks it up: UniFi
				// forwards to the address directly.
				zone: [
					"$TTL 60",
					"@\tSOA\tns hostmaster ( 1 3600 600 604800 60 )",
					"\tNS\tns",
					`ns\tA\t${props.address ?? "127.0.0.1"}`,
					"",
				].join("\n"),
			},
		});

		const configVolume = Volume.fromConfigMap(this, "config-volume", this.config);
		const tsigVolume = Volume.fromSecret(
			this,
			"tsig-volume",
			Secret.fromSecretName(this, "tsig-secret", props.tsig.secret.secretName),
			{ items: { [props.tsig.configKey]: { path: "key.conf" } } },
		);
		const zoneVolume = Volume.fromEmptyDir(this, "zone-volume", "zone");
		const cacheVolume = Volume.fromEmptyDir(this, "cache-volume", "cache");

		this.deployment = new Deployment(this, "deployment", {
			replicas: 1,
			containers: [
				{
					name: "bind",
					image: IMAGE,
					// Straight to named, rather than the image's Pebble service manager. `-g`: foreground, logs to stderr.
					command: ["/usr/sbin/named", "-g", "-c", "/etc/bind/named.conf"],
					ports: [
						{ name: "dns-udp", number: CONTAINER_PORT, protocol: Protocol.UDP },
						{ name: "dns-tcp", number: CONTAINER_PORT, protocol: Protocol.TCP },
					],
					readiness: Probe.fromTcpSocket({ port: CONTAINER_PORT, periodSeconds: Duration.seconds(5) }),
					liveness: Probe.fromTcpSocket({ port: CONTAINER_PORT, failureThreshold: 6 }),
					volumeMounts: [
						{ path: "/etc/bind/named.conf", volume: configVolume, subPath: "named.conf", readOnly: true },
						{ path: TSIG_DIR, volume: tsigVolume, readOnly: true },
						{ path: ZONE_DIR, volume: zoneVolume },
						{ path: "/var/cache/bind", volume: cacheVolume },
					],
					securityContext: SECURITY_CONTEXT,
					...containerDefaults(this),
				},
			],
			...workloadDefaults(this),
		});
		this.deployment.addInitContainer({
			name: "zone",
			image: INIT_IMAGE,
			command: ["cp", "/template/zone", zoneFile],
			volumeMounts: [
				{ path: "/template", volume: configVolume, readOnly: true },
				{ path: ZONE_DIR, volume: zoneVolume },
			],
			securityContext: SECURITY_CONTEXT,
			...containerDefaults(this),
		});
		reloadOnChange(this.deployment);

		this.service = new Service(this, "service", {
			type: ServiceType.LOAD_BALANCER,
			selector: this.deployment,
			ports: [
				{ name: "dns-udp", port: this.port, targetPort: CONTAINER_PORT, protocol: Protocol.UDP },
				{ name: "dns-tcp", port: this.port, targetPort: CONTAINER_PORT, protocol: Protocol.TCP },
			],
		});
		if (props.address) {
			this.service.metadata.addAnnotation("lbipam.cilium.io/ips", props.address);
		}

		this.ingress = new CiliumNetworkPolicy(this, "ingress", {
			metadata: {},
			spec: {
				endpointSelector: { matchLabels: this.deployment.matchLabels },
				ingress: [
					{
						fromEntities: [CiliumNetworkPolicySpecIngressFromEntities.ALL],
						toPorts: [
							{
								ports: [
									CiliumNetworkPolicySpecIngressToPortsPortsProtocol.UDP,
									CiliumNetworkPolicySpecIngressToPortsPortsProtocol.TCP,
								].map((protocol) => ({ port: String(CONTAINER_PORT), protocol })),
							},
						],
					},
				],
			},
		});
	}
}

function namedConf(zone: string, zoneFile: string, keyName: string) {
	return `options {
	directory "/var/cache/bind";
	listen-on port ${CONTAINER_PORT} { any; };
	listen-on-v6 { none; };
	pid-file none;
	session-keyfile none;
	recursion no;
	allow-transfer { none; };
	notify no;
	version none;
	dnssec-validation no;
};

// No rndc.
controls {};

include "${TSIG_DIR}/key.conf";

zone "${zone}" {
	type primary;
	file "${zoneFile}";
	update-policy { grant ${keyName} zonesub ANY; };
	allow-transfer { key ${keyName}; };
};
`;
}
