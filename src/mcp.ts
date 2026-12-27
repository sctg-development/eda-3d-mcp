/**
 * Stateful MCP server logic (Streamable HTTP transport, JSON responses only).
 *
 * This module is a pure JSON-RPC handler: it knows nothing about HTTP,
 * Cloudflare or storage, which keeps it unit-testable. The caller owns the
 * session state (see `session.ts`) and passes it in; the handler mutates it and
 * bumps `state.revision` so the caller knows when to persist.
 *
 * Tools exposed:
 *  - `search_3d_models`: natural-language search over the library.
 *  - `get_3d_model`: download URL, dimensions, origin and picture of one STEP file.
 *  - `match_footprints`: exact models of one footprint or of a whole board.
 *  - `manage_shortlist`: per-session list of chosen models, with a download script.
 */
import { splitFootprintId, type FootprintMatch } from "./library";
import { PublicError } from "./shared/errors";
import { isValidModelPath } from "./shared/paths";
import { isSafeRelativeDirectory, shellQuote } from "./shared/shell";
import {
  MAX_LAST_RESULTS,
  MAX_SHORTLIST_ITEMS,
  type RememberedResult,
  type SessionState,
} from "./shared/session-state";
import { rankSubstitutes } from "./shared/similarity";
import { splitIdentifier } from "./shared/text";
import type { FootprintModel, ModelOrigin, ModelRecord, ModelSize, SearchHit, SearchResult, SizeLimits } from "./shared/types";
import type { BucketDecision } from "./shared/token-bucket";

const SERVER_NAME = "eda-3d-mcp";
const SERVER_VERSION = "0.3.0";
/** Newest first. The client's requested version is echoed back when we support it. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
/** First revision that knows `structuredContent` in tool results. */
const STRUCTURED_CONTENT_SINCE = "2025-06-18";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const MAX_QUERY_LENGTH = 200;
/** Cap on `paths` / `results` arguments: each explicit path costs one asset lookup (50 subrequests max). */
const MAX_ITEMS_PER_CALL = 20;
/** Footprints accepted at once: more than the different ones of a large board. */
const MAX_FOOTPRINTS = 200;
const MAX_FOOTPRINT_CHARS = 200;
/** Each suggestion costs one embedding, which the free plan counts. */
const MAX_SUGGESTED_FOOTPRINTS = 10;
const SUGGESTIONS_PER_FOOTPRINT = 3;
/** Candidates compared by their numbers for each suggestion: one embedding whatever this value. */
const SUBSTITUTE_CANDIDATES = 20;
const DEFAULT_SCRIPT_DIRECTORY = "3dmodels";

const INSTRUCTIONS =
  "Use search_3d_models with a short natural-language query (for example 'capacitor 1206' " +
  "or 'condensateur 0805') to find KiCad 3D models. Use manage_shortlist to keep the models you " +
  "choose during this session (action 'add' with the result numbers of the latest search), then " +
  "'download_script' to get a shell script that downloads all of them. Single files can be fetched " +
  "with `curl -fLO <url>`. When you know the footprints, for one part or a whole board, use match_footprints instead: " +
  "it is exact. The library is licensed CC-BY-SA 4.0 with an exception for designs; " +
  "keep the attribution to the KiCad Libraries, or to SCTG Development for the models whose origin says 'sctg'.";

