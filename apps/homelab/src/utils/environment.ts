import { createContext } from "cdk-typed-context";
import type { Construct } from "constructs";

export interface Environment {
	name: string;
	/** Whether this is the local cluster (Talos in Docker, `pnpm cli local`) rather than the real one. */
	isLocal: boolean;
}

export const EnvironmentContext = createContext<Environment>("Environment", {
	errorOnMissing: "`setupEnvironmentContext` has not been called for this construct tree.",
});

export function setupEnvironmentContext(scope: Construct, environment: Environment) {
	EnvironmentContext.set(scope, environment);
}

export function getEnvironment(scope: Construct) {
	return EnvironmentContext.get(scope);
}

export function isLocal(scope: Construct) {
	return EnvironmentContext.get(scope).isLocal;
}

export function getEnvironmentName(scope: Construct) {
	return EnvironmentContext.get(scope).name;
}
