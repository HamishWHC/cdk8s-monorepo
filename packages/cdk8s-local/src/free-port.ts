import { createServer } from "node:net";

// A port held on one of these is unusable for a published Docker port, but binding another may still succeed (e.g.
// on macOS, `0.0.0.0:<port>` binds fine while `127.0.0.1:<port>` is held), so every one is checked.
const HOSTS = ["0.0.0.0", "127.0.0.1", "::"];

function canBind(port: number, host: string): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.listen({ port, host, exclusive: true }, () => {
			server.close(() => resolve(true));
		});
	});
}

/**
 * Checks whether a TCP port is free on the host, by binding it on the IPv4/IPv6 wildcard and loopback addresses.
 *
 * This is racy (something may bind the port after the check), but catches ports held by other k3d clusters and
 * unrelated processes before `k3d cluster create` fails part-way through.
 */
export async function isPortFree(port: number): Promise<boolean> {
	// One host at a time: binding the wildcard and a loopback address at once could fail on the other's bind.
	return HOSTS.reduce<Promise<boolean>>(
		async (free, host) => (await free) && canBind(port, host),
		Promise.resolve(true),
	);
}
