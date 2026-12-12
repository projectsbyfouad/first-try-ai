# First Try AI™

Open source AI image generator for personal use. The goal is getting AI images right the first try: in-app prompt optimization turns an idea into a refined prompt instead of retrying blindly.

**How to use the app:** the product guide is at [ftai-documentation-production.up.railway.app](https://ftai-documentation-production.up.railway.app/). It will move to [docs.firsttry.ai](https://docs.firsttry.ai) once that domain is attached.

API keys and the text-generation vendor are set as Railway (or `.env`) variables. Image generation can use Google and OpenAI together when both keys are present.

## Stack

| Piece | Role |
| --- | --- |
| React (Vite) | UI |
| Node / Express | API, static SPA, file serving |
| Railway Postgres | Threads, batches, collections, image metadata |
| Railway volume | Generated image files (`/data`) |
| Railway Redis | Throttle outbound OpenAI / Gemini calls |

## Local development

```bash
cp .env.example .env
docker compose up -d
npm install
npm run dev
```

- UI: http://localhost:5173 (proxies `/api`, `/files`, `/health` to the server)
- Server: http://localhost:3000

## Railway

1. Create a project and deploy this repo as a service (Railpack uses `npm run build` then `npm start`).
2. Add a **Postgres** database. In the web service, set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}`.
3. Add a **Redis** database. Set `REDIS_URL` to `${{Redis.REDIS_URL}}` (or the private URL if the service is on the same private network).
4. **Required on Railway:** attach a **volume** to the web service with mount path `/data`. Railway also injects `RAILWAY_VOLUME_MOUNT_PATH`. The app refuses to start without it—ephemeral disk would drop **generated images** on every restart or redeploy. Images live under `/data/images` (served at `/files/images/...`); optional password protection also stores a small session key at `/data/.secrets/`.
5. Set **API keys and text vendor** on the web service:
   - `TEXT_PROVIDER` — `google` or `openai` (which LLM writes/optimizes prompts)
   - `OPENAI_API_KEY` — required for GPT Image 2.6 Flare/Sunburst, and if `TEXT_PROVIDER=openai`
   - `GEMINI_API_KEY` — required for Nano Banana 2.1 / 2 Lite, and if `TEXT_PROVIDER=google`
   Set both keys to use Google and OpenAI image models in the same run.
6. Optional: `OPENAI_RPM` (default 20), `GEMINI_RPM` (default 20). Railway sets `PORT`.
7. **`APP_PASSWORD` is required on Railway when API keys are set.** Generation and edits are disabled without it so strangers cannot spend your OpenAI/Google credits. The server protects the UI, API, and generated files; `/health` remains open for Railway health checks. Without API keys, you may omit `APP_PASSWORD` for read-only browsing. A session signing key is created automatically on `/data` (`.secrets/session-hmac.key`). Advanced: set `SESSION_SECRET` (64 hex chars) instead of the file.
8. Post-quantum **transport**: see [docs/post-quantum-crypto.md](docs/post-quantum-crypto.md). Outbound API traffic uses TLS 1.3 with hybrid **X25519MLKEM768** when the runtime supports it. Railway Postgres uses a private CA—connections work without extra config; optional `DATABASE_SSL_CA` (export from the Postgres service) enables strict certificate verification.

**Node.js ≥ 22** is required for hybrid ML-KEM in TLS.

Schema is applied on boot from `server/schema.sql`. Health check: `GET /health` (Postgres + Redis).
The app also sends `noindex` directives and serves a `robots.txt` that disallows crawling.

Outbound provider calls must use `throttledFetch()` in `server/providers.ts` so Redis can pace them.

## Publishing to GitHub (for Railway)

Day-to-day development lives on **GitLab** (`fouad-abou-rizk/first-try-ai`). **Railway templates and PR environments** expect a public **GitHub** repository—the deploy source template users fork and the service builds from.

When a release is ready for Railway:

1. Create (or open) the public GitHub repo—e.g. `projectsbyfouad/first-try-ai`—with no secrets or `.env` committed.
2. From your GitLab clone, add GitHub as a second remote if needed:

   ```bash
   git remote add github git@github.com:projectsbyfouad/first-try-ai.git
   ```

   Prefer post-quantum SSH settings in [.ssh/config.example](.ssh/config.example) (`mlkem768x25519-sha256` key exchange).

3. Push the branch Railway should build (usually `main`):

   ```bash
   git push github main
   ```

4. In Railway, connect the **GitHub** repo (not GitLab) to the web service, or publish a **template** whose source points at that GitHub repository and branch.
5. Update public links: the Railway template URL in this README, the How to use docs URL (Railway host until [docs.firsttry.ai](https://docs.firsttry.ai) is attached), and the template overview on Railway.

Keep GitHub `main` in sync with GitLab when you cut template releases. Feature branches can stay on GitLab until you merge and mirror to GitHub.
