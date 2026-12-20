/**
 * Web Worker that parses and tessellates a STEP file off the main thread.
 *
 * Why: tessellating a 1-3 MB model takes from tens of milliseconds to seconds,
 * which would freeze the page (and the spinner) if done in the UI thread.
 * The result is sent back with its typed arrays transferred, not copied.
 */
import { parseStep, transferablesOf } from "./engine";

/** Request: STEP text to parse. `id` pairs the reply with the call. */
export interface WorkerRequest {
  id: number;
  text: string;
}

/** Reply: the model, or a readable error message. */
export type WorkerReply =
  | { id: number; ok: true; model: ReturnType<typeof parseStep> }
  | { id: number; ok: false; message: string };

const scope = self as unknown as Worker;

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, text } = event.data;
  try {
    const model = parseStep(text);
    scope.postMessage({ id, ok: true, model } satisfies WorkerReply, transferablesOf(model));
  } catch (error) {
    scope.postMessage({ id, ok: false, message: error instanceof Error ? error.message : String(error) } satisfies WorkerReply);
  }
};
