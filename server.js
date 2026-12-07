// Mail inbox for every address on your domain. Node built-ins only. Listens on 127.0.0.1:8095 (Caddy proxies to it).
const http = require('node:http'), fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const DIR = __dirname, MAX = 30 * 1024 * 1024, DAY30 = 30 * 86400;
const MSGS = path.join(DIR, 'messages.jsonl'), BAK = path.join(DIR, 'messages.jsonl.bak-inbox');

// Read a private file; create it with make() (mode 600) if missing.
function priv(name, make) {
  const p = path.join(DIR, name);
  if (!fs.existsSync(p)) fs.writeFileSync(p, make(), { mode: 0o600 });
  fs.chmodSync(p, 0o600);
  return fs.readFileSync(p, 'utf8').trim();
}
const rnd = () => crypto.randomBytes(32).toString('hex');
const INGEST = priv('secret', rnd), PASSWORD = priv('password', rnd), APIKEY = priv('api-key', rnd);
const KEY = APIKEY + '|' + PASSWORD; // changing the password or key logs everyone out

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => { // constant-time compare of two strings
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const sign = v => crypto.createHmac('sha256', KEY).update(v).digest('hex');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = s => /^[0-9a-f]+$/.test(s);

function cookieOk(req) {
  const m = /(?:^|;\s*)s=(\d+)\.([0-9a-f]+)/.exec(req.headers.cookie || '');
  return !!m && +m[1] > Date.now() / 1000 && same(sign(m[1]), m[2]);
}
function authed(req) {
  const a = req.headers.authorization || '';
  return (a.startsWith('Bearer ') && same(a.slice(7).trim(), APIKEY)) || cookieOk(req);
}

// ponytail: reads the whole file per request; fine for personal mail, add an index if it gets huge.
function load() {
  if (!fs.existsSync(MSGS)) return [];
  const out = [];
  for (const l of fs.readFileSync(MSGS, 'utf8').split('\n')) { if (l) try { out.push(JSON.parse(l)); } catch {} }
  return out;
}
// Rewrite the whole store: write a temp file, then rename it over the old one. The first rewrite keeps a backup.
// Records without a starred flag get starred: false here.
function save(all) {
  if (!fs.existsSync(BAK) && fs.existsSync(MSGS)) { fs.copyFileSync(MSGS, BAK); fs.chmodSync(BAK, 0o600); }
  const tmp = MSGS + '.tmp';
  fs.writeFileSync(tmp, all.map(x => JSON.stringify({ ...x, starred: !!x.starred }) + '\n').join(''), { mode: 0o600 });
  fs.renameSync(tmp, MSGS);
}
// The messages a list page shows: one address, or every starred message. Newest first, up to 200.
const shown = (all, to, starred) => (starred ? all.filter(x => x.starred) : all.filter(x => x.to === to)).reverse().slice(0, 200);
function inboxes(all) {
  const m = new Map();
  for (const x of all) {
    const e = m.get(x.to) || { to: x.to, count: 0, last: '' };
    e.count++; if (x.received > e.last) e.last = x.received; m.set(x.to, e);
  }
  return [...m.values()].sort((a, b) => b.last.localeCompare(a.last));
}
const summary = ({ id, received, from, to, subject, date, raw_size, starred }) => ({ id, received, from, to, subject, date, raw_size, starred: !!starred });
// Everything a list row shows, ready to print, so the page script never parses mail itself. Used by the JSON API.
const card = m => { const s = sender(m); return { ...summary(m), name: s.name, addr: s.addr, title: subject(m), preview: preview(m), when: when(m.received), clips: attachmentsOf(m).length }; };

// Franken UI 2.1 wraps all its CSS in @layer, which browsers older than ~2022 ignore (the page then looks unstyled).
// For those browsers only, load Franken 2.0.0 (no @layer). The one inline script is allowed by hash, nothing else.
const FUI_OLD = 'https://cdn.jsdelivr.net/npm/franken-ui@2.0.0/dist';
const NO_LAYER_SCRIPT = `if(!window.CSSLayerBlockRule){document.write('<link rel="stylesheet" href="${FUI_OLD}/css/core.min.css"><link rel="stylesheet" href="${FUI_OLD}/css/utilities.min.css">')}`;
const NO_LAYER_HASH = `'sha256-${crypto.createHash('sha256').update(NO_LAYER_SCRIPT).digest('base64')}'`;
// Theme scripts. Inline scripts are allowed only by hash in the CSP. The first runs in <head>, before the page paints,
// so there is no flash of the wrong mode: it uses the saved choice, else the system setting.
const THEME_HEAD = "try{var t=localStorage.getItem('inbox-theme');if(t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches)document.documentElement.classList.add('dark')}catch(e){}";
// Every theme button flips the mode and saves the choice.
const THEME_TOGGLE = "document.querySelectorAll('.theme-btn').forEach(function(b){b.addEventListener('click',function(){var d=document.documentElement.classList.toggle('dark');try{localStorage.setItem('inbox-theme',d?'dark':'light')}catch(e){}})});";
const sriHash = s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;
const CSP = `default-src 'none'; script-src 'self' https://cdn.jsdelivr.net ${NO_LAYER_HASH} ${sriHash(THEME_HEAD)} ${sriHash(THEME_TOGGLE)}; style-src https://cdn.jsdelivr.net 'unsafe-inline'; font-src https://cdn.jsdelivr.net; img-src 'self' data:; frame-src 'self'; connect-src 'self'; form-action 'self'`;

function send(res, code, body, type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CSP, ...extra });
  res.end(body);
}
const json = (res, code, o) => send(res, code, JSON.stringify(o), 'application/json; charset=utf-8');
const redirect = (res, to) => send(res, 303, '', 'text/plain', { Location: to });

// Read a body, counting bytes, stop early past max.
function readBody(req, max, cb) {
  const chunks = []; let n = 0, done = false;
  req.on('data', c => {
    if (done) return;
    n += c.length;
    if (n > max) { done = true; chunks.length = 0; return cb('big'); }
    chunks.push(c);
  });
  req.on('end', () => { if (!done) { done = true; cb(null, Buffer.concat(chunks).toString('utf8')); } });
  req.on('error', () => { if (!done) { done = true; cb('err'); } });
}

function ingest(req, res) {
  if (!same(req.headers['x-ingest-secret'] || '', INGEST)) return json(res, 401, { error: 'unauthorized' });
  readBody(req, MAX, (err, body) => {
    if (err === 'big') { res.setHeader('Connection', 'close'); return json(res, 413, { error: 'too big' }); }
    if (err) return json(res, 400, { error: 'read error' });
    let j; try { j = JSON.parse(body); } catch { return json(res, 400, { error: 'bad json' }); }
    if (!j || typeof j !== 'object' || !j.to) return json(res, 400, { error: 'missing to' });
    const s = v => (v == null ? '' : String(v));
    const m = { id: crypto.randomBytes(8).toString('hex'), received: new Date().toISOString(),
      from: s(j.from), to: s(j.to).trim().toLowerCase(), subject: s(j.subject), date: s(j.date),
      text: s(j.text), html: s(j.html), raw_size: Number(j.raw_size) || 0, starred: false };
    fs.appendFileSync(MSGS, JSON.stringify(m) + '\n', { mode: 0o600 });
    json(res, 200, { ok: true, id: m.id });
  });
}

