// sfl.gl (SafelinkU): shortlink -> redirect.php -> /api/session (token XSRF + fingerprint)
// -> /api/verify -> /api/go -> halaman ready -> link tujuan.
import crypto from 'node:crypto';
import { fail, http, hostOf, isPublicHttpUrl, Jar, httpFail, kindOf, sleep } from '../common.js';

const SFL_HOST = /(^|\.)sfl\.gl$/i;
const MAX_REDIRECT = 10;
const MAX_CHAIN = 3;
const ACCEPT_HTML = 'text/html,application/xhtml+xml,*/*;q=0.8';
const ACCEPT_LANG = 'en-US,en;q=0.9';
const FP_RAW =
  'webgl:ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)||audio:12.345678901234||canvas:abcdef123||fonts:20/25||system:8CPU,8GB,Win32,0,1,0||env:Asia/Jakarta,1920,1080,24,en-US||network:4g,10,50';

const isSflHost = (u) => {
  try {
    return SFL_HOST.test(new URL(u).hostname);
  } catch {
    return false;
  }
};

export const isShortlink = (u) => /^https?:\/\/(www\.)?sfl\.gl\//i.test(u) && !/\/ready\/go/.test(u);

export const toUrl = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return isSflHost(s) ? s : null;
  if (/^[A-Za-z0-9_-]{4,12}$/.test(s)) return `https://sfl.gl/${s}`;
  return null;
};

/** Token anti-bot untuk /api/session: XSRF-TOKEN (sudah di-decode) dipotong lalu ditambah sidik jari. */
export const makeToken = (xsrf) => {
  let raw = String(xsrf || '');
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* pakai apa adanya */
  }
  const fp = crypto.createHash('sha256').update(FP_RAW).digest('hex');
  const suffix = '#' + Buffer.from(fp).toString('base64');
  return raw.slice(0, 128 - suffix.length) + suffix;
};

const webMsg = (r) => {
  const t = (r.text || '').trim();
  try {
    const j = JSON.parse(t);
    if (j && (j.message || j.error)) return String(j.message || j.error);
  } catch {
    /* bukan JSON */
  }
  const m = /<title[^>]*>\s*([^<]+?)\s*<\/title>/i.exec(t);
  return (m ? m[1] : t.replace(/\s+/g, ' ').slice(0, 120)).toLowerCase();
};

const bad = (where, r) => {
  throw httpFail(where, r, webMsg(r));
};

// Satu request dengan 1x ulang kalau jaringan putus.
const request = async (url, opt = {}) => {
  for (let i = 0; ; i++) {
    try {
      return await http(url, { ...opt, label: 'sfl.gl' });
    } catch (e) {
      if (i >= 1 || kindOf(e) !== 'network') throw e;
      await sleep(200);
    }
  }
};

/**
 * GET dengan redirect manual + cookie jar. Setiap hop wajib host publik (anti SSRF).
 * opt.referer: referer awal. opt.bodyIf(url): false = body tidak dibaca (mis. file unduhan di situs lain).
 * Mengembalikan { r, url } -> respons terakhir dan URL akhirnya.
 */
async function visit(url, jar, opt = {}) {
  let cur = url;
  let referer = opt.referer;
  for (let i = 0; i < MAX_REDIRECT; i++) {
    if (!isPublicHttpUrl(cur)) fail('parse_changed', 'sfl.gl mengarah ke alamat yang tidak diizinkan.');
    const r = await request(cur, {
      accept: ACCEPT_HTML,
      jar,
      headersOnly: opt.bodyIf ? !opt.bodyIf(cur) : false,
      headers: { 'accept-language': ACCEPT_LANG, referer },
    });
    if (r.status >= 300 && r.status < 400 && r.location) {
      cur = new URL(r.location, cur).href;
      referer = cur;
      continue;
    }
    return { r, url: cur };
  }
  fail('parse_changed', 'Redirect sfl.gl terlalu panjang.');
}

const inputValue = (html, name) => {
  const a = new RegExp(`name=["']${name}["'][^>]*?\\bvalue=["']([^"']*)["']`, 'i').exec(html);
  if (a) return a[1];
  const b = new RegExp(`value=["']([^"']*)["'][^>]*?\\bname=["']${name}["']`, 'i').exec(html);
  return b ? b[1] : null;
};

const decodeDest = (s) =>
  String(s)
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&')
    .trim();

