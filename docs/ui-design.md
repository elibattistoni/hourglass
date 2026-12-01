# UI design: glance and detail views

The design for the dashboard (`apps/web`, R0.1) and the menu-bar popover (R0.2). The mockup
[`ui-mockup.html`](ui-mockup.html) shows every view and state below in light and dark; open it in a
browser. It is a design reference, not the app: its sample data and formatting functions are there
only to show the rules. **Since the first implementation review the app differs from the mockup**
(see "Changes after the implementation review"): this document wins, and the dev gallery
(`/gallery.html`, README "Dashboard") shows the current design.

## Principles

- **Answer one question in a second:** how much of each limit is used, and when does it reset?
- **Both limits always in the same place and the same shape.** No number whose meaning changes.
- **Summary first, detail one click away.** Nothing important is only in the detail view.
- **Never show less used than there is** (beyond floating-point noise, see "Numbers and times"). Rounding, stale data and resets err on the safe side, like
  the core model does.
- **Say why when there's no number**, and what to do about it.
- **Colour is never the only signal.** Every level and state also has a word.

## Data

The UI gets everything from `GET /api/events` (see the README, "Local server"). Each `usage` message
carries `{ generatedAt, tools: { claude, codex } }`, each tool `{ usage: ToolUsage, glance }`. The UI
uses `usage` only; the server's `glance` field (the window that runs out first) is not used by the
UI. The UI reads no files and calls no other endpoint. Tokens by model come from the core task
"tokens by model, today and this week"; until that exists the detail view shows its empty state.

## Glance view (dashboard)

The page header says `AI usage`; on the right the theme switch (three icons: monitor, sun, moon,
see "Light and dark"), the connection state (`Live`, `Connecting…`,
`Reconnecting in 8 s · Retry now`) and a **Refresh** button (circular arrow). Below it, one card per
tool, always Claude then Codex. A tool with no data keeps its card and says why (see States).

**Refresh** asks for fresh numbers now: the page opens a new connection, and the server reads the
sources again and answers at once. It can't get numbers newer than the files hold (they change
when Claude Code or Codex replies, and the server already re-reads on every change and every
30 s); it updates `as of` and confirms the numbers are current. The icon spins until the answer
arrives (at least 600 ms). In demo mode it makes the fake data again. Not in the detail view or
the popover.

Widths: the cards sit side by side from 880 px and stack below that. Each card picks its ring size
from **its own width**, not the window's (a CSS container query on the card): 272 px while it has
at least 360 px of content, otherwise 128 px (see "Narrow card"). Nothing overlaps at any width
from 320 px up.

```
Claude                                as of 2 min ago

                    ╭────────────╮
                   │  ╭──────╮  │
                   │  │      │  │
                   │  ╰──────╯  │
                    ╰────────────╯

      ◎ 5-hour limit             ◉ Weekly limit
      9% used                    41% used
      resets in 2h 14m           resets Wed 16:00
                                             Details ›
```

- **Head:** tool name, a plan chip when the source reports one (e.g. `plus`), the data age on the
  right (`as of 2 min ago`, from `capturedAt`).
- **Rings:** two concentric rings, **outer = 5 hours, inner = week**. Each ring fills clockwise from
  the top with the percentage **used**, with **flat ends**: round ends would add half the stroke
  width at each end, so 97% could look like a closed ring. 0% draws no arc, 100% a full circle.
  272 px, centred at the top of the card. Base colours: 5 hours blue-teal, week violet; amber or
  red replace them when the limit is low or critical.
- **Ring tooltip:** hovering a ring shows its limit and percentage used (`5-hour limit` /
  **`9% used`**) below the pointer, outlined in the ring's colour (amber or red at a level). Mouse
  only: the same values are in the text below.
- **The two limits below the rings,** in two columns (5-hour left, weekly right, at most 440 px
  wide in all) that **share their rows**, so both reset times stay on one line even when only one
  limit has a level word; when neither has one, that row is left out:
  - the legend icon and the label (`5-hour limit`, `Weekly limit`; `5 hours` / `Week` alone were
    unclear);
  - the percentage used, large, **in its ring's colour** (teal, violet, or the level's amber or
    red; grey when the data is old), followed by a small `used`;
  - the level word when there is one (`Low`, `Almost out`, `Limit reached`), as an outlined pill;
  - the reset time, 13 px, with the time itself emphasised: `resets in **2h 14m**`,
    `resets **Wed 16:00**` (it answers the second question, "until when?").
