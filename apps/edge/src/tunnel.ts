import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * The homelab's tunnel. Its config is local (in the homelab's cloudflared ConfigMap), so routing lives with the Envoy
 * Service it points at. The deploy script writes its ID and token to 1Password for the cluster.
 */
export const homelabTunnel = Cloudflare.Tunnel.Tunnel("HomelabTunnel", {
	name: "homelab",
	configSrc: "local",
});
