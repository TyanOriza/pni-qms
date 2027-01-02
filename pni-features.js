/**
 * PNI-QMS Modular Features v1.0
 * -----------------------------
 * Modul terpisah & permanen (aman saat index.html ditimpa di GitHub):
 *  1. PWA install prompt + Service Worker registration (/sw.js)
 *  2. Pusat Notifikasi Real-time (SPK Top Urgent, Hold, CPAR deadline, deteksi update cloud)
 *     + Webhook opsional (Telegram / Discord / WA gateway)
 *  3. Upload Foto Cacat / Bukti Inspeksi -> public.qms_defect_attachments
 *  4. Scan QR / Barcode Lot (BarcodeDetector + fallback manual)
 *  5. Laporan Bulanan ISO 9001:2015 (Cetak/PDF A4 & Export CSV/Excel)
 *  6. Sinkronisasi tabel terpisah (qms_sample_memos & immutable qms_audit_records)
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__PNI_FEATURES_LOADED__) return;
  window.__PNI_FEATURES_LOADED__ = true;

  var WEBHOOK_KEY = 'pni_alert_webhook_v1';
  var LAST_REMOTE_TS_KEY = 'pni_last_remote_ts_v1';
  var deferredInstallPrompt = null;
  var activeScanStream = null;
  var scanRafId = null;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function notify(msg, type) {
    if (typeof window.toast === 'function') {
      try { window.toast(msg, type || 'info'); return; } catch (_e) {}
    }
    try { console.log('[PNI-Features]', type || 'info', msg); } catch (_e) {}
  }

  function getIntegration() {
    return window.PNI_INTEGRATION || null;
  }

  function getSbBase() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem('pni_supabase_config_v1') || 'null'); } catch (_e) {}
    var d = (getIntegration() && getIntegration().defaults && getIntegration().defaults.supabase) || {};
    return {
      url: String((raw && raw.url) || d.url || 'https://ljmxxqpywfazkillyyqd.supabase.co').replace(/\/+$/, ''),
      anonKey: (raw && raw.anonKey) || d.anonKey || '',
      workspaceId: (raw && raw.workspaceId) || d.workspaceId || 'pni-main',
    };
  }

  function getAuthSession() {
    try { return JSON.parse(localStorage.getItem('pni_sb_auth_session_v1') || 'null'); } catch (_e) { return null; }
  }

  function hasCloud() {
    var s = getAuthSession();
    return !!(s && s.access_token && s.user);
  }

  async function sbRequest(path, opts) {
    var sb = getSbBase();
    var s = getAuthSession();
    var token = (s && s.access_token) || '';
    var headers = {
      apikey: sb.anonKey,
      'Content-Type': 'application/json',
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    else if (sb.anonKey && sb.anonKey.indexOf('sb_publishable_') !== 0) headers.Authorization = 'Bearer ' + sb.anonKey;
    if (opts && opts.prefer) headers.Prefer = opts.prefer;
    var res = await fetch(sb.url + '/rest/v1' + path, {
      method: (opts && opts.method) || 'GET',
      headers: headers,
      body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
    });
    var data = await res.json().catch(function () { return null; });
    if (!res.ok) {
      var msg = (data && (data.message || data.hint)) || ('HTTP ' + res.status);
      if (/permission denied|jwt|401|row-level/i.test(msg) && !token) {
        msg = 'Silakan masuk dengan akun Email (Cloud) terlebih dahulu untuk memakai fitur cloud ini.';
      }
      throw new Error(msg);
    }
    return data;
  }

  function getState() {
    return (window.state && typeof window.state === 'object') ? window.state : {};
  }

  /* ======================== 1. PWA ======================== */
  function initPwa() {
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateFabBadge();
    });
    window.addEventListener('appinstalled', function () {
      deferredInstallPrompt = null;
      notify('PNI-QMS berhasil di-install!', 'success');
    });
  }

  async function installPwaApp() {
    if (!deferredInstallPrompt) {
      notify('Untuk install di HP: buka menu browser → "Tambahkan ke Layar Utama / Install App".', 'info');
      return;
    }
    deferredInstallPrompt.prompt();
    try { await deferredInstallPrompt.userChoice; } catch (_e) {}
    deferredInstallPrompt = null;
  }

  /* ======================== 2. ALERT & REALTIME ======================== */
  function computeLiveAlerts() {
    var st = getState();
    var alerts = [];
    var reqs = Array.isArray(st.requestsList) ? st.requestsList : [];
    reqs.forEach(function (r) {
      if (!r) return;
      var status = String(r.status || '');
      if (String(r.priority || '').toLowerCase().indexOf('urgent') !== -1 && !/selesai|done|close/i.test(status)) {
        alerts.push({
          cat: 'urgent',
          title: 'SPK / Memo Top Urgent: ' + (r.memoNo || r.id || '-'),
          body: (r.customer || '-') + ' · ' + (r.item || '-') + ' · Target: ' + (r.targetDate || '-'),
        });
      }
    });

    var holds = []
      .concat(Array.isArray(st.holdList) ? st.holdList : [])
      .concat(Array.isArray(st.ncrList) ? st.ncrList : [])
      .concat(Array.isArray(st.quarantineList) ? st.quarantineList : []);
    holds.forEach(function (h) {
      if (!h) return;
      var status = String(h.status || '');
      if (!/selesai|close|release|done/i.test(status)) {
        alerts.push({
          cat: 'hold',
          title: 'Hold / NCR Aktif: ' + (h.no || h.ncrNo || h.lot || h.id || '-'),
          body: (h.product || h.item || h.customer || '-') + ' · Status: ' + (status || 'Open'),
        });
      }
    });

    var cpars = Array.isArray(st.cparList) ? st.cparList : [];
    var now = Date.now();
    cpars.forEach(function (c) {
      if (!c) return;
      if (/close|selesai|done/i.test(String(c.status || ''))) return;
      var dl = c.dueDate || c.targetDate || c.deadline || '';
      var daysLeft = dl ? Math.ceil((new Date(dl).getTime() - now) / 86400000) : null;
      if (daysLeft !== null && daysLeft <= 7) {
        alerts.push({
          cat: 'cpar',
          title: (daysLeft < 0 ? 'CPAR Terlambat: ' : 'CPAR Mendekati Deadline: ') + (c.no || c.cparNo || c.id || '-'),
          body: (c.issue || c.title || c.problem || '-') + ' · Deadline: ' + dl + (daysLeft < 0 ? ' (lewat ' + Math.abs(daysLeft) + ' hari)' : ' (' + daysLeft + ' hari lagi)'),
        });
      }
    });

    return alerts;
  }

  function startRemoteUpdateWatcher() {
    if (!/^https?:$/.test(location.protocol)) return;
    setInterval(async function () {
      if (document.hidden) return;
      try {
        var sb = getSbBase();
        var rows = await sbRequest('/qc_hub_state?id=eq.' + encodeURIComponent(sb.workspaceId) + '&select=updated_at,updated_by');
        if (!Array.isArray(rows) || !rows[0] || !rows[0].updated_at) return;
        var remoteTs = String(rows[0].updated_at);
        var lastTs = localStorage.getItem(LAST_REMOTE_TS_KEY) || '';
        if (lastTs && remoteTs > lastTs) {
          notify('Ada pembaruan data terbaru di cloud (' + (rows[0].updated_by || 'rekan tim') + '). Tarik/refresh bila perlu.', 'info');
        }
        localStorage.setItem(LAST_REMOTE_TS_KEY, remoteTs);
      } catch (_e) {}
    }, 30000);
  }

  async function sendWebhookAlert(text) {
    var url = (localStorage.getItem(WEBHOOK_KEY) || '').trim();
    if (!url) throw new Error('Isi Webhook URL terlebih dahulu (Telegram/Discord/WA gateway).');
    var payload = url.indexOf('discord.com') !== -1
      ? { content: text }
      : { text: text, message: text };
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Gagal kirim webhook (HTTP ' + res.status + ')');
    return true;
  }

  function openAlertsModal() {
    if (typeof window.openModal !== 'function') return;
    var alerts = computeLiveAlerts();
    var wh = localStorage.getItem(WEBHOOK_KEY) || '';
    var colorMap = {
      urgent: 'border-rose-200 bg-rose-50 text-rose-800',
      hold: 'border-amber-200 bg-amber-50 text-amber-800',
      cpar: 'border-indigo-200 bg-indigo-50 text-indigo-800',
      info: 'border-sky-200 bg-sky-50 text-sky-800',
    };
    var listHtml = alerts.length
      ? alerts.slice(0, 30).map(function (a) {
          return '<div class="p-3 rounded-xl border ' + (colorMap[a.cat] || colorMap.info) + '">' +
            '<div class="text-xs font-bold">' + esc(a.title) + '</div>' +
            '<div class="text-[11px] opacity-85 mt-0.5">' + esc(a.body) + '</div>' +
          '</div>';
        }).join('')
      : '<div class="p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 text-xs font-medium text-center">Semua aman! Tidak ada SPK Top Urgent, Hold aktif, atau CPAR mepet deadline.</div>';

    var body =
      '<div class="space-y-3 text-sm">' +
        '<div class="flex items-center justify-between">' +
          '<span class="text-xs font-bold text-slate-600">' + alerts.length + ' Peringatan Aktif</span>' +
          '<button type="button" onclick="window.PNI_FEATURES.sendAlertsToWebhook()" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold">Kirim Alert ke Webhook</button>' +
        '</div>' +
        '<div class="space-y-2 max-h-[300px] overflow-y-auto pr-1">' + listHtml + '</div>' +
        '<div class="pt-3 border-t border-slate-200 space-y-1.5">' +
          '<label class="block text-[11px] font-semibold text-slate-600">Webhook Pengingat Otomatis (opsional: Discord / Telegram relay / WA gateway)</label>' +
          '<div class="flex gap-2">' +
            '<input id="pni-webhook-url" type="url" value="' + esc(wh) + '" placeholder="https://..." class="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs" />' +
            '<button type="button" onclick="window.PNI_FEATURES.saveWebhook()" class="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-semibold">Simpan</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    window.openModal('Pusat Notifikasi & Pengingat QMS', body, '<button onclick="closeModal()" class="px-4 py-2 rounded-lg border text-xs font-semibold">Tutup</button>');
  }

  /* ======================== 3. FOTO CACAT / BUKTI INSPEKSI ======================== */
  function compressImageFile(file, maxSide, quality) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function (ev) {
        var img = new Image();
        img.onload = function () {
          try {
            var w = img.width;
            var h = img.height;
            if (w > maxSide || h > maxSide) {
              if (w >= h) { h = Math.round(h * maxSide / w); w = maxSide; }
              else { w = Math.round(w * maxSide / h); h = maxSide; }
            }
            var c = document.createElement('canvas');
            c.width = w; c.height = h;
            c.getContext('2d').drawImage(img, 0, 0, w, h);
            resolve(c.toDataURL('image/jpeg', quality));
          } catch (e) { reject(e); }
        };
        img.onerror = function () { reject(new Error('File gambar tidak valid.')); };
        img.src = ev.target.result;
      };
      reader.onerror = function () { reject(new Error('Gagal membaca file.')); };
      reader.readAsDataURL(file);
    });
  }

  async function openDefectPhotoModal(prefillLot) {
    if (typeof window.openModal !== 'function') return;
    var body =
      '<div class="space-y-4 text-sm">' +
        '<form id="pni-defect-form" onsubmit="return window.PNI_FEATURES.submitDefectPhoto(event)" class="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">' +
          '<div class="grid grid-cols-2 gap-2">' +
            '<div><label class="block text-[11px] font-semibold text-slate-600 mb-0.5">No. Lot / SPK</label><input id="pni-def-lot" required value="' + esc(prefillLot || '') + '" placeholder="LOT-2027-001" class="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" /></div>' +
            '<div><label class="block text-[11px] font-semibold text-slate-600 mb-0.5">Tingkat</label><select id="pni-def-sev" class="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"><option>Minor</option><option>Major</option><option>Critical</option></select></div>' +
          '</div>' +
          '<div><label class="block text-[11px] font-semibold text-slate-600 mb-0.5">Jenis Cacat</label><input id="pni-def-type" placeholder="Contoh: Delaminasi, warna geser, pinhole" class="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" /></div>' +
          '<div><label class="block text-[11px] font-semibold text-slate-600 mb-0.5">Catatan</label><input id="pni-def-notes" placeholder="Keterangan lokasi / tindakan cepat" class="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs" /></div>' +
          '<div class="flex flex-wrap items-center gap-2">' +
            '<label class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer">' +
              '<input id="pni-def-file" type="file" accept="image/*" capture="environment" class="hidden" onchange="window.PNI_FEATURES.previewDefectFile(this)" />' +
              '📷 Ambil / Pilih Foto' +
            '</label>' +
            '<button type="submit" id="pni-def-save" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">Simpan ke Cloud</button>' +
            '<span id="pni-def-file-info" class="text-[11px] text-slate-500"></span>' +
          '</div>' +
          '<img id="pni-def-preview" class="hidden max-h-36 rounded-xl border border-slate-200" alt="Preview" />' +
          '<input id="pni-def-data" type="hidden" />' +
          '<div id="pni-def-msg"></div>' +
        '</form>' +
        '<div>' +
          '<div class="text-xs font-bold text-slate-700 mb-2">Galeri Bukti Terbaru (Cloud)</div>' +
          '<div id="pni-def-gallery" class="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs text-slate-400">Memuat...</div>' +
        '</div>' +
      '</div>';
    window.openModal('Foto Cacat / Bukti Inspeksi QC', body, '<button onclick="closeModal()" class="px-4 py-2 rounded-lg border text-xs font-semibold">Tutup</button>');
    loadDefectGallery();
  }

  async function previewDefectFile(inp) {
    var file = inp && inp.files && inp.files[0];
    if (!file) return;
    var msg = document.getElementById('pni-def-file-info');
    if (msg) msg.textContent = 'Mengompres...';
    try {
      var dataUrl = await compressImageFile(file, 800, 0.78);
      document.getElementById('pni-def-data').value = dataUrl;
      var prev = document.getElementById('pni-def-preview');
      if (prev) { prev.src = dataUrl; prev.classList.remove('hidden'); }
      if (msg) msg.textContent = Math.round(dataUrl.length * 0.75 / 1024) + ' KB siap diupload';
    } catch (e) {
      if (msg) msg.textContent = e.message;
    }
  }

  async function submitDefectPhoto(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var msgEl = document.getElementById('pni-def-msg');
    var dataUrl = (document.getElementById('pni-def-data') || {}).value || '';
    if (!dataUrl) {
      if (msgEl) msgEl.innerHTML = '<div class="text-xs text-rose-600 font-medium">Ambil atau pilih foto dulu ya.</div>';
      return false;
    }
    var btn = document.getElementById('pni-def-save');
    if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
    try {
      var s = getAuthSession() || {};
      var u = s.user || {};
      await sbRequest('/qms_defect_attachments', {
        method: 'POST',
        body: {
          created_by: u.id || null,
          created_by_email: u.email || null,
          lot_no: (document.getElementById('pni-def-lot').value || '').trim(),
          defect_type: (document.getElementById('pni-def-type').value || '').trim() || null,
          severity: document.getElementById('pni-def-sev').value || 'Minor',
          notes: (document.getElementById('pni-def-notes').value || '').trim() || null,
          image_data: dataUrl,
        },
        prefer: 'return=minimal',
      });
      await logAuditRecord('UPLOAD_DEFECT_PHOTO', 'defect', document.getElementById('pni-def-lot').value, 'Upload foto cacat ' + (document.getElementById('pni-def-type').value || ''));
      if (msgEl) msgEl.innerHTML = '<div class="text-xs text-emerald-700 font-medium">Foto tersimpan ke cloud!</div>';
      document.getElementById('pni-def-data').value = '';
      var prev = document.getElementById('pni-def-preview'); if (prev) prev.classList.add('hidden');
      loadDefectGallery();
    } catch (e) {
      if (msgEl) msgEl.innerHTML = '<div class="text-xs text-rose-600 font-medium">' + esc(e.message) + '</div>';
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Simpan ke Cloud'; }
    return false;
  }

  async function loadDefectGallery() {
    var gal = document.getElementById('pni-def-gallery');
    if (!gal) return;
    if (!hasCloud()) {
      gal.innerHTML = '<div class="col-span-full p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px]">Masuk dengan akun <b>Email (Cloud)</b> untuk melihat & menyimpan foto cacat ke Supabase.</div>';
      return;
    }
    try {
      var rows = await sbRequest('/qms_defect_attachments?select=id,lot_no,defect_type,severity,notes,image_data,created_by,created_at&order=created_at.desc&limit=12');
      if (!Array.isArray(rows) || !rows.length) {
        gal.innerHTML = '<div class="col-span-full text-[11px] text-slate-400">Belum ada foto cacat tersimpan.</div>';
        return;
      }
      var myUid = ((getAuthSession() || {}).user || {}).id;
      gal.innerHTML = rows.map(function (r) {
        return '<div class="rounded-xl border border-slate-200 overflow-hidden bg-white">' +
          '<img src="' + esc(r.image_data) + '" alt="' + esc(r.lot_no) + '" class="w-full h-24 object-cover" />' +
          '<div class="p-2">' +
            '<div class="font-bold text-slate-800 text-[11px] truncate">' + esc(r.lot_no) + '</div>' +
            '<div class="text-[10px] text-slate-500 truncate">' + esc(r.defect_type || '-') + ' · ' + esc(r.severity) + '</div>' +
            (myUid && r.created_by === myUid ? '<button type="button" onclick="window.PNI_FEATURES.deleteDefectPhoto(\'' + esc(r.id) + '\')" class="mt-1 text-[10px] text-rose-600 font-semibold hover:underline">Hapus</button>' : '') +
          '</div>' +
        '</div>';
      }).join('');
    } catch (e) {
      gal.innerHTML = '<div class="col-span-full text-[11px] text-rose-600">' + esc(e.message) + '</div>';
    }
  }

  async function deleteDefectPhoto(id) {
    try {
      await sbRequest('/qms_defect_attachments?id=eq.' + encodeURIComponent(id), { method: 'DELETE' });
      loadDefectGallery();
    } catch (e) { notify(e.message, 'error'); }
  }

  /* ======================== 4. SCAN QR / BARCODE LOT ======================== */
  function stopQrScanner() {
    if (scanRafId) { cancelAnimationFrame(scanRafId); scanRafId = null; }
    if (activeScanStream) {
      activeScanStream.getTracks().forEach(function (t) { t.stop(); });
      activeScanStream = null;
    }
  }

  async function openQrScannerModal() {
    if (typeof window.openModal !== 'function') return;
    stopQrScanner();
    var body =
      '<div class="space-y-3 text-sm">' +
        '<div id="pni-qr-video-wrap" class="rounded-2xl overflow-hidden bg-slate-900 aspect-video flex items-center justify-center text-white/70 text-xs">' +
          '<video id="pni-qr-video" autoplay playsinline muted class="w-full h-full object-cover hidden"></video>' +
          '<span id="pni-qr-status">Menyalakan kamera...</span>' +
        '</div>' +
        '<div class="flex gap-2">' +
          '<input id="pni-qr-result" placeholder="Hasil scan / ketik kode lot manual..." class="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono" />' +
          '<button type="button" onclick="window.PNI_FEATURES.useQrResult()" class="px-3 py-2 rounded-xl bg-sky-600 text-white text-xs font-bold">Foto Cacat</button>' +
        '</div>' +
        '<p class="text-[11px] text-slate-400">Mendukung kamera QR/Barcode otomatis di Chrome/Edge Android & Desktop. Jika kamera tidak tersedia, ketik kode lot secara manual.</p>' +
      '</div>';
    window.openModal('Scan QR / Barcode Lot', body, '<button onclick="window.PNI_FEATURES.stopQrScanner(); closeModal();" class="px-4 py-2 rounded-lg border text-xs font-semibold">Tutup</button>');

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Kamera tidak tersedia di perangkat/browser ini.');
      }
      var stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      activeScanStream = stream;
      var video = document.getElementById('pni-qr-video');
      var status = document.getElementById('pni-qr-status');
      if (!video) { stopQrScanner(); return; }
      video.srcObject = stream;
      video.classList.remove('hidden');
      if (status) status.classList.add('hidden');
      if (!('BarcodeDetector' in window)) {
        if (status) { status.classList.remove('hidden'); status.textContent = 'Kamera aktif (auto-scan tidak didukung browser ini — ketik kode lot di bawah).'; }
        return;
      }
      var detector = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
      var tick = async function () {
        if (!activeScanStream) return;
        try {
          var codes = await detector.detect(video);
          if (codes && codes[0] && codes[0].rawValue) {
            var resInp = document.getElementById('pni-qr-result');
            if (resInp) resInp.value = codes[0].rawValue;
            try { await navigator.clipboard.writeText(codes[0].rawValue); } catch (_e) {}
            notify('Lot terdeteksi: ' + codes[0].rawValue, 'success');
            stopQrScanner();
            return;
          }
        } catch (_e) {}
        scanRafId = requestAnimationFrame(tick);
      };
      scanRafId = requestAnimationFrame(tick);
    } catch (e) {
      var st = document.getElementById('pni-qr-status');
      if (st) st.textContent = e.message || 'Izin kamera ditolak.';
    }
  }

  function useQrResult() {
    var val = ((document.getElementById('pni-qr-result') || {}).value || '').trim();
    stopQrScanner();
    if (!val) { notify('Scan atau ketik kode lot dulu.', 'info'); return; }
    openDefectPhotoModal(val);
  }

  /* ======================== 5. LAPORAN BULANAN ISO ======================== */
  function buildMonthlySummary() {
    var st = getState();
    var reqs = Array.isArray(st.requestsList) ? st.requestsList : [];
    var urgent = reqs.filter(function (r) { return String(r.priority || '').toLowerCase().indexOf('urgent') !== -1; }).length;
    var holds = (Array.isArray(st.holdList) ? st.holdList : []).concat(Array.isArray(st.ncrList) ? st.ncrList : []);
    var openHolds = holds.filter(function (h) { return !/selesai|close|release|done/i.test(String(h.status || '')); }).length;
    var cpars = Array.isArray(st.cparList) ? st.cparList : [];
    var openCpars = cpars.filter(function (c) { return !/selesai|close|done/i.test(String(c.status || '')); }).length;
    var qcRows = Array.isArray(st.qcLogs) ? st.qcLogs : (Array.isArray(st.inspections) ? st.inspections : []);
    var passCount = qcRows.filter(function (q) { return /pass|ok|lulus|approve/i.test(String(q.result || q.status || '')); }).length;
    var passRate = qcRows.length ? Math.round((passCount / qcRows.length) * 1000) / 10 : null;
    var period = new Date().toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
    return { period: period, totalMemo: reqs.length, urgentMemo: urgent, totalHoldNcr: holds.length, openHoldNcr: openHolds, totalCpar: cpars.length, openCpar: openCpars, totalQc: qcRows.length, passRate: passRate };
  }

  function exportMonthlyCsv() {
    var s = buildMonthlySummary();
    var rows = [
      ['Laporan Bulanan ISO 9001:2015 — PT Putra Naga Indotama'],
      ['Periode', s.period],
      ['Dibuat Pada', new Date().toLocaleString('id-ID')],
      [],
      ['Indikator KPI', 'Nilai'],
      ['Total Memo / SPK Sampel', s.totalMemo],
      ['SPK Top Urgent', s.urgentMemo],
      ['Total Hold / NCR', s.totalHoldNcr],
      ['Hold / NCR Masih Open', s.openHoldNcr],
      ['Total CPAR', s.totalCpar],
      ['CPAR Masih Open', s.openCpar],
      ['Total Inspeksi QC', s.totalQc],
      ['Pass Rate QC (%)', s.passRate === null ? '-' : s.passRate + '%'],
    ];
    var csv = '\uFEFF' + rows.map(function (r) {
      return r.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'PNI-QMS-Laporan-ISO-' + new Date().toISOString().slice(0, 7) + '.csv';
    a.click();
    notify('CSV laporan bulanan berhasil diunduh!', 'success');
  }

  function printMonthlyPdf() {
    var s = buildMonthlySummary();
    var win = window.open('', '_blank');
    if (!win) { notify('Izinkan pop-up browser untuk mencetak PDF laporan.', 'error'); return; }
    win.document.write(
      '<!doctype html><html><head><meta charset="utf-8"><title>Laporan Bulanan ISO - ' + esc(s.period) + '</title>' +
      '<style>body{font-family:system-ui,Arial,sans-serif;padding:32px;color:#0f172a}h1{margin:0;font-size:20px}p.sub{color:#475569;margin:4px 0 20px;font-size:12px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #cbd5e1;padding:10px;text-align:left;font-size:13px}th{background:#f1f5f9}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:16px 0}.card{border:1px solid #cbd5e1;border-radius:10px;padding:12px}.lbl{font-size:11px;color:#64748b}.val{font-size:22px;font-weight:800;margin-top:4px}.sig{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:56px;text-align:center;font-size:12px}.sig div{border-top:1px solid #334155;padding-top:6px}</style></head><body>' +
      '<h1>LAPORAN BULANAN MANAGEMENT REVIEW — PNI-QMS</h1>' +
      '<p class="sub">PT Putra Naga Indotama · ISO 9001:2015 · Periode: ' + esc(s.period) + ' · Dicetak: ' + esc(new Date().toLocaleString('id-ID')) + '</p>' +
      '<div class="grid">' +
        '<div class="card"><div class="lbl">Pass Rate QC</div><div class="val">' + (s.passRate === null ? '-' : s.passRate + '%') + '</div></div>' +
        '<div class="card"><div class="lbl">Memo / SPK Sampel</div><div class="val">' + s.totalMemo + '</div></div>' +
        '<div class="card"><div class="lbl">Hold / NCR Open</div><div class="val">' + s.openHoldNcr + '</div></div>' +
        '<div class="card"><div class="lbl">CPAR Open</div><div class="val">' + s.openCpar + '</div></div>' +
      '</div>' +
      '<table><thead><tr><th>Indikator Mutu</th><th>Nilai</th></tr></thead><tbody>' +
        '<tr><td>Total Memo / SPK Sampel</td><td>' + s.totalMemo + '</td></tr>' +
        '<tr><td>SPK Top Urgent</td><td>' + s.urgentMemo + '</td></tr>' +
        '<tr><td>Total Hold / NCR (Open)</td><td>' + s.totalHoldNcr + ' (' + s.openHoldNcr + ')</td></tr>' +
        '<tr><td>Total CPAR (Open)</td><td>' + s.totalCpar + ' (' + s.openCpar + ')</td></tr>' +
        '<tr><td>Total Log Inspeksi QC</td><td>' + s.totalQc + '</td></tr>' +
      '</tbody></table>' +
      '<div class="sig"><div>Disusun Oleh (QC / R&amp;D)</div><div>Diperiksa Oleh (Mgr Mutu)</div><div>Disetujui Oleh (Pimpinan)</div></div>' +
      '<script>setTimeout(()=>window.print(),300)<\/script></body></html>'
    );
    win.document.close();
  }

  /* ======================== 6. AUDIT & MEMO TABLE SYNC ======================== */
  async function logAuditRecord(action, entityType, entityId, summary) {
    if (!hasCloud()) return;
    var s = getAuthSession() || {};
    var u = s.user || {};
    try {
      await sbRequest('/qms_audit_records', {
        method: 'POST',
        body: {
          actor_id: u.id || null,
          actor_email: u.email || null,
          actor_name: (u.user_metadata && u.user_metadata.full_name) || u.email || null,
          action: action,
          entity_type: entityType,
          entity_id: String(entityId || ''),
          summary: String(summary || ''),
        },
        prefer: 'return=minimal',
      });
    } catch (_e) {}
  }

  async function syncMemosToCloudTable() {
    if (!hasCloud()) { notify('Masuk dengan akun Email (Cloud) terlebih dahulu.', 'error'); return; }
    var reqs = Array.isArray(getState().requestsList) ? getState().requestsList : [];
    if (!reqs.length) { notify('Belum ada memo sampel untuk disinkronkan.', 'info'); return; }
    var u = (getAuthSession() || {}).user || {};
    var rows = reqs.map(function (r) {
      return {
        memo_no: String(r.memoNo || r.id || '').trim() || ('MEMO-' + Math.random().toString(36).slice(2, 8)),
        spk_no: r.spkNo || null,
        customer: r.customer || null,
        item: r.item || null,
        priority: r.priority || null,
        status: r.status || null,
        target_date: r.targetDate || null,
        data: r,
        updated_by: u.id || null,
      };
    });
    await sbRequest('/qms_sample_memos?on_conflict=memo_no', {
      method: 'POST',
      body: rows,
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
    await logAuditRecord('SYNC_SAMPLE_MEMOS', 'sample_memo', 'batch', 'Sinkronisasi ' + rows.length + ' memo ke tabel qms_sample_memos');
    notify(rows.length + ' memo tersinkron ke tabel cloud ISO!', 'success');
  }

  function openToolsModal() {
    if (typeof window.openModal !== 'function') return;
    var s = buildMonthlySummary();
    var alerts = computeLiveAlerts().length;
    var body =
      '<div class="space-y-3 text-sm">' +
        '<div class="grid grid-cols-2 gap-2">' +
          '<button type="button" onclick="window.PNI_FEATURES.openAlertsModal()" class="p-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-left">' +
            '<div class="text-base">🔔</div><div class="font-bold text-slate-800 text-xs mt-1">Notifikasi &amp; Alert</div><div class="text-[10.5px] text-slate-500">' + alerts + ' peringatan aktif</div>' +
          '</button>' +
          '<button type="button" onclick="window.PNI_FEATURES.openDefectPhotoModal()" class="p-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-left">' +
            '<div class="text-base">📷</div><div class="font-bold text-slate-800 text-xs mt-1">Foto Cacat QC</div><div class="text-[10.5px] text-slate-500">Kamera &amp; galeri cloud</div>' +
          '</button>' +
          '<button type="button" onclick="window.PNI_FEATURES.openQrScannerModal()" class="p-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-left">' +
            '<div class="text-base">🔍</div><div class="font-bold text-slate-800 text-xs mt-1">Scan QR / Lot</div><div class="text-[10.5px] text-slate-500">Barcode kamera HP</div>' +
          '</button>' +
          '<button type="button" onclick="window.PNI_FEATURES.installPwaApp()" class="p-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-left">' +
            '<div class="text-base">📲</div><div class="font-bold text-slate-800 text-xs mt-1">Install Aplikasi</div><div class="text-[10.5px] text-slate-500">' + (deferredInstallPrompt ? 'Siap di-install!' : 'Tambahkan ke Home') + '</div>' +
          '</button>' +
        '</div>' +
        '<div class="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">' +
          '<div class="text-xs font-bold text-slate-800">📊 Laporan Bulanan ISO 9001:2015 (' + esc(s.period) + ')</div>' +
          '<div class="text-[11px] text-slate-500">Memo: <b>' + s.totalMemo + '</b> · Hold/NCR Open: <b>' + s.openHoldNcr + '</b> · CPAR Open: <b>' + s.openCpar + '</b> · Pass Rate: <b>' + (s.passRate === null ? '-' : s.passRate + '%') + '</b></div>' +
          '<div class="flex flex-wrap gap-2">' +
            '<button type="button" onclick="window.PNI_FEATURES.printMonthlyPdf()" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold">Cetak / PDF A4</button>' +
            '<button type="button" onclick="window.PNI_FEATURES.exportMonthlyCsv()" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">Export CSV (Excel)</button>' +
            '<button type="button" onclick="window.PNI_FEATURES.syncMemosToCloudTable()" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold">Sync Tabel Memo Cloud</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    window.openModal('Alat Cepat PNI-QMS', body, '<button onclick="closeModal()" class="px-4 py-2 rounded-lg border text-xs font-semibold">Tutup</button>');
  }

  function injectFab() {
    if (document.getElementById('pni-tools-fab')) return;
    var btn = document.createElement('button');
    btn.id = 'pni-tools-fab';
    btn.type = 'button';
    btn.title = 'Alat Cepat: Notifikasi, Foto Cacat, Scan QR, Laporan ISO, Install PWA';
    btn.onclick = openToolsModal;
    btn.className = 'fixed bottom-4 left-4 z-40 px-3 py-2 rounded-full bg-slate-900/95 hover:bg-slate-800 text-white text-xs font-bold shadow-lg border border-white/15 flex items-center gap-1.5 transition';
    btn.innerHTML = '<span>🧰</span><span class="hidden sm:inline">Alat QMS</span><span id="pni-tools-badge" class="hidden px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] leading-none">0</span>';
    document.body.appendChild(btn);
    updateFabBadge();
  }

  function updateFabBadge() {
    var badge = document.getElementById('pni-tools-badge');
    if (!badge) return;
    var n = computeLiveAlerts().length;
    if (n > 0) { badge.textContent = String(n > 99 ? '99+' : n); badge.classList.remove('hidden'); }
    else badge.classList.add('hidden');
  }

  function boot() {
    initPwa();
    if (document.body) injectFab();
    startRemoteUpdateWatcher();
    setInterval(updateFabBadge, 15000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else setTimeout(boot, 500);

  window.PNI_FEATURES = {
    version: '1.0.0',
    installPwaApp: installPwaApp,
    openToolsModal: openToolsModal,
    openAlertsModal: openAlertsModal,
    saveWebhook: function () {
      var v = ((document.getElementById('pni-webhook-url') || {}).value || '').trim();
      if (v) localStorage.setItem(WEBHOOK_KEY, v); else localStorage.removeItem(WEBHOOK_KEY);
      notify(v ? 'Webhook disimpan!' : 'Webhook dihapus.', 'success');
    },
    sendAlertsToWebhook: async function () {
      try {
        var alerts = computeLiveAlerts();
        var msg = '[PNI-QMS] ' + alerts.length + ' peringatan aktif:\n' + alerts.slice(0, 8).map(function (a) { return '• ' + a.title + ' — ' + a.body; }).join('\n');
        await sendWebhookAlert(msg || '[PNI-QMS] Semua aman.');
        notify('Alert berhasil dikirim ke webhook!', 'success');
      } catch (e) { notify(e.message, 'error'); }
    },
    openDefectPhotoModal: openDefectPhotoModal,
    previewDefectFile: previewDefectFile,
    submitDefectPhoto: submitDefectPhoto,
    deleteDefectPhoto: deleteDefectPhoto,
    openQrScannerModal: openQrScannerModal,
    stopQrScanner: stopQrScanner,
    useQrResult: useQrResult,
    exportMonthlyCsv: exportMonthlyCsv,
    printMonthlyPdf: printMonthlyPdf,
    syncMemosToCloudTable: syncMemosToCloudTable,
    logAuditRecord: logAuditRecord,
  };
})();
