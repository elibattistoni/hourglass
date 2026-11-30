import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const coreSource = (file: string) =>
	fileURLToPath(new URL(`./packages/core/src/${file}`, import.meta.url));

// Tests import workspace packages from source, so they run without a build.
export default defineConfig({
	resolve: {
		alias: [
			{
				find: /^@ai-usage-monitor\/core$/,
				replacement: coreSource("index.ts"),
			},
			{
				find: /^@ai-usage-monitor\/core\/node$/,
				replacement: coreSource("node.ts"),
			},
		],
	},
});
