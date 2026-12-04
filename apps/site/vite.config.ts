import { defineConfig } from "vite";

// The product page: one static HTML page and its CSS, no JavaScript.
export default defineConfig({
	// Unknown paths (such as /demo/, which the deploy serves from apps/web's demo
	// build) get a 404 here, not this page.
	appType: "mpa",
	build: {
		// The page has no scripts, so no module-preload polyfill either.
		modulePreload: { polyfill: false },
	},
	server: { host: "127.0.0.1" },
	preview: { host: "127.0.0.1" },
});
