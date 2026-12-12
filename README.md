# First Try AI™

- **Documentation:** [docs.firsttry.ai](https://docs.firsttry.ai) (staging host: [ftai-documentation-production.up.railway.app](https://ftai-documentation-production.up.railway.app/))
- **License:** [LICENSE](./LICENSE) — **source-available** (unmodified run/deploy only; not an OSI-approved license)

Source-available AI image generator for personal use. See [LICENSE](./LICENSE): you may run and deploy unmodified copies; modification and redistribution of derivatives are not permitted. The goal is getting AI images right the first try: in-app prompt optimization turns an idea into a refined prompt instead of retrying blindly.

API keys and the text-generation vendor are set as Railway (or `.env`) variables. Image generation can use Google and OpenAI together when both keys are present.

## Stack

| Piece | Role |
| --- | --- |
| React (Vite) | UI |
| Node / Express | API, static SPA, file serving |
| Railway Postgres | Threads, batches, collections, image metadata |
| Railway volume | Generated image files (`/data`) |
| Railway Redis | Throttle outbound OpenAI / Gemini calls |

## Requirements

- **Node.js ≥ 22** (hybrid ML-KEM in TLS; see [docs/post-quantum-crypto.md](docs/post-quantum-crypto.md))
- **Docker** (recommended) for local Postgres and Redis via `docker compose`

## Local development

```bash
cp .env.example .env
docker compose up -d
npm install
npm run dev
```

- UI: http://localhost:5173 (proxies `/api`, `/files`, `/health` to the server)
- Server: http://localhost:3000

Without API keys, the app runs in **read-only mode** (browse only). With keys set locally, set `APP_PASSWORD` in `.env` to enable generation; without it the server warns and keeps generation disabled.

Build the production bundle (same step Railway runs before `npm start`):

```bash
npm run build
npm start
```

## Environment variables

Copy [.env.example](.env.example) and adjust. On Railway, set these on the **web service** (use `${{Service.VAR}}` references for attached databases).

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Postgres connection string (`${{Postgres.DATABASE_URL}}` on Railway) |
| `REDIS_URL` | Yes | Redis URL (`${{Redis.REDIS_URL}}` or private URL on the same network) |
| `VOLUME_PATH` | Local | Data directory (default `./data`). On Railway, attach a volume at `/data`; `RAILWAY_VOLUME_MOUNT_PATH` is injected automatically |
| `TEXT_PROVIDER` | For LLM features | `google` or `openai` — which vendor writes/optimizes prompts |
| `OPENAI_API_KEY` | For OpenAI image/text | Required for GPT Image models; required for text when `TEXT_PROVIDER=openai` |
| `GEMINI_API_KEY` | For Google image/text | Required for Nano Banana models; required for text when `TEXT_PROVIDER=google` |
| `APP_PASSWORD` | Production + keys | Shared login password. **Required on Railway when either API key is set** so strangers cannot spend your credits |
| `SESSION_SECRET` | No | 64 hex chars; default is a file on the volume (`.secrets/session-hmac.key`) |
| `OPENAI_RPM` / `GEMINI_RPM` | No | Outbound throttle per provider (default `20`) |
| `PORT` | No | HTTP port (Railway sets this) |
| `DATABASE_SSL_CA` / `REDIS_SSL_CA` | No | PEM for strict TLS verification to managed Postgres/Redis |

## Deploy on Railway

[Create a project](https://railway.com/new) and connect this GitHub repository (`projectsbyfouad/first-try-ai`). [railway.json](railway.json) configures **Railpack**: `npm run build`, then `npm start`, with health checks on `/health`.

### 1. Web service

- Connect the repo and deploy the default branch (usually `main`).
- Ensure the service uses **Node 22+** (set via `engines` in [package.json](package.json); Railway honors it).

### 2. Postgres and Redis

1. Add a **Postgres** plugin to the project.
2. On the web service, set `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`.
3. Add **Redis**.
4. Set `REDIS_URL` = `${{Redis.REDIS_URL}}` (or the private Redis URL if both services share Railway’s private network).

Schema is applied on boot from [server/schema.sql](server/schema.sql).

### 3. Volume (required on Railway)

Attach a **volume** to the web service with mount path **`/data`**. Railway injects `RAILWAY_VOLUME_MOUNT_PATH`. The app **refuses to start** on Railway without a volume—ephemeral disk would drop **generated images** on every restart or redeploy. Images live under `/data/images` (served at `/files/images/...`); when `APP_PASSWORD` is set, the session signing key is stored at `/data/.secrets/`.

### 4. Secrets and generation

Set on the web service:

- `TEXT_PROVIDER` — `google` or `openai`
- `OPENAI_API_KEY` and/or `GEMINI_API_KEY` (both keys enable models from both vendors)
- **`APP_PASSWORD`** — required when API keys are set in production/Railway

Optional: `OPENAI_RPM`, `GEMINI_RPM`. Without API keys, the app can run in read-only mode and `APP_PASSWORD` is optional.

### 5. Domain

In the web service **Settings → Networking**, generate a Railway domain or attach a custom domain. Ingress TLS is configured in Railway.

### 6. Verify

Open `https://<your-service>/health` — expect `ok: true` with Postgres and Redis reachable. The UI, API, and `/files` require login when `APP_PASSWORD` is set; `/health` stays open for probes.

Outbound provider calls use `throttledFetch()` in [server/providers.ts](server/providers.ts) so Redis can pace them.

### Post-quantum transport

See [docs/post-quantum-crypto.md](docs/post-quantum-crypto.md). Outbound API traffic uses TLS 1.3 with hybrid **X25519MLKEM768** when the runtime supports it. Railway Postgres uses a private CA—connections work without extra config; optional `DATABASE_SSL_CA` (export from the Postgres service) enables strict certificate verification.

### Railway template

For a one-click template, see [docs/TEMPLATE.md](docs/TEMPLATE.md). Publish the template from this repo after variables and the volume are documented in the template manifest.

The app sends `noindex` directives and serves [public/robots.txt](public/robots.txt) that disallows crawling.