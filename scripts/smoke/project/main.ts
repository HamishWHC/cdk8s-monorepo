// Uses each published package as a consumer would, from the packed tarballs. Typechecked with tsc, then run with Node.
import { logger } from "@hamishwhc/cdk8s-monorepo-utils/logger";
import { App, Chart } from "cdk8s";
import { createContext } from "cdk-typed-context";
import { KbldConfig } from "cdk8s-kbld2";
import { cdk8sLocalCommand } from "cdk8s-local";
import { cdk8sOpinionatedCliCommands } from "cdk8s-opinionated-cli";
import { option, optional, string } from "cmd-ts";

const EnvContext = createContext<{ name: string }>("env");

const synthApp = () => {
	const app = new App({ outdir: "dist" });
	const chart = new Chart(app, "smoke");
	EnvContext.set(chart, { name: "smoke" });
	new KbldConfig(chart, "kbld", {
		sources: [{ image: "smoke", path: ".", docker: {} }],
	});
	return app;
};

const app = synthApp();
const env = EnvContext.get(app.node.findChild("smoke"));
const [manifest] = app.synthYaml().split("---");
if (env.name !== "smoke" || !manifest?.includes("kbld.k14s.io/v1alpha1")) {
	throw new Error("The synthesised app is missing its kbld config.");
}

const args = { env: option({ type: optional(string), long: "env" }) };
const local = cdk8sLocalCommand({ args, synth: synthApp });
const commands = await cdk8sOpinionatedCliCommands({
	args,
	synth: synthApp,
	subcommands: { local: { enabled: true } },
});
if (local.name !== "local" || !("local" in commands) || !("synth" in commands)) {
	throw new Error("The CLI commands weren't built.");
}

logger.info("smoke: every package imports and works");
