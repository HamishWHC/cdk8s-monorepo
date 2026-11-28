import { createServer } from "net";

/**
 * Checks whether a TCP port can currently be bound on all host interfaces.
 *
 * This is racy (something may bind the port after the check), but catches ports held by other k3d clusters and
 * unrelated processes before `k3d cluster create` fails part-way through.
 */
export function isPortFree(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.listen({ port, host: "0.0.0.0", exclusive: true }, () => {
			server.close(() => resolve(true));
		});
	});
}
