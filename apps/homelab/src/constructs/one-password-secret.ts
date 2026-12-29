import type { Construct } from "constructs";
import { ExternalSecret } from "../imports/external-secrets.io";
import { SecretSource, secretStoreRef } from "./secret-source";

export interface OnePasswordSecretProps<Key extends string> {
	/** @default the construct's id */
	name?: string;
	/** The 1Password item's title (or ID), in the environment's vault. Titles can't contain `/`. */
	item: string;
	/** Each Secret key, and the item's field (label) it comes from. */
	keys: Record<Key, string>;
	/** @default "Opaque" */
	type?: string;
}

/** A Secret holding values I keep in 1Password by hand, e.g. API tokens. */
export class OnePasswordSecret<Key extends string = string> extends SecretSource<Key> {
	readonly secretName: string;
	externalSecret: ExternalSecret;

	constructor(scope: Construct, id: string, props: OnePasswordSecretProps<Key>) {
		super(scope, id);
		this.secretName = props.name ?? id;

		this.externalSecret = new ExternalSecret(this, "default", {
			metadata: { name: this.secretName },
			spec: {
				secretStoreRef,
				// Long, because 1Password service accounts are rate-limited. Force a refresh to apply a change sooner.
				refreshInterval: "24h",
				target: { name: this.secretName, template: props.type ? { type: props.type } : undefined },
				data: Object.entries<string>(props.keys).map(([secretKey, field]) => ({
					secretKey,
					remoteRef: { key: `${props.item}/${field}` },
				})),
			},
		});
	}
}
