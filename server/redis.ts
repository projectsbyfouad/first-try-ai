import Redis from "ioredis";
import { config } from "./config.ts";

// Redis backs the cross-request provider limiter, so use the configured URL
// and a small retry budget instead of silently bypassing throttling on errors.
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
});

export async function pingRedis() {
  // Keep the exact PONG check in health status so Redis failures surface before
  // a generation request is rejected by the throttle.
  const pong = await redis.ping();
  if (pong !== "PONG") throw new Error("Redis did not pong");
}
