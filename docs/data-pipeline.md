# Data pipeline

All steps run offline on a developer machine, in this order.

## 1. `npm run sync-models -- <kicad-packages3D>`

Copies every `*.step` of every `*.3dshapes` folder to `public/models/` and the
upstream `LICENSE.md` next to them. It warns about files over 25 MiB (skipped:
the static-asset hard limit) and about more than 20,000 files (the Free-plan cap).
`--clean` first removes the previously copied library folders, except
`SCTG_Custom.3dshapes`: our own models exist nowhere else.

## 2. `npm run build-catalog -- --footprints <kicad-footprints>`

Produces `data/catalog.json` (array of `CatalogEntry`, see `src/shared/types.ts`).

For each `*.pretty/*.kicad_mod`, `parseFootprint` extracts the description, the
tags and the `(model ...)` references. A model reference such as
`${KICAD9_3DMODEL_DIR}/Capacitor_SMD.3dshapes/C_1206_3216Metric.wrl` is reduced
to `Capacitor_SMD.3dshapes/C_1206_3216Metric.step`, so WRL or STEP references
both match the STEP file on disk. Several footprints may share one model: their
descriptions are joined with ` | ` (capped at 400 characters) and tags are merged.

Our own models have no KiCad footprint. Their description, tags and matching
footprint names are written by hand in `data/custom-models.json`.

Models without any footprint keep an empty description and are indexed by name
only; the script prints how many.

### Adding a model of our own

1. Copy the STEP file to `public/models/SCTG_Custom.3dshapes/`. Its origin must be the
   origin of the footprint, with z = 0 on the board surface.
2. Name it after the part. Add `_Envelope` when it only shows the outside volume.
3. Add its entry to `data/custom-models.json`, and say there what is not exact.
4. Run steps 2 and 3 of this page, then `npm run deploy`.

## 3. `npm run index`

Builds one document per entry with `buildDocumentText` and upserts it into
Qdrant with `vector: {text, model}`, which makes the cluster embed it.

- The collection is created on first run (`EMBEDDING_DIMENSIONS`, cosine distance).
- Point ids are UUIDs derived from the model path: re-running is idempotent.
- Batches of 48 documents, with exponential backoff on 429 and 5xx.
- `--dry-run` prints sample documents without network access; `--limit N` indexes
  a subset; `--recreate` drops and rebuilds the collection (needed when the
  embedding model or its dimensions change).

### Document format

`buildDocumentText` writes, most discriminating words first (long texts are truncated):

```
Capacitor SMD. C 1206 3216 Metric. capacitor. imperial 1206 metric 3216. <footprint description>. <tags>
```

The same expansion rules are applied to queries (`normalizeQuery`); they live in
one module so that both sides can never diverge.

## All steps at once

`npm run full-deploy` runs steps 2 and 3 (with `--recreate`), then deploys.

- It reads the footprints from the default macOS install of KiCad. On another
  system, run the steps one by one with your own `--footprints` path: without it,
  the catalog loses the KiCad descriptions and the index is built from names only.
- `--recreate` removes points left by an older id scheme, which would show up as
  duplicate results. The price: search is down or incomplete until indexing ends,
  and every document is embedded again.

## Measuring the result

`npm run eval` scores the index on the labelled query set; see
[search-quality.md](search-quality.md). Run it after every change that requires
re-indexing.

## Configuration source

The scripts read non-secret settings from `wrangler.jsonc` (`vars`) and secrets
from `.dev.vars` or the environment, so the indexed model is always the model
the Worker queries with.

## When to re-run

| Change | Action |
| --- | --- |
| New KiCad library release | `sync-models --clean`, `build-catalog`, `index`, `deploy` |
| New model of our own | `build-catalog`, `index`, `deploy` |
| Edit of `src/shared/text.ts` expansion rules | `index` (and `--recreate` if the model changed) |
| Different embedding model | Update `wrangler.jsonc`, then `index --recreate`, then `deploy` |
