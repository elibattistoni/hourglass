/**
 * Entry point for Claude Code's `statusLine` setting:
 * `node /path/to/ai-usage-monitor/packages/statusline/dist/main.js`
 */
import { text } from "node:stream/consumers";
import { defaultSnapshotDir } from "@ai-usage-monitor/core/node";
import { runStatusLine } from "./statusline.js";

const { line, saveError } = await runStatusLine(
	await text(process.stdin),
	defaultSnapshotDir(),
	Math.floor(Date.now() / 1000),
);
if (saveError !== null) {
	process.stderr.write(
		`ai-usage-monitor: snapshot not saved: ${saveError.message}\n`,
	);
}
// Always print and exit 0: a failed save must not blank the status line.
process.stdout.write(`${line}\n`);
