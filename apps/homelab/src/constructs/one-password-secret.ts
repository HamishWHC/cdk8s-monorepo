import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import { getDefaultNamespaceName } from "../charts/system/namespaces";
import { ExternalSecret, type ExternalSecretSpec } from "../imports/external-secrets.io";
import { SecretSource, secretStoreRef } from "./secret-source";

export interface OnePasswordSecretProps<Key extends string> {
	/** @default the construct's id */
	name?: string;
	/** The Secret's keys: the item's fields with these labels. */
	keys: Key[];
	/** @default "Opaque" */
	type?: string;
}

/**
 * A Secret holding values I keep in 1Password by hand, from the item `<namespace>/<name>` in the environment's vault.
 * The item's field labels are the Secret's keys. See docs/secrets.md.
 */
export class OnePasswordSecret<Key extends string = string> extends SecretSource<Key> {
	readonly secretName: string;
	/** The 1Password item's title. */
	readonly item: string;
	externalSecret: ExternalSecret;

	constructor(scope: Construct, id: string, props: OnePasswordSecretProps<Key>) {
		super(scope, id);
		this.secretName = props.name ?? id;
		const namespace = Chart.of(this).namespace ?? getDefaultNamespaceName(this) ?? "default";
		this.item = `${namespace}/${this.secretName}`;

		this.externalSecret = new ExternalSecret(this, "default", {
			metadata: { name: this.secretName },
			spec: OnePasswordSecret.spec(this.item, this.secretName, props),
		});
	}

	/** The ExternalSecret spec that fills the Secret `secretName` from the 1Password item `item`. */
	static spec<Key extends string>(
		item: string,
		secretName: string,
		props: Pick<OnePasswordSecretProps<Key>, "keys" | "type">,
	): ExternalSecretSpec {
		return {
			secretStoreRef,
			// Long, because 1Password service accounts are rate-limited. Force a refresh to apply a change sooner.
			refreshInterval: "24h",
			// The whole item, looked up by title: a single-field reference (`<item>/<field>`) can't contain the `/`
			// in the title.
			dataFrom: [{ extract: { key: item } }],
			target: {
				name: secretName,
				// Only the declared fields, not the item's others (notes, username, ...).
				template: {
					type: props.type,
					data: Object.fromEntries(props.keys.map((key) => [key, `{{ index . ${JSON.stringify(key)} }}`])),
				},
			},
		};
	}
}
