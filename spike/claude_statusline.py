#!/usr/bin/env python3
"""R0.0 spike: Claude Code statusLine command.

Claude Code pipes a JSON object to this script on every status-line update.
For Pro/Max/Ultra subscribers it contains `rate_limits` (documented at
https://code.claude.com/docs/en/statusline). We save only that object plus a
timestamp to a snapshot file, so a separate monitor can read it without
touching credentials, then print a short status line.
"""
import json
import os
import sys
import tempfile
import time

SNAPSHOT = os.path.expanduser("~/.cache/ai-usage-monitor/claude-rate-limits.json")


def save_snapshot(rate_limits):
    folder = os.path.dirname(SNAPSHOT)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)  # only the user can list or read the folder
    data = {"captured_at": int(time.time()), "rate_limits": rate_limits}
    # mkstemp creates the file with mode 0600 (owner read/write only)
    fd, tmp = tempfile.mkstemp(dir=folder)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
    os.replace(tmp, SNAPSHOT)  # atomic: a reader never sees a half-written file


def main():
    try:
        payload = json.load(sys.stdin)
    except ValueError:
        payload = {}
    rl = payload.get("rate_limits")
    if rl:  # absent before the first API response or on non-subscriber plans
        save_snapshot(rl)

    model = (payload.get("model") or {}).get("display_name", "")
    parts = [model] if model else []
    for key, label in (("five_hour", "5h"), ("seven_day", "7d")):
        pct = ((rl or {}).get(key) or {}).get("used_percentage")
        if pct is not None:
            parts.append(f"{label} {100 - pct:.0f}% left")
    print(" · ".join(parts))


if __name__ == "__main__":
    main()
