# MuuiLink by Mujotz

Web bypass link skip untuk **move2link**, **sub2unlock**, **bicolink**, dan **sfl.gl**. Frontend statis (`public/`) + serverless API (`api/`) yang siap dideploy ke Vercel.

## Deploy ke Vercel
1. Upload folder ini ke GitHub (atau pakai `vercel` CLI).
2. Di Vercel: **Add New > Project**, pilih repo. Framework Preset: **Other**. Build Command dan Output Directory dibiarkan kosong. Node.js version: **22.x**.
3. Deploy. Selesai, tidak ada environment variable yang wajib.

Lewat CLI: `npm i -g vercel` lalu `vercel --prod` di folder ini.

## Jalan lokal / VPS
```
npm run dev      # http://localhost:3000  (Node 22)
npm test         # 19 tes, semua pakai mock, tanpa internet
```

## Kalau sfl.gl error 403 "just a moment..."
Itu halaman challenge Cloudflare yang menolak IP datacenter (termasuk IP Vercel). Kodenya tidak bisa memperbaiki ini dari Vercel. Solusinya: jalankan **API** di tempat dengan IP yang tidak diblok (VPS bersih, atau HP/PC sendiri lewat Termux), sedangkan tampilan tetap boleh di Vercel.
1. Di VPS/Termux: `npm run dev` (Node 22). Opsional `ALLOW_ORIGIN=https://situsmu.vercel.app` supaya hanya domainmu yang boleh memanggil API.
2. Di `public/index.html`, isi `<meta name="muui-api" content="https://alamat-api-mu">` lalu deploy ulang ke Vercel.

## Struktur
```
public/            index.html, style.css, app.js, favicon.svg   (UI)
api/resolve.js     endpoint POST /api/resolve
api/health.js      endpoint GET  /api/health
lib/providers/     move2link.js, sub2unlock.js, bicolink.js, sflgl.js
lib/               common.js (HTTP, error, cookie jar), detect.js, service.js, ratelimit.js
test/              tes otomatis
dev.js             server lokal yang meniru Vercel
vercel.json        maxDuration 60 detik + header keamanan
```

## Cara kerja di Vercel
- **Move2Link** punya hitung mundur anti-bot 6 sampai 12 detik per langkah. Supaya fungsi tidak kena batas durasi, server hanya mengerjakan satu panggilan API per request, dan **browser yang menunggu** lalu memanggil langkah berikutnya.
- **Sfl.gl** (sekitar 2 sampai 6 detik) dan **Bicolink** (sekitar 8 sampai 15 detik) selesai dalam satu request.
- **Sub2Unlock** memakai jalur HTTP cepat. Mode browser (puppeteer) dari script aslinya tidak ikut, karena tidak bisa jalan di Vercel.

## Batasan yang perlu kamu tahu
- IP server Vercel adalah IP datacenter. Situs yang memblokir datacenter (Cloudflare, dll.) akan membuat bypass gagal, dan errornya ditampilkan apa adanya di kartu hasil.
- **Bicolink** menolak TLS Node dan script aslinya memakai binary `curl`. Server akan memakai curl kalau ada, kalau tidak ada akan jatuh ke fetch dan kemungkinan ditolak. Kalau bicolink penting buatmu, jalankan `npm run dev` di VPS yang punya curl.
- Situs-situs ini bisa mengubah strukturnya kapan saja. Kalau error `parse_changed` muncul, parser di `lib/providers/` perlu diperbarui.
- Rate limit di `lib/ratelimit.js` bersifat best-effort (per instance fungsi).

## Kredit
Protokol dan logika bypass berasal dari script move2link, sub2unlock, bicolink, dan sfl.gl milik Mujotz. Proyek ini membungkusnya menjadi web.
