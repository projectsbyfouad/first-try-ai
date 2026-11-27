import Redis from "ioredis";
import { config } from "./config.ts";

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
});

export async function pingRedis() {
  const pong = await redis.ping();
  if (pong !== "PONG") throw new Error("Redis did not pong");
}
