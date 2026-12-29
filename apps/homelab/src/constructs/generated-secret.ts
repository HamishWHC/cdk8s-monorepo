import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import {
	ExternalSecret,
	type ExternalSecretSpecDataFrom,
	ExternalSecretSpecDataFromSourceRefGeneratorRefKind,
	ExternalSecretSpecRefreshPolicy,
	type ExternalSecretSpecTarget,
	ExternalSecretSpecTargetTemplateMergePolicy,
	PushSecret,
	PushSecretSpecSecretStoreRefsKind,
	PushSecretSpecUpdatePolicy,
} from "../imports/external-secrets.io";
import { Password, type PasswordSpecEncoding } from "../imports/generators.external-secrets.io";
import { getDefaultNamespaceName } from "../charts/system/namespaces";
import { getConfig } from "../schema/config";
import { SecretSource, secretStoreRef } from "./secret-source";

export interface GeneratedKey {
	/** @default 32 */
	length?: number;
	/** How many symbols. Off by default, since apps often mishandle them in URLs and config files. @default 0 */
	symbols?: number;
	/** How many digits. @default a quarter of the length */
	digits?: number;
	/** @default raw */
	encoding?: PasswordSpecEncoding;
}

export interface GeneratedSecretProps<Key extends string, StaticKey extends string, TemplatedKey extends string> {
	/** @default the construct's id */
	name?: string;
	/** The generated keys. */
	keys: Record<Key, GeneratedKey>;
	/** Fixed keys stored alongside the generated ones, e.g. a username. */
	static?: Record<StaticKey, string>;
	/**
	 * Keys built from the others with External Secrets' templates, e.g. a connection URI:
	 * `{ uri: "postgresql://app:{{ .password }}@db:5432/app" }`. Applied to the final Secret only, so they're never
	 * pushed to 1Password.
	 */
	templates?: Record<TemplatedKey, string>;
	/** @default "Opaque" */
	type?: string;
}

/**
 * A Secret of values nobody needs to know (database passwords, encryption keys), generated in the cluster.
 *
 * With `secrets.onePassword.push` (prod), the values are backed up to 1Password as the item `<namespace>/<name>`
 * and the Secret is read back from it, so a rebuilt cluster gets the same values. Without (local clusters), the Secret
 * comes straight from the generators. See docs/secrets.md.
 */
export class GeneratedSecret<
	Key extends string = string,
	StaticKey extends string = never,
	TemplatedKey extends string = never,
> extends SecretSource<Key | StaticKey | TemplatedKey> {
	readonly secretName: string;
	generators: Password[];
	/** Prod only: the freshly generated values, pushed to 1Password. */
	generated?: ExternalSecret;
	/** Prod only: backs `generated` up to 1Password, if the item doesn't exist yet. */
	push?: PushSecret;
	externalSecret: ExternalSecret;

	constructor(scope: Construct, id: string, props: GeneratedSecretProps<Key, StaticKey, TemplatedKey>) {
		super(scope, id);
		this.secretName = props.name ?? id;
		// Names the 1Password item. Charts without a namespace deploy to the default one, as `addNamespace` does.
		const namespace = Chart.of(this).namespace ?? getDefaultNamespaceName(this) ?? "default";

		this.generators = Object.entries<GeneratedKey>(props.keys).map(
			([key, options]) =>
				new Password(this, `generator-${key}`, {
					metadata: { name: `${this.secretName}-${key}` },
					spec: {
						secretKeys: [key],
						length: options.length ?? 32,
						symbols: options.symbols ?? 0,
						digits: options.digits,
						encoding: options.encoding,
						allowRepeat: true,
						noUpper: false,
					},
				}),
		);
		const fromGenerators: ExternalSecretSpecDataFrom[] = this.generators.map((generator) => ({
			sourceRef: {
				generatorRef: {
					apiVersion: generator.apiVersion,
					kind: ExternalSecretSpecDataFromSourceRefGeneratorRefKind.PASSWORD,
					name: generator.name,
				},
			},
		}));
		const target = (name: string, data: Record<string, string> | undefined): ExternalSecretSpecTarget => ({
			name,
			template: {
				type: props.type,
				mergePolicy: ExternalSecretSpecTargetTemplateMergePolicy.MERGE,
				data,
			},
		});

		if (!getConfig(this).secrets.onePassword.push) {
			this.externalSecret = new ExternalSecret(this, "default", {
				metadata: { name: this.secretName },
				spec: {
					// Generated once: a refresh would replace the values.
					refreshPolicy: ExternalSecretSpecRefreshPolicy.CREATED_ONCE,
					target: target(this.secretName, { ...props.static, ...props.templates }),
					dataFrom: fromGenerators,
				},
			});
			return;
		}

		const item = `${namespace}/${this.secretName}`;
		const staging = `${this.secretName}-generated`;
		this.generated = new ExternalSecret(this, "generated", {
			metadata: { name: staging },
			spec: {
				refreshPolicy: ExternalSecretSpecRefreshPolicy.CREATED_ONCE,
				target: target(staging, props.static),
				dataFrom: fromGenerators,
			},
		});
		this.push = new PushSecret(this, "push", {
			metadata: { name: this.secretName },
			spec: {
				secretStoreRefs: [
					{ kind: PushSecretSpecSecretStoreRefsKind.CLUSTER_SECRET_STORE, name: secretStoreRef.name },
				],
				selector: { secret: { name: staging } },
				// Only the first push counts: after a rebuild the item exists, and the original values are kept.
				updatePolicy: PushSecretSpecUpdatePolicy.IF_NOT_EXISTS,
				refreshInterval: "24h",
				data: [
					{
						// No secretKey: every key becomes a field of the one item.
						match: { remoteRef: { remoteKey: item } },
						metadata: {
							apiVersion: "kubernetes.external-secrets.io/v1alpha1",
							kind: "PushSecretMetadata",
							spec: { tags: ["homelab", "generated", `ns:${namespace}`] },
						},
					},
				],
			},
		});
		this.externalSecret = new ExternalSecret(this, "default", {
			metadata: { name: this.secretName },
			spec: {
				secretStoreRef,
				// Long, because 1Password service accounts are rate-limited. Force a refresh to apply a change sooner.
				refreshInterval: "24h",
				target: target(this.secretName, props.templates),
				dataFrom: [{ extract: { key: item } }],
			},
		});
	}
}
