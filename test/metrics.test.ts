import { describe, expect, it } from "vitest";
import { aggregate, firstRelevantRank } from "../scripts/lib/metrics";

describe("firstRelevantRank", () => {
  it("returns the 1-based rank of the first acceptable path", () => {
    expect(firstRelevantRank(["a", "b", "c"], ["c", "b"])).toBe(2);
  });
  it("returns null on a miss or an empty list", () => {
    expect(firstRelevantRank(["a"], ["z"])).toBeNull();
    expect(firstRelevantRank([], ["z"])).toBeNull();
  });
});

describe("aggregate", () => {
  const outcomes = [
    { groups: ["en"], rank: 1 },
    { groups: ["en"], rank: 4 },
    { groups: ["fr"], rank: null },
    { groups: ["fr"], rank: 12 },
  ];

  it("computes hit rates and MRR per group, with an 'all' group first", () => {
    const metrics = aggregate(outcomes);
    expect([...metrics.keys()]).toEqual(["all", "en", "fr"]);
    expect(metrics.get("en")).toEqual({ queries: 2, hitAt1: 0.5, hitAt5: 1, hitAt10: 1, mrr: 0.625 });
    expect(metrics.get("all")?.queries).toBe(4);
  });

  it("counts a rank beyond 10 as a miss at 10 but still credits its reciprocal rank", () => {
    const fr = aggregate(outcomes).get("fr");
    expect(fr?.hitAt10).toBe(0);
    expect(fr?.mrr).toBeCloseTo(1 / 12 / 2);
  });

  it("returns only the empty 'all' group for no outcome", () => {
    expect(aggregate([]).get("all")).toEqual({ queries: 0, hitAt1: 0, hitAt5: 0, hitAt10: 0, mrr: 0 });
  });
});
