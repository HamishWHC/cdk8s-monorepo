import { format } from "node:util";
import { Logger } from "tslog";

const FOUR_LETTER_LEVEL_NAMES: Record<string, string> = {
	SILLY: "SILY",
	TRACE: "TRCE",
	DEBUG: "DBUG",
	INFO: "INFO",
	WARN: "WARN",
	ERROR: "EROR",
	FATAL: "FATL",
};

const toStderr = (...args: unknown[]) => {
	process.stderr.write(`${format(...args)}\n`);
};

export const logger = new Logger({
	type: "pretty",
	pretty: {
		// Every level goes to stderr: stdout can carry manifests.
		levelMethod: { "*": toStderr },
		template: "{{fourLetterLogLevelName}} ",
		placeholders: {
			fourLetterLogLevelName: (meta) =>
				FOUR_LETTER_LEVEL_NAMES[meta.logLevelName] ?? meta.logLevelName.slice(0, 4),
		},
		// Keyed by the placeholder's value.
		styles: {
			fourLetterLogLevelName: {
				"*": ["bold", "black", "bgWhiteBright", "dim"],
				SILY: ["bold", "white"],
				TRCE: ["bold", "whiteBright"],
				DBUG: ["bold", "green"],
				INFO: ["bold", "blue"],
				WARN: ["bold", "yellow"],
				EROR: ["bold", "red"],
				FATL: ["bold", "redBright"],
			},
		},
	},
});
