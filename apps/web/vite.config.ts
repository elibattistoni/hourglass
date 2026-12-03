import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

// Core's source, so the app builds and runs without building core first.
const coreSource = fileURLToPath(
	new URL("../../packages/core/src/index.ts", import.meta.url),
);

const LIVE_ENTRY = "/src/main.tsx";
const DEMO_ENTRY = "/src/demo/main.tsx";

/**
 * In demo mode, index.html starts the demo's entry instead of the local
 * app's, so the demo build holds no code that connects to a server and the
 * local build holds no demo code or fake data.
 */
const demoEntry: Plugin = {
	name: "demo-entry",
	transformIndexHtml: {
		// Before Vite turns the entry into the built file's name.
		order: "pre",
		handler(html, { path }) {
			if (path !== "/index.html") return html;
			if (!html.includes(`src="${LIVE_ENTRY}"`)) {
				throw new Error(`index.html doesn't load ${LIVE_ENTRY}`);
			}
			return html.replace(`src="${LIVE_ENTRY}"`, `src="${DEMO_ENTRY}"`);
		},
	},
};

export default defineConfig(({ mode }) => ({
	plugins: mode === "demo" ? [demoEntry] : [],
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
}));
