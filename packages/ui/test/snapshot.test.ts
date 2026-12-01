import { describe, expect, it } from "vitest";
import { sampleSnapshot } from "../src/samples";
import { parseUsageMessage } from "../src/snapshot";

/** A message as the server sends it: each tool `{ usage, glance }`. */
function message(): Record<string, unknown> {
	const s = sampleSnapshot("claudeOk", "codexHalf");
	return {
		generatedAt: s.generatedAt,
		tools: {
			claude: { usage: s.tools.claude, glance: { leftPercent: 59 } },
			codex: { usage: s.tools.codex, glance: null },
		},
	};
}

type ToolJson = { usage: Record<string, unknown> };
const tools = (m: Record<string, unknown>) =>
	m.tools as { claude: ToolJson; codex?: ToolJson };

describe("parseUsageMessage", () => {
	it("keeps both tools' usage and drops the glance field", () => {
		const parsed = parseUsageMessage(JSON.stringify(message()));
		expect(parsed).toEqual(sampleSnapshot("claudeOk", "codexHalf"));
	});

	it("accepts unavailable tools", () => {
		const s = sampleSnapshot("no-source", "no-quota-data");
		const m = {
			generatedAt: s.generatedAt,
			tools: {
				claude: { usage: s.tools.claude },
				codex: { usage: s.tools.codex },
			},
		};
		expect(parseUsageMessage(JSON.stringify(m))).toEqual(s);
	});

	it.each<[string, (m: Record<string, unknown>) => void]>([
		["no generatedAt", (m) => delete m.generatedAt],
		["a tool missing", (m) => delete tools(m).codex],
		["an unknown tool state", (m) => (tools(m).claude.usage.state = "maybe")],
		[
			"an unknown reason",
			(m) => {
				tools(m).claude.usage = {
					tool: "claude",
					state: "unavailable",
					reason: "gone",
				};
			},
		],
		[
			"a capture time that isn't a number",
			(m) => (tools(m).claude.usage.capturedAt = "now"),
		],
		["a plan that isn't text", (m) => (tools(m).claude.usage.plan = 5)],
		[
			"a window missing",
			(m) =>
				delete (tools(m).claude.usage.windows as Record<string, unknown>)
					.weekly,
		],
		[
			"a percentage that isn't a number",
			(m) => {
				const w = tools(m).claude.usage.windows as Record<
					string,
					Record<string, unknown>
				>;
				(w.fiveHour as Record<string, unknown>).usedPercent = "9";
			},
		],
		[
			"an available window without a number",
			(m) => {
				const w = tools(m).claude.usage.windows as Record<
					string,
					Record<string, unknown>
				>;
				(w.fiveHour as Record<string, unknown>).usedPercent = null;
			},
		],
		[
			"an unknown window state",
			(m) => {
				const w = tools(m).claude.usage.windows as Record<
					string,
					Record<string, unknown>
				>;
				(w.fiveHour as Record<string, unknown>).state = "full";
			},
		],
	])("rejects a message with %s", (_, change) => {
		const m = message();
		change(m);
		expect(parseUsageMessage(JSON.stringify(m))).toBeNull();
	});

	it.each(["", "not json", "null", "[]", '"text"'])("rejects %j", (data) => {
		expect(parseUsageMessage(data)).toBeNull();
	});
});
