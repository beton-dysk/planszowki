# Project: planszowki

Board and card games described in Polish, generated as verified code and played in the browser

Part of the beton-dysk homelab. `main` deploys to `https://planszowki.${DOMAIN}` (and the tailnet) via `.github/workflows/deploy.yml` → QNAP webhook. The rules of the stacks repository's `CLAUDE.md` apply here too: No-Ports, Traefik/TSDProxy label standard, `${VAR}` syntax, English only, Conventional Commits.

## Layout
- `docker-compose.yml`: the service(s). Container, router, middleware and TSDProxy names use `${APP_NAME}`, so preview copies (`planszowki-prN`) never collide with production.
- `lab.toml`: lab tooling config (protected paths, smoke paths, preview, tests, code graph).
- `.github/workflows/`:
  - `validate`: PR check (static checks + `[test] cmd`),
  - `preview`: label `preview` → `planszowki-prN.osabosa.pl`,
  - `deploy`: `main` → production.

## Rules
- Persistent data lives under `/share/Container/stacks/ops/${APP_NAME}/` on the NAS, owned by `1000:100`. Never commit it.
- Secrets come from GitHub Secrets, packed into `.env` on deploy. Previews only receive `PREVIEW_*` secrets (prefix stripped).
- Work in a worktree on a `<type>/<scope>-<slug>` branch. Merge only via `lab land`.

## Development notes
<!-- Stack, how to run it and its tests, important decisions. Keep it short. -->

- Node + TypeScript (ES modules). The only dependencies are the dev ones, `typescript` and `@types/node`; ask before adding more. Tests use `node:test`.
- `npm ci && npm test` compiles `src/` and `test/` to `dist/` and runs the tests. `npm run build && npm start` serves on `APP_PORT` (default 3000).
- `src/server.ts`: `GET /health` and static files from `web/`. UI text is Polish; code, logs and docs are English.
- Relative imports use the `.js` extension (`nodenext` resolution).
- The `Dockerfile` copies named paths only: add new runtime directories there.
