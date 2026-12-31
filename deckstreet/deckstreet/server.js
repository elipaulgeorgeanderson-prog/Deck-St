// Deckstreet game server: serves the page and runs every table's game.
// No dependencies: plain Node.js 18+. Start with `node server.js` (PORT defaults to 3000).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const E = require('./public/engine.js');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MAX_TABLES = 200;
// Only for automated tests: run game clocks faster.
const SPEED = Number(process.env.DECKSTREET_TEST_SPEED) || 1;
const T0 = Date.now();
const clock = () => (SPEED === 1 ? Date.now() : T0 + (Date.now() - T0) * SPEED);
const tables = new Map(); // code -> table

const STATIC = {
  '/engine.js': ['engine.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8']
};
let indexHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')
  .replace('<script src="engine.js"></script>', '<script>window.DECKSTREET_WEB = true;</script>\n<script src="engine.js"></script>');

function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += letters[crypto.randomInt(letters.length)];
    if (!tables.has(c)) return c;
  }
}
const token = () => crypto.randomBytes(16).toString('hex');
const okId = (id) => typeof id === 'string' && /^[a-z0-9]{4,24}$/i.test(id) && !/^bot/i.test(id);

function makeTable(hostId) {
  const code = newCode();
  const game = E.createGame({ code, durMs: 15 * 60000 });
  const t = { code, game, hostId, tokens: {}, clients: new Map(), seen: {}, waiting: {}, lastSt: '', lastStAt: 0, lastPv: {}, lastRs: '', touched: Date.now() };
  tables.set(code, t);
  return t;
}

// ---- sending -------------------------------------------------------------------
function send(res, event, data) { try { res.write('event: ' + event + '\ndata: ' + data + '\n\n'); } catch (e) { /* closed */ } }

function onlineIds(t) { const s = new Set(); for (const [id, set] of t.clients) if (set.size) s.add(id); return s; }

function stView(t) {
  const online = onlineIds(t);
  const v = E.publicView(t.game, { depth: 6, results: false });
  v.pl = v.pl.map((p) => p.concat([p[3] || online.has(p[0]) ? 1 : 0]));
  return JSON.stringify(v);
}

function broadcast(t, force) {
  const now = Date.now();
  const st = stView(t);
  const key = st.replace(/"r":[\d.]+,/, '');
  if (force || (key !== t.lastSt && now - t.lastStAt >= 300) || now - t.lastStAt > 2000) {
    t.lastSt = key; t.lastStAt = now;
    for (const set of t.clients.values()) for (const res of set) send(res, 'st', st);
  }
  for (const [id, set] of t.clients) {
    if (!set.size || !t.game.players[id]) continue;
    const pv = JSON.stringify(E.privateView(t.game, id));
    if (force || pv !== t.lastPv[id]) { t.lastPv[id] = pv; for (const res of set) send(res, 'pv', pv); }
  }
  if (t.game.status === 'over') {
    const rs = JSON.stringify(E.resultView(t.game));
    if (force || rs !== t.lastRs) { t.lastRs = rs; for (const set of t.clients.values()) for (const res of set) send(res, 'rs', rs); }
  }
}

function seat(t, id, name, color) {
  const g = t.game;
  if (g.players[id]) { E.addPlayer(g, id, name, color, false); return { ok: true }; }
  if (g.status === 'over') { t.waiting[id] = { name, color }; return { ok: true, waiting: true }; }
  const r = E.addPlayer(g, id, name, color, false);
  return r.ok ? { ok: true } : { ok: false, msg: r.msg };
}

// ---- requests -------------------------------------------------------------------
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 8192) { req.destroy(); resolve(null); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

const hits = new Map(); // simple flood guard per address
function limited(req) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(), h = hits.get(ip) || { n: 0, at: now };
  if (now - h.at > 10000) { h.n = 0; h.at = now; }
  h.n++; hits.set(ip, h);
  return h.n > 300;
}

function auth(body) {
  const t = tables.get(String(body.code || '').toUpperCase());
  if (!t) return { err: 'That table doesn’t exist any more.' };
  if (!okId(body.id) || t.tokens[body.id] !== body.token) return { err: 'You’re not seated at this table.' };
  t.touched = Date.now();
  return { t };
}

