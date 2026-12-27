import { describe, expect, it } from "vitest";
import { handleMcpMessage, type McpDeps } from "../src/mcp";
import type { FootprintMatch } from "../src/library";
import type { ModelRecord } from "../src/shared/types";
import { BackendWakingError } from "../src/shared/errors";
import { createSessionState, MAX_SHORTLIST_ITEMS, type SessionState } from "../src/shared/session-state";

const HIT = {
  path: "Capacitor_SMD.3dshapes/C_1206_3216Metric.step",
  library: "Capacitor_SMD",
  name: "C_1206_3216Metric",
  description: "Capacitor SMD 1206",
  tags: ["capacitor"],
  sizeBytes: 20480,
  score: 0.9,
};
const HIT2 = { ...HIT, path: "Capacitor_SMD.3dshapes/C_0805_2012Metric.step", name: "C_0805_2012Metric", sizeBytes: 10240 };

const SIZE = { length: 3.2, width: 1.6, height: 1.25, bottom: 0, originOffset: [0, 0] as [number, number] };
const RECORD: ModelRecord = {
  path: HIT.path,
  sizeBytes: 20480,
  description: HIT.description,
  size: SIZE,
  origin: { author: "sctg", license: "CC-BY-SA-4.0", fidelity: "detailed", source: "data sheet" },
};
const MATCHES: Record<string, FootprintMatch> = {
  "Capacitor_SMD:C_1206_3216Metric": {
    footprint: "Capacitor_SMD:C_1206_3216Metric",
    status: "found",
    record: { library: "Capacitor_SMD", name: "C_1206_3216Metric", models: [{ path: HIT.path, rotate: [0, 0, 90] }] },
  },
  "Relay:Lost": {
    footprint: "Relay:Lost",
    status: "missing_model",
    record: { library: "Relay", name: "Lost", models: [{ path: null, reference: "Relay.3dshapes/Lost.step" }] },
  },
  "TestPoint:Pad": {
    footprint: "TestPoint:Pad",
    status: "no_model",
    record: { library: "TestPoint", name: "Pad", models: [] },
  },
};

function makeDeps(overrides: Partial<McpDeps> = {}): McpDeps {
  const known = new Map([[HIT.path, 20480], [HIT2.path, 10240]]);
  return {
    searchModels: async () => [HIT, HIT2],
    getModelInfo: async (path) => (known.has(path) ? { sizeBytes: known.get(path) ?? null } : null),
    getModelRecord: async (path) => (path === HIT.path ? RECORD : null),
    matchFootprints: async (ids) => ids.map((footprint) => MATCHES[footprint] ?? { footprint, status: "unknown" }),
    readPreview: async () => "UE5H",
    buildModelUrl: (path) => `https://example.test/models/${path}`,
    buildPreviewUrl: (path) => `https://example.test/previews/${path}.webp`,
    checkToolBudget: () => ({ allowed: true }),
    ...overrides,
  };
}

const newState = (): SessionState => createSessionState(0);

const call = (name: string, args: unknown, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

/** Extracts the first text block of a tool result. */
function textOf(response: Awaited<ReturnType<typeof handleMcpMessage>>): string {
  return (response?.result as { content: { text: string }[] }).content[0]?.text ?? "";
}

describe("session handshake", () => {
  it("negotiates and stores the protocol version and the client name", async () => {
    const state = newState();
    const response = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", clientInfo: { name: "claude-code" } },
      },
      makeDeps(),
      state,
    );
    expect((response?.result as { protocolVersion: string }).protocolVersion).toBe("2025-03-26");
    expect(state.protocolVersion).toBe("2025-03-26");
    expect(state.clientName).toBe("claude-code");
    expect(state.revision).toBeGreaterThan(0);
  });

  it("falls back to the newest version for an unknown request", async () => {
    const state = newState();
    await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }, makeDeps(), state);
    expect(state.protocolVersion).toBe("2025-06-18");
  });

  it("answers nothing to notifications", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, makeDeps(), newState())).toBeNull();
  });

  it("lists the tools", async () => {
    const response = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, makeDeps(), newState());
    const names = (response?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(names).toEqual(["search_3d_models", "get_3d_model", "match_footprints", "manage_shortlist"]);
  });

  it("returns JSON-RPC errors for unknown methods and tools", async () => {
    const method = await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "nope" }, makeDeps(), newState());
    expect(method?.error?.code).toBe(-32601);
    const tool = await handleMcpMessage(call("nope", {}), makeDeps(), newState());
    expect(tool?.error?.code).toBe(-32602);
  });
});

