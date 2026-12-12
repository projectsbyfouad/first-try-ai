# Post-quantum cryptography

This app **prefers hybrid ML-KEM key exchange** on the wire (TLS 1.3). Classical public-key algorithms are limited to **NIST P-384** and **RSA-3072+** as stopgaps where post-quantum options are not yet available from a peer or platform.

**Session cookies** use **HMAC-SHA256** with a random secret (stored on the attached volume or optional `SESSION_SECRET`) so Railway template deploys only need `APP_PASSWORD`—not a separate PQ signing key. That is a deliberate ease-of-use tradeoff: transport is PQ-oriented where Node and peers support it; login state remains strong symmetric authentication.

## In application code

| Surface | Policy |
| --- | --- |
| Outbound HTTPS (`server/providers.ts`) | TLS 1.3, `TLS_GROUPS` default `X25519MLKEM768:P-384` via undici |
| Postgres (`server/db.ts`) | TLS 1.3 with same groups; verifies the server cert when `DATABASE_SSL_CA` is set (Railway default: encrypt only, like `sslmode=require`) |
| Redis (`server/redis.ts`) | Same when `REDIS_URL` uses `rediss://`; optional `REDIS_SSL_CA` |
| Session cookies | HMAC-SHA256 (`server/session-auth.ts`), secret on volume or `SESSION_SECRET` |

Ingress TLS (browser → Railway) and managed-database certificate algorithms are configured on **Railway** or your CDN. Use `npm run pq:tls-inventory` to record what peers negotiate.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `TLS_GROUPS` | Override OpenSSL group order (default hybrid ML-KEM, then P-384) |
| `APP_PASSWORD` | Optional shared login password |
| `SESSION_SECRET` | Optional 64-char hex HMAC key; otherwise auto-created under `.secrets/` on the volume |
| `DATABASE_SSL_CA` / `DATABASE_SSL_CA_FILE` | PEM trust anchor for Railway Postgres (`verify-full`) |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | Force `true`/`false`; default verifies only when a CA is set |
| `REDIS_SSL_CA` / `REDIS_SSL_CA_FILE` | PEM trust anchor for TLS Redis |
| `REDIS_SSL_REJECT_UNAUTHORIZED` | Same as Postgres override for Redis TLS |

## SSH (GitHub mirroring)

Copy `.ssh/config.example` into `~/.ssh/config` (or merge its stanzas). Prefer **`mlkem768x25519-sha256`** for key exchange when your OpenSSH and GitHub support it.

## Node.js runtime

Hybrid **X25519MLKEM768** requires **Node 22+** linked against **OpenSSL 3.5+**. Startup calls `assertTlsGroupsSupported()` so unsupported runtimes fail fast.

## Railway template note

The template must include a **volume** on the web service at `/data`—not optional. Without it the app will not start on Railway, and even if it did, **images would not survive** a restart or redeploy. Postgres only stores metadata and chat state; image bytes are on disk.

When `APP_PASSWORD` is set, the first boot also creates `.secrets/session-hmac.key` on that same volume. Deleting or replacing the volume wipes images and forces everyone to log in again (new session key).