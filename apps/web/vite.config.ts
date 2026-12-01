import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Core's source, so the app builds and runs without building core first.
const coreSource = fileURLToPath(
	new URL("../../packages/core/src/index.ts", import.meta.url),
);

export default defineConfig({
	resolve: {
		alias: [{ find: /^@ai-usage-monitor\/core$/, replacement: coreSource }],
	},
	build: {
		// Current browsers support module preloading; the polyfill isn't needed.
		modulePreload: { polyfill: false },
	},
	server: {
		host: "127.0.0.1",
		// `pnpm dev` talks to the local server (start it separately).
		proxy: {
			"/api": { target: "http://127.0.0.1:4747", changeOrigin: true },
		},
	},
});
