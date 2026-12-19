import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import { redis } from "./redis.ts";

export type Provider = keyof typeof config.rates;

// Redis returns a delay rather than holding a server-side lock; sleeping here
// lets concurrent requests retry fairly without blocking the event loop.
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sliding-window limiter in Redis so outbound OpenAI / Gemini calls
 * stay under Railway-configured requests-per-minute.
 */
export async function waitForSlot(provider: Provider) {
  const limit = config.rates[provider];
  const windowSec = 60;
  const key = `throttle:${provider}`;

  for (let attempt = 0; attempt < 30; attempt++) {
    const now = Date.now();
    const windowStart = now - windowSec * 1000;
    // Use a UUID suffix so concurrent requests arriving within the same
    // millisecond never collide and overwrite each other's sorted-set entry.
    const member = `${now}:${randomUUID()}`;

    // Lua performs expiry, count, and insertion atomically so separate server
    // workers cannot all claim the same final slot in a minute window.
    // Return a 2-element tuple {allowedFlag, waitMs} so a 1ms remaining delay
    // can never be misread as the allowed flag (1).
    const result = (await redis.eval(
      `
      local key = KEYS[1]
      local now = tonumber(ARGV[1])
      local windowStart = tonumber(ARGV[2])
      local limit = tonumber(ARGV[3])
      local member = ARGV[4]
      local windowSec = tonumber(ARGV[5])
      redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
      local count = redis.call('ZCARD', key)
      if count < limit then
        redis.call('ZADD', key, now, member)
        redis.call('EXPIRE', key, windowSec + 5)
        return {1, 0}
      end
      local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
      if oldest[2] then
        local delay = tonumber(oldest[2]) + (windowSec * 1000) - now
        return {0, delay}
      end
      return {0, 1000}
      `,
      1,
      key,
      String(now),
      String(windowStart),
      String(limit),
      member,
      String(windowSec)
    )) as [number | string, number | string];

    const allowed = Array.isArray(result) ? Number(result[0]) === 1 : false;
    if (allowed) return;
    const rawWait = Array.isArray(result) ? Number(result[1]) : 1000;
    const waitMs = Number.isFinite(rawWait) ? Math.min(Math.max(rawWait, 50), 5000) : 1000;
    await sleep(waitMs);
  }

  const err = new Error(`Throttled: ${provider} is at ${limit} requests/min`);
  (err as Error & { status: number }).status = 429;
  throw err;
}

export async function withThrottle<T>(provider: Provider, fn: () => Promise<T>) {
  // Reserve capacity before invoking the provider, keeping pacing logic out of
  // generation code and guaranteeing the same policy for every API call.
  await waitForSlot(provider);
  return fn();
}
