/**
 * Starts the local dashboard server: `pnpm --filter @ai-usage-monitor/server start`
 * (after `pnpm build`). Port: `AI_USAGE_MONITOR_PORT`, default 4747.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	defaultCodexHome,
	defaultSnapshotDir,
	nodeFiles,
} from "@ai-usage-monitor/core/node";
import { portFrom } from "./config.js";
import { startServer } from "./server.js";
import { readUsage } from "./usage.js";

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
};
// apps/server/dist/main.js → apps/web/dist
const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));

try {
	const server = await startServer({
		port,
		readUsage: () => readUsage(sources, Math.floor(Date.now() / 1000)),
		webRoot: existsSync(webDist) ? webDist : null,
		watchTargets: [
			{ path: sources.snapshotDir, recursive: false },
			{ path: `${sources.codexHome}/sessions`, recursive: true },
			{ path: `${sources.codexHome}/archived_sessions`, recursive: true },
		],
	});
	process.stdout.write(`AI usage monitor: ${server.url}\n`);
	const stop = () => {
		void server.close().then(() => process.exit(0));
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
} catch (error) {
	const code = (error as NodeJS.ErrnoException).code;
	process.stderr.write(
		code === "EADDRINUSE"
			? `Port ${port} is in use. Set AI_USAGE_MONITOR_PORT to another port.\n`
			: `Could not start the server: ${String(error)}\n`,
	);
	process.exit(1);
}
