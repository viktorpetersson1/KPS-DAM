/**
 * Naive per-IP rate limiter for the public dropzone (Task A3) — an in-memory
 * sliding window: 20 requests per 10 minutes per IP.
 *
 * Deliberately primitive for the local-first MVP: state lives in this module
 * (one Map per server process), so a restart clears it and multiple Lambda
 * containers would each carry their own window. At AWS time the real
 * protection is WAF rate rules + Cloudflare Turnstile (PLAN.md Part 3,
 * "Uploads/dropzone"); this exists so even local dev can't be trivially
 * flooded. Server-only.
 */

const WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_WINDOW = 20;

/** ip → timestamps (ms) of requests inside the current window. */
const hits = new Map<string, number[]>();

/** Opportunistic GC so the map cannot grow unbounded under scanner traffic. */
function pruneAll(now: number): void {
  if (hits.size < 1000) return;
  for (const [ip, times] of hits) {
    const fresh = times.filter((t) => now - t < WINDOW_MS);
    if (fresh.length === 0) hits.delete(ip);
    else hits.set(ip, fresh);
  }
}

/**
 * Record a request from `ip` and report whether it is allowed.
 * Over-limit requests are NOT recorded (a blocked client shouldn't extend
 * its own ban window forever).
 */
export function checkRateLimit(ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  pruneAll(now);

  const fresh = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (fresh.length >= MAX_REQUESTS_PER_WINDOW) {
    hits.set(ip, fresh);
    const oldest = fresh[0] ?? now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000)),
    };
  }

  fresh.push(now);
  hits.set(ip, fresh);
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Client IP from proxy headers; "local" when none (direct local dev). */
export function clientIpFrom(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() || "local";
}
