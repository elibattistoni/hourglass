# ai-usage-monitor

Glanceable usage monitor for Claude Code and Codex: how much of each subscription's 5-hour and weekly
limits is left, and when they reset. Simple by design: one number per tool at a glance, details one
click away.

**Status:** R0.0 feasibility spike (Python scripts in `spike/`). Planning and decisions live in Notion.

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
