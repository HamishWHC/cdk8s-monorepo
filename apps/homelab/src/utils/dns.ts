import { Secret } from "cdk8s-plus-37";
import type { Construct } from "constructs";
import type { ClusterIssuerSpecAcmeSolversDns01 } from "../imports/cert-manager.io";
import type { DNSCredentials } from "../schema/config/dns";

const DNS_PROVIDERS = {
	cloudflare: {
		solver: (scope, { apiToken }) => {
			const secret = new Secret(scope, "cloudflare-credentials", {
				type: "Opaque",
				stringData: {
					apiToken,
				},
			});

			return {
				cloudflare: {
					apiTokenSecretRef: {
						name: secret.name,
						key: "apiToken",
					},
				},
			};
		},
		externalDNS: (_scope, { apiToken }) => {
			return { env: [{ name: "CF_API_TOKEN", value: apiToken }], volumes: [], mounts: [], extraArgs: [] };
		},
	},
} satisfies {
	[P in DNSCredentials as P["provider"]]: {
		solver(scope: Construct, credentials: P): ClusterIssuerSpecAcmeSolversDns01;
		externalDNS(
			scope: Construct,
			credentials: P,
		): { env: { name: string; value: string }[]; volumes: unknown[]; mounts: unknown[]; extraArgs: string[] };
	};
};

// A switch narrows `credentials` per provider, which indexing `DNS_PROVIDERS` by the provider can't (correlated unions).
const providerFor = (credentials: DNSCredentials) => {
	switch (credentials.provider) {
		case "cloudflare":
			return {
				solver: (scope: Construct) => DNS_PROVIDERS.cloudflare.solver(scope, credentials),
				externalDNS: (scope: Construct) => DNS_PROVIDERS.cloudflare.externalDNS(scope, credentials),
			};
	}
};

export const makeSolver = (scope: Construct, credentials: DNSCredentials) => providerFor(credentials).solver(scope);

export const makeExternalDNS = (scope: Construct, credentials: DNSCredentials) => ({
	...providerFor(credentials).externalDNS(scope),
	provider: credentials.provider,
});
