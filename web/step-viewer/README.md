# step-viewer

A self-contained React 19 component that shows a STEP file in 3D, in colour. It
was written for the KiCad 3D library (7,258 files) but is not tied to this
project: copy this folder and you have the viewer.

- Depends only on `react` (19+) and `three`. No UI library, no CSS framework, no
  global stylesheet, no provider.
- Parses and tessellates in a Web Worker, so the page stays responsive.
- Reads colours per face, assemblies, and the usual CAD surfaces (see
  `engine/README` in the project docs, `docs/step-engine.md`).
- Renders on demand: an idle viewer uses no GPU.

## Use

```tsx
import { StepViewer } from "./step-viewer";

export function Preview() {
  return (
    <div style={{ height: 420 }}>
      <StepViewer src="/models/Capacitor_SMD.3dshapes/C_0603_1608Metric.step" />
    </div>
  );
}
```

The viewer fills its parent: give the parent a height.

### Props

| Prop | Type | Default | Meaning |
| --- | --- | --- | --- |
| `src` | `string` | | URL of a `.step` file (same origin, or CORS enabled) |
| `file` | `Blob` | | Local file; wins over `src` |
| `text` | `string` | | STEP text; wins over `file` and `src` |
| `mode` | `"shaded" \| "wireframe"` | `"shaded"` | Surface display |
| `edges` | `boolean` | `false` | Crease edges over the surfaces |
| `grid` | `boolean` | `true` | Ground grid |
| `autoRotate` | `boolean` | `false` | Turntable |
| `view` | `"iso" \| "top" \| "front" \| "right"` | `"iso"` | Camera preset, applied on load and on change |
| `background` | `string \| null` | `null` | CSS colour; `null` is transparent |
| `onLoad` | `(model, { elapsedMs }) => void` | | A model is ready |
| `onError` | `(error) => void` | | Download or parse failed |
| `onStateChange` | `(state) => void` | | Every loading-state change (for your own status UI) |
| `empty`, `loading`, `error` | `ReactNode` / functions | plain text | Slots; pass `null` to draw nothing |
| `children` | `ReactNode` | | Overlay on top of the canvas (toolbars, legends) |
| `workerFactory` | `() => Worker \| null` | built-in | See "Bundlers" |
| `className`, `style`, `aria-label` | | | Usual |
| `ref` | `Ref<StepViewerHandle>` | | `setView(preset)`, `screenshot()`, `model` |

### Overlay and imperative API

```tsx
const viewer = useRef<StepViewerHandle>(null);

<StepViewer ref={viewer} src={url} onLoad={(model) => console.log(model.stats)}>
  <button onClick={() => viewer.current?.setView("top")}>top</button>
</StepViewer>;

const png = await viewer.current?.screenshot(); // Blob | null
```

`model.stats` holds the number of solids, faces, triangles, the bounding box (in
the file's units, millimetres for KiCad) and how many faces could not be drawn.
`model.meshes` lists one mesh per colour: use it to build a legend.

### Headless

`useStepModel({ src | file | text })` returns the loading state without drawing
anything, and `parseStepAsync(text, { signal })` is the same call outside React.

## Bundlers

The worker is created with `new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })`,
which Vite, esbuild and webpack 5 understand. If yours needs another spelling,
pass `workerFactory={() => new Worker(...)}`. With `workerFactory={null}` (or
where `Worker` does not exist) the file is parsed in the main thread: it works,
but the page freezes for the duration.

## Layout

```
index.ts          public exports
StepViewer.tsx    the component
use-step-model.ts loading hook (src | file | text -> state)
client.ts         worker client, abort, main-thread fallback
worker.ts         the worker entry
scene.ts          Three.js scene (Z-up, on-demand rendering)
types.ts          public types
engine/           STEP parser and tessellator: pure TypeScript, no DOM, no Node
```

## Behaviour worth knowing

- Z-up, like STEP and KiCad: models appear as in the PCB editor.
- `COLOUR_RGB` values are treated as sRGB.
- Faces the engine cannot draw are skipped, never fatal: see `stats.skipped` and
  `stats.unsupported`.
- Changing the source aborts the previous load; a slow model cannot replace a newer one.
- The scene and its WebGL context are released on unmount.
