import { ListBox } from "@heroui/react";
import type { Key } from "react-aria-components";
import { ApiError, describePath, previewUrl, type SearchResult } from "../lib/api";
import { cx, formatDuration, formatSize } from "../lib/format";
import { Spinner, TranscriptLine } from "./Glyphs";

/** State of the search request, as displayed. */
export type SearchState =
  | { phase: "idle" }
  | { phase: "loading"; query: string }
  | { phase: "done"; query: string; results: SearchResult[]; elapsedMs: number }
  | { phase: "error"; query: string; error: Error };

/** Props of {@link Results}. */
interface ResultsProps {
  state: SearchState;
  /** Catalog path of the model open in the viewer. */
  selectedPath: string | null;
  onSelect(result: SearchResult): void;
  onRetry(): void;
}

/** Turns an API error into a sentence that says what to do next. */
function describeError(error: Error): string {
  if (error instanceof ApiError) {
    if (error.status === 503) return "The search backend is waking up. Retry in about 30 seconds.";
    if (error.status === 429) return `Too many searches. Retry in ${error.retryAfter ?? 60} seconds.`;
    return error.message;
  }
  return "Cannot reach the server. Check your connection and retry.";
}

/**
 * The search transcript: the command that ran, its outcome, and the result list.
 * The list is a keyboard-navigable listbox; Enter (or a click) opens a model.
 */
export function Results({ state, selectedPath, onSelect, onRetry }: ResultsProps) {
  if (state.phase === "idle") return null;

  const header = (
    <TranscriptLine kind="action">
      <span className="font-semibold">search</span>
      <span className="text-dim">(</span>
      <span className="text-suggestion">"{state.query}"</span>
      <span className="text-dim">)</span>
    </TranscriptLine>
  );

  if (state.phase === "loading") {
    return (
      <div className="flex flex-col gap-1" aria-live="polite">
        {header}
        <TranscriptLine kind="result" tone="dim">
          <Spinner /> Searching…
        </TranscriptLine>
      </div>
    );
  }

  if (state.phase === "error") {
    return (
      <div className="flex flex-col gap-1" role="alert">
        {header}
        <TranscriptLine kind="result" tone="error">
          {describeError(state.error)}{" "}
          <button type="button" onClick={onRetry} className="text-suggestion underline underline-offset-2 hover:text-foreground">
            retry
          </button>
        </TranscriptLine>
      </div>
    );
  }

  const byPath = new Map(state.results.map((result) => [result.path, result]));
  const handleSelection = (keys: "all" | Set<Key>): void => {
    if (keys === "all") return;
    const [first] = keys;
    const result = typeof first === "string" ? byPath.get(first) : undefined;
    if (result) onSelect(result);
  };

  return (
    <div className="flex flex-col gap-1">
      {header}
      <TranscriptLine kind="result" tone="dim" className="mb-1">
        <span aria-live="polite">
          {state.results.length === 0 ? "No model matches. Try other words, a size (1206) or a package (SOIC-8)." : `${state.results.length} models · ${formatDuration(state.elapsedMs)}`}
        </span>
      </TranscriptLine>
      {state.results.length > 0 && (
        <ListBox
          aria-label="Search results"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={selectedPath ? new Set([selectedPath]) : new Set()}
          onSelectionChange={handleSelection}
          className="gap-0 bg-transparent p-0 shadow-none"
        >
          {state.results.map((result) => {
            const { library, file } = describePath(result.path);
            return (
              <ListBox.Item
                key={result.path}
                id={result.path}
                textValue={result.name}
                className="group items-start gap-2 rounded-md px-2 py-1.5 data-[hovered=true]:bg-surface-secondary data-[selected=true]:bg-surface-secondary"
              >
                <span aria-hidden="true" className="select-none text-claude opacity-0 group-data-[selected=true]:opacity-100">
                  ❯
                </span>
                {/* The name beside it says the same thing, so a screen reader can skip the picture. */}
                {result.size && (
                  <img src={previewUrl(result.path)} alt="" loading="lazy" width={64} height={48} className="mt-0.5 shrink-0 rounded" />
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className={cx("truncate font-semibold group-data-[selected=true]:text-claude")}>{result.name}</span>
                  <span className="truncate text-xs text-dim" title={file}>
                    {library}
                    {result.size && ` · ${result.size.length} × ${result.size.width} × ${result.size.height} mm`}
                    {formatSize(result.sizeBytes) && ` · ${formatSize(result.sizeBytes)}`}
                  </span>
                  {result.description && <span className="line-clamp-2 text-xs text-dim/80">{result.description}</span>}
                </div>
              </ListBox.Item>
            );
          })}
        </ListBox>
      )}
    </div>
  );
}
