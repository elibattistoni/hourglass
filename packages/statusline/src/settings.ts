/**
 * Adds, replaces or removes the `statusLine` entry in Claude Code's
 * `settings.json` text. Pure: no file access (see `setup.ts`).
 *
 * The edit touches only the bytes of that one entry; the rest of the file
 * stays byte for byte as it was (formatting, key order, numbers JSON.parse
 * would round). Every edit is checked by parsing the result: it must equal the
 * original settings with only `statusLine` changed, or nothing is written.
 */

export const STATUS_LINE_KEY = "statusLine";

/** Paths ending like this are this project's status-line script. */
const OUR_SCRIPT = /\/packages\/statusline\/dist\/main\.js['"]?$/;

/**
 * `node`, spaces or tabs, and exactly one argument that is an absolute path:
 * unquoted with only the characters {@link shellQuote} leaves unquoted,
 * single-quoted (with `'\''` for a quote, as `shellQuote` writes it), or
 * double-quoted without anything the shell would expand. So these aren't
 * ours: `node wrapper.js …/main.js` (our script as another one's argument),
 * `node --import=…/main.js` (an option), `node #…` (a comment), globs, and a
 * line break after `node` (two commands).
 */
const NODE_WITH_ONE_ARGUMENT =
	/^node[ \t]+(?:\/[\w@%+=:,./-]*|'\/[^']*'(?:\\''[^']*')*|"\/[^"\\$`]*")$/;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export type StatusLineValue = Json;

/** The `statusLine` value install writes. */
export function statusLineFor(command: string): JsonObject {
	return { type: "command", command };
}

/** Quotes a path for the shell Claude Code runs the command in, if needed. */
export function shellQuote(path: string): string {
	return /^[\w@%+=:,./-]+$/.test(path)
		? path
		: `'${path.replaceAll("'", `'\\''`)}'`;
}

/** `node <script>`, the command install writes. */
export function commandFor(scriptPath: string): string {
	return `node ${shellQuote(scriptPath)}`;
}

/**
 * Whether a `statusLine` value runs this project's script, from this or any
 * other copy of the repo (a moved folder, a worktree).
 */
export function isOurs(value: StatusLineValue | undefined): boolean {
	if (!isObject(value) || value.type !== "command") return false;
	const command = value.command;
	if (typeof command !== "string") return false;
	// Only what the shell splits on: trim() would also drop e.g. a no-break
	// space, which the shell keeps as part of the file name.
	const trimmed = command.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
	return NODE_WITH_ONE_ARGUMENT.test(trimmed) && OUR_SCRIPT.test(trimmed);
}

function isObject(value: Json | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ParsedSettings =
	| { ok: true; settings: JsonObject; current: StatusLineValue | undefined }
	| { ok: false; reason: string };

/** Parses the settings text; `null` (no file) counts as empty settings. */
export function parseSettings(text: string | null): ParsedSettings {
	if (text === null) return { ok: true, settings: {}, current: undefined };
	let value: Json;
	try {
		value = JSON.parse(text) as Json;
	} catch (error) {
		return { ok: false, reason: `it isn't valid JSON${where(error)}` };
	}
	if (!isObject(value)) return { ok: false, reason: "it isn't a JSON object" };
	const members = topLevelMembers(text).members;
	if (members.filter((m) => m.key === STATUS_LINE_KEY).length > 1) {
		return { ok: false, reason: `it has "${STATUS_LINE_KEY}" more than once` };
	}
	return {
		ok: true,
		settings: value,
		current: Object.hasOwn(value, STATUS_LINE_KEY)
			? value[STATUS_LINE_KEY]
			: undefined,
	};
}

/**
 * Where JSON.parse failed, as ` (line L, column C)`, or "" if its message
 * doesn't say. Only V8's own location at the very end of the message counts;
 * the message itself is never shown: V8 quotes the text around the error,
 * which can be part of a token in `env` (and could even look like a location).
 */
function where(error: unknown): string {
	const match = /at position \d+ \(line (\d+) column (\d+)\)$/.exec(
		String((error as Error)?.message),
	);
	return match === null ? "" : ` (line ${match[1]}, column ${match[2]})`;
}

/**
 * The settings text with `statusLine` set to `next`, or removed when `next`
 * is `undefined`. `text` must parse (check with {@link parseSettings} first);
 * `null` means there is no file yet.
 */
export function withStatusLine(
	text: string | null,
	next: StatusLineValue | undefined,
): string {
	const parsed = parseSettings(text);
	if (!parsed.ok) throw new Error(`settings.json: ${parsed.reason}`);
	const result =
		text === null
			? next === undefined
				? "{}\n"
				: `{\n  ${JSON.stringify(STATUS_LINE_KEY)}: ${render(next, "  ")}\n}\n`
			: editText(text, next);
	// The safety net: the result must be the same settings apart from statusLine.
	const expected: JsonObject = { ...parsed.settings };
	delete expected[STATUS_LINE_KEY];
	if (next !== undefined) expected[STATUS_LINE_KEY] = next;
	let actual: Json;
	try {
		actual = JSON.parse(result) as Json;
	} catch {
		throw new Error("internal error: the edited settings aren't valid JSON");
	}
	if (!jsonEqual(actual, expected)) {
		throw new Error("internal error: the edit would change other settings");
	}
	return result;
}

