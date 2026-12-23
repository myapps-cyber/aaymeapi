import { env } from '../config/env';

/*
 * A small limiter keyed by anything (a phone number, an email), on top of the per-IP limits in app.ts: someone hitting one account
 * from many addresses is still stopped. Counted in memory, so a restart clears it (the database lock after 10 wrong passwords does not reset).
 */
const hits = new Map<string, number[]>();
let lastSweep = Date.now();

/** True while under the limit (and counts this call); false once `max` calls happened within `windowMs`. */
export function allowKey(key: string, max: number, windowMs: number): boolean {
  if (env.isTest && process.env.FORCE_KEY_LIMITS !== '1') return true;
  const now = Date.now();
  if (now - lastSweep > 10 * 60_000) { lastSweep = now; for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 3_600_000) hits.delete(k); }
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) { hits.set(key, recent); return false; }
  recent.push(now); hits.set(key, recent);
  return true;
}
