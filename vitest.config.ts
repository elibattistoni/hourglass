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
	test: {
		projects: [
			{
				extends: true,
				test: {
					name: "node",
					include: [
						"packages/{core,statusline}/test/**/*.test.ts",
						"apps/server/test/**/*.test.ts",
					],
				},
			},
			{
				// React components and the web app, in a simulated browser (jsdom).
				extends: true,
				test: {
					name: "dom",
					include: [
						"packages/ui/test/**/*.test.{ts,tsx}",
						"apps/web/test/**/*.test.{ts,tsx}",
					],
					environment: "jsdom",
					setupFiles: ["./packages/ui/test/setup.ts"],
				},
			},
		],
	},
});
