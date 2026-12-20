/**
 * State kept for one MCP session.
 *
 * The data is plain JSON on purpose: it is persisted as-is in the session's
 * Durable Object storage, and the MCP handler stays testable without Workers APIs.
 */

/** Maximum number of models a session may keep in its shortlist. */
export const MAX_SHORTLIST_ITEMS = 100;
/** Maximum number of results remembered from the latest search. */
export const MAX_LAST_RESULTS = 20;

/** A model kept by the user for later download. */
export interface ShortlistItem {
  path: string;
  sizeBytes: number | null;
  /** Epoch milliseconds. */
  addedAt: number;
}

/** A hit remembered so that later tool calls can refer to it by its rank. */
export interface RememberedResult {
  path: string;
  sizeBytes: number | null;
}

export interface SessionState {
  /** Protocol revision negotiated at `initialize`; drives response shapes. */
  protocolVersion: string;
  /** Client name announced at `initialize`, kept for diagnostics only. */
  clientName: string | null;
  createdAt: number;
  /** Last activity, in epoch milliseconds; drives session expiry. */
  lastSeen: number;
  /** Results of the latest `search_3d_models` call, in rank order. */
  lastResults: RememberedResult[];
  shortlist: ShortlistItem[];
  /**
   * Incremented on every mutation of the data above, so the storage layer knows
   * whether a write is needed without diffing the whole object.
   */
  revision: number;
}

/** Creates the state of a brand-new session. */
export function createSessionState(now: number): SessionState {
  return {
    protocolVersion: "2025-03-26",
    clientName: null,
    createdAt: now,
    lastSeen: now,
    lastResults: [],
    shortlist: [],
    revision: 0,
  };
}
