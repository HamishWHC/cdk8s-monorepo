import type { ArgParser, ParsingInto } from "cmd-ts/dist/cjs/argparser";
import type { ProvidesHelp } from "cmd-ts/dist/cjs/helpdoc";

// Taken from cmd-ts's internal types.
export type ArgTypes = Record<string, ArgParser<unknown> & Partial<ProvidesHelp>>;
export type Output<Args extends ArgTypes> = {
	[key in keyof Args]: ParsingInto<Args[key]>;
};
