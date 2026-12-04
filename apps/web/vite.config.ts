import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { DEMO_THEME } from "./src/theme";

// Core's source, so the app builds and runs without building core first.
const coreSource = fileURLToPath(
	new URL("../../packages/core/src/index.ts", import.meta.url),
);

const LIVE_ENTRY = "/src/main.tsx";
const DEMO_ENTRY = "/src/demo/main.tsx";
/** The local app's entry on disk, the one module demo mode refuses. */
export const LIVE_ENTRY_FILE = fileURLToPath(
	new URL(`.${LIVE_ENTRY}`, import.meta.url),
);

/**
 * In demo mode, every HTML page starts the demo's entry instead of the local
 * app's, so the demo build holds no code that connects to a server and the
 * local build holds no demo code or fake data. Matched on the page's content,
 * not its address: `/%69ndex.html` or `//index.html` reach the same file. The
 * local app's entry can't load at all in demo mode, and there is no `/api`
 * proxy (below), so no way leads to real usage.
 *
 * The dashboard page also gets the demo's default theme on `<html>`, so the
 * first paint, before the script runs, is already dark rather than the
 * system's theme. The script then applies a saved choice, if any. And it gets
 * the demo's own name and description, which link previews and search show
 * (the script then puts the limits in the title).
 */
export const demoEntry: Plugin = {
	name: "demo-entry",
	transformIndexHtml: {
		// Before Vite turns the entry into the built file's name.
		order: "pre",
		handler: (html) => {
			if (!html.includes(`src="${LIVE_ENTRY}"`)) return html;
			const page = html
				.replaceAll(`src="${LIVE_ENTRY}"`, `src="${DEMO_ENTRY}"`)
				.replace(
					/<title>[^<]*<\/title>/,
					`<title>${DEMO_TITLE}</title>\n\t\t<meta name="description" content="${DEMO_DESCRIPTION}" />`,
				);
			return DEMO_THEME.fallback === "system"
				? page
				: page.replace(/<html\b/, `<html data-theme="${DEMO_THEME.fallback}"`);
		},
	},
	load(id) {
		if (id.split("?")[0] === LIVE_ENTRY_FILE) {
			throw new Error(`${LIVE_ENTRY} is the local app: not in demo mode`);
		}
		return null;
	},
};

/** The demo page's name and description, before its script runs. */
export const DEMO_TITLE = "Hourglass live demo";
export const DEMO_DESCRIPTION =
	"Hourglass on made-up data: Claude Code and Codex limits filling and resetting, at 120× speed.";

/** Where the demo is served when deployed: the product page is at `/`. */
export const DEMO_BASE = "/demo/";

/**
 * The local server's Content-Security-Policy (apps/server), less
 * `frame-ancestors`, which a `<meta>` can't set.
 */
export const DEMO_CSP =
	"default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'";

/**
 * The deployed demo is static files on a host that sends no headers of its
 * own (GitHub Pages), so the built page carries the local server's policy as
 * `<meta>` tags: own files only, no referrer. Build only: the dev server
 * injects its own client script.
 */
export const demoPolicy: Plugin = {
	name: "demo-policy",
	apply: "build",
	transformIndexHtml: (html) =>
		html.replace(
			/<meta charset="utf-8" \/>/,
			`$&\n\t\t<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}" />\n\t\t<meta name="referrer" content="no-referrer" />`,
		),
};

/** Inter Tight's licence, next to the font in packages/ui. */
export const FONT_LICENCE_FILE = fileURLToPath(
	new URL("../../packages/ui/src/fonts/inter-tight-OFL.txt", import.meta.url),
);

/**
 * The font's licence (SIL OFL) asks that its text travel with the font, so
 * every build, local and demo, carries it next to the font in `assets/`,
 * wherever it is hosted.
 */
export const fontLicence: Plugin = {
	name: "font-licence",
	apply: "build",
	async generateBundle() {
		this.emitFile({
			type: "asset",
			fileName: "assets/inter-tight-OFL.txt",
			source: await readFile(FONT_LICENCE_FILE, "utf8"),
		});
	},
};

export default defineConfig(({ mode }) => ({
	plugins:
		mode === "demo" ? [demoEntry, demoPolicy, fontLicence] : [fontLicence],
	// The demo's files are served under /demo/, the local app's from the root.
	base: mode === "demo" ? DEMO_BASE : "/",
	resolve: {
		alias: [{ find: /^@ai-usage-monitor\/core$/, replacement: coreSource }],
	},
	build: {
		// Per mode, so `vite preview --mode demo` serves the demo build, not the
		// local one.
		outDir: mode === "demo" ? "dist-demo" : "dist",
		// Current browsers support module preloading; the polyfill isn't needed.
		modulePreload: { polyfill: false },
	},
	server: {
		host: "127.0.0.1",
		// `pnpm dev` talks to the local server (start it separately); the demo
		// never does.
		...(mode === "demo"
			? {}
			: {
					proxy: {
						"/api": { target: "http://127.0.0.1:4747", changeOrigin: true },
					},
				}),
	},
}));
