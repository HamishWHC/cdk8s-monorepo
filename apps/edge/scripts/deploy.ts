/**
 * Deploys the edge, then writes what the cluster needs from it to 1Password, where External Secrets reads it:
 *
 * - `cloudflare-tunnel`: the tunnel's `token` (cloudflared) and `tunnelId` (the public external-dns's target).
 *
 * Run with `pnpm run deploy` from apps/edge. Alchemy's Cloudflare credentials come from my Alchemy profile; the
 * 1Password service account comes from secretspec (secretspec.toml).
 */
import { createClient, ItemCategory, ItemFieldType, type Client, type ItemField } from "@1password/sdk";
import { execa } from "execa";
import { SecretSpec } from "secretspec";

const STAGE = "prod";
const VAULT = "Homelab";
const TUNNEL_RESOURCE = "HomelabTunnel";
/** How Alchemy's state marks a sealed secret, which `state read --reveal` shows as `{ "__redacted__": "<value>" }`. */
const REDACTED_MARKER = "__redacted__";

/** Runs the Alchemy CLI and returns what it printed. */
async function alchemy(args: string[]) {
	const { stdout } = await execa("alchemy", args, { preferLocal: true });
	return stdout;
}

await execa("alchemy", ["deploy", "--stage", STAGE], { preferLocal: true, stdio: "inherit" });

const tunnel = await readTunnel();
const onePassword = await connect();
await upsertItem(onePassword, "cloudflare-tunnel", [
	{ id: "token", title: "token", fieldType: ItemFieldType.Concealed, value: tunnel.token },
	{ id: "tunnelId", title: "tunnelId", fieldType: ItemFieldType.Text, value: tunnel.tunnelId },
]);
process.stdout.write(`Wrote ${VAULT}/cloudflare-tunnel.\n`);

/** The tunnel's ID and token, from its resource in Alchemy's state. */
async function readTunnel() {
	const paths = await alchemy(["state", "list", "--recursive"]);
	const path = paths.split("\n").find((line) => line.includes(`/${STAGE}/`) && line.endsWith(`/${TUNNEL_RESOURCE}`));
	if (!path) throw new Error(`No ${TUNNEL_RESOURCE} in the ${STAGE} stage's state. Did the deploy succeed?`);

	const state: unknown = JSON.parse(await alchemy(["state", "read", path, "--reveal"]));
	const tunnelId = find(state, "tunnelId");
	const token = find(state, "token");
	const sealed = isRecord(token) ? token[REDACTED_MARKER] : token;
	if (typeof tunnelId !== "string" || typeof sealed !== "string") {
		throw new Error(`${path}'s state has no tunnelId and token. Has Alchemy's state format changed?`);
	}
	return { tunnelId, token: sealed };
}

/** The first value under `key`, anywhere in `value`. */
function find(value: unknown, key: string): unknown {
	if (Array.isArray(value)) {
		for (const item of value) {
			const found = find(item, key);
			if (found !== undefined) return found;
		}
	} else if (isRecord(value)) {
		if (Object.hasOwn(value, key)) return value[key];
		for (const inner of Object.values(value)) {
			const found = find(inner, key);
			if (found !== undefined) return found;
		}
	}
	return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function connect() {
	const resolved = await SecretSpec.builder()
		.withPath(new URL("../secretspec.toml", import.meta.url).pathname)
		.withProfile(STAGE)
		.withReason("apps/edge deploy: write the cluster's 1Password items")
		.loadAsync();
	const token = resolved.fields()["ONEPASSWORD_SERVICE_ACCOUNT_TOKEN"];
	if (!token) throw new Error("secretspec returned no ONEPASSWORD_SERVICE_ACCOUNT_TOKEN.");
	return createClient({ auth: token, integrationName: "homelab edge deploy", integrationVersion: "1.0.0" });
}

/** Creates the item `title` in the vault, or replaces its fields: they're Alchemy's, so manual edits are lost. */
async function upsertItem(client: Client, title: string, fields: ItemField[]) {
	const vault = (await client.vaults.list()).find((v) => v.title === VAULT);
	if (!vault) throw new Error(`The service account can't see a vault named ${VAULT}.`);

	const existing = (await client.items.list(vault.id)).find((item) => item.title === title);
	if (!existing) {
		await client.items.create({
			vaultId: vault.id,
			title,
			category: ItemCategory.Server,
			fields,
			tags: ["homelab", "edge"],
		});
		return;
	}
	const item = await client.items.get(vault.id, existing.id);
	await client.items.put({ ...item, fields });
}
