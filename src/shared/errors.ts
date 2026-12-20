/**
 * Error whose message is safe to show to API / MCP clients.
 *
 * Any other error type is considered internal: it is logged, and clients only
 * get a generic message, so we never leak URLs or upstream details.
 */
export class PublicError extends Error {
  /** HTTP status to use when the error surfaces through the REST API. */
  readonly status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "PublicError";
    this.status = status;
  }
}

/**
 * Raised when the Qdrant cluster did not answer in time (and, when wake-up
 * credentials are configured, even after we asked Qdrant Cloud to resume it).
 * The caller should simply retry later.
 */
export class BackendWakingError extends PublicError {
  constructor() {
    super("The search backend is not responding; it may be waking up from suspension. Please retry in about 30 seconds.", 503);
    this.name = "BackendWakingError";
  }
}
