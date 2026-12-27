# REST API and MCP reference

Base URL: the Worker origin, for example `https://eda-3d-mcp.<subdomain>.workers.dev`.

## REST

### `GET /api/search?q=<text>&limit=<1..20>`

`q` is required (max 200 characters); `limit` defaults to 8. `maxLength`, `maxWidth` and `maxHeight` are optional
limits in millimetres: a model whose size is unknown never passes them.

```json
{
  "query": "capacitor 1206",
  "count": 1,
  "results": [{
    "path": "Capacitor_SMD.3dshapes/C_1206_3216Metric.step",
    "library": "Capacitor_SMD",
    "name": "C_1206_3216Metric",
    "description": "Capacitor SMD 1206 (3216 Metric) ...",
    "tags": ["capacitor"],
    "sizeBytes": 20480,
    "size": {"length": 3.2, "width": 1.6, "height": 1.25, "bottom": 0, "originOffset": [0, 0]},
    "origin": {"author": "kicad", "license": "CC-BY-SA-4.0 with the KiCad library exception"},
    "score": 0.93,
    "url": "https://.../models/Capacitor_SMD.3dshapes/C_1206_3216Metric.step",
    "previewUrl": "https://.../previews/Capacitor_SMD.3dshapes/C_1206_3216Metric.webp"
  }]
}
```

`size` is in millimetres. `length` is the longest horizontal side; `height` is the highest point above the board and
`bottom` the lowest one, negative when legs go through. `originOffset` is the position of the origin of the file
from the middle of the outside box: `[0, 0]` for a centred part, something else when the origin is on pin 1.
`incomplete` appears when some faces could not be measured.

`origin.author` is `kicad` or `sctg`. `fidelity` (`detailed`, `simplified`, `envelope`) and `source` are given for our own
models, when they are known. `size`, `origin` and `previewUrl` are missing until the index is built again.

`score` is the vector similarity plus a lexical boost of up to 0.25; it is only
meaningful for ordering results of one query.

Errors: `400` bad parameters; `429` rate limit exceeded (`Retry-After: 60`); `503` with `Retry-After: 30` when the search
backend does not answer (suspended cluster); `500` otherwise. Bodies are
`{"error": "..."}`.

### `GET /models/<Library>.3dshapes/<File>.step`

Static download (served by Cloudflare, not counted as Worker invocation).
CORS is open; `Content-Disposition: attachment`.

### `GET /previews/<Library>.3dshapes/<File>.webp`

Static picture of a model, 240 x 180 pixels, drawn offline. No Worker invocation.

### `GET /api/health`

Returns `{"status":"ok"}` without touching Qdrant.

## MCP

Endpoint: `/mcp`, Streamable HTTP transport with **server-side sessions** (one
Durable Object per session), JSON responses only.

| Method | Behaviour |
| --- | --- |
| `POST` without `Mcp-Session-Id` | Must be an `initialize` request. Creates the session; the id comes back in the `Mcp-Session-Id` response header. |
| `POST` with `Mcp-Session-Id` | Routed to the session. Notifications and client responses get `202 Accepted`. |
| `DELETE` with `Mcp-Session-Id` | Closes the session and deletes its data (`204`). |
| `GET` | `405`: no server-initiated SSE stream. |

Status codes: `400` missing session header, malformed JSON, unsupported
`MCP-Protocol-Version`, or `initialize` inside a batch; `401` unknown bearer token;
`404` unknown, expired or closed session (the client must send a new
`initialize`); `413` body over 64 KiB; `429` rate limit or anonymous daily quota (with `Retry-After`).
Error bodies are JSON-RPC errors with `id: null`.

### Authentication and anonymous quota

`MCP_AUTH_TOKEN` is a secret holding one or more bearer tokens separated by
commas (`tokenA,tokenB`; blanks around entries are ignored).

| Caller | Result |
| --- | --- |
| No token configured on the server | Everyone is treated as authenticated; no daily quota |
| `Authorization: Bearer <token>` matching one of the tokens | Authenticated, no daily quota |
| No `Authorization` header | Anonymous: limited to `MCP_ANON_DAILY_LIMIT` billable messages per IP address and UTC day (default 100), and `MCP_ANON_GLOBAL_DAILY_LIMIT` for all anonymous callers together (default 1000); then `429` with `Retry-After` until 00:00 UTC |
| `Authorization` header matching no token | `401` (deliberately not downgraded to anonymous, so a client typo is visible) |

