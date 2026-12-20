/**
 * Text processing shared by the indexing scripts and the Worker.
 *
 * Why this module exists: KiCad model names are terse identifiers such as
 * `C_1206_3216Metric`. An embedding model has no idea that `C` means
 * "capacitor", so we expand identifiers into natural language before indexing
 * and apply the same expansion to user queries. Both sides MUST use the same
 * code, otherwise documents and queries drift apart in the vector space.
 */

/** Maximum length (characters) of a document sent to the embedding model. */
const MAX_DOCUMENT_CHARS = 800;

/**
 * Meaning of the first token of a model name (KiCad naming convention uses
 * reference-designator prefixes). Keys are lowercase.
 */
const FIRST_TOKEN_SYNONYMS: Readonly<Record<string, string>> = {
  c: "capacitor",
  cp: "polarized capacitor electrolytic",
  r: "resistor",
  l: "inductor",
  d: "diode",
  led: "LED light emitting diode",
  q: "transistor",
  sw: "switch",
  f: "fuse",
  fb: "ferrite bead",
  y: "crystal oscillator",
  xtal: "crystal oscillator",
  bz: "buzzer",
};

/**
 * Query-side vocabulary: maps (accent-free, lowercase, singular) words that
 * users type, in French or in shorthand, to the English words used by KiCad.
 */
const QUERY_SYNONYMS: Readonly<Record<string, string>> = {
  cap: "capacitor",
  capa: "capacitor",
  condensateur: "capacitor",
  resistance: "resistor",
  res: "resistor",
  bobine: "inductor",
  inductance: "inductor",
  self: "inductor",
  connecteur: "connector",
  boitier: "package",
  quartz: "crystal",
  fusible: "fuse",
  interrupteur: "switch",
  bouton: "button",
  poussoir: "push button",
  cms: "SMD",
  smt: "SMD",
  traversant: "through hole",
  tht: "through hole",
  electrolytique: "electrolytic",
  tantale: "tantalum",
  regulateur: "regulator",
  led: "LED light emitting diode",
};

/** Removes diacritics so that "résistance" and "resistance" are equivalent. */
export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}

/**
 * Splits a KiCad-style identifier into words.
 *
 * Handles separators (`_`, `-`), camelCase (`PinHeader`) and letter/digit
 * boundaries (`3216Metric`). Decimal numbers such as `1.27` stay in one piece.
 *
 * @param identifier Raw identifier, e.g. `C_1206_3216Metric`.
 * @returns Non-empty tokens in their original case, e.g. `["C","1206","3216","Metric"]`.
 */
export function splitIdentifier(identifier: string): string[] {
  return identifier
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9.]+/)
    .map((token) => token.replace(/^\.+|\.+$/g, ""))
    .filter((token) => token.length > 0);
}

/** Naive plural stripping, applied identically to documents and queries. */
function stem(token: string): string {
  return token.length > 3 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token;
}

/**
 * Tokenises free text for lexical matching: accent-free, lowercase, split like
 * an identifier, plural-stripped.
 */
export function matchTokens(text: string): string[] {
  return splitIdentifier(stripAccents(text)).map((token) => stem(token.toLowerCase()));
}

/**
 * Builds the natural-language document that is embedded for one catalog entry.
 *
 * @param entry Library, model name, merged footprint description and tags.
 * @returns A single string, truncated to a size every supported embedding
 *   model accepts. Order matters: the most discriminating words come first
 *   because truncation drops the tail.
 */
export function buildDocumentText(entry: {
  library: string;
  name: string;
  description: string;
  tags: readonly string[];
}): string {
  const nameTokens = splitIdentifier(entry.name);
  const parts: string[] = [splitIdentifier(entry.library).join(" "), nameTokens.join(" ")];

  const first = nameTokens[0]?.toLowerCase();
  const meaning = first === undefined ? undefined : FIRST_TOKEN_SYNONYMS[first];
  if (meaning !== undefined) parts.push(meaning);

  // KiCad passive sizes are written "<imperial>_<metric>Metric". Spelling the
  // convention out lets "1206" and "3216" queries land on the same model.
  const size = /(\d{4})_(\d{4})Metric/.exec(entry.name);
  if (size) parts.push(`imperial ${size[1]} metric ${size[2]}`);

  if (entry.description) parts.push(entry.description);
  if (entry.tags.length > 0) parts.push(entry.tags.join(" "));

  return parts.join(". ").slice(0, MAX_DOCUMENT_CHARS);
}

/** Result of {@link normalizeQuery}. */
export interface NormalizedQuery {
  /** Text sent to the embedding model (original query plus English synonyms). */
  text: string;
  /** Distinct match tokens used for the lexical re-ranking step. */
  tokens: string[];
}

/**
 * Prepares a user query: collapses whitespace and appends the English KiCad
 * vocabulary for French or shorthand words.
 *
 * @param raw Query as typed by the user, e.g. `Condensateur 1206`.
 */
export function normalizeQuery(raw: string): NormalizedQuery {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  const baseTokens = matchTokens(cleaned);

  const addedWords: string[] = [];
  for (const token of baseTokens) {
    const synonym = QUERY_SYNONYMS[token];
    if (synonym !== undefined) addedWords.push(...synonym.split(" "));
  }

  const present = new Set(baseTokens);
  const missing = addedWords.filter((word) => !present.has(stem(word.toLowerCase())));
  const text = missing.length > 0 ? `${cleaned}. ${[...new Set(missing)].join(" ")}` : cleaned;

  const allTokens = [...baseTokens, ...addedWords.map((word) => stem(word.toLowerCase()))];
  const tokens = [...new Set(allTokens)].filter((token) => token.length >= 2 || /^\d/.test(token));
  return { text, tokens };
}

/**
 * Fraction (0..1) of the query tokens found in a candidate's text.
 *
 * Numeric tokens weigh double: in electronics, "1206" versus "0805" is the
 * whole point of the query, and pure semantic similarity is notoriously weak at
 * telling numbers apart. This is why we re-rank the vector hits lexically.
 *
 * @param queryTokens Tokens produced by {@link normalizeQuery}.
 * @param haystack Match tokens of the candidate (see {@link matchTokens}).
 */
export function lexicalScore(queryTokens: readonly string[], haystack: ReadonlySet<string>): number {
  let total = 0;
  let matched = 0;
  for (const token of queryTokens) {
    const weight = /^\d/.test(token) ? 2 : 1;
    total += weight;
    if (haystack.has(token)) matched += weight;
  }
  return total === 0 ? 0 : matched / total;
}
