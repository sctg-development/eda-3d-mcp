/**
 * Measures search relevance on the labelled query set
 * (`test/fixtures/search-queries.json`) against the live Qdrant index.
 *
 * Usage: npm run eval -- [--lang en|fr|es|it] [--no-rerank] [--misses]
 *                        [--json FILE] [--collection NAME] [--model ID]
 *                        [--query-prefix TEXT] [--concurrency N]
 *
 * It runs the same pipeline as the Worker (`normalizeQuery`, vector query,
 * `rerank`), so the numbers describe what users get. Every query consumes
 * Qdrant inference tokens (one embedding each), so a full run costs 220 of them.
 *
 * To compare two embedding models, index each into its own collection and run
 * this script once per collection with `--collection`, `--model` and
 * `--query-prefix`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, PROJECT_ROOT, type ScriptConfig } from "./lib/config";
import { aggregate, firstRelevantRank, type GroupMetrics, type QueryOutcome } from "./lib/metrics";
import { candidateCount, rerank, type RawPoint } from "../src/shared/ranking";
import { normalizeQuery } from "../src/shared/text";

/** One labelled query (see docs/search-quality.md). */
interface QueryCase {
  id: string;
  lang: string;
  category: string;
  query: string;
  relevant: string[];
}

/** Depth of the evaluated result list; hit@10 and MRR are computed on it. */
const DEPTH = 10;
const MAX_ATTEMPTS = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Returns the value following `--name`, or undefined when the flag is absent. */
function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Runs one vector query with retries on 429 and 5xx (the free cluster may be
 * waking up), using exponential backoff.
 */
async function vectorSearch(config: ScriptConfig, text: string, limit: number): Promise<RawPoint[]> {
  const url = `${config.qdrantUrl}/collections/${encodeURIComponent(config.collection)}/points/query`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "api-key": config.qdrantApiKey, "content-type": "application/json" },
        body: JSON.stringify({
          query: { text: `${config.queryPrefix}${text}`, model: config.model },
          limit,
          with_payload: true,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        const body = (await response.json()) as { result?: { points?: RawPoint[] } };
        return body.result?.points ?? [];
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === MAX_ATTEMPTS) {
        throw new Error(`Qdrant query failed: HTTP ${response.status} ${await response.text()}`);
      }
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) throw error;
    }
    await sleep(1000 * 2 ** attempt);
  }
}

/** Formats a ratio as a right-aligned percentage. */
function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`.padStart(7);
}

/** Prints one table of metrics, one row per group. */
function printTable(title: string, groups: Map<string, GroupMetrics>, names: readonly string[]): void {
  console.log(`\n${title}`);
  console.log(`${"".padEnd(12)}${"queries".padStart(8)}${"hit@1".padStart(8)}${"hit@5".padStart(8)}${"hit@10".padStart(8)}${"MRR".padStart(8)}`);
  for (const name of names) {
    const m = groups.get(name);
    if (!m) continue;
    console.log(
      `${name.padEnd(12)}${String(m.queries).padStart(8)} ${pct(m.hitAt1)} ${pct(m.hitAt5)} ${pct(m.hitAt10)}${m.mrr.toFixed(3).padStart(8)}`,
    );
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const config = loadConfig();
  config.collection = option(args, "--collection") ?? config.collection;
  config.model = option(args, "--model") ?? config.model;
  config.queryPrefix = option(args, "--query-prefix") ?? config.queryPrefix;
  const lexicalWeight = args.includes("--no-rerank") ? 0 : undefined;
  const lang = option(args, "--lang");
  const concurrency = Math.max(1, Number.parseInt(option(args, "--concurrency") ?? "4", 10) || 4);

  const all = JSON.parse(readFileSync(join(PROJECT_ROOT, "test", "fixtures", "search-queries.json"), "utf8")) as QueryCase[];
  const cases = lang ? all.filter((c) => c.lang === lang) : all;
  if (cases.length === 0) throw new Error(`No query for language "${lang ?? ""}".`);

  console.log(
    `Collection ${config.collection}, model ${config.model}, query prefix ${JSON.stringify(config.queryPrefix)}, ` +
      `${lexicalWeight === 0 ? "vector order only" : "with lexical re-ranking"}, ${cases.length} queries.`,
  );

  const outcomes: (QueryOutcome & { case: QueryCase; top: string[] })[] = new Array(cases.length);
  let next = 0;
  // A small worker pool keeps the run short without hammering the free cluster.
  const worker = async (): Promise<void> => {
    for (let index = next++; index < cases.length; index = next++) {
      const testCase = cases[index] as QueryCase;
      const normalized = normalizeQuery(testCase.query);
      const points = await vectorSearch(config, normalized.text, candidateCount(DEPTH));
      const hits = rerank(points, normalized.tokens, DEPTH, lexicalWeight);
      const top = hits.map((hit) => hit.path);
      outcomes[index] = {
        groups: [`lang:${testCase.lang}`, `cat:${testCase.category}`],
        rank: firstRelevantRank(top, testCase.relevant),
        case: testCase,
        top,
      };
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const metrics = aggregate(outcomes);
  const names = [...metrics.keys()];
  printTable("By language", metrics, ["all", ...names.filter((n) => n.startsWith("lang:"))]);
  printTable("By category", metrics, names.filter((n) => n.startsWith("cat:")));

  if (args.includes("--misses")) {
    console.log("\nQueries without an expected model in the top 10:");
    for (const outcome of outcomes.filter((o) => o.rank === null)) {
      console.log(`  [${outcome.case.id}] ${outcome.case.query}\n      got: ${outcome.top.slice(0, 3).join(", ") || "(nothing)"}`);
    }
  }

  const jsonPath = option(args, "--json");
  if (jsonPath) {
    const summary = Object.fromEntries(metrics);
    const detail = outcomes.map((o) => ({ id: o.case.id, rank: o.rank, top: o.top }));
    writeFileSync(jsonPath, JSON.stringify({ collection: config.collection, model: config.model, summary, detail }, null, 2) + "\n");
    console.log(`\nDetails written to ${jsonPath}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