function editText(text: string, next: StatusLineValue | undefined): string {
	const { members, open, close } = topLevelMembers(text);
	const index = members.findIndex((m) => m.key === STATUS_LINE_KEY);
	const indent = memberIndent(text, open, members);
	// Keep Windows line endings (CRLF) if the file uses them.
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	const member = members[index];
	if (member !== undefined) {
		if (next !== undefined) {
			return (
				text.slice(0, member.valueStart) +
				render(next, indent, eol) +
				text.slice(member.valueEnd)
			);
		}
		const before = members[index - 1];
		const after = members[index + 1];
		// `, "statusLine": …` after the previous member…
		if (before !== undefined) {
			return text.slice(0, before.valueEnd) + text.slice(member.valueEnd);
		}
		// …or `"statusLine": …, ` before the next one…
		if (after !== undefined) {
			return text.slice(0, member.keyStart) + text.slice(after.keyStart);
		}
		// …or it's the only member.
		return text.slice(0, open + 1) + text.slice(close);
	}
	if (next === undefined) return text;
	const key = JSON.stringify(STATUS_LINE_KEY);
	const last = members.at(-1);
	if (last === undefined) {
		// Inserted right after `{`, so whatever was between the braces stays.
		// An empty object on one line (`{}`) stays on one line.
		const head = text.slice(0, open + 1);
		if (!text.slice(open, close).includes("\n")) {
			return `${head}${key}:${JSON.stringify(next)}${text.slice(open + 1)}`;
		}
		const unit = "  ";
		return `${head}${eol}${unit}${key}: ${render(next, unit, eol)}${text.slice(open + 1)}`;
	}
	const entry =
		indent === null
			? `,${key}:${JSON.stringify(next)}`
			: `,${eol}${indent}${key}: ${render(next, indent, eol)}`;
	return text.slice(0, last.valueEnd) + entry + text.slice(last.valueEnd);
}

/**
 * The value as JSON, indented to sit at the first level of the settings
 * object; on one line when the file is written on one line (`indent` null).
 */
function render(value: Json, indent: string | null, eol = "\n"): string {
	if (indent === null) return JSON.stringify(value);
	return JSON.stringify(value, null, indent).replaceAll(
		"\n",
		`${eol}${indent}`,
	);
}

/**
 * The whitespace before the first member's key on its line: the file's indent
 * unit. `null` when the first member is on the line of `{` (a one-line file).
 */
function memberIndent(
	text: string,
	open: number,
	members: Member[],
): string | null {
	const first = members[0];
	if (first === undefined) return null;
	const lineStart = text.lastIndexOf("\n", first.keyStart - 1);
	if (lineStart < open) return null;
	const indent = text.slice(lineStart + 1, first.keyStart);
	return /^[ \t]+$/.test(indent) ? indent : null;
}

interface Member {
	key: string;
	keyStart: number;
	valueStart: number;
	valueEnd: number;
}

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

function skipWhitespace(text: string, at: number): number {
	let i = at;
	while (i < text.length && WHITESPACE.has(text[i] as string)) i++;
	return i;
}

/** The index after the string that starts at `at` (a `"`). */
function skipString(text: string, at: number): number {
	let i = at + 1;
	while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
	return i + 1;
}

/** The index after the JSON value that starts at `at`. */
function skipValue(text: string, at: number): number {
	const first = text[at];
	if (first === '"') return skipString(text, at);
	if (first === "{" || first === "[") {
		let depth = 0;
		let i = at;
		while (i < text.length) {
			const char = text[i];
			if (char === '"') {
				i = skipString(text, i);
				continue;
			}
			if (char === "{" || char === "[") depth++;
			else if (char === "}" || char === "]") {
				depth--;
				if (depth === 0) return i + 1;
			}
			i++;
		}
		return i;
	}
	// A number, true, false or null.
	let i = at;
	while (i < text.length && !/[\s,\]}]/.test(text[i] as string)) i++;
	return i;
}

/**
 * The top-level members of a JSON object text with their positions. The text
 * must be valid JSON whose top level is an object.
 */
function topLevelMembers(text: string): {
	members: Member[];
	open: number;
	close: number;
} {
	const open = skipWhitespace(text, 0);
	const members: Member[] = [];
	let i = skipWhitespace(text, open + 1);
	if (text[i] !== "}") {
		for (;;) {
			const keyStart = i;
			const keyEnd = skipString(text, keyStart);
			const key = JSON.parse(text.slice(keyStart, keyEnd)) as string;
			const valueStart = skipWhitespace(text, skipWhitespace(text, keyEnd) + 1);
			const valueEnd = skipValue(text, valueStart);
			members.push({ key, keyStart, valueStart, valueEnd });
			i = skipWhitespace(text, valueEnd);
			if (text[i] !== ",") break;
			i = skipWhitespace(text, i + 1);
		}
	}
	return { members, open, close: i };
}

/** Deep equality of parsed JSON values; key order doesn't matter. */
function jsonEqual(a: Json, b: Json): boolean {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, i) => jsonEqual(item, b[i] as Json))
		);
	}
	if (!isObject(a) || !isObject(b)) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) && jsonEqual(a[key] as Json, b[key] as Json),
		)
	);
}
