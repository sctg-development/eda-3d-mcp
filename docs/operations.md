# Operations on free tiers

## Limits that matter (verify current values on the providers' pages)

| Limit | Value | Source / note |
| --- | --- | --- |
| Workers Free requests | 100,000 per day | Cloudflare Workers limits. Static asset hits do not invoke the Worker thanks to `run_worker_first`. |
| Worker CPU time | 10 ms per request | Waiting on Qdrant does not count as CPU. |
| Static assets | 20,000 files per version, 25 MiB per file | Current library: 7273 models (7258 from KiCad, 15 of our own), as many pictures and 128 lookup files: about 14,700. None above 25 MiB. |
| Subrequests | 50 per invocation | A search uses 1 (up to ~7 when waking the cluster). |
| Durable Objects Free requests | 100,000 per day | Includes RPC calls and alarm invocations. **Each MCP call uses one**, in addition to its Worker request. |
| Durable Objects Free duration | 13,000 GB-s per day | A session object is active only while handling a call (no SSE, no WebSocket). A long cluster wake-up holds the object for up to ~25 s. |
| Durable Objects Free storage | 100,000 rows written per day, 5 million rows read per day, 5 GB total | Each session writes its state on creation and on shortlist or search changes; `lastSeen` at most every 10 minutes. |
| Qdrant free cluster | Small RAM/disk, suspended when idle, inference token quota | Check the console for the exact quota. |

On the Free plan, exceeding a Durable Objects daily limit makes further
operations of that type **fail with an error until 00:00 UTC**. The MCP endpoint
would then return errors while `/api/search` and the static files keep working.
A realistic budget is therefore about 100,000 MCP calls per day in total, minus
session creations and the keep-alive alarms.

## Rate limiting

Two layers, described in architecture.md. Operational notes:

- The Rate Limiting bindings are defined in `wrangler.jsonc` (`ratelimits`).
  `period` can only be 10 or 60 seconds. `namespace_id` is an integer that must
  be unique in your Cloudflare account; change it if it collides with another
  Worker's. Bindings that share a `namespace_id` share their counters.
- Counters are **per Cloudflare location**, so a client spread over several
  locations can exceed the nominal rate; treat the limit as an abuse brake.
- The limiter keys on `CF-Connecting-IP`. Users behind one shared address (an
  office, a mobile carrier) share one allowance; raise `limit` if that hurts.
- Tune the per-session budget with `MCP_SESSION_BURST` and
  `MCP_SESSION_RATE_PER_MINUTE`. For a hard global ceiling or a bot challenge,
  add a Cloudflare dashboard rate-limiting rule or WAF rule in front of the Worker.
- To observe throttling, run `npx wrangler tail`: 429s on `/mcp` and `/api/*`
  appear in the logs, and tool-level throttling shows as `isError` results.

## Sessions

- Idle sessions are deleted after `MCP_SESSION_TTL_MINUTES` (default 1440). A
  client holding an expired id gets HTTP 404 and starts a new session
  automatically; the shortlist of the old session is gone.
- Changing the Durable Object class name or removing the class requires a new
  migration entry in `wrangler.jsonc`; never edit an applied migration tag.
- To purge all sessions, delete the class through a migration (`deleted_classes`)
  or wait for the TTL.

## Qdrant cluster suspension

Free clusters are suspended after a period of inactivity (and eventually
removed if left suspended; check the current policy). Two mechanisms protect the service:

1. **Keep-alive cron** (`triggers.crons` in `wrangler.jsonc`, every 3 days) calls
   `points/count`, which needs no inference tokens. Assumption: any API request
   counts as activity.
2. **Automatic resume.** When a search fails with a network error, a timeout or
   HTTP 502/503/504 and both `QDRANT_UNSUSPEND_URL` and `QDRANT_CLOUD_API_KEY`
   are set, the Worker calls the unsuspend URL (`POST`, header
   `Authorization: apikey <management key>`; verify the scheme in the Qdrant
   Cloud API reference) and polls for about 25 seconds. If the cluster is still
   not serving, clients receive `503` + `Retry-After: 30`.

Manual resume:

```bash
curl -X POST -H "Authorization: apikey $QDRANT_CLOUD_API_KEY" "$QDRANT_UNSUSPEND_URL"
```

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Search returns 503 | Cluster suspended or unreachable | Wait and retry; run the manual resume; check the secrets |
| Search returns 500 and logs show `Qdrant query failed with HTTP 4xx` | Wrong API key, collection name or model identifier | `npx wrangler tail`; compare with `wrangler.jsonc` |
| Results look unrelated | Index built with another model or stale text rules | `npm run index -- --recreate` |
| `index` fails on upsert with HTTP 422 | Unknown model identifier or wrong `EMBEDDING_DIMENSIONS` | Copy the identifier from the console; recreate the collection |
| Wrong size ranking (0805 above 1206) | Lexical boost too weak | Tune `LEXICAL_WEIGHT` in `src/search.ts`; add a unit test |
| Deploy rejects the asset upload | More than 20,000 files or a file over 25 MiB | See `sync-models` warnings |
| MCP returns 404 on every call after `initialize` | Client does not send `Mcp-Session-Id` back, or the session expired | Check the client sends the header; re-initialise |
| MCP calls fail with a Durable Objects error | Free daily quota exhausted | Wait for 00:00 UTC, reduce usage, or move to the Paid plan |
| Frequent 429 from one office | Shared IP hits the per-IP limit | Raise `RATE_LIMITER.limit` in `wrangler.jsonc` |

## Logs

`npx wrangler tail` streams Worker logs. Internal errors are logged with the
cause; clients only see generic messages.
