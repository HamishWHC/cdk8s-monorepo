import type { ArgTypes, BooleanFlag, Output } from "@hamishwhc/cdk8s-monorepo-utils/cmd-ts-types";
import { logger } from "@hamishwhc/cdk8s-monorepo-utils/logger";
import { KbldConfig } from "cdk8s-kbld2";
import { boolean, command, flag, type Runner } from "cmd-ts";
import type { ArgParser } from "cmd-ts/dist/cjs/argparser.js";
import type { Aliased, Descriptive, Named, PrintHelp, ProvidesHelp, Versioned } from "cmd-ts/dist/cjs/helpdoc.js";
import { ConstructOrder } from "constructs";
import { $, ExecaError } from "execa";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { Config } from "./config";

export const defaultArgs: { noBuild: BooleanFlag } = {
	noBuild: flag({
		type: boolean,
		long: "no-build",
		description: "only synthesise the manifests, do not build resulting manifests with kbld",
	}),
};
export type SynthDefaultArgs = typeof defaultArgs;

export type SynthCommand<Arguments extends ArgTypes> = ArgParser<Output<SynthDefaultArgs & Arguments>> &
	PrintHelp &
	ProvidesHelp &
	Named &
	Runner<Output<SynthDefaultArgs & Arguments>, Promise<number | undefined>> &
	Partial<Versioned & Descriptive & Aliased>;

export async function synthCommand<Arguments extends ArgTypes, Data, LocalArguments extends ArgTypes>(
	config: Config<Arguments, Data, LocalArguments, { synth: true }>,
): Promise<SynthCommand<Arguments>> {
	return command({
		name: config.subcommands.synth?.command?.name ?? "synth",
		description: config.subcommands.synth?.command?.description ?? "Synthesize the CDK8s app into K8s manifests.",
		args: {
			noBuild: flag({
				type: boolean,
				long: "no-build",
				description: "only synthesise the manifests, do not build resulting manifests with kbld",
			}),
			// oxlint-disable-next-line typescript/no-non-null-assertion -- spreading `undefined` adds nothing, and `!` keeps cmd-ts's argument types inferred
			...config.args!,
		},
		async handler(args) {
			const startupCtx = { args, command: "synth" as const };
			const ctx = {
				...startupCtx,
				// oxlint-disable-next-line typescript/consistent-type-assertions -- without a startup hook there's no `Data`; `{}` stands in for it
				data: (await config.hooks?.startup?.(startupCtx)) ?? ({} as Data),
			};

			logger.info("Running synth (generating manifests)...");

			const app = await config.synth(ctx);
			await rm(app.outdir, { recursive: true, force: true });
			app.synth();

			if (args.noBuild) {
				logger.info(
					"Synth complete, skipping build, find manifests in " + path.relative(process.cwd(), app.outdir),
				);
				return undefined;
			}

			if (app.node.findAll(ConstructOrder.POSTORDER).find((c) => c instanceof KbldConfig)) {
				logger.info("Detected kbld config construct, running kbld...");
				try {
					const { stdout } = await $({ encoding: "buffer", stderr: "inherit" })`kbld -f ${app.outdir}`;
					process.stdout.write(stdout);
				} catch (e) {
					if (e instanceof ExecaError) {
						logger.fatal("Failed to build images from manifests.");
						return 1;
					}
					throw e;
				}
			}
			return undefined;
		},
	});
}