const fails = []; // login failure times; ponytail: global limit, not per address
function login(req, res) {
  readBody(req, 4096, (err, body) => {
    const now = Date.now();
    while (fails.length && now - fails[0] > 600000) fails.shift();
    if (fails.length >= 10) return send(res, 429, page('Login', loginForm('Too many tries. Wait a few minutes.')));
    const pw = new URLSearchParams(err ? '' : body).get('password') || '';
    if (!err && crypto.timingSafeEqual(sha(pw), sha(PASSWORD))) {
      const exp = String(Math.floor(now / 1000) + DAY30);
      return send(res, 303, '', 'text/plain', { Location: '/',
        'Set-Cookie': `s=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAY30}` });
    }
    fails.push(now);
    send(res, 401, page('Login', loginForm('Wrong password.')));
  });
}

const FUI = 'https://cdn.jsdelivr.net/npm/franken-ui@2.1.0/dist'; // Franken UI from its official CDN
const FONT = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5/index.css'; // Inter, a free font, from the same CDN
const CSS = `:root{--uk-global-font-family-sans:"Inter Variable",Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
--background:210 20% 98%;--card:0 0% 100%;--muted:220 14% 96%;--muted-foreground:220 9% 42%;--border:220 13% 91%;--input:220 13% 88%}
html.dark{color-scheme:dark;--background:225 6% 7%;--card:225 5% 10%;--muted:225 5% 16%;--muted-foreground:225 6% 62%;--border:225 4% 19%;--input:225 4% 27%;
--foreground:0 0% 93%;--card-foreground:0 0% 93%;--popover:225 5% 12%;--popover-foreground:0 0% 93%;--secondary:225 5% 16%;--secondary-foreground:0 0% 93%;--accent:225 5% 18%;--accent-foreground:0 0% 93%;--primary:217 91% 62%;--ring:217 91% 62%}
html{color-scheme:light}
body{margin:0;font-family:var(--uk-global-font-family-sans);-webkit-font-smoothing:antialiased;background:hsl(var(--background));color:hsl(var(--foreground))}
.menu-check{display:none}
.ico{width:18px;height:18px;flex:none}
.i-sun{display:none}
html.dark .i-sun{display:block}
html.dark .i-moon{display:none}
.center{position:relative;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;box-sizing:border-box}
.login-top{position:absolute;top:12px;right:12px}
.card-narrow{width:100%;max-width:380px;box-sizing:border-box}
.login-title{margin:14px 0 4px;font-size:22px;font-weight:650;letter-spacing:-.01em}
.login-label{display:block;margin-top:20px}
.logo{width:28px;height:28px;border-radius:8px;background:hsl(var(--primary));color:hsl(var(--primary-foreground));display:grid;place-items:center;flex:none}
.logo .ico{width:16px;height:16px}
.logo-lg{width:44px;height:44px;border-radius:12px;margin-bottom:10px}
.logo-lg .ico{width:22px;height:22px}
.actions{display:flex;flex-wrap:wrap;gap:8px}
.app{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);height:100vh;height:100dvh;overflow:hidden}
.topbar{grid-row:1;display:flex;align-items:center;gap:8px;padding:8px 12px;background:hsl(var(--card));border-bottom:1px solid hsl(var(--border))}
.topbar .title{flex:1;font-size:16px;font-weight:650}
.side{position:fixed;top:0;bottom:0;left:0;z-index:20;width:280px;max-width:85%;box-sizing:border-box;display:flex;flex-direction:column;padding:14px 12px;overflow:auto;background:hsl(var(--background));border-right:1px solid hsl(var(--border));transform:translateX(-105%);visibility:hidden;transition:transform .2s ease,visibility .2s}
#menu:checked~.app .side{transform:none;visibility:visible;box-shadow:0 0 40px rgb(0 0 0 / .25)}
.scrim{display:none;position:fixed;inset:0;z-index:15;background:rgb(0 0 0 / .4)}
#menu:checked~.scrim{display:block}
.theme-btn{display:inline-flex}
.side .theme-btn{display:none}
.brand{display:flex;align-items:center;gap:10px;padding:4px 6px 12px;font-size:17px;font-weight:700;letter-spacing:-.01em}
.brand .sp{flex:1}
.side-label{padding:18px 10px 6px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:hsl(var(--muted-foreground))}
.side .uk-nav{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
.side .uk-nav a{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;color:inherit;text-decoration:none;font-size:14px;min-width:0}
.side .uk-nav a:hover{background:hsl(var(--muted))}
.side .uk-nav li.uk-active a{background:hsl(var(--primary) / .12);color:hsl(var(--primary));font-weight:600}
.side .txt{flex:1;min-width:0;overflow-wrap:anywhere}
.logout{margin-top:auto;justify-content:flex-start}
.list-pane{grid-row:2;min-height:0;display:flex;flex-direction:column;background:hsl(var(--card))}
.reader-pane{grid-row:2;display:none;min-height:0;overflow:auto;background:hsl(var(--card))}
.app.is-open .list-pane{display:none}
.app.is-open .reader-pane{display:block}
.app.loading .list-pane,.app.loading .reader-pane{opacity:.5;transition:opacity .15s}
.flash{margin:12px 16px 0}
.pane-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:16px 16px 12px;border-bottom:1px solid hsl(var(--border))}
.pane-head h2{margin:0;font-size:18px;font-weight:650;letter-spacing:-.01em;min-width:0;overflow-wrap:anywhere}
.pane-head .uk-text-meta{flex:none;white-space:nowrap}
.list-form{flex:1;min-height:0;display:flex;flex-direction:column;margin:0}
.toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:10px 16px;border-bottom:1px solid hsl(var(--border))}
.check-all{display:flex;align-items:center;gap:8px;font-size:13px;color:hsl(var(--muted-foreground))}
.sel-bar{display:flex;gap:8px}
form:not(:has(input:checked)) .sel-bar{display:none}
.delete-all{margin-left:auto}
.msgs{margin:0;padding:0;overflow:auto;flex:1;min-height:0}
.mrow{position:relative;display:flex;align-items:flex-start;gap:8px;padding:12px 16px 12px 12px;border-bottom:1px solid hsl(var(--border))}
.mrow:hover{background:hsl(var(--muted))}
.mrow.current{background:hsl(var(--primary) / .1)}
.mrow.current::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:hsl(var(--primary))}
.mcol{display:flex;flex-direction:column;align-items:center;gap:4px;width:32px;flex:none}
.mlink{display:block;min-width:0;flex:1;color:inherit;text-decoration:none}
.row-top{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.sender{min-width:0;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.time{flex:none;font-size:12px;color:hsl(var(--muted-foreground));white-space:nowrap}
.subj{margin-top:2px;font-size:14px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.prev{margin-top:1px;font-size:13px;color:hsl(var(--muted-foreground));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.addr-line{margin-top:2px;font-size:12px;color:hsl(var(--muted-foreground));overflow-wrap:anywhere}
.star{color:hsl(var(--muted-foreground))}
.star.on{color:#f59e0b}
.empty{padding:48px 24px;text-align:center;font-size:14px;color:hsl(var(--muted-foreground))}
.empty-reader{height:100%;display:grid;place-items:center;text-align:center;font-size:15px;color:hsl(var(--muted-foreground))}
.empty-reader .ico{width:32px;height:32px;display:block;margin:0 auto 8px}
.reader-bar{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;padding:8px 12px;background:hsl(var(--card));border-bottom:1px solid hsl(var(--border))}
.reader-bar .sp{flex:1}
.reader-bar form{display:flex;margin:0}
.reader-back{display:inline-flex}
.reader-inner{max-width:760px;margin:0 auto;padding:20px 20px 56px;box-sizing:border-box}
.reader-inner h1{margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:650;letter-spacing:-.015em;overflow-wrap:anywhere}
.from{display:flex;align-items:flex-start;gap:12px;margin-bottom:22px;min-width:0}
.from-main{flex:1;min-width:0}
.fline{font-size:15px;line-height:1.4;overflow-wrap:anywhere}
.fline .fname{font-weight:600}
.fdate{flex:none;padding-top:2px;font-size:12px;color:hsl(var(--muted-foreground));white-space:nowrap}
.more-menu{inset:auto;top:52px;right:12px;margin:0;min-width:220px;padding:4px;border:1px solid hsl(var(--border));border-radius:10px;background:hsl(var(--popover));color:hsl(var(--popover-foreground));box-shadow:0 12px 32px rgb(0 0 0 / .18)}
.more-item{display:block;padding:8px 12px;border-radius:6px;font-size:14px;color:inherit;text-decoration:none;white-space:nowrap}
.more-item:hover{background:hsl(var(--muted))}
.from>div{min-width:0}
.avatar{width:40px;height:40px;color:#fff;font-size:16px;font-weight:600;flex:none}
.fname{font-size:15px;font-weight:600;overflow-wrap:anywhere}
.fmeta{font-size:13px;color:hsl(var(--muted-foreground));overflow-wrap:anywhere}
.body{max-width:68ch;white-space:pre-wrap;overflow-wrap:anywhere;font-size:16px;line-height:1.7}
.mail-frame{display:block;width:100%;height:360px;border:1px solid hsl(var(--border));border-radius:10px;background:#fff;color-scheme:light}
.img-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 14px;padding:10px 12px;border-radius:8px;background:hsl(var(--muted));font-size:13px;color:hsl(var(--muted-foreground))}
.atts{margin-top:28px;padding-top:16px;border-top:1px solid hsl(var(--border))}
.atts-head{display:flex;align-items:center;gap:6px;margin-bottom:12px;font-size:13px;font-weight:600;color:hsl(var(--muted-foreground))}
.att-list{display:flex;flex-wrap:wrap;align-items:flex-start;gap:10px}
.att{display:flex;align-items:center;gap:10px;max-width:100%;min-width:0;padding:8px 14px 8px 8px;border:1px solid hsl(var(--border));border-radius:10px;color:inherit;text-decoration:none}
.att:hover{background:hsl(var(--muted))}
.att-ico{position:relative;display:grid;place-items:center;width:36px;height:40px;flex:none;border-radius:6px;background:hsl(var(--muted));color:hsl(var(--muted-foreground))}
.att-ico .ico{width:20px;height:20px}
.att-ext{position:absolute;left:0;right:0;bottom:3px;text-align:center;font-size:9px;font-weight:700;letter-spacing:.03em;line-height:1}
.att-txt{display:flex;flex-direction:column;min-width:0}
.att-name{max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:600}
.att-size{font-size:12px;color:hsl(var(--muted-foreground))}
.att-img{flex-direction:column;align-items:stretch;gap:4px;width:200px;padding:6px}
.att-img .att-name{max-width:none;padding:0 4px}
.att-img .att-size{padding:0 4px 2px}
.att-thumb{display:grid;place-items:center;height:120px;overflow:hidden;border-radius:6px;background:hsl(var(--muted))}
.att-thumb img{width:100%;height:100%;object-fit:cover}
.row-right{display:flex;align-items:center;gap:6px;flex:none}
.clip{display:inline-flex;align-items:center;gap:2px;font-size:12px;color:hsl(var(--muted-foreground))}
.clip .ico{width:14px;height:14px}
@media (min-width:1024px){
.app{grid-template-columns:248px minmax(300px,380px) minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.topbar,.scrim,.close-btn,.reader-back{display:none}
.side{position:static;transform:none;visibility:visible;width:auto;max-width:none;box-shadow:none;grid-column:1;grid-row:1;min-height:0}
.side .theme-btn{display:inline-flex}
.list-pane{grid-column:2;grid-row:1;border-right:1px solid hsl(var(--border))}
.reader-pane{display:block;grid-column:3;grid-row:1}
.app.is-open .list-pane{display:flex}
.reader-inner{padding:32px 40px 64px}
}`;
const page = (title, body) => `<!doctype html><html lang="en" class="uk-theme-blue"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${esc(title)}</title>
<script>${THEME_HEAD}</script>
<link rel="stylesheet" href="${FONT}">
<link rel="stylesheet" href="${FUI}/css/core.min.css"><link rel="stylesheet" href="${FUI}/css/utilities.min.css">
<script>${NO_LAYER_SCRIPT}</script>
<style>${CSS}</style><script defer src="${FUI}/js/core.iife.js"></script></head>
<body class="bg-background text-foreground">${body}<script>${THEME_TOGGLE}</script><script defer src="/app.js"></script></body></html>`;
const loginForm = msg => `<main class="center"><div class="login-top">${THEME_BTN}</div>
<form class="uk-card uk-card-default uk-card-body card-narrow" method="post" action="/login">
<span class="logo logo-lg">${I.mail}</span>
<h1 class="login-title">Sign in to Inbox</h1><p class="uk-text-meta m-0">Enter your password to read your mail.</p>
${msg ? `<div class="uk-alert uk-alert-destructive mt-4" role="alert"><p class="m-0">${esc(msg)}</p></div>` : ''}
<label class="uk-form-label login-label" for="p">Password</label>
<input class="uk-input w-full mt-2" id="p" type="password" name="password" autocomplete="current-password" autofocus required>
<button class="uk-btn uk-btn-primary w-full mt-4" type="submit">Log in</button></form></main>`;

