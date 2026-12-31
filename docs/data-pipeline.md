# Data pipeline

All steps run offline on a developer machine, in this order.

## 1. `npm run sync-models -- <kicad-packages3D>`

Copies every `*.step` of every `*.3dshapes` folder to `public/models/` and the
upstream `LICENSE.md` next to them. It warns about files over 25 MiB (skipped:
the static-asset hard limit) and about more than 20,000 files (the Free-plan cap).
`--clean` first removes the previously copied library folders, except
`SCTG_Custom.3dshapes`: our own models exist nowhere else.

## 2. `npm run build-geometry`

Reads every STEP file with the engine of the viewer. Writes its outside box in `data/model-geometry.json` and its
picture in `public/previews/`. Everything heavy happens here, so the Worker never reads a STEP file.

- A file is read again only when its content changed (`--force` for all of them). The first run takes several minutes, the
  next ones a few seconds. `--jobs N` sets the number of processes.
- The pictures are drawn without a graphics card, by `scripts/lib/render.ts`: the same file always gives the same bytes.
- They are lossless WebP. Mean size measured on 147 pictures: 1.6 KB, against 2.0 KB for PNG, 1.7 KB for AVIF (quality 60) and
  1.9 KB for lossy WebP (quality 80): flat colours and sharp edges suit the lossless mode. MCP clients read WebP, not always AVIF.
- The box comes from the triangles: a curved side may be a few micrometres short.
- One picture per model brings the deployment close to 15,000 files; the Free plan accepts 20,000.

## 3. `npm run build-catalog -- --footprints <kicad-footprints>`

Produces `data/catalog.json` (array of `CatalogEntry`, see `src/shared/types.ts`).

For each `*.pretty/*.kicad_mod`, `parseFootprint` extracts the description, the
tags and the `(model ...)` references. A model reference such as
`${KICAD9_3DMODEL_DIR}/Capacitor_SMD.3dshapes/C_1206_3216Metric.wrl` is reduced
to `Capacitor_SMD.3dshapes/C_1206_3216Metric.step`, so WRL or STEP references
both match the STEP file on disk. Several footprints may share one model: their
descriptions are joined with ` | ` (capped at 400 characters) and tags are merged.

Our own models have no KiCad footprint. Their description, tags and matching
footprint names are written by hand in `data/custom-models.json`.

It also writes `public/library/`: the footprints and the models, spread over 2 x 64 small files that the Worker reads for its exact
lookups (`src/shared/shards.ts`). A footprint whose model does not exist is kept, with a null path. One of our models may
fill this gap: name the footprint in its entry, only when it fits without any shift or rotation.

Models without any footprint keep an empty description and are indexed by name
only; the script prints how many.

### Adding a model of our own

1. Copy the STEP file to `public/models/SCTG_Custom.3dshapes/`, or draw it with the script below. Its origin must be the
   origin of the footprint, with z = 0 on the board surface.
2. Name it after the part. Add `_Envelope` when it only shows the outside volume.
3. Add its entry to `data/custom-models.json`, and say there what is not exact. `source` says what it was drawn from, and `fidelity` is
   `detailed`, `simplified` or `envelope`; leave out what you do not know. Without an entry, step 3 stops: `data/catalog.json` is
   written again each time, so a description typed there would be lost.
4. Run steps 2, 3 and 4 of this page, then `npm run deploy`.

### Drawing a model from a data sheet

`scripts/draw-custom-models.py` draws fourteen of our models with FreeCAD (tested with version 26, not an npm dependency). Its first
lines give the command. Do not correct these STEP files by hand: change the script and run it again.

- One function per part. Each number says where it comes from: the data sheet (`sheet`), a measure on its drawing (`scaled`) or a
  picture (`photo`). Only the first kind is exact.
- Look at the side from which the maker draws the legs, and at the direction of each pitch. Put the model on its footprint in KiCad
  and look from below: every leg must be in its hole. A drawing that is only read, and not tried, hides an exchange of two axes.
- Long legs are cut at 3 mm under the surface of the board, as after soldering.
- A module that stands on spacers has its origin in the middle of its mounting holes, on the back of its own board. Its description
  says so, because the user must raise it by the height of the spacers.
- A holder and what it holds are two models, such as a battery holder and its cell: a board is delivered without the cell. The
  description of the second one says by how much to raise it.
- Printed texts are flat faces without thickness: as solids they would make most of the file.
- A 3D model published by the maker may be measured, never copied: its licence is not ours.
- The data sheets and the photos belong to their makers: give their reference, do not add them to this repository.

## 4. `npm run index`

Builds one document per entry with `buildDocumentText` and upserts it into
Qdrant with `vector: {text, model}`, which makes the cluster embed it.

- The collection is created on first run (`EMBEDDING_DIMENSIONS`, cosine distance).
- Point ids are UUIDs derived from the model path: re-running is idempotent.
- Batches of 48 documents, with exponential backoff on 429 and 5xx.
- The sizes are declared as numeric fields, for the size limits of the search.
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

`npm run full-deploy` runs steps 2 to 4 (with `--recreate`), then deploys.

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
| New KiCad library release | `sync-models --clean`, `build-geometry`, `build-catalog`, `index`, `deploy` |
| New model of our own | `build-geometry`, `build-catalog`, `index`, `deploy` |
| Edit of `src/shared/text.ts` expansion rules | `index` (and `--recreate` if the model changed) |
| Different embedding model | Update `wrangler.jsonc`, then `index --recreate`, then `deploy` |
