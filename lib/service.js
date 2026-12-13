import { Fail, KIND_HINT, kindOf, fail } from './common.js';
import { PROVIDERS, detectProvider } from './detect.js';
import * as move2link from './providers/move2link.js';
import * as sub2unlock from './providers/sub2unlock.js';
import * as bicolink from './providers/bicolink.js';
import * as sflgl from './providers/sflgl.js';

const oneShot = { sub2unlock, bicolink, sflgl };

function errorOut(e, provider) {
  const kind = kindOf(e);
  const message = e instanceof Fail || (e && e.message) ? e.message : 'Terjadi kesalahan.';
  return {
    ok: false,
    kind,
    ...(provider ? { provider } : {}),
    error: message,
    hint: KIND_HINT[kind] || KIND_HINT.unknown,
    ...(e && e.detail ? { detail: String(e.detail).slice(0, 200) } : {}),
  };
}

function wrap(provider, out, startedAt) {
  const name = PROVIDERS[provider].name;
  if (out.done) {
    return {
      ok: true,
      done: true,
      result: { provider, providerName: name, ...out.result, elapsedMs: Date.now() - startedAt },
    };
  }
  const { state, waitMs, label, step, maxStep } = out;
  return {
    ok: true,
    done: false,
    pending: { provider, providerName: name, waitMs, label, step, maxStep },
    state: { p: provider, s: state },
  };
}

/**
 * body: { input, provider? }  -> mulai
 *       { state }              -> lanjut (khusus provider bertahap seperti move2link)
 * Selalu mengembalikan objek { ok, ... } (tidak melempar error).
 */
export async function run(body) {
  const t0 = Date.now();
  let provider = null;
  try {
    if (body && body.state) {
      const prov = String(body.state.p || '');
      if (prov !== 'move2link') fail('bad_input', 'State tidak valid.');
      provider = 'move2link';
      return wrap('move2link', await move2link.advance(body.state.s), t0);
    }

    const input = String((body && body.input) || '').trim();
    if (!input) fail('bad_input', 'Link belum diisi.');
    if (input.length > 2000) fail('bad_input', 'Input terlalu panjang.');

    const chosen = body && body.provider && body.provider !== 'auto' ? String(body.provider) : null;
    if (chosen && !PROVIDERS[chosen]) fail('bad_input', 'Provider tidak dikenal.');
    provider = chosen || detectProvider(input);
    if (!provider) {
      fail('bad_input', 'Provider tidak terdeteksi. Pilih provider secara manual atau pakai link lengkap.');
    }

    if (provider === 'move2link') return wrap(provider, await move2link.start(input), t0);
    const result = await oneShot[provider].resolve(input);
    return wrap(provider, { done: true, result }, t0);
  } catch (e) {
    return errorOut(e, provider);
  }
}
