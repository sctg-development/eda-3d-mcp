import { Button, buttonVariants, toast, ToggleButton, ToggleButtonGroup, Tooltip } from "@heroui/react";
import { useRef, useState, type DragEvent } from "react";
import type { Key } from "react-aria-components";
import { describePath, modelUrl } from "../lib/api";
import { cssRgb, cx, formatDuration, formatSize } from "../lib/format";
import { StepViewer, type ShadeMode, type StepLoadState, type StepModel, type StepViewerHandle, type ViewPreset } from "../step-viewer";
import { Box } from "./Box";
import { Spinner } from "./Glyphs";

/** What the panel displays: a catalog model (by path) or a local file. */
export type ModelSource = { kind: "catalog"; path: string; name: string } | { kind: "file"; file: File };

/** Props of {@link ViewerPanel}. */
interface ViewerPanelProps {
  source: ModelSource | null;
  /** Size of the catalog file in bytes, when known (shown in the status line). */
  sizeBytes: number | null;
  /** Called with a local file dropped or chosen by the user. */
  onOpenFile(file: File): void;
}

const VIEW_BUTTONS: { preset: ViewPreset; label: string; title: string }[] = [
  { preset: "iso", label: "iso", title: "Isometric view" },
  { preset: "top", label: "top", title: "View from above" },
  { preset: "front", label: "front", title: "View from the front" },
  { preset: "right", label: "right", title: "View from the right" },
];

/** Distinct colours of a model, most used first, for the legend. */
function legendOf(model: StepModel): { color: [number, number, number]; opacity: number; triangles: number }[] {
  return model.meshes
    .map((mesh) => ({ color: mesh.color, opacity: mesh.opacity, triangles: mesh.indices.length / 3 }))
    .sort((a, b) => b.triangles - a.triangles);
}

/** One-line warning when the engine could not draw every face, or `null`. */
function skippedWarning(model: StepModel): string | null {
  const { skipped, faces, unsupported } = model.stats;
  if (skipped === 0) return null;
  const kinds = Object.entries(unsupported)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name]) => name)
    .join(", ");
  return `${skipped} of ${faces} faces not drawn${kinds ? ` (${kinds})` : ""}`;
}

/**
 * The preview pane: a 3D canvas with its toolbar, status line and colour legend.
 * It also accepts a `.step` file dropped from the desktop.
 */
