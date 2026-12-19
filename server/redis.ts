import Redis from "ioredis";
import { config } from "./config.ts";
import { loadRedisCaPem, rejectUnauthorizedForManagedTls } from "./pem.ts";
import { tlsConnectOptions } from "./tls.ts";

function redisTlsOptions() {
  const ca = loadRedisCaPem();
  const rejectUnauthorized = rejectUnauthorizedForManagedTls(ca, "REDIS_SSL_REJECT_UNAUTHORIZED");
  return tlsConnectOptions({
    rejectUnauthorized,
    ...(ca ? { ca } : {}),
  });
}

const usesTls = /^rediss:/i.test(config.redisUrl);

// Redis backs the cross-request provider limiter, so use the configured URL
// and a small retry budget instead of silently bypassing throttling on errors.
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  ...(usesTls ? { tls: redisTlsOptions() } : {}),
});

// Attach an error listener so transient Redis socket drops are logged rather
// than surfacing as unhandled EventEmitter error events.
redis.on("error", (err) => {
  console.error("Redis connection error:", err);
});

export async function pingRedis() {
  // Keep the exact PONG check in health status so Redis failures surface before
  // a generation request is rejected by the throttle.
  const pong = await redis.ping();
  if (pong !== "PONG") throw new Error("Redis did not pong");
}