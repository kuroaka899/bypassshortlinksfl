// Util bersama untuk semua provider: error terstruktur, HTTP (fetch) dengan cookie jar, validasi URL.

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const KIND_MSG = {
  bad_input: 'Link tidak dikenali atau formatnya salah.',
  not_found: 'Link tidak ditemukan, mungkin sudah kedaluwarsa atau dihapus.',
  expired: 'Token sudah kedaluwarsa, buka linknya lagi untuk dapat token baru.',
  ip_blocked: 'Permintaan ditolak atau diblokir oleh situs tujuan (anti-bot / Cloudflare).',
  service_down: 'Server situs sedang bermasalah.',
  network: 'Gagal terhubung ke situs.',
  parse_changed: 'Struktur situs berubah, parser perlu diperbarui.',
  unsupported: 'Provider ini tidak bisa dijalankan di server ini.',
  unknown: 'Terjadi kesalahan yang tidak terduga.',
};

export const KIND_HINT = {
  bad_input: 'Cek lagi linknya, atau pilih provider secara manual.',
  not_found: 'Pastikan link masih aktif di browser.',
  expired: 'Buka link aslinya lagi lalu coba ulang.',
  ip_blocked: 'Tunggu beberapa saat lalu coba lagi.',
  service_down: 'Coba lagi nanti, ini masalah di sisi situs.',
  network: 'Coba lagi sebentar lagi.',
  parse_changed: 'Situs mengubah tampilannya. Kabari developer.',
  unsupported: 'Jalankan versi ini di VPS atau komputer sendiri kalau butuh provider ini.',
  unknown: 'Coba lagi. Kalau terus terjadi, kabari developer.',
};

export class Fail extends Error {
  constructor(kind, message, detail) {
    super(message || KIND_MSG[kind] || KIND_MSG.unknown);
    this.name = 'Fail';
    this.kind = kind;
    if (detail) this.detail = String(detail).replace(/\s+/g, ' ').trim().slice(0, 200);
  }
}

export const fail = (kind, message, detail) => {
  throw new Fail(kind, message, detail);
};

export function kindFromStatus(s) {
  if (s === 404) return 'not_found';
  if (s === 400) return 'bad_input';
  if (s === 401 || s === 403 || s === 419 || s === 429) return 'ip_blocked';
  if (s >= 500) return 'service_down';
  return 'unknown';
}

/** Error HTTP dengan status, supaya retry bisa memutuskan (mis. 419 -> ambil token baru). */
export function httpFail(where, r, extra) {
  const e = new Fail(kindFromStatus(r.status), `${where} http ${r.status}${extra ? ' ' + extra : ''}`.trim());
  e.status = r.status;
  return e;
}

export function kindOf(e) {
  if (e && e.kind && KIND_MSG[e.kind]) return e.kind;
  if (e && e.status) {
    const k = kindFromStatus(e.status);
    if (k !== 'unknown') return k;
  }
  const m = String((e && (e.message + ' ' + (e.detail || ''))) || '').toLowerCase();
  if (/cloudflare|challenge|cf-mitigated|just a moment|captcha|turnstile/.test(m)) return 'ip_blocked';
  if (/\b(403|429|forbidden|rate limit|too many requests|blocked)\b/.test(m)) return 'ip_blocked';
  if (/expired/.test(m)) return 'expired';
  if (/\b(404|not found)\b/.test(m)) return 'not_found';
  if (/\b(400|bad request|invalid)\b/.test(m)) return 'bad_input';
  if (/\b(52[0-9]|503|service unavailable|bad gateway|gateway timeout)\b/.test(m)) return 'service_down';
  if (/enotfound|econnreset|econnrefused|etimedout|eai_again|fetch failed|timeout|socket hang up|aborted/.test(m)) {
    return 'network';
  }
  if (/parse|unexpected token|structure|selector|form not found|page changed/.test(m)) return 'parse_changed';
  return 'unknown';
}

export const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** Hanya http(s) ke host publik: blokir localhost, IP privat/loopback, dan IPv6 literal (anti SSRF). */
export function isPublicHttpUrl(u) {
  let p;
  try {
    p = new URL(u);
  } catch {
    return false;
  }
  if (p.protocol !== 'http:' && p.protocol !== 'https:') return false;
  const h = p.hostname.toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return false;
  }
  if (h.startsWith('[') || h.includes(':')) return false;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  return true;
}

export class Jar {
  constructor() {
    this.m = new Map();
  }

  absorb(setCookies) {
    for (const line of setCookies || []) {
      const pair = String(line).split(';')[0];
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!k) continue;
      if (v === '' || /;\s*max-age=0/i.test(line)) this.m.delete(k);
      else this.m.set(k, v);
    }
  }

  get(k) {
    return this.m.get(k);
  }

  header() {
    return [...this.m].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

/** Parsing cookie dari Set-Cookie (tanpa jar), mengembalikan { nama: nilai }. */
export function cookiesOf(setCookies) {
  const j = new Jar();
  j.absorb(setCookies);
  return Object.fromEntries(j.m);
}

/**
 * fetch dengan redirect manual (status 3xx dikembalikan apa adanya), timeout, dan cookie jar opsional.
 * opt: method, headers, body, accept, jar, timeout, label, headersOnly (jangan baca body, cocok untuk link unduhan)
 */
export async function http(url, opt = {}) {
  const t0 = Date.now();
  const label = opt.label || 'request';
  const h = new Headers();
  h.set('user-agent', UA);
  h.set('accept', opt.accept || '*/*');
  for (const [k, v] of Object.entries(opt.headers || {})) {
    if (v !== undefined && v !== null) h.set(k, String(v));
  }
  if (opt.jar && opt.jar.m.size && !h.has('cookie')) h.set('cookie', opt.jar.header());
  if (opt.body != null && !h.has('content-type')) h.set('content-type', opt.contentType || 'application/json');

  let res;
  try {
    res = await fetch(url, {
      method: opt.method || 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(opt.timeout || 20000),
      headers: h,
      body: opt.body,
    });
  } catch (e) {
    const why = e && e.name === 'TimeoutError' ? 'timeout' : (e && e.cause && e.cause.code) || (e && e.message) || 'error';
    throw new Fail('network', `${label} gagal: ${why}`, url);
  }

  const setCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (opt.jar) opt.jar.absorb(setCookie);

  let text = '';
  if (opt.headersOnly) {
    try {
      await res.body?.cancel();
    } catch {
      /* abaikan */
    }
  } else {
    try {
      text = await res.text();
    } catch (e) {
      const why = e && e.name === 'TimeoutError' ? 'timeout' : (e && e.message) || 'error';
      throw new Fail('network', `${label} gagal membaca respons: ${why}`, url);
    }
  }

  return {
    status: res.status,
    headers: res.headers,
    setCookie,
    location: res.headers.get('location') || '',
    ms: Date.now() - t0,
    text,
    json() {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
  };
}
