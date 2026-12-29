import type { Construct } from "constructs";
import { OnePasswordSecret } from "../constructs/one-password-secret";
import type { ClusterIssuerSpecAcmeSolversDns01 } from "../imports/cert-manager.io";
import type { DNSCredentials } from "../schema/config/dns";

const DNS_PROVIDERS = {
	cloudflare: {
		solver: (scope, _credentials) => {
			const secret = cloudflareSecret(scope);
			return { cloudflare: { apiTokenSecretRef: secret.keyRef("apiToken") } };
		},
		externalDNS: (scope, _credentials) => {
			const secret = cloudflareSecret(scope);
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
		solver(scope: Construct, credentials: P): ClusterIssuerSpecAcmeSolversDns01;
		externalDNS(
			scope: Construct,
			credentials: P,
		): {
			env: { name: string; valueFrom: { secretKeyRef: { name: string; key: string } } }[];
			volumes: unknown[];
			mounts: unknown[];
			extraArgs: string[];
		};
	};
};

/** The API token, from the 1Password item `<namespace>/cloudflare-credentials` (field `apiToken`). */
function cloudflareSecret(scope: Construct) {
	return new OnePasswordSecret(scope, "cloudflare-credentials", { keys: ["apiToken"] });
}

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
