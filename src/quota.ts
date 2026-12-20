/**
 * Daily quota for anonymous /mcp callers.
 *
 * Why a Durable Object and not the Workers Rate Limiting binding: that binding
 * only supports 10 s or 60 s periods and is eventually consistent per
 * location, so it cannot express "100 per day". A single SQLite-backed object
 * gives exact, strongly consistent counters.
 *
 * One object serves every caller (addressed by a constant name). Its
 * throughput is far above what a free-tier Worker can receive, and a single
 * writer is what makes the "check both limits, then increment" step atomic.
 * Cost: two row writes per billable anonymous call (caller + global counters),
 * well inside the Free plan budget of 100,000 row writes per day.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/** Result of a quota check, as plain data so it can cross the RPC boundary. */
export type QuotaReply =
  | { ok: true }
  /** `scope` tells which budget ran out: the caller's own, or the shared global one. */
  | { ok: false; scope: "caller" | "global"; retryAfterSeconds: number };

/** Counter key of the budget shared by all anonymous callers. */
const GLOBAL_KEY = "*";

export class DailyQuota extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, key TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (day, key))",
    );
  }

  /**
   * Tries to spend `cost` units from the caller's budget and the global budget.
   * Nothing is recorded unless both budgets can pay, so a refused request
   * never eats into the quota of others.
   *
   * @param callerKey Opaque identifier of the caller (a hash of the IP address).
   * @param cost Number of billable messages in the request (at least 1).
   * @param callerLimit Units allowed per caller per UTC day.
   * @param globalLimit Units allowed for all anonymous callers together per UTC day.
   */
  consume(callerKey: string, cost: number, callerLimit: number, globalLimit: number): QuotaReply {
    const sql = this.ctx.storage.sql;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);

    // Counters of previous days are useless; deleting them keeps the table tiny.
    sql.exec("DELETE FROM usage WHERE day <> ?", day);

    const read = (key: string): number => {
      const rows = sql.exec<{ used: number }>("SELECT used FROM usage WHERE day = ? AND key = ?", day, key).toArray();
      return rows[0]?.used ?? 0;
    };

    // The budget resets at 00:00 UTC.
    const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const retryAfterSeconds = Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));

    if (read(callerKey) + cost > callerLimit) return { ok: false, scope: "caller", retryAfterSeconds };
    if (read(GLOBAL_KEY) + cost > globalLimit) return { ok: false, scope: "global", retryAfterSeconds };

    const add = "INSERT INTO usage (day, key, used) VALUES (?, ?, ?) ON CONFLICT (day, key) DO UPDATE SET used = used + excluded.used";
    sql.exec(add, day, callerKey, cost);
    sql.exec(add, day, GLOBAL_KEY, cost);
    return { ok: true };
  }
}
