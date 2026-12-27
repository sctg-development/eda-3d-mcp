# Architecture

## Goal

Let a person or an AI agent find a KiCad 3D model from a loose description
("Capacitor 1206") and download the STEP file, at zero recurring cost.

## Components

```mermaid
flowchart LR
  user[Browser / Claude] -->|GET /api/search| worker[Cloudflare Worker]
  user -->|POST/DELETE /mcp| worker
  user -->|GET /models/*.step, /| assets[(Static assets)]
  worker -->|per-IP check| rl[Rate Limiting bindings]
  worker -->|RPC, one per session| do[McpSession Durable Object]
  do -->|state| sqlite[(DO SQLite storage)]
  do -->|asset lookup| assets
  worker -->|query + inference| qdrant[(Qdrant Cloud free cluster)]
  do -->|query + inference| qdrant
  cron[Cron trigger] -->|keep-alive| worker
  scripts[Offline scripts] -->|sync| assets
  scripts -->|embed + upsert| qdrant
```

- **Static assets**: the web app (`web/`, built by Vite into `dist/client`, see
  web-ui.md) and the STEP files (`public/models`, hard-linked into the same
  folder). Served by Cloudflare without running Worker code. `run_worker_first` in `wrangler.jsonc`
  routes only `/api/*` and `/mcp` to the Worker.
- **Worker** (`src/index.ts`): REST search API, MCP front door (auth, per-IP
  rate limiting, session routing), keep-alive cron.
- **Session Durable Object** (`src/session.ts`): one instance per MCP session.
  Holds the session state, the per-session tool budget and the expiry alarm.
- **Pure MCP handler** (`src/mcp.ts`): JSON-RPC logic with no I/O of its own.
  The Durable Object feeds it the state and the services; tests call it directly.
- **Qdrant Cloud**: stores one vector per model and embeds texts itself (Cloud
  Inference), so no code ever runs an ML model.
- **Scripts** (`scripts/`): offline pipeline run from a developer machine.

## Search flow

1. `normalizeQuery` (`src/shared/text.ts`) cleans the text and appends English
   KiCad vocabulary for French or shorthand words ("condensateur" -> "capacitor").
2. `searchPoints` (`src/qdrant.ts`) sends `{text, model}` to Qdrant's query
   endpoint; Qdrant embeds the query and returns nearest points.
3. `searchModels` (`src/search.ts`) fetches 3x more candidates than requested
   and **re-ranks them lexically** (`rerank` in `src/shared/ranking.ts`, shared
   with `npm run eval`): numeric tokens weigh double, so "1206" beats "0805".
4. Results are cached in the Workers Cache API for one hour (custom domain only;
   the cache is skipped silently where unavailable, for example in a Durable Object).

## MCP session lifecycle

1. `POST /mcp` with an `initialize` request and no session header: the Worker
   creates a Durable Object with `newUniqueId()`, forwards the request, and
   returns the id as the `Mcp-Session-Id` header. Ids come from the platform, so
   a client cannot invent one.
2. Every later request carries `Mcp-Session-Id`; the Worker resolves it with
   `idFromString` and calls `McpSession.call()` over RPC.
3. Unknown, expired or closed sessions get HTTP 404, which makes a compliant
   client send a fresh `initialize`.
4. `DELETE /mcp` closes the session and wipes its storage.
5. An alarm fires at creation + TTL and re-arms itself from the last activity,
   so one alarm per session is enough. Idle sessions are deleted after
   `MCP_SESSION_TTL_MINUTES` (default 24 h).

### What the session remembers

| State | Used for |
| --- | --- |
| Negotiated protocol version, client name | Response shape (`structuredContent` only from 2025-06-18), diagnostics |
| Results of the latest search | Shortlisting by rank ("add results 1 and 3") without repeating paths |
| Shortlist (max 100 models) | Building a download script for a whole bill of materials |
| Token bucket (memory only) | Per-session throttling of tool calls |

## Rate limiting (three layers)

