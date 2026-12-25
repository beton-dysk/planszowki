# planszowki

Board and card games described in Polish, generated as verified code and played in the browser

Created from **beton-dysk/nas-app-template**: a Node + TypeScript server wired into the homelab conventions.
- Traefik + TSDProxy labels, with names scoped by `${APP_NAME}`.
- Deploys to the QNAP webhook on every merge to `main`.
- PR previews at `<app>-pr<N>.osabosa.pl`.
- lab agent tooling.

## Model providers

`src/llm/` puts three providers behind one interface. A provider without its key reports itself unavailable. Every call logs one `llm_call` JSON line with its token counts.

| Provider | Key | Model override (default) |
|---|---|---|
| Claude Code CLI (user's own plan, one process at a time) | `CLAUDE_CODE_OAUTH_TOKEN` | `CLAUDE_MODEL` (`sonnet`) |
| OpenAI | `OPENAI_API_KEY` | `OPENAI_MODEL` (`gpt-5.4-mini`) |
| DeepSeek | `DEEPSEEK_API_KEY` | `DEEPSEEK_MODEL` (`deepseek-v4-flash`) |

## Design API

The page `/design.html` (linked from the lobby) uses this API.

The interview over HTTP, under `/api/designs`. Every route needs `Authorization: Bearer <GENERATE_PASSWORD>`; without the variable all of them answer 503. Use an ASCII password. Five wrong passwords from one client (or 50 in total) within 15 minutes lock it out. Playing tables needs no password.

| Route | Body | Effect |
|---|---|---|
| `GET /api/designs/providers` | | Providers and whether their keys are set. |
| `GET /api/designs` | | Saved designs with title and token totals. |
| `POST /api/designs` | `{"provider"?}` | New design (at most 50). |
| `GET /api/designs/:id` | | Card, next step, token totals, `busy`, `error`. |
| `DELETE /api/designs/:id` | | Removes a design. |
| `POST /api/designs/:id/provider` | `{"provider"}` | Changes the model provider. |
| `POST /api/designs/:id/description` | `{"description"}` | Drafts the card (at most 8000 characters). |
| `POST /api/designs/:id/answers` | `{"answers": []}` | One string per pending question; blank accepts the default. |
| `POST /api/designs/:id/scenarios` | `{"verdicts": [{"id", "correction"?}]}` | Confirms or corrects scenarios. |

The last three answer 202 and call the model in the background: read the design until `busy` is false. After a failure `error` is set and the same request can be sent again. Designs are JSON files in `DATA_DIR/designs` (on the NAS: `ops/<app>/data/`).

## Generation API

Turns a finished design into a playable game, under `/api/generated`, with the same password and lockout as the design API.

| Route | Body | Effect |
|---|---|---|
| `POST /api/generated` | `{"design", "provider"?}` | Starts a generation (202). One at a time, at most 20 stored games. |
| `GET /api/generated` | | Games with status, publication and token totals. |
| `GET /api/generated/:id` | | `status` (`generating`, `passed`, `failed`), progress, source, tests and gate report. |
| `POST /api/generated/:id/publish` | | Lists a passed game in the public lobby as `g-<id>`. |
| `DELETE /api/generated/:id` | | Removes a game. Open tables keep running. |

Games are JSON files in `DATA_DIR/games`. The gates that run a game work in a worker thread, so the server keeps answering. A restart ends a running generation.

## Create a new project from this template

Use `/lab:new-project <name> "<description>"` in Claude Code, or `lab new-project` from the stacks repository. It creates the repository from this template and replaces the APP_NAME / DESCRIPTION placeholders. Then it deploys to `https://<name>.osabosa.pl`.

## Files

| File | Purpose |
|---|---|
| `src/`, `web/`, `test/` | HTTP server (`GET /health`, static files), static pages and `node:test` tests. Run `npm ci && npm test`. |
| `Dockerfile` | Multi-stage build; the server runs as `1000:100`. |
| `docker-compose.yml` | Service definition with the standard labels; never add `ports:`. |
| `lab.toml`, `CLAUDE.md` | Agent tooling configuration and project rules. |
| `.github/workflows/deploy.yml` | `main` → QNAP webhook (`/hooks/deploy-project`). Needs the `WEBHOOK_SECRET` secret. |
| `.github/workflows/validate.yml` | PR check: homelab policies (`.github/lab/labcheck.py`) and `[test] cmd`. |
| `.github/workflows/preview.yml` | Label a PR `preview` to deploy `<app>-pr<N>.osabosa.pl`; removed when the PR closes. |
