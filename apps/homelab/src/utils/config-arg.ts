import type { Type } from "cmd-ts";
import { existsSync } from "node:fs";
import path from "node:path";
import { type Config, readConfig } from "../schema/config";
import { APP_ROOT } from "./paths";

export const COMMON_ENVIRONMENT_NAMES = ["local", "prod", "production", "stg", "staging", "dev", "development"];
export type ConfigArg = { config: Config; name: string };

export const ConfigArg: Type<string, ConfigArg> = {
	async from(name) {
		const files = [`config.${name}.yaml`, `config.${name}.yml`, `config.${name}.json`].map((fn) =>
			path.join(APP_ROOT, fn),
		);

		const filename = files.find((file) => existsSync(file));
		if (filename === undefined) {
			throw new Error(`Could not find configuration file for environment "${name}".`);
		}

		return { config: readConfig(filename), name };
	},
};

export const findFirstConfig = async (): Promise<ConfigArg> => {
	// In order: the first environment with a config wins, and an invalid config before it is an error.
	const results = await Promise.allSettled(COMMON_ENVIRONMENT_NAMES.map((env) => ConfigArg.from(env)));
	for (const result of results) {
		if (result.status === "fulfilled") {
			return result.value;
		}
		const e = result.reason;
		if (!(e instanceof Error && e.message.startsWith("Could not find configuration file for environment"))) {
			throw e;
		}
	}
	throw new Error(`No available configs from common environment names (${COMMON_ENVIRONMENT_NAMES.join(", ")}).`);
};
