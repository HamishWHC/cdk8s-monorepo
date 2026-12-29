import { EnvValue, type ISecret, Secret } from "cdk8s-plus-37";
import { Construct } from "constructs";
import { SECRET_STORE_NAME } from "../charts/system/external-secrets";
import { ExternalSecretSpecSecretStoreRefKind } from "../imports/external-secrets.io";

/** A Kubernetes Secret that External Secrets fills: `OnePasswordSecret` or `GeneratedSecret`. */
export abstract class SecretSource<Key extends string = string> extends Construct {
	/** The Secret's name, in the enclosing chart's namespace. */
	abstract readonly secretName: string;
	private secretRef?: ISecret;

	/** A reference to one of the Secret's keys, for raw specs and CRDs (e.g. `secretKeyRef`). */
	keyRef(key: Key): { name: string; key: Key } {
		return { name: this.secretName, key };
	}

	/** One of the Secret's keys as a cdk8s-plus environment variable value. */
	envValue(key: Key): EnvValue {
		this.secretRef ??= Secret.fromSecretName(this, "secret-ref", this.secretName);
		return EnvValue.fromSecretValue({ secret: this.secretRef, key });
	}
}

/** The store every ExternalSecret and PushSecret uses (charts/system/external-secrets.ts). */
export const secretStoreRef = {
	kind: ExternalSecretSpecSecretStoreRefKind.CLUSTER_SECRET_STORE,
	name: SECRET_STORE_NAME,
};

/** A Secret something else creates, such as an operator. */
export class ExistingSecret<Key extends string = string> extends SecretSource<Key> {
	constructor(
		scope: Construct,
		id: string,
		readonly secretName: string,
	) {
		super(scope, id);
	}
}
