/**
 * `<StepViewer>`: a self-contained React 19 component that displays a STEP file
 * in 3D, in colour.
 *
 * It depends only on React and three.js: no UI library, no CSS framework, no
 * global stylesheet. It fills its parent (give the parent a height), takes its
 * data from `src`, `file` or `text`, and is styled through `className`, `style`
 * and the optional `empty`, `loading`, `error` slots and `children` overlay.
 *
 * ```tsx
 * <div style={{ height: 400 }}>
 *   <StepViewer src="/models/Capacitor_SMD.3dshapes/C_0603_1608Metric.step" />
 * </div>
 * ```
 */
import { useEffect, useImperativeHandle, useRef, type CSSProperties, type ReactNode, type Ref } from "react";
import type { WorkerFactory } from "./client";
import { StepScene } from "./scene";
import type { LoadStage, ShadeMode, StepLoadState, StepModel, StepViewerHandle, ViewPreset } from "./types";
import { useStepModel } from "./use-step-model";

/** Props of {@link StepViewer}. */
export interface StepViewerProps {
  /** URL of a `.step` file. */
  src?: string;
  /** Local file or blob. Takes precedence over `src`. */
  file?: Blob;
  /** STEP text. Takes precedence over `file` and `src`. */
  text?: string;

  /** Solid or wireframe rendering. Default `"shaded"`. */
  mode?: ShadeMode;
  /** Draw crease edges over the surfaces. Default `false`. */
  edges?: boolean;
  /** Draw the ground grid. Default `true`. */
  grid?: boolean;
  /** Slow turntable rotation. Default `false`. */
  autoRotate?: boolean;
  /** Camera preset applied when a model loads and whenever this prop changes. Default `"iso"`. */
  view?: ViewPreset;
  /** CSS colour of the canvas background; `null` (default) keeps it transparent. */
  background?: string | null;

  /** Called when a model is ready. */
  onLoad?(model: StepModel, info: { elapsedMs: number }): void;
  /** Called when loading or parsing fails. */
  onError?(error: Error): void;
  /** Called whenever the loading state changes, for consumers that draw their own status UI. */
  onStateChange?(state: StepLoadState): void;

  /** Content shown when there is nothing to display. */
  empty?: ReactNode;
  /** Content shown while loading. Receives the stage. Pass `null` to show nothing. */
  loading?: ((stage: LoadStage) => ReactNode) | null;
  /** Content shown on failure. Receives the message. Pass `null` to show nothing. */
  error?: ((message: string) => ReactNode) | null;
  /** Overlay drawn over the canvas (toolbars, legends). It receives pointer events. */
  children?: ReactNode;

  /** How to create the parsing worker; `null` parses in the main thread. See `parseStepAsync`. */
  workerFactory?: WorkerFactory | null;

  className?: string;
  style?: CSSProperties;
  /** Accessible name of the canvas. */
  "aria-label"?: string;
  /** Imperative methods (React 19 passes `ref` as a regular prop). */
  ref?: Ref<StepViewerHandle>;
}

const FILL: CSSProperties = { position: "absolute", inset: 0 };
const CENTERED: CSSProperties = {
  ...FILL,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "1rem",
  textAlign: "center",
  pointerEvents: "none",
};

/** Default `loading` slot. */
function defaultLoading(stage: LoadStage): ReactNode {
  return stage === "downloading" ? "Downloading…" : "Tessellating…";
}

/**
 * Displays a STEP model. See the module comment and `web/step-viewer/README.md`.
 */
export function StepViewer({
  src,
  file,
  text,
  mode = "shaded",
  edges = false,
  grid = true,
  autoRotate = false,
  view = "iso",
  background = null,
  onLoad,
  onError,
  onStateChange,
  empty = "No model",
  loading = defaultLoading,
  error = (message) => message,
  children,
  workerFactory,
  className,
  style,
  ref,
  "aria-label": ariaLabel = "3D preview. Drag to rotate, scroll to zoom, right-drag to pan.",
}: StepViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<StepScene | null>(null);
  const state = useStepModel({ src, file, text }, { workerFactory });
  const model = state.phase === "ready" ? state.model : null;

  // The callbacks are read through refs so that an inline arrow function in the
  // parent does not retrigger the effects below on every render.
  const callbacks = useRef({ onLoad, onError, onStateChange });
  callbacks.current = { onLoad, onError, onStateChange };

  // One scene per mount, disposed on unmount (StrictMode mounts twice; WebGL
  // contexts are a scarce resource and must not leak).
  useEffect(() => {
    const scene = new StepScene(canvasRef.current as HTMLCanvasElement);
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, []);

  // Display options go first so that a model arriving next picks them up.
  useEffect(() => sceneRef.current?.setMode(mode), [mode]);
  useEffect(() => sceneRef.current?.setEdges(edges), [edges]);
  useEffect(() => sceneRef.current?.setGrid(grid), [grid]);
  useEffect(() => sceneRef.current?.setAutoRotate(autoRotate), [autoRotate]);
  useEffect(() => sceneRef.current?.setBackground(background), [background]);
  useEffect(() => sceneRef.current?.setModel(model), [model]);
  useEffect(() => sceneRef.current?.setView(view), [view, model]);

  useEffect(() => {
    callbacks.current.onStateChange?.(state);
    if (state.phase === "ready") callbacks.current.onLoad?.(state.model, { elapsedMs: state.elapsedMs });
    if (state.phase === "error") callbacks.current.onError?.(new Error(state.message));
  }, [state]);

  useImperativeHandle(
    ref,
    () => ({
      setView: (preset) => sceneRef.current?.setView(preset),
      screenshot: () => sceneRef.current?.capture() ?? Promise.resolve(null),
      get model() {
        return model;
      },
    }),
    [model],
  );

  return (
    <div className={className} style={{ position: "relative", overflow: "hidden", width: "100%", height: "100%", ...style }}>
      <canvas ref={canvasRef} aria-label={ariaLabel} role="img" style={{ ...FILL, width: "100%", height: "100%", display: "block", touchAction: "none", outline: "none" }} />
      {state.phase === "empty" && empty !== null && <div style={CENTERED}>{empty}</div>}
      {state.phase === "loading" && loading !== null && (
        <div style={CENTERED} role="status">
          {loading(state.stage)}
        </div>
      )}
      {state.phase === "error" && error !== null && (
        <div style={CENTERED} role="alert">
          {error(state.message)}
        </div>
      )}
      {children}
    </div>
  );
}
