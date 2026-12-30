import { Chart, type ChartProps } from "cdk8s";
import type { Construct } from "constructs";
import { SharedSecret } from "../../constructs/shared-secret";

/** Cloudflare credentials, shared by everything that manages DNS records (ACME challenges, later external-dns). */
export class CloudflareChart extends Chart {
	/** The API token, from the 1Password item `cloudflare-token` (field `apiToken`). */
	token: SharedSecret<"apiToken">;

	constructor(scope: Construct, id: string, props: Omit<ChartProps, "namespace">) {
		super(scope, id, props);
		this.token = SharedSecret.onePassword(this, "cloudflare-token", { keys: ["apiToken"] });
	}
}
