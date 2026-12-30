import type { Awaitable } from "@hamishwhc/cdk8s-monorepo-utils/awaitable";
import type { CommonContext, CommonStartupContext } from "@hamishwhc/cdk8s-monorepo-utils/cli-contexts";
import type { ArgTypes, Output } from "@hamishwhc/cdk8s-monorepo-utils/cmd-ts-types";
import type { App } from "cdk8s";
import type { DefaultArgs } from "./default-args";
import type { RegistryInfo } from "./get-registry";
import type { K3dConfig } from "./k3d-config";
import type { RequiredProgram } from "./requirements";
import type { TalosConfig } from "./talos";

export interface StartupContext<Args> extends CommonStartupContext<Args, "local"> {}
export interface Context<Args, Data> extends CommonContext<Args, Data, "local"> {}

export interface SynthContext<Args, Data> extends Context<Args, Data> {
	/**
	 * Indicates whether the cluster was created during this run.
	 */
	create: boolean;
	/**
	 * Which kind of local cluster this is: k3d, or Talos in Docker (when `talos` is configured).
	 */
	provider: "k3d" | "talos";
	/**
	 * Information about the local registry.
	 */
	registry: RegistryInfo | null;
	/**
	 * The resolved cluster name.
	 */
	clusterName: string;
	/**
	 * The kubectl context of the cluster: `k3d-<clusterName>` for k3d, `admin@<clusterName>` for Talos. It is never
	 * made the current context, so anything targeting the cluster should pass it explicitly.
	 */
	kubeContext: string;
	/**
	 * The kubeconfig file holding `kubeContext`, or `null` for the default kubeconfig. k3d adds its context to the
	 * default kubeconfig; Talos clusters get their own file.
	 */
	kubeconfig: string | null;
}

/**
 * The configuration for `cdk8sLocal`: the common options, plus one kind of local cluster (`k3d`, the default, or
 * `talos`, but not both).
 */
export type Config<Arguments extends ArgTypes, Data, ParentArguments extends ArgTypes = {}> = BaseConfig<
	Arguments,
	Data,
	ParentArguments
> &
	ClusterConfig<Arguments, Data, ParentArguments>;

/** A value, or a function of the command's context returning one. */
type ContextThunk<T, Arguments extends ArgTypes, Data, ParentArguments extends ArgTypes> =
	| T
	| ((ctx: Context<Output<Arguments & ParentArguments & DefaultArgs>, Data>) => Awaitable<T>);

/** The kind of local cluster: k3d (the default) or Talos in Docker. Setting both is a type error. */
export type ClusterConfig<Arguments extends ArgTypes, Data, ParentArguments extends ArgTypes = {}> =
	| {
			/**
			 * k3d configuration.
			 */
			k3d?: ContextThunk<K3dConfig, Arguments, Data, ParentArguments>;
			talos?: never;
	  }
	| {
			k3d?: never;
			/**
			 * Run the local cluster as Talos Linux in Docker (`talosctl cluster create docker`) instead of k3d, e.g. to
			 * mirror a real Talos cluster. Requires `talosctl` instead of `k3d`.
			 */
			talos: ContextThunk<TalosConfig, Arguments, Data, ParentArguments>;
	  };

/** The options common to every kind of local cluster. */
export interface BaseConfig<Arguments extends ArgTypes, Data, ParentArguments extends ArgTypes = {}> {
	/**
	 * `cmd-ts` argument definitions for the CLI. This will be merged with the default arguments provided by `cdk8s-local`,
	 * and passed to your hooks and synth function.
	 *
	 * You can use this to add your own CLI arguments to allow users to configure your CDK8s app generation.
	 */
	args?: Arguments;
	/**
	 * A function which synthesizes your CDK8s app. Is expected to return an `App` instance.
	 */
	synth: (ctx: SynthContext<Output<Arguments & ParentArguments & DefaultArgs>, Data>) => Awaitable<App>;

	/**
	 * Optional configuration for the generated `cmd-ts` command.
	 */
	command?: {
		/**
		 * @default "local"
		 */
		name?: string;
		/**
		 * @default "Synthesises, builds and deploys your CDK8s app to a local k3d cluster."
		 */
		description?: string;
	};

	/**
	 * The name of the cluster to create/use.
	 *
	 * This is used during cluster creation and when checking for an existing cluster,
	 * so it is specified separately from the other cluster configuration.
	 * You can still dynamically generate it if you want.
	 *
	 * @default "cdk8s-local"
	 */
	clusterName?:
		| string
		| ((ctx: Context<Output<Arguments & ParentArguments & DefaultArgs>, Data>) => Awaitable<string>);
	/**
	 * Programs used under the hood by your CDK8s app which must be installed for the CLI to work.
	 * This is in addition to the default required programs used by `cdk8s-local`.
	 *
	 * e.g. If you are using `Helm` constructs in your app, you should add `helm` here.
	 */
	requirements?:
		| RequiredProgram[]
		| ((ctx: StartupContext<Output<Arguments & ParentArguments & DefaultArgs>>) => Awaitable<RequiredProgram[]>);

	/**
	 * These hooks run at various points and allow you to customize the CLI's behavior.
	 */
	hooks?: {
		/**
		 * A function that will run immediately on startup, but with access to the parsed CLI arguments.
		 *
		 * You can return custom data that will be passed to subsequent hooks and the synth function.
		 */
		startup?: (ctx: StartupContext<Output<Arguments & ParentArguments & DefaultArgs>>) => Awaitable<Data | void>;
		/**
		 * A function that will run just before synthesis. If you are using `cdk8s-local`, you probably don't need this,
		 * but you may want to use it with `cdk8s-opinionated-cli`, so you can use a common synth function.
		 *
		 * You can return custom data that will be passed to subsequent hooks and the synth function.
		 */
		preSynth?: (
			ctx: SynthContext<Output<Arguments & ParentArguments & DefaultArgs>, Data>,
		) => Awaitable<Data | void>;
		/**
		 * A function that will run once the cluster exists and images are built, just before the manifests are deployed
		 * (not with `--synth` or `--build`). Use it to place what mustn't be in the manifests, e.g. a secret the cluster
		 * bootstraps from. Target the cluster with the context's `kubeconfig` and `kubeContext`.
		 */
		preDeploy?: (ctx: SynthContext<Output<Arguments & ParentArguments & DefaultArgs>, Data>) => Awaitable<void>;
	};
}