// ---- Changing mail: star, delete selected, delete all for one address.
// JSON API (login cookie or API key). Each one returns JSON errors for bad input.
function jsonBody(req, res, cb) {
  readBody(req, 64 * 1024, (err, body) => {
    if (err) return json(res, err === 'big' ? 413 : 400, { error: err === 'big' ? 'too big' : 'read error' });
    let j; try { j = JSON.parse(body); } catch { return json(res, 400, { error: 'bad json' }); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return json(res, 400, { error: 'body must be an object' });
    cb(j);
  });
}
const API_POST = {
  '/api/star': (req, res) => jsonBody(req, res, j => {
    const id = String(j.id || '');
    if (!hex(id) || typeof j.starred !== 'boolean') return json(res, 400, { error: 'need id and starred (true or false)' });
    const all = load(), m = all.find(x => x.id === id);
    if (!m) return json(res, 404, { error: 'not found' });
    m.starred = j.starred; save(all);
    json(res, 200, { ok: true, id, starred: m.starred });
  }),
  '/api/delete': (req, res) => jsonBody(req, res, j => {
    const ids = Array.isArray(j.ids) ? j.ids.map(String) : [];
    if (!ids.length || ids.length > 1000 || !ids.every(hex)) return json(res, 400, { error: 'need ids: a list of message ids (1 to 1000)' });
    const all = load(), gone = new Set(ids), keep = all.filter(x => !gone.has(x.id)), deleted = all.length - keep.length;
    if (deleted) save(keep);
    json(res, 200, { ok: true, deleted }); // ids that were not found are simply not counted
  }),
  '/api/delete-all': (req, res) => jsonBody(req, res, j => {
    const to = String(j.to || '').trim().toLowerCase();
    if (!to) return json(res, 400, { error: 'need to: the address' });
    const all = load(), keep = all.filter(x => x.to !== to), deleted = all.length - keep.length;
    if (deleted) save(keep);
    json(res, 200, { ok: true, to, deleted });
  }),
};

// Page forms (login cookie, plain HTML forms, no script). Each ends in a redirect back to the list.
function formBody(req, res, cb) {
  readBody(req, 64 * 1024, (err, body) => {
    if (err) return send(res, 400, page('Error', '<main class="p-4"><p>Could not read the form. <a href="/">Back</a></p></main>'));
    cb(new URLSearchParams(body));
  });
}
// Where to go after an action: only a list or message page on this site. Adds a short message if given.
function backTo(b, msg) {
  let u = typeof b === 'string' && b.startsWith('/?') && !b.includes('\\') ? b : '/';
  if (msg) u += (u.includes('?') ? '&' : '?') + 'msg=' + encodeURIComponent(msg);
  return u;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function pageStar(req, res) {
  formBody(req, res, f => {
    const id = f.get('id') || '', all = load(), m = hex(id) ? all.find(x => x.id === id) : null;
    if (m) { m.starred = !m.starred; save(all); }
    redirect(res, backTo(f.get('back'), m ? '' : 'No such message.'));
  });
}
// Step 2 of every delete: a confirm card. Nothing is deleted here.
function pageConfirm(req, res) {
  formBody(req, res, f => {
    const all = load(), back = f.get('back') || '', to = (f.get('to') || '').toLowerCase(), starred = f.get('starred') === '1';
    const hidden = (name, v) => `<input type="hidden" name="${name}" value="${esc(v)}">`;
    let question, action, fields;
    if (f.get('op') === 'all') {
      const n = all.filter(x => x.to === to).length;
      if (!to || !n) return redirect(res, backTo(back, 'No messages for that address.'));
      question = `Delete all ${plural(n, 'message')} for ${to}?`;
      action = '/delete-all'; fields = hidden('to', to);
    } else {
      let ids = f.getAll('ids').filter(hex);
      if (f.get('all') === '1') ids = [...ids, ...shown(all, to, starred).map(x => x.id)];
      const present = new Set(all.map(x => x.id));
      ids = [...new Set(ids)].filter(i => present.has(i));
      if (!ids.length) return redirect(res, backTo(back, 'Nothing selected.'));
      question = `Delete ${plural(ids.length, 'selected message')}?`;
      action = '/delete'; fields = ids.map(i => hidden('ids', i)).join('');
    }
    send(res, 200, page('Confirm delete', `<main class="center"><form class="uk-card uk-card-default uk-card-body card-narrow" method="post" action="${action}">
<h1 class="login-title">Are you sure?</h1><p class="m-0 mt-4">${esc(question)}</p><p class="uk-text-meta m-0 mt-2">This cannot be undone.</p>
${fields}${hidden('back', back)}
<div class="actions mt-6"><button class="uk-btn uk-btn-destructive" type="submit">Yes, delete</button>
<a class="uk-btn uk-btn-secondary" href="${esc(backTo(back))}">Cancel</a></div></form></main>`));
  });
}
function pageDelete(req, res) {
  formBody(req, res, f => {
    const ids = new Set(f.getAll('ids').filter(hex)), all = load(), keep = all.filter(x => !ids.has(x.id)), n = all.length - keep.length;
    if (n) save(keep);
    redirect(res, backTo(f.get('back'), n ? `Deleted ${plural(n, 'message')}.` : 'Nothing was deleted.'));
  });
}
function pageDeleteAll(req, res) {
  formBody(req, res, f => {
    const to = (f.get('to') || '').toLowerCase(), all = load(), keep = all.filter(x => x.to !== to), n = all.length - keep.length;
    if (!to) return redirect(res, backTo(f.get('back'), 'Missing address.'));
    if (n) save(keep);
    redirect(res, backTo(f.get('back'), `Deleted ${plural(n, 'message')} for ${to}.`));
  });
}
const PAGE_POST = { '/star': pageStar, '/confirm': pageConfirm, '/delete': pageDelete, '/delete-all': pageDeleteAll };

// ---- Reading stored mail. Each record's `text` is the raw email source the Cloudflare Worker sent: headers, a blank line, the body.
// parsed() reads it once per message and keeps the result in memory, so the list and the reader never parse a mail twice.
const TZ = 'Asia/Dubai'; // the owner's time, UTC+4
const THUMB = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']; // shown as a picture; the only images sent inline
const SAFE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|audio\/|video\/)/; // other types download as plain files
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/pdf': '.pdf' };
const unfold = s => s.replace(/\r?\n[ \t]+/g, ' ');
const sizeText = n => (n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

function decodeBytes(cs, buf) { // bytes in a charset -> text; an unknown charset reads as UTF-8
  try { return new TextDecoder(cs || 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}
// RFC 2047 words (=?UTF-8?B?...?=, =?ISO-8859-1?Q?...?=) in names and subjects.
// Words that touch are decoded together, so a character split across two words comes out right.
const EW = /(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)/;
function words(s) {
  const parts = unfold(String(s || '')).split(EW);
  let out = '', run = null; // run: the bytes of the encoded words in a row, and their charset
  const flush = () => { if (run) out += decodeBytes(run.cs, Buffer.concat(run.bytes)); run = null; };
  parts.forEach((p, i) => {
    if (i % 2) { // an encoded word (the odd pieces of the split)
      const [, cs, e, t] = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/.exec(p), charset = cs.split('*')[0].toLowerCase();
      const bytes = e.toLowerCase() === 'b' ? Buffer.from(t, 'base64')
        : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      if (run && run.cs !== charset) flush();
      if (!run) run = { cs: charset, bytes: [] };
      run.bytes.push(bytes);
    } else if (run && /^\s*$/.test(p) && i + 1 < parts.length) return; // a space between two encoded words is not shown
    else { flush(); out += p; }
  });
  flush();
  return out.trim();
}
// "a/b; name=value; name*=utf-8''..." -> { type: 'a/b', p: { name: 'value' } }. Quoted values and RFC 2231 (name*=, name*0*=) are decoded.
function params(v = '') {
  const type = v.split(';')[0].trim().toLowerCase(), p = Object.create(null), cont = Object.create(null);
  const re = /;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;
  let m;
  while ((m = re.exec(v))) {
    const k = m[1].toLowerCase(), c = /^(.+?)\*(\d*)\*?$/.exec(k);
    let val = m[2].trim();
    if (val[0] === '"') val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    if (c) (cont[c[1]] = cont[c[1]] || []).push({ i: +(c[2] || 0), enc: k.endsWith('*'), v: val });
    else p[k] = val;
  }
  for (const [k, segs] of Object.entries(cont)) {
    segs.sort((a, b) => a.i - b.i);
    let cs = 'utf-8';
    const bytes = segs.map((s, j) => {
      if (!s.enc) return Buffer.from(s.v, 'utf8');
      let x = s.v;
      if (j === 0) { const q = /^([^']*)'[^']*'(.*)$/.exec(x); if (q) { cs = q[1] || cs; x = q[2]; } }
      return Buffer.from(x.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    });
    p[k] = decodeBytes(cs, Buffer.concat(bytes));
  }
  return { type, p };
}
// Header block -> { name: value }. Names are lower-case; the first value wins (Received repeats).
function headers(block) {
  const h = Object.create(null);
  for (const l of unfold(block).split(/\r?\n/)) {
    const i = l.indexOf(':');
    if (i > 0) { const k = l.slice(0, i).trim().toLowerCase(); if (!(k in h)) h[k] = l.slice(i + 1).trim(); }
  }
  return h;
}
// Split one entity into its header block and body. Text with no header block is all body.
function splitHead(src) {
  if (/^\r?\n/.test(src)) return { head: '', body: src.replace(/^\r?\n/, '') };
  const m = /\r?\n\r?\n/.exec(src), head = m ? src.slice(0, m.index) : src;
  if (!unfold(head).split(/\r?\n/).every(l => /^[A-Za-z0-9-]+:/.test(l))) return { head: '', body: src };
  return { head, body: m ? src.slice(m.index + m[0].length) : '' };
}
// The parts of a multipart body, cut at its boundary lines. Each part comes back as raw text.
function splitParts(body, boundary) {
  const re = new RegExp('(?:^|\\r?\\n)--' + boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(--)?[ \\t]*(?=\\r?\\n|$)', 'g');
  const out = []; let last = null, m;
  while ((m = re.exec(body))) {
    if (last !== null) out.push(body.slice(last, m.index).replace(/^\r?\n/, ''));
    if (m[1]) return out; // the closing --boundary-- line
    last = m.index + m[0].length;
  }
  return out;
}
// Undo Content-Transfer-Encoding: base64 or quoted-printable. Anything else is the bytes as they are.
function decodeTE(raw, enc) {
  enc = String(enc || '').trim().toLowerCase();
  if (enc === 'base64') return Buffer.from(raw.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (enc === 'quoted-printable') {
    const src = Buffer.from(raw, 'utf8'), out = Buffer.alloc(src.length);
    let n = 0;
    for (let i = 0; i < src.length; i++) {
      if (src[i] !== 0x3d) { out[n++] = src[i]; continue; } // not '='
      if (src[i + 1] === 0x0d && src[i + 2] === 0x0a) { i += 2; continue; } // soft line break
      if (src[i + 1] === 0x0a) { i += 1; continue; }
      const h = src.toString('latin1', i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(h)) { out[n++] = parseInt(h, 16); i += 2; } else out[n++] = src[i];
    }
    return out.subarray(0, n);
  }
  return Buffer.from(raw, 'utf8');
}
// One MIME entity: the whole message or one part. Multipart entities hold `parts`; the rest hold `body`, still encoded.
function entity(src, depth = 0) {
  const { head, body } = splitHead(src), h = headers(head);
  const ct = params(h['content-type']), cd = params(h['content-disposition']);
  const e = { h, type: ct.type || 'text/plain', ct: ct.p, disp: cd.type, cdp: cd.p, enc: h['content-transfer-encoding'] || '', body };
  if (e.type.startsWith('multipart/') && ct.p.boundary && depth < 12) e.parts = splitParts(body, ct.p.boundary).map(s => entity(s, depth + 1));
  return e;
}
const leaves = (e, out = []) => { if (e.parts) e.parts.forEach(p => leaves(p, out)); else out.push(e); return out; };
const fileName = e => words(e.cdp.filename || e.ct.name || '');
// A body part is text that is not a file: the text or HTML the mail shows.
const isBody = e => !e.parts && (e.type === 'text/plain' || e.type === 'text/html') && e.disp !== 'attachment' && !fileName(e);
// Size in bytes. Base64 is counted without decoding (exact); other encodings are decoded to count.
const sizeOf = e => {
  if (String(e.enc).trim().toLowerCase() !== 'base64') return decodeTE(e.body, e.enc).length;
  const s = e.body.replace(/[^A-Za-z0-9+/=]/g, '');
  return Math.floor(s.length / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
};
// The whole mail: its headers, the text and HTML bodies, and every other part as an attachment (n = its place in the list).
// An attachment's bytes stay encoded (raw + enc) until someone downloads it.
function parseMessage(raw) {
  const root = entity(raw), all = leaves(root), out = { h: root.h, text: '', html: '', atts: [], remote: false };
  for (const e of all) {
    if (!isBody(e)) continue;
    const t = decodeBytes(e.ct.charset, decodeTE(e.body, e.enc));
    if (e.type === 'text/plain' && !out.text) out.text = t;
    if (e.type === 'text/html' && !out.html) out.html = t;
  }
  const cids = new Set([...out.html.matchAll(/\bcid:([^"'\s>)]+)/gi)].map(x => x[1]));
  out.remote = /<img[^>]+\bsrc\s*=\s*["']?https?:/i.test(out.html) || /url\(\s*["']?https?:/i.test(out.html);
  out.atts = all.filter(e => !isBody(e)).map((e, n) => {
    const cid = (e.h['content-id'] || '').replace(/^\s*<|>\s*$/g, '');
    const name = fileName(e) || (cid ? 'image' : 'attachment') + (EXT[e.type] || '');
    // an inline picture the HTML already shows is kept (its route still works) but not listed again
    return { n, name, type: e.type, size: sizeOf(e), raw: e.body, enc: e.enc, image: THUMB.includes(e.type), cid, hidden: !!cid && e.disp !== 'attachment' && cids.has(cid) };
  });
  return out;
}
const cache = new Map(); // message id -> parsed mail. ponytail: never evicted; fine for one person's inbox
function parsed(m) {
  if (!cache.has(m.id)) {
    let p;
    try { p = parseMessage(m.text || ''); } catch (e) { console.error(e); p = { h: {}, text: m.text || '', html: '', atts: [], remote: false }; }
    cache.set(m.id, p);
  }
  return cache.get(m.id);
}
const htmlText = h => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
// The readable body: the text part, or the HTML part with its tags removed.
function readable(m) {
  const p = parsed(m), t = p.text || htmlText(p.html);
  return t.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const subject = m => words(m.subject);
const preview = m => readable(m).replace(/\s+/g, ' ').slice(0, 140);
function sender(m) { // { name, addr } from the From header, else the stored address
  const f = words(parsed(m).h.from || m.from || ''), r = /^"?(.*?)"?\s*<([^>]+)>$/.exec(f);
  return r ? { name: r[1].trim(), addr: r[2] } : { name: '', addr: f };
}
// The attachments a reader shows: every part that is not the mail body, minus pictures the HTML already shows.
function attachmentsOf(m) {
  return parsed(m).atts.filter(a => !a.hidden).map(a => ({ n: a.n, name: a.name, type: a.type, size: a.size, sizeText: sizeText(a.size), image: a.image,
    ext: (/\.([A-Za-z0-9]{1,5})$/.exec(a.name) || [, ''])[1].toUpperCase(), url: `/api/message/${m.id}/attachment/${a.n}`,
    thumb: a.image ? `/api/message/${m.id}/attachment/${a.n}?inline=1` : '' }));
}
// Dates. The list shows 19:05 for today, "Dec 7" otherwise. The reader shows "Dec 7, 19:05"; the full date is the hover text.
const dayKey = (t, o) => t.toLocaleDateString('en-GB', { timeZone: TZ, ...o });
const when = d => {
  const t = new Date(d); if (isNaN(t)) return '';
  const now = new Date(), full3 = { day: 'numeric', month: 'numeric', year: 'numeric' };
  if (dayKey(t, full3) === dayKey(now, full3)) return t.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const older = dayKey(t, { year: 'numeric' }) !== dayKey(now, { year: 'numeric' });
  return t.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: older ? 'numeric' : undefined });
};
const stamp = d => { const t = new Date(d); return isNaN(t) ? '' : t.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }) + ', ' + t.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }); };
const full = d => { const t = new Date(d); return isNaN(t) ? '' : t.toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }); };
// The time the mail was sent (its Date header), else when it arrived.
const sentAt = m => (isNaN(new Date(m.date)) ? m.received : m.date);
// Icons: plain SVG drawn in the current text colour, so nothing extra is loaded.
const ico = (d, cls = '', fill = 'none') => `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const STAR = 'M12 2.8l2.8 5.7 6.3.9-4.6 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2-4.6-4.4 6.3-.9z';
const I = {
  mail: ico('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'),
  menu: ico('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  x: ico('<path d="M18 6 6 18M6 6l12 12"/>'),
  back: ico('<path d="M19 12H5M12 19l-7-7 7-7"/>'),
  trash: ico('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>'),
  out: ico('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>'),
  sun: ico('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', 'i-sun'),
  moon: ico('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', 'i-moon'),
  clip: ico('<path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'),
  file: ico('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>'),
  more: ico('<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>'),
};
const starIco = on => ico(`<path d="${STAR}"/>`, '', on ? 'currentColor' : 'none');
const THEME_BTN = `<button type="button" class="uk-btn uk-btn-ghost uk-btn-icon theme-btn" aria-label="Switch light or dark mode" title="Switch light or dark mode">${I.sun}${I.moon}</button>`;
// A star toggle. Inside a form it posts to /star with the message id; the form's `back` says where to return.
const starButton = m => `<button class="uk-btn uk-btn-ghost uk-btn-icon uk-btn-sm star${m.starred ? ' on' : ''}" type="submit" name="id" value="${m.id}" formaction="/star" aria-label="${m.starred ? 'Unstar' : 'Star'} message" title="${m.starred ? 'Unstar' : 'Star'}">${starIco(!!m.starred)}</button>`;
// A steady colour per sender, so each person keeps their colour.
const avatarBg = s => `hsl(${[...s].reduce((h, c) => h + c.charCodeAt(0), 0) % 360} 60% 42%)`;

// Markup for the reader's pieces. app.js builds the same markup when it moves between messages.
const attachHtml = list => !list.length ? '' : `<div class="atts"><div class="atts-head">${I.clip}<span>${esc(plural(list.length, 'attachment'))}</span></div><div class="att-list">` +
  list.map(a => a.image
    ? `<a class="att att-img" href="${esc(a.url)}" download title="${esc(a.name)}"><span class="att-thumb"><img src="${esc(a.thumb)}" alt="" loading="lazy"></span><span class="att-name">${esc(a.name)}</span><span class="att-size">${esc(a.sizeText)}</span></a>`
    : `<a class="att" href="${esc(a.url)}" download title="${esc(a.name)}"><span class="att-ico">${I.file}${a.ext ? `<span class="att-ext">${esc(a.ext)}</span>` : ''}</span><span class="att-txt"><span class="att-name">${esc(a.name)}</span><span class="att-size">${esc(a.sizeText)}</span></span></a>`).join('') + '</div></div>';
const clipBadge = m => { const n = attachmentsOf(m).length; return n ? `<span class="clip" title="${esc(plural(n, 'attachment'))}">${I.clip}<span>${n}</span></span>` : ''; };
// The three-dot menu. Popover API: opens with no script; the links are plain links.
const moreMenu = m => `<button class="uk-btn uk-btn-ghost uk-btn-icon uk-btn-sm more-btn" type="button" popovertarget="more-menu" aria-label="More options" title="More options">${I.more}</button>
<div id="more-menu" popover class="more-menu"><a class="more-item" href="/api/message/${m.id}/original" target="_blank" rel="noopener">Show original</a><a class="more-item" href="/api/message/${m.id}/eml" download>Download message (.eml)</a></div>`;

function view(req, res, url) {
  const all = load(), ib = inboxes(all), id = url.searchParams.get('id'), starredMode = url.searchParams.get('starred') === '1', images = url.searchParams.get('images') === '1';
  let to = (url.searchParams.get('to') || '').toLowerCase();
  const open = id ? all.find(x => x.id === id) : null;
  if (open) to = open.to; // an open message keeps its address highlighted
  else if (!to && !starredMode && ib.length) to = ib[0].to; // open the newest address by default
  if (id && !open) return send(res, 404, page('Not found', `<main class="center"><div class="uk-card uk-card-default uk-card-body card-narrow"><p class="m-0">No such message.</p><a class="uk-btn uk-btn-secondary mt-4" href="/">Back to inbox</a></div></main>`));
  const starCount = all.filter(x => x.starred).length;
  const flash = url.searchParams.get('msg');
  const alert = flash ? `<div class="uk-alert flash" role="status"><p class="m-0">${esc(flash)}</p></div>` : '';
  // The flash shows in the reader when a message is open, else in the list.
  const alertList = open ? '' : alert, alertReader = open ? alert : '';

  const side = `<aside class="side">
<div class="brand"><span class="logo">${I.mail}</span><span>Inbox</span><span class="sp"></span>${THEME_BTN}<label for="menu" class="uk-btn uk-btn-ghost uk-btn-icon close-btn" aria-label="Close menu">${I.x}</label></div>
<div class="side-nav"><ul class="uk-nav uk-nav-default"><li${starredMode ? ' class="uk-active"' : ''}><a href="/?starred=1"${starredMode ? ' aria-current="page"' : ''}>${starIco(true)}<span class="txt">Starred</span><span class="uk-badge uk-badge-secondary">${starCount}</span></a></li></ul>
<div class="side-label">Addresses</div>` +
    (ib.length ? `<ul class="uk-nav uk-nav-default">` + ib.map(i => {
      const cur = !starredMode && i.to === to;
      return `<li${cur ? ' class="uk-active"' : ''}><a href="/?to=${encodeURIComponent(i.to)}"${cur ? ' aria-current="page"' : ''}><span class="txt">${esc(i.to)}</span><span class="uk-badge uk-badge-secondary">${i.count}</span></a></li>`;
    }).join('') + `</ul>` : '<p class="uk-text-meta m-0">No addresses yet.</p>') +
    `</div><a class="uk-btn uk-btn-ghost logout" href="/logout">${I.out}<span>Log out</span></a></aside>`;

  let listPane, readerPane = `<div class="empty-reader"><div>${I.mail}<p class="m-0">Select a message to read.</p></div></div>`;
  if (to || starredMode) {
    const items = shown(all, to, starredMode), back = starredMode ? '/?starred=1' : `/?to=${encodeURIComponent(to)}`;
    const scope = starredMode ? '<input type="hidden" name="starred" value="1">' : `<input type="hidden" name="to" value="${esc(to)}">`;
    const head = `<div class="pane-head"><h2>${esc(starredMode ? 'Starred' : to)}</h2><span class="uk-text-meta">${plural(items.length, 'message')}</span></div>`;
    listPane = head + alertList + (items.length ? `<form method="post" action="/confirm" class="list-form"><input type="hidden" name="back" value="${esc(back)}">${scope}
<div class="toolbar">
<label class="check-all"><input class="uk-checkbox" type="checkbox" name="all" value="1"><span>Select all</span></label>
<div class="sel-bar"><button class="uk-btn uk-btn-destructive uk-btn-sm" type="submit" name="op" value="delete" formaction="/confirm">Delete selected</button></div>
${starredMode ? '' : `<button class="uk-btn uk-btn-secondary uk-btn-sm delete-all" type="submit" name="op" value="all" formaction="/confirm">Delete all</button>`}
</div>
<ul class="uk-list msgs">` + items.map(m => {
      const s = sender(m), cur = !!open && open.id === m.id;
      return `<li class="mrow${cur ? ' current' : ''}"><div class="mcol"><input class="uk-checkbox" type="checkbox" name="ids" value="${m.id}" aria-label="Select message">${starButton(m)}</div>` +
        `<a class="mlink" href="/?id=${m.id}${starredMode ? '&starred=1' : ''}"${cur ? ' aria-current="true"' : ''}><div class="row-top"><span class="sender">${esc(s.name || s.addr)}</span><span class="row-right">${clipBadge(m)}<time class="time">${esc(when(m.received))}</time></span></div>` +
        `<div class="subj">${esc(subject(m) || '(no subject)')}</div><div class="prev">${esc(preview(m))}</div>` +
        (starredMode ? `<div class="addr-line">${esc(m.to)}</div>` : '') + `</a></li>`;
    }).join('') + `</ul></form>`
      : `<div class="empty">${starredMode ? 'No starred messages yet. Press the star on a message to add it here.' : `No messages for ${esc(to)} yet.`}</div>`);
  } else {
    listPane = `<div class="pane-head"><h2>Inbox</h2></div>` + alertList + `<div class="empty">No addresses yet. Mail sent to your addresses will show up here.</div>`;
  }

  if (open) {
    const s = sender(open), name = s.name || s.addr, p = parsed(open), back = starredMode ? '/?starred=1' : `/?to=${encodeURIComponent(open.to)}`, here = `/?id=${open.id}${starredMode ? '&starred=1' : ''}`;
    const frame = p.html ? `<iframe class="mail-frame" title="Message" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin" referrerpolicy="no-referrer" src="/api/message/${open.id}/html${images ? '?images=1' : ''}"></iframe>`
      : `<div class="body">${esc(readable(open) || '(empty message)')}</div>`;
    const imgBar = p.html && p.remote && !images ? `<div class="img-bar"><span>Images are hidden to protect your privacy.</span><a class="uk-btn uk-btn-secondary uk-btn-sm" href="${esc(here)}&images=1">Show images</a></div>` : '';
    readerPane = `<article class="reader"><div class="reader-bar">
<a class="uk-btn uk-btn-ghost uk-btn-sm reader-back" href="${back}">${I.back}<span>Back</span></a><span class="sp"></span>
<form method="post" action="/star"><input type="hidden" name="back" value="${esc(here)}">${starButton(open)}</form>
<form method="post" action="/confirm"><input type="hidden" name="op" value="delete"><input type="hidden" name="ids" value="${open.id}"><input type="hidden" name="back" value="${esc(back)}">
<button class="uk-btn uk-btn-ghost uk-btn-icon uk-btn-sm" type="submit" aria-label="Delete message" title="Delete message">${I.trash}</button></form>
${moreMenu(open)}</div>
<div class="reader-inner">${alertReader}
<h1>${esc(subject(open) || '(no subject)')}</h1>
<div class="from"><span class="uk-avatar uk-avatar-rounded avatar" style="background:${avatarBg(name)}">${esc(name.trim().charAt(0).toUpperCase() || '?')}</span>
<div class="from-main"><div class="fline">${s.name ? `<span class="fname">${esc(s.name)}</span> <span class="fmeta">&lt;${esc(s.addr)}&gt;</span>` : `<span class="fname">${esc(s.addr)}</span>`}</div><div class="fmeta">to ${esc(open.to)}</div></div>
<time class="fdate" title="${esc(full(sentAt(open)))}">${esc(stamp(sentAt(open)))}</time></div>
${imgBar}${frame}${attachHtml(attachmentsOf(open))}
</div></article>`;
  }

  send(res, 200, page('Inbox', `<input id="menu" class="menu-check" type="checkbox"><label for="menu" class="scrim"></label>
<div class="app${open ? ' is-open' : ''}">
<div class="topbar"><label for="menu" class="uk-btn uk-btn-ghost uk-btn-icon" aria-label="Open menu">${I.menu}</label><span class="title">Inbox</span>${THEME_BTN}</div>
${side}<section class="list-pane">${listPane}</section><section class="reader-pane">${readerPane}</section></div>`));
}
// ---- Mail files for the reader: the HTML frame, one attachment, the original source and the .eml file.
// The caller has checked the login. File names from mail go through disposition(), so a name cannot add a header or a path.
function disposition(kind, name) {
  const n = String(name).replace(/[\x00-\x1f\x7f\\/]/g, '_').trim().slice(0, 200) || 'file';
  const ascii = n.replace(/[^\x20-\x7e]|["';]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(n).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
}
// The mail's HTML, cleaned for the sandboxed frame: no scripts, frames, forms or on* handlers; cid: pictures point at their attachment.
function mailDoc(p, id) {
  const h = p.html
    .replace(/<script[\s\S]*?<\/script\s*>|<script[^>]*>/gi, '')
    .replace(/<\/?(iframe|object|embed|frame|frameset|applet|base|link|meta|form|input|button|textarea|select)\b[^>]*>/gi, '')
    .replace(/\s(on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(\b(?:href|src|action|formaction|xlink:href)\s*=\s*["']?\s*)javascript:/gi, '$1blocked:')
    .replace(/(\bsrc\s*=\s*["']?)cid:([^"'\s>]+)/gi, (_, pre, c) => {
      const a = p.atts.find(x => x.cid === c);
      return pre + (a ? `/api/message/${id}/attachment/${a.n}?inline=1` : 'about:blank');
    });
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank">
<style>html{background:#fff}body{margin:0;padding:16px;font:15px/1.5 system-ui,-apple-system,sans-serif;color:#111;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style></head><body>${h}</body></html>`;
}
function mailFile(res, url, id, what, n) {
  const m = load().find(x => x.id === id);
  if (!m) return json(res, 404, { error: 'not found' });
  if (what === 'original') return send(res, 200, m.text, 'text/plain; charset=utf-8');
  if (what === 'eml') return send(res, 200, m.text, 'message/rfc822', { 'Content-Disposition': disposition('attachment', (words(m.subject) || 'message') + '.eml') });
  const p = parsed(m);
  if (what === 'html') {
    if (!p.html) return json(res, 404, { error: 'no html part' });
    const images = url.searchParams.get('images') === '1'; // remote pictures only when the reader asks for them
    return send(res, 200, mailDoc(p, id), 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; img-src 'self' data:${images ? ' https: http:' : ''}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'` });
  }
  const a = p.atts[n];
  if (!a) return json(res, 404, { error: 'no such attachment' });
  const inline = a.image && url.searchParams.get('inline') === '1';
  const type = SAFE.test(a.type) ? a.type : 'application/octet-stream'; // anything else is sent as bytes, never as a page
  send(res, 200, decodeTE(a.raw, a.enc), type, { 'Content-Disposition': disposition(inline ? 'inline' : 'attachment', a.name) });
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname, get = req.method === 'GET';
  try {
    if (p === '/ingest' && req.method === 'POST') return ingest(req, res);
    if (p === '/login' && req.method === 'POST') return login(req, res);
    if (p === '/logout') return send(res, 303, '', 'text/plain', { Location: '/', 'Set-Cookie': 's=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
    if (PAGE_POST[p] && req.method === 'POST') return cookieOk(req) ? PAGE_POST[p](req, res) : redirect(res, '/');
    if (p.startsWith('/api/')) {
      if (!authed(req)) return json(res, 401, { error: 'unauthorized' });
      if (API_POST[p]) return req.method === 'POST' ? API_POST[p](req, res) : json(res, 405, { error: 'method' });
      if (!get) return json(res, 405, { error: 'method' });
      const all = load();
      if (p === '/api/inboxes') return json(res, 200, inboxes(all));
      if (p === '/api/messages') {
        const to = (url.searchParams.get('to') || '').toLowerCase();
        const lim = Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 50, 1), 200);
        return json(res, 200, all.filter(x => !to || x.to === to).reverse().slice(0, lim).map(card));
      }
      if (p === '/api/starred') return json(res, 200, all.filter(x => x.starred).reverse().map(card));
      const f = /^\/api\/message\/([0-9a-f]+)\/(?:attachment\/(\d+)|(html|original|eml))$/.exec(p);
      if (f) return mailFile(res, url, f[1], f[3] || 'attachment', +f[2]);
      const m = /^\/api\/message\/([0-9a-f]+)$/.exec(p);
      if (m) {
        const x = all.find(y => y.id === m[1]);
        if (!x) return json(res, 404, { error: 'not found' });
        const pm = parsed(x);
        return json(res, 200, { ...x, ...card(x), starred: !!x.starred, full: full(sentAt(x)), stamp: stamp(sentAt(x)), body: readable(x),
          attachments: attachmentsOf(x), htmlUrl: pm.html ? `/api/message/${x.id}/html` : '', remote: pm.remote });
      }
      return json(res, 404, { error: 'not found' });
    }
    if (p === '/app.js' && get) return send(res, 200, fs.readFileSync(path.join(DIR, 'app.js'), 'utf8'), 'application/javascript; charset=utf-8');
    if (p === '/' && get) return cookieOk(req) ? view(req, res, url) : send(res, 200, page('Login', loginForm('')));
    send(res, 404, page('Not found', '<main><p>Not found.</p></main>'));
  } catch (e) { console.error(e); if (!res.headersSent) json(res, 500, { error: 'server error' }); }
}).listen(8095, '127.0.0.1', () => console.log('inbox listening on 127.0.0.1:8095'));