export function ViewerPanel({ source, sizeBytes, onOpenFile }: ViewerPanelProps) {
  const [state, setState] = useState<StepLoadState>({ phase: "empty" });
  const [mode, setMode] = useState<ShadeMode>("shaded");
  const [edges, setEdges] = useState(false);
  const [grid, setGrid] = useState(true);
  const viewer = useRef<StepViewerHandle>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const model = state.phase === "ready" ? state.model : null;
  const title = source === null ? "preview" : source.kind === "catalog" ? describePath(source.path).file : source.file.name;

  const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) onOpenFile(file);
  };

  const copyLink = async (): Promise<void> => {
    if (source?.kind !== "catalog") return;
    try {
      await navigator.clipboard.writeText(new URL(modelUrl(source.path), location.origin).href);
      toast.success("Link copied");
    } catch {
      toast.danger("Cannot access the clipboard");
    }
  };

  const toggleKeys = (flags: { edges: boolean; grid: boolean }): Set<Key> => new Set<Key>([...(flags.edges ? ["edges"] : []), ...(flags.grid ? ["grid"] : [])]);

  return (
    <Box title={title} hint={source?.kind === "file" ? "local file" : "drop a .step file here"} className="flex min-h-[26rem] flex-1 flex-col">
      <div
        className={cx("relative min-h-[22rem] flex-1 overflow-hidden rounded-md bg-[#0a0a0a]", dragging && "outline outline-2 -outline-offset-2 outline-claude")}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <StepViewer
          ref={viewer}
          src={source?.kind === "catalog" ? modelUrl(source.path) : undefined}
          file={source?.kind === "file" ? source.file : undefined}
          mode={mode}
          edges={edges}
          grid={grid}
          onStateChange={setState}
          empty={null}
          loading={null}
          error={null}
        />

        <div className="absolute left-2 top-2 flex flex-wrap items-center gap-2">
          <ToggleButtonGroup
            aria-label="Display mode"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set<Key>([mode])}
            onSelectionChange={(keys) => {
              const [next] = keys;
              if (next === "shaded" || next === "wireframe") setMode(next);
            }}
            size="sm"
          >
            <ToggleButton id="shaded">shaded</ToggleButton>
            <ToggleButton id="wireframe">
              <ToggleButtonGroup.Separator />
              wire
            </ToggleButton>
          </ToggleButtonGroup>
          <ToggleButtonGroup
            aria-label="Overlays"
            selectionMode="multiple"
            selectedKeys={toggleKeys({ edges, grid })}
            onSelectionChange={(keys) => {
              setEdges(keys.has("edges"));
              setGrid(keys.has("grid"));
            }}
            size="sm"
          >
            <ToggleButton id="edges">edges</ToggleButton>
            <ToggleButton id="grid">
              <ToggleButtonGroup.Separator />
              grid
            </ToggleButton>
          </ToggleButtonGroup>
        </div>

        <div className="absolute bottom-2 left-2 flex flex-wrap gap-1">
          {VIEW_BUTTONS.map((button) => (
            <Tooltip key={button.preset} delay={400}>
              <Button size="sm" variant="ghost" isDisabled={model === null} onPress={() => viewer.current?.setView(button.preset)} aria-label={button.title}>
                {button.label}
              </Button>
              <Tooltip.Content>{button.title}</Tooltip.Content>
            </Tooltip>
          ))}
        </div>

        {state.phase === "empty" && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 p-6 text-center text-dim">
            <div className="text-2xl text-claude">✻</div>
            <div>Pick a model in the list to preview it.</div>
            <div className="text-xs">Or drop a STEP file here.</div>
          </div>
        )}
        {state.phase === "loading" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-dim" role="status">
            <Spinner />
            &nbsp;{state.stage === "downloading" ? "Downloading…" : "Tessellating…"}
          </div>
        )}
        {state.phase === "error" && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-danger" role="alert">
            {state.message}
          </div>
        )}
      </div>

      <div className="mt-2 flex flex-col gap-1 text-xs">
        {model && (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-dim">
              {source?.kind === "catalog" && sizeBytes !== null && <span>{formatSize(sizeBytes)}</span>}
              <span>{model.stats.solids} solid{model.stats.solids === 1 ? "" : "s"}</span>
              <span>{model.stats.tessellated} faces</span>
              <span>{model.stats.triangles.toLocaleString("en-US")} triangles</span>
              {model.stats.bbox && (
                <span>
                  {(model.stats.bbox.max[0] - model.stats.bbox.min[0]).toFixed(2)} × {(model.stats.bbox.max[1] - model.stats.bbox.min[1]).toFixed(2)} ×{" "}
                  {(model.stats.bbox.max[2] - model.stats.bbox.min[2]).toFixed(2)} mm
                </span>
              )}
              <span>{state.phase === "ready" ? formatDuration(state.elapsedMs) : ""}</span>
            </div>
            <ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Colours in the model">
              {legendOf(model).map((entry, index) => (
                <li key={index} className="flex items-center gap-1.5 text-dim">
                  <span
                    aria-hidden="true"
                    className="inline-block size-3 rounded-sm border border-white/20"
                    style={{ background: cssRgb(entry.color), opacity: entry.opacity }}
                  />
                  <span>{cssRgb(entry.color).slice(4, -1).replaceAll(" ", ",")}{entry.opacity < 1 ? ` · ${Math.round(entry.opacity * 100)}%` : ""}</span>
                </li>
              ))}
            </ul>
            {skippedWarning(model) && <div className="text-warning">⚠ {skippedWarning(model)}</div>}
          </>
        )}

        <div className="mt-1 flex flex-wrap items-center gap-2">
          {source?.kind === "catalog" && (
            <>
              <a href={modelUrl(source.path)} download className={buttonVariants({ variant: "primary", size: "sm" })}>
                download .step
              </a>
              <Button size="sm" variant="secondary" onPress={copyLink}>
                copy link
              </Button>
            </>
          )}
          <Button size="sm" variant="tertiary" onPress={() => fileInput.current?.click()}>
            open file…
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".step,.stp,.STEP,.STP"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onOpenFile(file);
              event.target.value = "";
            }}
          />
        </div>
      </div>
    </Box>
  );
}
