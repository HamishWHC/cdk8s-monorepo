import type { Construct } from "constructs";
import type { SharedSecret } from "../constructs/shared-secret";
import type { ClusterIssuerSpecAcmeSolversDns01 } from "../imports/cert-manager.io";
import type { DNSCredentials } from "../schema/config/dns";

/** Each DNS provider's shared credentials (charts/system/cloudflare.ts). */
export interface DNSProviderSecrets {
	cloudflare: SharedSecret<"apiToken">;
}

const DNS_PROVIDERS = {
	cloudflare: {
		solver: (scope, _credentials, secrets) => {
			const secret = secrets.cloudflare.copyToNamespace(scope, "cloudflare-token");
			return { cloudflare: { apiTokenSecretRef: secret.keyRef("apiToken") } };
		},
		externalDNS: (scope, _credentials, secrets) => {
			const secret = secrets.cloudflare.copyToNamespace(scope, "cloudflare-token");
			return {
				env: [{ name: "CF_API_TOKEN", valueFrom: { secretKeyRef: secret.keyRef("apiToken") } }],
				volumes: [],
				mounts: [],
				extraArgs: [],
			};
		},
	},
} satisfies {
	[P in DNSCredentials as P["provider"]]: {
		solver(scope: Construct, credentials: P, secrets: DNSProviderSecrets): ClusterIssuerSpecAcmeSolversDns01;
		externalDNS(
			scope: Construct,
			credentials: P,
			secrets: DNSProviderSecrets,
		): {
			env: { name: string; valueFrom: { secretKeyRef: { name: string; key: string } } }[];
			volumes: unknown[];
			mounts: unknown[];
			extraArgs: string[];
		};
	};
};

// A switch narrows `credentials` per provider, which indexing `DNS_PROVIDERS` by the provider can't (correlated unions).
const providerFor = (credentials: DNSCredentials) => {
	switch (credentials.provider) {
		case "cloudflare":
			return {
				solver: (scope: Construct, secrets: DNSProviderSecrets) =>
					DNS_PROVIDERS.cloudflare.solver(scope, credentials, secrets),
				externalDNS: (scope: Construct, secrets: DNSProviderSecrets) =>
					DNS_PROVIDERS.cloudflare.externalDNS(scope, credentials, secrets),
			};
	}
};

export const makeSolver = (scope: Construct, credentials: DNSCredentials, secrets: DNSProviderSecrets) =>
	providerFor(credentials).solver(scope, secrets);

export const makeExternalDNS = (scope: Construct, credentials: DNSCredentials, secrets: DNSProviderSecrets) => ({
	...providerFor(credentials).externalDNS(scope, secrets),
	provider: credentials.provider,
});
