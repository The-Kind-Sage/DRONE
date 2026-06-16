import http from "node:http";
import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
import { URL } from "node:url";

function parseDotEnv(content) {
  const out = {};
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    out[key] = val.replace(/^['"]|['"]$/g, "");
  }
  return out;
}

function getMimeType(path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function constantTimeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hmacSign(secret, payload) {
  const mac = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${mac}`;
}

function hmacVerify(secret, signed) {
  const lastDot = signed.lastIndexOf(".");
  if (lastDot === -1) return false;
  const payload = signed.slice(0, lastDot);
  const sig = signed.slice(lastDot + 1);
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return constantTimeEqual(sig, expected);
}

function parseCookies(req) {
  const header = req.headers.cookie;
  if (!header) return {};
  const cookies = {};
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (!k) continue;
    cookies[k] = decodeURIComponent(rest.join("="));
  }
  return cookies;
}

function readBodyJson(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(new Error("Body too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const ADMIN_COOKIE_NAME = "admin_session";

let env = null;
let sessions = new Set(); // in-memory tokens (optional; kept for revocation-lite)

async function loadEnv() {
  try {
    const content = await readFile(new URL("./.env", import.meta.url), "utf8");
    env = parseDotEnv(content);
  } catch {
    env = {};
  }

  // allow fallback to process.env
  const merged = { ...env, ...process.env };
  const required = ["ADMIN_USER", "ADMIN_PASSWORD", "SESSION_SECRET", "PORT"];
  for (const k of required) {
    if (!merged[k]) {
      // PORT can be defaulted if missing
      if (k === "PORT") continue;
      // If not set, server still starts but endpoints will return 500
    }
  }
  if (!merged.PORT) merged.PORT = "3001";
  env = merged;
}

function json(res, status, body, headers = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": bytes.length,
    ...headers
  });
  res.end(bytes);
}

function html(res, status, body) {
  const bytes = Buffer.from(body);
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": bytes.length
  });
  res.end(bytes);
}

function adminPage({ error = "" } = {}) {
  const escapedError = error
    ? `<div style="color:#b91c1c;background:#fee2e2;border:1px solid #fecaca;padding:10px;border-radius:8px;margin:12px 0;">${error}</div>`
    : "";

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Admin</title>
  <style>
    :root{font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial}
    body{margin:0; background:#0b1220; color:#e5e7eb;}
    .wrap{max-width:980px;margin:40px auto;padding:0 16px;}
    .card{background:#111b2f;border:1px solid #24324f;border-radius:14px;padding:18px;}
    h1{font-size:22px;margin:0 0 14px;}
    input,button{font-size:14px;padding:10px 12px;border-radius:10px;border:1px solid #24324f; background:#0f1a30; color:#e5e7eb;}
    button{cursor:pointer;background:#2563eb;border-color:#3b82f6;}
    button:disabled{opacity:.6; cursor:not-allowed;}
    .row{display:flex; gap:12px; flex-wrap:wrap; align-items:center;}
    .row > *{flex:1; min-width:180px;}
    .muted{color:#94a3b8;font-size:12px;margin-top:10px;line-height:1.4;}
    a{color:#93c5fd}
    .topbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;}
    .pill{font-size:12px;padding:6px 10px;border:1px solid #24324f;border-radius:999px;background:#0f1a30;color:#c7d2fe;}
    .grid{display:grid;grid-template-columns: 1fr; gap:12px;}
    @media(min-width:720px){ .grid{grid-template-columns: 1fr 1fr;} }
    .box{border:1px solid #24324f;background:#0f1a30;border-radius:14px;padding:14px;}
    pre{white-space:pre-wrap;word-break:break-word;background:#0b1220;border:1px solid #24324f;padding:12px;border-radius:12px;}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="topbar">
        <h1>Admin</h1>
        <div class="pill">Protected</div>
      </div>
      ${escapedError}
      <div class="grid">
        <div class="box">
          <h2 style="margin:0 0 10px;font-size:16px;">Login</h2>
          <form id="loginForm">
            <div class="row">
              <div>
                <div style="font-size:12px;color:#94a3b8;margin:0 0 6px;">Username</div>
                <input name="username" autocomplete="username" placeholder="admin" required />
              </div>
              <div>
                <div style="font-size:12px;color:#94a3b8;margin:0 0 6px;">Password</div>
                <input name="password" type="password" autocomplete="current-password" placeholder="••••••••" required />
              </div>
            </div>
            <div style="margin-top:12px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
              <button type="submit">Sign in</button>
              <button type="button" id="logoutBtn" style="background:#ef4444;border-color:#f87171;display:none;">Logout</button>
            </div>
          </form>
          <div class="muted">
            Uses a signed cookie session. Credentials come from <code>backend/.env</code>.
          </div>
        </div>
        <div class="box">
          <h2 style="margin:0 0 10px;font-size:16px;">Status</h2>
          <div style="font-size:13px;color:#cbd5e1;margin-bottom:10px;">Session:</div>
          <div id="statusArea" style="margin-top:6px;">
            <pre id="statusPre">{ loading: true }</pre>
          </div>
        </div>
      </div>
    </div>
  </div>

<script>
  async function getStatus(){
    const res = await fetch('/api/status', { credentials: 'same-origin' });
    const data = await res.json().catch(()=>({}));
    document.getElementById('statusPre').textContent = JSON.stringify(data, null, 2);
    const loggedIn = !!data.authenticated;
    document.getElementById('logoutBtn').style.display = loggedIn ? 'inline-block' : 'none';
    document.getElementById('loginForm').querySelector('button[type="submit"]').disabled = loggedIn;
  }

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/logout', { method:'POST', credentials:'same-origin' });
    await getStatus();
  });

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const payload = { username: formData.get('username'), password: formData.get('password') };
    const btn = e.currentTarget.querySelector('button[type="submit"]');
    btn.disabled = true;
    document.getElementById('statusPre').textContent = JSON.stringify({ loading: true }, null, 2);

    const res = await fetch('/api/login', {
      method:'POST',
      credentials:'same-origin',
      headers: { 'Content-Type':'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json().catch(()=>({}));
    if(!res.ok){
      // show error
      // simple approach: reload with message
      location.href = '/admin?error=' + encodeURIComponent(data?.error || 'Login failed');
      return;
    }
    await getStatus();
    btn.disabled = false;
  });

  getStatus();
</script>
</body>
</html>`;
}

function getAdminAuthenticated(req) {
  if (!env?.SESSION_SECRET) return { authenticated: false, reason: "SESSION_SECRET not set" };
  const cookies = parseCookies(req);
  const signed = cookies[ADMIN_COOKIE_NAME];
  if (!signed) return { authenticated: false, reason: "No session cookie" };
  if (!hmacVerify(env.SESSION_SECRET, signed)) return { authenticated: false, reason: "Bad signature" };

  // payload is token
  const payload = signed.slice(0, signed.lastIndexOf("."));
  const token = payload;
  const exists = sessions.has(token); // may still be acceptable if we decide to skip, but keep simple
  if (!exists) return { authenticated: false, reason: "Session not found" };
  return { authenticated: true, token };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  try {
    // Basic CORS: same-origin only by default. No need to add.
    if (!env) await loadEnv();

    if (req.method === "GET" && pathname === "/admin") {
      const error = url.searchParams.get("error") || "";
      html(res, 200, adminPage({ error }));
      return;
    }

    if (req.method === "GET" && pathname === "/api/status") {
      const auth = getAdminAuthenticated(req);
      json(res, 200, { authenticated: auth.authenticated, reason: auth.reason || null });
      return;
    }

    if (req.method === "POST" && pathname === "/api/login") {
      const body = await readBodyJson(req);
      const username = String(body?.username ?? "");
      const password = String(body?.password ?? "");
      if (!env.ADMIN_USER || !env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
        json(res, 500, { ok: false, error: "Server not configured" });
        return;
      }
      if (username !== env.ADMIN_USER || password !== env.ADMIN_PASSWORD) {
        json(res, 401, { ok: false, error: "Invalid credentials" });
        return;
      }

      // create session token + sign
      const token = crypto.randomBytes(32).toString("hex");
      sessions.add(token);

      const signed = hmacSign(env.SESSION_SECRET, token);

      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `${ADMIN_COOKIE_NAME}=${encodeURIComponent(signed)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`,
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "POST" && pathname === "/api/logout") {
      const cookies = parseCookies(req);
      const signed = cookies[ADMIN_COOKIE_NAME];
      if (signed) {
        const payload = signed.slice(0, signed.lastIndexOf("."));
        sessions.delete(payload);
      }

      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `${ADMIN_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // simple health endpoint
    if (req.method === "GET" && pathname === "/health") {
      json(res, 200, { ok: true });
      return;
    }

    // default 404
    json(res, 404, { ok: false, error: "Not found" });
  } catch (e) {
    json(res, 500, { ok: false, error: e?.message || "Server error" });
  }
});

function main() {
  const port = Number(process.env.PORT || env?.PORT || 3001);
  server.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`Backend admin server running on http://localhost:${port}/admin`);
  });
}

await loadEnv();
main();