async function api(req, res, url) {
  if (limited(req)) return json(res, 429, { ok: false, msg: 'Slow down a little.' });
  const p = url.pathname;

  if (p === '/api/stream' && req.method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    const a = auth(q);
    if (a.err) return json(res, 403, { ok: false, msg: a.err });
    const t = a.t, id = q.id;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 2000\n\n');
    if (!t.clients.has(id)) t.clients.set(id, new Set());
    t.clients.get(id).add(res);
    t.seen[id] = Date.now();
    broadcast(t, true);
    req.on('close', () => { const s = t.clients.get(id); if (s) s.delete(res); t.seen[id] = Date.now(); });
    return;
  }
  if (req.method !== 'POST') return json(res, 404, { ok: false });
  const body = await readBody(req);
  if (!body) return json(res, 400, { ok: false, msg: 'Bad request.' });

  if (p === '/api/create') {
    if (!okId(body.id)) return json(res, 400, { ok: false, msg: 'Bad player id.' });
    if (tables.size >= MAX_TABLES) return json(res, 503, { ok: false, msg: 'The server is full right now. Try again later.' });
    const t = makeTable(body.id);
    t.tokens[body.id] = token();
    E.addPlayer(t.game, body.id, body.name, body.color, false);
    E.addBot(t.game); E.addBot(t.game);
    return json(res, 200, { ok: true, code: t.code, token: t.tokens[body.id], host: true });
  }
  if (p === '/api/join') {
    const t = tables.get(String(body.code || '').toUpperCase());
    if (!t) return json(res, 404, { ok: false, msg: 'No table with that code. Check it with your host.' });
    if (!okId(body.id)) return json(res, 400, { ok: false, msg: 'Bad player id.' });
    if (t.tokens[body.id] && t.tokens[body.id] !== body.token) return json(res, 409, { ok: false, msg: 'taken' });
    const r = seat(t, body.id, body.name, body.color);
    if (!r.ok) return json(res, 409, { ok: false, msg: r.msg });
    if (!t.tokens[body.id]) t.tokens[body.id] = token();
    t.touched = Date.now();
    broadcast(t, true);
    return json(res, 200, { ok: true, code: t.code, token: t.tokens[body.id], host: t.hostId === body.id });
  }
  const a = auth(body);
  if (a.err) return json(res, 403, { ok: false, msg: a.err });
  const t = a.t, g = t.game;

  if (p === '/api/ping') return json(res, 200, { ok: true });
  if (p === '/api/act') {
    const r = E.applyAction(g, body.id, body.act);
    broadcast(t);
    return json(res, 200, r ? { ok: !!r.ok, msg: r.msg } : { ok: false, msg: '' });
  }
  if (p === '/api/leave') {
    if (g.status === 'lobby' && body.id !== t.hostId) E.removePlayer(g, body.id);
    broadcast(t, true);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin') {
    if (body.id !== t.hostId) return json(res, 403, { ok: false, msg: 'Only the host can do that.' });
    const now = clock(), op = body.op;
    if (op === 'config') E.configure(g, { durMs: body.durMs, nCo: body.nCo, peekCost: body.peekCost, divCount: body.divCount, options: body.options, american: body.american, maxBorrow: body.maxBorrow, deals: body.deals, lending: body.lending, bonds: body.bonds, bondStart: body.bondStart });
    else if (op === 'addBot') { if (g.status === 'lobby') E.addBot(g); }
    else if (op === 'removeBot') { if (g.status === 'lobby') { const b = g.order.filter((id) => g.players[id].bot); if (b.length) E.removePlayer(g, b[b.length - 1]); } }
    else if (op === 'start') E.start(g, now);
    else if (op === 'pause') E.pause(g, now);
    else if (op === 'resume') E.resume(g, now);
    else if (op === 'next') {
      if (E.nextRound(g)) { for (const id of Object.keys(t.waiting)) E.addPlayer(g, id, t.waiting[id].name, t.waiting[id].color, false); t.waiting = {}; }
    } else return json(res, 400, { ok: false, msg: 'Unknown action.' });
    broadcast(t, true);
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { ok: false });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) { api(req, res, url).catch(() => json(res, 500, { ok: false, msg: 'Server error.' })); return; }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(indexHtml);
  }
  if (url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
  const s = STATIC[url.pathname];
  if (s) { res.writeHead(200, { 'content-type': s[1], 'cache-control': 'no-cache' }); return fs.createReadStream(path.join(PUBLIC, s[0])).pipe(res); }
  res.writeHead(404); res.end('Not found');
});

// ---- the clock --------------------------------------------------------------------
setInterval(() => {
  const now = Date.now(), gnow = clock();
  for (const [code, t] of tables) {
    const g = t.game;
    let ch = E.tick(g, gnow);
    if (E.botsAct(g, gnow)) ch = true;
    // People who close the page before the market opens give their seat back after 30 seconds.
    if (g.status === 'lobby') for (const id of g.order.slice()) {
      const p = g.players[id];
      if (!p.bot && id !== t.hostId && !(t.clients.get(id) || new Set()).size && now - (t.seen[id] || 0) > 30000) { E.removePlayer(g, id); ch = true; }
    }
    if (t.clients.size) broadcast(t, false);
    void ch;
    // Tables nobody has touched for 6 hours are cleared away.
    if (!onlineIds(t).size && now - t.touched > 6 * 3600e3) tables.delete(code);
  }
}, 250);
// Keep connections open through proxies.
setInterval(() => { for (const t of tables.values()) for (const set of t.clients.values()) for (const res of set) { try { res.write(': ping\n\n'); } catch (e) { /* closed */ } } }, 20000);

server.listen(PORT, () => console.log('Deckstreet is running on port ' + PORT));
