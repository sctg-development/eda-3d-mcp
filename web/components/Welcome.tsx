import { Kbd } from "@heroui/react";
import { Box } from "./Box";

/** The framed banner at the top of the page, like Claude Code's welcome screen. */
export function Welcome() {
  return (
    <Box accent className="shrink-0 !pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <div>
          <div className="font-semibold">
            <span className="text-claude">✻</span> Welcome to <span className="text-claude">KiCad 3D</span>
          </div>
          <div className="text-dim">Search the whole KiCad 3D library by meaning, in English or French, and preview the STEP models in colour.</div>
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-dim" aria-label="Keyboard shortcuts">
          <li className="flex items-center gap-1.5">
            <Kbd>
              <Kbd.Content>/</Kbd.Content>
            </Kbd>
            prompt
          </li>
          <li className="flex items-center gap-1.5">
            <Kbd>
              <Kbd.Content>↓</Kbd.Content>
            </Kbd>
            results
          </li>
          <li className="flex items-center gap-1.5">
            <Kbd>
              <Kbd.Content>⏎</Kbd.Content>
            </Kbd>
            open
          </li>
        </ul>
      </div>
    </Box>
  );
}
