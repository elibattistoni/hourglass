# Hourglass

## Commands

| Step | Command |
|---|---|
| setup | `pnpm install --frozen-lockfile --ignore-scripts` |
| check | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` |
| run | `pnpm start` (builds, then opens http://127.0.0.1:4747 in the browser) |
| clean | `find apps packages -maxdepth 2 -name 'dist*' -prune -exec rm -rf {} + && rm -rf dist-pages coverage` |
