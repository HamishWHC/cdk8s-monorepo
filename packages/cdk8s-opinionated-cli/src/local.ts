import type { ArgTypes } from "@hamishwhc/cdk8s-monorepo-utils/cmd-ts-types";
import { cdk8sLocalCommand } from "cdk8s-local";
import type { Config } from "./config";

export type { Command as LocalCommand } from "cdk8s-local";

export async function localCommand<Arguments extends ArgTypes, Data, LocalArguments extends ArgTypes>(
	config: Config<Arguments, Data, LocalArguments, { local: true }>,
) {
	return cdk8sLocalCommand<Arguments & LocalArguments, Data>({
		synth: config.synth,
		...config.subcommands.local,
		args: {
			// oxlint-disable-next-line typescript/no-non-null-assertion -- spreading `undefined` adds nothing, and `!` keeps cmd-ts's argument types inferred
			...config.args!,
			// oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-non-null-asserted-optional-chain -- as above
			...config.subcommands.local?.args!,
		},
		hooks: {
			...config.hooks,
			...config.subcommands.local?.hooks,
		},
	});
}
