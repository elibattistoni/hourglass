# Hourglass

Glanceable usage monitor for Claude Code and Codex: how much of each subscription's 5-hour and weekly
limits is left, and when they reset. Simple by design: both limits per tool at a glance, each turning
amber or red as it runs low; details one click away.

> Formerly `ai-usage-monitor`. The package names (`@ai-usage-monitor/*`), the cache folder
> (`~/.cache/ai-usage-monitor`) and the browser storage keys keep that name, so existing
> installs keep working.

**Status:** R0.1. The R0.0 feasibility spike is done; only its glance script (`spike/glance.py`) is
left. The TypeScript monorepo is being built: `packages/core` has the usage model and the Codex and
Claude parsers; `packages/statusline` is the status-line script; `apps/server` is the local server
(JSON endpoint and live updates); `packages/ui` and `apps/web` are the dashboard, built from
[`docs/ui-design.md`](docs/ui-design.md) and the mockup in `docs/ui-mockup.html`. Planning and
decisions live in Notion.

## Setup

Requires Node 26 and pnpm 10, on macOS or Linux. From this folder:

```sh
pnpm install
pnpm statusline:install   # once: Claude Code saves its quota through the status line
pnpm start                # builds, starts the dashboard and opens it in the browser
```

`pnpm start` serves `http://127.0.0.1:4747/` until Ctrl+C (another port:
`AI_USAGE_MONITOR_PORT=5000 pnpm start`). If the dashboard is already running on that port, it opens
the running one. It builds first (under a second), so the dashboard is current after a pull; the
status line runs the built script too, so it's current after the next `pnpm start` or
`pnpm statusline:install`.

Without the status line, the dashboard still shows Codex and the token counts, but Claude Code's
5-hour and weekly limits stay unavailable. See "Status line" below for what install changes and how
to undo it.

## Privacy by design

- The monitor reads **no passwords, login tokens or browser cookies**, and calls **no undocumented
  web endpoints**. The status-line setup is the exception: `pnpm statusline:install`, `uninstall`
  and `status` read the whole Claude Code settings file, whose `env` can hold tokens; install and
  uninstall change one entry and back the file up. They print only the `statusLine` entry, never
  the rest (see "Status line").
- Makes **no network calls to other computers**. Everything comes from files already on your
  computer. The only connections stay on `127.0.0.1`: the browser to the local server, and
  `pnpm start` checking whether the monitor already runs on its port (straight to the port, never
  through a proxy).
- From the session logs it extracts **usage metadata only**: percentages, reset times, token
  counts, model names and the Codex plan name. Never conversation content: those files contain your
  prompts and code.
- The file it saves holds only Claude Code's percentages, reset times and when they were read, and
  is readable only by you (folder `0700`, file `0600`).
- The status line prints only the model's name and the effort level, each when Claude Code sends
  it, and the quota percentages available with their reset times: from Claude Code's input, merged
  with the saved ones.

Trade-off: numbers update only when Claude Code or Codex replies, so they can lag if you use the same
subscription elsewhere (claude.ai, ChatGPT, another computer). Chat apps are not covered.

### How these claims are checked (R0.1 review, 2 Dec 2026)

