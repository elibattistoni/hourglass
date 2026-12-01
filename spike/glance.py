#!/usr/bin/env python3
"""R0.0 spike: print the glance numbers for Claude Code and Codex.

Read-only. Sources:
- Claude: snapshot written by the status-line script in packages/statusline
  (official statusLine data).
- Codex: newest `rate_limits` entry in ~/.codex/sessions/**/*.jsonl.
No credentials, no network, no model calls.
"""
import glob
import json
import os
import time
from datetime import datetime

CLAUDE_SNAPSHOT = os.path.expanduser("~/.cache/ai-usage-monitor/claude-rate-limits.json")
CODEX_HOME = os.environ.get("CODEX_HOME", os.path.expanduser("~/.codex"))


def window(used_pct, resets_at, now):
    """Normalize one quota window. A window whose reset time has passed is reset."""
    if used_pct is None:
        return None
    reset = resets_at is not None and resets_at <= now
    return {"left": 100.0 if reset else 100.0 - used_pct, "resets_at": resets_at, "reset_since": reset}


def claude(now):
    try:
        with open(CLAUDE_SNAPSHOT) as f:
            snap = json.load(f)
    except (OSError, ValueError):
        return {"error": "no snapshot yet (status-line script not installed or no session since)"}
    rl = snap.get("rate_limits") or {}
    out = {"as_of": snap.get("captured_at")}
    for key, label in (("five_hour", "5h"), ("seven_day", "week")):
        w = rl.get(key) or {}
        out[label] = window(w.get("used_percentage"), w.get("resets_at"), now)
    return out


def latest_quota_entry(path):
    """Return (timestamp, rate_limits) of the last timestamped quota entry in one log, or None."""
    with open(path) as f:
        lines = [l for l in f if '"rate_limits"' in l]
    for line in reversed(lines):
        try:
            d = json.loads(line)
            rl = (d.get("payload") or {}).get("rate_limits")
            ts = d.get("timestamp")
            if rl and ts:
                return int(datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()), rl
        except (ValueError, AttributeError):
            continue
    return None


def codex(now):
    # Compare entry timestamps across all logs: the most recently modified file
    # is not necessarily the one with the newest quota entry (e.g. two sessions).
    files = glob.glob(os.path.join(CODEX_HOME, "sessions", "**", "*.jsonl"), recursive=True)
    entries = [e for e in map(latest_quota_entry, files) if e]
    if not entries:
        return {"error": "no rate_limits found in Codex session logs"}
    as_of, rl = max(entries, key=lambda e: e[0])
    out = {"as_of": as_of, "plan": rl.get("plan_type")}
    for key, label in (("primary", "5h"), ("secondary", "week")):
        w = rl.get(key) or {}
        out[label] = window(w.get("used_percent"), w.get("resets_at"), now)
    return out


def fmt_reset(ts):
    return datetime.fromtimestamp(ts).strftime("%a %H:%M") if ts else "?"


def fmt_age(ts, now):
    if not ts:
        return "age unknown"
    m = int((now - ts) / 60)
    return f"{m} min ago" if m < 120 else f"{m // 60} h ago"


def line(name, data, now):
    if "error" in data:
        return f"{name:<7} unavailable: {data['error']}"
    parts = []
    for label in ("5h", "week"):
        w = data.get(label)
        if w is None:
            parts.append(f"{label} n/a")
        else:
            note = " (reset since last update)" if w["reset_since"] else ""
            parts.append(f"{label} {w['left']:.0f}% left, resets {fmt_reset(w['resets_at'])}{note}")
    plan = f" [{data['plan']}]" if data.get("plan") else ""
    return f"{name:<7}{plan} " + " | ".join(parts) + f"   (data from {fmt_age(data.get('as_of'), now)})"


def glance(data):
    """Lowest remaining % across windows: what runs out first."""
    lefts = [w["left"] for k in ("5h", "week") if (w := data.get(k))]
    return f"{min(lefts):.0f}%" if lefts else "–"


def main():
    now = time.time()
    c, x = claude(now), codex(now)
    print(f"Claude {glance(c)} · Codex {glance(x)}   (remaining, whichever window runs out first)\n")
    print(line("Claude", c, now))
    print(line("Codex", x, now))


if __name__ == "__main__":
    main()
