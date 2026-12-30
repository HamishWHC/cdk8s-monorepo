import { createContext } from "cdk-typed-context";
import type { Construct } from "constructs";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { APP_ROOT } from "../../utils/paths";
import { ACMEConfig, DomainConfig } from "./dns";
import { featureToggle } from "./utils";

export const Config = z.object({
	dns: featureToggle({}),
	publicAccess: featureToggle({
		lanOnlyPage: z
			.boolean()
			.default(true)
			.describe(
				'Whether LAN-only apps also get a public DNS record to the tunnel, where they answer with the "LAN or VPN only" page, so someone outside sees why it doesn\'t work rather than "not found". `VirtualHost`\'s `lanOnlyPage` overrides it per app.',
			),
	}).describe(
		"Access from outside: the Cloudflare tunnel, public DNS records (public apps, and LAN-only apps' pages), and the public Gateways they reach. Needs the tunnel's 1Password item, which apps/edge's deploy writes.",
	),
	acme: ACMEConfig,
	domains: z.object({
		main: DomainConfig,
	}),
	images: z.object({
		destination: z
			.string()
			.describe("Destination for built images, e.g. 'docker.io/username' or 'ghcr.io/username'"),
		pull: z.boolean().default(false),
		noCache: z.boolean().default(false),
	}),
	secrets: z.object({
		onePassword: z.object({
			vault: z.string().describe("The 1Password vault the cluster's secrets are read from (and pushed to)"),
			push: z
				.boolean()
				.describe(
					"Whether generated secrets are backed up to the vault, so a rebuilt cluster gets the same values",
				),
		}),
	}),
	identity: z.object({
		admin: z
			.object({
				username: z.string(),
				email: z.email(),
				firstName: z.string().optional(),
				lastName: z.string().optional(),
			})
			.describe(
				"My Pocket ID account, the only one declared here: it's created as an admin with a one-time login code",
			),
	}),
	backups: z
		.object({
			s3: z.object({
				endpoint: z.url().describe("The S3 server, e.g. the NAS"),
				bucket: z.string(),
			}),
		})
		.optional()
		.describe(
			"Where databases back up to. Without it, nothing backs up. Credentials are the 1Password item barman-cloud-s3.",
		),
	network: z
		.object({
			loadBalancer: z
				.object({
					range: z.object({ start: z.ipv4(), stop: z.ipv4() }),
					gatewayAddress: z
						.ipv4()
						.describe("The Envoy Service's address, in its own one-address pool, within `range`"),
					dnsAddress: z
						.ipv4()
						.describe(
							"The LAN DNS server's address (BIND, authoritative for the main domain), within `range`: UniFi forwards the domain here",
						),
					interfaces: z
						.array(z.string())
						.min(1)
						.describe(
							"Regular expressions for the kernel names of the links to announce on (not Talos's link aliases)",
						),
				})
				.optional()
				.describe(
					"LoadBalancer addresses from Cilium's LB IPAM, announced with ARP (L2 announcements). Without it, LoadBalancer Services get node addresses (node IPAM), as the local cluster needs.",
				),
		})
		.prefault({}),
	features: z
		.object({
			monitoring: featureToggle({}),
		})
		.default({ monitoring: { enable: false } }),
});

export type RawConfig = z.input<typeof Config>;
export type Config = z.output<typeof Config>;

export function readConfig(filename: string) {
	const text = readFileSync(filename, { encoding: "utf-8" });

	let unvalidatedConfig;
	try {
		unvalidatedConfig = parse(text);
	} catch {
		throw new Error(`Could not parse YAML config from file ${filename}.`);
	}

	const parseResult = Config.safeParse(unvalidatedConfig ?? {});
	if (!parseResult.success) {
		throw new Error(z.prettifyError(parseResult.error));
	}

	return parseResult.data;
}

export const configJsonSchema = z.toJSONSchema(Config, {
	io: "input",
	cycles: "ref",
	reused: "ref",
});

export async function exportConfigJsonSchema() {
	await mkdir(path.join(APP_ROOT, ".schema"), { recursive: true });
	await writeFile(
		path.join(APP_ROOT, ".schema", "config.schema.json"),
		JSON.stringify(configJsonSchema, undefined, 4),
	);
}

const ConfigContext = createContext<Config>("Config");

export function setupConfigContext(scope: Construct, config: Config) {
	ConfigContext.set(scope, config);
}

export function getConfig(scope: Construct) {
	return ConfigContext.get(scope);
}
