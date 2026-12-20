# Search quality dataset

`test/fixtures/search-queries.json` is a labelled set of 220 realistic queries
used to measure how well the search finds the right 3D model. It exists to
compare embedding models, tune `LEXICAL_WEIGHT` or the synonym tables in
`src/shared/text.ts`, and catch regressions, with numbers instead of impressions.

## Content

| Language | Queries |
| --- | --- |
| English (`en`) | 100 |
| French (`fr`) | 100 |
| Spanish (`es`) | 10 |
| Italian (`it`) | 10 |

Each case is an object:

```json
{
  "id": "fr-007",
  "lang": "fr",
  "category": "passive",
  "query": "résistance 1206",
  "relevant": ["Resistor_SMD.3dshapes/R_1206_3216Metric.step"]
}
```

- `relevant` lists every model that is an acceptable answer, as paths relative to
  `public/models` (the same value as `CatalogEntry.path`). A query counts as
  found when at least one of them is in the top-k results. Specific queries
  ("1206 resistor") have one or a few expected models; family queries
  ("Coilcraft SMD power inductor") list the whole family.
- `category` is one of `passive`, `timing`, `semi`, `package`, `connector`,
  `switch`, `module`, `misc`, to compare quality by kind of part.
- The wording imitates what a designer or an LLM agent types: bare package names,
  shorthand ("1206 smd cap"), a brand plus a part family, French typography
  ("6,3x5,4", "Würth"). French and English share most topics but not all, and the
  phrasing is not a word-for-word translation, so the two sets are not
  interchangeable. The Spanish and Italian sets are small smoke tests of
  languages the synonym tables do not cover.
- The wording deliberately does not follow `QUERY_SYNONYMS`: a query that
  exposes a missing synonym (for example "bornier") is a useful failure.

## Maintenance

`test/queries.test.ts` checks the counts, the uniqueness of ids and queries and
the format of paths. When `public/models` is present, it also checks that every
expected model still exists. After a new KiCad release (`sync-models --clean`),
run `npm test`: a failure lists the renamed or removed models, and the matching
`relevant` entries must be fixed by hand.

When adding a query, add it with at least one expected model and keep the
per-language counts in the test in step with the data.

## Running the evaluation: `npm run eval`

`scripts/eval-search.ts` sends every query to the live Qdrant index and reports,
per language and per category:

- `hit@1`, `hit@5`, `hit@10`: share of queries with at least one expected model
  in the top 1, 5 or 10 results;
- `MRR`: mean of 1 / rank of the first expected model (0 on a miss within the
  top 10).

It runs the Worker's own pipeline: `normalizeQuery`, a vector query, then
`rerank` from `src/shared/ranking.ts` (extracted from `search.ts` so that the
script and the Worker cannot diverge). Settings come from `wrangler.jsonc` and
`.dev.vars`, like the indexing script. A full run costs one embedding per query
(220 inference tokens).

| Option | Effect |
| --- | --- |
| `--lang fr` | Only one language (`en`, `fr`, `es`, `it`) |
| `--no-rerank` | Vector order only, to measure what the lexical boost adds |
| `--misses` | Lists the queries with no expected model in the top 10 |
| `--json FILE` | Writes the summary and the top 10 of every query |
| `--collection NAME`, `--model ID`, `--query-prefix TEXT` | Override the configured values, to compare two indexes |
| `--concurrency N` | Parallel requests (default 4) |

To compare two embedding models, index each one into its own collection
(`QDRANT_COLLECTION=... npm run index -- --recreate`, with the matching model and
`EMBEDDING_DOCUMENT_PREFIX`), then run the evaluation once per collection. The
query prefix must be the one the Worker uses, otherwise the numbers do not
describe production.

### Baseline

multilingual-e5-small, 384 dimensions, no query or document prefix, 220 queries:

| | hit@1 | hit@5 | hit@10 | MRR |
| --- | --- | --- | --- | --- |
| English (100) | 83.0% | 92.0% | 96.0% | 0.876 |
| French (100) | 70.0% | 79.0% | 84.0% | 0.749 |
| All (220) | 75.0% | 84.1% | 89.1% | 0.799 |
| All, vector order only | 67.3% | 79.5% | 85.9% | 0.731 |

Adding `query: ` / `passage: ` (and re-indexing with `--recreate`) changed nothing:
the top 10 of all 220 queries is identical, and the raw score of a query is the
same to six decimals with and without `query: `. Qdrant Cloud Inference appears
to handle the E5 prefixes itself, so the gap between French and English is not a
prefix problem.

The 10 Spanish and 10 Italian queries are too few for a stable percentage: read
them as a smoke test, not as a measurement.
