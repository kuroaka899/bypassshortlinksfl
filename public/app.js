(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var NAMES = { move2link: 'Move2Link', sub2unlock: 'Sub2Unlock', bicolink: 'Bicolink', sflgl: 'SFL.gl' };
  var HOSTS = {
    move2link: /(^|\.)(move2link\.(co|com)|siendu\.com)$/i,
    sub2unlock: /(^|\.)sub2unlock\.(io|com)$/i,
    bicolink: /(^|\.)bicolink\.com$/i,
    sflgl: /(^|\.)sfl\.gl$/i
  };
  var JWT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
  var MAX_ITEMS = 10;
  var HISTORY_KEY = 'muuilink_history_v1';
  var state = { provider: 'auto', busy: false };

  /* ---------- util ---------- */
  function safeGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* abaikan */ } }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function apiBase() {
    var m = document.querySelector('meta[name="muui-api"]');
    var v = m ? String(m.getAttribute('content') || '').trim().replace(/\/+$/, '') : '';
    return /^https?:\/\//i.test(v) ? v : '';
  }
  function isHttp(u) { return /^https?:\/\//i.test(String(u || '')); }

  var toastTimer;
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.className = (isErr ? 'err ' : '') + 'show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ''; }, 2800);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'sr';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  function doCopy(text) {
    copyText(text).then(function (ok) { toast(ok ? 'Link disalin!' : 'Gagal menyalin, salin manual ya', !ok); });
  }

  function burst(list) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!document.body.animate) return;
    for (var i = 0; i < 20; i++) {
      var c = el('div', 'confetti', list[i % list.length]);
      c.style.left = window.innerWidth / 2 + 'px';
      c.style.top = window.innerHeight * 0.55 + 'px';
      document.body.appendChild(c);
      var dx = (Math.random() - 0.5) * Math.min(520, window.innerWidth);
      var dy = -(120 + Math.random() * 300);
      var rot = (Math.random() - 0.5) * 720;
      var a = c.animate([
        { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(' + rot + 'deg)', opacity: 1, offset: 0.55 },
        { transform: 'translate(' + dx * 1.1 + 'px,' + (dy + 420) + 'px) rotate(' + rot * 1.4 + 'deg)', opacity: 0 }
      ], { duration: 1200 + Math.random() * 500, easing: 'cubic-bezier(.2,.7,.4,1)' });
      a.onfinish = (function (n) { return function () { n.remove(); }; })(c);
    }
  }

  /* ---------- deteksi provider (cermin dari server) ---------- */
  function detect(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    if (JWT.test(s)) return 'move2link';
    var u;
    try { u = new URL(s); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    for (var k in HOSTS) { if (HOSTS[k].test(u.hostname)) return k; }
    if (JWT.test(u.searchParams.get('token') || '')) return 'move2link';
    return null;
  }

  function parseLines() {
    var seen = {};
    var out = [];
    $('input').value.split(/\r?\n/).forEach(function (l) {
      var t = l.trim();
      if (t && !seen[t]) { seen[t] = true; out.push(t); }
    });
    return out;
  }

  function updateDetect() {
    var lines = parseLines();
    var box = $('detect');
    if (!lines.length) { box.textContent = 'Belum ada link.'; return; }
    var extra = lines.length > MAX_ITEMS ? ' Hanya ' + MAX_ITEMS + ' link pertama yang diproses.' : '';
    lines = lines.slice(0, MAX_ITEMS);
    if (state.provider !== 'auto') {
      box.textContent = 'Provider manual: ' + NAMES[state.provider] + ' untuk ' + lines.length + ' link.' + extra;
      return;
    }
    var counts = {};
    lines.forEach(function (l) { var p = detect(l) || 'unknown'; counts[p] = (counts[p] || 0) + 1; });
    var parts = [];
    Object.keys(counts).forEach(function (k) {
      parts.push((k === 'unknown' ? 'tidak dikenal' : NAMES[k]) + ' ×' + counts[k]);
    });
    box.textContent = 'Terdeteksi: ' + parts.join(', ') + '.' + extra;
  }

  /* ---------- tab ---------- */
  function openTab(name) {
    ['bypass', 'history', 'info'].forEach(function (n) {
      $('p-' + n).classList.toggle('show', n === name);
      $('t-' + n).setAttribute('aria-selected', String(n === name));
    });
    if (name === 'history') renderHistory();
    window.scrollTo({ top: 0 });
  }
  document.querySelectorAll('nav [data-tab]').forEach(function (b) {
    b.addEventListener('click', function () { openTab(b.dataset.tab); });
  });

  /* ---------- chip provider ---------- */
  document.querySelectorAll('#chips .chip').forEach(function (c) {
    c.addEventListener('click', function () {
      state.provider = c.dataset.p;
      document.querySelectorAll('#chips .chip').forEach(function (x) {
        x.setAttribute('aria-checked', String(x === c));
      });
      updateDetect();
    });
  });
  $('input').addEventListener('input', updateDetect);
  $('input').addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); startRun(); }
  });

  $('btnPaste').addEventListener('click', function () {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      toast('Browser tidak mengizinkan tempel otomatis, tempel manual ya', true);
      $('input').focus();
      return;
    }
    navigator.clipboard.readText().then(function (t) {
      t = (t || '').trim();
      if (!t) { toast('Clipboard kosong', true); return; }
      var cur = $('input').value.trim();
      $('input').value = cur ? cur + '\n' + t : t;
      updateDetect();
      toast('Link ditempel');
    }, function () {
      toast('Izin clipboard ditolak, tempel manual ya', true);
      $('input').focus();
    });
  });
  $('btnClear').addEventListener('click', function () {
    $('input').value = '';
    updateDetect();
    $('input').focus();
  });

  /* ---------- API ---------- */
  async function callApi(body) {
    var last = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      var timer = null;
      try {
        var ctl = new AbortController();
        timer = setTimeout(function () { ctl.abort(); }, 58000);
        var r = await fetch(apiBase() + '/api/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctl.signal
        });
        clearTimeout(timer);
        var text = await r.text();
        var j = null;
        try { j = JSON.parse(text); } catch (e) { j = null; }
        if (j && typeof j === 'object') return j;
        last = { ok: false, kind: 'service_down', error: 'Server membalas dengan format yang tidak terduga (HTTP ' + r.status + ').', hint: 'Coba lagi sebentar lagi.' };
        if (r.status < 500) return last;
      } catch (e) {
        clearTimeout(timer);
        last = {
          ok: false,
          kind: 'network',
          error: e && e.name === 'AbortError' ? 'Server terlalu lama membalas (timeout).' : 'Tidak bisa terhubung ke server. Cek koneksi internet kamu.',
          hint: 'Coba lagi sebentar lagi.'
        };
      }
      await sleep(1000 * (attempt + 1));
    }
    return last;
  }

  /* ---------- kartu hasil ---------- */
  function makeCard(input) {
    var root = el('article', 'res run');
    var top = el('div', 'res-top');
    var pv = el('span', 'pv', 'MENUNGGU');
    var st = el('span', 'st', 'Antre…');
    top.appendChild(pv);
    top.appendChild(st);
    var src = el('p', 'src', input);
    var prog = el('div', 'prog indet');
    var bar = document.createElement('i');
    prog.appendChild(bar);
    var note = el('p', 'note', '');
    var body = el('div', 'body');
    root.appendChild(top);
    root.appendChild(src);
    root.appendChild(prog);
    root.appendChild(note);
    root.appendChild(body);
    return { root: root, pv: pv, st: st, prog: prog, bar: bar, note: note, body: body };
  }

  function cardRunning(c, text) {
    c.root.className = 'res run';
    c.st.textContent = 'Memproses…';
    c.prog.style.display = '';
    c.prog.className = 'prog indet';
    c.bar.style.width = '';
    c.note.textContent = text || '';
    c.body.textContent = '';
  }

  function cardCountdown(c, ms, label) {
    return new Promise(function (resolve) {
      var start = Date.now();
      var end = start + ms;
      c.prog.className = 'prog';
      (function tick() {
        var now = Date.now();
        var left = end - now;
        if (left <= 0) { c.bar.style.width = '100%'; resolve(); return; }
        c.bar.style.width = Math.min(100, ((now - start) / ms) * 100) + '%';
        c.note.textContent = label + ' · tunggu ' + Math.ceil(left / 1000) + ' dtk (gerbang anti-bot)';
        setTimeout(tick, 150);
      })();
    });
  }

  function cardDone(c, r, totalMs) {
    c.root.className = 'res ok';
    c.pv.textContent = r.providerName || 'OK';
    c.st.textContent = 'Selesai ✔';
    c.prog.style.display = 'none';
    c.note.textContent = '';
    c.body.textContent = '';

    var dest = r.destination_url;
    c.body.appendChild(el('code', 'dest', dest));
    var btns = el('div', 'btns');
    var copy = el('button', 'btn small', 'Salin');
    copy.type = 'button';
    copy.addEventListener('click', function () { doCopy(dest); });
    btns.appendChild(copy);
    if (isHttp(dest)) {
      var open = el('a', 'btn small cyan', 'Buka link');
      open.href = dest;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      btns.appendChild(open);
    }
    c.body.appendChild(btns);

    var d = document.createElement('details');
    d.appendChild(el('summary', '', 'Detail'));
    var inner = el('div', 'in');
    var secs = Math.max(0.1, (totalMs || r.elapsedMs || 0) / 1000).toFixed(1);
    var meta = 'Host tujuan: ' + (r.destination_host || '-') + ' · Waktu: ' + secs + ' dtk';
    if (r.views) meta += ' · Langkah: ' + r.views;
    inner.appendChild(el('p', '', meta));
    var chain = (r.redirect_chain || []).filter(function (x) { return typeof x === 'string'; });
    if (chain.length) {
      var ol = document.createElement('ol');
      chain.forEach(function (u) { ol.appendChild(el('li', '', u)); });
      inner.appendChild(ol);
    }
    d.appendChild(inner);
    c.body.appendChild(d);
  }

  function cardFail(c, j, retry, input) {
    c.root.className = 'res bad';
    c.pv.textContent = c.pv.textContent === 'MENUNGGU' ? 'GAGAL' : c.pv.textContent;
    c.st.textContent = 'Gagal ✖';
    c.prog.style.display = 'none';
    c.note.textContent = '';
    c.body.textContent = '';
    c.body.appendChild(el('p', 'errmsg', (j && j.error) || 'Terjadi kesalahan.'));
    if (j && j.hint) c.body.appendChild(el('p', 'errhint', j.hint));
    if (j && j.detail) c.body.appendChild(el('p', 'errdetail', 'Detail: ' + j.detail));

    var btns = el('div', 'btns');
    var again = el('button', 'btn small pink', 'Coba lagi');
    again.type = 'button';
    again.addEventListener('click', function () { if (!state.busy) retry(); });
    btns.appendChild(again);
    c.body.appendChild(btns);
  }

  /* ---------- proses satu link ---------- */
  async function runInto(c, input, forced) {
    var t0 = Date.now();
    var body = { input: input };
    if (forced && forced !== 'auto') body.provider = forced;
    var guess = forced && forced !== 'auto' ? forced : detect(input);
    c.pv.textContent = guess ? NAMES[guess] : 'AUTO';
    cardRunning(c, 'Menghubungi server…');

    for (var guard = 0; guard < 40; guard++) {
      var j = await callApi(body);
      if (!j || !j.ok) {
        cardFail(c, j, function () { retryOne(c, input, forced); }, input);
        return false;
      }
      if (j.done) {
        cardDone(c, j.result, Date.now() - t0);
        saveHistory(input, j.result);
        return true;
      }
      var p = j.pending;
      c.pv.textContent = p.providerName || c.pv.textContent;
      await cardCountdown(c, (p.waitMs || 0) + 400, p.label || 'Menunggu');
      cardRunning(c, 'Lanjut ke langkah berikutnya…');
      body = { state: j.state };
    }
    cardFail(c, { error: 'Terlalu banyak langkah, proses dibatalkan.', hint: 'Coba lagi nanti.' }, function () { retryOne(c, input, forced); });
    return false;
  }

  async function retryOne(c, input, forced) {
    if (state.busy) return;
    setBusy(true);
    var ok = false;
    try { ok = await runInto(c, input, forced); } catch (e) { cardFail(c, { error: 'Terjadi kesalahan di browser.' }, function () { retryOne(c, input, forced); }); }
    setBusy(false);
    if (ok) { toast('Berhasil!'); burst(['🔗', '✨', '⚡']); }
  }

  function setBusy(b) {
    state.busy = b;
    var go = $('go');
    go.disabled = b;
    go.textContent = b ? 'MEMPROSES…' : 'GAS BYPASS!';
  }

  async function startRun() {
    if (state.busy) return;
    var lines = parseLines().slice(0, MAX_ITEMS);
    if (!lines.length) {
      toast('Tempel link dulu', true);
      $('input').classList.add('shake');
      setTimeout(function () { $('input').classList.remove('shake'); }, 450);
      $('input').focus();
      return;
    }
    var forced = state.provider;
    setBusy(true);
    var box = $('results');
    box.textContent = '';
    var cards = lines.map(function (l) {
      var c = makeCard(l);
      box.appendChild(c.root);
      return c;
    });
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });

    var ok = 0;
    for (var i = 0; i < lines.length; i++) {
      try {
        if (await runInto(cards[i], lines[i], forced)) ok++;
      } catch (e) {
        (function (c, l) { cardFail(c, { error: 'Terjadi kesalahan di browser.' }, function () { retryOne(c, l, forced); }); })(cards[i], lines[i]);
      }
    }
    setBusy(false);
    if (ok > 0) { toast(ok + ' dari ' + lines.length + ' link berhasil'); burst(['🔗', '✨', '⚡']); }
    else toast('Belum ada link yang berhasil', true);
  }
  $('go').addEventListener('click', startRun);

  /* ---------- riwayat ---------- */
  function loadHistory() {
    try {
      var a = JSON.parse(safeGet(HISTORY_KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function saveHistory(input, r) {
    var list = loadHistory().filter(function (x) { return x && x.i !== input; });
    list.unshift({ i: String(input).slice(0, 300), d: String(r.destination_url).slice(0, 1000), p: r.providerName || '', t: Date.now() });
    safeSet(HISTORY_KEY, JSON.stringify(list.slice(0, 30)));
  }
  function renderHistory() {
    var box = $('historyList');
    box.textContent = '';
    var list = loadHistory();
    $('btnWipe').style.display = list.length ? '' : 'none';
    if (!list.length) {
      box.appendChild(el('div', 'empty', 'Belum ada riwayat. Hasil bypass yang berhasil akan muncul di sini.'));
      return;
    }
    list.forEach(function (x) {
      var item = el('div', 'hitem');
      var h = el('div', 'h');
      h.appendChild(el('span', '', x.p || 'Link'));
      h.appendChild(el('span', '', x.t ? new Date(x.t).toLocaleString('id-ID') : ''));
      item.appendChild(h);
      item.appendChild(el('div', 'u', x.d));
      var btns = el('div', 'btns');
      var cp = el('button', 'btn small', 'Salin');
      cp.type = 'button';
      cp.addEventListener('click', function () { doCopy(x.d); });
      btns.appendChild(cp);
      if (isHttp(x.d)) {
        var op = el('a', 'btn small cyan', 'Buka link');
        op.href = x.d;
        op.target = '_blank';
        op.rel = 'noopener noreferrer';
        btns.appendChild(op);
      }
      item.appendChild(btns);
      box.appendChild(item);
    });
  }
  $('btnWipe').addEventListener('click', function () {
    safeSet(HISTORY_KEY, '[]');
    renderHistory();
    toast('Riwayat dihapus');
  });

  updateDetect();
})();