/** Services the MCP handler needs from its host. */
export interface McpDeps {
  /** Runs the search pipeline. */
  searchModels(query: string, limit: number, sizes: SizeLimits): Promise<SearchHit[]>;
  /** Returns file info, or `null` when the model does not exist. */
  getModelInfo(path: string): Promise<{ sizeBytes: number | null } | null>;
  /** Returns what the library files say about a model, or `null` when they do not know it. */
  getModelRecord(path: string): Promise<ModelRecord | null>;
  /** Finds the models named by footprints, one answer per name, in the same order. */
  matchFootprints(ids: readonly string[]): Promise<FootprintMatch[]>;
  /** Returns the picture of a model as base64 WebP, or `null`. */
  readPreview(path: string): Promise<string | null>;
  /** Builds the public download URL of a model path. */
  buildModelUrl(path: string): string;
  /** Builds the public URL of the picture of a model. */
  buildPreviewUrl(path: string): string;
  /** Consumes one unit of the session's tool-call budget. */
  checkToolBudget(): BucketDecision;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

const TOOLS = [
  {
    name: "search_3d_models",
    title: "Search KiCad 3D models",
    description:
      "Semantic search over the official KiCad 3D model library (STEP files). " +
      "Accepts English or French free text such as 'capacitor 1206' or 'connecteur 2x5 pas 2.54'. " +
      "The numbered results can then be referred to in manage_shortlist.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What you are looking for.", maxLength: MAX_QUERY_LENGTH },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
        max_length: { type: "number", exclusiveMinimum: 0, description: "Longest horizontal side, at most (mm)." },
        max_width: { type: "number", exclusiveMinimum: 0, description: "Shortest horizontal side, at most (mm)." },
        max_height: { type: "number", exclusiveMinimum: 0, description: "Height above the board, at most (mm)." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_3d_model",
    title: "Get a KiCad 3D model download link",
    description:
      "Returns the download URL, the outside dimensions, the origin and a picture of one model, given its path as returned by search_3d_models " +
      "(for example 'Capacitor_SMD.3dshapes/C_1206_3216Metric.step').",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Model path '<Library>.3dshapes/<File>.step'." },
        picture: { type: "boolean", default: true, description: "Join a small picture of the part to the answer." },
      },
      required: ["path"],
    },
  },
  {
    name: "match_footprints",
    title: "Find the 3D models of KiCad footprints",
    description:
      "Gives the exact 3D model of each footprint, from the KiCad libraries. Use it for one part or to check a whole board: " +
      `up to ${MAX_FOOTPRINTS} names such as 'Capacitor_SMD:C_1206_3216Metric', as written in a .kicad_pcb file; the library is ` +
      "optional. Tells which models are missing, and suggests the nearest ones, which must be checked. " +
      "'add_to_shortlist' keeps the models found, for the download script of manage_shortlist.",
    inputSchema: {
      type: "object",
      properties: {
        footprints: {
          type: "array",
          items: { type: "string", maxLength: MAX_FOOTPRINT_CHARS },
          minItems: 1,
          maxItems: MAX_FOOTPRINTS,
          description: "Footprint names.",
        },
        suggest: {
          type: "boolean",
          default: true,
          description: `Look for near models when there is no exact one (first ${MAX_SUGGESTED_FOOTPRINTS} footprints).`,
        },
        add_to_shortlist: { type: "boolean", default: false },
      },
      required: ["footprints"],
    },
  },
  {
    name: "manage_shortlist",
    title: "Manage the session shortlist of 3D models",
    description:
      "Keeps a list of chosen models for this session. Actions: 'add' (by 'results' = 1-based numbers " +
      `from the latest search, and/or by 'paths'; max ${MAX_SHORTLIST_ITEMS} models in total), ` +
      "'remove' (by 'paths'), 'list', 'clear', and 'download_script' (a POSIX shell script with one curl " +
      "command per model, written under 'directory', default '3dmodels', keeping the KiCad folder layout).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["add", "remove", "list", "clear", "download_script"] },
        results: {
          type: "array",
          items: { type: "integer", minimum: 1, maximum: MAX_LAST_RESULTS },
          maxItems: MAX_ITEMS_PER_CALL,
          description: "Result numbers from the latest search (action 'add').",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          maxItems: MAX_ITEMS_PER_CALL,
          description: "Model paths (actions 'add' and 'remove').",
        },
        directory: { type: "string", description: "Target folder of the script (action 'download_script')." },
      },
      required: ["action"],
    },
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function fail(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Tool-level failure: reported inside a normal result so the model can read and react to it. */
function toolError(message: string): { content: { type: "text"; text: string }[]; isError: true } {
  return { content: [{ type: "text", text: message }], isError: true };
}

function bump(state: SessionState): void {
  state.revision += 1;
}

function formatSize(bytes: number | null): string {
  if (bytes === null) return "unknown size";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Writes a length without useless zeros. */
function mm(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** "3.1 x 2.25 mm, 1.6 mm high", with what goes below the board and a warning when the measure is not complete. */
function formatDimensions(size: ModelSize): string {
  const below = size.bottom < -0.05 ? `, ${mm(-size.bottom)} mm below the board` : "";
  return `${mm(size.length)} x ${mm(size.width)} mm, ${mm(size.height)} mm high${below}${size.incomplete ? " (some faces were not measured)" : ""}`;
}

/** One line about the author, the fidelity and the source of a model. */
function formatOrigin(origin: ModelOrigin): string {
  const author = origin.author === "sctg" ? "SCTG Development" : "KiCad Libraries";
  return [`Origin: ${author}, ${origin.license}`, origin.fidelity, origin.source].filter(Boolean).join("; ");
}

/** Reads the size limits of a search; `null` when one is not a positive number. */
function readSizeLimits(args: Record<string, unknown>): SizeLimits | null {
  const sizes: SizeLimits = {};
  for (const [argument, name] of [["max_length", "maxLength"], ["max_width", "maxWidth"], ["max_height", "maxHeight"]] as const) {
    const value = args[argument];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
    sizes[name] = value;
  }
  return sizes;
}

/** Reads an optional array argument as strings; `null` when present but malformed. */
function readStrings(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS_PER_CALL) return null;
  return value.every((item) => typeof item === "string") ? (value as string[]) : null;
}

/** Reads an optional array argument as integers; `null` when present but malformed. */
function readIntegers(value: unknown): number[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS_PER_CALL) return null;
  return value.every((item) => Number.isInteger(item)) ? (value as number[]) : null;
}

/** Implements `search_3d_models`. Remembers the results so they can be shortlisted by rank. */
async function runSearchTool(args: Record<string, unknown>, deps: McpDeps, state: SessionState): Promise<unknown> {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
    return toolError(`'query' must be a non-empty string of at most ${MAX_QUERY_LENGTH} characters.`);
  }
  const requested = typeof args.limit === "number" && Number.isInteger(args.limit) ? args.limit : DEFAULT_LIMIT;
  const limit = Math.min(Math.max(requested, 1), MAX_LIMIT);

  const sizes = readSizeLimits(args);
  if (!sizes) return toolError("'max_length', 'max_width' and 'max_height' must be positive numbers, in millimetres.");

  const hits = await deps.searchModels(query, limit, sizes);
  const results: SearchResult[] = hits.map((hit) => ({
    ...hit,
    url: deps.buildModelUrl(hit.path),
    ...(hit.size ? { previewUrl: deps.buildPreviewUrl(hit.path) } : {}),
  }));

  state.lastResults = results.slice(0, MAX_LAST_RESULTS).map((r) => ({ path: r.path, sizeBytes: r.sizeBytes }));
  bump(state);

  if (results.length === 0) {
    return { content: [{ type: "text", text: `No model found for "${query}".` }], structuredContent: { results } };
  }
  const lines = results.map((r, index) => {
    const description = r.description ? `\n   ${r.description}` : "";
    const dimensions = r.size ? `\n   ${formatDimensions(r.size)}` : "";
    // Only our own models: repeating "KiCad" on every line would teach nothing.
    const origin = r.origin?.author === "sctg" ? `\n   ${formatOrigin(r.origin)}` : "";
    return `${index + 1}. ${r.path} (${formatSize(r.sizeBytes)}, score ${r.score})${description}${dimensions}${origin}\n   ${r.url}`;
  });
  return {
    content: [{ type: "text", text: `Found ${results.length} model(s) for "${query}":\n${lines.join("\n")}` }],
    structuredContent: { results },
  };
}

