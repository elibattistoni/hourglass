# ai-usage-monitor

Glanceable usage monitor for Claude Code and Codex: how much of each subscription's 5-hour and weekly
limits is left, and when they reset. Simple by design: one number per tool at a glance, details one
click away.

**Status:** R0.1. The R0.0 feasibility spike (Python scripts in `spike/`) is done, and the TypeScript
stack is decided (see below) but not built yet. Planning and decisions live in Notion.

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
| Claude Code | Status-line JSON, `rate_limits.five_hour` / `seven_day` (`used_percentage`, `resets_at` in Unix seconds). [Docs](https://code.claude.com/docs/en/statusline) | Official. Pro/Max/Ultra only, present after the first reply in a session. Push-only, so `spike/claude_statusline.py` saves it to `~/.cache/ai-usage-monitor/claude-rate-limits.json`. Per-model weekly windows (e.g. Fable) shown by `/usage` are **not** included. |
| Codex | `~/.codex/sessions/**/*.jsonl`, `token_count` events, `rate_limits.primary` (300 min) / `secondary` (10080 min) with `used_percent`, `resets_at` | Undocumented format, may change with CLI updates. Honors `$CODEX_HOME`. |
| Claude Code tokens by model | `~/.claude/projects/*/*.jsonl`, `message.model` and `message.usage` | Undocumented format. Not used by the spike yet. |

## Stack and layout (decided for R1, not built yet)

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
