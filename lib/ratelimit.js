// Pembatas laju sederhana per IP di memori (best-effort: tiap instance fungsi punya hitungannya sendiri).
const hits = new Map();
const WINDOW = 60_000;
const LIMIT = 90;

export function rateLimit(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < WINDOW);
  if (arr.length >= LIMIT) {
    hits.set(ip, arr);
    return { ok: false, retryAfter: Math.ceil((WINDOW - (now - arr[0])) / 1000) };
  }
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW)) hits.delete(k);
  }
  return { ok: true };
}
