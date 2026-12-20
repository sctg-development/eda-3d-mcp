/**
 * Runs the STEP engine, in a Web Worker when possible.
 *
 * Tessellating a model takes from tens of milliseconds to seconds, which would
 * freeze the page if done in the UI thread. The worker is created lazily, shared
 * by every viewer on the page, and terminated when a call is aborted (a running
 * tessellation cannot be interrupted any other way).
 */
import type { StepModel } from "./engine";
import type { WorkerReply, WorkerRequest } from "./worker";

/** Creates the worker that runs `worker.ts`. Bundlers differ on how to spell this. */
export type WorkerFactory = () => Worker;

/** Options of {@link parseStepAsync}. */
export interface ParseOptions {
  /** Aborts the parse. The promise rejects with an `AbortError`. */
  signal?: AbortSignal;
  /**
   * How to get the worker.
   * - omitted: the default, `new Worker(new URL("./worker.ts", import.meta.url))`,
   *   which Vite, esbuild and webpack 5 understand;
   * - a function: use it (for a bundler that needs another spelling);
   * - `null`: no worker, parse in the main thread (the page freezes meanwhile).
   */
  workerFactory?: WorkerFactory | null;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve(model: StepModel): void; reject(error: Error): void }>();

const defaultFactory: WorkerFactory = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

function stopWorker(reason: string): void {
  worker?.terminate();
  worker = null;
  for (const call of pending.values()) call.reject(new DOMException(reason, "AbortError"));
  pending.clear();
}

function ensureWorker(factory: WorkerFactory): Worker {
  if (worker) return worker;
  const created = factory();
  created.onmessage = (event: MessageEvent<WorkerReply>) => {
    const reply = event.data;
    const call = pending.get(reply.id);
    if (!call) return;
    pending.delete(reply.id);
    if (reply.ok) call.resolve(reply.model);
    else call.reject(new Error(reply.message));
  };
  created.onerror = (event) => {
    // A crash (for example out of memory) must fail the calls, not leave them hanging.
    const failure = new Error(event.message || "The STEP worker crashed.");
    worker?.terminate();
    worker = null;
    for (const call of pending.values()) call.reject(failure);
    pending.clear();
  };
  worker = created;
  return created;
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

/**
 * Parses and tessellates a STEP file.
 *
 * @param text Full text of the `.step` file.
 * @param options See {@link ParseOptions}.
 * @returns The meshes, one per colour, and statistics.
 * @throws Error with a readable message when the text is not a usable STEP file.
 * @throws DOMException `AbortError` when `options.signal` is aborted.
 */
export async function parseStepAsync(text: string, options: ParseOptions = {}): Promise<StepModel> {
  const { signal, workerFactory } = options;
  if (signal?.aborted) throw abortError();

  if (workerFactory === null || typeof Worker === "undefined") {
    // Let the browser paint the "loading" state before blocking the thread.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal?.aborted) throw abortError();
    const { parseStep } = await import("./engine");
    return parseStep(text);
  }

  return new Promise<StepModel>((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    signal?.addEventListener(
      "abort",
      () => {
        if (pending.has(id)) stopWorker("Aborted");
      },
      { once: true },
    );
    ensureWorker(workerFactory ?? defaultFactory).postMessage({ id, text } satisfies WorkerRequest);
  });
}
