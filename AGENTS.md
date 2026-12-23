# Hourglass

## Commands

| Step | Command |
|---|---|
| setup | `pnpm install --frozen-lockfile --ignore-scripts` |
| check | `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm build:pages` |
| run | `pnpm start` (builds, then opens http://127.0.0.1:4747 in the browser) |
| clean | `rm -rf apps/server/dist apps/site/dist apps/web/dist apps/web/dist-demo packages/core/dist packages/statusline/dist dist-pages coverage` |