- **Legend icon:** a 16 px copy of the two rings with this row's ring drawn in its colour (2.5 px)
  and the other in grey (1.25 px). It names the ring by position, so it still works when both rings
  are red, and in greyscale (5 hours teal and week violet have almost the same lightness).
- **Footer:** a hint when needed (stale data, a reset), and `Details ›` on the right. The whole card
  is not a click target, so text stays selectable.
- **Tab title:** `AI usage`, led by any limit that needs attention, e.g.
  `Codex 5h low · AI usage`, `Claude week limit reached · AI usage`.

## Detail view

Replaces the glance view (same on the dashboard and in the popover). On the dashboard the URL hash
names the tool (`#claude`, `#codex`) so a reload or a bookmark keeps it.

- **Top line:** `‹ Back` (small) on the left, the connection state on the right. No `AI usage`
  header: that is the glance view's title.
- **Title:** `Claude usage` or `Codex usage`, one line.
- **Limits:** one panel per limit (side by side from about 600 px): name and level word, the
  percentage used, a **bar** (filled part = used), and a smaller line with what's left and the exact
  reset: `22% left · resets today, 14:40, in 1h 25m`. Bars, not rings, because this view is for
  reading exact values.
- **Data:** `Captured` (`today, 13:13 · 2 min ago`), `Plan` (`not reported` when `null`), and
  `From`, which says where the numbers come from and when they refresh, because it explains why they
  can lag. Only "each time … replies" is bold; the line is at most 62 characters wide:
  - Claude: `Claude Code's status line, each time Claude Code replies. Use on claude.ai or another
    computer shows up only after that.`
  - Codex: `Codex's session logs, each time Codex replies. Use in ChatGPT or on another computer
    shows up only after that.`
- **Tokens by model:** a table with one row per model, columns `Today` and `This week`, a total row,
  and a thin bar under each model name showing its share of the week. At most about 560 px wide.
  Numbers are compact (`1.24M`, `310k`, `950`) with the exact number on hover. Empty state:
  `No token counts yet`. What counts as a token (input, output, cache reads) is decided in the core
  task.

## Narrow card and menu-bar popover (R0.2)

**Narrow card** (under 360 px of content): the same layout with 128 px rings and the percentages
at 22 px, so it fits the 320 px popover.

**Popover:** 320 px wide, same components and states, cards stacked, so every card is narrow. The
detail view is the same as on the dashboard, in one column.

## Numbers and times

