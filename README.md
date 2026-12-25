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
