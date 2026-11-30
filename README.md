# ai-usage-monitor

Glanceable usage monitor for Claude Code and Codex: how much of each subscription's 5-hour and weekly
limits is left, and when they reset. Simple by design: both limits per tool at a glance, the one that
runs out first highlighted; details one click away.

**Status:** R0.1. The R0.0 feasibility spike (Python scripts in `spike/`) is done. The TypeScript
monorepo is being built: `packages/core` has the usage model and the Codex and Claude parsers;
`packages/statusline` is the TypeScript status-line script. Planning and decisions live in Notion.

## Privacy by design

- Reads **no passwords, login tokens or browser cookies**, and calls **no undocumented web endpoints**.
- Makes **no network calls**. Everything comes from files already on your computer.
- From the session logs it extracts **numbers only** (percentages, reset times, token counts, model
  names), never conversation content. Those files contain your prompts and code.
- The file it saves holds numbers only and is readable only by you (folder `0700`, file `0600`).

Trade-off: numbers update only when Claude Code or Codex replies, so they can lag if you use the same
subscription elsewhere (claude.ai, ChatGPT, another computer). Chat apps are not covered.

## Data sources (verified in R0.0, Claude Code 2.1.332, codex-cli 0.172.0)

| Tool | Quota source | Notes |
|---|---|---|
| Claude Code | Status-line JSON, `rate_limits.five_hour` / `seven_day` (`used_percentage`, `resets_at` in Unix seconds). [Docs](https://code.claude.com/docs/en/statusline) | Official. Pro/Max/Ultra only, present after the first reply in a session. Push-only, so the status-line script (`packages/statusline`, formerly `spike/claude_statusline.py`) saves it to `~/.cache/ai-usage-monitor/claude-rate-limits.json`. Per-model weekly windows (e.g. Fable) shown by `/usage` are **not** included. |
| Codex | `~/.codex/sessions/**/*.jsonl`, `token_count` events, `rate_limits.primary` (300 min) / `secondary` (10080 min) with `used_percent`, `resets_at` | Undocumented format, may change with CLI updates. Honors `$CODEX_HOME`. |
| Claude Code tokens by model | `~/.claude/projects/*/*.jsonl`, `message.model` and `message.usage` | Undocumented format. Not used by the spike yet. |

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
packages/statusline  Node replacement for spike/claude_statusline.py
apps/server          local server on 127.0.0.1, serves the apps/web build and /api
apps/web             Vite app with a "local" mode (fetches /api) and a "demo" mode (fake data)
apps/desktop         later: the Tauri app (R2)
```

The demo is a static build of `apps/web` in demo mode, so it can be hosted anywhere static files can.
`spike/` stays until the TypeScript status-line script replaces it.

## Development

Requires Node 26 and pnpm 10. pnpm doesn't run dependency install scripts; none are needed.

```sh
pnpm install
pnpm test        # Vitest, all packages
pnpm typecheck   # tsc --noEmit, all packages
pnpm lint        # Biome (Markdown is excluded: it would pad tables)
pnpm build       # tsc to packages/*/dist
```

Dev tool versions are pinned exactly and were at least 12 days old when added.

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
- Every log is read in full on each call (3.7 MB across 4 logs on the dev machine). Caching by file
  size and modification time can come later if the logs grow.

Claude snapshot rules (the status-line JSON is documented, but still checked field by field):

- From the status-line JSON only `five_hour` and `seven_day` (`used_percentage`, `resets_at`) are
  saved. The rest stays out of the file: session id, paths, model, and the gateway `spend_limit`
  (dollars).
- The snapshot keeps the spike's format (`captured_at`, `rate_limits`), so the spike and the
  TypeScript script can replace each other.
- **Numbers never go backwards** (`mergeClaudeReadings`). Each Claude Code session reports the
  numbers from its own last reply, so an idle session's status line (rerun at a reset time or a mode
  change) would otherwise overwrite an active session's newer numbers. Per window: the later reset
  time wins (a new window); for the same reset time, the higher usage wins (usage within a window
  only grows); a window missing from the JSON keeps the saved one if it has a reset time.
- That last rule also covers resets: Claude Code **drops a window from the JSON once its reset time
  passes**, so the saved window is kept and shows as reset (100% left) instead of unavailable.
- **Capture time:** the payload's time is saved only if at least one merged window came from it
  (equal numbers count, since percentages arrive as whole numbers and an active session often
  repeats them). Otherwise the saved time is kept, so an idle session replaying older numbers
  doesn't make them look fresh and they can still turn stale.
- **After a plan change** (e.g. Pro to Max), usage within the current window can drop, but "higher
  usage wins" keeps the old, higher number until the window resets (up to a week for the weekly
  one). The error is on the safe side (less left than real). To fix it at once, delete
  `~/.cache/ai-usage-monitor/claude-rate-limits.json`; the next reply saves a new one.
- The status line prints the merged numbers, so it matches the snapshot. When every window in the
  JSON has expired (e.g. a session left open for over a week), it prints only the model; the
  snapshot still shows the windows as reset.
- Two runs within the same ~2 ms can still lose one update. There's no lock on purpose: a lock left
  behind by a cancelled run would block saving. The active session's next update repairs it.
- The reader finds the file through `listFiles` and opens it without following links. A snapshot
  dated more than 5 minutes after now is ignored (same clock-skew rule as Codex).
- The script writes atomically (temp file, then rename), creates the folder `0700` and the file
  `0600`, and refuses a folder that is a symbolic link or belongs to another user (checked, and its
  permissions set, through one handle opened without following links). Temp files older than 60 s
  that a cancelled run left behind are removed on the next run.
- It always prints a line and exits 0, even when reading stdin or saving fails, so the status line
  is never blanked. Errors go to stderr.
- Percentages left are rounded half up (76.5 → 77); the Python spike rounded half to even. The
  product's rounding rule is decided in the UI design task.

Tests import `@ai-usage-monitor/core` from source (a Vitest alias, and `paths` in
`packages/statusline/tsconfig.json`), so they run without a build. `pnpm build` builds core first.

## Status line

Build once (`pnpm install` and `pnpm build`), then point Claude Code's status line at the built
script in `~/.claude/settings.json` (adjust the path to this folder):

```json
"statusLine": {
  "type": "command",
  "command": "node /path/to/ai-usage-monitor/packages/statusline/dist/main.js"
}
```

It shows e.g. `Opus · 5h 76% left · 7d 59% left` and takes about 30 ms per update. Rebuild after
pulling changes.

## Try the spike

Requires Python 3 (standard library only).

1. Add the status line to `~/.claude/settings.json` (adjust the path to this folder):

   ```json
   "statusLine": {
     "type": "command",
     "command": "python3 -I /path/to/ai-usage-monitor/spike/claude_statusline.py"
   }
   ```

   Claude Code picks it up without a restart. The status line shows e.g. `Opus · 5h 76% left · 7d 59% left`.
   To undo, remove the block.
2. Use Claude Code and Codex, then run:

   ```sh
   python3 -I spike/glance.py
   ```

   ```
   Claude 93% · Codex 90%   (remaining, whichever window runs out first)

   Claude  5h 100% left, resets Mon 23:20 | week 93% left, resets Wed 16:00   (data from 0 min ago)
   Codex   [plus] 5h 94% left, resets Mon 22:25 | week 90% left, resets Sat 21:12   (data from 14 min ago)
   ```

A window whose reset time has passed is shown as reset (100% left), since no newer data can exist yet.
