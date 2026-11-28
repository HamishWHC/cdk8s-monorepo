import type { ArgParser, ParsingInto, Register } from "cmd-ts/dist/cjs/argparser.js";
import type { Descriptive, ProvidesHelp } from "cmd-ts/dist/cjs/helpdoc.js";

// Taken from cmd-ts's internal types.
export type ArgTypes = Record<string, ArgParser<unknown> & Partial<ProvidesHelp>>;
export type Output<Args extends ArgTypes> = {
	[key in keyof Args]: ParsingInto<Args[key]>;
};

/**
 * What `flag({ type: boolean, ... })` returns. Annotating with this keeps cmd-ts's internal module paths, which
 * consumers can't resolve, out of the generated declarations.
 */
export type BooleanFlag = ArgParser<boolean> & ProvidesHelp & Partial<Descriptive> & Register;
