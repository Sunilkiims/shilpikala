import { getDb } from "@/lib/db";
import { iso } from "@/lib/db/rows";

/**
 * Fixed-window rate limits kept in PostgreSQL, so they are shared by every
 * server process and survive restarts (the in-memory limiter in
 * rateLimiter.ts does neither). Each check is one atomic statement.
 */

export type LimitResult = { limited: boolean; retryAfterSeconds: number; count: number };

let callsSinceCleanup = 0;

async function maybeCleanup(): Promise<void> {
  if (++callsSinceCleanup < 200) return;
  callsSinceCleanup = 0;
  try {
    const db = await getDb();
    await db.query("DELETE FROM rate_limits WHERE window_start < $1", [new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()]);
  } catch (error) {
    console.warn("[rate-limit] cleanup failed:", (error as Error).message);
  }
}

function result(row: { count: number; window_start: Date | string }, limit: number, windowMs: number, now: number): LimitResult {
  const count = Number(row.count);
  const ends = new Date(iso(row.window_start)).getTime() + windowMs;
  return { limited: count > limit, retryAfterSeconds: Math.max(1, Math.ceil((ends - now) / 1000)), count };
}

/** Counts one attempt against `key` and says whether it went over `limit` in this window. */
export async function hitLimit(key: string, limit: number, windowMs: number): Promise<LimitResult> {
  await maybeCleanup();
  const db = await getDb();
  const now = Date.now();
  const res = await db.query<{ count: number; window_start: Date | string }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET
       window_start = CASE WHEN rate_limits.window_start <= $3 THEN EXCLUDED.window_start ELSE rate_limits.window_start END,
       count = CASE WHEN rate_limits.window_start <= $3 THEN 1 ELSE rate_limits.count + 1 END
     RETURNING count, window_start`,
    [key, new Date(now).toISOString(), new Date(now - windowMs).toISOString()]
  );
  return result(res.rows[0], limit, windowMs, now);
}

/** Whether `key` is already at `limit` — without counting this request (for "failures only" limits). */
export async function peekLimit(key: string, limit: number, windowMs: number): Promise<LimitResult> {
  const db = await getDb();
  const now = Date.now();
  const res = await db.query<{ count: number; window_start: Date | string }>(
    "SELECT count, window_start FROM rate_limits WHERE key = $1 AND window_start > $2",
    [key, new Date(now - windowMs).toISOString()]
  );
  const row = res.rows[0];
  if (!row) return { limited: false, retryAfterSeconds: 0, count: 0 };
  const r = result(row, limit, windowMs, now);
  return { ...r, limited: r.count >= limit };
}

export async function clearLimit(key: string): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM rate_limits WHERE key = $1", [key]);
}
