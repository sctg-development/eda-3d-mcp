/**
 * Headless hook: turns a model source into a parsed model plus a loading state.
 * `<StepViewer>` uses it, and it is exported for consumers that draw their own UI.
 */
import { useEffect, useState } from "react";
import { parseStepAsync, type WorkerFactory } from "./client";
import type { StepLoadState } from "./types";

/** Where the STEP data comes from. If several are set: `text`, then `file`, then `src`. */
export interface StepSource {
  /** URL of a `.step` file (fetched with `fetch`, so it must be same-origin or send CORS headers). */
  src?: string;
  /** A local file or blob, for example from an `<input type="file">` or a drop. */
  file?: Blob;
  /** The STEP text itself. */
  text?: string;
}

/** Options of {@link useStepModel}. */
export interface UseStepModelOptions {
  /** Same meaning as in `parseStepAsync`. */
  workerFactory?: WorkerFactory | null;
}

/**
 * Loads and parses a source whenever it changes.
 *
 * A change of source aborts the previous load: the download is cancelled and the
 * worker is terminated, so a slow model can never overwrite a newer one.
 *
 * @param source Model source; all fields empty gives the `empty` state.
 * @param options Worker selection.
 */
export function useStepModel({ src, file, text }: StepSource, options: UseStepModelOptions = {}): StepLoadState {
  const [state, setState] = useState<StepLoadState>({ phase: "empty" });
  const { workerFactory } = options;

  useEffect(() => {
    if (text === undefined && file === undefined && src === undefined) {
      setState({ phase: "empty" });
      return;
    }
    const controller = new AbortController();
    const started = performance.now();
    setState({ phase: "loading", stage: "downloading" });

    (async () => {
      let content: string;
      if (text !== undefined) {
        content = text;
      } else if (file !== undefined) {
        content = await file.text();
      } else {
        const response = await fetch(src as string, { signal: controller.signal });
        if (!response.ok) throw new Error(`Cannot download the model (HTTP ${response.status}).`);
        content = await response.text();
      }
      if (controller.signal.aborted) return;
      setState({ phase: "loading", stage: "tessellating" });
      const model = await parseStepAsync(content, { signal: controller.signal, workerFactory });
      if (!controller.signal.aborted) setState({ phase: "ready", model, elapsedMs: performance.now() - started });
    })().catch((error: unknown) => {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      setState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    });

    return () => controller.abort();
  }, [src, file, text, workerFactory]);

  return state;
}