| Rule | Decision | Examples |
|---|---|---|
| Percentage used | **Round up** to a whole number, so it doesn't show less used than there is. `0%` only for exactly 0; anything above 0 and below 1 shows `1%`. One deliberate exception: from 1 up, a value within `4 × Number.EPSILON × n` of a whole number `n` shows as `n`, because it can't be told apart from floating-point noise (so `74.00000000000001` shows 74%). Anything further away rounds up, so a real fraction above a threshold still triggers the level. Use the shared helper `shownUsedPercent` (`packages/core/src/display.ts`, takes the normalized 0–100 value) rather than re-implementing it; the status line uses it too. | 40.2 → `41%`, 0.4 → `1%`, 1e-7 → `1%`, 74.0000001 → `75%` (Low), 99.1 → `100%`, 57.00000000000001 → `57%` |
| Percentage left (detail only) | `100 −` the shown percentage used, so the two always add up to 100. | 41% used → `59% left` |
| Levels | From the **shown** percentage used: from 75 **low** (amber, `Low`), from 90 **critical** (red, `Almost out`), 100 is `Limit reached` (red). | 74 → normal, 75 → low, 90 → critical |
| Reset under 24 h | Relative, hours and whole minutes. The cutoffs here and below are **elapsed time** (seconds between now and the reset), not calendar days. | `resets in 2h 14m`, `in 2h`, `in 42m`, `in <1m`; 1 s before 24 h: `resets in 23h 59m` |
| Reset from 24 h | Weekday and time (24-hour clock); the date is added from 6 days away, so the same weekday next week isn't ambiguous. | From Tue 1 Dec 13:15: exactly 24 h → `resets Wed 13:15`; 5d 19h 45m → `resets Mon 09:00`; 1 s before 6 days → `resets Mon 13:14`; exactly 6 days → `resets Mon 7 Dec 13:15` |
| Reset unknown | `resetsAt` is `null`. Core's parsers already turn a reset time a JavaScript `Date` can't hold (beyond ±8.64e12 s, e.g. `1e20` or `-1e20`) into `null`, **before** deciding whether a window has reset, so such a value can't show `NaN` or a false reset. The UI does the same check wherever it formats a time (cards, detail, tooltips). | `reset time unknown` |
| Dates in the detail view | `today` and `tomorrow` by name, else weekday, day and month. `today`/`tomorrow` compare **local calendar dates**; durations use the difference in seconds. Both take the **same current time** as a parameter (the mockup uses a fixed sample time), so they can't disagree after midnight. | `today, 14:40`, `tomorrow, 16:00`, `Sat 5 Dec, 21:12` |
| Data age | `just now` under a minute, then minutes, hours, days. | `as of 2 min ago`, `as of 3 h ago` |
| Exact times | Every relative time (reset, data age) shows the exact one in a tooltip on hover **and on keyboard focus** (a plain `title` isn't reachable by keyboard), **below** the text so it doesn't cover the number above it. The detail view also prints the exact reset date, for touch screens. | `Wednesday 2 December 2026, 16:00` |

Relative times update every 30 s on the client, from the browser clock (same computer as the
server).

Values from the server (times, plan names, model names) are inserted as **text**, never as HTML.
React does that by default; the mockup's `innerHTML` is only for its own fixed sample data.

## States

Page level (the connection):

| State | When | What it shows |
|---|---|---|
| **Connecting** | Page loaded, no `usage` message yet. | Header `Connecting…`, cards with grey placeholders for the rings and rows (a shimmer, none with reduced motion). After 10 s: `Still connecting. Is the server running?` with the start command. |
| **Live** | Messages arriving. | Header `Live` with a small dot. |
| **Disconnected** | `EventSource` errored or closed after data had arrived. | Banner **Lost connection** `to the local server. Numbers below are from` **13:14** (the time of the last message received), in the glance **and** the detail view. Header `Reconnecting in 8 s · Retry now`. Cards keep full contrast and take the page colour as their surface; no fading, which made text fail contrast (2.3:1) and made the Details button look disabled. |

Reconnecting: `EventSource` retries a dropped connection by itself, but gives up for good after an
error status (e.g. 503 at the 16-stream limit). When `readyState` is `CLOSED`, the page creates a new
one after 1 s, then 2, 4, 8, 16, 30 s (the cap), and resets the delay after the first message.
`Retry now` connects at once. While disconnected, the page still turns a window into **reset** when
its reset time passes, using the core rule, so it never shows an old high number after a reset.

The mockup shows every state below, including the disconnected and stale detail views, Codex logs
without limit data, and a 320 px connecting popover whose placeholders have the same shape as the
loaded cards.

Tool level (`usage.state`):

| State | What it shows |
|---|---|
| **ok** | The normal card. |
| **stale** (data older than 1 hour) | Chip `Old data` (bold, dashed outline) in the head, `as of 3 h ago`, numbers grey, rings and bars at full colour (faded arcs fell to 1.8:1), and a hint: `Updates when Claude Code replies.` Level words stay. In the detail view, `Old data` sits next to `Captured`, not in place of the level word. |
| **unavailable · no-source** | No rings. Claude: `Claude limits not set up` and how to add the status line (README, "Status line"). Codex: `No Codex data on this computer`, `No session logs in ~/.codex. Use Codex once, or set CODEX_HOME.` |
| **unavailable · no-quota-data** | No rings. Claude: `No limit data yet`, `Claude Code reports limits after the first reply in a session, on Pro, Max and Ultra.` Codex: `No limit data in the Codex logs yet`, `They arrive with Codex's next reply.` |

Window level (`windows[kind].state`):

| State | What it shows |
|---|---|
| **ok** | Ring, percentage, reset time. |
| **stale** | As the tool's stale state. |
| **reset** (reset time passed since capture) | `0% used`, an empty ring with a thin edge, a neutral `Reset` pill in the level-word slot, and `reset at` **12:40** instead of the reset time. The pill is what tells a reset from a limit that is simply unused (both show 0%). Card hint: `New numbers come with the next reply.` |
| **unavailable** | A thin dotted circle instead of the ring, `no data` (faint grey, 4.75:1) instead of the percentage, no reset time. |

## Light and dark

The page follows the system setting (`prefers-color-scheme`) by default. A `System | Light | Dark`
switch in the glance header (three 16 px icons: monitor, sun, moon, each named for screen readers and
on hover; the pressed one inverted) forces one theme; the choice is
remembered in the browser and `System` goes back to following the system. It is only in the glance
view, and not in the popover, which follows its host. Added after the design review, on Elisa's
request. Colours are tokens with a light and a dark value (the mockup's `.app` block is the
reference):

| Token | Light | Dark | Used for |
|---|---|---|---|
| page / card | `#f6f7f9` / `#ffffff` | `#0f1216` / `#171b21` | backgrounds |
| text / muted | `#151a21` / `#5a6371` | `#e8ebf0` / `#9ba4b1` | main and secondary text |
| faint | `#697482` | `#929caa` | `no data`, legend's grey ring, dotted and empty-ring edges; as text only on cards (4.75:1 light; 4.43:1 on the light page is too low) |
| track | `#e7eaef` | `#262c35` | empty part of rings and bars |
| 5 hours / week | `#2f6f8f` / `#6b5bd6` | `#5aa6c8` / `#a597f0` | ring and bar fill |
| low (fill / text) | `#a96900` / `#8a5300` | `#e8a93a` / `#f0b54d` | amber level |
| critical (fill / text) | `#c93a30` / `#a8261d` | `#ff6f61` / `#ff8a7e` | red level |

Contrast targets (WCAG AA), checked in the design review: 4.5:1 for text, 3:1 for rings, bars,
pills and legend icons against what's behind them, in both themes. The light amber was darkened to
`#a96900` for that (3.70:1 against the track).

Type scale: percentages 30 px / 650 (22 px on a narrow card), card titles 16 px / 650, labels
14 px / 550, reset times 13 px with the time at 600, hints and detail facts 14 px, level words and
status chips 12 px / 650, section labels 12 px / 600 uppercase, plan chip 12 px / 400. Nothing
below 12 px. Fonts are the system font (`system-ui`), with tabular figures for numbers: no web fonts
to download, and nothing outside the app's own files, as the server's CSP requires.

## Accessibility

- Rings, bars and legend icons are decorative (`aria-hidden`); the text next to them carries every
  value, so screen readers read `5 hours, 9% used, resets in 2h 14m`.
- The connection state is a `status` region, so `Lost connection` is announced; the 30-second
  updates are not.
- `Details` and `Back` are real buttons with visible focus. Motion respects `prefers-reduced-motion`.

## Review history

- **Design review (Codex, PR #7):** 12 findings, all applied (two of them in part): cards reflow by
  their own width, disconnected and stale data stay readable, reset times emphasised, light amber and
  faint grey darkened for contrast, a legend that works without colour, edges on empty ring tracks,
  a `Reset` pill, shared rows in narrow cards, a type scale with nothing under 12 px, flat ring ends,
  and the missing example frames. Edges on chips were left out (noise); keyboard tooltips are a rule
  above rather than part of the mockup.
- **Checked in the real app (UI implementation):** the dev gallery (`apps/web`, `/gallery.html`)
  renders every mockup frame from the same sample data. Measured against the mockup in the browser,
  every element of the glance, detail and popover frames and of each state's cards sits within
  0.75 px of the mockup, and the text of all 28 cards and detail views is the same. One
  deliberate difference: `9% used` has a real space instead of the mockup's 3 px margin, so it reads
  and copies as words (0.6 px wider).
- **Changes after the implementation review (Elisa, PR #8):** theme switch with icons; a Refresh
  button; labels `5-hour limit` / `Weekly limit`; rings doubled to 272 px and centred, with the
  limits in two columns below (the narrow layout, now used at every width); percentages in their
  ring's colour; a tooltip on each ring; exact-time tooltips below the text; more space throughout
  (page sides 32 px, 16 px under 520 px; cards 28 × 32 px padding, 24 px apart; detail sections
  36 px apart). The mockup still shows the earlier card layout.
