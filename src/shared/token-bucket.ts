/**
 * Token bucket used to throttle the tool calls of one MCP session.
 *
 * Why a bucket and not a fixed window: agents call tools in bursts (search,
 * then several lookups), then go quiet while the model thinks. A bucket allows
 * that burst up to `capacity` and then enforces the sustained refill rate.
 *
 * The clock is injected so the class stays deterministic in unit tests.
 */

/** Outcome of {@link TokenBucket.take}. */
export type BucketDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class TokenBucket {
  private tokens: number;
  private updatedAt: number;

  /**
   * @param capacity Maximum burst size, in tokens (must be at least 1).
   * @param refillPerSecond Sustained rate, in tokens per second (must be above 0).
   * @param now Current time in milliseconds; the bucket starts full.
   */
  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    now: number,
  ) {
    this.tokens = capacity;
    this.updatedAt = now;
  }

  /**
   * Tries to consume `cost` tokens.
   *
   * @param now Current time in milliseconds.
   * @param cost Tokens to consume. A cost above the capacity can never succeed
   *   and is reported with the time needed to accumulate that many tokens.
   * @returns `allowed`, or the number of whole seconds to wait before retrying.
   */
  take(now: number, cost = 1): BucketDecision {
    // Clamp the elapsed time: a clock that moves backwards must not drain the bucket.
    const elapsedSeconds = Math.max(0, now - this.updatedAt) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.refillPerSecond);
    this.updatedAt = now;

    if (this.tokens >= cost) {
      this.tokens -= cost;
      return { allowed: true };
    }
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((cost - this.tokens) / this.refillPerSecond)) };
  }
}
