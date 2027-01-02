# PNI-QMS — Arsitektur Integrasi Permanen

Konfigurasi integrasi **Supabase**, **Google AI Studio (Gemini)**, dan **Cloudflare Workers** dipisahkan dari `index.html` sehingga **tetap permanen meskipun `index.html` di GitHub ditimpa versi terbaru**.

## Komponen Utama

1. **`pni-integration.js`**
   Bootstrap permanen sisi klien yang mengisi default koneksi (jika kosong) tanpa menimpa pengaturan khusus pengguna:
   - Supabase Project URL, Publishable Key, Workspace ID (`pni-main`), Auto-Sync (`true` pada inisialisasi awal)
   - Google AI Studio melalui Supabase Edge Function `gemini-qms` (mode `edge`, default model `gemini-3.5-flash-lite`)
   - Helper diagnostik di browser console: `PNI_INTEGRATION.status()`, `PNI_INTEGRATION.checkHealth()`, `PNI_INTEGRATION.resetDefaults()`

2. **`supabase/functions/gemini-qms/index.ts`** (Supabase Edge Function v4)
   - Proxy aman ke Google AI Studio (`GEMINI_API_KEY` tersimpan di Supabase Secrets)
   - Mendukung teks & **Vision/OCR** (`imageBase64` + `mimeType`)
   - Validasi model, **auto-fallback** otomatis ke `gemini-3.5-flash-lite` bila model lama (seperti `gemini-2.5-flash`) ditolak Google AI Studio
   - Timeout 25 detik dan penggabungan multi-part respons
   - Endpoint health check `GET /functions/v1/gemini-qms`

3. **`worker.js` + `wrangler.jsonc`** (Cloudflare Workers)
   - Menyajikan aset statis aplikasi (`env.ASSETS`)
   - Menyuntikkan `window.__PNI_ENV__` dan `<script src="/pni-integration.js?v=1"></script>` otomatis ke `<head>` melalui `HTMLRewriter`
   - Menyediakan endpoint:
     - `GET /api/health`
     - `GET /api/config`
     - `GET|POST /api/ai` (proxy same-origin ke Supabase Edge Function `gemini-qms`)

4. **`.github/workflows/inject-permanent-integration.yml`**
   - Berjalan otomatis setiap kali `index.html` di-push/ditimpa di branch `main`
   - Jika tag `pni-integration.js` hilang, otomatis disuntikkan kembali sebelum `</head>` sehingga **GitHub Pages (`pni-qms.my.id`)** juga selalu memiliki integrasi permanen.