| Layer | Mechanism | Scope | Exactness |
| --- | --- | --- | --- |
| Edge | Workers Rate Limiting bindings `RATE_LIMITER` (60 / 60 s) and `INIT_LIMITER` (10 / 60 s) | Per client IP, for `/api/search`, `/mcp`, and session creation | Counted **per Cloudflare location**, eventually consistent; an abuse brake, not a quota |
| Anonymous quota | `DailyQuota` Durable Object (SQLite table `usage(day, key, used)`), only when `MCP_AUTH_TOKEN` is set | Per hashed IP and globally, per UTC day, for callers without a valid bearer token; counts `initialize` and `tools/call` | Exact and strongly consistent; the Rate Limiting binding cannot do this because it only supports 10 s / 60 s periods |
| Session | Token bucket in the Durable Object (default burst 20, refill 20 per minute) | Per MCP session, `tools/call` only | Exact for a live session; the bucket is not persisted, which is harmless because an idle bucket is full again anyway |

Refused anonymous requests still count as Worker invocations: the quota
protects Qdrant and Durable Object usage, not the Worker request quota. Both
the edge limiter and the anonymous quota fail open: if the binding is missing or errors, requests are
allowed, because a limiter outage must not take the service down. Hitting the
per-session budget returns a normal tool result with `isError: true` and a
retry delay, so the model can wait and retry; hitting the IP limiter returns
HTTP 429 with `Retry-After`.

## Key decisions

| Decision | Why | Trade-off |
| --- | --- | --- |
| STEP files as Workers static assets, not R2 | About 14,700 files with the pictures and the lookup files, all under 25 MiB, so the 20,000 files / 25 MiB limits hold; no extra service | A new model set means a new deploy; a growing library could hit the 20,000-file cap |
| Exact lookups in 128 small static files, not in Qdrant or KV | A footprint names its model: no embedding, no write quota, and the files are deployed with the models they describe | They must be built again with each new library |
| Pictures and sizes made offline | The Worker has a few milliseconds of CPU; reading a STEP file can take seconds | More files to deploy |
| Index footprint descriptions, not just file names | Names like `C_1206_3216Metric` carry little meaning for an embedding model | Needs a `kicad-footprints` clone at build time |
| Lexical re-ranking after vector search | Embeddings are weak at distinguishing numbers (1206 vs 0805) | Small hand-tuned weight (`LEXICAL_WEIGHT`) |
| Qdrant Cloud Inference | No embedding runtime in the Worker (10 ms CPU budget) | Inference tokens are metered; depends on the model catalog of the free tier |
| Stateful MCP with one Durable Object per session | Server-side shortlist and per-session throttling; sessions survive across isolates | Every MCP call costs one Durable Object request on top of the Worker request (see operations.md) |
| Hand-rolled Streamable HTTP, no `agents` SDK | Keeps the pure handler testable and the bundle small | We implement the transport rules ourselves (see mcp-api.md) |
| No SSE stream (`GET /mcp` returns 405) | An open stream keeps the Durable Object awake and burns the free compute allowance | No server-initiated messages (none are needed today) |
| JSON-string RPC arguments and replies | Nothing non-serialisable crosses the Worker/Durable Object boundary; the Worker returns the reply body untouched | One extra JSON parse in the Worker to detect `initialize` |
| Cron keep-alive + automatic unsuspend | Free clusters get suspended when idle | Relies on the Qdrant Cloud management API (see operations.md) |

## Free-plan constraints that shape the code

- 10 ms CPU per request: no per-request catalog scans; all heavy work is offline.
- 128 MB memory: STEP files are never loaded (the size lookup cancels the response body).
- 50 subrequests per invocation: a search uses one Qdrant call (plus a few when
  waking the cluster); `manage_shortlist` caps explicit paths at 20 per call.
- Durable Objects on the Free plan must be SQLite-backed, and their daily quotas
  (requests, duration, rows written) apply; `lastSeen` is therefore persisted at
  most every 10 minutes.
