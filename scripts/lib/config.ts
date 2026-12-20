/**
 * Configuration loader for the offline scripts.
 *
 * Single source of truth: non-secret settings are read from the `vars` block of
 * wrangler.jsonc (the same values the Worker uses), secrets from `.dev.vars`
 * or the process environment. This prevents the indexed embedding model from
 * silently differing from the one used at query time.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/** Absolute path of the project root (the folder holding package.json). */
export const PROJECT_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Settings needed to talk to Qdrant from the scripts. */
export interface ScriptConfig {
  qdrantUrl: string;
  qdrantApiKey: string;
  collection: string;
  model: string;
  dimensions: number;
  documentPrefix: string;
  /** Prefix prepended to queries (E5: "query: "); must match the Worker's value. */
  queryPrefix: string;
}

/**
 * Removes `//` and block comments from JSONC text without touching string
 * contents (URLs such as "https://..." contain `//`). Trailing commas are not
 * supported; wrangler.jsonc in this project does not use them.
 */
export function stripJsonComments(text: string): string {
  let result = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    const next = text[i + 1];
    if (inString) {
      result += char;
      if (char === "\\") result += text[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      result += char;
    } else if (char === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      result += "\n";
    } else if (char === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else {
      result += char;
    }
  }
  return result;
}

/** Parses a dotenv-style file (`KEY=value`, `#` comments, optional quotes). */
function parseDotVars(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    values[key] = value;
  }
  return values;
}

/**
 * Loads the configuration. Precedence (highest first): process environment,
 * `.dev.vars`, `wrangler.jsonc` vars.
 *
 * @throws Error when a mandatory value is missing or still a placeholder.
 */
export function loadConfig(): ScriptConfig {
  const wranglerPath = join(PROJECT_ROOT, "wrangler.jsonc");
  const wrangler = JSON.parse(stripJsonComments(readFileSync(wranglerPath, "utf8"))) as {
    vars?: Record<string, string>;
  };
  const devVarsPath = join(PROJECT_ROOT, ".dev.vars");
  const devVars = existsSync(devVarsPath) ? parseDotVars(readFileSync(devVarsPath, "utf8")) : {};
  const merged: Record<string, string | undefined> = { ...wrangler.vars, ...devVars, ...process.env };

  const require = (key: string): string => {
    const value = merged[key];
    if (!value) throw new Error(`Missing configuration value ${key} (wrangler.jsonc vars, .dev.vars or environment).`);
    return value;
  };

  const qdrantUrl = require("QDRANT_URL").replace(/\/+$/, "");
  if (qdrantUrl.includes("REPLACE-ME")) {
    throw new Error("QDRANT_URL in wrangler.jsonc still contains the REPLACE-ME placeholder.");
  }

  return {
    qdrantUrl,
    qdrantApiKey: require("QDRANT_API_KEY"),
    collection: require("QDRANT_COLLECTION"),
    model: require("EMBEDDING_MODEL"),
    dimensions: Number.parseInt(require("EMBEDDING_DIMENSIONS"), 10),
    documentPrefix: merged.EMBEDDING_DOCUMENT_PREFIX ?? "",
    queryPrefix: merged.EMBEDDING_QUERY_PREFIX ?? "",
  };
}
