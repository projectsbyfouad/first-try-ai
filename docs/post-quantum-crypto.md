# Post-quantum cryptography

This app prefers **hybrid ML-KEM** key exchange and **ML-DSA** signatures. Classical public-key algorithms are limited to **NIST P-384** and **RSA-3072+** as stopgaps where post-quantum options are not yet available from a peer or platform.

## In application code

| Surface | Policy |
| --- | --- |
| Outbound HTTPS (`server/providers.ts`) | TLS 1.3, `TLS_GROUPS` default `X25519MLKEM768:P-384` via undici |
| Postgres (`server/db.ts`) | TLS 1.3 with same groups; `rejectUnauthorized: true`; optional `DATABASE_SSL_CA` |
| Redis (`server/redis.ts`) | Same when `REDIS_URL` uses `rediss://`; optional `REDIS_SSL_CA` |
| Session cookies | ML-DSA-44 (`SESSION_ML_DSA_SECRET_KEY`), not HMAC |

Ingress TLS (browser → Railway) and managed-database certificate algorithms are configured on **Railway** or your CDN. Use `npm run pq:tls-inventory` to record what peers negotiate.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `TLS_GROUPS` | Override OpenSSL group order (default hybrid ML-KEM, then P-384) |
| `SESSION_ML_DSA_SECRET_KEY` | Hex ML-DSA-44 secret key (required in production when `APP_PASSWORD` is set) |
| `DATABASE_SSL_CA` / `DATABASE_SSL_CA_FILE` | PEM trust anchor for Railway Postgres |
| `REDIS_SSL_CA` / `REDIS_SSL_CA_FILE` | PEM trust anchor for TLS Redis |

Generate a session key:

```bash
npm run pq:generate-session-key
```

## SSH (GitHub mirroring)

Copy `.ssh/config.example` into `~/.ssh/config` (or merge its stanzas). Prefer **`mlkem768x25519-sha256`** for key exchange. Use **ML-DSA** / platform-supported PQ host-key algorithms when your OpenSSH and GitHub both support them; until then, document any RSA-3072 or P-384 stopgaps explicitly.

## Node.js runtime

Hybrid **X25519MLKEM768** requires **Node 22+** linked against **OpenSSL 3.5+**. Startup calls `assertTlsGroupsSupported()` so unsupported runtimes fail fast. If a dependency only offers classical endpoints, temporarily set `TLS_GROUPS=P-384` (stopgap) or add `X25519` while migrating that peer.

## Platform checklist (Railway)

1. Confirm production edge certificates use **ML-DSA**, **RSA-3072**, or **P-384** (reissue if currently RSA-2048 / P-256).
2. Download Postgres (and Redis) CA PEMs into `DATABASE_SSL_CA` / `REDIS_SSL_CA`.
3. Set `SESSION_ML_DSA_SECRET_KEY` before enabling `APP_PASSWORD`.
4. Re-run `npm run pq:tls-inventory` after deploy and archive JSON output for compliance records.