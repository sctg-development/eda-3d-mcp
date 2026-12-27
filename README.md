# eda-3d-mcp

Search and download the official **KiCad 3D model library** (STEP files) with plain
words, from a web page, a REST API, or an **MCP server** usable from Claude.

```
"Capacitor 1206"  ->  Capacitor_SMD.3dshapes/C_1206_3216Metric.step
```

Everything runs on **free tiers**:

| Piece | Service |
| --- | --- |
| STEP files + web page | Cloudflare Workers static assets |
| REST API + MCP endpoint | Cloudflare Worker (TypeScript) |
| MCP session state (shortlist, throttling) | One SQLite-backed Durable Object per session |
| Abuse protection | Workers Rate Limiting bindings (per IP) + per-session token bucket |
| Semantic index and embeddings | Qdrant Cloud free cluster (Cloud Inference) |

## Quick start

```bash
npm install
cp .dev.vars.example .dev.vars          # then fill in your Qdrant API key
# edit wrangler.jsonc: QDRANT_URL and EMBEDDING_MODEL

# 1. Get the upstream data (shallow clones are enough)
git clone --depth 1 https://gitlab.com/kicad/libraries/kicad-packages3D.git ../kicad-packages3D
git clone --depth 1 https://gitlab.com/kicad/libraries/kicad-footprints.git ../kicad-footprints

# 2. Build the site content and the search index
npm run sync-models -- ../kicad-packages3D --clean
npm run build-geometry                 # sizes and pictures; several minutes the first time
npm run build-catalog -- --footprints ../kicad-footprints
npm run index -- --limit 20            # smoke test, then run without --limit
npm run index

# 3. Deploy
npx wrangler secret put QDRANT_API_KEY
npm run deploy
```

The MCP endpoint is **stateful**: after `initialize` the client keeps an
`Mcp-Session-Id`, and the server remembers the latest search results and a
shortlist of models (tool `manage_shortlist`), which can be turned into a
download script.

Then, from Claude Code:

```bash
claude mcp add --transport http kicad-3d https://<your-worker>.workers.dev/mcp
```

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the web app and the Worker locally (Vite + workerd) |
| `npm run build` | Build the web app and the Worker into `dist/` |
| `npm run deploy` | Build, then deploy to Cloudflare |
| `npm test` | Unit tests (Vitest) |
| `npm run typecheck` | Type-check the Worker, the scripts and the web app |
| `npm run sync-models -- <dir>` | Copy STEP files into `public/models` |
| `npm run build-geometry` | Measure the STEP files and draw their pictures (only those that changed) |
| `npm run build-catalog -- --footprints <dir>` | Build `data/catalog.json` and the files of the exact lookups |
| `npm run index` | Embed and upload the catalog to Qdrant |
| `npm run eval` | Score the search on the labelled query set (see `docs/search-quality.md`) |

## Documentation

The design manual lives in [`docs/`](docs/README.md): architecture, data pipeline,
MCP/API reference, deployment, operations on free tiers, and licensing.

## License notes

The STEP files of `public/models/` do not follow the license of the code.
They are licensed CC-BY-SA 4.0 with an exception for designs; see
[`docs/licensing.md`](docs/licensing.md). Choose and add a license for the code
of this repository before publishing it.
