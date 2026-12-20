/**
 * Public entry point of the STEP viewer component.
 *
 * ```ts
 * import { StepViewer } from "./step-viewer";
 * ```
 */
export { StepViewer, type StepViewerProps } from "./StepViewer";
export { parseStepAsync, type ParseOptions, type WorkerFactory } from "./client";
export { useStepModel, type StepSource, type UseStepModelOptions } from "./use-step-model";
export type { LoadStage, ShadeMode, StepLoadState, StepModel, StepViewerHandle, ViewPreset } from "./types";
