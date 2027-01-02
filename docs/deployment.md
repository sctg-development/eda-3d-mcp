# Deployment

## Prerequisites

- Node.js 20 or newer.
- A Cloudflare account (free plan) and `npx wrangler login`.
- A Qdrant Cloud free cluster with a **database API key**; note its URL.
- Shallow clones of `kicad-packages3D` and `kicad-footprints` (GitLab, `kicad/libraries`).

## First deployment

1. `npm install`
2. `cp .dev.vars.example .dev.vars` and fill `QDRANT_API_KEY` (and the optional
   wake-up credentials, see operations.md).
3. In `wrangler.jsonc` set `QDRANT_URL` (**without a port**, the default HTTPS
   port 443 is used) and `EMBEDDING_MODEL`. Copy the exact model identifier from
   the Inference section of the Qdrant Cloud console; the default
   `sentence-transformers/all-minilm-l6-v2` is an assumption to verify.
   - Multilingual E5 small: set the model identifier shown in the console,
     `EMBEDDING_QUERY_PREFIX` to `"query: "` and `EMBEDDING_DOCUMENT_PREFIX` to
     `"passage: "`. Both models produce 384-dimension vectors. On Qdrant Cloud
     Inference the prefixes made no measurable difference (same top 10 for all
     220 evaluation queries, identical scores to six decimals), so the service
     probably adds them itself; see search-quality.md.
4. Run the pipeline (see data-pipeline.md): `sync-models`, `build-catalog`, `index`.
5. Secrets:
   ```bash
   npx wrangler secret put QDRANT_API_KEY
   npx wrangler secret put QDRANT_CLOUD_API_KEY   # optional
   npx wrangler secret put QDRANT_UNSUSPEND_URL   # optional
   npx wrangler secret put MCP_AUTH_TOKEN         # optional, comma-separated list of bearer tokens
   ```
6. `npm run deploy` (builds the web app and the Worker with Vite, then runs
   `wrangler deploy`). The first deployment applies the `v1` and `v2` migrations that create
   the SQLite-backed `McpSession` and `DailyQuota` classes (required on the Free plan) and registers
   the two rate-limit bindings. If `namespace_id` 41001 or 41002 is already used
   by another Worker of your account, pick other integers first.
7. Verify:
   ```bash
   curl "https://<worker>/api/health"
   curl "https://<worker>/api/search?q=capacitor%201206&limit=3"
   # MCP handshake: the response carries an Mcp-Session-Id header
   curl -i -X POST "https://<worker>/mcp" -H 'content-type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
   ```

## Local development

`npm run dev` starts Vite with the Worker running in workerd, serves the web app and
`public/` on localhost, and reads `.dev.vars` (see web-ui.md).
Durable Objects and the rate-limit bindings are simulated locally. The search
still talks to the real Qdrant cluster, so inference tokens are consumed.

In this mode the Worker does not see the files of `public/`: `get_3d_model` and `match_footprints` find nothing, although the
browser gets the same files. To try them, build first: `npm run build`, then `npm run preview`.

## Releasing a new library version

Follow the "When to re-run" table in data-pipeline.md. Deploy last, so the Worker
never serves an index that lags behind the files (or the opposite).

## Custom domain (optional)

Attach one in the Cloudflare dashboard. It enables the Cache API used by
`cachedSearchModels`, which reduces Qdrant inference usage; set `PUBLIC_BASE_URL`
if links must use the custom domain.

## Preview of a branch

When its repository is connected to Cloudflare, each branch other than `main` gets an address of its own (`wrangler preview`). It is made from the block `previews` of
`wrangler.jsonc`, which inherits nothing from the production. The pages and the models work there. The search does not: a preview is
public, so it receives neither the address nor the key of Qdrant. Test the search with `npm run dev`.
