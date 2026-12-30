import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { homelabTunnel } from "./src/tunnel.ts";

/**
 * The edge: what the homelab needs outside itself. Deployed only when it changes, with `pnpm run deploy` (not
 * `alchemy deploy` alone, which skips writing the cluster's 1Password items). One stage, `prod`.
 */
export default Alchemy.Stack(
	"Edge",
	{
		providers: Cloudflare.providers(),
		// Cloudflare's state store, in the account my Alchemy profile resolves: there's no DigitalOcean one.
		state: Cloudflare.state(),
	},
	Effect.gen(function* () {
		const tunnel = yield* homelabTunnel;
		return { tunnelId: tunnel.tunnelId };
	}),
);
