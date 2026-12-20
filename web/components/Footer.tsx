/** Attribution and licence notice (required by the CC-BY-SA 4.0 library license). */
export function Footer() {
  return (
    <footer className="shrink-0 text-xs text-dim">
      3D models from the official{" "}
      <a className="text-suggestion underline underline-offset-2" href="https://gitlab.com/kicad/libraries/kicad-packages3D">
        KiCad Libraries
      </a>
      , licensed{" "}
      <a className="text-suggestion underline underline-offset-2" href="https://creativecommons.org/licenses/by-sa/4.0/">
        CC-BY-SA 4.0
      </a>{" "}
      with an exception for designs (see{" "}
      <a className="text-suggestion underline underline-offset-2" href="/models/LICENSE.md">
        LICENSE.md
      </a>
      ). Not affiliated with the KiCad project.
    </footer>
  );
}
