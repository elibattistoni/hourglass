# Security policy

## Reporting a vulnerability

Please report security problems privately, not in public:
use [GitHub's private vulnerability reporting](https://github.com/elibattistoni/hourglass/security/advisories/new)
for this repository.

Include what you found, where (file, command or URL), and how to reproduce it.

## Scope

Welcome:

- The local app: the server on `127.0.0.1` (`apps/server`), the log readers (`packages/core`) and
  the status line and its installer, which edits Claude Code's settings file (`packages/statusline`).
  The README's "Privacy by design" section lists what they promise; a way around any of it is a
  security problem.
- The public site at hourglass.develysverse.com: the product page and the demo, static files on
  GitHub Pages with no server code, accounts, forms or cookies.
- The GitHub Actions workflows, the dependencies and the hosting setup.

## Response

This is a personal project, maintained on a best-effort basis. I'll acknowledge a
report as soon as I can and keep you updated while it's being fixed.
