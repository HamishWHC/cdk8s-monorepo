import { Size } from "cdk8s";
import { Cpu, ImagePullPolicy, type ContainerProps } from "cdk8s-plus-37";
import type { Construct } from "constructs";
import { isLocal } from "./environment";

export interface ContainerDefaultsOptions {}

export function containerDefaults(scope: Construct, _options: ContainerDefaultsOptions = {}) {
	const local = isLocal(scope);

	return {
		imagePullPolicy: local ? ImagePullPolicy.IF_NOT_PRESENT : ImagePullPolicy.ALWAYS,
		resources: {
			cpu: {
				request: Cpu.millis(1),
				limit: Cpu.units(1),
			},
			memory: {
				request: Size.mebibytes(32),
				limit: Size.gibibytes(1),
			},
		},
	} as const satisfies Partial<ContainerProps>;
}

export function containerDefaultsString(scope: Construct, _options: ContainerDefaultsOptions = {}) {
	const local = isLocal(scope);

	return {
		imagePullPolicy: local ? ImagePullPolicy.IF_NOT_PRESENT : ImagePullPolicy.ALWAYS,
		resources: {
			cpu: {
				request: "1m",
				limit: "1",
			},
			memory: {
				request: "32Mi",
				limit: "1Gi",
			},
		},
	} as const;
}
