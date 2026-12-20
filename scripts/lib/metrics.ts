/**
 * Retrieval metrics for `npm run eval`. Pure functions, so they are unit-tested
 * without any network access.
 */

/** Outcome of one query. */
export interface QueryOutcome {
  /** Group labels this query counts toward (language, category, ...). */
  groups: string[];
  /** 1-based rank of the first expected model in the returned list, or null when absent. */
  rank: number | null;
}

/** Aggregated metrics of a group of queries. */
export interface GroupMetrics {
  queries: number;
  /** Fraction (0..1) of queries whose first expected model is within the top 1 / 5 / 10 results. */
  hitAt1: number;
  hitAt5: number;
  hitAt10: number;
  /** Mean reciprocal rank over the evaluated depth; a miss counts as 0. */
  mrr: number;
}

/**
 * Position of the first expected model in a ranked list.
 *
 * @param rankedPaths Result paths, best first.
 * @param relevant Acceptable paths (any one counts).
 * @returns 1-based rank, or null when none of them was returned.
 */
export function firstRelevantRank(rankedPaths: readonly string[], relevant: readonly string[]): number | null {
  const accepted = new Set(relevant);
  const index = rankedPaths.findIndex((path) => accepted.has(path));
  return index < 0 ? null : index + 1;
}

/**
 * Aggregates outcomes into metrics per group, plus an `all` group.
 *
 * @param outcomes One entry per query. Each query is counted in `all` and in every group it lists.
 * @returns Group name to metrics; groups appear in first-seen order, `all` first.
 */
export function aggregate(outcomes: readonly QueryOutcome[]): Map<string, GroupMetrics> {
  const buckets = new Map<string, (number | null)[]>([["all", []]]);
  for (const outcome of outcomes) {
    for (const group of ["all", ...outcome.groups]) {
      const bucket = buckets.get(group) ?? [];
      bucket.push(outcome.rank);
      buckets.set(group, bucket);
    }
  }

  const result = new Map<string, GroupMetrics>();
  for (const [group, ranks] of buckets) {
    const count = ranks.length;
    const within = (k: number): number => (count === 0 ? 0 : ranks.filter((r) => r !== null && r <= k).length / count);
    const mrr = count === 0 ? 0 : ranks.reduce<number>((sum, r) => sum + (r === null ? 0 : 1 / r), 0) / count;
    result.set(group, { queries: count, hitAt1: within(1), hitAt5: within(5), hitAt10: within(10), mrr });
  }
  return result;
}
