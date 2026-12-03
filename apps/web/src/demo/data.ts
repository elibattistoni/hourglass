/**
 * Fake data for the demo build (`--mode demo`). Nothing here comes from real
 * logs: every number is made up by the functions below.
 *
 * - {@link typicalDay}: limits that fill up in bursts and reset, as time
 *   passes on the demo clock. Each 5-hour window is followed by an idle gap,
 *   so the "reset" state shows until the next (fake) reply. Codex's first
 *   window runs out, so a visitor sees Low remaining, Almost out, Limit
 *   reached and the reset within about two minutes at the default speed.
 * - {@link SCENARIOS}: fixed situations for the states time alone doesn't
 *   reach (old data, a tool not set up, a lost connection, connecting).
 *
 * Times are Unix seconds. `origin` is when the demo started, so the story
 * starts at the same point whenever the page opens.
 */
import {
	type QuotaReading,
	type RawWindow,
	type ToolId,
	toToolUsage,
} from "@ai-usage-monitor/core";
import type { TokenRow, UsageSnapshot } from "@ai-usage-monitor/ui";

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const FIVE_HOURS = 5 * HOUR;

/** A new reading is captured this often while a tool is in use. */
const CAPTURE_EVERY = 3 * MIN;

/** Floor modulo, also for negative numbers. */
const mod = (n: number, m: number) => ((n % m) + m) % m;

/**
 * Share of a window's final use reached after fraction `x` (0–1) of it: rises
 * in `bursts` steps with quiet stretches between them, never goes down.
 */
export function burstCurve(x: number, bursts: number): number {
	const k = 2 * Math.PI * bursts;
	return x - Math.sin(k * x) / k;
}

/** A repeatable pseudo-random number in [0, 1) for a window number. */
function noise(n: number, salt: number): number {
	const s = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
	return s - Math.floor(s);
}

interface ToolScript {
	tool: ToolId;
	plan: string | null;
	/** Idle time after each 5-hour window before the next one starts. */
	idle: number;
	/** Where the demo starts: seconds into the first 5-hour window and week. */
	fiveHourStart: number;
	weekStart: number;
	/** Percentage used at the end of 5-hour window `n` (above 100: runs out). */
	fiveHourPeak(n: number): number;
	/** Percentage used at the end of week `n`. */
	weekPeak(n: number): number;
	/** Tokens the whole week's limit stands for, and how models share them. */
	weekTokens: number;
	models: readonly (readonly [string, number])[];
}

const SCRIPTS: Record<ToolId, ToolScript> = {
	claude: {
		tool: "claude",
		plan: null,
		idle: 50 * MIN,
		fiveHourStart: 1 * HOUR + 40 * MIN,
		weekStart: 3 * DAY + 5 * HOUR,
		fiveHourPeak: (n) => (n === 0 ? 64 : 45 + 40 * noise(n, 1)),
		weekPeak: (n) => (n === 0 ? 71 : 55 + 35 * noise(n, 2)),
		weekTokens: 42_000_000,
		models: [
			["claude-opus-5-5", 0.64],
			["claude-sonnet-5-5", 0.29],
			["claude-haiku-5-5", 0.07],
		],
	},
	codex: {
		tool: "codex",
		plan: "plus",
		idle: 35 * MIN,
		fiveHourStart: 2 * HOUR + 50 * MIN,
		weekStart: 1 * DAY + 14 * HOUR,
		fiveHourPeak: (n) => (n === 0 ? 112 : 70 + 45 * noise(n, 3)),
		weekPeak: (n) => (n === 0 ? 84 : 60 + 38 * noise(n, 4)),
		weekTokens: 27_000_000,
		models: [
			["gpt-6.2-sol", 0.78],
			["gpt-6.2-astra", 0.22],
		],
	},
};

/** Window number, start and position of time `t` in a repeating cycle. */
function cycleAt(t: number, origin: number, offset: number, period: number) {
	const since = t - origin + offset;
	const n = Math.floor(since / period);
	return { n, start: origin - offset + n * period, into: mod(since, period) };
}

/** The weekly window's numbers at `t`: percentage used and reset time. */
function weekAt(script: ToolScript, t: number, origin: number) {
	const week = cycleAt(t, origin, script.weekStart, WEEK);
	const used = script.weekPeak(week.n) * burstCurve(week.into / WEEK, 7);
	return { used, start: week.start, resetsAt: week.start + WEEK };
}

/**
 * The tool's last reading at time `t`. While a 5-hour window is in use, a
 * reading every few minutes; in the idle gap after it, the window's last
 * reading, whose reset time has passed.
 */
export function readingAt(
	tool: ToolId,
	t: number,
	origin: number,
): QuotaReading {
	const script = SCRIPTS[tool];
	const period = FIVE_HOURS + script.idle;
	const win = cycleAt(t, origin, script.fiveHourStart, period);
	const into = Math.min(
		Math.floor(win.into / CAPTURE_EVERY) * CAPTURE_EVERY,
		FIVE_HOURS - MIN,
	);
	const capturedAt = win.start + into;
	const fiveHour: RawWindow = {
		usedPercent: Math.min(
			100,
			script.fiveHourPeak(win.n) * burstCurve(into / FIVE_HOURS, 4),
		),
		resetsAt: win.start + FIVE_HOURS,
	};
	const week = weekAt(script, capturedAt, origin);
	return {
		capturedAt,
		plan: script.plan,
		windows: {
			fiveHour,
			weekly: {
				usedPercent: Math.min(100, week.used),
				resetsAt: week.resetsAt,
			},
		},
	};
}

