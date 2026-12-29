import type { Construct } from "constructs";
import { OnePasswordSecret } from "../constructs/one-password-secret";
import type { ClusterIssuerSpecAcmeSolversDns01 } from "../imports/cert-manager.io";
import type { CloudflareCredentials, DNSCredentials } from "../schema/config/dns";

const DNS_PROVIDERS = {
	cloudflare: {
		solver: (scope, { apiToken }) => {
			const secret = cloudflareSecret(scope, apiToken);
			return { cloudflare: { apiTokenSecretRef: secret.keyRef("apiToken") } };
		},
		externalDNS: (scope, { apiToken }) => {
			const secret = cloudflareSecret(scope, apiToken);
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

function cloudflareSecret(scope: Construct, apiToken: CloudflareCredentials["apiToken"]) {
	return new OnePasswordSecret(scope, "cloudflare-credentials", {
		item: apiToken.item,
		keys: { apiToken: apiToken.field },
	});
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