/** Implements `get_3d_model`. */
async function runGetModelTool(args: Record<string, unknown>, deps: McpDeps): Promise<unknown> {
  const path = typeof args.path === "string" ? args.path : "";
  if (!isValidModelPath(path)) {
    return toolError("'path' must look like '<Library>.3dshapes/<File>.step' (as returned by search_3d_models).");
  }
  const record = await deps.getModelRecord(path);
  // A model published before the library files were written again still has its STEP file.
  const info = record ?? (await deps.getModelInfo(path));
  if (!info) return toolError(`No model found at '${path}'.`);

  const exactPath = record?.path ?? path;
  const url = deps.buildModelUrl(exactPath);
  const fileName = exactPath.split("/")[1] ?? "model.step";
  const picture = args.picture === false ? null : await deps.readPreview(exactPath);
  const lines = [
    `${exactPath} (${formatSize(info.sizeBytes)})`,
    record?.description,
    record?.size && `Dimensions: ${formatDimensions(record.size)}`,
    record && formatOrigin(record.origin),
    `Download: ${url}`,
    // The name comes from the caller when the library files do not know the model: never trust it in a shell.
    `Shell: curl -fL -o ${shellQuote(fileName)} ${shellQuote(url)}`,
  ];
  return {
    content: [
      { type: "text", text: lines.filter(Boolean).join("\n") },
      ...(picture ? [{ type: "image", data: picture, mimeType: "image/webp" }] : []),
    ],
    structuredContent: {
      ...(record ?? {}),
      path: exactPath,
      url,
      sizeBytes: info.sizeBytes,
      ...(picture ? { previewUrl: deps.buildPreviewUrl(exactPath) } : {}),
    },
  };
}

