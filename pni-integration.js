/**
 * PNI-QMS Permanent Integration Bootstrap v2.0
 * --------------------------------------------
 * Terpisah dari index.html agar seluruh integrasi berikut tetap PERMANEN
 * meskipun index.html di GitHub ditimpa versi terbaru:
 *  1. Supabase Cloud Sync defaults
 *  2. Google AI Studio (Gemini) via Supabase Edge Function + Worker proxy fallback
 *  3. Supabase Auth: Sign Up, Log In, Reset Password (Email) di layar Login
 *     (bersebelahan dengan tab PIN Lokal bawaan)
 *
 * Aman untuk sisi klien: hanya memakai Supabase publishable key & URL publik.
 * GEMINI_API_KEY tetap tersimpan aman di Supabase Edge Function Secrets.
 */
(function () {
  'use strict';

  if (typeof window !== 'undefined' && window.__PNI_INTEGRATION_LOADED__) return;
  if (typeof window !== 'undefined') window.__PNI_INTEGRATION_LOADED__ = true;

  var env = (typeof window !== 'undefined' && window.__PNI_ENV__) || {};

  var DEFAULTS = {
    supabase: {
      url: env.supabaseUrl || 'https://ljmxxqpywfazkillyyqd.supabase.co',
      anonKey: env.supabaseAnonKey || 'sb_publishable_heFi3iUZpf1XdietorAaww_uh62F9Si',
      workspaceId: env.workspaceId || 'pni-main',
      autoSync: typeof env.autoSync === 'boolean' ? env.autoSync : true,
    },
    gemini: {
      mode: 'edge',
      edgeUrl: env.geminiEdgeUrl || 'https://ljmxxqpywfazkillyyqd.supabase.co/functions/v1/gemini-qms',
      proxyUrl: '/api/ai',
      model: env.geminiModel || 'gemini-3.5-flash-lite',
      mascotName: env.mascotName || 'Dark Hero',
    },
  };

  var SB_CFG_KEY = 'pni_supabase_config_v1';
  var GEMINI_CFG_KEY = 'pni_gemini_config_v1';
  var AUTH_SESSION_KEY = 'pni_sb_auth_session_v1';
  var AUTH_MODE_KEY = 'pni_login_tab_v1'; // 'email' | 'pin'
  var ACTIVE_USER_KEY_FALLBACK = 'pni_active_user_v1';
  var DEFAULT_LOCAL_PIN = 'Kimiko222';
  var LEGACY_LOCAL_PINS = ['1234', '1111', '2222', '3333', '4444'];

  // Label semua role (termasuk admin) — hanya untuk tampilan read-only
  var ROLE_LABELS = {
    admin: 'Administrator & IT (Akses Penuh)',
    rnd: 'Staff R&D (TDS, Warna, MSDS, CPAR)',
    qc: 'QC Inspector (Inspeksi, COA, Hold)',
    ppic: 'Return & Karantina (NCR, Opname)',
    marketing: 'Tim R&D & Formulasi',
  };
  // Pilihan role saat Daftar Akun — TANPA Administrator & IT.
  // Role admin hanya bisa diberikan lewat database (tabel public.profiles).
  var ROLE_OPTIONS = ['rnd', 'qc', 'ppic', 'marketing'].map(function (id) {
    return { id: id, label: ROLE_LABELS[id] };
  });
  var PROFILE_CACHE_KEY = 'pni_sb_profile_v1';
  var DEFAULT_ROLE_ID = 'rnd';

  var __authSubTab = 'login'; // 'login' | 'signup' | 'forgot'
  var __authBusy = false;
  var __authMsg = '';
  var __authMsgType = 'info'; // 'error' | 'success' | 'info'
  var __hooksInstalled = false;

  function readJson(key) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_e) {
      return null;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_e) {}
  }

  function removeKey(key) {
    try {
      localStorage.removeItem(key);
    } catch (_e) {}
  }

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
      try {
        window.toast(msg, type || 'info');
        return;
      } catch (_e) {}
    }
  }

  function ensureSupabaseConfig() {
    var existing = readJson(SB_CFG_KEY);
    if (!existing) {
      writeJson(SB_CFG_KEY, {
        url: DEFAULTS.supabase.url,
        anonKey: DEFAULTS.supabase.anonKey,
        workspaceId: DEFAULTS.supabase.workspaceId,
        autoSync: DEFAULTS.supabase.autoSync,
        lastSync: '',
      });
      return;
    }
    var changed = false;
    if (!existing.url || !String(existing.url).trim()) {
      existing.url = DEFAULTS.supabase.url;
      changed = true;
    }
    if (!existing.anonKey || !String(existing.anonKey).trim()) {
      existing.anonKey = DEFAULTS.supabase.anonKey;
      changed = true;
    }
    if (!existing.workspaceId || !String(existing.workspaceId).trim()) {
      existing.workspaceId = DEFAULTS.supabase.workspaceId;
      changed = true;
    }
    if (typeof existing.autoSync !== 'boolean') {
      existing.autoSync = DEFAULTS.supabase.autoSync;
      changed = true;
    }
    if (changed) writeJson(SB_CFG_KEY, existing);
  }

  function ensureGeminiConfig() {
    var existing = readJson(GEMINI_CFG_KEY);
    if (!existing) {
      writeJson(GEMINI_CFG_KEY, {
        mode: DEFAULTS.gemini.mode,
        edgeUrl: DEFAULTS.gemini.edgeUrl,
        apiKey: '',
        model: DEFAULTS.gemini.model,
        mascotName: DEFAULTS.gemini.mascotName,
      });
      return;
    }
    var changed = false;
    var hasCustomApiKey = existing.mode === 'apikey' && existing.apiKey && String(existing.apiKey).trim().length > 0;

    if (!hasCustomApiKey && existing.mode !== 'edge') {
      existing.mode = 'edge';
      changed = true;
    }
    if (!existing.edgeUrl || !String(existing.edgeUrl).trim()) {
      existing.edgeUrl = DEFAULTS.gemini.edgeUrl;
      changed = true;
    }
    if (!existing.model || !String(existing.model).trim() || existing.model === 'gemini-2.5-flash') {
      existing.model = DEFAULTS.gemini.model;
      changed = true;
    }
    if (!existing.mascotName || !String(existing.mascotName).trim()) {
      existing.mascotName = DEFAULTS.gemini.mascotName;
      changed = true;
    }
    if (changed) writeJson(GEMINI_CFG_KEY, existing);
  }

  function getSbBase() {
    var cfg = readJson(SB_CFG_KEY) || DEFAULTS.supabase;
    return {
      url: String(cfg.url || DEFAULTS.supabase.url).replace(/\/+$/, ''),
      anonKey: cfg.anonKey || DEFAULTS.supabase.anonKey,
    };
  }

  function sbAuthHeaders(accessToken) {
    var sb = getSbBase();
    var headers = {
      apikey: sb.anonKey,
      'Content-Type': 'application/json',
    };
    if (accessToken) {
      headers.Authorization = 'Bearer ' + accessToken;
    } else if (sb.anonKey && sb.anonKey.indexOf('sb_publishable_') !== 0) {
      headers.Authorization = 'Bearer ' + sb.anonKey;
    }
    return headers;
  }

  function getAuthSession() {
    return readJson(AUTH_SESSION_KEY);
  }

  function saveAuthSession(session) {
    if (!session) {
      removeKey(AUTH_SESSION_KEY);
      return;
    }
    writeJson(AUTH_SESSION_KEY, {
      access_token: session.access_token || '',
      refresh_token: session.refresh_token || '',
      expires_at: session.expires_at || (Math.floor(Date.now() / 1000) + (session.expires_in || 3600)),
      user: session.user || null,
    });
  }

  function mapAuthError(rawMsg) {
    var m = String(rawMsg || '').toLowerCase();
    if (m.includes('invalid login credentials')) return 'Email atau password salah.';
    if (m.includes('email not confirmed')) return 'Email belum diverifikasi. Cek kotak masuk atau folder spam email Anda.';
    if (m.includes('user already registered') || m.includes('already exists')) return 'Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Password.';
    if (m.includes('password should be at least')) return 'Password minimal 6 karakter.';
    if (m.includes('rate limit')) return 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.';
    if (m.includes('unable to validate email')) return 'Format email tidak valid.';
    return rawMsg || 'Terjadi kesalahan saat menghubungi Supabase Auth.';
  }

  async function sbAuthRequest(path, body, accessToken, method) {
    var sb = getSbBase();
    var res = await fetch(sb.url + '/auth/v1' + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: sbAuthHeaders(accessToken),
      body: body ? JSON.stringify(body) : undefined,
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var errMsg = data.msg || data.error_description || data.error || ('HTTP ' + res.status);
      throw new Error(mapAuthError(errMsg));
    }
    return data;
  }

  function getRedirectUrl() {
    try {
      return window.location.origin + window.location.pathname;
    } catch (_e) {
      return '';
    }
  }

  // Ambil access token yang masih valid; refresh otomatis bila sudah/hampir kedaluwarsa
  async function getValidAccessToken() {
    var session = getAuthSession();
    if (!session || !session.access_token) return '';
    var now = Math.floor(Date.now() / 1000);
    if (session.expires_at && session.expires_at - 60 > now) return session.access_token;
    if (!session.refresh_token) return '';
    try {
      var data = await sbAuthRequest('/token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      saveAuthSession(data);
      return data.access_token || '';
    } catch (_e) {
      saveAuthSession(null);
      removeKey(PROFILE_CACHE_KEY);
      return '';
    }
  }

  async function sbRest(path, options) {
    var token = await getValidAccessToken();
    if (!token) throw new Error('Sesi cloud habis. Silakan masuk lagi.');
    var sb = getSbBase();
    var headers = sbAuthHeaders(token);
    var opts = options || {};
    if (opts.prefer) headers.Prefer = opts.prefer;
    var res = await fetch(sb.url + '/rest/v1' + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    var data = await res.json().catch(function () { return null; });
    if (!res.ok) {
      var msg = (data && (data.message || data.hint)) || ('HTTP ' + res.status);
      if (/permission denied/i.test(msg)) msg = 'Kolom ini tidak boleh diubah (role hanya bisa diubah Administrator).';
      throw new Error(msg);
    }
    return data;
  }

  function getCachedProfile() {
    return readJson(PROFILE_CACHE_KEY);
  }

  async function fetchMyProfile() {
    var session = getAuthSession();
    var uid = session && session.user && session.user.id;
    if (!uid) return null;
    var rows = await sbRest('/profiles?id=eq.' + encodeURIComponent(uid) + '&select=*');
    var profile = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (profile) writeJson(PROFILE_CACHE_KEY, profile);
    return profile;
  }

  // Hanya kolom yang diizinkan DB (GRANT UPDATE) — role_id TIDAK termasuk
  var EDITABLE_PROFILE_FIELDS = ['full_name', 'phone', 'job_title', 'avatar_url'];

  async function saveMyProfile(fields) {
    var session = getAuthSession();
    var uid = session && session.user && session.user.id;
    if (!uid) throw new Error('Belum masuk dengan akun cloud.');
    var patch = {};
    EDITABLE_PROFILE_FIELDS.forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(fields, k)) {
        var v = String(fields[k] == null ? '' : fields[k]).trim();
        patch[k] = v || null;
      }
    });
    var rows = await sbRest('/profiles?id=eq.' + encodeURIComponent(uid), {
      method: 'PATCH',
      body: patch,
      prefer: 'return=representation',
    });
    var profile = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (profile) writeJson(PROFILE_CACHE_KEY, profile);
    return profile;
  }

  function getActiveUserKey() {
    return typeof window.PNI_ACTIVE_USER_KEY === 'string'
      ? window.PNI_ACTIVE_USER_KEY
      : ACTIVE_USER_KEY_FALLBACK;
  }

  // Role HANYA dibaca dari tabel profiles (diatur server). Tidak pernah default ke admin.
  function resolveRoleId(_user, profile) {
    var p = profile || getCachedProfile();
    var rid = p && p.role_id ? String(p.role_id) : '';
    return ROLE_LABELS[rid] ? rid : DEFAULT_ROLE_ID;
  }

  function getProfileDisplayName(profile, user) {
    var p = profile || getCachedProfile() || {};
    var u = user || (getAuthSession() || {}).user || {};
    var meta = u.user_metadata || {};
    return p.full_name || meta.full_name || meta.name || u.email || '';
  }

  async function applyAuthenticatedUser(user, opts) {
    var silent = opts && opts.silent;
    var profile = null;
    try {
      profile = await fetchMyProfile();
    } catch (_e) {
      profile = getCachedProfile();
    }
    var roleId = resolveRoleId(user, profile);
    try {
      localStorage.setItem(getActiveUserKey(), roleId);
    } catch (_e) {}
    if (!silent) {
      if (typeof window.hideLoginScreen === 'function') window.hideLoginScreen();
      if (typeof window.navigate === 'function') window.navigate('dashboard');
    }
    if (typeof window.applyRoleAccessToUI === 'function') window.applyRoleAccessToUI();
    if (!silent) notify('Selamat datang, ' + (getProfileDisplayName(profile, user) || roleId), 'success');
  }

  // Tangkap token dari redirect Supabase (konfirmasi email, reset password)
  var __pendingOAuth = null;
  function captureAuthRedirect() {
    try {
      var hash = String(window.location.hash || '').replace(/^#/, '');
      var query = String(window.location.search || '').replace(/^\?/, '');
      var hp = new URLSearchParams(hash);
      var qp = new URLSearchParams(query);
      var err = hp.get('error_description') || qp.get('error_description');
      var accessToken = hp.get('access_token');
      if (!accessToken && !err) return;
      __pendingOAuth = err
        ? { error: err.replace(/\+/g, ' ') }
        : {
            access_token: accessToken,
            refresh_token: hp.get('refresh_token') || '',
            expires_in: parseInt(hp.get('expires_in') || '3600', 10),
            expires_at: parseInt(hp.get('expires_at') || '0', 10) || undefined,
            type: hp.get('type') || '',
          };
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(null, document.title, window.location.pathname);
      }
    } catch (_e) {}
  }

  async function finalizeAuthRedirect() {
    var p = __pendingOAuth;
    __pendingOAuth = null;
    if (!p) return false;
    if (p.error) {
      __authMsg = p.error;
      __authMsgType = 'error';
      try { localStorage.setItem(AUTH_MODE_KEY, 'email'); } catch (_e) {}
      if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
      return false;
    }
    try {
      var user = await sbAuthRequest('/user', null, p.access_token);
      saveAuthSession({
        access_token: p.access_token,
        refresh_token: p.refresh_token,
        expires_in: p.expires_in,
        expires_at: p.expires_at,
        user: user,
      });
      await applyAuthenticatedUser(user);
      if (p.type === 'recovery') openSetNewPasswordModal();
      return true;
    } catch (e) {
      __authMsg = e.message;
      __authMsgType = 'error';
      if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
      return false;
    }
  }

  // Saat halaman dibuka dengan sesi cloud tersimpan: refresh profil & role dari server
  async function syncExistingCloudSession() {
    var session = getAuthSession();
    if (!session || !session.access_token) return;
    var token = await getValidAccessToken();
    if (!token) return;
    var activeId = '';
    try { activeId = localStorage.getItem(getActiveUserKey()) || ''; } catch (_e) {}
    if (!activeId) return; // user sudah logout lokal
    await applyAuthenticatedUser(session.user, { silent: true });
  }

  function hasCloudSession() {
    var s = getAuthSession();
    return !!(s && s.access_token && s.user);
  }

  function inputHtml(id, label, value, type, placeholder, extra) {
    return (
      '<div>' +
        '<label for="' + id + '" class="block text-[11px] font-semibold text-slate-600 mb-1">' + esc(label) + '</label>' +
        '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(value || '') + '" placeholder="' + esc(placeholder || '') + '" ' + (extra || '') +
        ' class="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500" />' +
      '</div>'
    );
  }

  function passwordInputHtml(id, label, placeholder) {
    return (
      '<div>' +
        '<label for="' + id + '" class="block text-[11px] font-semibold text-slate-600 mb-1">' + esc(label) + '</label>' +
        '<div class="relative">' +
          '<input id="' + id + '" type="password" minlength="6" autocomplete="new-password" placeholder="' + esc(placeholder || '') + '" class="w-full px-3.5 py-2 pr-11 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
          '<button type="button" onclick="window.PNI_INTEGRATION.togglePassword(\'' + id + '\', this)" aria-label="Lihat password" class="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700">' +
            '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderAvatarPreviewEl(avatar, initials) {
    var box = document.getElementById('pni-prof-avatar-preview');
    if (!box) return;
    box.innerHTML = avatar
      ? '<img src="' + esc(avatar) + '" alt="" class="w-12 h-12 rounded-2xl object-cover" referrerpolicy="no-referrer" />'
      : '<div class="w-12 h-12 rounded-2xl bg-sky-600 text-white font-extrabold flex items-center justify-center">' + esc(initials || '?') + '</div>';
  }

  function handleProfilePhotoChange(inputEl) {
    var file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    if (!/^image\//i.test(file.type || '')) {
      setProfileMsg('Pilih file gambar (JPG, PNG, atau WebP).', 'error');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setProfileMsg('Ukuran foto maksimal 8 MB.', 'error');
      return;
    }
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        try {
          var size = 256;
          var canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          var ctx = canvas.getContext('2d');
          var sw = img.width;
          var sh = img.height;
          var side = Math.min(sw, sh);
          var sx = (sw - side) / 2;
          var sy = (sh - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          var dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          var hidden = document.getElementById('pni-prof-avatar');
          if (hidden) hidden.value = dataUrl;
          renderAvatarPreviewEl(dataUrl, '');
          var rmBtn = document.getElementById('pni-prof-avatar-clear');
          if (rmBtn) rmBtn.classList.remove('hidden');
          setProfileMsg('Foto siap disimpan — klik "Simpan Profil".', 'success');
        } catch (_e) {
          setProfileMsg('Gagal memproses foto. Coba foto lain.', 'error');
        }
      };
      img.onerror = function () {
        setProfileMsg('File gambar tidak bisa dibaca.', 'error');
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function clearProfilePhoto() {
    var hidden = document.getElementById('pni-prof-avatar');
    if (hidden) hidden.value = '';
    var fileInp = document.getElementById('pni-prof-avatar-file');
    if (fileInp) fileInp.value = '';
    var nameEl = document.getElementById('pni-prof-name');
    var initials = ((nameEl && nameEl.value) || '?').slice(0, 2).toUpperCase();
    renderAvatarPreviewEl('', initials);
    var rmBtn = document.getElementById('pni-prof-avatar-clear');
    if (rmBtn) rmBtn.classList.add('hidden');
  }

  async function openProfileModal() {
    if (typeof window.openModal !== 'function') return;
    var session = getAuthSession() || {};
    var user = session.user || {};
    var profile = getCachedProfile() || {};
    try { profile = (await fetchMyProfile()) || profile; } catch (_e) {}
    var provider = (user.app_metadata && user.app_metadata.provider) || 'email';
    var roleId = resolveRoleId(user, profile);
    var avatar = profile.avatar_url || (user.user_metadata && (user.user_metadata.avatar_url || user.user_metadata.picture)) || '';
    var initials = (getProfileDisplayName(profile, user) || '?').slice(0, 2).toUpperCase();
    var body =
      '<form id="pni-profile-form" onsubmit="return window.PNI_INTEGRATION.submitProfileForm(event)" class="space-y-3 text-sm">' +
        '<div class="flex items-center gap-3 p-3 rounded-2xl bg-slate-50 border border-slate-200">' +
          '<div id="pni-prof-avatar-preview" class="shrink-0">' +
            (avatar
              ? '<img src="' + esc(avatar) + '" alt="" class="w-12 h-12 rounded-2xl object-cover" referrerpolicy="no-referrer" />'
              : '<div class="w-12 h-12 rounded-2xl bg-sky-600 text-white font-extrabold flex items-center justify-center">' + esc(initials) + '</div>') +
          '</div>' +
          '<div class="min-w-0 flex-1">' +
            '<div class="font-bold text-slate-900 truncate">' + esc(getProfileDisplayName(profile, user)) + '</div>' +
            '<div class="text-[11px] text-slate-500 truncate mb-1.5">Masuk via ' + esc(provider === 'google' ? 'Google' : 'Email') + '</div>' +
            '<div class="flex flex-wrap items-center gap-1.5">' +
              '<label class="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1">' +
                '<input id="pni-prof-avatar-file" type="file" accept="image/*" class="hidden" onchange="window.PNI_INTEGRATION.handleProfilePhotoChange(this)" />' +
                'Upload Foto' +
              '</label>' +
              '<button type="button" id="pni-prof-avatar-clear" onclick="window.PNI_INTEGRATION.clearProfilePhoto()" class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 text-[11px] font-semibold ' + (avatar ? '' : 'hidden') + '">Hapus</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<input id="pni-prof-avatar" type="hidden" value="' + esc(profile.avatar_url || '') + '" />' +
        inputHtml('pni-prof-name', 'Nama Lengkap', profile.full_name || '', 'text', 'Nama lengkap kamu', 'required maxlength="120"') +
        inputHtml('pni-prof-phone', 'No. HP / WhatsApp', profile.phone || '', 'tel', '08xxxxxxxxxx', 'maxlength="30"') +
        inputHtml('pni-prof-job', 'Jabatan', profile.job_title || '', 'text', 'Contoh: Supervisor QC', 'maxlength="80"') +
        inputHtml('pni-prof-email', 'Email', user.email || profile.email || '', 'email', '', 'disabled') +
        '<div>' +
          inputHtml('pni-prof-role', 'Role / Bagian', ROLE_LABELS[roleId] || roleId, 'text', '', 'disabled') +
          '<p class="mt-1 text-[10px] text-slate-400">🔒 Role hanya bisa diubah oleh Administrator.</p>' +
        '</div>' +
        (provider === 'email'
          ? '<div class="pt-2 border-t border-slate-100">' + passwordInputHtml('pni-prof-newpass', 'Password Baru (kosongkan jika tidak diganti)', 'Minimal 6 karakter') + '</div>'
          : '') +
        '<div id="pni-prof-msg"></div>' +
      '</form>';
    var footer =
      '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold">Batal</button>' +
      '<button type="submit" form="pni-profile-form" id="pni-prof-save" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold">Simpan Profil</button>';
    window.openModal('Profil Saya', body, footer);
  }

  function setProfileMsg(msg, type) {
    var el = document.getElementById('pni-prof-msg');
    if (!el) return;
    var cls = type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700';
    el.innerHTML = msg ? '<div class="px-3 py-2 rounded-xl border text-xs font-medium ' + cls + '">' + esc(msg) + '</div>' : '';
  }

  async function submitProfileForm(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var btn = document.getElementById('pni-prof-save');
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var newPass = val('pni-prof-newpass');
    if (newPass && newPass.length < 6) {
      setProfileMsg('Password baru minimal 6 karakter.', 'error');
      return false;
    }
    if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
    try {
      await saveMyProfile({
        full_name: val('pni-prof-name'),
        phone: val('pni-prof-phone'),
        job_title: val('pni-prof-job'),
        avatar_url: val('pni-prof-avatar'),
      });
      if (newPass) {
        var token = await getValidAccessToken();
        await sbAuthRequest('/user', { password: newPass }, token, 'PUT');
      }
      if (typeof window.applyRoleAccessToUI === 'function') window.applyRoleAccessToUI();
      setProfileMsg('Profil berhasil disimpan ✨', 'success');
      notify('Profil berhasil disimpan', 'success');
    } catch (e) {
      setProfileMsg(e.message, 'error');
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Simpan Profil'; }
    return false;
  }

  function openSetNewPasswordModal() {
    if (typeof window.openModal !== 'function') return;
    var body =
      '<form id="pni-reset-form" onsubmit="return window.PNI_INTEGRATION.submitNewPassword(event)" class="space-y-3 text-sm">' +
        '<p class="text-xs text-slate-500">Silakan buat password baru untuk akun kamu.</p>' +
        passwordInputHtml('pni-prof-newpass', 'Password Baru', 'Minimal 6 karakter') +
        '<div id="pni-prof-msg"></div>' +
      '</form>';
    var footer =
      '<button type="submit" form="pni-reset-form" id="pni-prof-save" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold">Simpan Password</button>';
    window.openModal('Atur Password Baru', body, footer);
  }

  async function submitNewPassword(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var el = document.getElementById('pni-prof-newpass');
    var pass = el ? el.value : '';
    if (!pass || pass.length < 6) {
      setProfileMsg('Password minimal 6 karakter.', 'error');
      return false;
    }
    try {
      var token = await getValidAccessToken();
      await sbAuthRequest('/user', { password: pass }, token, 'PUT');
      setProfileMsg('Password berhasil diganti. Mantap!', 'success');
      setTimeout(function () { if (typeof window.closeModal === 'function') window.closeModal(); }, 1200);
    } catch (e) {
      setProfileMsg(e.message, 'error');
    }
    return false;
  }

  function getLoginTab() {
    try {
      var t = localStorage.getItem(AUTH_MODE_KEY);
      return t === 'pin' ? 'pin' : 'email';
    } catch (_e) {
      return 'email';
    }
  }

  function setLoginTab(tab) {
    try {
      localStorage.setItem(AUTH_MODE_KEY, tab === 'pin' ? 'pin' : 'email');
    } catch (_e) {}
    __authMsg = '';
    if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
  }

  function setAuthSubTab(sub) {
    __authSubTab = sub;
    __authMsg = '';
    if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
  }

  function buildAuthMessageHtml() {
    if (!__authMsg) return '';
    var cls =
      __authMsgType === 'error'
        ? 'bg-rose-50 border-rose-200 text-rose-700'
        : __authMsgType === 'success'
          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
          : 'bg-sky-50 border-sky-200 text-sky-700';
    return '<div class="px-3 py-2 rounded-xl border text-xs font-medium ' + cls + '">' + esc(__authMsg) + '</div>';
  }

  function renderEmailAuthCard(sheet) {
    var session = getAuthSession();
    var savedEmail = (session && session.user && session.user.email) || '';
    var tabsHtml =
      '<div class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 mb-4">' +
        '<button type="button" onclick="window.PNI_INTEGRATION.setLoginTab(\'email\')" class="py-1.5 rounded-lg text-xs font-bold transition bg-white text-slate-900 shadow-xs">Email (Cloud)</button>' +
        '<button type="button" onclick="window.PNI_INTEGRATION.setLoginTab(\'pin\')" class="py-1.5 rounded-lg text-xs font-semibold transition text-slate-500 hover:text-slate-800">PIN Lokal</button>' +
      '</div>';

    var subNavHtml =
      '<div class="flex items-center gap-4 border-b border-slate-200 mb-4 text-xs">' +
        '<button type="button" onclick="window.PNI_INTEGRATION.setAuthSubTab(\'login\')" class="pb-2 font-bold border-b-2 transition ' + (__authSubTab === 'login' ? 'border-sky-600 text-sky-700' : 'border-transparent text-slate-400 hover:text-slate-700') + '">Masuk</button>' +
        '<button type="button" onclick="window.PNI_INTEGRATION.setAuthSubTab(\'signup\')" class="pb-2 font-bold border-b-2 transition ' + (__authSubTab === 'signup' ? 'border-sky-600 text-sky-700' : 'border-transparent text-slate-400 hover:text-slate-700') + '">Daftar Akun</button>' +
        '<button type="button" onclick="window.PNI_INTEGRATION.setAuthSubTab(\'forgot\')" class="pb-2 font-bold border-b-2 transition ml-auto ' + (__authSubTab === 'forgot' ? 'border-sky-600 text-sky-700' : 'border-transparent text-slate-400 hover:text-slate-700') + '">Lupa Password</button>' +
      '</div>';

    var formHtml = '';
    if (__authSubTab === 'login') {
      formHtml =
        '<form onsubmit="return window.PNI_INTEGRATION.handleEmailLogin(event)" class="space-y-3">' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Email</label>' +
            '<input id="pni-auth-email" type="email" required value="' + esc(savedEmail) + '" placeholder="nama@perusahaan.com" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
          '</div>' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Password</label>' +
            '<div class="relative">' +
              '<input id="pni-auth-password" type="password" required minlength="6" placeholder="Minimal 6 karakter" class="w-full px-3.5 py-2.5 pr-11 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
              '<button type="button" onclick="window.PNI_INTEGRATION.togglePassword(\'pni-auth-password\', this)" aria-label="Lihat password" title="Lihat / sembunyikan password" class="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700">' +
                '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
              '</button>' +
            '</div>' +
          '</div>' +
          buildAuthMessageHtml() +
          '<button type="submit" ' + (__authBusy ? 'disabled' : '') + ' class="w-full py-2.5 rounded-xl text-white text-sm font-bold shadow-sm transition disabled:opacity-60" style="background:var(--pni-accent,#0284c7);">' +
            (__authBusy ? 'Memproses...' : 'Masuk dengan Email') +
          '</button>' +
        '</form>';
    } else if (__authSubTab === 'signup') {
      formHtml =
        '<form onsubmit="return window.PNI_INTEGRATION.handleEmailSignup(event)" class="space-y-3">' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Nama Lengkap</label>' +
            '<input id="pni-auth-name" type="text" required placeholder="Contoh: Budi Santoso" class="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
          '</div>' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Bagian / Role</label>' +
            '<select id="pni-auth-role" class="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none">' +
              ROLE_OPTIONS.map(function (r) { return '<option value="' + esc(r.id) + '">' + esc(r.label) + '</option>'; }).join('') +
            '</select>' +
            '<p class="mt-1 text-[10px] text-slate-400">Role Administrator &amp; IT hanya diberikan oleh Administrator.</p>' +
          '</div>' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Email</label>' +
            '<input id="pni-auth-email" type="email" required placeholder="nama@perusahaan.com" class="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
          '</div>' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Password</label>' +
            '<div class="relative">' +
              '<input id="pni-auth-password" type="password" required minlength="6" placeholder="Minimal 6 karakter" class="w-full px-3.5 py-2 pr-11 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
              '<button type="button" onclick="window.PNI_INTEGRATION.togglePassword(\'pni-auth-password\', this)" aria-label="Lihat password" title="Lihat / sembunyikan password" class="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700">' +
                '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
              '</button>' +
            '</div>' +
          '</div>' +
          '<div class="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] leading-relaxed">' +
            'Setelah mendaftar, silakan cek kotak masuk atau folder spam untuk <b>konfirmasi email Anda</b> sebelum masuk.' +
          '</div>' +
          buildAuthMessageHtml() +
          '<button type="submit" ' + (__authBusy ? 'disabled' : '') + ' class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-sm transition disabled:opacity-60">' +
            (__authBusy ? 'Mendaftarkan...' : 'Daftar Akun Baru') +
          '</button>' +
        '</form>';
    } else {
      formHtml =
        '<form onsubmit="return window.PNI_INTEGRATION.handleForgotPassword(event)" class="space-y-3">' +
          '<p class="text-xs text-slate-500">Masukkan email terdaftar Anda. Link reset password akan dikirim melalui Supabase Auth.</p>' +
          '<div>' +
            '<label class="block text-[11px] font-semibold text-slate-600 mb-1">Email</label>' +
            '<input id="pni-auth-email" type="email" required value="' + esc(savedEmail) + '" placeholder="nama@perusahaan.com" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
          '</div>' +
          buildAuthMessageHtml() +
          '<button type="submit" ' + (__authBusy ? 'disabled' : '') + ' class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold shadow-sm transition disabled:opacity-60">' +
            (__authBusy ? 'Mengirim...' : 'Kirim Link Reset Password') +
          '</button>' +
        '</form>';
    }

    sheet.innerHTML =
      tabsHtml +
      subNavHtml +
      formHtml +
      '<div class="mt-4 pt-3 border-t border-slate-100 text-[10px] text-slate-400 text-center">' +
        'Terhubung ke <b>Supabase Auth</b> · Gunakan tab <b>PIN Lokal</b> jika sedang offline' +
      '</div>';

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (_e) {}
    }
  }

  async function handleEmailLogin(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (__authBusy) return false;
    var email = (document.getElementById('pni-auth-email')?.value || '').trim();
    var password = document.getElementById('pni-auth-password')?.value || '';
    if (!email || !password) return false;

    __authBusy = true;
    __authMsg = '';
    if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
    try {
      var data = await sbAuthRequest('/token?grant_type=password', { email: email, password: password });
      saveAuthSession(data);
      __authBusy = false;
      __authMsg = '';
      await applyAuthenticatedUser(data.user);
    } catch (e) {
      __authBusy = false;
      __authMsg = e.message;
      __authMsgType = 'error';
      if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
    }
    return false;
  }

  async function handleEmailSignup(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (__authBusy) return false;
    var fullName = (document.getElementById('pni-auth-name')?.value || '').trim();
    var roleId = (document.getElementById('pni-auth-role')?.value || DEFAULT_ROLE_ID).trim();
    if (!ROLE_OPTIONS.some(function (r) { return r.id === roleId; })) roleId = DEFAULT_ROLE_ID;
    var email = (document.getElementById('pni-auth-email')?.value || '').trim();
    var password = document.getElementById('pni-auth-password')?.value || '';
    if (!email || !password) return false;

    __authBusy = true;
    __authMsg = '';
    if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
    try {
      var data = await sbAuthRequest('/signup', {
        email: email,
        password: password,
        data: { full_name: fullName, role_id: roleId },
      });
      __authBusy = false;
      if (data && data.access_token && data.user) {
        saveAuthSession(data);
        await applyAuthenticatedUser(data.user);
      } else {
        __authMsg = 'Pendaftaran berhasil! Cek kotak masuk atau folder spam email ' + email + ' untuk klik link verifikasi, lalu silakan Masuk.';
        __authMsgType = 'success';
        __authSubTab = 'login';
        if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
      }
    } catch (e) {
      __authBusy = false;
      __authMsg = e.message;
      __authMsgType = 'error';
      if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
    }
    return false;
  }

  async function handleForgotPassword(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (__authBusy) return false;
    var email = (document.getElementById('pni-auth-email')?.value || '').trim();
    if (!email) return false;

    __authBusy = true;
    __authMsg = '';
    if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
    try {
      await sbAuthRequest('/recover', { email: email });
      __authBusy = false;
      __authMsg = 'Link reset password telah dikirim ke ' + email + '. Silakan cek email Anda.';
      __authMsgType = 'success';
    } catch (e) {
      __authBusy = false;
      __authMsg = e.message;
      __authMsgType = 'error';
    }
    if (typeof window.renderLoginSheet === 'function') window.renderLoginSheet('');
    return false;
  }

  function installAppHooks() {
    if (__hooksInstalled) return;
    __hooksInstalled = true;

    // 0. Permanently migrate legacy default local PINs (1234/1111/2222/3333/4444) to Kimiko222
    if (typeof window.getPniUsers === 'function') {
      var origGetPniUsers = window.getPniUsers;
      window.getPniUsers = function () {
        var list = origGetPniUsers();
        if (!Array.isArray(list)) return list;
        var changed = false;
        var migrated = list.map(function (u) {
          if (u && LEGACY_LOCAL_PINS.indexOf(String(u.pin || '')) !== -1) {
            changed = true;
            return Object.assign({}, u, { pin: DEFAULT_LOCAL_PIN });
          }
          return u;
        });
        if (changed) {
          var usersKey = typeof window.PNI_USERS_KEY === 'string' ? window.PNI_USERS_KEY : 'pni_users_v1';
          writeJson(usersKey, migrated);
        }
        return migrated;
      };
    }

    // 1. Wrap renderLoginSheet to add permanent Email (Cloud) tab alongside PIN Lokal
    if (typeof window.renderLoginSheet === 'function') {
      var origRenderLoginSheet = window.renderLoginSheet;
      window.renderLoginSheet = function (errorMsg) {
        var sheet = document.getElementById('login-sheet');
        if (!sheet) return origRenderLoginSheet(errorMsg);
        if (getLoginTab() === 'email') {
          renderEmailAuthCard(sheet);
          return;
        }
        origRenderLoginSheet(errorMsg);
        // Replace old default PIN hint if an overwritten index.html still renders it
        var html = sheet.innerHTML;
        if (html.indexOf('Default PIN:') !== -1 || html.indexOf('1234') !== -1) {
          sheet.innerHTML = html.replace(
            /Tahap 1 \(PIN lokal browser\)[^<]*(?:<b>[^<]*<\/b>[^<]*)+/gi,
            'PIN lokal browser · Hubungi Administrator untuk PIN akses.'
          );
        }
        // If overwritten index.html renders legacy 4-digit keypad, replace with alphanumeric form
        if (sheet.querySelector('#pni-pin-dots')) {
          var users = typeof window.getPniUsers === 'function' ? window.getPniUsers() : [];
          var selId = typeof window.pniLoginSelectedUserId !== 'undefined' ? window.pniLoginSelectedUserId : null;
          var u = users.find(function (x) { return x.id === selId; });
          if (u) {
            sheet.innerHTML =
              '<button type="button" onclick="pniLoginSelectedUserId=null; pniLoginPinBuf=\'\'; renderLoginSheet();" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 mb-3">← Ganti akun</button>' +
              '<div class="flex items-center gap-3 p-3 rounded-2xl bg-slate-50 border border-slate-200 mb-5">' +
                '<div class="min-w-0"><div class="text-sm font-bold text-slate-900 truncate">' + esc(u.name) + '</div>' +
                '<div class="text-[11px] text-slate-500 truncate">' + esc(u.roleTitle) + '</div></div>' +
              '</div>' +
              '<form onsubmit="return window.PNI_INTEGRATION.handleLocalPinLogin(event)" class="space-y-3">' +
                '<div><label for="pni-local-pin-input" class="block text-xs font-semibold text-slate-600 mb-1.5">Masukkan PIN / Password Akun</label>' +
                '<div class="relative">' +
                  '<input id="pni-local-pin-input" type="password" autocomplete="current-password" required placeholder="Masukkan PIN lokal..." class="w-full px-3.5 py-2.5 pr-11 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:ring-2 focus:ring-sky-500 focus:outline-none" />' +
                  '<button type="button" onclick="window.PNI_INTEGRATION.togglePassword(\'pni-local-pin-input\', this)" aria-label="Lihat PIN" title="Lihat / sembunyikan PIN" class="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700">' +
                    '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
                  '</button>' +
                '</div></div>' +
                (errorMsg ? '<div class="text-xs font-semibold text-rose-600">' + esc(errorMsg) + '</div>' : '') +
                '<button type="submit" class="w-full py-2.5 rounded-xl text-white text-sm font-bold shadow-sm transition" style="background:var(--pni-accent,#0284c7);">Masuk</button>' +
              '</form>';
          }
        }
        // Also ensure eye toggle exists when index.html itself renders #pni-local-pin-input
        var localPinInp = sheet.querySelector('#pni-local-pin-input');
        if (localPinInp && !localPinInp.parentElement.querySelector('[data-pni-eye-btn]')) {
          var wrap = document.createElement('div');
          wrap.className = 'relative';
          localPinInp.classList.add('pr-11');
          localPinInp.parentElement.insertBefore(wrap, localPinInp);
          wrap.appendChild(localPinInp);
          var eyeBtn = document.createElement('button');
          eyeBtn.type = 'button';
          eyeBtn.setAttribute('data-pni-eye-btn', '1');
          eyeBtn.setAttribute('aria-label', 'Lihat PIN');
          eyeBtn.title = 'Lihat / sembunyikan PIN';
          eyeBtn.className = 'absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700';
          eyeBtn.innerHTML = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
          eyeBtn.onclick = function () { window.PNI_INTEGRATION.togglePassword('pni-local-pin-input', eyeBtn); };
          wrap.appendChild(eyeBtn);
        }
        if (!sheet.querySelector('[data-pni-login-tabs]')) {
          var switcher = document.createElement('div');
          switcher.setAttribute('data-pni-login-tabs', '1');
          switcher.className = 'grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 mb-4';
          switcher.innerHTML =
            '<button type="button" onclick="window.PNI_INTEGRATION.setLoginTab(\'email\')" class="py-1.5 rounded-lg text-xs font-semibold transition text-slate-500 hover:text-slate-800">Email (Cloud)</button>' +
            '<button type="button" onclick="window.PNI_INTEGRATION.setLoginTab(\'pin\')" class="py-1.5 rounded-lg text-xs font-bold transition bg-white text-slate-900 shadow-xs">PIN Lokal</button>';
          sheet.insertBefore(switcher, sheet.firstChild);
        }
      };
    }

    // 2. Wrap logoutUser so Supabase cloud session & cached profile are cleared cleanly
    if (typeof window.logoutUser === 'function') {
      var origLogoutUser = window.logoutUser;
      window.logoutUser = function () {
        var session = getAuthSession();
        if (session && session.access_token) {
          sbAuthRequest('/logout', {}, session.access_token).catch(function () {});
        }
        saveAuthSession(null);
        removeKey(PROFILE_CACHE_KEY);
        return origLogoutUser();
      };
    }

    // 2b. Wrap applyRoleAccessToUI so header shows cloud profile name & avatar
    if (typeof window.applyRoleAccessToUI === 'function') {
      var origApplyRole = window.applyRoleAccessToUI;
      window.applyRoleAccessToUI = function () {
        var r = origApplyRole.apply(this, arguments);
        if (hasCloudSession()) {
          var profile = getCachedProfile();
          var user = (getAuthSession() || {}).user || {};
          var displayName = getProfileDisplayName(profile, user);
          var roleId = resolveRoleId(user, profile);
          var users = typeof window.getPniUsers === 'function' ? window.getPniUsers() : [];
          var roleObj = users.find(function (x) { return x.id === roleId; });
          var lb = document.getElementById('header-user-label');
          if (lb && displayName) {
            lb.textContent = displayName.split(' ')[0] + ' · ' + ((roleObj && roleObj.shortRole) || roleId.toUpperCase());
          }
          var avatarUrl = (profile && profile.avatar_url) || (user.user_metadata && (user.user_metadata.avatar_url || user.user_metadata.picture)) || '';
          var av = document.getElementById('header-user-avatar');
          if (av && avatarUrl) {
            av.innerHTML = '<img src="' + esc(avatarUrl) + '" alt="" class="w-full h-full object-cover rounded-full" referrerpolicy="no-referrer" />';
            av.className = 'w-6 h-6 rounded-full overflow-hidden shrink-0 inline-flex items-center justify-center';
          }
        }
        return r;
      };
    }

    // 2c. Wrap openAccountModal to offer cloud profile editing (role locked read-only)
    if (typeof window.openAccountModal === 'function') {
      var origOpenAccountModal = window.openAccountModal;
      window.openAccountModal = function () {
        var r = origOpenAccountModal.apply(this, arguments);
        if (hasCloudSession()) {
          var mc = document.getElementById('modal-content');
          var list = mc && mc.querySelector('.divide-y');
          if (list && !list.querySelector('[data-pni-edit-profile]')) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.setAttribute('data-pni-edit-profile', '1');
            btn.className = 'w-full px-4 py-3 flex items-center justify-between hover:bg-sky-50 text-left';
            btn.innerHTML =
              '<span class="flex items-center gap-2.5 font-semibold text-sky-700"><span aria-hidden="true">👤</span>Edit Profil Saya (Cloud)</span>' +
              '<span class="text-slate-400 text-xs">›</span>';
            btn.onclick = function () { openProfileModal(); };
            list.insertBefore(btn, list.firstChild);
          }
          // Replace local-PIN-only button label if user is logged in via cloud
          var pinBtn = mc && mc.querySelector('button[onclick="openChangeMyPinModal()"]');
          if (pinBtn) pinBtn.classList.add('hidden');
        }
        var mc2 = document.getElementById('modal-content');
        var list2 = mc2 && mc2.querySelector('.divide-y');
        if (list2 && window.PNI_FEATURES && !list2.querySelector('[data-pni-tools-entry]')) {
          var tBtn = document.createElement('button');
          tBtn.type = 'button';
          tBtn.setAttribute('data-pni-tools-entry', '1');
          tBtn.className = 'w-full px-4 py-3 flex items-center justify-between hover:bg-slate-50 text-left';
          tBtn.innerHTML =
            '<span class="flex items-center gap-2.5 font-semibold text-slate-800"><span aria-hidden="true">🧰</span>Alat QMS (Notifikasi, Foto, QR, Laporan ISO)</span>' +
            '<span class="text-slate-400 text-xs">›</span>';
          tBtn.onclick = function () { window.PNI_FEATURES.openToolsModal(); };
          list2.insertBefore(tBtn, list2.firstChild);
        }
        return r;
      };
    }

    // 3. Wrap callGeminiProxyOrLocal to inject friendly non-generic persona + mascot name
    //    and auto-fallback to Worker /api/ai proxy if direct Edge call fails
    if (typeof window.callGeminiProxyOrLocal === 'function') {
      var origCallGemini = window.callGeminiProxyOrLocal;
      window.callGeminiProxyOrLocal = async function (promptText) {
        ensureGeminiConfig();
        var cfg = readJson(GEMINI_CFG_KEY) || DEFAULTS.gemini;
        var mascot = (typeof window.getAiMascotName === 'function' ? window.getAiMascotName() : cfg.mascotName) || DEFAULTS.gemini.mascotName;
        var persona =
          'Kamu adalah ' + mascot + ', partner kerja sekaligus asisten AI PNI-QMS di PT Putra Naga Indotama (flexible packaging, ISO 9001:2015).\n' +
          'Gaya bicara wajib:\n' +
          '- Selalu sebut namamu sendiri ("' + mascot + '" atau "aku, ' + mascot + '") secara natural.\n' +
          '- Pakai bahasa Indonesia yang santai, asik, hangat, akrab, dan bersahabat — kayak ngobrol sama rekan kerja satu tim yang paham QC & R&D.\n' +
          '- Hindari kalimat AI generik/kaku seperti "Tentu! Berikut adalah...", "Sebagai asisten AI...", atau "Semoga membantu!".\n' +
          '- Tetap akurat, praktis, dan to-the-point; jangan mengarang angka di luar konteks.';

        var qmsCtx = typeof window.buildQmsAiContext === 'function' ? window.buildQmsAiContext() : '';
        var extraCtx = typeof window.buildExtraQmsAiContext === 'function' ? window.buildExtraQmsAiContext() : '';
        var histTxt = (window.__aiChatHistory || []).slice(-6).map(function (m) {
          return (m.role === 'user' ? 'User' : mascot) + ': ' + String(m.text || '').slice(0, 500);
        }).join('\n');
        var fullPrompt =
          (qmsCtx ? qmsCtx + '\n' : '') +
          (extraCtx ? extraCtx + '\n' : '') +
          (histTxt ? '\nOBROLAN SEBELUMNYA:\n' + histTxt + '\n' : '') +
          '\nPESAN PENGGUNA:\n' + String(promptText || '');

        if (cfg.mode === 'apikey' && cfg.apiKey && String(cfg.apiKey).trim()) {
          return origCallGemini(promptText);
        }

        var payload = JSON.stringify({
          prompt: fullPrompt,
          model: cfg.model || DEFAULTS.gemini.model,
          mascotName: mascot,
          systemInstruction: persona,
        });

        try {
          var res = await fetch(cfg.edgeUrl || DEFAULTS.gemini.edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var data = await res.json();
          return data.text || data.reply || data.output || JSON.stringify(data);
        } catch (err) {
          var isHosted = /^https?:$/.test(window.location.protocol);
          if (!isHosted) throw err;
          var proxyRes = await fetch(DEFAULTS.gemini.proxyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
          });
          if (!proxyRes.ok) throw err;
          var proxyData = await proxyRes.json();
          return proxyData.text || proxyData.reply || proxyData.output || JSON.stringify(proxyData);
        }
      };
    }

    // Re-render login sheet if currently visible so Email tab appears immediately
    var loginScreen = document.getElementById('login-screen');
    if (loginScreen && !loginScreen.classList.contains('hidden') && typeof window.renderLoginSheet === 'function') {
      window.renderLoginSheet('');
    }
    // Proses token redirect (Google OAuth / konfirmasi email / reset password) atau sync sesi lama
    finalizeAuthRedirect().then(function (handled) {
      if (!handled) syncExistingCloudSession();
    });
  }

  function refreshUiIndicators() {
    try {
      if (typeof window.updateSupabaseIndicator === 'function') window.updateSupabaseIndicator();
      if (typeof window.updateNetSyncPill === 'function') window.updateNetSyncPill();
      if (typeof window.applyAiMascotName === 'function') window.applyAiMascotName();
    } catch (_e) {}
    installAppHooks();
  }

  // Jalankan segera sebelum script utama membaca localStorage
  ensureSupabaseConfig();
  ensureGeminiConfig();
  captureAuthRedirect();

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        setTimeout(refreshUiIndicators, 0);
      });
    } else {
      setTimeout(refreshUiIndicators, 0);
    }
  }

  function mask(val) {
    if (!val || typeof val !== 'string') return '';
    if (val.length <= 10) return '***';
    return val.slice(0, 6) + '...' + val.slice(-4);
  }

  window.PNI_INTEGRATION = {
    version: '2.4.0',
    source: env.viaWorker ? 'cloudflare-worker' : 'static-script',
    defaults: DEFAULTS,
    setLoginTab: setLoginTab,
    setAuthSubTab: setAuthSubTab,
    togglePassword: function (inputId, btnEl) {
      var inp = document.getElementById(inputId);
      if (!inp) return;
      var show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      if (btnEl) {
        btnEl.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Lihat password');
        btnEl.innerHTML = show
          ? '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>'
          : '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
      }
      inp.focus();
    },
    handleEmailLogin: handleEmailLogin,
    handleEmailSignup: handleEmailSignup,
    handleForgotPassword: handleForgotPassword,
    openProfileModal: openProfileModal,
    submitProfileForm: submitProfileForm,
    submitNewPassword: submitNewPassword,
    handleProfilePhotoChange: handleProfilePhotoChange,
    clearProfilePhoto: clearProfilePhoto,
    handleLocalPinLogin: function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      var inp = document.getElementById('pni-local-pin-input');
      var val = (inp && inp.value ? inp.value : '').trim();
      var users = typeof window.getPniUsers === 'function' ? window.getPniUsers() : [];
      var selId = typeof window.pniLoginSelectedUserId !== 'undefined' ? window.pniLoginSelectedUserId : null;
      var u = users.find(function (x) { return x.id === selId; });
      if (u && u.pin === val) {
        try { localStorage.setItem(getActiveUserKey(), u.id); } catch (_e) {}
        if (typeof window.hideLoginScreen === 'function') window.hideLoginScreen();
        if (typeof window.applyRoleAccessToUI === 'function') window.applyRoleAccessToUI();
        if (typeof window.navigate === 'function') window.navigate('dashboard');
        notify('Selamat datang, ' + u.name + ' (' + u.shortRole + ')', 'success');
      } else if (typeof window.renderLoginSheet === 'function') {
        window.renderLoginSheet('PIN salah, silakan coba lagi');
      }
      return false;
    },
    getAuthUser: function () {
      var s = getAuthSession();
      return (s && s.user) || null;
    },
    askAI: async function (prompt, model) {
      var res = await fetch(DEFAULTS.gemini.edgeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: String(prompt || ''),
          model: model || DEFAULTS.gemini.model,
        }),
      });
      return res.json();
    },
    status: function () {
      var sb = readJson(SB_CFG_KEY) || {};
      var ai = readJson(GEMINI_CFG_KEY) || {};
      var auth = getAuthSession();
      return {
        supabase: {
          url: sb.url || '',
          anonKey: mask(sb.anonKey),
          workspaceId: sb.workspaceId || '',
          autoSync: !!sb.autoSync,
          lastSync: sb.lastSync || '',
        },
        auth: {
          loggedIn: !!(auth && auth.access_token),
          email: (auth && auth.user && auth.user.email) || '',
          roleId: auth && auth.user ? resolveRoleId(auth.user) : '',
        },
        gemini: {
          mode: ai.mode || '',
          edgeUrl: ai.edgeUrl || '',
          apiKey: mask(ai.apiKey),
          model: ai.model || '',
          mascotName: ai.mascotName || '',
        },
      };
    },
    resetDefaults: function () {
      writeJson(SB_CFG_KEY, {
        url: DEFAULTS.supabase.url,
        anonKey: DEFAULTS.supabase.anonKey,
        workspaceId: DEFAULTS.supabase.workspaceId,
        autoSync: DEFAULTS.supabase.autoSync,
        lastSync: '',
      });
      writeJson(GEMINI_CFG_KEY, {
        mode: DEFAULTS.gemini.mode,
        edgeUrl: DEFAULTS.gemini.edgeUrl,
        apiKey: '',
        model: DEFAULTS.gemini.model,
        mascotName: DEFAULTS.gemini.mascotName,
      });
      refreshUiIndicators();
      return window.PNI_INTEGRATION.status();
    },
    checkHealth: async function () {
      var sb = readJson(SB_CFG_KEY) || DEFAULTS.supabase;
      var ai = readJson(GEMINI_CFG_KEY) || DEFAULTS.gemini;
      var result = { supabase: null, gemini: null, checkedAt: new Date().toISOString() };

      try {
        var headers = { apikey: sb.anonKey };
        if (sb.anonKey && sb.anonKey.indexOf('sb_publishable_') !== 0) {
          headers.Authorization = 'Bearer ' + sb.anonKey;
        }
        var sbRes = await fetch(
          String(sb.url).replace(/\/+$/, '') +
            '/rest/v1/qc_hub_state?id=eq.' +
            encodeURIComponent(sb.workspaceId || 'pni-main') +
            '&select=id,updated_at',
          { headers: headers }
        );
        result.supabase = { ok: sbRes.ok, status: sbRes.status };
      } catch (e) {
        result.supabase = { ok: false, error: e && e.message ? e.message : String(e) };
      }

      try {
        var aiRes = await fetch(ai.edgeUrl || DEFAULTS.gemini.edgeUrl, { method: 'GET' });
        var aiJson = await aiRes.json().catch(function () { return null; });
        result.gemini = { ok: aiRes.ok, status: aiRes.status, detail: aiJson };
      } catch (e) {
        result.gemini = { ok: false, error: e && e.message ? e.message : String(e) };
      }

      return result;
    },
  };
})();
