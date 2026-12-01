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

/** Claude's window of `kind` in a message (a valid `ok` reading). */
const claudeWindow = (m: Record<string, unknown>, kind: string) =>
	(tools(m).claude.usage.windows as Record<string, Record<string, unknown>>)[
		kind
	] as Record<string, unknown>;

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
		// Values a Date can't hold, or that break the model's own rules, would
		// show as a false reset or a wrong number (Codex review, PR #8).
		[
			"a reset time a Date can't hold",
			(m) => {
				claudeWindow(m, "fiveHour").resetsAt = -1e20;
			},
		],
		[
			"a far-future reset time",
			(m) => {
				claudeWindow(m, "weekly").resetsAt = 1e20;
			},
		],
		[
			"a capture time a Date can't hold",
			(m) => (tools(m).claude.usage.capturedAt = 1e20),
		],
		["a negative data age", (m) => (tools(m).claude.usage.ageSeconds = -5)],
		[
			"a percentage above 100",
			(m) => {
				const w = claudeWindow(m, "fiveHour");
				w.usedPercent = 120;
				w.leftPercent = -20;
			},
		],
		[
			"used and left that don't add up to 100",
			(m) => {
				claudeWindow(m, "fiveHour").leftPercent = 50;
			},
		],
		[
			"a reset window with usage above 0",
			(m) => {
				const w = claudeWindow(m, "fiveHour");
				w.state = "reset";
			},
		],
		[
			"a reset window without a reset time",
			(m) => {
				const w = claudeWindow(m, "fiveHour");
				Object.assign(w, {
					state: "reset",
					usedPercent: 0,
					leftPercent: 100,
					resetsAt: null,
				});
			},
		],
		[
			"an unavailable window with numbers",
			(m) => {
				claudeWindow(m, "fiveHour").state = "unavailable";
			},
		],
		[
			"a stale window in fresh data",
			(m) => {
				claudeWindow(m, "fiveHour").state = "stale";
			},
		],
		// "reset" means the reset time had passed when the server made the
		// message, and only then (Codex review, PR #8).
		[
			"a reset that hasn't happened yet",
			(m) => {
				Object.assign(claudeWindow(m, "fiveHour"), {
					state: "reset",
					usedPercent: 0,
					leftPercent: 100,
					resetsAt: (m.generatedAt as number) + 3600,
				});
			},
		],
		[
			"a normal window whose reset time has already passed",
			(m) => {
				claudeWindow(m, "fiveHour").resetsAt = m.generatedAt as number;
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

describe("parseUsageMessage, consistent values", () => {
	it("accepts reset, stale and unavailable windows that follow the model", () => {
		const s = sampleSnapshot("codexReset", "codexStaleLow");
		const m = {
			generatedAt: s.generatedAt,
			tools: {
				claude: { usage: s.tools.claude },
				codex: { usage: s.tools.codex },
			},
		};
		expect(parseUsageMessage(JSON.stringify(m))).toEqual(s);
		const half = sampleSnapshot("claudeOk", "codexHalf");
		expect(
			parseUsageMessage(
				JSON.stringify({
					generatedAt: half.generatedAt,
					tools: {
						claude: { usage: half.tools.claude },
						codex: { usage: half.tools.codex },
					},
				}),
			),
		).toEqual(half);
	});
});

describe("parseUsageMessage, reset times", () => {
	it("accepts a reset exactly at the message time", () => {
		const m = message();
		Object.assign(claudeWindow(m, "fiveHour"), {
			state: "reset",
			usedPercent: 0,
			leftPercent: 100,
			resetsAt: m.generatedAt as number,
		});
		expect(parseUsageMessage(JSON.stringify(m))?.tools.claude).toMatchObject({
			windows: { fiveHour: { state: "reset" } },
		});
	});
});

describe("parseUsageMessage tokens", () => {
	const counts = (
		input: number,
		output = 0,
		cacheWrite = 0,
		cacheRead = 0,
	) => ({
		input,
		output,
		cacheWrite,
		cacheRead,
	});
	const row = (model: string, today: unknown, week: unknown) => ({
		model,
		today,
		week,
	});
	/** A valid message whose tools carry `tokens`. */
	function withTokens(claude: unknown, codex?: unknown): string {
		const m = message();
		const t = m.tools as Record<string, Record<string, unknown>>;
		(t.claude as Record<string, unknown>).tokens = claude;
		if (codex !== undefined)
			(t.codex as Record<string, unknown>).tokens = codex;
		return JSON.stringify(m);
	}

	it("turns each model's counts into the number the table shows", () => {
		const parsed = parseUsageMessage(
			withTokens(
				[
					row(
						"claude-opus-5-5",
						counts(1, 10, 100, 5000),
						counts(2, 20, 200, 9000),
					),
				],
				[],
			),
		);
		expect(parsed?.tokens).toEqual({
			claude: [{ model: "claude-opus-5-5", today: 111, week: 222 }],
			codex: [],
		});
	});

	it("accepts 100 models with counts of 1e13, and their sums stay exact", () => {
		const big = counts(1e13, 1e13, 1e13, 1e13);
		const rows = Array.from({ length: 100 }, (_, i) => row(`m${i}`, big, big));
		const parsed = parseUsageMessage(withTokens(rows));
		const week = parsed?.tokens?.claude?.reduce((sum, r) => sum + r.week, 0);
		expect(week).toBe(3e15);
		expect(Number.isSafeInteger(week)).toBe(true);
	});

	it("has no tokens when the server sends none or null", () => {
		expect(
			parseUsageMessage(JSON.stringify(message()))?.tokens,
		).toBeUndefined();
		expect(parseUsageMessage(withTokens(null, null))?.tokens).toBeUndefined();
	});

	it.each([
		["not a list", { model: "m" }],
		[
			"a model name that can't be shown",
			[row("<b>x</b>", counts(1), counts(1))],
		],
		[
			"a model listed twice",
			[row("m", counts(1), counts(1)), row("m", counts(1), counts(1))],
		],
		[
			"a missing count",
			[row("m", { input: 1, output: 1, cacheWrite: 1 }, counts(1, 1, 1))],
		],
		["a negative count", [row("m", counts(-1), counts(1))]],
		["a fractional count", [row("m", counts(0.5), counts(1))]],
		[
			"a count as a string",
			[row("m", counts(1), { ...counts(1), output: "2" })],
		],
		["an unsafe integer", [row("m", counts(1), counts(2 ** 53))]],
		["a count above 1e13", [row("m", counts(1), counts(1e13 + 1))]],
		[
			"more than 100 models",
			Array.from({ length: 101 }, (_, i) => row(`m${i}`, counts(1), counts(1))),
		],
		[
			"today larger than the week",
			[row("m", counts(0, 0, 0, 5), counts(1, 1, 1, 1))],
		],
	])(
		"drops a tool's tokens for %s, keeping its quota and the other tool",
		(_, bad) => {
			const parsed = parseUsageMessage(
				withTokens(bad, [row("gpt-6.2-sol", counts(1), counts(1))]),
			);
			expect(parsed?.tools.claude.state).toBe("ok");
			expect(parsed?.tokens).toEqual({
				codex: [{ model: "gpt-6.2-sol", today: 1, week: 1 }],
			});
		},
	);
});
