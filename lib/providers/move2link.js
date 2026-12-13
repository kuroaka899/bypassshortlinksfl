// move2link / siendu: JWT token -> tiap step tunggu dwell -> PUT /views/track -> POST /views/finalize -> redirect_url.
// Di Vercel, tunggu (dwell) dilakukan oleh browser. Server hanya mengerjakan SATU panggilan API per request
// (start lalu advance berulang), jadi tidak ada fungsi yang menunggu lama dan tidak kena batas durasi.
import { fail, http, hostOf } from '../common.js';

const API = 'https://api.move2link.com/api/v1';
const API_ROOT = 'https://api.move2link.com';
export const GAP_SINGLE = 5800;
export const GAP_MULTI = 12000;
export const MAX_TRACK = 24;
export const JWT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const M2L_HOST = /(^|\.)move2link\.c(o|om)$/i;

const b64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export const jwtPayload = (token) => {
  if (!JWT.test(token)) return null;
  try {
    return JSON.parse(b64url(token.split('.')[1]).toString('utf8'));
  } catch {
    return null;
  }
};

export const fromTo = (raw) => {
  try {
    const b = b64url(String(raw).trim());
    let pct = '';
    for (let i = 0; i < b.length; i++) pct += '%' + b[i].toString(16).padStart(2, '0');
    const out = decodeURIComponent(pct).trim();
    return /^https?:\/\//i.test(out) ? out : null;
  } catch {
    return null;
  }
};

export const jwtFrom = (v) => {
  const s = String(v ?? '').trim();
  return JWT.test(s) ? s : null;
};