/** Says how a footprint places its model, when it is not simply at its origin. */
function formatPlacement({ offset, rotate, scale }: FootprintModel): string {
  const parts = [offset && `offset ${offset.join(" ")} mm`, rotate && `rotate ${rotate.join(" ")} deg`, scale && `scale ${scale.join(" ")}`];
  const text = parts.filter(Boolean).join(", ");
  return text ? ` [${text}]` : "";
}

/**
 * Words to search for when a footprint has no exact model.
 *
 * The library name is kept: `Relay_SMD` says what the part is, which a bare order code never does.
 */
function footprintQuery(id: string): string {
  const { library, name } = splitFootprintId(id);
  return splitIdentifier(`${library ?? ""} ${name}`).join(" ").slice(0, MAX_QUERY_LENGTH);
}

/** Implements `match_footprints`. */
async function runMatchTool(args: Record<string, unknown>, deps: McpDeps, state: SessionState): Promise<unknown> {
  const { footprints } = args;
  if (
    !Array.isArray(footprints) ||
    footprints.length === 0 ||
    footprints.length > MAX_FOOTPRINTS ||
    !footprints.every((id) => typeof id === "string" && id.trim() !== "" && id.length <= MAX_FOOTPRINT_CHARS)
  ) {
    return toolError(`'footprints' must be an array of 1 to ${MAX_FOOTPRINTS} names of at most ${MAX_FOOTPRINT_CHARS} characters.`);
  }
  // A board repeats the same footprints many times: answer once for each.
  const matches = await deps.matchFootprints([...new Set(footprints as string[])]);

  const lacking = matches.filter((m) => m.status === "missing_model" || m.status === "unknown");
  const asked = args.suggest === false ? [] : lacking.slice(0, MAX_SUGGESTED_FOOTPRINTS);
  const suggestions = new Map<string, (SearchHit & { differences: string[] })[]>();
  let searchFailed = false;
  await Promise.all(
    asked.map(async ({ footprint }) => {
      const query = footprintQuery(footprint);
      if (!query) return;
      try {
        const candidates = await deps.searchModels(query, SUBSTITUTE_CANDIDATES, {});
        suggestions.set(footprint, rankSubstitutes(splitFootprintId(footprint).name, candidates, SUGGESTIONS_PER_FOOTPRINT));
      } catch (error) {
        // The exact answers do not need the search: give them even when it is asleep.
        console.error("Suggestion failure", error);
        searchFailed = true;
      }
    }),
  );

  const results = matches.map(({ footprint, status, record }) => ({
    footprint,
    status,
    ...(record && record.library !== splitFootprintId(footprint).library ? { library: record.library } : {}),
    models: (record?.models ?? []).map((model) => (model.path ? { ...model, url: deps.buildModelUrl(model.path) } : model)),
    ...(suggestions.has(footprint)
      ? { suggestions: suggestions.get(footprint)?.map(({ path, score, size, differences }) => ({ path, score, size, differences, url: deps.buildModelUrl(path) })) }
      : {}),
  }));

  const titles = { found: "Found", missing_model: "Known footprint, model missing", no_model: "No model on purpose", unknown: "Unknown footprint" };
  const sections = (Object.keys(titles) as (keyof typeof titles)[]).flatMap((status) => {
    const group = results.filter((result) => result.status === status);
    if (group.length === 0) return [];
    const lines = group.map((result) => {
      const models = result.models.filter((m) => m.path).map((m) => `${m.path}${formatPlacement(m)}`).join(" + ");
      const near = (result.suggestions ?? []).map((s) => {
        const facts = [s.size && formatDimensions(s.size), s.differences.length > 0 && `DIFFERS: ${s.differences.join(", ")}`].filter(Boolean);
        return `\n    near: ${s.path}${facts.length > 0 ? ` (${facts.join("; ")})` : ""}`;
      }).join("");
      return `- ${result.footprint}${models ? ` -> ${models}` : ""}${near}`;
    });
    return [`${titles[status]} (${group.length}):\n${lines.join("\n")}`];
  });

  const notes: string[] = [];
  if (suggestions.size > 0) notes.push("The near models are guesses from the name: compare their dimensions with the data sheet.");
  if (args.suggest !== false && lacking.length > asked.length) {
    notes.push(`Suggestions were made for the first ${asked.length} of ${lacking.length} footprints without model.`);
  }
  if (searchFailed) notes.push("Some suggestions are missing: the search did not answer.");

  if (args.add_to_shortlist === true) {
    const paths = new Set(matches.flatMap((m) => (m.status === "found" ? (m.record?.models ?? []) : [])).flatMap((m) => m.path ?? []));
    const fresh = [...paths].filter((path) => !state.shortlist.some((item) => item.path === path));
    const kept = fresh.slice(0, MAX_SHORTLIST_ITEMS - state.shortlist.length);
    state.shortlist.push(...kept.map((path) => ({ path, sizeBytes: null, addedAt: Date.now() })));
    if (kept.length > 0) bump(state);
    notes.push(`Shortlist: ${kept.length} added, ${state.shortlist.length} in total.`);
    if (kept.length < fresh.length) notes.push(`${fresh.length - kept.length} did not fit (${MAX_SHORTLIST_ITEMS} at most).`);
  }

  return {
    content: [{ type: "text", text: [...sections, ...notes].join("\n\n") }],
    structuredContent: { results },
  };
}

