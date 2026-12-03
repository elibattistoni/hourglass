// @vitest-environment node
// The config reads files by path, which needs Node, not jsdom.
import type { ConfigEnv, UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import config, { demoEntry, LIVE_ENTRY_FILE } from "../vite.config";

const configFor = (mode: string) =>
	(config as (env: ConfigEnv) => UserConfig)({ mode, command: "serve" });

/** The plugin's HTML rewrite, as Vite calls it. */
const rewrite = (html: string, path: string) =>
	(
		demoEntry.transformIndexHtml as {
			handler: (html: string, ctx: { path: string }) => string;
		}
	).handler(html, { path });

const load = (id: string) =>
	(demoEntry.load as (id: string) => unknown).call({}, id);

const INDEX = '<script type="module" src="/src/main.tsx"></script>';

describe("vite config", () => {
	it("proxies /api to the local server, except in demo mode", () => {
		expect(configFor("development").server?.proxy).toHaveProperty("/api");
		expect(configFor("demo").server?.proxy).toBeUndefined();
		expect(configFor("demo").plugins).toEqual([demoEntry]);
		expect(configFor("development").plugins).toEqual([]);
	});

	it("starts the demo's entry whatever address reached the page", () => {
		for (const path of ["/index.html", "/%69ndex.html", "//index.html", "/x"]) {
			expect(rewrite(INDEX, path)).toBe(
				'<script type="module" src="/src/demo/main.tsx"></script>',
			);
		}
		const gallery = '<script type="module" src="/src/gallery.tsx"></script>';
		expect(rewrite(gallery, "/gallery.html")).toBe(gallery);
	});

	it("refuses to load the local app's entry in demo mode", () => {
		expect(LIVE_ENTRY_FILE).toMatch(/apps\/web\/src\/main\.tsx$/);
		expect(() => load(LIVE_ENTRY_FILE)).toThrow(/local app/);
		expect(() => load(`${LIVE_ENTRY_FILE}?t=1`)).toThrow();
		// Only that file: the demo's entry and other packages' load as usual.
		expect(
			load(LIVE_ENTRY_FILE.replace("src/main", "src/demo/main")),
		).toBeNull();
		expect(load("/elsewhere/src/main.tsx")).toBeNull();
	});
});
