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
    const member = `${now}:${Math.random().toString(36).slice(2)}`;

    // Lua performs expiry, count, and insertion atomically so separate server
    // workers cannot all claim the same final slot in a minute window.
    const allowed = await redis.eval(
      `
      local key = KEYS[1]
      local now = tonumber(ARGV[1])
      local windowStart = tonumber(ARGV[2])
      local limit = tonumber(ARGV[3])
      local member = ARGV[4]
      local windowSec = tonumber(ARGV[5])
      redis.call('ZREMRANGEBYSCORE', key, 0, windowStart)
      local count = redis.call('ZCARD', key)
      if count < limit then
        redis.call('ZADD', key, now, member)
        redis.call('EXPIRE', key, windowSec + 5)
        return 1
      end
      local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
      if oldest[2] then
        return tonumber(oldest[2]) + (windowSec * 1000) - now
      end
      return 1000
      `,
      1,
      key,
      String(now),
      String(windowStart),
      String(limit),
      member,
      String(windowSec)
    );

    if (allowed === 1 || allowed === "1") return;
    const waitMs = Math.min(Math.max(Number(allowed), 50), 5000);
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
