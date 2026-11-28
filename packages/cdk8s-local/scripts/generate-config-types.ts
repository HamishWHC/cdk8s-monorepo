import { compileFromFile } from "json-schema-to-typescript";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const tsFile = await compileFromFile(path.join(import.meta.dirname, "../src/k3d-config/v1alpha5.json"), {
	style: {
		bracketSpacing: true,
		useTabs: true,
		trailingComma: "all",
	},
	customName: (s, n) => (s.title === "SimpleConfig" ? "K3dSimpleConfigV1Alpha5" : n),
});

await writeFile(path.join(import.meta.dirname, "../src/k3d-config/v1alpha5.ts"), tsFile);
