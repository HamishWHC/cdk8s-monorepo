import { JsonPatch } from "cdk8s";
import { Construct } from "constructs";
import { labelNamespace } from "../charts/system/namespaces";
import { ClusterExternalSecret, toJson_ExternalSecretSpec } from "../imports/external-secrets.io";
import { OnePasswordSecret, type OnePasswordSecretProps } from "./one-password-secret";
import { SecretSource } from "./secret-source";

/**
 * A Secret several namespaces use, e.g. the Cloudflare API token: one 1Password item, `<name>` (no namespace), copied
 * by External Secrets into each namespace that asks for it with `copyToNamespace`. Declare it next to its owner.
 * See docs/secrets.md.
 */
export class SharedSecret<Key extends string = string> extends Construct {
	readonly secretName: string;
	/** The 1Password item's title. */
	readonly item: string;
	/** The namespace label that opts a namespace in. */
	readonly namespaceLabel: string;
	copies: ClusterExternalSecret;

	private constructor(scope: Construct, id: string, props: OnePasswordSecretProps<Key>) {
		super(scope, id);
		this.secretName = props.name ?? id;
		this.item = this.secretName;
		this.namespaceLabel = `secrets.homelab.hamishwhc.com/${this.secretName}`;

		this.copies = new ClusterExternalSecret(this, "default", {
			metadata: { name: this.secretName },
			spec: {
				externalSecretName: this.secretName,
				namespaceSelectors: [{ matchLabels: { [this.namespaceLabel]: "true" } }],
				// Filled in below.
				externalSecretSpec: {},
			},
		});
		// The import has its own copy of the ExternalSecret spec types, whose enums TypeScript won't mix with
		// ExternalSecret's, so the spec goes in as JSON, built by the same code as OnePasswordSecret's.
		this.copies.addJsonPatch(
			JsonPatch.replace(
				"/spec/externalSecretSpec",
				toJson_ExternalSecretSpec(OnePasswordSecret.spec(this.item, this.secretName, props)),
			),
		);
	}

	/** A shared secret from the 1Password item `<name>`, whose field labels are the Secret's keys. */
	static onePassword<Key extends string>(
		scope: Construct,
		id: string,
		props: OnePasswordSecretProps<Key>,
	): SharedSecret<Key> {
		return new SharedSecret(scope, id, props);
	}

	/**
	 * Copies the Secret into the namespace `scope`'s chart deploys into (by labelling it), and returns a reference to
	 * the copy. The copy appears shortly after the namespace is labelled, like any ExternalSecret's Secret.
	 */
	copyToNamespace(scope: Construct, id: string): SharedSecretCopy<Key> {
		labelNamespace(scope, this.namespaceLabel, "true");
		return new SharedSecretCopy(scope, id, this.secretName);
	}
}

/** A namespace's copy of a `SharedSecret`. It adds nothing to the manifests: the ClusterExternalSecret makes it. */
export class SharedSecretCopy<Key extends string = string> extends SecretSource<Key> {
	constructor(
		scope: Construct,
		id: string,
		readonly secretName: string,
	) {
		super(scope, id);
	}
}