export const parseInput = (raw) => {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (JWT.test(s)) return { token: s, alias: null };
  if (/^https?:\/\//i.test(s)) return { url: s, alias: null };
  if (/^[A-Za-z0-9_-]{4,32}$/.test(s)) return { url: `https://move2link.co/${s}`, alias: s };
  return null;
};

export const parseMintLocation = (loc) => {
  const s = String(loc || '');
  if (/\/link-not-found\b/.test(s)) return { notFound: true };
  const m = /[?&]token=(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(s);
  let dest = null;
  try {
    const to = new URL(s).searchParams.get('to');
    if (to) dest = fromTo(to);
  } catch {
    /* abaikan */
  }
  if (!m && !dest) return null;
  return { token: m ? m[1] : null, dest };
};

export const unwrapDest = (url, chain) => {
  let cur = url;
  for (let i = 0; i < 4; i++) {
    let u;
    try {
      u = new URL(cur);
    } catch {
      break;
    }
    if (!M2L_HOST.test(u.hostname)) break;
    const to = u.searchParams.get('to');
    if (!to) break;
    const dest = fromTo(to);
    if (!dest) fail('bad_input', 'Halaman go move2link membawa parameter "to" yang tidak bisa didecode.');
    cur = dest;
    chain.push(cur);
  }
  return cur;
};

export const waitFor = (payload) => {
  const step = Number(payload.step);
  const max = Number(payload.max_step);
  if (step < max - 1) return GAP_MULTI;
  return max > 1 ? GAP_MULTI : GAP_SINGLE;
};

async function apiCall(path, method, token) {
  const r = await http(`${API}${path}`, {
    method,
    accept: 'application/json',
    headers: { origin: 'https://move2link.com', referer: 'https://move2link.com/' },
    body: JSON.stringify({ token, csrf_token: 'x', imps: [] }),
    label: 'move2link api',
  });
  const j = r.json();
  const st = (j && j.status) || {};
  const msg = String(st.error || st.message || '').trim();
  if (r.status === 400 || r.status === 401 || r.status === 403) {
    if (/session expired|login again|authentication failed|expired/i.test(msg)) {
      fail('expired', 'Token kedaluwarsa atau ditolak oleh API move2link.', msg);
    }
    fail('ip_blocked', `API move2link menolak permintaan ${path} (http ${r.status}).`, msg || r.text.slice(0, 120));
  }
  if (r.status >= 500) fail('service_down', `API move2link sedang down (http ${r.status}).`, msg);
  if (r.status !== 200) fail('parse_changed', `API move2link ${path} membalas http ${r.status}.`, msg || r.text.slice(0, 120));
  if (!j) fail('parse_changed', `API move2link ${path} membalas non-JSON.`);
  return j.data ?? {};
}

async function mintFromAlias(alias) {
  const r = await http(`${API_ROOT}/${encodeURIComponent(alias)}`, {
    accept: 'text/html,*/*;q=0.8',
    label: 'move2link alias',
    headersOnly: true,
  });
  if (r.status === 404) fail('not_found', 'Alias move2link tidak ada (404), link sudah dihapus.');
  if (r.status >= 500) fail('service_down', `Server move2link sedang down (http ${r.status}).`);
  const p = parseMintLocation(r.location);
  if (p && p.notFound) fail('not_found', 'Alias move2link tidak ditemukan atau sudah kedaluwarsa.');
  if (!p) fail('parse_changed', `Balasan alias move2link tidak dikenali (http ${r.status}).`, r.location);
  return { token: p.token, dest: p.dest, chain: [r.location].filter(Boolean) };
}

const clean = (s) => ({
  t: jwtFrom(s && s.t),
  v: Math.max(0, Math.min(MAX_TRACK, Number(s && s.v) || 0)),
  c: (Array.isArray(s && s.c) ? s.c : []).filter((x) => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 600)),
  o: typeof (s && s.o) === 'string' ? s.o.slice(0, 600) : null,
  a: typeof (s && s.a) === 'string' ? s.a.slice(0, 64) : null,
  e: typeof (s && s.e) === 'string' ? s.e.slice(0, 20) : 'token',
});

function finished(st, dest, views) {
  return {
    done: true,
    result: {
      original_url: st.o,
      alias: st.a,
      destination_url: dest,
      destination_host: hostOf(dest) || '',
      redirect_chain: st.c,
      views,
      entry: st.e,
    },
  };
}

function pending(st) {
  const p = jwtPayload(st.t);
  if (!p || !Number.isFinite(Number(p.step)) || !Number.isFinite(Number(p.max_step))) {
    fail('parse_changed', 'Payload token tidak punya field step / max_step.');
  }
  const step = Number(p.step);
  const max = Number(p.max_step);
  if (step < 0) fail('parse_changed', 'Payload token punya step yang tidak valid.');
  return {
    pending: true,
    waitMs: waitFor(p),
    label: step < max - 1 ? `Step ${step + 1} dari ${max}` : 'Finalisasi',
    step,
    maxStep: max,
    state: st,
  };
}

/** Panggilan pertama: baca input, mint token kalau perlu. Hasil: done atau pending. */
export async function start(raw) {
  const p = parseInput(raw);
  if (!p) fail('bad_input', 'Input harus berupa link move2link, link go.move2link.co/?to=, link ?token=, atau token JWT.');

  if (p.token) return pending({ t: p.token, v: 0, c: [], o: null, a: null, e: 'token' });

  const link = p.url;
  let u;
  try {
    u = new URL(link);
  } catch {
    fail('bad_input', 'Format URL tidak valid.');
  }
  const host = hostOf(link) || '';

  const qTo = u.searchParams.get('to');
  if (qTo) {
    const dest = fromTo(qTo);
    if (!dest) fail('bad_input', 'Parameter "to" bukan base64 tujuan yang valid.');
    return finished({ o: link, a: null, c: [link, dest], e: 'to' }, dest, 0);
  }

  const qToken = jwtFrom(u.searchParams.get('token'));
  if (qToken) return pending({ t: qToken, v: 0, c: [link], o: link, a: null, e: 'token' });

  if (M2L_HOST.test(host)) {
    const alias = u.pathname.replace(/^\/+/, '').split('/')[0] || null;
    if (!alias) fail('bad_input', 'Link move2link tidak punya alias di path.');
    const e = await mintFromAlias(alias);
    if (e.dest) {
      const chain = [...e.chain];
      const dest = unwrapDest(e.dest, chain);
      return finished({ o: link, a: alias, c: chain, e: 'entry-to' }, dest, 0);
    }
    return pending({ t: e.token, v: 0, c: [...e.chain], o: link, a: alias, e: 'entry' });
  }

  fail('bad_input', `Host ${host} tidak didukung. Pakai move2link.co, go.move2link.co, siendu.com, atau token.`);
}

/** Panggilan lanjutan (setelah browser selesai menunggu): satu call track atau finalize. */
export async function advance(rawState) {
  const st = clean(rawState);
  if (!st.t) fail('bad_input', 'State tidak valid (token hilang).');
  const p = jwtPayload(st.t);
  if (!p) fail('bad_input', 'Token tidak bisa dibaca.');
  const step = Number(p.step);
  const max = Number(p.max_step);
  if (!Number.isFinite(step) || !Number.isFinite(max)) fail('parse_changed', 'Token kehilangan step atau max_step.');

  if (step < max - 1) {
    if (st.v >= MAX_TRACK) fail('parse_changed', `Step token tidak maju setelah ${MAX_TRACK} kali track.`);
    const d = await apiCall('/views/track', 'PUT', st.t);
    const next = jwtFrom(d.token);
    if (!next) fail('parse_changed', 'API track tidak mengembalikan token berikutnya.');
    if (next === st.t) fail('parse_changed', 'API track mengembalikan token yang sama, step tidak maju.');
    st.t = next;
    st.v += 1;
    return pending(st);
  }

  const f = await apiCall('/views/finalize', 'POST', st.t);
  const raw = String(f.redirect_url || '').trim();
  if (!/^https?:\/\//i.test(raw)) fail('parse_changed', 'API finalize tidak mengembalikan redirect_url.');
  const chain = [...st.c];
  const dest = unwrapDest(raw, chain);
  if (!chain.includes(dest)) chain.push(dest);
  return finished({ ...st, c: chain }, dest, st.v + 1);
}
