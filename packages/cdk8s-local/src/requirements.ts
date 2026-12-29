import { logger } from "@hamishwhc/cdk8s-monorepo-utils/logger";
import { $ } from "execa";

export const CommonRequirements = {
	HELM: { name: "helm", url: "https://helm.sh/docs/intro/install/" },
};

export const K3D_REQUIREMENTS = [{ name: "k3d", url: "https://k3d.io/stable/#releases" }];
export const TALOS_REQUIREMENTS = [
	{ name: "talosctl", url: "https://docs.siderolabs.com/talos/latest/getting-started/talosctl" },
];

export const DEFAULT_REQUIREMENTS = [
	// Image building.
	{ name: "kbld", url: "https://carvel.dev/kbld/" },
	{
		name: "docker",
		url: "https://docs.docker.com/desktop/install/mac-install/",
	},
	// Deployment.
	{
		name: "kubectl",
		url: "https://kubernetes.io/docs/tasks/tools/#kubectl",
	},
	{ name: "kapp", url: "https://carvel.dev/kapp/" },
];

const isInstalled = async (name: string) => (await $({ reject: false })`which ${name}`).exitCode === 0;

export interface RequiredProgram {
	name: string;
	url: string;
}

export const checkRequirements = async (requirements: RequiredProgram[]) => {
	const installed = await Promise.all(requirements.map(({ name }) => isInstalled(name)));
	const missing = requirements.filter((_, i) => !installed[i]);
	for (const { name, url } of missing) {
		logger.error(`Missing ${name}. You can install it from ${url}.`);
	}

	if (missing.length > 0) {
		logger.error("Please install the missing programs and try again.");
		throw new Error("Missing required programs");
	}
};