/** Builds the standard answer of the shortlist tool: a text summary plus the structured list. */
function shortlistReply(state: SessionState, headline: string): unknown {
  const known = state.shortlist.filter((item) => item.sizeBytes !== null);
  const total = known.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0);
  const unknown = state.shortlist.length - known.length;
  const lines = state.shortlist.map((item, index) => `${index + 1}. ${item.path} (${formatSize(item.sizeBytes)})`);
  // Sizes can be unknown (the runtime may not report Content-Length); never present a partial sum as the total.
  const totalLine =
    known.length === 0 ? "" : `\nTotal: ${formatSize(total)}${unknown > 0 ? ` (+ ${unknown} of unknown size)` : ""}`;
  const body = lines.length > 0 ? `\n${lines.join("\n")}${totalLine}` : "";
  return {
    content: [{ type: "text", text: `${headline} Shortlist: ${state.shortlist.length} model(s).${body}` }],
    structuredContent: { shortlist: state.shortlist },
  };
}

/** `manage_shortlist` / `add`: accepts search-result ranks and explicit paths. */
async function addToShortlist(args: Record<string, unknown>, deps: McpDeps, state: SessionState): Promise<unknown> {
  const ranks = readIntegers(args.results);
  const paths = readStrings(args.paths);
  if (ranks === null || paths === null) {
    return toolError(`'results' and 'paths' must be arrays of at most ${MAX_ITEMS_PER_CALL} integers / strings.`);
  }
  if (ranks.length === 0 && paths.length === 0) return toolError("Provide 'results' and/or 'paths' to add.");

  const candidates: RememberedResult[] = [];
  const problems: string[] = [];

  for (const rank of ranks) {
    const remembered = state.lastResults[rank - 1];
    if (remembered) candidates.push(remembered);
    else problems.push(`result ${rank} does not exist in the latest search`);
  }

  // Explicit paths are verified against the asset store, in parallel (bounded by MAX_ITEMS_PER_CALL).
  const checked = await Promise.all(
    paths.map(async (path): Promise<RememberedResult | string> => {
      if (!isValidModelPath(path)) return `'${path}' is not a valid model path`;
      const info = await deps.getModelInfo(path);
      if (!info) return `'${path}' was not found`;
      const known = state.lastResults.find((r) => r.path === path);
      return { path, sizeBytes: known?.sizeBytes ?? info.sizeBytes };
    }),
  );
  for (const entry of checked) {
    if (typeof entry === "string") problems.push(entry);
    else candidates.push(entry);
  }

  const added: string[] = [];
  const duplicates: string[] = [];
  for (const candidate of candidates) {
    if (state.shortlist.some((item) => item.path === candidate.path) || added.includes(candidate.path)) {
      duplicates.push(candidate.path);
      continue;
    }
    if (state.shortlist.length >= MAX_SHORTLIST_ITEMS) {
      problems.push(`the shortlist is full (${MAX_SHORTLIST_ITEMS} models)`);
      break;
    }
    state.shortlist.push({ path: candidate.path, sizeBytes: candidate.sizeBytes, addedAt: Date.now() });
    added.push(candidate.path);
  }
  if (added.length > 0) bump(state);

  const notes = [
    `Added ${added.length}.`,
    duplicates.length > 0 ? `Already present: ${duplicates.length}.` : "",
    problems.length > 0 ? `Problems: ${problems.join("; ")}.` : "",
  ].filter(Boolean);
  const reply = shortlistReply(state, notes.join(" ")) as { isError?: boolean };
  if (added.length === 0 && duplicates.length === 0) reply.isError = true;
  return reply;
}

