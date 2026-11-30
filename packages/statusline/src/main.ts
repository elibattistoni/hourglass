/**
 * Entry point for Claude Code's `statusLine` setting:
 * `node /path/to/ai-usage-monitor/packages/statusline/dist/main.js`
 */
import { text } from "node:stream/consumers";
import { defaultSnapshotDir } from "@ai-usage-monitor/core/node";
import { statusLineMain } from "./statusline.js";

const { stdout, stderr } = await statusLineMain(
	() => text(process.stdin),
	defaultSnapshotDir(),
	Math.floor(Date.now() / 1000),
);
process.stderr.write(stderr);
process.stdout.write(stdout);
