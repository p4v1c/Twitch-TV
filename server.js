#!/usr/bin/env node
/*
 * EmberTV — local server.
 *
 * Two jobs:
 *   1. Serve the static app in ./public
 *   2. Proxy the Twitch Helix API so the client never sees the app secret.
 *
 * Run:  node server.js
 *
 * Configuration (env vars override config.json):
 *   TWITCH_CLIENT_ID      Twitch application Client ID
 *   TWITCH_CLIENT_SECRET  Twitch application Client Secret
 *   PORT                  default 8097
 *   HOST                  bind address, default 127.0.0.1 (loopback only)
 *                          Nothing here is authenticated: every route runs with the
 *                          owner's stored Twitch token, so binding to the LAN hands
 *                          the account to anyone on the Wi-Fi. To reach EmberTV from
 *                          a TV, put an authenticating reverse proxy in front of it
 *                          (GameCore does this — see install/Caddyfile there) rather
 *                          than widening this bind.
 *   HTTPS_KEY, HTTPS_CERT  paths to a TLS key/cert (enables HTTPS — required to
 *                          embed the player on a non-localhost host such as a TV)
 *
 * Without credentials the app still runs in a fully-featured DEMO mode using the
 * prototype's mock data. Add credentials to switch to live Twitch.
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');

// Twitch hosts. Overridable for local testing only (defaults = real Twitch).
const ID_BASE = process.env.TWITCH_ID_BASE || 'https://id.twitch.tv';
const API_BASE = process.env.TWITCH_API_BASE || 'https://api.twitch.tv';

// ---- configuration --------------------------------------------------------
function loadConfig() {
  let file = {};
  const cfgPath = path.join(ROOT, 'config.json');
  try {
    if (fs.existsSync(cfgPath)) file = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (e) {
    console.warn('[ember] could not parse config.json:', e.message);
  }
  return {
    clientId: process.env.TWITCH_CLIENT_ID || file.clientId || file.client_id || '',
    clientSecret: process.env.TWITCH_CLIENT_SECRET || file.clientSecret || file.client_secret || '',
    port: parseInt(process.env.PORT || file.port || '8097', 10),
    host: process.env.HOST || file.host || '127.0.0.1',
    basePath: normBase(process.env.BASE_PATH || file.basePath || ''),
    httpsKey: process.env.HTTPS_KEY || file.httpsKey || '',
    httpsCert: process.env.HTTPS_CERT || file.httpsCert || ''
  };
}

// "/twitch/", "twitch" → "/twitch";  "", "/" → "".
function normBase(p) {
  p = String(p || '').trim().replace(/\/+$/, '');
  if (!p || p === '/') return '';
  return p.startsWith('/') ? p : '/' + p;
}

const CONFIG = loadConfig();
const HAS_CREDS = !!(CONFIG.clientId && CONFIG.clientSecret);

// Prefix this instance answers on when it sits behind a reverse proxy. Same idea
// as ASGI's root_path: the proxy passes the whole path through and we strip it
// here. Stripping proxy-side instead would break the client, which is built
// entirely from absolute URLs (/api/…, /vendor/…).
const BASE = CONFIG.basePath;

// ---- Twitch app access token (client-credentials, cached) -----------------
let tokenCache = { value: null, expiresAt: 0 };
async function getToken(force) {
  const now = Date.now();
  if (!force && tokenCache.value && now < tokenCache.expiresAt - 60000) return tokenCache.value;
  const body = new url.URLSearchParams({
    client_id: CONFIG.clientId,
    client_secret: CONFIG.clientSecret,
    grant_type: 'client_credentials'
  });
  const res = await fetch(ID_BASE + '/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error('token request failed: ' + res.status + ' ' + txt.slice(0, 200));
  }
  const json = await res.json();
  tokenCache = { value: json.access_token, expiresAt: now + (json.expires_in || 3600) * 1000 };
  return tokenCache.value;
}

// ---- Helix request helper -------------------------------------------------
// params values may be arrays → repeated query keys (e.g. user_login=a&user_login=b)
async function helix(endpoint, params) {
  const qs = [];
  for (const key in (params || {})) {
    const v = params[key];
    if (v == null) continue;
    const arr = Array.isArray(v) ? v : [v];
    for (const item of arr) {
      if (item == null || item === '') continue;
      qs.push(encodeURIComponent(key) + '=' + encodeURIComponent(item));
    }
  }
  const target = API_BASE + '/helix/' + endpoint + (qs.length ? '?' + qs.join('&') : '');
  let token = await getToken(false);
  let res = await fetch(target, { headers: { 'Client-Id': CONFIG.clientId, 'Authorization': 'Bearer ' + token } });
  if (res.status === 401) { // token expired/invalid → refresh once
    token = await getToken(true);
    res = await fetch(target, { headers: { 'Client-Id': CONFIG.clientId, 'Authorization': 'Bearer ' + token } });
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error('helix ' + endpoint + ' failed: ' + res.status + ' ' + txt.slice(0, 200));
  }
  return res.json();
}

// ---- user auth: Twitch Device Code Grant ----------------------------------
// The controller-friendly TV flow: we show a short code + URL; the user authorizes
// on their phone; we poll for the token. No client secret is needed to *start* the
// flow (public-client behaviour); the secret is used for token refresh.
// Scopes: read your follows, and read+send chat.
const SCOPES = 'user:read:follows chat:read chat:edit';
const TOKEN_FILE = path.join(ROOT, '.twitch-user.json');
let userStore = loadUserStore();   // {access_token, refresh_token, expires_at, scope, user} | null
let pendingDevice = null;          // {device_code, interval, expiresAt}

function loadUserStore() {
  try { if (fs.existsSync(TOKEN_FILE)) return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')); } catch (e) {}
  return null;
}
function saveUserStore() {
  try {
    if (userStore) fs.writeFileSync(TOKEN_FILE, JSON.stringify(userStore), { mode: 0o600 });
    else if (fs.existsSync(TOKEN_FILE)) fs.unlinkSync(TOKEN_FILE);
  } catch (e) { console.warn('[twitchtv] token persist failed:', e.message); }
}
function postForm(target, params) {
  return fetch(target, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new url.URLSearchParams(params).toString()
  });
}

async function startDevice() {
  const res = await postForm(ID_BASE + '/oauth2/device', { client_id: CONFIG.clientId, scopes: SCOPES });
  if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error('device start ' + res.status + ' ' + t.slice(0, 200)); }
  const j = await res.json();
  pendingDevice = { device_code: j.device_code, interval: j.interval || 5, expiresAt: Date.now() + (j.expires_in || 1800) * 1000 };
  return { user_code: j.user_code, verification_uri: j.verification_uri, expires_in: j.expires_in, interval: j.interval || 5 };
}

async function fetchMe(accessToken) {
  try {
    const res = await fetch(API_BASE + '/helix/users', { headers: { 'Client-Id': CONFIG.clientId, 'Authorization': 'Bearer ' + accessToken } });
    if (!res.ok) return null;
    const u = ((await res.json()).data || [])[0];
    return u ? { id: u.id, login: u.login, name: u.display_name || u.login, avatar: u.profile_image_url } : null;
  } catch (e) { return null; }
}

async function pollDevice() {
  if (!pendingDevice) return { error: 'no-pending' };
  if (Date.now() > pendingDevice.expiresAt) { pendingDevice = null; return { error: 'expired' }; }
  const base = { client_id: CONFIG.clientId, scopes: SCOPES, device_code: pendingDevice.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' };
  let res = await postForm(ID_BASE + '/oauth2/token', base);
  if (res.status === 400 || res.status === 401) {
    const j = await res.json().catch(() => ({}));
    if (/authorization_pending|pending/i.test(j.message || '')) return { pending: true };
    if (/slow.?down/i.test(j.message || '')) return { pending: true, slow: true };
    // Some confidential apps require client auth on the exchange — retry once with the secret.
    if (CONFIG.clientSecret && /client/i.test(j.message || '')) {
      res = await postForm(ID_BASE + '/oauth2/token', Object.assign({}, base, { client_secret: CONFIG.clientSecret }));
      if (!res.ok) { pendingDevice = null; const t = await res.text().catch(() => ''); return { error: 'token ' + res.status + ' ' + t.slice(0, 120) }; }
    } else { pendingDevice = null; return { error: j.message || 'denied' }; }
  } else if (!res.ok) {
    const t = await res.text().catch(() => ''); pendingDevice = null; return { error: 'token ' + res.status + ' ' + t.slice(0, 120) };
  }
  const j = await res.json();
  const me = await fetchMe(j.access_token);
  userStore = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 14400) * 1000, scope: j.scope, user: me };
  saveUserStore(); pendingDevice = null; closeChat();
  return { signedIn: true, user: me }; // token stays server-side (used only by the chat sender)
}

async function refreshUser() {
  if (!userStore || !userStore.refresh_token) return false;
  const res = await postForm(ID_BASE + '/oauth2/token', {
    client_id: CONFIG.clientId, client_secret: CONFIG.clientSecret,
    grant_type: 'refresh_token', refresh_token: userStore.refresh_token
  });
  if (!res.ok) return false;
  const j = await res.json();
  userStore.access_token = j.access_token;
  if (j.refresh_token) userStore.refresh_token = j.refresh_token;
  userStore.expires_at = Date.now() + (j.expires_in || 14400) * 1000;
  saveUserStore();
  return true;
}
async function validUserToken() {
  if (!userStore) return null;
  if (Date.now() > userStore.expires_at - 60000) { if (!(await refreshUser())) { userStore = null; saveUserStore(); return null; } }
  return userStore.access_token;
}
async function userHelix(endpoint, params) {
  let token = await validUserToken();
  if (!token) throw new Error('not-signed-in');
  const qs = [];
  for (const k in (params || {})) {
    const v = params[k]; if (v == null) continue;
    for (const it of (Array.isArray(v) ? v : [v])) { if (it == null || it === '') continue; qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(it)); }
  }
  const target = API_BASE + '/helix/' + endpoint + (qs.length ? '?' + qs.join('&') : '');
  let res = await fetch(target, { headers: { 'Client-Id': CONFIG.clientId, 'Authorization': 'Bearer ' + token } });
  if (res.status === 401 && await refreshUser()) {
    res = await fetch(target, { headers: { 'Client-Id': CONFIG.clientId, 'Authorization': 'Bearer ' + userStore.access_token } });
  }
  if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error('userHelix ' + endpoint + ' ' + res.status + ' ' + t.slice(0, 120)); }
  return res.json();
}

// ---- server-side chat sender ----------------------------------------------
// The user's OAuth token NEVER leaves the server: posting goes through here over an
// authenticated IRC connection the server owns. (Reading chat stays anonymous in the
// browser.) This avoids handing a chat:edit token to every device on the LAN.
const chat = { ws: null, ready: false, joined: {}, connecting: null };
function ircRaw(line) { try { if (chat.ws && chat.ws.readyState === 1) chat.ws.send(line + '\r\n'); } catch (e) {} }
function chatJoinSend(channel, text) {
  const ch = String(channel).toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!ch) return;
  if (!chat.joined[ch]) { ircRaw('JOIN #' + ch); chat.joined[ch] = true; }
  ircRaw('PRIVMSG #' + ch + ' :' + text);
}
function closeChat() { if (chat.ws) { try { chat.ws.close(); } catch (e) {} } chat.ws = null; chat.ready = false; chat.joined = {}; }
async function connectChat(retried) {
  const token = await validUserToken();
  if (!token || !userStore || !userStore.user) return false;
  return new Promise(resolve => {
    let ws;
    try { ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443'); } catch (e) { return resolve(false); }
    chat.ws = ws; chat.ready = false; chat.joined = {};
    let done = false; const finish = v => { if (!done) { done = true; resolve(v); } };
    ws.onopen = () => { ws.send('PASS oauth:' + token + '\r\n'); ws.send('NICK ' + userStore.user.login.toLowerCase() + '\r\n'); };
    ws.onmessage = async ev => {
      const s = String(ev.data);
      if (/(^|\r\n)PING/.test(s)) ircRaw('PONG :tmi.twitch.tv');
      if (/ 001 /.test(s)) { chat.ready = true; finish(true); }
      if (/Login authentication failed/i.test(s)) {           // token rejected → refresh once and retry
        chat.ready = false; try { ws.close(); } catch (e) {} chat.ws = null;
        if (!retried && await refreshUser()) finish(await connectChat(true)); else finish(false);
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => { if (chat.ws === ws) { chat.ws = null; chat.ready = false; } };
    setTimeout(() => finish(chat.ready), 5000);
  });
}
function ensureChat() {
  if (chat.ws && chat.ws.readyState === 1 && chat.ready) return Promise.resolve(true);
  if (chat.connecting) return chat.connecting;
  chat.connecting = connectChat(false).finally(() => { chat.connecting = null; });
  return chat.connecting;
}

// ---- normalisation --------------------------------------------------------
function thumb(u, w, h) {
  return (u || '').replace('{width}', w).replace('{height}', h).replace('%{width}', w).replace('%{height}', h);
}
function normStream(s, avatars) {
  return {
    id: s.user_id,
    login: s.user_login,
    name: s.user_name || s.user_login,
    title: s.title || '',
    game: s.game_name || '',
    gameId: s.game_id || '',
    lang: (s.language || '').toUpperCase(),
    v: s.viewer_count || 0,
    thumb: thumb(s.thumbnail_url, 440, 248),
    avatar: (avatars && avatars[s.user_id]) || null
  };
}
function normGame(g) {
  return { id: g.id, name: g.name, box: thumb(g.box_art_url, 285, 380), v: null };
}

// Fetch profile images for up to 100 user_ids → { user_id: profile_image_url }
async function fetchAvatars(streams) {
  const ids = [];
  const seen = {};
  for (const s of streams) {
    if (s.user_id && !seen[s.user_id]) { seen[s.user_id] = 1; ids.push(s.user_id); }
    if (ids.length >= 100) break;
  }
  if (!ids.length) return {};
  try {
    const r = await helix('users', { id: ids });
    const map = {};
    for (const u of (r.data || [])) map[u.id] = u.profile_image_url;
    return map;
  } catch (e) {
    return {}; // avatars are cosmetic; never fail the request over them
  }
}

async function streamsToCards(streams) {
  const avatars = await fetchAvatars(streams);
  return streams.map(s => normStream(s, avatars));
}

// ---- tiny response cache --------------------------------------------------
const cache = new Map(); // key -> { at, ttl, data }
async function cached(key, ttlMs, producer) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < hit.ttl) return hit.data;
  const data = await producer();
  cache.set(key, { at: now, ttl: ttlMs, data });
  // opportunistic cleanup
  if (cache.size > 200) for (const [k, v] of cache) if (now - v.at > v.ttl) cache.delete(k);
  return data;
}

// ---- API handlers ---------------------------------------------------------
const api = {
  async config() {
    return { live: HAS_CREDS, clientId: HAS_CREDS ? CONFIG.clientId : null };
  },

  async home() {
    return cached('home', 20000, async () => {
      const [streamsRes, gamesRes] = await Promise.all([
        helix('streams', { first: 40 }),
        helix('games/top', { first: 14 })
      ]);
      const cards = await streamsToCards(streamsRes.data || []);
      const cats = (gamesRes.data || []).map(normGame);
      const rows = [
        { title: 'Live now', items: cards.slice(0, 14) },
        { title: 'Popular right now', items: cards.slice(14, 28) }
      ];
      if (cards.length > 28) rows.push({ title: 'More live channels', items: cards.slice(28) });
      return { hero: cards[0] || null, rows, cats };
    });
  },

  async games() {
    return cached('games', 60000, async () => {
      const r = await helix('games/top', { first: 60 });
      return { games: (r.data || []).map(normGame) };
    });
  },

  async category(q) {
    const gameId = q.game_id || '';
    if (!gameId) throw new Error('game_id required');
    return cached('cat:' + gameId, 15000, async () => {
      const [streamsRes, gameRes] = await Promise.all([
        helix('streams', { game_id: gameId, first: 40 }),
        helix('games', { id: gameId })
      ]);
      const channels = await streamsToCards(streamsRes.data || []);
      const g = (gameRes.data || [])[0];
      return {
        id: gameId,
        name: g ? g.name : (q.name || channels[0] && channels[0].game || 'Category'),
        box: g ? thumb(g.box_art_url, 285, 380) : null,
        channels
      };
    });
  },

  async search(q) {
    const query = (q.q || '').trim();
    if (!query) return { channels: [], categories: [] };
    return cached('search:' + query.toLowerCase(), 15000, async () => {
      const [chRes, catRes] = await Promise.all([
        helix('search/channels', { query: query, first: 20, live_only: true }),
        helix('search/categories', { query: query, first: 12 })
      ]);
      const live = (chRes.data || []).filter(c => c.is_live);
      // search/channels lacks viewer_count + stream thumbnails → enrich via /streams
      let channels = [];
      if (live.length) {
        const logins = live.slice(0, 50).map(c => c.broadcaster_login);
        const sres = await helix('streams', { user_login: logins, first: 50 });
        channels = await streamsToCards(sres.data || []);
      }
      const categories = (catRes.data || []).map(normGame);
      return { channels, categories };
    });
  },

  // Guest "following" = client-supplied favourite logins that are currently live.
  async streams(q) {
    const logins = (q.logins || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).slice(0, 100);
    if (!logins.length) return { channels: [] };
    const r = await helix('streams', { user_login: logins, first: 100 });
    const channels = await streamsToCards(r.data || []);
    return { channels };
  }
};

// ---- auth + signed-in endpoints (registered as /api/auth/* and /api/following) ----
api['auth/status'] = async () => {
  const token = await validUserToken();
  if (!token || !userStore) return { signedIn: false };
  return { signedIn: true, user: userStore.user }; // no token: posting is proxied via /api/chat/send
};
api['auth/device/start'] = async () => startDevice();
api['auth/device/poll'] = async () => pollDevice();
api['auth/signout'] = async () => { userStore = null; pendingDevice = null; saveUserStore(); closeChat(); return { signedIn: false }; };

// Post a chat message as the signed-in user (token never leaves the server).
api['chat/send'] = async (q) => {
  if (!userStore || !userStore.user) throw new Error('not-signed-in');
  const channel = (q.channel || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  const text = (q.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 480);
  if (!channel || !text) return { sent: false };
  const ok = await ensureChat();
  if (!ok) return { sent: false, error: 'chat-unavailable' };
  chatJoinSend(channel, text);
  return { sent: true };
};

// Real Following: the signed-in user's followed channels that are live now.
api['following'] = async () => {
  const token = await validUserToken();
  if (!token || !userStore || !userStore.user) throw new Error('not-signed-in');
  const r = await userHelix('streams/followed', { user_id: userStore.user.id, first: 100 });
  return { channels: await streamsToCards(r.data || []) };
};

// ---- static files ---------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json'
};
// The client hardcodes absolute URLs — <script src="/vendor/…">, url(/vendor/fonts/…),
// fetch('/api/…'). Under a mount prefix each of those has to be rewritten on the way
// out. A <base> tag would not do it: it is ignored by root-relative URLs and by fetch.
// window.EMBER_BASE covers the ones built in JS (see api() in public/index.html).
//
// Only text is rewritten, and the guard below is the whole point of this
// function's contract. It used to run for *every* static response, and on a
// binary one the round trip through a string is lossy: `buf.toString('utf8')`
// turns any byte sequence that is not valid UTF-8 into U+FFFD, and
// `Buffer.from(s, 'utf8')` writes those replacement characters back out as
// three bytes each. Nothing in the middle even looked at the bytes — the .html
// and .css branches simply did not match — so the file was destroyed for
// nothing.
//
// Measured on the icon font, with BASE_PATH=/twitch set: 319 428 bytes in,
// 578 809 bytes out, diverging from byte 10. Chromium rejected the font, and
// every Material Symbols ligature was painted as its own name — the sidebar
// read "search", "home", "settings" over the labels instead of showing icons.
// Every PNG, JPG and .ico served by this process had the same fate.
const REWRITABLE = new Set(['.html', '.css']);

function withBase(buf, ext) {
  if (!BASE || !REWRITABLE.has(ext)) return buf;
  let s = buf.toString('utf8');
  if (ext === '.html') {
    s = s.replace('<head>', '<head>\n<script>window.EMBER_BASE=' + JSON.stringify(BASE) + ';</script>')
         .replace(/(\s(?:src|href))="\/(?!\/)/g, '$1="' + BASE + '/');
  } else if (ext === '.css') {
    s = s.replace(/url\(\/(?!\/)/g, 'url(' + BASE + '/');
  }
  return Buffer.from(s, 'utf8');
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      // Fallback to index.html for unknown non-asset routes.
      if (!path.extname(filePath)) {
        return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, b2) => {
          if (e2) { res.writeHead(404); res.end('not found'); }
          else { res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(withBase(b2, '.html')); }
        });
      }
      res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(withBase(buf, ext));
  });
}

// ---- request router -------------------------------------------------------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// Routes that change something: sign-in state, or a message posted to Twitch as
// the owner. They are POST-only and must carry an Origin we recognise.
//
// Requiring the header is safe precisely here: a browser attaches Origin to every
// POST, same-origin ones included, so the app loses nothing — while `curl`, a
// native app, and above all `<img src=".../auth/signout">` on some unrelated web
// page all stop working. The old guard skipped the check whenever Origin was
// missing, which is to say for everything that was not a browser.
const MUTATING = new Set(['auth/device/start', 'auth/signout', 'chat/send']);

// Compares the Origin's host to Host, so a tunnel or a reverse proxy stays
// same-origin without hardcoding a name here.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch (e) {
    return false;
  }
}

async function handle(req, res) {
  const parsed = url.parse(req.url, true);
  let pathname = parsed.pathname;

  // Strip the mount prefix, if we are mounted. Requests that arrive without it
  // (a direct loopback call, a health check) are still served.
  if (BASE && (pathname === BASE || pathname.startsWith(BASE + '/'))) {
    pathname = pathname.slice(BASE.length) || '/';
  }

  if (pathname.startsWith('/api/')) {
    const name = pathname.slice('/api/'.length).replace(/\/+$/, '');

    // Before the credentials check: whether a route may be called at all does not
    // depend on how this box is configured, and a cross-site caller has no
    // business learning whether credentials are installed.
    if (MUTATING.has(name)) {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', 'Allow': 'POST' });
        return res.end(JSON.stringify({ error: 'method-not-allowed' }));
      }
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'forbidden-origin' });
    } else if (/^(auth|chat)\b/.test(name) && req.headers.origin) {
      // Read-only auth routes (auth/status, auth/device/poll). A same-origin GET
      // carries no Origin at all, so it cannot be demanded here; when a browser
      // does send one it has to match. Cross-origin *reading* is already stopped
      // by the responses carrying no CORS headers.
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'forbidden-origin' });
    }

    if (name !== 'config' && !HAS_CREDS) {
      return sendJson(res, 503, { error: 'no-credentials', message: 'Server has no Twitch credentials; running in demo mode.' });
    }
    const fn = api[name];
    if (!fn) return sendJson(res, 404, { error: 'unknown-endpoint' });
    try {
      const data = await fn(parsed.query || {});
      return sendJson(res, 200, data);
    } catch (e) {
      console.error('[ember] /api/' + name + ' error:', e.message); // detail stays server-side
      return sendJson(res, 502, { error: 'upstream-error', message: 'Twitch request failed.' });
    }
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end('method not allowed'); return; }
  serveStatic(req, res, pathname);
}

// ---- boot -----------------------------------------------------------------
function start() {
  const useHttps = CONFIG.httpsKey && CONFIG.httpsCert;
  let server;
  if (useHttps) {
    let key, cert;
    try { key = fs.readFileSync(CONFIG.httpsKey); cert = fs.readFileSync(CONFIG.httpsCert); }
    catch (e) { console.error('[ember] cannot read TLS key/cert:', e.message); process.exit(1); }
    server = https.createServer({ key, cert }, (req, res) => handle(req, res).catch(err => { console.error(err); res.writeHead(500); res.end('error'); }));
  } else {
    server = http.createServer((req, res) => handle(req, res).catch(err => { console.error(err); res.writeHead(500); res.end('error'); }));
  }
  server.listen(CONFIG.port, CONFIG.host, () => {
    const scheme = useHttps ? 'https' : 'http';
    console.log('\n  twitchtv  ' + (HAS_CREDS ? '(live Twitch)' : '(DEMO mode — no credentials)'));
    console.log('  ' + scheme + '://localhost:' + CONFIG.port + '   (this machine)');
    if (CONFIG.host !== '127.0.0.1' && CONFIG.host !== 'localhost' && CONFIG.host !== '::1') {
      const nets = require('os').networkInterfaces();
      for (const ifname in nets) for (const net of nets[ifname]) {
        if (net.family === 'IPv4' && !net.internal) console.log('  ' + scheme + '://' + net.address + ':' + CONFIG.port + '   (from your TV / LAN)');
      }
      console.log('\n  ⚠  Bound to ' + CONFIG.host + ', not loopback. EmberTV has no login of its own:');
      console.log('     anyone who can reach this port can post to chat as you and sign you out.');
      console.log('     Put an authenticating proxy in front of it, or set HOST=127.0.0.1.');
    }
    if (!HAS_CREDS) console.log('\n  Add TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET (env or config.json) for live streams. See README.');
    if (!useHttps && CONFIG.host !== '127.0.0.1' && CONFIG.host !== 'localhost') console.log('  Note: playing real streams from a *non-localhost* address requires HTTPS (see README → "Watch on a TV").');
    console.log('');
  });
}
start();
