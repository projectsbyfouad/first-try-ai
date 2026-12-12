# Railway template overview

Deploy **First Try AI**—personal AI image generation with in-app prompt optimization.

## What you get

- Web app (React + Node) on Railpack
- Railway **Postgres** (threads, collections, metadata)
- Railway **Redis** (API rate limiting)
- **Volume on `/data`** (required)—stores generated image files

## Before you deploy

The app **starts without API keys** in read-only mode (browse gallery, chats, collections). To **generate images**, configure **both**:

- `OPENAI_API_KEY` and/or `GEMINI_API_KEY`
- **`APP_PASSWORD`** — required whenever keys are present (on Railway the app will not start with keys but no password)
- `TEXT_PROVIDER` = `google` or `openai`

## Volume is mandatory

Do not publish or deploy this stack without a volume on the web service. The server **exits on startup** if Railway has no volume mount. Image files are not kept in Postgres; they live under `/data/images`. Without persistent disk, every restart would leave broken image links.

`APP_PASSWORD` adds a login screen and is **mandatory** if API keys are set. Session signing uses a small file on the **same** `/data` volume—no extra secrets to generate.

## Optional variables

| Variable | Purpose |
| --- | --- |
| `APP_PASSWORD` | Shared password (leave unset for open access) |
| `SESSION_SECRET` | 64-char hex session key (default: auto file on volume) |
| `OPENAI_RPM` / `GEMINI_RPM` | Outbound rate limits (default 20) |

## Docs

Product guide: [docs.firsttry.ai](https://docs.firsttry.ai)

Post-quantum transport (TLS): see [post-quantum-crypto.md](./post-quantum-crypto.md) in the repository.