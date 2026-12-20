import type { ReactNode } from "react";
import { cx } from "../lib/format";

/** Props of {@link Box}. */
interface BoxProps {
  /** Text set into the top border, like a terminal frame title. */
  title?: ReactNode;
  /** Right-aligned text set into the top border. */
  hint?: ReactNode;
  /** Colours the frame with the accent colour (used for the welcome box). */
  accent?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A rounded frame whose title sits in its top border, the way Claude Code draws
 * its panels (`╭─ title ───╮`).
 */
export function Box({ title, hint, accent = false, className, children }: BoxProps) {
  return (
    <section className={cx("relative rounded-lg border px-3 pb-3 pt-4", accent ? "border-claude" : "border-border", className)}>
      {title !== undefined && (
        <h2 className={cx("absolute -top-[0.7rem] left-3 max-w-[55%] truncate bg-background px-1.5 text-xs font-normal", accent ? "text-claude" : "text-dim")}>
          {title}
        </h2>
      )}
      {hint !== undefined && <div className="absolute -top-[0.7rem] right-3 max-w-[40%] truncate bg-background px-1.5 text-xs text-dim">{hint}</div>}
      {children}
    </section>
  );
}
