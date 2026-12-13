# Railway template overview

**Published template:** [Deploy on Railway](https://railway.com/deploy/first-try-aitm-image-generator)

Deploy **First Try AI**—source-available personal AI image generation with in-app prompt optimization. Use and deploy **unmodified** copies only, as described in [LICENSE](../LICENSE).

## What you get

- Web app (React + Node) on Railpack (`npm run build`, `npm start`)
- Railway **Postgres** (threads, collections, metadata)
- Railway **Redis** (API rate limiting)
- **Volume on `/data`** (required)—stores generated image files

## Before you deploy

The app **starts without API keys** in read-only mode (browse gallery, chats, collections). To **generate images**, configure:

- `OPENAI_API_KEY` and/or `GEMINI_API_KEY`
- **`APP_PASSWORD`** — required on Railway whenever API keys are set (the server exits at startup if keys are present without a password)
- `TEXT_PROVIDER` = `google` or `openai`

## Volume is mandatory

Do not publish or deploy this stack without a volume on the web service. The server **exits on startup** if Railway has no volume mount. Image files are not kept in Postgres; they live under `/data/images`. Without persistent disk, every restart would leave broken image links.

When `APP_PASSWORD` is set, session signing uses a small file on the **same** `/data` volume—no extra secrets to generate unless you set `SESSION_SECRET`.

## Optional variables

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | 64-char hex session key (default: auto file on volume) |
| `OPENAI_RPM` / `GEMINI_RPM` | Outbound rate limits (default 20) |
| `DATABASE_SSL_CA` | Strict Postgres TLS verification |

## Docs

Product guide: [docs.firsttry.ai](https://docs.firsttry.ai)

License: [LICENSE](../LICENSE)

Post-quantum transport (TLS): [post-quantum-crypto.md](./post-quantum-crypto.md)