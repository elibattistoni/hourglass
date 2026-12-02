/**
 * Starts the local dashboard server: `pnpm --filter @ai-usage-monitor/server start`
 * (after `pnpm build`). Port: `AI_USAGE_MONITOR_PORT`, default 4747.
 * `--open` (what `pnpm start` passes) opens it in the browser; if the port is
 * taken by a server already running, it opens that one instead.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	defaultClaudeProjectsDir,
	defaultCodexHome,
	defaultSnapshotDir,
	nodeFiles,
} from "@ai-usage-monitor/core/node";
import { argsFrom, portFrom } from "./config.js";
import { openInBrowser, runningMonitor } from "./open.js";
import { HOST, startServer } from "./server.js";
import { usageReader } from "./usage.js";

const args = argsFrom(process.argv.slice(2));
if (args === null) {
	process.stderr.write("Usage: node apps/server/dist/main.js [--open]\n");
	process.exit(2);
}

async function openDashboard(url: string): Promise<void> {
	if (!(await openInBrowser(url))) {
		process.stderr.write(`Couldn't open a browser. Open ${url} yourself.\n`);
	}
}

const port = portFrom(process.env.AI_USAGE_MONITOR_PORT);
if (port === null) {
	process.stderr.write(
		"AI_USAGE_MONITOR_PORT must be a number from 1024 to 65535 that browsers allow (e.g. not 6000)\n",
	);
	process.exit(1);
}

const sources = {
	files: nodeFiles,
	snapshotDir: defaultSnapshotDir(),
	codexHome: defaultCodexHome(),
	claudeProjectsDir: defaultClaudeProjectsDir(),
};
const readUsage = usageReader(sources);
// apps/server/dist/main.js → apps/web/dist
const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));

try {
	const server = await startServer({
		port,
		readUsage: () => readUsage(Math.floor(Date.now() / 1000)),
		webRoot: existsSync(webDist) ? webDist : null,
		// Claude Code's own logs aren't watched (yet): they change several
		// times a second while it replies. The status-line snapshot changes
		// after each reply, which is enough to refresh the token counts too;
		// the 30 s refresh does the rest.
		watchTargets: [
			{ path: sources.snapshotDir, recursive: false },
			{ path: `${sources.codexHome}/sessions`, recursive: true },
			{ path: `${sources.codexHome}/archived_sessions`, recursive: true },
		],
	});
	const stop = () => {
		void server.close().then(() => process.exit(0));
	};
	// Before opening the browser, so Ctrl+C stops the server cleanly while
	// the opener runs.
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	process.stdout.write(`AI usage monitor: ${server.url} (Ctrl+C stops it)\n`);
	if (args.open) await openDashboard(server.url);
} catch (error) {
	const code = (error as NodeJS.ErrnoException).code;
	const url = `http://${HOST}:${port}/`;
	const running =
		code === "EADDRINUSE" && args.open ? await runningMonitor(url) : null;
	if (running === "dashboard") {
		process.stdout.write(`AI usage monitor is already running: ${url}\n`);
		await openDashboard(url);
		process.exit(0);
	}
	if (running === "api-only") {
		process.stderr.write(
			`AI usage monitor is already running at ${url}, but without the dashboard build. Stop it and run pnpm start again.\n`,
		);
		process.exit(1);
	}
	process.stderr.write(
		code === "EADDRINUSE"
			? `Port ${port} is in use. Set AI_USAGE_MONITOR_PORT to another port.\n`
			: `Could not start the server: ${String(error)}\n`,
	);
	process.exit(1);
}