/** Local midnight before `t`. */
function dayStart(t: number): number {
	const d = new Date(t * 1000);
	d.setHours(0, 0, 0, 0);
	return Math.floor(d.getTime() / 1000);
}

/**
 * Tokens by model up to the last reading: this week's in proportion to the
 * weekly limit used, today's as the part used since midnight. Nothing for a
 * week that has reset since.
 */
export function tokensAt(tool: ToolId, t: number, origin: number): TokenRow[] {
	const script = SCRIPTS[tool];
	const { capturedAt } = readingAt(tool, t, origin);
	const week = weekAt(script, capturedAt, origin);
	if (t >= week.resetsAt) return [];
	const from = Math.min(capturedAt, Math.max(dayStart(t), week.start));
	const tokens = (used: number) => (used / 100) * script.weekTokens;
	const weekTotal = tokens(week.used);
	const todayTotal = Math.max(
		0,
		weekTotal - tokens(weekAt(script, from, origin).used),
	);
	return script.models
		.map(([model, share]) => ({
			model,
			today: Math.floor(todayTotal * share),
			week: Math.floor(weekTotal * share),
		}))
		.filter((row) => row.week > 0);
}

export interface DemoData {
	snapshot: UsageSnapshot;
	tokens: Partial<Record<ToolId, TokenRow[]>>;
}

/** The "Typical day" scenario at demo time `t`. */
export function typicalDay(t: number, origin: number): DemoData {
	return {
		snapshot: {
			generatedAt: t,
			tools: {
				claude: toToolUsage("claude", readingAt("claude", t, origin), t),
				codex: toToolUsage("codex", readingAt("codex", t, origin), t),
			},
		},
		tokens: {
			claude: tokensAt("claude", t, origin),
			codex: tokensAt("codex", t, origin),
		},
	};
}

/** A reading with both windows, relative to `now`. */
function fixed(
	now: number,
	plan: string | null,
	ago: number,
	fiveHour: [used: number, resetsIn: number],
	weekly: [used: number, resetsIn: number],
): QuotaReading {
	return {
		capturedAt: now - ago,
		plan,
		windows: {
			fiveHour: { usedPercent: fiveHour[0], resetsAt: now + fiveHour[1] },
			weekly: { usedPercent: weekly[0], resetsAt: now + weekly[1] },
		},
	};
}

/** A fixed snapshot made of two readings (or reasons there are none). */
function situation(
	now: number,
	claude: QuotaReading | "no-source" | "no-quota-data",
	codex: QuotaReading | "no-source" | "no-quota-data",
): DemoData {
	const rows = (tool: ToolId, reading: typeof claude) =>
		typeof reading === "string" ? [] : tokensAt(tool, now, now);
	return {
		snapshot: {
			generatedAt: now,
			tools: {
				claude: toToolUsage("claude", claude, now),
				codex: toToolUsage("codex", codex, now),
			},
		},
		tokens: { claude: rows("claude", claude), codex: rows("codex", codex) },
	};
}

const claudeFine = (now: number) =>
	fixed(
		now,
		null,
		2 * MIN,
		[23, 3 * HOUR + 41 * MIN],
		[38, 2 * DAY + 6 * HOUR],
	);

export type ScenarioId =
	| "typical"
	| "low"
	| "limit"
	| "stale"
	| "not-set-up"
	| "lost"
	| "connecting";

export interface Scenario {
	id: ScenarioId;
	label: string;
	/** The data at real time `now`; `null` while connecting (no data yet). */
	data(now: number): DemoData | null;
}

export const SCENARIOS: readonly Scenario[] = [
	{
		id: "typical",
		label: "Typical day",
		data: (now) => typicalDay(now, now),
	},
	{
		id: "low",
		label: "Running low",
		data: (now) =>
			situation(
				now,
				fixed(now, null, 1 * MIN, [78.4, 1 * HOUR + 12 * MIN], [62, DAY]),
				fixed(now, "plus", 4 * MIN, [41, 3 * HOUR], [91.3, 2 * DAY + HOUR]),
			),
	},
	{
		id: "limit",
		label: "Limit reached",
		data: (now) =>
			situation(
				now,
				claudeFine(now),
				fixed(now, "plus", 3 * MIN, [100, 47 * MIN], [73.5, 4 * DAY]),
			),
	},
	{
		id: "stale",
		label: "Old data",
		data: (now) =>
			situation(
				now,
				fixed(now, null, 2 * HOUR + 40 * MIN, [30, 2 * HOUR], [44, 3 * DAY]),
				fixed(
					now,
					"plus",
					1 * HOUR + 20 * MIN,
					[81, 1 * HOUR],
					[35.2, 4 * DAY],
				),
			),
	},
	{
		id: "not-set-up",
		label: "Tool not set up",
		data: (now) => situation(now, claudeFine(now), "no-source"),
	},
	{
		id: "lost",
		label: "Connection lost",
		data: (now) =>
			situation(
				now,
				claudeFine(now),
				fixed(now, "plus", 9 * MIN, [52, 2 * HOUR], [35.2, 4 * DAY]),
			),
	},
	{ id: "connecting", label: "Connecting", data: () => null },
];

export function scenario(id: ScenarioId): Scenario {
	return SCENARIOS.find((s) => s.id === id) ?? (SCENARIOS[0] as Scenario);
}