| Claim | Evidence |
|---|---|
| No conversation content in any output | `apps/server/test/privacy.test.ts` writes Claude Code logs (subagent logs included) and Codex logs in their real formats, with a marker in prompts, answers, thinking, tool input and output, instructions, paths, lines that mention the keywords the parsers look for, and broken JSON lines (V8's `JSON.parse` errors quote about 10 characters around the error, so the marker is short). It then does what a dashboard does, from start to shutdown: reads `/api/usage`, follows the live stream, adds new lines with the marker to both logs (read incrementally: only what's new) until an update shows both their quota and their tokens, and reads `/api/usage` again. Shutdown waits for any read still running, so nothing reads or logs after the checks. The whole session uses one clock, and the server also refreshes every 200 ms, so the test doesn't depend on midnight or on a file-watch event. The marker must not appear in anything received, kept exactly as it arrived (status lines, every header, bodies, the stream's comments and messages), nor in the server's log, stdout or stderr. Afterwards every file and folder in the test's folder must have the same content and permissions as before, apart from the lines the test added. Not covered: files outside the test's folder, and a file created and deleted during the run. `packages/statusline/test/privacy.test.ts` does the same for the status-line input (session id, paths, workspace, and a distinctive cost number) on stdout, stderr and every file written; its entry point prints only what that test checks. Both fail on a deliberate leak (a parse error printed to stderr; log lines printed only on incremental reads). |
| No network calls | The same server session, with every outgoing TCP connection attempt recorded until shutdown (Node's `net.client.socket` diagnostics channel): only the server's own `127.0.0.1:<port>`. That test sees TCP from this process only, during that session. Anything else (other kinds of traffic, child processes, the browser) is covered only by a source scan, a regression check of selected imports and calls (imports of the modules below, their subpaths such as `node:dns/promises` and bare `import "…"` included, and the calls below by name; not renamed calls or where an allowed one connects). It allows: `node:http` in `apps/server/src/server.ts` (the server) and `apps/server/src/open.ts` (the check for a running monitor, without a proxy: `fetch` sends even requests for `127.0.0.1` to the proxy when Node's proxy support is on, so `fetch` is allowed nowhere), `EventSource` in `apps/web/src/stream.ts` (`/api/events`), and `child_process` in `open.ts` (opens the browser) and `packages/statusline/src/acl.ts` (macOS `chmod` and `ls`, to remove ACLs). `net`, `tls`, `https`, `http2`, `dgram` (UDP), `dns`, `XMLHttpRequest`, `WebSocket`, `sendBeacon` and dynamic `import()`/`require()` are allowed nowhere. In the browser, the page's Content Security Policy (`default-src 'self'`) blocks other sites too. |
| Private files | Snapshot folder `0700`, file `0600`, written atomically; a symbolic link or a folder of another user is refused. On macOS the snapshot, its folder and the settings backups get no ACL (access list): one inherited from a folder above, which could let other accounts read a file whatever its `0600` says, or add and delete files in the folder whatever its `0700` says, is removed before any byte is written, or the write stops and the previous snapshot stays (`packages/statusline/test/statusline.test.ts`, `setup.test.ts`). A snapshot saved before this check gets it at the next successful save, usually the next Claude Code reply. This assumes no other account can change any folder on the way to the file: for the snapshot `~/.cache` and every folder above it, for a backup the Claude Code config folder (`~/.claude`) and every folder above it. The ACL is removed by path (`chmod -h -N`, so a symbolic link in the file's place is never followed) and then checked on the open file, so a swap in between is refused; a folder on the way that someone else controls could still redirect the path before the check. |
| Server reachable only from this computer | Bound to `127.0.0.1`. The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` (blocks DNS rebinding: another site's name pointed at `127.0.0.1`); requests from other sites' pages are refused (`Sec-Fetch-Site`, `Origin`); hidden files and paths outside the build are refused (`apps/server/test/server.test.ts`). |
| Dependencies | Core, server and status line have no third-party runtime dependencies; the page bundles React and React DOM. `pnpm audit`: no known vulnerabilities (91 installed packages). pnpm runs no install scripts, and none were blocked (`pnpm ignored-builds`: none). |

Known limits:

- **Other accounts on the same computer** can reach `127.0.0.1` too. While the server runs, they could
  read `/api/usage`: percentages, reset times, token counts by model and the Codex plan name. No
  conversation content is in it.
- **Error messages** on stderr can include file paths, e.g. a Claude Code project folder, whose name
  is the project's path.
- **Linux: a replaced file or folder can go unnoticed.** The status-line installer and the file
  watcher tell files apart by device and inode number, and Linux often gives a file deleted and
  recreated right away the same number. So a settings file swapped for an identical copy during
  `install` isn't refused, and a watched folder that is deleted and recreated stops sending instant
  updates (the 30 s re-read still updates the dashboard). The two tests for this are skipped on
  Linux until it's fixed: `setup.test.ts` "refuses a file replaced (same content)…" and
  `units.test.ts` "still sees changes after a watched folder is replaced". Found 4 Dec 2026; not
  fixed yet.

## Data sources (verified in R0.0, Claude Code 2.1.332, codex-cli 0.172.0)

| Tool | Quota source | Notes |
|---|---|---|
| Claude Code | Status-line JSON, `rate_limits.five_hour` / `seven_day` (`used_percentage`, `resets_at` in Unix seconds). [Docs](https://code.claude.com/docs/en/statusline) | Official. Pro/Max/Ultra only, present after the first reply in a session. Push-only, so the status-line script (`packages/statusline`) saves it to `~/.cache/ai-usage-monitor/claude-rate-limits.json`. Per-model weekly windows (e.g. Fable) shown by `/usage` are **not** included. |
| Codex | `~/.codex/sessions/**/*.jsonl`, `token_count` events, `rate_limits.primary` / `secondary` with `used_percent`, `resets_at`; the window is read from `window_minutes` (300 = 5-hour, 10080 = weekly), by position when it's missing | Undocumented format, may change with CLI updates. Honors `$CODEX_HOME`. A plan may report one window only: the Codex Pro plan (`prolite` in the logs) has no 5-hour limit, and on 5 Dec 2026 its log had the weekly one as `primary` and no `secondary`. Codex's own footer can show both limits too (see "Codex footer"). |
| Claude Code tokens by model | `~/.claude/projects/**/*.jsonl` (subagent logs included), `assistant` lines: `message.model`, `message.usage`, `message.id`, `requestId` | Undocumented format. Honors `$CLAUDE_CONFIG_DIR`. See "Tokens by model". |
| Codex tokens by model | Same session logs: `turn_context` (`payload.model`) and `token_count` (`info.last_token_usage`, `info.total_token_usage`) | Undocumented format. See "Tokens by model". |

## Stack and layout (decided for R1, being built)

R1 is a local web dashboard plus the same UI deployed with fake data as a portfolio demo. R2 is a
Tauri tray app that reuses the core and UI. Both are TypeScript + React and replace the Python spike.

| Area | Choice | Why |
|---|---|---|
| Package manager | pnpm workspaces | Doesn't run dependency install scripts unless allowed; strict dependencies catch undeclared imports. |
| Build | Vite for the web app; `tsc` for core, server and status line | Standard for React; the other packages need only TypeScript compiled. |
| Local server | Plain `node:http`, no framework | Serves the built UI and one JSON endpoint on `127.0.0.1` with a Host-header check. Fewer dependencies. |
| Tests | Vitest | Shares Vite's config, runs TypeScript directly. |
| Lint and format | Biome | One tool and one dependency instead of ESLint + Prettier and plugins. |
| TypeScript | Strict, ESM only | |

```
packages/core        parsers and glance logic; pure functions, file reading passed in
                     (Node fs in R1, Tauri's scoped fs in R2)
packages/ui          React components; receive data, never read files
packages/statusline  Claude Code status-line script; saves the Claude quota snapshot
apps/server          local server on 127.0.0.1, serves the apps/web build and /api
apps/web             Vite app with a "local" mode (fetches /api) and a "demo" mode (fake data)
apps/site            product page: static HTML and CSS, the demo linked at /demo/
apps/desktop         later: the Tauri app (R2)
```

The demo is a static build of `apps/web` in demo mode, so it can be hosted anywhere static files can.
`spike/` holds only `glance.py` now; it goes once the dashboard shows the same numbers.

## Development

Requires Node 26 (the version is in `.nvmrc`, which the workflows read too) and pnpm 10. pnpm
doesn't run dependency install scripts; none are needed.

```sh
pnpm install
pnpm test        # Vitest, all packages
pnpm typecheck   # tsc --noEmit, all packages
pnpm lint        # Biome (Markdown is excluded: it would pad tables)
pnpm build       # tsc to packages/*/dist, Vite to apps/web/dist and apps/site/dist
```

Dependency versions are pinned exactly and were at least 12 days old when added. Packages pulled in
indirectly that were newer than that are held back with `pnpm.overrides` in the root `package.json`
(added 1 Dec 2026 for jsdom's and Testing Library's dependencies; they can go once those versions
are 12 days old, from 13 Dec). `vite` is a root dev dependency too, so Vitest and the web app share
one copy.

Vitest runs two projects: `node` (core, status line, server) and `dom` (`packages/ui` and `apps/web`,
in jsdom, a simulated browser).

## Core usage model (`packages/core`)

Pure functions: no Node APIs in the main entry point, and file access comes in as a `FileSource`
(`listFiles`, `readText`). `@ai-usage-monitor/core/node` has the Node implementation (`nodeFiles`,
which doesn't follow symbolic links, not even when the listed folder itself is one, and opens files
with `O_NOFOLLOW` so a file swapped for a link after listing isn't read, and `O_NONBLOCK` so a FIFO
can't hang the read) for the server and the status line. Biome's
`noNodejsModules` rule enforces this for `packages/core/src`, except `src/node.ts`.

- **Per tool** (`ToolUsage`): `ok`, `stale` or `unavailable` (`no-source`: no logs; `no-quota-data`:
  logs without a usable entry), plus `capturedAt`, `ageSeconds`, `plan` and both windows.
- **Per window** (`fiveHour`, `weekly`): `usedPercent`, `leftPercent`, `resetsAt` and a state:
  `ok`; `stale` (data older than `staleAfterSeconds`, default 1 hour); `reset` (reset time passed
  since the data was captured, so 100% left); `unavailable` (the source has no value).
- **Glance**: `glance()` returns the window with the lowest `leftPercent`. The UI shows both windows
  and highlights that one.
- All times are Unix seconds, percentages 0–100 and unrounded.
- `capturedAt` and `ageSeconds` are whole seconds. Codex log times carry milliseconds: the Codex
  reader keeps them to pick the newest entry, and `toToolUsage` rounds the capture time down
  afterwards (down, so the age never goes negative).

Codex parser rules (the log format is undocumented, so every field is checked):

- Only lines containing `"token_count"` and `"rate_limits"` are parsed at all; the rest are
  conversation content and are never parsed. Only numbers, timestamps and the plan name (a short
  identifier, else dropped) are kept.
- Logs are read from `sessions/` and `archived_sessions/` (where `codex archive` moves them).
- The newest entry is chosen by each entry's own `timestamp` across **all** session logs, never by
  file modification time: with two sessions open, the most recently written file can hold older
  numbers. Entries dated more than 5 minutes after now are ignored, so one entry written with a
  wrong clock can't hide newer real ones.
- Windows are matched by `window_minutes` (300, 10080), falling back to position
  (`primary`, `secondary`) when it's missing; unknown durations are ignored.
- Entries with a `limit_id` other than `codex` are skipped, so a different quota is never mixed in.
- **Read incrementally** (`CodexQuotaReader`, the same `LogTail` as the token reader): for each log
  it keeps only the newest reading and how far it has read. An unchanged log isn't read again, a
  grown one only from where the last call stopped; a log that got smaller or was replaced is read
  from the start (rules under "Tokens by model"). Only complete lines are read: a last line without
  its line break waits for the next call. On the real logs (23 files, 30 MB, 1 Dec 2026) the first
  read takes ~57 ms, later ones 1–2 ms (the old full read took ~40 ms every time).
- A log whose readings were left out as dated in the future, or whose kept reading is in the future
  after the clock went back, is read from the start on the next call, so the right reading counts
  once the time is right. Such a log costs a full read per call while it lasts.
- A log that can't be read (e.g. no permission) is left out; the newest reading in the others still
  counts.
- **Accepted limits of the incremental reads** (Codex only ever appends to its logs):
  - a log cut short and rewritten in place that is larger than before by the next read keeps the
    reading from its old start (the same limit as the token reader);
  - an unchanged log is only opened and checked, not read: if reading its content starts failing
    while opening still works (e.g. a failing disk), its kept reading still counts;
  - a single line over 8 MB is skipped, like in the token reader. Quota lines are far smaller: the
    longest of 664 in the real logs on 2 Dec 2026 was 915 bytes.

Claude snapshot rules (the status-line JSON is documented, but still checked field by field):

- From the status-line JSON only `five_hour` and `seven_day` (`used_percentage`, `resets_at`) are
  saved. The rest stays out of the file: session id, paths, model, and the gateway `spend_limit`
  (dollars).
- The snapshot keeps the R0.0 spike's format (`captured_at`, `rate_limits`), so `spike/glance.py`
  still reads it and a snapshot the Python spike saved is still read. Each window may also carry
  `as_of`: when its numbers were current (see below).
- **Older numbers never replace newer ones** (`mergeClaudeReadings`). Each Claude Code session
  reports the numbers from its own last reply, so an idle session's status line (rerun at a reset
  time or a mode change) would otherwise overwrite an active session's newer numbers. Each reading
  is dated by its session's last reply: the last-modified time of the session's transcript
  (`transcript_path`; only the time is read and saved, as `as_of`). Per window: the later reset time
  wins (a new window); for the same reset time, the **fresher reading** wins, even with lower usage;
  a window missing from the JSON keeps the saved one if it has a reset time.
- Usage can drop within a window: a **free limit reset on claude.ai** sets it back to 0% but keeps
  the reset time, and so can a plan change (e.g. Pro to Max). The fresher-reading rule shows the
  drop at the next reply. Before readings were dated, "higher usage wins" kept the old number until
  the window ended (up to a week).
- The date keeps fractions of a second, so two replies in the same second still order. A reading
  is **undated** when the transcript is missing or not a file, its date is more than 5 seconds
  after now (a clock problem: clamped to now, every replay would look newer; kept, it would beat
  genuinely newer replies once the clock is fixed), or the lookup takes over 250 ms. A saved date
  more than 5 seconds after now also counts as undated. Nothing is looked up when the JSON has no
  numbers to date.
- The 250 ms limit bounds the wait, not the process: a lookup that never finishes (a file system
  that stopped responding) still holds the process at exit. The snapshot write on the same disk
  would hang the same way, so a separate process for the lookup wouldn't help.
- **Mixed readings:** for the same reset time, a dated reading always wins over an undated one,
  whatever the usage. An undated reading can't be ordered: it may be an idle session's replay from
  before a reset. Between undated readings, the higher usage wins. If transcripts could never be
  read (e.g. Claude Code stopped sending `transcript_path`), the numbers would stay at the last
  dated reading until the window ends; the capture time doesn't advance, so the dashboard shows
  them as stale.
- Known gap: anything that writes to an idle session's transcript without a reply (e.g. a prompt a
  hook blocks, a slash command) dates its old numbers as fresh. The next reply in any session puts
  the current numbers back. Reading the last reply's time from the transcript's content would close
  the gap but depend on its undocumented format (if that changed, readings would silently lose
  their date and the reset bug would come back), so the file's date is used.
- The rule for **windows missing from the JSON** also covers resets: Claude Code **drops a window
  from the JSON once its reset time passes**, so the saved window is kept and shows as reset (100%
  left) instead of unavailable.
- **Capture time:** the payload's time is saved only if at least one merged window came from it.
  Undated, equal numbers count, since percentages arrive as whole numbers and an active session
  often repeats them; dated, a new reply has a later date, and a replay of the same reply (same
  date, same numbers, e.g. at a mode change) keeps the saved time. Otherwise the saved time is
  kept, so an idle session replaying older numbers doesn't make them look fresh and they can still
  turn stale.
- The status line prints the merged numbers, so it matches the snapshot. When every window in the
  JSON has expired (e.g. a session left open for over a week), it prints only the model and
  effort; the snapshot still shows the windows as reset.
- Two runs within the same ~2 ms can still lose one update. There's no lock on purpose: a lock left
  behind by a cancelled run would block saving. The active session's next update repairs it.
- The reader finds the file through `listFiles` and opens it without following links. A snapshot
  dated more than 5 minutes after now is ignored (same clock-skew rule as Codex).
- The script writes atomically (temp file, then rename), creates the folder `0700` and the file
  `0600`, and refuses a folder that is a symbolic link or belongs to another user (checked, and its
  permissions set, through one handle opened without following links). On macOS it removes any ACL
  the folder and the temp file inherited from the folders above, before any byte is written (see
  "Privacy by design"). Temp files older than 60 s
  that a cancelled run left behind are removed on the next run.
- It always prints a line and exits 0, even when reading stdin or saving fails, so the status line
  is never blanked. Errors go to stderr.
- It shows the percentage **used**, rounded up (40.2 → 41) with `shownUsedPercent` from core, like
  the dashboard (`docs/ui-design.md`), so it never shows less used than there is. The Python spike
  showed what was left.

Tests import `@ai-usage-monitor/core` from source (a Vitest alias, and `paths` in
`packages/statusline/tsconfig.json`), so they run without a build. `pnpm build` builds core first.

## Tokens by model (`packages/core`, `tokens.ts` and `token-logs.ts`)

For the detail view: tokens per model **today** (since local midnight) and **this week** (since
Monday 00:00 local time), from both tools' session logs. Model names and numbers only; no cost
estimates.

- **What the table counts:** input + output + cache writes (`countedTokens`). Cache reads are left
  out: they are context sent again at a lower price and made up 96–98% of all tokens in real logs
  on 1 Dec 2026 (Claude: 470M of 477M; Codex: 39M of 41M). Core keeps all four counts (`TokenCounts`), so the rule can
  change in one place.
- **Claude Code** writes each reply once per content block (2–3 identical lines). Entries with the
  same `message.id` + `requestId` count once, at the earliest copy's time, with the highest value
  of each count; the day and week limits apply after that, so the copies' order doesn't matter.
  `<synthetic>` and other names that aren't a short identifier are skipped.
- **Codex** counts cached input inside `input_tokens`; core splits it out to match Claude's counts.
  The model comes from the last `turn_context` before a reply (`unknown` before the first, or when
  its name can't be shown). codex-cli 0.172.0 writes a `token_usage_record` per reply (`usage`,
  `response_id`, `thread_id`); these are the source, keyed by thread and `response_id`, and the
  switch to them happens on the first well-formed record of the file's own thread. In real
  logs they match the `token_count` events exactly (571 replies, same output total). The file's
  owner is its **first** `session_meta` (Codex writes the new file's own header first, also for
  subagents; resume appends to the same file; archive moves it).
- **Codex forks:** a forked session's file gets the parent's history again, token records
  included, with new timestamps (codex-rs `core/src/session/mod.rs`, `ForkPersistence::Copied`,
  rust-v0.172.0). Without care that usage would count twice, under "Today". Only records whose
  `thread_id` is the file's own session count, and a fork (`forked_from_id` in its first
  `session_meta`) counts no `token_count` events at all, since copied ones can't be told apart from
  its own. The fixtures are built from the source, not a real fork.
- **Older Codex logs** (no records) use `token_count` events: `last_token_usage` per reply, and an
  event whose `total_token_usage` equals the previous one in the file is a repeat (6 of 538 in real
  logs). A session upgraded midway keeps its old-format beginning; the switch to records happens
  only on a well-formed record of the file's own thread, so a malformed or foreign one can't silence
  the rest of the file. A fork made
  by a Codex version without records counts nothing (better than counting the parent twice).
- **Strict input:** timestamps must carry an offset (`Z` or `±hh:mm`), otherwise `Date.parse`
  would guess local time; ids are printable ASCII up to 200 characters (kept only in memory, to spot
  repeats; keys are id pairs, so a separator inside an id can't merge two replies); one reply's
  counts are at most 1 billion each; a Codex running total may be any safe
  integer (it grows with every reply). The UI accepts at most 100 models and counts up to 1e13, so
  its sums stay exact.
- **Reading:** `TokenLogReader` keeps what it parsed between calls. A file not modified since Monday
  is skipped unread; an unchanged file isn't read again; a grown one is read from the end of the
  last complete line, in reads of at most 8 MB (a line still being written waits; a single line
  over 8 MB, e.g. a huge tool output, is skipped). A file that got smaller, was rewritten at the
  same size (same size, new modification time), or was replaced by another file at the same path
  (new device/inode) is read from the start; a file replaced during the read is read once more,
  and if it is replaced again the read fails. Entries up to an hour before Monday are kept, and
  files written in that hour are read, so a reply's copies across Monday 00:00 still merge.
  Entries dated more than 5 min in the future are dropped while reading, and never merged into a
  reply's counts.
  On the real logs (109 MB Claude, 26 MB Codex) the first read takes ~230 ms, later ones 1–3 ms.
  Calls run one at a time.
- **Read errors:** a file that disappears (deleted, or archived since listing) is skipped; any
  other error (e.g. no permission) fails the read, so the server sends `tokens: null` and the table
  says the counts couldn't be read, instead of showing incomplete totals as complete.
- **Accepted limits:** a log's modification time is trusted as an upper bound for the times inside
  it, so a log restored from a backup with an old date, or a clock jump just before Monday, can be
  left out. Like the quota readers, the reader doesn't defend against a folder inside the log
  folders being swapped for a link between listing and reading: that needs write access to your
  own home folder. A file rewritten in place that grows past its old size before the next read keeps
  its old start (logs are only ever appended to). A single line over 8 MB that is still being
  written is scanned again on each read until its end arrives (both tools write a line at once).
  In old-format Codex logs a future-dated repeat can hide the next real event.
- **Accepted Codex limits** (codex-cli 0.172.0): an incomplete response without a response id
  writes no usage record (`record_incomplete_response_usage`), so its tokens are missing; it never
  happened in real logs (0 of 23 files where the records don't add up to the final running total),
  and filling the gap from running totals would count every reply twice if Codex ever wrote a
  record after its event. A compaction run by a newly chosen model just before that model's first
  turn is listed under the previous model (totals stay right).
- **The server doesn't watch `~/.claude/projects` (yet):** Claude Code writes to it several times a
  second while replying. Until 1 Dec 2026 every update re-read all Codex logs for the quota; now
  updates read only what changed, so watching it is a separate task still to measure. Token counts
  refresh with the status-line snapshot (after each Claude Code reply), Codex log changes and the
  30 s refresh.

## Local server (`apps/server`)

Serves the usage as JSON, pushes live updates and serves the built dashboard (`apps/web/dist`). Plain `node:http`, no dependencies besides core.

```sh
pnpm start                                     # build, start and open in the browser
pnpm build
pnpm --filter @ai-usage-monitor/server start   # http://127.0.0.1:4747/, no browser
AI_USAGE_MONITOR_PORT=5000 pnpm --filter @ai-usage-monitor/server start   # 1024–65535
```

`--open` (what `pnpm start` passes, `src/open.ts`) runs the system's opener: `open` on macOS and
`xdg-open` on Linux, without a shell (the URL is an argument); on Windows `cmd /c start`, which goes
through the command interpreter (untested). Some `xdg-open` setups keep running as long as the
browser they started, so after 3 s the browser counts as opened. The opener isn't `unref`'d: with
the dashboard already running nothing else keeps the process alive, and Node exited with code 13
("unsettled top-level await") before the opener finished.

If the port is taken, `--open` asks the server there (3 s timeout, no redirects; `node:http` with
its own agent, not `fetch`, so a proxy set with `NODE_USE_ENV_PROXY` and `HTTP_PROXY` is never
used, even when `NO_PROXY` misses `127.0.0.1`; a request closed without an answer, e.g. on a
`101 Switching Protocols`, counts as no answer): if `/api/usage`
returns this server's usage JSON and `/` the dashboard page, it opens that page; if only the JSON
answers (a server started without the web build), it says so and exits 1; anything else gets the
"port is in use" error. **Accepted limit:** this doesn't prove the server belongs to you. Ports
aren't per user, so another program, also one run by **another account on a shared computer**,
could take the port first, answer the same way and get its page opened in your browser. Typing
the address would open the same page. Checking who owns the port (`lsof`) was left out: it isn't
always installed and can't see other users' processes everywhere.

| Path | What |
|---|---|
| `GET /api/usage` | `{ generatedAt, tools: { claude, codex } }`, each `{ usage, glance, tokens }`: the core model (`ToolUsage`), the window that runs out first, and tokens by model (`ModelTokens[]`, or `null` when the logs couldn't be read). Never cached. |
| `GET /api/events` | Server-sent events: an `event: usage` message with the same JSON when a page connects, when a source file changes, and every 30 s. Use `EventSource` in the browser (see below for reconnecting). |
| `GET /…` | Files of the built UI; `/` is `index.html`. Without a build, a 404 that points to `/api/usage`. |

The dashboard uses only `/api/events`: its first message arrives on connect, so it needs no separate
`/api/usage` call. Using both could show older numbers, because a slow `/api/usage` answer can
arrive after a newer update. `/api/usage` is for scripts and debugging.

`EventSource` reconnects by itself after a dropped connection, but gives up for good after an error
status such as the 503 at the stream limit. The dashboard must then create a new `EventSource`
itself, with a growing delay between attempts.

Security (the data is only percentages and times, but the server shouldn't be a way into this
computer):

- **Listens on `127.0.0.1` only**, not configurable, so other computers can't reach it.
- **Host-header check** against DNS rebinding (a malicious site points its own domain at
  127.0.0.1 so the browser treats the server as part of that site): only `127.0.0.1:<port>` and
  `localhost:<port>` are accepted, everything else gets 403. Absolute URLs in the request line get
  400. No CORS headers, so other sites' pages can't read the responses.
- **Requests from other sites' pages are refused** (403) before any work: a page on any site can
  send requests to 127.0.0.1, and each would make the server read the logs again. Accepted:
  `Sec-Fetch-Site` `same-origin` (the dashboard) or `none` (a typed URL), and no `Origin` other
  than the server's own. curl and other tools send neither header and are allowed. This needs a
  current browser: one too old to send `Sec-Fetch-Site` (e.g. Safari before 16.4) also omits
  `Origin` on a simple cross-site GET, so a page there could still trigger reads (never read the
  answers).
- Ports below 1024 are refused: on port 80 browsers leave the port out of the Host header. So are
  the ports browsers block ([Fetch "bad port"](https://fetch.spec.whatwg.org/#bad-port) list, e.g.
  6000), where the dashboard couldn't connect.
- **Only GET and HEAD.** The server changes nothing, so there's nothing for a forged request to do.
- **Static files:** `..`, hidden files (`.env`), backslashes, NUL bytes and broken encoding are
  refused; links that lead outside the build folder, or to a hidden file inside it, are not
  followed. This assumes the build folder and the folders above it can be changed only by you:
  anyone who can swap them can already do more as your user.
- Headers on every response: a strict `Content-Security-Policy` (own files only, no framing),
  `nosniff`, `no-referrer`, same-origin opener and resource policies.
- At most 16 event streams at once (503 after that). A stream with more than 64 KB not yet sent
  (the client stopped reading) is closed. Errors are logged to stderr; responses say only that
  reading failed, without paths.
- **No network calls**: it only reads the local files core reads.

Live updates:

- The server watches the snapshot folder and Codex's `sessions/` and `archived_sessions/`
  (recursively) with `fs.watch`, waits 250 ms after a change, then reads everything again. A folder
  that doesn't exist yet (e.g. Codex never used) is picked up by the 30-second timer.
- A folder deleted and created again gets a new watcher on the next tick: per Node's docs a watcher
  stays on the folder it started on (its inode). On macOS 27 with Node 26 the watcher followed the
  path anyway in a quick check; Linux keeps the old folder.
- The timer also pushes because states change with time alone: data turns stale after an hour and
  a window shows as reset once its reset time passes, without any file changing.
- Sources are read only while a page is connected. Pushes run one at a time, and a change during a
  read queues one more read (also when that read fails, or when logging the failure throws), so a
  page never ends up with numbers from before the last change. It can briefly get the older read first; the newer one follows at once.
- `/api/usage` requests that arrive together share one read (the first read after start parses
  every log).
- macOS reports file changes with some delay, and sometimes reports changes made just before the
  watch started; tests wait for that before acting.

## Dashboard (`apps/web`, `packages/ui`)

The glance and detail views from [`docs/ui-design.md`](docs/ui-design.md), in React.

- **`packages/ui`**: the components (`UsageMonitor` is the whole UI), the display rules
  (`format.ts`: rounding, levels, reset times, dates, where the pace mark sits; `headline.tsx`: the
  title that names the most urgent limit) and `styles.css`. Components receive data and
  callbacks and read nothing, so the R0.2 popover can use them unchanged. No build step: the apps
  import its TypeScript source.
- **`apps/web`**: the Vite app. In local mode it connects to `/api/events` (`src/stream.ts`); in demo
  mode it shows fake data (see "Demo mode" below).

```sh
pnpm build                                     # builds apps/web/dist, which the server serves
pnpm --filter @ai-usage-monitor/server start   # then open http://127.0.0.1:4747/
pnpm --filter @ai-usage-monitor/web dev        # Vite dev server on :5173, /api proxied to :4747
pnpm --filter @ai-usage-monitor/web build:demo # static demo with fake data in apps/web/dist-demo
pnpm --filter @ai-usage-monitor/web dev:demo   # the demo on the Vite dev server, at /demo/
pnpm --filter @ai-usage-monitor/web preview:demo # serves the built demo at /demo/, to check it before a deploy
```

With `pnpm --filter @ai-usage-monitor/web dev`, `http://127.0.0.1:5173/gallery.html` shows every state at the mockup's widths, in
light and dark (dev only, not in the build). The cards changed from rings to bars after the design
reviews (`docs/ui-design.md`, "Review history"), so the gallery, not `docs/ui-mockup.html`, is the
visual reference now.

How it works:

- **Data:** only `usage` from `/api/events` messages, checked field by field
  (`parseUsageMessage`); a malformed message is ignored and the last good data stays.
- **Time:** one `now` for the whole view, updated every 30 s and on each message. Between messages
  (and while disconnected) `usageAt` from core moves the data age, stale state and resets on with
  the clock, so an old high number never stays after its reset time.
- **Reconnecting:** while `EventSource` retries by itself the header says `Reconnecting…`; once it
  gives up (`readyState` `CLOSED`, e.g. a 503 at the stream limit) a new one is created after 1, 2,
  4, 8, 16, then every 30 s, back to 1 s after a message. `Retry now` connects at once.
- **Navigation:** `#claude` / `#codex` name the open detail view. Opening one moves focus to `Back`;
  `Back` returns focus to that tool's `Details` button.
- **Tooltips:** relative times and compact token counts show the exact value on hover and keyboard
  focus (`Tip`), shifted sideways to stay inside the window. Closed tooltips are `display: none`, so
  they can't widen a narrow page. The header icons show their names through `[data-label]` (CSS).
- **Re-read local data:** the circular-arrow button opens a new connection
  (`UsageStream.refresh`), so the server reads the sources again and answers at once; `refreshing`
  spins the icon until the answer arrives. It can't get numbers newer than the files hold, nor make
  the capture time newer. The demo leaves it out: it has no local files.
- **Tokens:** `UsageMonitor` takes `tokens` per tool. A tool missing from it shows "Token counts are
  unavailable in this version" (the live app, until the core task exists); an empty list, "No token
  counts yet".
- **Theme:** `System | Light | Dark` (monitor, sun and moon icons) in the glance header.
  `apps/web/src/theme.ts` saves the choice
  in `localStorage`, nothing saved for the page's default theme: the app under
  `ai-usage-monitor:theme` (default System), the demo under `ai-usage-monitor:demo-theme` (default
  Dark, so it saves System). Separate keys, because `dev` and `dev:demo` share a port (5173) and
  could otherwise erase each other's choice. It sets `data-theme` on
  `<html>`, before the first render so the page doesn't flash the other theme. `UsageMonitor` shows
  the switch only when given `onThemeChange`, so the popover can leave it out.
- **CSP:** the server allows only its own files. The build has no inline script or style; React sets
  the bar widths through the DOM (`element.style`), which the CSP allows.
- **Brand and font:** the glance header shows the hourglass mark and `Hourglass` (`Brand.tsx`), in
  the warm dark theme of the product page. Inter Tight, for the brand name and the two titles only,
  is a file in `packages/ui/src/fonts` (the product page's Fontsource copy, with its OFL licence);
  Vite bundles it into the app's `/assets/`, which the CSP allows. The OFL asks that its text travel
  with the font, so a small plugin in `apps/web/vite.config.ts` (`fontLicence`) copies it to
  `assets/inter-tight-OFL.txt` in every build, local and demo, wherever it is hosted.
- **Tests:** `packages/ui/test` covers every state in `docs/ui-design.md`; `apps/web/test` the
  reconnect rules (fake `EventSource` and timers), the app wiring and the demo.

### Demo mode

The same UI with made-up numbers, for the portfolio demo: a static site with no server
(`build:demo`). A banner above the page says it's a demo with fake data, and the tab title ends in
`(demo)`.

- **Two entries:** `index.html` loads `src/main.tsx` (the local app); in demo mode a small plugin in
  `vite.config.ts` points every page at `src/demo/main.tsx` instead. Each build holds only its own
  code: the local build has no demo code or fake data, and the demo build has no code that connects
  anywhere (no `EventSource`). Not a dynamic `import()`: the privacy test
  (`apps/server/test/privacy.test.ts`) allows none.
- **No way to real data in demo mode, on the dev server too** (`dev:demo`): the plugin rewrites a
  page by its content, not its address, because `/%69ndex.html` and `//index.html` reach the same
  file; it refuses to load `src/main.tsx`; and there is no `/api` proxy. The output folder is set
  per mode in `vite.config.ts` (`dist-demo` in demo mode), so `preview:demo` serves the demo build,
  never the local one. `apps/web/test/vite-config.test.ts` checks all of this, preview included.
- **Typical day** (the default): `src/demo/data.ts` makes each reading from the time on a demo
  clock (`src/demo/clock.ts`) that runs 120× faster than real time and can be paused. The banner
  shows the demo time. The clock counts with `performance.now()`, which never goes back; the
  system clock only gives the start date, since setting it back would make a limit's use go down.
  Limits fill in bursts and reset; after each 5-hour window comes an idle gap with no new reading,
  so the `reset` state shows. Codex's first window runs out, so within about 1.5 minutes a visitor
  sees Low remaining, Almost out, Limit reached and the reset. The story starts at the same point
  whenever the page opens, and again when Typical day is picked again.
- **Tokens by model** add up what the 5-hour windows filled, counted like the live app: today from
  local midnight, this week from Monday 00:00 (core's `localPeriods`), not from the limits' resets.
  Model IDs as the live app shows them (`claude-opus-5-5`, `gpt-6.2-sol`…).
- **Other scenarios** (the `Scenario` select), each for both tools: Running low, Limit reached (the
  weekly limit for Claude Code, the 5-hour one for Codex), Old data, Tool not set up, Connection
  lost (the data as of the last message, then attempts that keep failing, with the live app's
  waits) and Connecting (the start-server hint after 10 s, as in the real app). They use real time.
  At local midnight the connected ones are made again, as a new message would bring in the real
  app, so today's tokens start again; Connection lost stays as it was. Browsers pause timers
  while the computer sleeps, so besides the midnight timer the demo checks the date when the tab
  is shown or focused, and every minute.
- **Copy:** the detail view's Source line says the numbers are made up by the demo (`sources`
  prop of `UsageMonitor`), and the demo has no Re-read button. With `simulated`, the
  lost-connection banner, its screen-reader announcement and the start-server hint begin with
  "Simulated:", so each makes sense apart from the demo banner.
- **Checks:** `apps/web/test/demo-data.test.ts` runs 11 demo days, 3 of them before the story's
  start, through the UI's own message parser (`parseUsageMessage`): a window's use never goes
  down, it is reset exactly from its reset time, the data is never old, and tokens restart at
  midnight and on Monday but not at a limit's reset. `DemoApp.test.tsx` checks the banner, the
  clock (also with the system clock set back) and every scenario.
- **Served under `/demo/`:** demo mode sets Vite's `base` to `/demo/` (dev, build and preview), so
  the built page asks for `/demo/assets/…`; the product page is at `/` (see "Deploy"). The built
  page also gets the local server's Content-Security-Policy and `no-referrer` as `<meta>` tags
  (`demoPolicy` in `vite.config.ts`), because GitHub Pages sends no headers of its own. A `<meta>`
  can't set `frame-ancestors`; see "Deploy". Its page is named "Hourglass live demo" with a
  description (also `demoEntry`), for link previews before the script runs, and links back to the
  product page ("About Hourglass", `/`).

The browser extension used for checks navigates as a cross-site request, which the server refuses
(403, "Cross-site request refused"). Open the page by typing the address, or navigate from inside
the page (`location.href = "/"`).

## Product page (`apps/site`)

The public page for Hourglass: what it does, with a copy of the dashboard right under the hero's
buttons, the privacy claims with their tests, how it works, how to get it today (from source) and,
at the end of that section, the coming menu-bar app (R0.2): what exists today first, what's coming
second. Built from design "A4 · Ember, refined", with the hero and colours of "Site A" (design
review of 5 Dec 2026); the design decisions are on the Notion tasks.

```sh
pnpm --filter @ai-usage-monitor/site dev       # http://127.0.0.1:5173/ (or the next free port)
pnpm --filter @ai-usage-monitor/site build     # to apps/site/dist
pnpm --filter @ai-usage-monitor/site preview   # serves the build
```

- **Separate app:** one HTML page and one CSS file, built with Vite; no React, and the built page
  has no JavaScript (the `dev` server adds Vite's own client script; `preview` serves the build).
  The dashboard (`apps/web`) and its privacy tests stay untouched.
- **URL layout when deployed:** this page at `/`, the demo (`apps/web` built with `build:demo`) at
  `/demo/` (see "Deploy"). Locally `/demo/` is a 404 here (`appType: "mpa"`): run the demo on its
  own with `pnpm --filter @ai-usage-monitor/web dev:demo`, or both together with `pnpm build:pages`
  and a static server on `dist-pages`.
- **Loads nothing from other sites, no analytics:** a Content Security Policy in the page
  (`default-src 'self'`, as the dashboard's) and `no-referrer`. The CSP also blocks inline styles
  and scripts, so all styling is in `src/styles.css`. A `<meta>` CSP can't set `frame-ancestors`,
  and GitHub Pages sends no such header (see "Deploy"). `apps/server/test/privacy.test.ts` ("the
  product page loads nothing from other sites") checks it: every file the page loads (`src`,
  `href` outside links, the stylesheet's `url()`) starts with `/`, links go only to this site or
  the GitHub repo, and the CSP is there.
- **Fonts, self-hosted:** Inter Tight (variable), Instrument Serif italic (only the four serif
  headings) and JetBrains Mono (variable), latin subset, woff2. Copied from the Fontsource npm
  packages 5.3.0 (`@fontsource-variable/inter-tight`, `@fontsource-variable/jetbrains-mono`,
  `@fontsource/instrument-serif`) into `public/fonts`, each with its OFL licence (`*-OFL.txt`,
  served next to the font). They are files, not dependencies.
- **Colours:** dark `#0B0907` (alternate sections `#0F0C09`). Brand amber `#F5A524` only on the
  logo mark, the serif words, the hourglass's sand and the keyboard focus outlines: on the
  dashboard amber means "Low remaining", so the main buttons are ivory (`#F4EDE4`, dark text), the
  others (the header's "Live demo", "Get Hourglass") outlined, and the labels above titles muted. Teal
  `#5AA6C8` for data and proof (test files, local URLs); amber and red as the dashboard's levels,
  always with their word. No background glows. Text contrast is at least 4.5:1 (lowest: the
  terminal's `$` prompt, 4.99:1).
- **The hero hourglass** is an inline SVG animated with CSS only, so the page still has no
  JavaScript. A 12 s loop: the sand runs from the top bulb to the bottom while three frame posts
  orbit the glass (a faked 3D turn: each post has a far copy behind the glass and a near one in
  front), then the hourglass flips. The drawing is symmetric under a 180° turn, so the flip ends
  exactly on the loop's first frame; keep it symmetric when changing the shapes. Only `transform`
  and `opacity` animate. The animations live inside `@media (prefers-reduced-motion:
  no-preference)`; with reduced motion the base rules show a still image, sand half run. The post
  orbit keyframes are generated values (x and size from the angle): change them together. A
  "Pause animation" checkbox under it pauses every part at once (`:has(input:checked)` sets
  `animation-play-state`), because motion that runs longer than 5 s needs a way to stop it (WCAG
  2.2.2). It shows only when the animation runs.
- **Sizing the hourglass:** 96 × 132px at every width, centred above the hero's label, with the
  pause control under it in the normal flow. Mid-flip the drawing is about 1.45× as wide as upright
  (about 140px) and reaches about 4% of its width above and below its box: the padding above it
  and the margin below keep that clear of the header and the control. Nothing sits beside it, so
  the width needs no box of its own. After changing the size, check the drawing through the whole
  loop, not only upright (e.g. pause every animation from the console with `document.getAnimations()`
  and step `currentTime` through 9.6–10.8 s, the flip).
- **The dashboard copy** is static HTML in the dashboard's look (logo, warm dark theme), with the
  sample moment Tuesday 14:32: the title naming the most urgent limit, the reset times, the pace
  marks (at 56%, 85%, 84% and 19%, outlined in the card colour for 3:1 on the fills; screen readers
  get each as hidden text, as on the dashboard) and the line explaining them. The colour legend is its caption. It doesn't follow changes to `packages/ui`:
  update it by hand when the dashboard's look or wording changes. The status-line example in "How
  it works" and the menu-bar strip in "Get it" use the same numbers.

## CI on pull requests

Two workflows run on every pull request, and the `protect-main` ruleset requires all their checks
to pass before a merge. They have read-only access and no `paths:` filter (a required check that
never starts would block the PR). Actions are pinned to commit SHAs, Docker images by digest.

- **`ci.yml`:** on Ubuntu and macOS (the README says both), install with `--frozen-lockfile
  --ignore-scripts`, then `pnpm lint`, `pnpm typecheck`, `pnpm test` (all tests), `pnpm build`;
  on Ubuntu also `pnpm build:pages`, the deploy's own build and checks.
- **`security.yml`:** TruffleHog (secrets in the PR's commits, unverified matches included),
  Semgrep (code patterns; only findings the PR adds), dependency review (packages the PR adds or
  changes, fails on high or critical) and `pnpm audit --audit-level=high` (the whole lockfile, so
  a newly published advisory blocks every PR until it's handled).
- **Linux:** two tests are skipped there until the inode bug is fixed (see "Known limits" under
  "Privacy by design").

## Deploy (GitHub Pages)

The product page and the demo are online at <https://hourglass.develysverse.com/> (demo at
`/demo/`), a subdomain of the portfolio, like the Notion Dashboard demo.

```sh
pnpm build:pages   # builds apps/site and the demo, puts both in dist-pages and checks it
```

- **One folder, two apps:** `scripts/pages.mjs` copies `apps/site/dist` to `dist-pages/` and
  `apps/web/dist-demo` to `dist-pages/demo/`, then refuses to go on if any file mentions `/api/`
  (the local app's stream), has a source map, if a path in the demo's page is outside `/demo/`, or
  if the demo's page has no CSP.
- **Workflow:** `.github/workflows/pages.yml` runs on every push to main (and by hand): install
  with `--frozen-lockfile --ignore-scripts`, `pnpm test:pages` (the tests of what gets published:
  `packages/core`, `packages/ui`, `apps/web`), `pnpm build:pages`, then publish
  `dist-pages`. The build job has read-only access; only the deploy job, which runs no repo code,
  can publish. Actions are pinned to commit SHAs. Node comes from `.nvmrc`.
- **Custom domain:** set in the repo's settings (Pages → Custom domain), not with a `CNAME` file,
  which GitHub ignores when a workflow publishes. DNS: a `CNAME` record `hourglass` →
  `elibattistoni.github.io` on develysverse.com.
- **No `frame-ancestors` header** (decided 4 Dec 2026): GitHub Pages can't send headers, so other
  sites could show these pages in a frame. Accepted: both are static, with no forms, login or
  actions, so a hidden click can at most follow a link. The local server keeps the header.

## Status line

It shows e.g. `Opus · high · 5h 24% used, resets 16:45 · 7d 41% used, resets Wed 16:00`, takes
about 30 ms per update, and saves
the Claude quota for the dashboard (see "Claude snapshot rules").

The second part is the session's effort level, from `effort.level` in the JSON Claude Code pipes in.
It's the level set for the session, not one raised by a skill, a subagent or `ultrathink`. Only
`low`, `medium`, `high`, `xhigh` and `max` are printed: when the field is missing (the model has no
effort setting) or holds anything else, that part is left out. It isn't saved in the snapshot.

Each limit's reset time is a **clock time**, not a countdown: Claude Code reruns the line only when
it updates it (e.g. after a reply), so `in 2h 13m` would go stale while the line sits there. Under
24 hours away it's the time alone (`16:45`), from 24 hours the weekday is added (`Wed 16:00`), and
from 6 days the date too (`Wed 9 Dec 16:00`), the same cutoffs as the dashboard. A reset time that
is unknown or has passed is left out. The formatter is `resetClock` in `packages/core/src/display.ts`,
shared with the dashboard, so the status line doesn't depend on `packages/ui`.

```sh
pnpm statusline:install             # add it to Claude Code's settings
pnpm statusline:install --replace   # replace another status line without asking
pnpm statusline:status              # show what's set; changes nothing
pnpm statusline:uninstall           # remove it, putting back the one from before
```

Each command builds first. Install and uninstall then edit `~/.claude/settings.json`
(`$CLAUDE_CONFIG_DIR/settings.json` when that's set); status only reads it. Code in
`packages/statusline/src/setup.ts`, `settings.ts`, `acl.ts` and `ask.ts`. Install writes:

```json
"statusLine": {
  "type": "command",
  "command": "node /path/to/hourglass/packages/statusline/dist/main.js"
}
```

How the edit stays safe:

- **Only the `statusLine` entry changes.** The command finds that entry's bytes in the file and
  replaces, adds or removes just those; every other byte stays as it was (formatting, key order,
  numbers). The result is parsed and must equal the old settings apart from `statusLine`, or
  nothing is written. A new entry follows the file's indent (spaces, tabs or one line, and an
  empty one-line `{}` stays on one line) and line endings (`\n` or Windows `\r\n`).
- **It shows the change:** the `statusLine` block before and after. The rest of the file is never
  printed, since `env` can hold tokens. That includes errors: for invalid JSON it says only the line
  and column, not Node's message, which quotes the text around the error.
- **Backups**, readable only by you, next to the settings file. One is written before every
  change to an existing file. Permissions `0600`, and on macOS no ACL: a new file inherits its
  folder's inheritable ACL entries, which can let another account read it whatever `0600` says,
  so they are removed before any settings byte is written, and the run stops if that fails. The
  check confirms (by inode) that it looked at the file being written, not another one put at its
  name.
  (Linux "default ACLs" work the same way and aren't removed: check with `getfacl` if your
  `~/.claude` folder has one.)
  - `settings.json.before-ai-usage-monitor.bak`: the file before install. When `settings.json`
    is a symbolic link, the name holds a short hash of the file it points to
    (`settings.json.before-ai-usage-monitor.3f9a1c.bak`), so each target (e.g. dotfiles profiles)
    keeps its own and uninstall restores that profile's status line. The backup stays next to the
    link, not in the target's folder (which may be a git repository).
  - `settings.json.before-ai-usage-monitor-update.bak`: the file before a reinstall over this
    project's own status line (e.g. after moving the folder). The install backup is kept then,
    so the status line from before stays recorded.
  - `settings.json.before-ai-usage-monitor-uninstall.bak`: the file before uninstall.
- **Another status line is never replaced without asking.** Install shows both and asks
  `Replace it? [y/N]` (Enter, Ctrl+C, or Ctrl+D on an empty line mean no; with text typed,
  Ctrl+D deletes forward as in any terminal). Without a terminal (a script) it refuses unless
  `--replace` is given.
- **Uninstall puts back the status line from before install**, taken from the install backup; if
  there was none, or the backup is gone, it removes the entry. It refuses to touch a status line
  that isn't this project's. If the expected backup is missing but other install backups exist
  (e.g. `settings.json` became a link to a dotfiles file after install, or the link now points
  elsewhere), it lists them with their status line and leaves them alone: one may belong to
  another profile, so restoring it is up to you.
- **Nothing is written** if the file isn't valid UTF-8 (a lenient read would turn a bad byte into
  `�` and write that back), starts with a byte-order mark, isn't valid JSON (comments included),
  has `statusLine` twice, or changed while the command ran: its content, its permissions, the
  file itself (deleted, or replaced by another file even with the same content), or the file a
  symbolic link points to (e.g. Claude Code saved a setting, or another install ran, while the
  question was open). The install backup is checked for valid UTF-8 too.
- **When it checks:** before touching a backup; then, after the backups are set, once more through
  the same open file it then writes, plus that the settings path still leads to that file (not
  renamed away and replaced); and that again after the write. If a check before the write
  refuses, the backups go back to what they were, so a refused run changes nothing: the earlier
  backup is renamed aside (kept as it is) until the write is done, and only put back if the
  backup is still this run's own and nothing else is at its name (another install may have
  finished meanwhile); the put-back can't overwrite (a hard link, which fails if the name is
  taken). If even a temp file can't be cleaned up, the message names it: it holds a full copy of
  the settings, so delete it. A settings file
  that didn't exist is created only if it still doesn't (`O_EXCL`).
- **If the write fails halfway** (a disk error, or the path replaced during the write), the old
  content is written back through the same open file; the settings are then as before, so the
  backups go back to what they were too. If writing back fails as well, every copy is kept (this
  run's backup and the earlier one, set aside) and the message says the file may be incomplete
  and which backup holds the old content. If the settings path now leads to another file, the
  message says so and never tells you to remove or overwrite that file.
- **Remaining limit:** an editor that doesn't take part in these checks can still change the file
  in the instant between the last check and the write, and that change would be overwritten
  (the backup has the content from before this run).
- **Written in place**, not as a new file renamed over the old one, so the file keeps its ACLs,
  extended attributes, owner, permissions and hard links. The cost: the write isn't atomic, so
  Claude Code could read a half-written file for an instant, and a crash of the computer (or a
  killed process) during the write would leave it cut short; then copy the backup over it. A
  read-only settings file is refused. A
  settings file that is a symbolic link (e.g. dotfiles) stays a link: the file it points to is
  edited.
- "This project's status line" means `node`, spaces or tabs, and exactly one argument: an
  absolute path ending in `/packages/statusline/dist/main.js`, unquoted (only characters that
  need no quoting) or quoted the way install writes it. So an install from a moved folder or a
  worktree is recognized, but not `node wrapper.js …/main.js` (another script's argument),
  `node --import=…/main.js` (an option), `node #…` (a comment), globs, or a line break after
  `node`. Installing from a worktree prints a warning: the status
  line breaks once the worktree is removed.
- Paths with spaces or quotes are quoted for the shell. `node` is looked up on the `PATH` Claude
  Code runs with (with nvm, the version active where Claude Code was started).

Claude Code picks up the change on its next status-line update; restart open sessions if it
doesn't.

## Codex footer

Codex can show its own limits in its footer, without Hourglass: it has two built-in items,
`five-hour-limit` and `weekly-limit` (checked in codex-cli 0.174.0, 5 Dec 2026). In Codex, run
`/statusline`, tick both and press Enter to save. Or set them in `~/.codex/config.toml`
(`$CODEX_HOME/config.toml` when that's set), in its `[tui]` section if it has one:

```toml
[tui]
status_line = ["model-with-reasoning", "current-dir", "five-hour-limit", "weekly-limit"]
```

The footer then shows e.g. `weekly 96% left`: what's left, where the Claude Code status line above
shows what's used. An item is left out when Codex has no number for it, e.g. the 5-hour limit on a
plan that has none, such as the Codex Pro plan (`prolite` in the logs, checked 5 Dec 2026). OpenAI's
config reference documents `tui.status_line` but not the item names; `/statusline` lists them.

Codex also has an experimental "Custom status line": a local MCP server that Codex asks for the
footer's content every second. Hourglass doesn't provide one (decided 5 Dec 2026): the built-in
items already show the same numbers.

## Glance script (spike)

Until the dashboard exists, `spike/glance.py` prints both tools' numbers in the terminal. It needs
Python 3 (standard library only) and reads the snapshot saved by the status line above.

```sh
python3 -I spike/glance.py
```

Example output (made-up numbers and plan, not a real reading):

```
Claude 62% · Codex 47%   (remaining, whichever window runs out first)

Claude  5h 62% left, resets Tue 14:30 | week 81% left, resets Thu 09:00   (data from 2 min ago)
Codex   [pro] 5h 88% left, resets Tue 15:10 | week 47% left, resets Fri 18:45   (data from 9 min ago)
```

A window whose reset time has passed is shown as reset (100% left), since no newer data can exist yet.

## Licence

Hourglass is released under the [MIT licence](LICENSE).

Third-party files keep their own licences: the fonts in `apps/site/public/fonts` and
`packages/ui/src/fonts` (Inter Tight, Instrument Serif, JetBrains Mono) are under the SIL Open Font
License 1.1, whose text sits next to each font (`*-OFL.txt`).
