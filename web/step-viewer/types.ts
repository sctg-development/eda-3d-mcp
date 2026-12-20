/**
 * Public types of the STEP viewer component.
 */
import type { StepModel } from "./engine";

export type { StepModel };

/** Camera presets. `iso` is the default view. */
export type ViewPreset = "iso" | "top" | "front" | "right";

/** Surface display mode. */
export type ShadeMode = "shaded" | "wireframe";

/** What the viewer is doing while it prepares a model. */
export type LoadStage = "downloading" | "tessellating";

/** Loading state exposed by {@link useStepModel} and rendered by the component. */
export type StepLoadState =
  | { phase: "empty" }
  | { phase: "loading"; stage: LoadStage }
  | { phase: "ready"; model: StepModel; elapsedMs: number }
  | { phase: "error"; message: string };

/** Methods available through the `ref` of `<StepViewer>`. */
export interface StepViewerHandle {
  /** Moves the camera to a preset and frames the whole model. Re-applies the same preset when called twice. */
  setView(preset: ViewPreset): void;
  /**
   * Captures the current frame.
   * @returns A PNG blob, or `null` when nothing is displayed.
   */
  screenshot(): Promise<Blob | null>;
  /** The model currently displayed, or `null`. */
  readonly model: StepModel | null;
}