/** Implements `manage_shortlist`. */
async function runShortlistTool(args: Record<string, unknown>, deps: McpDeps, state: SessionState): Promise<unknown> {
  switch (args.action) {
    case "add":
      return addToShortlist(args, deps, state);
    case "remove": {
      const paths = readStrings(args.paths);
      if (paths === null || paths.length === 0) return toolError("'paths' must be a non-empty array of model paths.");
      const before = state.shortlist.length;
      state.shortlist = state.shortlist.filter((item) => !paths.includes(item.path));
      const removed = before - state.shortlist.length;
      if (removed > 0) bump(state);
      return shortlistReply(state, `Removed ${removed}.`);
    }
    case "list":
      return shortlistReply(state, "");
    case "clear": {
      const removed = state.shortlist.length;
      state.shortlist = [];
      if (removed > 0) bump(state);
      return shortlistReply(state, `Cleared ${removed}.`);
    }
    case "download_script": {
      if (state.shortlist.length === 0) return toolError("The shortlist is empty; add models first.");
      const directory = typeof args.directory === "string" ? args.directory : DEFAULT_SCRIPT_DIRECTORY;
      if (!isSafeRelativeDirectory(directory)) {
        return toolError("'directory' must be a simple relative folder name (letters, digits, '_', '-', '.', '/'; no '..').");
      }
      const commands = state.shortlist.map(
        (item) => `curl -fL --create-dirs -o ${shellQuote(`${directory}/${item.path}`)} ${shellQuote(deps.buildModelUrl(item.path))}`,
      );
      const script = ["#!/bin/sh", `# KiCad 3D models shortlist: ${commands.length} file(s)`, "set -eu", ...commands].join("\n");
      return {
        content: [{ type: "text", text: script }],
        structuredContent: { script, files: state.shortlist.map((item) => item.path) },
      };
    }
    default:
      return toolError("'action' must be one of: add, remove, list, clear, download_script.");
  }
}

