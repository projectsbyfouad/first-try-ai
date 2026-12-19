/**
 * Unit tests for the Redis sliding-window throttle, covering the unambiguous
 * tuple return format so a 1ms wait cannot be misread as an allowed slot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const evalMock = vi.fn();

vi.mock("./redis.ts", () => ({
  redis: {
    eval: (...args: unknown[]) => evalMock(...args),
  },
}));

describe("waitForSlot", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    evalMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries instead of bypassing when Lua returns throttled with a 1ms delay", async () => {
    evalMock.mockResolvedValueOnce([0, 1]).mockResolvedValueOnce([1, 0]);
    const { waitForSlot } = await import("./throttle.ts");

    const pending = waitForSlot("openai");
    await vi.advanceTimersByTimeAsync(50);
    await pending;

    expect(evalMock).toHaveBeenCalledTimes(2);
    // Each attempt must pass a distinct UUID-suffixed sorted-set member (arg index 6).
    expect(evalMock.mock.calls[0][6]).not.toBe(evalMock.mock.calls[1][6]);
  });

  it("throws a 429 error after exhausting all throttle retry attempts", async () => {
    evalMock.mockResolvedValue([0, 50]);
    const { waitForSlot } = await import("./throttle.ts");

    const promise = waitForSlot("gemini").catch((err) => err);
    await vi.advanceTimersByTimeAsync(30 * 50);
    const err = await promise;

    expect(err).toBeInstanceOf(Error);
    expect((err as Error & { status?: number }).status).toBe(429);
    expect(evalMock).toHaveBeenCalledTimes(30);
  });
});
