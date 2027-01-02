const DEFAULT_ENV = {
  supabaseUrl: "https://ljmxxqpywfazkillyyqd.supabase.co",
  supabaseAnonKey: "sb_publishable_heFi3iUZpf1XdietorAaww_uh62F9Si",
  workspaceId: "pni-main",
  geminiEdgeUrl: "https://ljmxxqpywfazkillyyqd.supabase.co/functions/v1/gemini-qms",
  geminiModel: "gemini-3.5-flash-lite",
  mascotName: "Dark Hero",
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
};

function getPublicConfig(env) {
  return {
    supabaseUrl: env.SUPABASE_URL || DEFAULT_ENV.supabaseUrl,
    supabaseAnonKey: env.SUPABASE_ANON_KEY || DEFAULT_ENV.supabaseAnonKey,
    workspaceId: env.SUPABASE_WORKSPACE_ID || DEFAULT_ENV.workspaceId,
    geminiEdgeUrl: env.GEMINI_EDGE_URL || DEFAULT_ENV.geminiEdgeUrl,
    geminiModel: env.GEMINI_MODEL || DEFAULT_ENV.geminiModel,
    mascotName: env.AI_MASCOT_NAME || DEFAULT_ENV.mascotName,
    autoSync: true,
    viaWorker: true,
  };
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function withSecurityHeaders(response, cacheControl) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (cacheControl) headers.set("Cache-Control", cacheControl);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

class HeadIntegrationInjector {
  constructor(config) {
    this.config = config;
    this.injected = false;
  }

  element(el) {
    if (this.injected) return;
    this.injected = true;
    const safeJson = JSON.stringify(this.config).replace(/</g, "\\u003c");
    el.append(
      `\n<!-- pni-permanent-integration-worker -->\n<link rel="icon" type="image/svg+xml" href="/pni-icon.svg">\n<link rel="apple-touch-icon" href="/pni-icon.svg">\n<link rel="manifest" href="/manifest.json">\n<meta name="theme-color" content="#0284c7">\n<script>window.__PNI_ENV__=${safeJson};</script>\n<script src="/pni-integration.js?v=8"></script>\n<script src="/pni-features.js?v=1" defer></script>\n`,
      { html: true }
    );
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cfg = getPublicConfig(env);

    // CORS preflight for API routes
    if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") {
      return new Response("ok", { headers: CORS_HEADERS });
    }

    // Worker health check
    if (url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "pni-qms-worker",
        hasAssets: !!env.ASSETS,
        supabaseUrl: cfg.supabaseUrl,
        geminiEdgeUrl: cfg.geminiEdgeUrl,
        timestamp: new Date().toISOString(),
      });
    }

    // Public non-secret runtime config
    if (url.pathname === "/api/config") {
      return jsonResponse(cfg);
    }

    // Same-origin AI proxy -> Supabase Edge Function (gemini-qms)
    if (url.pathname === "/api/ai") {
      if (request.method !== "GET" && request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      try {
        const init = {
          method: request.method,
          headers: { "Content-Type": "application/json" },
        };
        if (request.method === "POST") {
          init.body = await request.text();
        }
        const upstream = await fetch(cfg.geminiEdgeUrl, init);
        const text = await upstream.text();
        return new Response(text, {
          status: upstream.status,
          headers: {
            "Content-Type": upstream.headers.get("Content-Type") || "application/json",
            "Cache-Control": "no-store",
            ...CORS_HEADERS,
          },
        });
      } catch (err) {
        return jsonResponse(
          { error: `Proxy AI gagal menghubungi Supabase Edge Function: ${err?.message || err}` },
          502
        );
      }
    }

    // Static assets (including index.html)
    const assetResponse = await env.ASSETS.fetch(request);
    const contentType = assetResponse.headers.get("Content-Type") || "";

    if (
      assetResponse.ok &&
      contentType.includes("text/html") &&
      (url.pathname === "/" || url.pathname === "/index.html")
    ) {
      const rewritten = new HTMLRewriter()
        .on("head", new HeadIntegrationInjector(cfg))
        .transform(assetResponse);
      return withSecurityHeaders(rewritten, "no-cache, must-revalidate");
    }

    if (url.pathname === "/pni-integration.js" || url.pathname === "/pni-features.js") {
      return withSecurityHeaders(assetResponse, "public, max-age=300");
    }

    if (url.pathname === "/sw.js") {
      return withSecurityHeaders(assetResponse, "no-cache, must-revalidate");
    }

    return withSecurityHeaders(assetResponse);
  },
};
