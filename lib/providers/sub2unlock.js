// sub2unlock.io: jalur HTTP cepat (tanpa browser). Mode browser (puppeteer-real-browser) tidak tersedia
// di Vercel, jadi kalau situs memasang Cloudflare challenge hasilnya error yang jelas.
import { fail, http, hostOf, isPublicHttpUrl } from '../common.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const S2U_HOST = /(^|\.)sub2unlock\.(io|com)$/i;

const NOISE_HOSTS =
  /(?:^|\.)(?:fonts\.googleapis\.com|fonts\.gstatic\.com|googletagmanager\.com|google-analytics\.com|googlesyndication\.com|googleadservices\.com|doubleclick\.net|cloudflareinsights\.com|cloudflare\.com|bootstrapmade\.com|getbootstrap\.com|jsdelivr\.net|unpkg\.com|w3\.org|github\.com|popper\.js\.org|plyr\.io|swiperjs\.com|bootstraptoggle\.com|rizkyrohan\.ai\.id|schema\.org)$/i;

const STEP_HOSTS =
  /(?:^|\.)(?:youtube\.com|youtu\.be|instagram\.com|facebook\.com|twitter\.com|x\.com|tiktok\.com|spotify\.com|open\.spotify\.com|twitch\.tv|discord\.gg|t\.me)$/i;

export function normalizeUrl(raw) {
  const t = String(raw || '').trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[A-Za-z0-9_-]{3,32}$/.test(t)) return `https://sub2unlock.io/${t}`;
  return null;
}

export function isChallenge(html) {
  return typeof html === 'string' && /Just a moment\.\.\.|__cf_chl_opt|cf-browser-verification|challenge-platform/i.test(html);
}

export function isNoise(u, allowAssets) {
  if (!u || typeof u !== 'string' || !/^https?:\/\//i.test(u)) return true;
  let p;
  try {
    p = new URL(u);
  } catch {
    return true;
  }
  if (NOISE_HOSTS.test(p.hostname)) return true;
  if (/\.(?:css|js|mjs|woff2?|ttf|eot|map|ico|webmanifest)$/i.test(p.pathname)) return true;
  if (!allowAssets && /\.(?:png|jpe?g|gif|webp|svg|xml)$/i.test(p.pathname)) return true;
  if (/(?:^|\.)sub2unlock\.io$/i.test(p.hostname)) return true;
  return false;
}

export function cleanUrl(raw, base) {
  if (!raw || typeof raw !== 'string') return null;
  const c = raw.trim().replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\\//g, '/');
  if (!c || c.startsWith('#') || /^(?:javascript|mailto|data):/i.test(c)) return null;
  try {
    return new URL(c, base).toString();
  } catch {
    return null;
  }
}

export function extractUrls(text, base) {
  const out = [];
  if (typeof text !== 'string' || !text) return out;
  const push = (r) => {
    const u = cleanUrl(r, base);
    if (u && !isNoise(u) && !out.includes(u)) out.push(u);
  };
  for (const m of text.matchAll(/<meta[^>]*http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"'\s;>]+)/gi)) push(m[1]);
  for (const m of text.matchAll(/(?:window\.location(?:\.href)?|location\.replace|location\.assign|location\.href)\s*[=(]\s*["']([^"']+)["']/gi)) push(m[1]);
  for (const m of text.matchAll(/(?:href|action|data-url|data-link|data-href|data-redirect|data-unlock|data-target)=["']([^"']+)["']/gi)) push(m[1]);
  for (const m of text.matchAll(/["'](https?:\\?\/\\?\/[^"'\s<>\\]+(?:\\\/[^"'\s<>\\]*)*)["']/gi)) push(m[1]);
  return out;
}

async function getFollow(url, headers, max = 5) {
  let cur = url;
  for (let i = 0; i <= max; i++) {
    if (!isPublicHttpUrl(cur)) fail('bad_input', 'URL tujuan tidak diizinkan.');
    const r = await http(cur, { headers, accept: headers.Accept, label: 'sub2unlock' });
    if (r.status >= 300 && r.status < 400 && r.location) {
      const next = cleanUrl(r.location, cur);
      if (!next) return r;
      cur = next;
      continue;
    }
    return r;
  }
  fail('network', 'Terlalu banyak redirect dari sub2unlock.');
}

async function resolveChain(startUrl, headers) {
  let cur = startUrl;
  let status = 200;
  let hdrs = headers;
  const hops = [startUrl];
  for (let i = 0; i < 8; i++) {
    if (!isPublicHttpUrl(cur)) break;
    let r;
    try {
      r = await http(cur, { headers: hdrs, accept: hdrs.Accept, timeout: 15000, headersOnly: true, label: 'redirect' });
    } catch {
      break;
    }
    status = r.status || status;
    if (r.status >= 300 && r.status < 400 && r.location) {
      const next = cleanUrl(r.location, cur);
      if (next && next !== cur) {
        hdrs = { ...hdrs, Referer: cur };
        cur = next;
        hops.push(cur);
        continue;
      }
    }
    break;
  }
  return { finalUrl: cur, status, hops };
}

export async function resolve(input) {
  const target = normalizeUrl(input);
  if (!target) fail('bad_input', 'Input harus berupa link sub2unlock.io atau kode linknya.');
  if (!S2U_HOST.test(hostOf(target) || '')) fail('bad_input', 'Host bukan sub2unlock.io.');

  const baseHeaders = { 'User-Agent': DEFAULT_UA, Accept: 'text/html,application/xhtml+xml', Referer: 'https://sub2unlock.io/' };
  const page = await getFollow(target, baseHeaders);

  if (isChallenge(page.text) || page.status === 403 || page.status === 503) {
    fail(
      'ip_blocked',
      'sub2unlock dilindungi Cloudflare. Mode browser tidak tersedia di server ini.',
      `http ${page.status}`,
    );
  }
  if (page.status === 404) fail('not_found', 'Link sub2unlock tidak ditemukan (404).');
  if (page.status >= 500) fail('service_down', `Server sub2unlock sedang bermasalah (http ${page.status}).`);
  if (page.status !== 200 || typeof page.text !== 'string') {
    fail('unknown', `sub2unlock membalas http ${page.status}.`);
  }

  const found = [];
  for (const m of page.text.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = m[2].replace(/<[^>]+>/g, ' ').trim();
    if (/unlock\s*link|get\s*link/i.test(label)) {
      const u = cleanUrl(m[1], target);
      if (u && !isNoise(u, true)) found.push(u);
    }
  }
  const all = [...new Set([...found, ...extractUrls(page.text, target)])];
  const start = found[0] || all.find((u) => !STEP_HOSTS.test(hostOf(u) || ''));
  if (!start) {
    fail(
      'parse_changed',
      'Link tujuan tidak ditemukan. Link ini mungkin butuh step manual atau mode browser.',
    );
  }

  const chain = await resolveChain(start, { 'User-Agent': DEFAULT_UA, Referer: target });
  const dest = isNoise(chain.finalUrl, true) ? start : chain.finalUrl;
  return {
    original_url: input,
    source_url: target,
    destination_url: dest,
    destination_host: hostOf(dest) || '',
    redirect_chain: chain.hops,
    candidates: all.slice(0, 10),
  };
}