Billable messages are `initialize` and `tools/call`; `tools/list`, `ping` and
notifications are free. Counters are exact (a SQLite Durable Object, see
architecture.md). Protocol versions: 2025-06-18, 2025-03-26,
2024-11-05 (the client's version is echoed when supported and remembered for the session).

Sessions are deleted after `MCP_SESSION_TTL_MINUTES` of inactivity (default
1440). Tool calls are limited per session (see "Rate limiting" below).

### Tool `search_3d_models`

| Argument | Type | Notes |
| --- | --- | --- |
| `query` | string | Required, max 200 characters. English or French. |
| `limit` | integer | 1..20, default 5. |
| `max_length`, `max_width`, `max_height` | number | Optional limits in millimetres. |

Returns a numbered text list plus `structuredContent.results` (same objects as
the REST API; only for clients that negotiated 2025-06-18 or later). **The
numbering is remembered by the session** so that `manage_shortlist` can refer to it.

### Tool `get_3d_model`

| Argument | Type | Notes |
| --- | --- | --- |
| `path` | string | `<Library>.3dshapes/<File>.step`, as returned by the search. |
| `picture` | boolean | Default true: joins a small WebP picture to the answer. |

Returns the dimensions, the origin, the download URL and a `curl` command. Invalid or
traversal-looking paths are rejected before any lookup.

### Tool `match_footprints`

Finds the exact models of one footprint or of a whole board. It reads small static files and needs no embedding.

| Argument | Type | Notes |
| --- | --- | --- |
| `footprints` | string[] | 1..200 names as in a `.kicad_pcb` file, `Library:Name` or `Name`. Repeated names are answered once. |
| `suggest` | boolean | Default true: near models for the first 10 footprints without an exact one. |
| `add_to_shortlist` | boolean | Default false: keeps the models found, for `download_script`. |

| Status | Meaning |
| --- | --- |
| `found` | The model exists. Its shift, rotation and scale in the footprint are given when they are not neutral. |
| `missing_model` | KiCad knows the footprint and names a model that nobody drew: about half of the footprints of KiCad 10. |
| `no_model` | The footprint has none on purpose, such as a mounting hole. |
| `unknown` | Not a footprint of the KiCad libraries. |

A name that exists in several libraries follows the library asked for. When this library is not one of them, the
first one is used and named in the answer: people copy KiCad footprints into the library of their project.

**Suggestions** come from the vector search, then `src/shared/similarity.ts` compares the number of contacts, the pitch, the
body and the orientation written in both names. What differs is listed in `differences`. An empty list is not a proof: a name does
not say everything, so compare the dimensions with the data sheet.

### Tool `manage_shortlist`

A per-session list of chosen models (maximum 100).

| `action` | Arguments | Effect |
| --- | --- | --- |
| `add` | `results` (1-based ranks from the latest search) and/or `paths` (max 20 each) | Adds models. Explicit paths are checked against the asset store; duplicates are ignored; problems are listed in the answer. |
| `remove` | `paths` | Removes models. |
| `list` | none | Shows the shortlist and the known total size. |
| `clear` | none | Empties the shortlist. |
| `download_script` | `directory` (optional, default `3dmodels`) | Returns a POSIX shell script with one `curl -fL --create-dirs -o '<dir>/<path>' '<url>'` per model, so the KiCad folder layout is preserved. The directory must be a simple relative name (no `..`, no leading `-`). |

### Rate limiting

- **Per IP**: `/api/search` and `/mcp` share 60 requests per 60 s; creating
  sessions is limited to 10 per 60 s. Exceeding returns HTTP `429` with
  `Retry-After: 60`. Counters are per Cloudflare location (see architecture.md).
- **Per session**: `tools/call` consumes one token from a bucket
  (default burst 20, refill 20 per minute; `MCP_SESSION_BURST`,
  `MCP_SESSION_RATE_PER_MINUTE`). When empty, the tool returns `isError: true`
  with the number of seconds to wait. `initialize`, `ping` and `tools/list` are free.

### Error model

Invalid arguments, throttling and backend failures are returned as a normal tool
result with `isError: true` so the model can read the message. Protocol problems
use JSON-RPC errors (`-32600`, `-32601`, `-32602`, `-32603`, `-32700`). Only
`PublicError` messages reach clients; other exceptions are logged and replaced
by a generic text.

### Client setup

```bash
# Claude Code
claude mcp add --transport http kicad-3d https://<worker>/mcp
# With a bearer token
claude mcp add --transport http kicad-3d https://<worker>/mcp --header "Authorization: Bearer <token>"
```

The MCP server returns **links and scripts**, it does not write files on your
disk. In Claude Code the agent can run the script from `download_script` to save
the STEP files into the project. A local stdio companion that downloads into the
project folder is a possible future extension.
