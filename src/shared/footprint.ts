/**
 * Minimal reader for `.kicad_mod` footprint files.
 *
 * We do not need a full S-expression parser: only the footprint name, its
 * description, its tags and the 3D model references are used to enrich the
 * search index. Regular expressions keep the scripts dependency-free.
 */

import type { FootprintModel } from "./types";

/** Metadata extracted from one footprint file. */
export interface FootprintInfo {
  name: string;
  description: string;
  tags: string[];
  /** Model references as `<Library>.3dshapes/<File>.step`, normalised to the STEP extension. */
  modelPaths: string[];
  /** The same models with their placement, in the order of the file. */
  models: FootprintModel[];
}

/** Matches a double-quoted S-expression string, honouring `\"` escapes. */
const QUOTED = String.raw`"((?:[^"\\]|\\.)*)"`;

/** Reads `(offset (xyz 1 2 3))` and the like; undefined when absent or equal to `neutral`. */
function readTriple(block: string, field: string, neutral: number): [number, number, number] | undefined {
  const match = new RegExp(String.raw`\(${field}\s*\(xyz\s+(\S+)\s+(\S+)\s+([^\s)]+)\s*\)`).exec(block);
  if (!match) return undefined;
  const values = match.slice(1, 4).map(Number) as [number, number, number];
  return values.every((v) => v === neutral) || values.some(Number.isNaN) ? undefined : values;
}

/** Undoes the escaping KiCad applies inside quoted strings. */
function unescapeSexpr(value: string): string {
  return value.replace(/\\(.)/g, "$1");
}

/**
 * Parses the text of a `.kicad_mod` file.
 *
 * @param text File content (KiCad 6+ `(footprint "name" ...)` or legacy `(module name ...)`).
 * @param fallbackName Name used when the file does not declare one (usually the file name).
 * @returns Extracted metadata. Missing fields come back empty rather than failing,
 *   because real-world libraries contain footprints without description or model.
 */
export function parseFootprint(text: string, fallbackName: string): FootprintInfo {
  const nameMatch = new RegExp(String.raw`^\s*\((?:footprint|module)\s+(?:${QUOTED}|([^\s()]+))`).exec(text);
  const name = nameMatch ? unescapeSexpr(nameMatch[1] ?? nameMatch[2] ?? fallbackName) : fallbackName;

  const descrMatch = new RegExp(String.raw`\(descr\s+${QUOTED}\)`).exec(text);
  const tagsMatch = new RegExp(String.raw`\(tags\s+${QUOTED}\)`).exec(text);

  const modelPaths: string[] = [];
  const models: FootprintModel[] = [];
  const modelRegex = new RegExp(String.raw`\(model\s+${QUOTED}`, "g");
  for (const match of text.matchAll(modelRegex)) {
    const reference = unescapeSexpr(match[1] ?? "");
    // Keep only the "<lib>.3dshapes/<file>" tail: the leading environment
    // variable (${KICAD9_3DMODEL_DIR}) differs between KiCad versions.
    const tail = /([^/\\]+\.3dshapes)[/\\]([^/\\]+?)\.(?:wrl|step|stp)$/i.exec(reference);
    if (!tail) continue;
    const path = `${tail[1]}/${tail[2]}.step`;
    modelPaths.push(path);
    // The placement follows the name, up to the next model or the end of the file.
    const start = match.index + match[0].length;
    const next = text.indexOf("(model", start);
    const block = text.slice(start, next < 0 ? undefined : next);
    const model: FootprintModel = { path };
    for (const [field, neutral] of [["offset", 0], ["rotate", 0], ["scale", 1]] as const) {
      const value = readTriple(block, field, neutral);
      if (value) model[field] = value;
    }
    models.push(model);
  }

  return {
    name,
    description: descrMatch ? unescapeSexpr(descrMatch[1] ?? "").trim() : "",
    tags: tagsMatch ? unescapeSexpr(tagsMatch[1] ?? "").split(/\s+/).filter(Boolean) : [],
    modelPaths,
    models,
  };
}
