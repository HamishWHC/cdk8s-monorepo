import { $ } from "execa";

export const HELM_REPOS = [
	{ repo: "jetstack", url: "https://charts.jetstack.io" },
	{
		repo: "external-dns",
		url: "https://kubernetes-sigs.github.io/external-dns/",
	},
	{ repo: "cilium", url: "https://helm.cilium.io/" },
	{ repo: "cnpg", url: "https://cloudnative-pg.github.io/charts" },
	{ repo: "authelia", url: "https://charts.authelia.com" },
	{ repo: "openebs", url: "https://openebs.github.io/openebs" },
];

export async function addHelmRepos() {
	// helm locks its repository file, so these can run at once.
	await Promise.all(HELM_REPOS.map(({ repo, url }) => $`helm repo add ${repo} ${url}`));
}