describe("search_3d_models", () => {
  it("attaches download URLs and remembers the results in the session", async () => {
    const state = newState();
    state.protocolVersion = "2025-06-18"; // structuredContent is only sent from this revision on
    const response = await handleMcpMessage(call("search_3d_models", { query: "capacitor 1206" }), makeDeps(), state);
    const result = response?.result as { structuredContent: { results: { url: string }[] } };
    expect(result.structuredContent.results[0]?.url).toBe(`https://example.test/models/${HIT.path}`);
    expect(state.lastResults.map((r) => r.path)).toEqual([HIT.path, HIT2.path]);
  });

  it("reports an empty query as a tool error, not a protocol error", async () => {
    const response = await handleMcpMessage(call("search_3d_models", { query: "  " }), makeDeps(), newState());
    expect(response?.error).toBeUndefined();
    expect((response?.result as { isError: boolean }).isError).toBe(true);
  });

  it("forwards public backend errors and hides internal ones", async () => {
    const waking = makeDeps({ searchModels: async () => { throw new BackendWakingError(); } });
    expect(textOf(await handleMcpMessage(call("search_3d_models", { query: "x" }), waking, newState()))).toContain("waking up");

    const broken = makeDeps({ searchModels: async () => { throw new Error("secret upstream detail"); } });
    expect(textOf(await handleMcpMessage(call("search_3d_models", { query: "x" }), broken, newState()))).not.toContain("secret");
  });

  it("drops structuredContent for clients on an older protocol revision", async () => {
    const state = newState();
    state.protocolVersion = "2024-11-05";
    const response = await handleMcpMessage(call("search_3d_models", { query: "x" }), makeDeps(), state);
    expect(response?.result).not.toHaveProperty("structuredContent");
    expect(textOf(response)).toContain(HIT.path);
  });
});

describe("get_3d_model", () => {
  it("rejects path traversal", async () => {
    const response = await handleMcpMessage(call("get_3d_model", { path: "../../etc/passwd" }), makeDeps(), newState());
    expect((response?.result as { isError: boolean }).isError).toBe(true);
  });

  it("returns the download link of an existing model", async () => {
    const response = await handleMcpMessage(call("get_3d_model", { path: HIT.path }), makeDeps(), newState());
    expect(textOf(response)).toContain("https://example.test/models/");
  });
});