async function solve(link, depth = 0) {
  const jar = new Jar();
  const chain = [link];

  // 1. halaman shortlink -> form (action, ray_id, alias)
  const first = await visit(link, jar);
  if (first.r.status !== 200) bad('sfl.gl', first.r);
  const html = first.r.text;
  const action = /<form[^>]+action=["']([^"']+)["']/i.exec(html)?.[1];
  const rayId = inputValue(html, 'ray_id');
  const alias = inputValue(html, 'alias');
  if (!action || !rayId || !alias) {
    if (/just a moment|cf-challenge/i.test(html)) fail('ip_blocked', 'sfl.gl menampilkan halaman challenge Cloudflare.');
    fail('parse_changed', 'Form sfl.gl tidak ditemukan. Link sudah hilang atau halaman berubah.');
  }
  const formUrl = new URL(action.replace(/&amp;/g, '&'), first.url);
  if (!isPublicHttpUrl(formUrl.href)) fail('parse_changed', 'Form sfl.gl mengarah ke alamat yang tidak diizinkan.');
  const origin = formUrl.origin;

  // 2. redirect.php -> halaman sesi (cookie XSRF-TOKEN)
  const redirectUrl = `${origin}/redirect.php?ray_id=${encodeURIComponent(rayId)}&alias=${encodeURIComponent(alias)}`;
  const second = await visit(redirectUrl, jar, { referer: first.url });
  const xsrf = jar.get('XSRF-TOKEN');
  if (!xsrf) {
    if (second.r.status >= 400) bad('redirect.php', second.r);
    fail('parse_changed', 'sfl.gl tidak memberi cookie XSRF-TOKEN.');
  }

  let ref = second.url;
  const post = (path, body) =>
    request(new URL(path, origin).toString(), {
      method: 'POST',
      accept: 'application/json, */*',
      jar,
      headers: {
        origin,
        referer: ref,
        'content-type': 'application/json',
        'x-requested-with': 'XMLHttpRequest',
        'accept-language': ACCEPT_LANG,
      },
      body: JSON.stringify(body),
    });
  const session = () => post('/api/session', { _token: makeToken(jar.get('XSRF-TOKEN') || xsrf) });
  const verify = () => post('/api/verify', { _a: 0, captcha: null, passcode: null });

  // 3. session (+ verify bila masih step 1)
  const s1 = (await session()).json() || {};
  if ((s1.step || 1) === 1) {
    await sleep(300);
    const vd = (await verify()).json() || {};
    const target = typeof vd.target === 'string' && vd.target ? vd.target : '/redirect.php';
    const third = await visit(new URL(target, origin).toString(), jar, { referer: second.url });
    ref = third.url;
    await session();
  }

  // 4. /api/go -> URL halaman ready
  await sleep(500);
  const key = 500;
  const goBody = { key, size: `${(1920 + key) * 2}.${(1080 + key) * 2}` };
  let g = await post('/api/go', goBody);
  let gd = g.status === 200 ? g.json() : null;
  if (!gd || !gd.url) {
    await session();
    await verify();
    await sleep(500);
    g = await post('/api/go', goBody);
    gd = g.status === 200 ? g.json() : null;
  }
  if (!gd || !gd.url) bad('/api/go', g);

  const readyUrl = new URL(decodeDest(gd.url), origin).href;
  chain.push(readyUrl);

  // 5. halaman ready -> window.location.href = tujuan
  let dest = readyUrl;
  const sameSite = (u) => {
    try {
      return new URL(u).origin === origin || isSflHost(u);
    } catch {
      return false;
    }
  };
  if (sameSite(readyUrl)) {
    const f = await visit(readyUrl, jar, { referer: ref, bodyIf: sameSite });
    const m = /window\.location\.href\s*=\s*["']([^"']+)["']/i.exec(f.r.text || '');
    if (m) dest = new URL(decodeDest(m[1]), f.url).href;
    else if (f.url !== readyUrl) dest = f.url;
  }
  if (!/^https?:\/\//i.test(dest)) fail('parse_changed', 'Tujuan sfl.gl tidak valid.');
  if (dest !== readyUrl) chain.push(dest);

  // 6. tujuannya ternyata shortlink sfl.gl lagi -> ulangi
  if (isShortlink(dest) && depth < MAX_CHAIN) {
    const sub = await solve(dest, depth + 1);
    return { ...sub, original_url: link, alias, redirect_chain: [...chain, ...sub.redirect_chain.slice(1)] };
  }

  return {
    original_url: link,
    alias: alias || null,
    destination_url: dest,
    destination_host: hostOf(dest) || '',
    redirect_chain: chain,
  };
}

export async function resolve(input) {
  const link = toUrl(input);
  if (!link) fail('bad_input', 'Input harus berupa link sfl.gl atau alias 4-12 karakter.');
  const maxRound = 3;
  let lastErr = null;
  for (let round = 0; round < maxRound; round++) {
    try {
      const r = await solve(link);
      r.rounds = round + 1;
      return r;
    } catch (e) {
      lastErr = e;
      if (e.status === 419 || e.status === 422 || e.status === 429) {
        await sleep(700 * (round + 1) + Math.floor(Math.random() * 400));
        continue;
      }
      if (kindOf(e) === 'network') {
        await sleep(300 * (round + 1));
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error('Gagal setelah beberapa kali coba.');
}
