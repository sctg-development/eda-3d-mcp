import { describe, expect, it } from "vitest";
import { isSafeRelativeDirectory, shellQuote } from "../src/shared/shell";
import { TokenBucket } from "../src/shared/token-bucket";

describe("TokenBucket", () => {
  it("allows a burst up to its capacity, then refuses with a retry delay", () => {
    const bucket = new TokenBucket(3, 1, 0);
    expect(bucket.take(0).allowed).toBe(true);
    expect(bucket.take(0).allowed).toBe(true);
    expect(bucket.take(0).allowed).toBe(true);
    expect(bucket.take(0)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it("refills over time without exceeding the capacity", () => {
    const bucket = new TokenBucket(2, 1, 0);
    bucket.take(0);
    bucket.take(0);
    expect(bucket.take(1_000).allowed).toBe(true);
    expect(bucket.take(1_000).allowed).toBe(false);
    // A long pause refills at most `capacity` tokens.
    expect(bucket.take(100_000).allowed).toBe(true);
    expect(bucket.take(100_000).allowed).toBe(true);
    expect(bucket.take(100_000).allowed).toBe(false);
  });

  it("reports the wait needed for a slow refill rate", () => {
    const bucket = new TokenBucket(1, 1 / 3, 0);
    bucket.take(0);
    expect(bucket.take(0)).toEqual({ allowed: false, retryAfterSeconds: 3 });
  });

  it("tolerates a clock that goes backwards", () => {
    const bucket = new TokenBucket(1, 1, 10_000);
    expect(bucket.take(10_000).allowed).toBe(true);
    expect(bucket.take(5_000).allowed).toBe(false);
  });
});

describe("shell helpers", () => {
  it("single-quotes values and escapes embedded quotes", () => {
    expect(shellQuote("a b")).toBe("'a b'");
    expect(shellQuote("it's $HOME")).toBe(`'it'\\''s $HOME'`);
  });

  it.each(["3dmodels", "lib/step_files", "a.b-c"])("accepts %s", (d) => expect(isSafeRelativeDirectory(d)).toBe(true));
  it.each(["", "/etc", "../x", "-rf", "a b", "a;b", "x/../y"])("rejects %j", (d) => expect(isSafeRelativeDirectory(d)).toBe(false));
});