describe("manage_shortlist", () => {
  async function searchThenAdd(state: SessionState, args: Record<string, unknown>) {
    await handleMcpMessage(call("search_3d_models", { query: "capacitor" }), makeDeps(), state);
    return handleMcpMessage(call("manage_shortlist", { action: "add", ...args }), makeDeps(), state);
  }

  it("adds results by their rank in the latest search", async () => {
    const state = newState();
    await searchThenAdd(state, { results: [2] });
    expect(state.shortlist.map((i) => i.path)).toEqual([HIT2.path]);
    expect(state.shortlist[0]?.sizeBytes).toBe(10240);
  });

  it("adds explicit paths after checking they exist, and reports problems", async () => {
    const state = newState();
    const response = await handleMcpMessage(
      call("manage_shortlist", { action: "add", paths: [HIT.path, "Foo.3dshapes/missing.step", "../bad"] }),
      makeDeps(),
      state,
    );
    expect(state.shortlist.map((i) => i.path)).toEqual([HIT.path]);
    expect(textOf(response)).toContain("was not found");
    expect(textOf(response)).toContain("not a valid model path");
  });

  it("ignores duplicates and out-of-range ranks", async () => {
    const state = newState();
    await searchThenAdd(state, { results: [1] });
    const response = await searchThenAdd(state, { results: [1, 9] });
    expect(state.shortlist).toHaveLength(1);
    expect(textOf(response)).toContain("does not exist in the latest search");
  });

  it("enforces the shortlist size cap", async () => {
    const state = newState();
    for (let i = 0; i < MAX_SHORTLIST_ITEMS; i++) {
      state.shortlist.push({ path: `L.3dshapes/M${i}.step`, sizeBytes: 1, addedAt: 0 });
    }
    const response = await searchThenAdd(state, { results: [1] });
    expect(state.shortlist).toHaveLength(MAX_SHORTLIST_ITEMS);
    expect((response?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("removes and clears", async () => {
    const state = newState();
    await searchThenAdd(state, { results: [1, 2] });
    await handleMcpMessage(call("manage_shortlist", { action: "remove", paths: [HIT.path] }), makeDeps(), state);
    expect(state.shortlist.map((i) => i.path)).toEqual([HIT2.path]);
    await handleMcpMessage(call("manage_shortlist", { action: "clear" }), makeDeps(), state);
    expect(state.shortlist).toEqual([]);
  });

  it("bumps the revision only when something changed", async () => {
    const state = newState();
    const before = state.revision;
    await handleMcpMessage(call("manage_shortlist", { action: "list" }), makeDeps(), state);
    expect(state.revision).toBe(before);
  });

  it("generates a quoted download script that keeps the KiCad layout", async () => {
    const state = newState();
    await searchThenAdd(state, { results: [1] });
    const response = await handleMcpMessage(call("manage_shortlist", { action: "download_script", directory: "models3d" }), makeDeps(), state);
    const script = textOf(response);
    expect(script).toContain("#!/bin/sh");
    expect(script).toContain(`curl -fL --create-dirs -o 'models3d/${HIT.path}' 'https://example.test/models/${HIT.path}'`);
  });

  it("rejects an unsafe script directory and an empty shortlist", async () => {
    const empty = await handleMcpMessage(call("manage_shortlist", { action: "download_script" }), makeDeps(), newState());
    expect((empty?.result as { isError: boolean }).isError).toBe(true);

    const state = newState();
    await searchThenAdd(state, { results: [1] });
    const unsafe = await handleMcpMessage(call("manage_shortlist", { action: "download_script", directory: "../../etc" }), makeDeps(), state);
    expect((unsafe?.result as { isError: boolean }).isError).toBe(true);
  });

  it("rejects an unknown action", async () => {
    const response = await handleMcpMessage(call("manage_shortlist", { action: "explode" }), makeDeps(), newState());
    expect((response?.result as { isError: boolean }).isError).toBe(true);
  });
});

describe("per-session rate budget", () => {
  it("blocks tool calls when the budget is exhausted but keeps cheap methods free", async () => {
    let calls = 0;
    const deps = makeDeps({
      checkToolBudget: () => {
        calls++;
        return { allowed: false, retryAfterSeconds: 7 };
      },
    });
    const blocked = await handleMcpMessage(call("search_3d_models", { query: "x" }), deps, newState());
    expect(textOf(blocked)).toContain("Retry in about 7 second");
    expect((blocked?.result as { isError: boolean }).isError).toBe(true);

    await handleMcpMessage({ jsonrpc: "2.0", id: 5, method: "tools/list" }, deps, newState());
    await handleMcpMessage({ jsonrpc: "2.0", id: 6, method: "ping" }, deps, newState());
    expect(calls).toBe(1);
  });
});

describe("dimensions, origin and picture", () => {
  it("passes the size limits to the search and shows the dimensions", async () => {
    const asked: unknown[] = [];
    const deps = makeDeps({ searchModels: async (...parameters) => { asked.push(parameters); return [{ ...HIT, size: SIZE }]; } });
    const response = await handleMcpMessage(call("search_3d_models", { query: "capacitor", max_height: 1.5 }), deps, newState());
    expect(asked).toEqual([["capacitor", 5, { maxHeight: 1.5 }]]);
    expect(textOf(response)).toContain("3.2 x 1.6 mm, 1.25 mm high");
  });

  it.each([0, -1, "2", Number.NaN])("refuses the limit %s", async (max_height) => {
    const response = await handleMcpMessage(call("search_3d_models", { query: "x", max_height }), makeDeps(), newState());
    expect((response?.result as { isError: boolean }).isError).toBe(true);
  });

  it("joins the picture and names the author", async () => {
    const response = await handleMcpMessage(call("get_3d_model", { path: HIT.path }), makeDeps(), newState());
    const content = (response?.result as { content: { type: string; data?: string }[] }).content;
    expect(content[1]).toEqual({ type: "image", data: "UE5H", mimeType: "image/webp" });
    expect(textOf(response)).toContain("SCTG Development");
    expect(textOf(response)).toContain("detailed");
  });

  it("leaves the picture out on request, and works for a model without record", async () => {
    const response = await handleMcpMessage(call("get_3d_model", { path: HIT2.path, picture: false }), makeDeps(), newState());
    expect((response?.result as { content: unknown[] }).content).toHaveLength(1);
    expect(textOf(response)).toContain("Download: ");
  });

  it("quotes the file name in the shell command", async () => {
    const path = "A.3dshapes/a;reboot.step";
    const deps = makeDeps({ getModelInfo: async () => ({ sizeBytes: 1 }) });
    expect(textOf(await handleMcpMessage(call("get_3d_model", { path }), deps, newState()))).toContain("-o 'a;reboot.step'");
  });
});

describe("match_footprints", () => {
  const board = ["Capacitor_SMD:C_1206_3216Metric", "Capacitor_SMD:C_1206_3216Metric", "Relay:Lost", "TestPoint:Pad", "Mine:Part"];

  it("sorts the footprints of a board and suggests only where a model is missing", async () => {
    const asked: string[] = [];
    const deps = makeDeps({ searchModels: async (query) => { asked.push(query); return [HIT2]; } });
    const state = newState();
    state.protocolVersion = "2025-06-18";
    const response = await handleMcpMessage(call("match_footprints", { footprints: board }), deps, state);
    const { results } = (response?.result as { structuredContent: { results: { status: string; suggestions?: unknown[] }[] } }).structuredContent;
    expect(results.map((r) => r.status)).toEqual(["found", "missing_model", "no_model", "unknown"]);
    expect(results.map((r) => r.suggestions?.length ?? 0)).toEqual([0, 1, 0, 1]);
    expect(asked).toEqual(["Relay Lost", "Mine Part"]);
    expect(textOf(response)).toContain("rotate 0 0 90 deg");
    expect(textOf(response)).toContain("guesses");
  });

  it("still gives the exact models when the search is asleep", async () => {
    const deps = makeDeps({ searchModels: async () => { throw new BackendWakingError(); } });
    const response = await handleMcpMessage(call("match_footprints", { footprints: board }), deps, newState());
    expect((response?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(textOf(response)).toContain(HIT.path);
    expect(textOf(response)).toContain("the search did not answer");
  });

  it("asks for at most ten suggestions and says so", async () => {
    let searches = 0;
    const deps = makeDeps({ searchModels: async () => { searches++; return []; } });
    const footprints = Array.from({ length: 30 }, (_, i) => `Mine:Part${i}`);
    const response = await handleMcpMessage(call("match_footprints", { footprints }), deps, newState());
    expect(searches).toBe(10);
    expect(textOf(response)).toContain("first 10 of 30");
  });

  it("keeps the models found in the shortlist, once and within its limit", async () => {
    const state = newState();
    const ask = () => handleMcpMessage(call("match_footprints", { footprints: board, suggest: false, add_to_shortlist: true }), makeDeps(), state);
    await ask();
    await ask();
    expect(state.shortlist.map((item) => item.path)).toEqual([HIT.path]);

    state.shortlist = Array.from({ length: MAX_SHORTLIST_ITEMS }, (_, i) => ({ path: `L.3dshapes/${i}.step`, sizeBytes: 1, addedAt: 0 }));
    expect(textOf(await ask())).toContain("did not fit");
    expect(state.shortlist).toHaveLength(MAX_SHORTLIST_ITEMS);
  });

  it.each([[undefined], [[]], [[""]], [[1]], [Array(201).fill("a")]])("refuses a bad list", async (footprints) => {
    const response = await handleMcpMessage(call("match_footprints", { footprints }), makeDeps(), newState());
    expect((response?.result as { isError: boolean }).isError).toBe(true);
  });
});
