import { Button, Toast } from "@heroui/react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Footer } from "./components/Footer";
import { McpHint } from "./components/McpHint";
import { Prompt } from "./components/Prompt";
import { Results, type SearchState } from "./components/Results";
import type { ModelSource } from "./components/ViewerPanel";
import { Welcome } from "./components/Welcome";
import { searchModels, type SearchResult } from "./lib/api";
import { isValidModelPath } from "../src/shared/paths";

// Three.js and the STEP viewer are loaded on demand: the search box is usable before they arrive.
const ViewerPanel = lazy(() => import("./components/ViewerPanel").then((module) => ({ default: module.ViewerPanel })));

/** Queries offered before the first search, one per kind of part and language. */
const SUGGESTIONS = ["condensateur 1206", "USB-C receptacle", "JST XH 4 pin", "bornier 5,08 mm", "SOIC-8", "ESP32 module"] as const;

/** Reads the search and model from the page URL, so links can be shared. */
function readUrlState(): { q: string; model: string | null } {
  const params = new URLSearchParams(location.search);
  const model = params.get("m");
  return { q: params.get("q") ?? "", model: model !== null && isValidModelPath(model) ? model : null };
}

/** Writes the state to the URL without adding a history entry per keystroke. */
function writeUrlState(q: string, model: string | null): void {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (model) params.set("m", model);
  const query = params.toString();
  history.replaceState(null, "", query ? `?${query}` : location.pathname);
}

/**
 * Root component: owns the search state and which model is previewed. The URL
 * mirrors both (`?q=…&m=…`), so a search or a model can be bookmarked or shared.
 */
export function App() {
  const initial = useRef(readUrlState());
  const [text, setText] = useState(initial.current.q);
  const [search, setSearch] = useState<SearchState>({ phase: "idle" });
  const [source, setSource] = useState<ModelSource | null>(
    initial.current.model ? { kind: "catalog", path: initial.current.model, name: initial.current.model } : null,
  );
  const [sizeBytes, setSizeBytes] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const promptRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const lastQuery = useRef(initial.current.q);

  const selectedPath = source?.kind === "catalog" ? source.path : null;

  /**
   * Opens a result in the viewer.
   * @param reveal Scroll the viewer into view on narrow screens. Only an explicit
   *   choice does that: opening the first hit after a search must not pull the
   *   user away from the list they just asked for.
   */
  const openResult = useCallback((result: SearchResult, reveal: boolean) => {
    setSource({ kind: "catalog", path: result.path, name: result.name });
    setSizeBytes(result.sizeBytes);
    writeUrlState(lastQuery.current, result.path);
    if (reveal && window.matchMedia("(max-width: 1023px)").matches) viewerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const runSearch = useCallback(
    async (raw: string, autoOpen: boolean): Promise<void> => {
      const query = raw.trim();
      if (!query) return;
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      lastQuery.current = query;
      setSearch({ phase: "loading", query });
      try {
        const outcome = await searchModels(query, controller.signal);
        if (controller.signal.aborted) return;
        setSearch({ phase: "done", query, ...outcome });
        const first = outcome.results[0];
        if (autoOpen && first) openResult(first, false);
        else writeUrlState(query, selectedPathRef.current);
      } catch (error) {
        if (controller.signal.aborted) return;
        setSearch({ phase: "error", query, error: error instanceof Error ? error : new Error(String(error)) });
      }
    },
    [openResult],
  );

  // The URL restore must not auto-open the first hit: the shared link names the model.
  const selectedPathRef = useRef<string | null>(selectedPath);
  selectedPathRef.current = selectedPath;
  useEffect(() => {
    if (initial.current.q) void runSearch(initial.current.q, initial.current.model === null);
    return () => abort.current?.abort();
  }, [runSearch]);

  // "/" focuses the prompt from anywhere, like a command palette.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing = target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        promptRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openFile = useCallback((file: File) => {
    setSource({ kind: "file", file });
    setSizeBytes(file.size);
    writeUrlState(lastQuery.current, null);
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh max-w-[100rem] flex-col gap-5 p-3 pt-4 sm:p-5 lg:h-dvh">
      <Welcome />

      <main className="grid min-h-0 flex-1 gap-5 lg:grid-cols-[minmax(24rem,34rem)_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col gap-5 lg:overflow-y-auto lg:pr-2">
          <div
            onKeyDown={(event) => {
              // Down arrow from the prompt jumps into the list, like a terminal menu.
              if (event.key === "ArrowDown") document.querySelector<HTMLElement>('[role="listbox"]')?.focus();
            }}
          >
            <Prompt ref={promptRef} value={text} onChange={setText} onSubmit={(value) => void runSearch(value, true)} />
          </div>

          {search.phase === "idle" && (
            <div className="flex flex-wrap items-center gap-2 text-dim">
              <span>Try:</span>
              {SUGGESTIONS.map((suggestion) => (
                <Button
                  key={suggestion}
                  size="sm"
                  variant="ghost"
                  className="text-suggestion"
                  onPress={() => {
                    setText(suggestion);
                    void runSearch(suggestion, true);
                  }}
                >
                  {suggestion}
                </Button>
              ))}
            </div>
          )}

          <Results state={search} selectedPath={selectedPath} onSelect={(result) => openResult(result, true)} onRetry={() => void runSearch(lastQuery.current, false)} />

          <div className="mt-auto pt-2">
            <McpHint endpoint={`${location.origin}/mcp`} />
          </div>
        </div>

        <div ref={viewerRef} className="flex min-h-0 flex-col pt-2 lg:pt-0">
          <Suspense fallback={<div className="p-4 text-dim">Loading the viewer…</div>}>
            <ViewerPanel source={source} sizeBytes={sizeBytes} onOpenFile={openFile} />
          </Suspense>
        </div>
      </main>

      <Footer />
      <Toast.Provider placement="bottom end" />
    </div>
  );
}
