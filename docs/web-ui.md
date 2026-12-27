# Web UI

A single-page app, built with Vite and served by the Worker as static assets. It
searches the catalog, previews the selected STEP model in 3D (in colour) and
shows the one-line command that installs the MCP server.

## Stack

| Piece | Choice | Why |
| --- | --- | --- |
| Build | Vite 8 + `@cloudflare/vite-plugin` 1.x | One `vite` command runs the SPA and the Worker (in workerd) in development, and builds both for production |
| UI | React 19 + HeroUI 3 + Tailwind CSS 4 | HeroUI 3 is built on React Aria: keyboard-navigable listbox, tooltips, toasts, with no provider |
| 3D | Three.js, on-demand rendering | Only draws when the camera moves; an idle tab costs nothing |
| STEP | `web/step-viewer/engine/`, our own parser and tessellator | See [step-engine.md](step-engine.md) |

The plugin 1.x line is used on purpose: it reads `wrangler.jsonc`, which stays the
single source of truth (the scripts and `wrangler deploy` read it too). The 2.x line
requires a `cloudflare.config.ts` and would duplicate that configuration.

## Layout

```
index.html              Vite entry (repository root)
web/main.tsx, App.tsx   Root, search state, URL state
web/components/         Box, Prompt, Results, ViewerPanel, ViewerCanvas, McpHint...
web/lib/                API client (api.ts), formatting helpers
web/viewer/             Three.js scene, STEP worker + client, loading hook
web/step-viewer/engine/               STEP engine (DOM-free, shared with the tests)
web/index.css           Tailwind + HeroUI import and the theme tokens
vite.config.ts          Plugins; vite/link-public.ts exposes public/ without copying it
vitest.config.ts        Test config without the Cloudflare plugin
```

## Visual identity

The look follows the dark text UI of Claude Code: near-black background, one
monospace font, one warm accent (`#d77757`), thin rounded grey frames whose title
sits in the top border (`Box`), dim secondary text, and glyphs instead of icons
(`>` prompt, `⏺` action, `⎿` result, `❯` selection, animated `✻` spinner). The
palette is set by overriding HeroUI tokens in `@layer theme` (`web/index.css`);
components themselves are stock HeroUI. The app is dark only (`class="dark"` on
`<html>`).

## Behaviour

- **Search**: the prompt submits on Enter (never while typing: each search costs a
  Qdrant embedding). The first hit opens in the viewer. `↓` moves into the list,
  `Enter` or a click opens a model, `/` focuses the prompt from anywhere.
- **URL state**: `?q=<query>&m=<Library.3dshapes/File.step>` mirrors the search and
  the open model, so both can be shared. A model path from the URL is validated
  with `isValidModelPath` before it is fetched.
- **Viewer**: orbit, pan and zoom with the mouse; shaded or wireframe; crease edges;
  ground grid; iso/top/front/right views. The scene is Z-up, like KiCad. A status
  line gives size, solids, faces, triangles, bounding box and load time; a legend
  lists the colours found in the file, and a warning names any face that could not
  be drawn.
- **Local files**: a `.step` file can be dropped on the viewer or opened with
  "open file…". It is parsed in the browser and never uploaded.
- **Loading**: the file is downloaded, then parsed and tessellated in a Web Worker
  (`web/viewer/step.worker.ts`) so the page stays responsive. Choosing another
  model aborts the download and terminates the worker.

## Build and deployment

`npm run build` writes `dist/client` (the SPA) and `dist/kicad_3d_mcp` (the Worker
and a generated `wrangler.json`). `public/` is **not copied**: it holds the 3.8 GB
model library, so `vite/link-public.ts` hard-links its files into `dist/client`
(a copy is made only across file systems). Deleting `dist/` removes the links,
never the models. `npm run deploy` builds, then runs `wrangler deploy`, which
follows `.wrangler/deploy/config.json` to the generated config.

`wrangler.jsonc` has no `assets.directory`: the plugin points it at `dist/client`.
`run_worker_first` still routes only `/api/*` and `/mcp` to the Worker, so the page
and the STEP files do not count against the Worker request quota.

## Development

`npm run dev` starts Vite with the Worker in workerd. Vite serves `public/` (and
so `/models/...`) straight from disk; `/api/*` and `/mcp` reach the Worker, which
reads `.dev.vars`. Searches use the real Qdrant cluster and consume inference tokens.

## Limits

- The legend shows colour values, not material names: STEP files do not name them.
- The Free plan allows 20,000 static files per Worker version; the library uses about 14,700, pictures included.
- `web/step-viewer/engine` runs only the geometry listed in [step-engine.md](step-engine.md);
  anything else is skipped and reported in the status line.
