import { useEffect, useState } from "react";
import { cx } from "../lib/format";

/** Frames of Claude Code's activity spinner. */
const SPINNER_FRAMES = ["·", "✢", "✳", "✶", "✻", "✽"] as const;

/**
 * The animated `✻` shown while something is running.
 *
 * Respects `prefers-reduced-motion` by holding a still frame.
 */
export function Spinner({ className }: { className?: string }) {
  const [frame, setFrame] = useState(4);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setFrame((current) => (current + 1) % SPINNER_FRAMES.length), 130);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span aria-hidden="true" className={cx("inline-block w-[1ch] text-center text-claude", className)}>
      {SPINNER_FRAMES[frame]}
    </span>
  );
}

/** Kind of a transcript line. */
type LineTone = "normal" | "dim" | "error" | "warning" | "success";

const TONE_CLASS: Record<LineTone, string> = {
  normal: "text-foreground",
  dim: "text-dim",
  error: "text-danger",
  warning: "text-warning",
  success: "text-success",
};

/**
 * A line of the "transcript": `⏺ text` for an action, `⎿  text` for its result.
 *
 * @param kind `action` draws the bullet, `result` draws the elbow and indents.
 */
export function TranscriptLine({
  kind,
  tone = "normal",
  children,
  className,
}: {
  kind: "action" | "result";
  tone?: LineTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("flex gap-2", className)}>
      <span aria-hidden="true" className={cx("shrink-0 select-none", kind === "action" ? "text-foreground" : "pl-2 text-dim")}>
        {kind === "action" ? "⏺" : "⎿"}
      </span>
      <div className={cx("min-w-0 flex-1", TONE_CLASS[tone])}>{children}</div>
    </div>
  );
}