/**
 * Removes `structuredContent` for clients that negotiated a protocol revision
 * older than the one that introduced it. The text content carries the same data.
 */
function finalizeResult(result: unknown, state: SessionState): unknown {
  if (!isRecord(result) || !("structuredContent" in result)) return result;
  if (state.protocolVersion >= STRUCTURED_CONTENT_SINCE) return result;
  const { structuredContent: _dropped, ...rest } = result;
  return rest;
}

/**
 * Handles one JSON-RPC message of a session.
 *
 * @param message Parsed JSON body (untrusted).
 * @param deps Host services (search, file lookup, URL builder, rate budget).
 * @param state Mutable session state; mutated in place, `revision` is bumped on change.
 * @returns The response to send, or `null` when none is due (notifications and
 *   client responses must not be answered).
 */
export async function handleMcpMessage(
  message: unknown,
  deps: McpDeps,
  state: SessionState,
): Promise<JsonRpcResponse | null> {
  if (!isRecord(message) || message.jsonrpc !== "2.0") return fail(null, -32600, "Invalid Request");

  const hasId = typeof message.id === "string" || typeof message.id === "number";
  if (typeof message.method !== "string") {
    // A client response to a server-initiated request. We never send any.
    return hasId && ("result" in message || "error" in message) ? null : fail(null, -32600, "Invalid Request");
  }
  if (!hasId) return null; // Notification: no answer allowed.

  const id = message.id as string | number;
  const params = isRecord(message.params) ? message.params : {};

  try {
    switch (message.method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const supported = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested);
        state.protocolVersion = supported ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
        const clientInfo = isRecord(params.clientInfo) ? params.clientInfo : {};
        state.clientName = typeof clientInfo.name === "string" ? clientInfo.name.slice(0, 100) : null;
        bump(state);
        return ok(id, {
          protocolVersion: state.protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, { tools: TOOLS });
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const args = isRecord(params.arguments) ? params.arguments : {};
        const runner =
          name === "search_3d_models"
            ? runSearchTool
            : name === "get_3d_model"
              ? runGetModelTool
              : name === "match_footprints"
                ? runMatchTool
                : name === "manage_shortlist"
                  ? runShortlistTool
                  : null;
        if (!runner) return fail(id, -32602, `Unknown tool: ${name || "(missing name)"}`);

        // Throttle only real work: listing tools or pinging stays free.
        const budget = deps.checkToolBudget();
        if (!budget.allowed) {
          return ok(
            id,
            toolError(`Rate limit reached for this session. Retry in about ${budget.retryAfterSeconds} second(s).`),
          );
        }
        return ok(id, finalizeResult(await guardTool(() => runner(args, deps, state)), state));
      }
      default:
        return fail(id, -32601, `Method not found: ${message.method}`);
    }
  } catch (error) {
    console.error("Unhandled MCP error", error);
    return fail(id, -32603, "Internal error");
  }
}

/**
 * Converts exceptions raised by a tool into an `isError` tool result.
 * Only {@link PublicError} messages are forwarded; anything else is logged and
 * replaced by a generic text so internals never reach the client.
 */
async function guardTool(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PublicError) return toolError(error.message);
    console.error("Tool failure", error);
    return toolError("The search backend failed. Please try again later.");
  }
}
