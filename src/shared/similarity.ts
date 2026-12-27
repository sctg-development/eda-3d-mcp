/**
 * Comparison of two KiCad names by what makes a part fit: contacts, pitch, body and orientation.
 *
 * Why not the vectors alone: they find the right family, but a number is only a word to them. For a connector with a
 * pitch of 3 mm they readily answer the same number of contacts with a pitch of 1.25 mm. KiCad writes these
 * numbers in its names by rule, so they can be compared as numbers.
 */

/** What a name says; a missing field means that the name does not say it. */
interface NameFacts {
  contacts?: string;
  pitch?: number;
  body?: readonly [number, number];
  orientation?: string;
}

function readFacts(name: string): NameFacts {
  const facts: NameFacts = {};
  // Connectors: "_2x05_" or "_1x03-1MP_". Packages: "QFN-80-1EP_". "SOT-23-6" is left out: 23 is not a number of pins.
  const grid = /(?:^|_)0*(\d+)x0*(\d+)(?=[-_]|$)/.exec(name);
  const pins = /(?:^|_)[A-Z]{3,}-(\d+)(?:-\d+EP)?(?=_|$)/.exec(name);
  if (grid) facts.contacts = `${grid[1]}x${grid[2]}`;
  else if (pins) facts.contacts = pins[1] as string;

  const pitch = /(?:^|_)P(?:itch)?(\d+(?:\.\d+)?)mm/.exec(name);
  if (pitch) facts.pitch = Number(pitch[1]);

  // The separator in front keeps out "EP3.4x3.4mm" and "Mask1.5x1.8mm", which are pads and not the body.
  const body = /(?:^|_)(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)mm/.exec(name);
  if (body) facts.body = [Number(body[1]), Number(body[2])].sort((a, b) => a - b) as unknown as [number, number];

  const orientation = /(?:^|_)(Vertical|Horizontal)(?=_|$)/.exec(name);
  if (orientation) facts.orientation = orientation[1] as string;
  return facts;
}

/** Two lengths of a data sheet are the same below this difference, in millimetres. */
const TOLERANCE = 0.011;

/**
 * Lists what differs between a footprint and a model that could replace its own.
 *
 * Only facts written in both names are compared: silence is not a difference.
 *
 * @param wanted Name of the footprint, without its library.
 * @param candidate Name of the model.
 * @returns Sentences such as "pitch 1.25 mm instead of 3 mm"; empty when nothing written differs.
 */
export function nameDifferences(wanted: string, candidate: string): string[] {
  const a = readFacts(wanted);
  const b = readFacts(candidate);
  const differences: string[] = [];
  if (a.contacts && b.contacts && a.contacts !== b.contacts) differences.push(`${b.contacts} contacts instead of ${a.contacts}`);
  if (a.pitch !== undefined && b.pitch !== undefined && Math.abs(a.pitch - b.pitch) > TOLERANCE) {
    differences.push(`pitch ${b.pitch} mm instead of ${a.pitch} mm`);
  }
  if (a.body && b.body && a.body.some((side, i) => Math.abs(side - (b.body as readonly number[])[i]!) > TOLERANCE)) {
    differences.push(`body ${b.body.join(" x ")} mm instead of ${a.body.join(" x ")} mm`);
  }
  if (a.orientation && b.orientation && a.orientation !== b.orientation) {
    differences.push(`${b.orientation.toLowerCase()} instead of ${a.orientation.toLowerCase()}`);
  }
  return differences;
}

/**
 * Orders candidates by the number of differences, then by their search score.
 *
 * @param candidates Search results, best first.
 * @returns The best `limit` candidates, each with its differences.
 */
export function rankSubstitutes<T extends { name: string }>(
  wanted: string,
  candidates: readonly T[],
  limit: number,
): (T & { differences: string[] })[] {
  return candidates
    .map((candidate) => ({ ...candidate, differences: nameDifferences(wanted, candidate.name) }))
    .sort((a, b) => a.differences.length - b.differences.length) // stable: the search order decides between equals
    .slice(0, limit);
}
