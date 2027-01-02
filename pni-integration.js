/**
 * PNI-QMS Permanent Integration Bootstrap
 * ----------------------------------------
 * File ini terpisah dari index.html agar integrasi Supabase, Google AI Studio
 * (via Supabase Edge Function), dan Cloudflare tetap permanen walaupun
 * index.html di GitHub ditimpa versi terbaru.
 *
 * Aman untuk sisi klien: hanya menyimpan Supabase publishable key & URL publik.
 * GEMINI_API_KEY disimpan aman di Supabase Edge Function Secrets.
 */
(function () {
  'use strict';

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
      model: env.geminiModel || 'gemini-3.5-flash-lite',
      mascotName: env.mascotName || 'Dark Hero',
    },
  };

  var SB_CFG_KEY = 'pni_supabase_config_v1';
  var GEMINI_CFG_KEY = 'pni_gemini_config_v1';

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
    } catch (_e) {
      // Abaikan jika storage diblokir browser (private mode ketat)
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
    if (!existing.model || !String(existing.model).trim()) {
      existing.model = DEFAULTS.gemini.model;
      changed = true;
    }
    if (!existing.mascotName || !String(existing.mascotName).trim()) {
      existing.mascotName = DEFAULTS.gemini.mascotName;
      changed = true;
    }
    if (changed) writeJson(GEMINI_CFG_KEY, existing);
  }

  function refreshUiIndicators() {
    try {
      if (typeof window.updateSupabaseIndicator === 'function') window.updateSupabaseIndicator();
      if (typeof window.updateNetSyncPill === 'function') window.updateNetSyncPill();
      if (typeof window.applyAiMascotName === 'function') window.applyAiMascotName();
    } catch (_e) {
      // Aman diabaikan jika versi index.html tidak memiliki helper tersebut
    }
  }

  function applyDefaults() {
    ensureSupabaseConfig();
    ensureGeminiConfig();
  }

  // Jalankan segera sebelum script inisialisasi utama index.html membaca localStorage
  applyDefaults();

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', refreshUiIndicators);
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
    version: '1.0.0',
    source: env.viaWorker ? 'cloudflare-worker' : 'static-script',
    defaults: DEFAULTS,
    status: function () {
      var sb = readJson(SB_CFG_KEY) || {};
      var ai = readJson(GEMINI_CFG_KEY) || {};
      return {
        supabase: {
          url: sb.url || '',
          anonKey: mask(sb.anonKey),
          workspaceId: sb.workspaceId || '',
          autoSync: !!sb.autoSync,
          lastSync: sb.lastSync || '',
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
