import { type WorkloadProps } from "cdk8s-plus-37";
import type { Construct } from "constructs";

export interface WorkloadDefaultsOptions {}

export function workloadDefaults(_scope: Construct, _options: WorkloadDefaultsOptions = {}) {
	return {
		automountServiceAccountToken: false,
		enableServiceLinks: false,
	} as const satisfies Partial<WorkloadProps>;
}
