/* Deckstreet game rules: pure logic, no DOM, no network.
   Runs in the browser (window.Deckstreet) and in Node (module.exports). */
(function (root) {
  'use strict';

  // Up to eight companies; a game uses the first game.nCo of them.
  var COMPANIES = [
    { key: 'F', name: 'Fernwood', color: '#2fa36b' },
    { key: 'S', name: 'Saffron', color: '#f08a24' },
    { key: 'C', name: 'Cinder', color: '#e0413a' },
    { key: 'T', name: 'Tidewater', color: '#2f7fd8' },
    { key: 'P', name: 'Plumline', color: '#9a5fd6' },
    { key: 'M', name: 'Marigold', color: '#d9a600' },
    { key: 'L', name: 'Lagoon', color: '#14a3a3' },
    { key: 'R', name: 'Rosewood', color: '#d4508f' }
  ];
  var RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  var SUITS = ['\u2660', '\u2663', '\u2665', '\u2666']; // spades, clubs (black), hearts, diamonds (red)
  var START_SHARES = 5, START_PRICE = 40, START_CASH = 200;
  var MAX_SHORT = 5, MAX_BORROW = 200, BORROW_RATE = 0.10, PEEK_COST = 1;
  // A company can't be worth less than nothing, so prices never go below $0.
  var MIN_PRICE = 1, MAX_PRICE = 300, MAX_QTY = 20;   // a $0 bid buys nothing, so limit prices start at $1
  var MAX_PLAYERS = 30, MAX_BOTS = 12, MIN_CO = 2, MAX_CO = 8, MAX_PEEK_COST = 10, MAX_STRIKE = 200;
  var BOND_FACE = 10, NOTE_FACE = 10, MAX_NOTES = 100, MAX_BORROW_SETTING = 2000;
  // Public releases, as a share of the game's length that has passed.
  // For a 25-minute market these land at 25:00, 20:00, 15:00, 12:00, 10:00 and 5:00 left.
  // With more or fewer companies the earnings spread evenly between 20% and 80% of the way through.
  // Halfway: dividends are paid, then a few seconds later the halfway options expire.
  var OPTION_LAG_MS = 8000;
  // divCos lists the dividend companies. Their earnings always come before halfway, so a card is swapped
  // before the dividend card is chosen; the other companies report after halfway.
  function makeSchedule(n, divCos, opt, durMs) {
    var div = Array.isArray(divCos) ? divCos : [];
    var ev = [{ at: 0, kind: 'report', round: 1 }, { at: 0.52, kind: 'report', round: 2 }];
    if (div.length) ev.push({ at: 0.5, kind: 'div' });
    if (opt) ev.push({ at: 0.5 + (div.length ? Math.min(0.05, OPTION_LAG_MS / (durMs || 25 * 60000)) : 0), kind: 'optmid' });
    var spread = function (list, lo, hi) { list.forEach(function (co, i) { ev.push({ at: Math.round((list.length === 1 ? (lo + hi) / 2 : lo + i * (hi - lo) / (list.length - 1)) * 1000) / 1000, kind: 'earnings', co: co }); }); };
    var all = []; for (var i = 0; i < n; i++) all.push(i);
    if (!div.length) spread(all, n === 1 ? 0.5 : 0.2, n === 1 ? 0.5 : 0.8);
    else { spread(div.slice().sort(function (a, b) { return a - b; }), 0.15, 0.45); spread(all.filter(function (i) { return div.indexOf(i) < 0; }), 0.6, 0.85); }
    return ev.sort(function (a, b) { return a.at - b.at; });
  }
  var SCHEDULE = makeSchedule(4);

  function cardRank(c) { return c % 13; }
  function cardSuit(c) { return Math.floor(c / 13); }
  function isBlack(c) { return cardSuit(c) < 2; }
  function faceValue(c) {
    var r = cardRank(c);
    if (r <= 8) return r + 2;   // 2..10
    if (r <= 11) return 10;     // J Q K
    return 20;                  // A
  }
  function cardValue(c) { return isBlack(c) ? faceValue(c) * 2 : -faceValue(c); }
  function cardLabel(c) { return RANKS[cardRank(c)] + SUITS[cardSuit(c)]; }
  function sumCards(cs) { var s = 0; for (var i = 0; i < cs.length; i++) s += cardValue(cs[i]); return s; }

  function makeRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }
  function sample(rng, arr, n) {
    var copy = arr.slice(), out = [];
    for (var i = 0; i < n && copy.length; i++) out.push(copy.splice(Math.floor(rng() * copy.length), 1)[0]);
    return out;
  }
  function rngFor(game) {
    // Each call advances a stored state so a saved game resumes deterministically.
    var r = makeRng(game.rngState);
    return function () { var v = r(); game.rngState = (game.rngState + 0x6D2B79F5) >>> 0; return v; };
  }

  function newCode(rng) {
    var letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ', s = '';
    for (var i = 0; i < 4; i++) s += letters[Math.floor(rng() * letters.length)];
    return s;
  }

  function createGame(opts) {
    opts = opts || {};
    var seed = (opts.seed != null ? opts.seed : Math.floor(Math.random() * 4294967296)) >>> 0;
    var game = {
      v: 1,
      code: opts.code || newCode(makeRng(seed ^ 0x9e3779b9)),
      rngState: seed,
      status: 'lobby',
      durMs: opts.durMs || 25 * 60 * 1000,
      nCo: clampInt(opts.nCo, MIN_CO, MAX_CO, 4),
      peekCost: clampNum(opts.peekCost, 0, MAX_PEEK_COST, PEEK_COST),
      divCount: 0,
      options: !!opts.options,
      american: !!opts.american,
      maxBorrow: clampInt(opts.maxBorrow, 0, MAX_BORROW_SETTING, MAX_BORROW),
      dealsOn: opts.deals == null ? true : !!opts.deals,
      lending: !!opts.lending,
      bonds: !!opts.bonds,
      bondStart: clampInt(opts.bondStart, 0, 20, 5),
      elapsed: 0,
      lastTick: null,
      round: 0,
      players: {},
      order: [],
      history: [],
      nextOrderId: 1
    };
    game.divCount = clampInt(opts.divCount, 0, game.nCo, 0);
    resetRound(game, true);
    return game;
  }

  function clampInt(v, lo, hi, d) { v = Math.round(Number(v)); return v >= lo && v <= hi ? v : d; }
  function clampNum(v, lo, hi, d) { v = Number(v); return v >= lo && v <= hi ? Math.round(v * 100) / 100 : d; }
  function cos(game) { return COMPANIES.slice(0, game.nCo); }

  // Settings the host can change before the market opens. Changing the number of companies re-deals the cards.
  function configure(game, cfg) {
    if (game.status !== 'lobby') return false;
    if (cfg.durMs != null) {
      game.durMs = clampInt(cfg.durMs, 60000, 60 * 60000, game.durMs);
      game.schedule = makeSchedule(game.nCo, game.divCos, game.options, game.durMs);
      game.done = game.schedule.map(function () { return false; });
    }
    if (cfg.american != null) game.american = !!cfg.american;
    if (cfg.maxBorrow != null) game.maxBorrow = clampInt(Math.round(Number(cfg.maxBorrow) / 50) * 50, 0, MAX_BORROW_SETTING, game.maxBorrow);
    if (cfg.deals != null) game.dealsOn = !!cfg.deals;
    if (cfg.lending != null) game.lending = !!cfg.lending;
    var reseat = false;
    if (cfg.bonds != null && !!cfg.bonds !== game.bonds) { game.bonds = !!cfg.bonds; reseat = true; }
    if (cfg.bondStart != null) { var bs = clampInt(cfg.bondStart, 0, 20, game.bondStart); if (bs !== game.bondStart) { game.bondStart = bs; reseat = true; } }
    if (reseat) Object.keys(game.players).forEach(function (id) { resetPlayer(game, game.players[id]); });
    if (cfg.peekCost != null) game.peekCost = clampNum(cfg.peekCost, 0, MAX_PEEK_COST, game.peekCost);
    var redeal = false;
    if (cfg.nCo != null) {
      var n = clampInt(cfg.nCo, MIN_CO, MAX_CO, game.nCo);
      if (n !== game.nCo) { game.nCo = n; redeal = true; }
    }
    if (cfg.divCount != null) { var d = clampInt(cfg.divCount, 0, game.nCo, game.divCount); if (d !== game.divCount) { game.divCount = d; redeal = true; } }
    if (game.divCount > game.nCo) { game.divCount = game.nCo; redeal = true; }
    if (cfg.options != null && !!cfg.options !== game.options) { game.options = !!cfg.options; redeal = true; }
    if (redeal) resetRound(game, false);
    fitBots(game);
    return true;
  }

  function resetRound(game, bump) {
    var rng = rngFor(game);
    if (bump !== false) game.round += 1;
    game.divCount = Math.min(game.divCount || 0, game.nCo);
    // Which companies pay a dividend is public from the start.
    var idx = cos(game).map(function (c, i) { return i; });
    game.divCos = sample(rng, idx, game.divCount).sort(function (a, b) { return a - b; });
    game.schedule = makeSchedule(game.nCo, game.divCos, game.options, game.durMs);
    game.status = 'lobby';
    game.elapsed = 0;
    game.lastTick = null;
    game.done = game.schedule.map(function () { return false; });
    game.news = [];
    game.trades = [];
    game.snaps = []; game.nextSnap = 0; game.tlog = [];   // for the end-of-round charts and best trades
    game.result = null;
    game.companies = cos(game).map(function () {
      var deck = []; for (var c = 0; c < 52; c++) deck.push(c);
      var stack = sample(rng, deck, 10);
      var rest = deck.filter(function (c) { return stack.indexOf(c) < 0; });
      return { stack: stack, rest: rest, removed: [], added: [] };
    });
    game.obooks = {}; game.olast = {}; game.ovol = {}; game.otrades = [];
    game.bbooks = cos(game).map(function () { return { bids: [], asks: [] }; });
    game.blast = cos(game).map(function () { return null; }); game.bvol = cos(game).map(function () { return 0; });
    game.nbooks = {}; game.nlast = {}; game.nvol = {};
    game.deals = []; game.dealId = game.dealId || 0;
    game.books = cos(game).map(function () { return { bids: [], asks: [] }; });
    game.last = cos(game).map(function () { return START_PRICE; });
    game.hist = cos(game).map(function () { return [START_PRICE]; });
    game.htime = cos(game).map(function () { return [0]; });   // seconds into the round of each price in hist
    game.vol = cos(game).map(function () { return 0; });
    Object.keys(game.players).forEach(function (id) { resetPlayer(game, game.players[id]); });
  }

  function startValue(game) { return START_CASH + START_SHARES * START_PRICE * game.nCo + (game.bonds ? game.bondStart * BOND_FACE * game.nCo : 0); }

  function resetPlayer(game, p) {
    p.cash = START_CASH;
    p.h = cos(game).map(function () { return START_SHARES; });
    p.trades = 0;
    p.peeks = [];
    p.peekCount = 0;
    p.lastResult = null;
    p.botNext = 0;
    p.opos = {};
    p.ex = {};
    p.notes = [];
    p.bonds = cos(game).map(function () { return game.bonds ? game.bondStart : 0; });
    p.npos = {};
  }

  function cleanName(name) {
    name = String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, '').trim();
    return (name || 'Player').slice(0, 14);
  }

  function addPlayer(game, id, name, color, bot) {
    id = String(id).slice(0, 24);
    var existing = game.players[id];
    if (existing) {
      if (name) existing.name = cleanName(name);
      if (color) existing.color = String(color).slice(0, 9);
      return { ok: true, player: existing };
    }
    if (game.status === 'over') return { ok: false, msg: 'This round is over. Wait for the next one.' };
    if (game.order.length >= MAX_PLAYERS) return { ok: false, msg: 'The table is full.' };
    var p = { id: id, name: cleanName(name), color: /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#888888', bot: !!bot, seq: 0 };
    resetPlayer(game, p);
    game.players[id] = p;
    game.order.push(id);
    return { ok: true, player: p };
  }

  function removePlayer(game, id) {
    if (!game.players[id]) return;
    cancelAll(game, id);
    delete game.players[id];
    game.order = game.order.filter(function (x) { return x !== id; });
  }

  // ---- time --------------------------------------------------------------

  function start(game, now) {
    if (game.status !== 'lobby') return false;
    fitBots(game);
    game.status = 'live';
    game.lastTick = now;
    tick(game, now);
    return true;
  }
  function pause(game, now) {
    if (game.status !== 'live') return false;
    tick(game, now);
    if (game.status !== 'live') return false;
    game.status = 'paused';
    return true;
  }
  function resume(game, now) {
    if (game.status !== 'paused') return false;
    game.status = 'live';
    game.lastTick = now;
    return true;
  }
  function remaining(game) { return Math.max(0, game.durMs - game.elapsed); }

  function tick(game, now) {
    if (game.status !== 'live') return false;
    var changed = false;
    if (game.lastTick != null) game.elapsed += Math.max(0, Math.min(now - game.lastTick, 60000));
    game.lastTick = now;
    if (game.snaps && game.elapsed >= (game.nextSnap || 0) && game.elapsed < game.durMs) { snapshot(game); game.nextSnap = game.elapsed + game.durMs / 30; }
    for (var i = 0; i < game.schedule.length; i++) {
      if (!game.done[i] && game.elapsed >= game.schedule[i].at * game.durMs) {
        game.done[i] = true;
        release(game, game.schedule[i]);
        changed = true;
      }
    }
    if (game.elapsed >= game.durMs) { finish(game); changed = true; }
    return changed;
  }

  function release(game, ev) {
    var rng = rngFor(game), t = game.elapsed;
    if (ev.kind === 'div') { payDividends(game); return; }
    if (ev.kind === 'optmid') { if (game.options) settleExpiry(game, 'm', midDecide); return; }
    if (ev.kind === 'report') {
      game.companies.forEach(function (co, i) {
        var five = sample(rng, co.stack, 5);
        game.news.push({ t: t, kind: 'report', co: i, round: ev.round, value: sumCards(five) + 20 });
      });
    } else {
      var co = game.companies[ev.co];
      var out = co.stack.splice(Math.floor(rng() * co.stack.length), 1)[0];
      var inn = co.rest.splice(Math.floor(rng() * co.rest.length), 1)[0];
      co.stack.push(inn);
      co.removed.push(out);
      co.added.push(inn);
      game.news.push({ t: t, kind: 'earnings', co: ev.co, value: cardValue(inn) - cardValue(out) });
    }
  }

  // What each share pays at the close: the card total, or $0 if the cards add up below zero.
  // What a bond pays at the close: $10 if its company's cards add up to $0 or more, then $1 less for every
  // dollar below $0, down to nothing at −$10 or worse.
  function bondPayout(raw) { return Math.max(0, Math.min(BOND_FACE, BOND_FACE + Math.min(0, Math.round(Number(raw) || 0)))); }
  function rawValues(game) { return game.companies.map(function (co) { return sumCards(co.stack); }); }
  function liquidationValues(game) { return rawValues(game).map(function (v) { return Math.max(0, v); }); }
  function interestOn(cash) { return cash < 0 ? Math.round(-cash * BORROW_RATE * 100) / 100 : 0; }
  // An option marked at its last traded premium, or what it's worth against the last share price if it hasn't traded.
  function optionMark(game, key) {
    if (game.olast[key] != null) return game.olast[key];
    var s = parseKey(key); if (!s) return 0;
    var px = Math.max(0, game.last[s.co]);
    return s.t === 'C' ? Math.max(0, px - s.k) : Math.max(0, s.k - px);
  }
  // Net worth during play: cash (less interest owed) plus shares at their last traded price, plus options at their mark.
  function netWorth(game, p) {
    var v = p.cash - interestOn(p.cash);
    for (var i = 0; i < p.h.length; i++) v += p.h[i] * Math.max(0, game.last[i]);
    Object.keys(p.opos || {}).forEach(function (key) { v += p.opos[key] * optionMark(game, key); });
    // Bonds at their last trade ($10 until they trade); notes you hold at their last trade, notes you owe at $10 each.
    (p.bonds || []).forEach(function (n, i) { v += n * (game.blast && game.blast[i] != null ? game.blast[i] : BOND_FACE); });
    Object.keys(p.npos || {}).forEach(function (iss) {
      var q = p.npos[iss];
      v += q < 0 ? q * NOTE_FACE : q * (game.nlast && game.nlast[iss] != null ? game.nlast[iss] : NOTE_FACE);
    });
    return Math.round(v * 100) / 100;
  }

  // ---- what the round looked like, for the results screen ------------------------
  function logTrade(game, x) {
    if (!game.tlog) return;
    x.t = game.elapsed; game.tlog.push(x);
    if (game.tlog.length > 3000) game.tlog.shift();
  }
  function snapshot(game) {
    var snap = { t: game.elapsed, p: {} };
    game.order.forEach(function (id) {
      var p = game.players[id];
      var o = {}; Object.keys(p.opos || {}).forEach(function (k) { if (p.opos[k]) o[k] = p.opos[k]; });
      var n = {}; Object.keys(p.npos || {}).forEach(function (k) { if (p.npos[k]) n[k] = p.npos[k]; });
      snap.p[id] = { nw: netWorth(game, p), c: p.cash, h: p.h.slice(), b: (p.bonds || []).slice(), o: o, n: n };
    });
    game.snaps.push(snap);
  }
  function payoffAt(key, vals) {
    var s = parseKey(key); if (!s) return 0;
    return s.t === 'C' ? Math.max(0, vals[s.co] - s.k) : Math.max(0, s.k - vals[s.co]);
  }
  // Net worth over the round two ways: at market prices as it happened, and at what everything turned out to be worth
  // once the cards were up. Plus the trades that made or lost the most against those final values.
  function roundStory(game, vals, bondPay, ratio) {
    var div = [], divT = [];
    game.news.forEach(function (x) { if (x.kind === 'dividend') { div[x.co] = x.value; divT[x.co] = x.t; } });
    var shareWorth = function (co, t) { return vals[co] + (div[co] && t < divT[co] ? div[co] : 0); };
    var noteWorth = function (iss) { return NOTE_FACE * (ratio[iss] == null ? 1 : ratio[iss]); };
    var snaps = (game.snaps || []).slice();
    var t = [], nw = {}, iv = {};
    game.order.forEach(function (id) { nw[id] = []; iv[id] = []; });
    snaps.forEach(function (sn) {
      t.push(Math.round(sn.t / 1000));
      game.order.forEach(function (id) {
        var x = sn.p[id];
        if (!x) { nw[id].push(null); iv[id].push(null); return; }
        var v = x.c - interestOn(x.c);
        x.h.forEach(function (q, i) { v += q * shareWorth(i, sn.t); });
        x.b.forEach(function (q, i) { v += q * (bondPay[i] || 0); });
        Object.keys(x.o).forEach(function (k) { v += x.o[k] * payoffAt(k, vals); });
        Object.keys(x.n).forEach(function (k) { v += x.n[k] * noteWorth(k); });
        nw[id].push(Math.round(x.nw)); iv[id].push(Math.round(v));
      });
    });
    // The best and worst trades, valued at what things turned out to be worth.
    var bundle = function (b, tt) { var v = b.c; b.s.forEach(function (q, i) { v += q * shareWorth(i, tt); }); b.b.forEach(function (q, i) { v += q * (bondPay[i] || 0); }); return v; };
    var best = (game.tlog || []).map(function (x) {
      var gain;   // what the buyer (or the deal's proposer) made
      if (x.k === 's') gain = (shareWorth(x.co, x.t) - x.price) * x.qty;
      else if (x.k === 'o') gain = (payoffAt(x.key, vals) - x.price) * x.qty;
      else if (x.k === 'b') gain = ((bondPay[x.co] || 0) - x.price) * x.qty;
      else if (x.k === 'n') gain = (noteWorth(x.iss) - x.price) * x.qty;
      else gain = bundle(x.get, x.t) - bundle(x.give, x.t);
      return { x: x, gain: Math.round(gain * 100) / 100 };
    }).filter(function (r) { return Math.abs(r.gain) >= 1 && game.players[r.x.b] && game.players[r.x.s]; })
      .sort(function (a, b) { return Math.abs(b.gain) - Math.abs(a.gain); }).slice(0, 10);
    return { t: t, nw: nw, iv: iv, best: best };
  }

  function finish(game) {
    game.elapsed = game.durMs;
    game.status = 'over';
    game.books.forEach(function (b) { b.bids = []; b.asks = []; });
    var vals = liquidationValues(game);
    // Options that expire at the close are exercised when the cards say they're worth it, then everything is paid out.
    if (game.options) settleExpiry(game, 'e', function (g, id, key, s) { return s.t === 'C' ? vals[s.co] > s.k : vals[s.co] < s.k; });
    game.obooks = {};
    var start = startValue(game);
    var raw = rawValues(game);
    var bondPay = raw.map(bondPayout);
    var startBonds = game.bonds ? game.bondStart : 0;
    var market = START_CASH + vals.reduce(function (s, v, i) { return s + START_SHARES * v + startBonds * bondPay[i]; }, 0);
    var st = settleNotes(game, vals, bondPay);
    game.deals = [];
    var rows = game.order.map(function (id) {
      var p = game.players[id];
      var interest = interestOn(p.cash);
      var stock = p.h.reduce(function (s, n, i) { return s + n * vals[i]; }, 0);
      var total = Math.round((st.pre[id] - st.paid[id] + st.recv[id]) * 100) / 100;
      return { id: id, name: p.name, color: p.color, bot: p.bot, cash: p.cash, interest: interest, h: p.h.slice(), stock: stock, total: total, ret: total / start - 1, trades: p.trades, peeks: p.peekCount, owed: st.owed[id], paid: Math.round(st.paid[id] * 100) / 100, recv: Math.round(st.recv[id] * 100) / 100 };
    });
    // Everyone has to trade at least once: players who never traded rank after those who did.
    rows.sort(function (a, b) { return ((b.trades > 0) - (a.trades > 0)) || (b.total - a.total); });
    rows.forEach(function (r, i) { r.rank = i + 1; });
    if (game.snaps) {
      snapshot(game);
      var last = game.snaps[game.snaps.length - 1]; last.t = game.durMs;
      // The final market point is each player's actual result.
      rows.forEach(function (r) { if (last.p[r.id]) last.p[r.id].nw = r.total; });
    }
    var story = game.snaps ? roundStory(game, vals, bondPay, st.ratio || {}) : null;
    game.result = { values: vals, raw: rawValues(game), market: market, marketRet: market / start - 1, start: start, rows: rows, story: story };
    game.history.push({ round: game.round, rows: rows.map(function (r) { return { id: r.id, name: r.name, ret: r.ret, total: r.total, rank: r.rank }; }), marketRet: market / start - 1 });
  }

  function nextRound(game) {
    if (game.status !== 'over') return false;
    resetRound(game);
    return true;
  }

  // ---- limits ------------------------------------------------------------
  // What a player has committed: cash after every resting buy and every short put could be called on,
  // and shares after every resting sell and every short call could be delivered.
  function exposure(game, pid) {
    var p = game.players[pid];
    var cash = p.cash, sh = p.h.slice(), bd = (p.bonds || []).slice(), nt = {}, own = Math.max(0, -((p.npos || {})[pid] || 0));
    Object.keys(p.npos || {}).forEach(function (iss) { if (iss !== pid) nt[iss] = p.npos[iss]; });
    (game.bbooks || []).forEach(function (b, i) {
      b.bids.forEach(function (o) { if (o.p === pid) cash -= o.price * o.qty; });
      b.asks.forEach(function (o) { if (o.p === pid) bd[i] -= o.qty; });
    });
    Object.keys(game.nbooks || {}).forEach(function (iss) {
      var b = game.nbooks[iss];
      b.bids.forEach(function (o) { if (o.p === pid) cash -= o.price * o.qty; });
      b.asks.forEach(function (o) { if (o.p !== pid) return; if (iss === pid) own += o.qty; else nt[iss] = (nt[iss] || 0) - o.qty; });
    });
    game.books.forEach(function (b, i) {
      b.bids.forEach(function (o) { if (o.p === pid) cash -= o.price * o.qty; });
      b.asks.forEach(function (o) { if (o.p === pid) sh[i] -= o.qty; });
    });
    Object.keys(game.obooks).forEach(function (key) {
      var ob = game.obooks[key];
      ob.bids.forEach(function (o) { if (o.p === pid) cash -= o.price * o.qty; });
      ob.asks.forEach(function (o) { if (o.p === pid) { if (ob.t === 'C') sh[ob.co] -= o.qty; else cash -= ob.k * o.qty; } });
    });
    Object.keys(p.opos || {}).forEach(function (key) {
      var q = p.opos[key]; if (q >= 0) return;
      var s = parseKey(key); if (!s) return;
      if (s.t === 'C') sh[s.co] += q; else cash += s.k * q;
    });
    return { cash: cash, sh: sh, bd: bd, nt: nt, own: own, mb: game.maxBorrow == null ? MAX_BORROW : game.maxBorrow };
  }
  // Inside the limits, or at least no further outside them than before. Bonds and other players' notes
  // can't be sold short; your own notes are capped at MAX_NOTES.
  function within(after, before) {
    if (after.cash < -after.mb - 1e-9 && after.cash < before.cash - 1e-9) return false;
    for (var i = 0; i < after.sh.length; i++) if (after.sh[i] < -MAX_SHORT && after.sh[i] < before.sh[i]) return false;
    for (var j = 0; j < (after.bd || []).length; j++) if (after.bd[j] < -MAX_SHORT && after.bd[j] < (before.bd[j] || 0)) return false;
    for (var k in (after.nt || {})) if (after.nt[k] < 0 && after.nt[k] < ((before.nt || {})[k] || 0)) return false;
    if (after.own > MAX_NOTES && after.own > before.own) return false;
    return true;
  }

  function insert(list, o, better) {
    var i = 0;
    while (i < list.length && !better(o, list[i])) i++;
    list.splice(i, 0, o);
  }
  var bidBetter = function (a, b) { return a.price > b.price; };
  var askBetter = function (a, b) { return a.price < b.price; };

  // One matching engine for shares and options. fill(buyer, seller, price) moves one unit and returns its undo.
  function matchAndRest(game, pid, book, side, type, qty, price, fill) {
    var opp = side === 'buy' ? book.asks : book.bids;
    var left = qty, chunks = [];
    while (left > 0 && opp.length) {
      var best = opp[0];
      if (type === 'limit' && (side === 'buy' ? best.price > price : best.price < price)) break;
      if (best.p === pid || !game.players[best.p]) { opp.shift(); continue; } // never trade with yourself
      var tb = exposure(game, pid), mb = exposure(game, best.p);
      var buyer = side === 'buy' ? pid : best.p, seller = side === 'buy' ? best.p : pid;
      var undo = fill(buyer, seller, best.price);
      best.qty -= 1;
      if (!within(exposure(game, pid), tb)) { undo(); best.qty += 1; break; }             // taker out of room
      if (!within(exposure(game, best.p), mb)) { undo(); best.qty += 1; opp.shift(); continue; } // maker can't honour it
      var last = chunks[chunks.length - 1];
      if (last && last.maker === best.p && last.price === best.price) last.q += 1;
      else chunks.push({ maker: best.p, price: best.price, q: 1, buyer: buyer, seller: seller });
      left -= 1;
      if (best.qty <= 0) opp.shift();
    }
    var rested = 0, restId = null;
    if (left > 0 && type === 'limit') {
      var before = exposure(game, pid);
      var ro = { id: game.nextOrderId++, p: pid, side: side, price: price, qty: left, t: game.elapsed };
      var list = side === 'buy' ? book.bids : book.asks;
      insert(list, ro, side === 'buy' ? bidBetter : askBetter);
      if (!within(exposure(game, pid), before)) { list.splice(list.indexOf(ro), 1); }
      else { rested = left; restId = ro.id; }
    }
    return { chunks: chunks, filled: qty - left, rested: rested, restId: restId, left: left };
  }

  function fillMsg(r, verb, what, side, type, qty, price, game) {
    var avg = r.filled ? r.chunks.reduce(function (s, c) { return s + c.price * c.q; }, 0) / r.filled : 0;
    var parts = [];
    var rest = qty - r.filled;
    if (r.filled) parts.push(verb + ' ' + r.filled + ' ' + what + ' at ' + money(avg) + (rest && !r.rested ? (type === 'limit' ? ' (the other ' + rest + ' would take you past the limits)' : ' (' + rest + ' could not fill)') : ''));
    if (r.rested) parts.push((parts.length ? 'your ' : 'Your ') + (side === 'buy' ? 'bid' : 'offer') + ' for ' + r.rested + (parts.length ? '' : ' ' + what) + ' at ' + money(price) + ' is in the book');
    if (!r.filled && !r.rested) {
      if (type === 'limit') return 'That order would take you past the limits (−' + MAX_SHORT + ' shares, −$' + (game && game.maxBorrow != null ? game.maxBorrow : MAX_BORROW) + ' cash, −' + MAX_SHORT + ' bonds per company, no selling notes you don’t hold, counting open orders and options you’ve sold).';
      return 'Nothing filled: nobody is ' + (side === 'buy' ? 'selling' : 'buying') + ' ' + what + ' at a price within your limits right now. Try a limit order.';
    }
    return parts.join('; ') + '.';
  }

  function placeOrder(game, pid, o) {
    var p = game.players[pid];
    if (!p) return { ok: false, msg: 'You are not seated at this table.' };
    if (game.status !== 'live') return { ok: false, msg: game.status === 'paused' ? 'The market is paused.' : 'The market is closed.' };
    var co = o.co | 0, side = o.side === 'sell' ? 'sell' : 'buy', type = o.type === 'market' ? 'market' : 'limit';
    var qty = Math.floor(Number(o.qty));
    if (!(co >= 0 && co < game.nCo)) return { ok: false, msg: 'Unknown company.' };
    if (!(qty >= 1 && qty <= MAX_QTY)) return { ok: false, msg: 'Quantity must be 1 to ' + MAX_QTY + '.' };
    var price = Math.round(Number(o.price));
    if (type === 'limit' && !(price >= MIN_PRICE && price <= MAX_PRICE)) return { ok: false, msg: 'Price must be between $' + MIN_PRICE + ' and $' + MAX_PRICE + '.' };
    var r = matchAndRest(game, pid, game.books[co], side, type, qty, price, function (b, s, px) {
      var B = game.players[b], S = game.players[s];
      B.cash -= px; B.h[co] += 1; S.cash += px; S.h[co] -= 1;
      return function () { B.cash += px; B.h[co] -= 1; S.cash -= px; S.h[co] += 1; };
    });
    r.chunks.forEach(function (c) {
      game.players[c.buyer].trades += 1; game.players[c.seller].trades += 1;
      game.last[co] = c.price; game.vol[co] += c.q;
      game.hist[co].push(c.price); if (game.hist[co].length > 40) game.hist[co].shift();
      if (game.htime) { game.htime[co].push(Math.round(game.elapsed / 1000)); if (game.htime[co].length > 40) game.htime[co].shift(); }
      game.trades.push({ co: co, price: c.price, qty: c.q, b: c.buyer, s: c.seller, t: game.elapsed });
      logTrade(game, { k: 's', co: co, price: c.price, qty: c.q, b: c.buyer, s: c.seller });
      if (game.trades.length > 60) game.trades.shift();
    });
    return { ok: r.filled > 0 || r.rested > 0, msg: fillMsg(r, side === 'buy' ? 'Bought' : 'Sold', COMPANIES[co].name, side, type, qty, price, game), filled: r.filled };
  }

  function fmt(n) { return Math.round(n * 100) / 100; }
  function money(n) { n = fmt(n); return (n < 0 ? '\u2212$' : '$') + (n % 1 ? Math.abs(n).toFixed(2) : Math.abs(n)); }

  // ---- options -----------------------------------------------------------
  // A series is a company, call or put, strike (a multiple of $5) and expiry: halfway ('m') or the close ('e').
  // Each contract is for one share and settles physically: shares change hands at the strike.
  function seriesKey(co, t, k, x) { return co + t + k + x; }
  function parseKey(key) {
    var m = /^(\d)([CP])(\d{1,3})([me])$/.exec(String(key));
    return m ? { co: +m[1], t: m[2], k: +m[3], x: m[4] } : null;
  }
  function seriesLabel(key, plural) {
    var s = parseKey(key); if (!s) return '';
    return COMPANIES[s.co].name + ' ' + s.k + ' ' + (s.t === 'C' ? 'call' : 'put') + (plural ? 's' : '') + (s.x === 'm' ? ' (halfway)' : ' (close)');
  }
  function eventDone(game, kind) {
    for (var i = 0; i < game.schedule.length; i++) if (game.schedule[i].kind === kind) return game.done[i];
    return false;
  }
  function midDone(game) { return eventDone(game, 'optmid'); }   // halfway options have expired
  function divDone(game) { return eventDone(game, 'div'); }       // dividends have been paid

  function placeOption(game, pid, o) {
    var p = game.players[pid];
    if (!p) return { ok: false, msg: 'You are not seated at this table.' };
    if (!game.options) return { ok: false, msg: 'Options aren’t on at this table.' };
    if (game.status !== 'live') return { ok: false, msg: game.status === 'paused' ? 'The market is paused.' : 'The market is closed.' };
    var co = o.co | 0, t = o.t === 'P' ? 'P' : 'C', k = Math.round(Number(o.k)), x = o.x === 'm' ? 'm' : 'e';
    if (!(co >= 0 && co < game.nCo)) return { ok: false, msg: 'Unknown company.' };
    if (!(k >= 0 && k <= MAX_STRIKE && k % 5 === 0)) return { ok: false, msg: 'The strike has to be a multiple of $5 from $0 to $' + MAX_STRIKE + '.' };
    if (x === 'm' && midDone(game)) return { ok: false, msg: 'The halfway options have already expired.' };
    var side = o.side === 'sell' ? 'sell' : 'buy', type = o.type === 'market' ? 'market' : 'limit';
    var qty = Math.floor(Number(o.qty));
    if (!(qty >= 1 && qty <= MAX_QTY)) return { ok: false, msg: 'Quantity must be 1 to ' + MAX_QTY + '.' };
    var price = Math.round(Number(o.price));
    if (type === 'limit' && !(price >= 0 && price <= MAX_PRICE)) return { ok: false, msg: 'The premium must be between $0 and $' + MAX_PRICE + '.' };
    var key = seriesKey(co, t, k, x);
    var book = game.obooks[key] || (game.obooks[key] = { co: co, t: t, k: k, x: x, bids: [], asks: [] });
    var r = matchAndRest(game, pid, book, side, type, qty, price, function (b, s, px) {
      var B = game.players[b], S = game.players[s];
      B.cash -= px; S.cash += px;
      B.opos[key] = (B.opos[key] || 0) + 1; S.opos[key] = (S.opos[key] || 0) - 1;
      return function () { B.cash += px; S.cash -= px; B.opos[key] -= 1; S.opos[key] += 1; };
    });
    r.chunks.forEach(function (c) {
      game.players[c.buyer].trades += 1; game.players[c.seller].trades += 1;
      game.olast[key] = c.price; game.ovol[key] = (game.ovol[key] || 0) + c.q;
      game.otrades.push({ key: key, price: c.price, qty: c.q, b: c.buyer, s: c.seller, t: game.elapsed });
      logTrade(game, { k: 'o', key: key, price: c.price, qty: c.q, b: c.buyer, s: c.seller });
      if (game.otrades.length > 40) game.otrades.shift();
    });
    [game.players[pid]].concat(r.chunks.map(function (c) { return game.players[c.maker]; })).forEach(function (pl) { if (pl && pl.opos[key] === 0) delete pl.opos[key]; });
    if (!book.bids.length && !book.asks.length && !game.olast[key]) delete game.obooks[key];
    return { ok: r.filled > 0 || r.rested > 0, msg: fillMsg(r, side === 'buy' ? 'Bought' : 'Sold', seriesLabel(key, qty > 1), side, type, qty, price, game), filled: r.filled };
  }

  // What a holder does at the halfway expiry: 1 exercise, 0 let it lapse; anything else means automatic.
  function setExercise(game, pid, key, v) {
    var p = game.players[pid];
    if (!p || !parseKey(key)) return { ok: false, msg: 'Unknown option.' };
    if (v === 1 || v === 0) p.ex[key] = v; else delete p.ex[key];
    return { ok: true, msg: seriesLabel(key) + ': ' + (v === 1 ? 'you’ll exercise at expiry.' : v === 0 ? 'you’ll let it lapse.' : 'exercised automatically if it’s in the money at the last traded price.') };
  }

  // A message for one player that their screen shows as a popup.
  function note(game, p, msg) {
    game.noteId = (game.noteId || 0) + 1;
    p.notes = (p.notes || []).concat([[game.noteId, msg]]).slice(-5);
  }

  // American options: the holder can exercise any time before expiry. Writers are assigned in proportion to what they've sold.
  function exerciseNow(game, pid, key, qty) {
    var p = game.players[pid], s = parseKey(key);
    if (!p || !s) return { ok: false, msg: 'Unknown option.' };
    if (!game.options || !game.american) return { ok: false, msg: 'These options can only be exercised at expiry.' };
    if (game.status !== 'live') return { ok: false, msg: 'You can exercise only while the market is open.' };
    var have = p.opos[key] || 0;
    qty = Math.min(have, Math.floor(Number(qty) || have));
    if (qty <= 0) return { ok: false, msg: 'You don’t hold any of those to exercise.' };
    var sign = s.t === 'C' ? 1 : -1;
    var before = exposure(game, pid);
    p.h[s.co] += sign * qty; p.cash -= sign * s.k * qty; p.opos[key] -= qty;
    if (!within(exposure(game, pid), before)) {
      p.h[s.co] -= sign * qty; p.cash += sign * s.k * qty; p.opos[key] += qty;
      return { ok: false, msg: 'Exercising would take you past the limits (' + (s.t === 'C' ? 'paying the strike' : 'delivering the shares') + ').' };
    }
    var shorts = game.order.filter(function (id) { return (game.players[id].opos[key] || 0) < 0; }).map(function (id) { return { id: id, q: -game.players[id].opos[key] }; });
    var total = shorts.reduce(function (a, e) { return a + e.q; }, 0), assigned = 0;
    shorts.forEach(function (e, i) {
      var a = i === shorts.length - 1 ? qty - assigned : Math.min(e.q, Math.round(qty * e.q / (total || 1)));
      assigned += a;
      var w = game.players[e.id];
      w.h[s.co] -= sign * a; w.cash += sign * s.k * a; w.opos[key] += a;
      if (w.opos[key] === 0) delete w.opos[key];
      if (a > 0) note(game, w, 'Your ' + seriesLabel(key, a > 1) + ' ' + (a > 1 ? 'were' : 'was') + ' exercised early. ' + a + ' assigned to you: you ' + (s.t === 'C' ? 'sold ' : 'bought ') + a + ' ' + COMPANIES[s.co].name + ' at ' + money(s.k) + '.');
    });
    if (p.opos[key] === 0) { delete p.opos[key]; delete p.ex[key]; }
    game.news.push({ t: game.elapsed, kind: 'exercise', key: key, value: qty });
    return { ok: true, msg: 'Exercised ' + qty + ' ' + seriesLabel(key, qty > 1) + ': you ' + (s.t === 'C' ? 'bought ' : 'sold ') + qty + ' ' + COMPANIES[s.co].name + ' at ' + money(s.k) + '.' };
  }

  // Physical settlement. inMoney(series) says whether a holder who left it on automatic exercises.
  function settleExpiry(game, x, decide) {
    var byKey = {};
    game.order.forEach(function (id) {
      var p = game.players[id];
      Object.keys(p.opos).forEach(function (key) {
        var s = parseKey(key); if (!s || s.x !== x) return;
        (byKey[key] = byKey[key] || []).push({ id: id, q: p.opos[key] });
      });
    });
    Object.keys(byKey).forEach(function (key) {
      var s = parseKey(key), list = byKey[key];
      var longs = list.filter(function (e) { return e.q > 0; }), shorts = list.filter(function (e) { return e.q < 0; });
      var exercised = 0;
      longs.forEach(function (e) { e.go = decide(game, e.id, key, s); if (e.go) exercised += e.q; });
      var shortTotal = shorts.reduce(function (a, e) { return a - e.q; }, 0);
      // Assignment: each writer delivers their share of the exercised contracts.
      var assigned = 0;
      shorts.forEach(function (e, i) {
        e.a = i === shorts.length - 1 ? exercised - assigned : Math.min(-e.q, Math.round(exercised * (-e.q) / (shortTotal || 1)));
        assigned += e.a;
      });
      var sign = s.t === 'C' ? 1 : -1; // a call delivers shares to the holder, a put takes them
      longs.forEach(function (e) { if (!e.go) return; var p = game.players[e.id]; p.h[s.co] += sign * e.q; p.cash -= sign * s.k * e.q; });
      shorts.forEach(function (e) { if (!e.a) return; var p = game.players[e.id]; p.h[s.co] -= sign * e.a; p.cash += sign * s.k * e.a; });
      if (exercised) game.news.push({ t: game.elapsed, kind: 'exercise', key: key, value: exercised });
    });
    game.order.forEach(function (id) {
      var p = game.players[id];
      Object.keys(p.opos).forEach(function (key) { var s = parseKey(key); if (s && s.x === x) { delete p.opos[key]; delete p.ex[key]; } });
    });
    Object.keys(game.obooks).forEach(function (key) { if (game.obooks[key].x === x) delete game.obooks[key]; });
  }

  function midDecide(game, id, key, s) {
    var p = game.players[id];
    if (p.ex[key] === 1) return true;
    if (p.ex[key] === 0) return false;
    var ref = p.bot && p.style ? Math.round(botEstimate(game, p, s.co)) : Math.max(0, game.last[s.co]);
    return s.t === 'C' ? ref > s.k : ref < s.k;
  }

  // ---- dividends ---------------------------------------------------------
  // At halfway each dividend company pays out its lowest positive card per share and that card leaves the stack.
  function payDividends(game) {
    game.divCos.forEach(function (i) {
      var co = game.companies[i];
      var best = -1;
      co.stack.forEach(function (c, j) { if (cardValue(c) > 0 && (best < 0 || cardValue(c) < cardValue(co.stack[best]))) best = j; });
      var amt = 0;
      if (best >= 0) {
        var card = co.stack.splice(best, 1)[0];
        amt = cardValue(card);
        co.divCard = card;
        game.order.forEach(function (id) { var p = game.players[id]; p.cash += p.h[i] * amt; }); // short sellers pay it
      }
      game.news.push({ t: game.elapsed, kind: 'dividend', co: i, value: amt });
    });
  }

  // ---- bonds -------------------------------------------------------------
  // Each company's bond pays $10 at the close if the company's cards add up above $0, and nothing otherwise.
  // Bonds can be bought, sold, and sold short down to −5 per company: a short bond owes $10 at the close if the company ends above $0.
  function placeBond(game, pid, o) {
    var p = game.players[pid];
    if (!p) return { ok: false, msg: 'You are not seated at this table.' };
    if (!game.bonds) return { ok: false, msg: 'Bonds aren’t on at this table.' };
    if (game.status !== 'live') return { ok: false, msg: game.status === 'paused' ? 'The market is paused.' : 'The market is closed.' };
    var co = o.co | 0, side = o.side === 'sell' ? 'sell' : 'buy', type = o.type === 'market' ? 'market' : 'limit';
    var qty = Math.floor(Number(o.qty)), price = Math.round(Number(o.price) * 100) / 100;
    if (!(co >= 0 && co < game.nCo)) return { ok: false, msg: 'Unknown company.' };
    if (!(qty >= 1 && qty <= 50)) return { ok: false, msg: 'Quantity must be 1 to 50.' };
    if (type === 'limit' && !(price >= 0 && price <= BOND_FACE * 2)) return { ok: false, msg: 'Bond prices run from $0 to $' + BOND_FACE * 2 + '.' };
    var r = matchAndRest(game, pid, game.bbooks[co], side, type, qty, price, function (b, s, px) {
      var B = game.players[b], S = game.players[s];
      B.cash -= px; B.bonds[co] += 1; S.cash += px; S.bonds[co] -= 1;
      return function () { B.cash += px; B.bonds[co] -= 1; S.cash -= px; S.bonds[co] += 1; };
    });
    r.chunks.forEach(function (c) {
      game.players[c.buyer].trades += 1; game.players[c.seller].trades += 1;
      game.blast[co] = c.price; game.bvol[co] += c.q;
      logTrade(game, { k: 'b', co: co, price: c.price, qty: c.q, b: c.buyer, s: c.seller });
    });
    return { ok: r.filled > 0 || r.rested > 0, msg: fillMsg(r, side === 'buy' ? 'Bought' : 'Sold', COMPANIES[co].name + ' bond' + (qty > 1 ? 's' : ''), side, type, qty, price, game), filled: r.filled };
  }

  // ---- player-to-player loans -----------------------------------------------
  // A loan is a stack of $10 notes. Selling your own notes borrows money now and owes $10 each at the close;
  // buying someone's notes lends to them (or buys their debt from another lender). These debts don't count
  // against the table's borrowing limit, and they're paid only after the bank is paid back.
  function placeNote(game, pid, o) {
    var p = game.players[pid];
    if (!p) return { ok: false, msg: 'You are not seated at this table.' };
    if (!game.lending) return { ok: false, msg: 'Player loans aren’t on at this table.' };
    if (game.status !== 'live') return { ok: false, msg: game.status === 'paused' ? 'The market is paused.' : 'The market is closed.' };
    var issuer = String(o.issuer || ''), side = o.side === 'sell' ? 'sell' : 'buy', type = o.type === 'market' ? 'market' : 'limit';
    if (!game.players[issuer]) return { ok: false, msg: 'Pick a player to lend to or borrow from.' };
    var qty = Math.floor(Number(o.qty)), price = Math.round(Number(o.price) * 100) / 100;
    if (!(qty >= 1 && qty <= 50)) return { ok: false, msg: 'Quantity must be 1 to 50 notes.' };
    if (type === 'limit' && !(price > 0 && price <= NOTE_FACE * 2)) return { ok: false, msg: 'A note’s price runs from $0.01 to $' + NOTE_FACE * 2 + '.' };
    var book = game.nbooks[issuer] || (game.nbooks[issuer] = { bids: [], asks: [] });
    var r = matchAndRest(game, pid, book, side, type, qty, price, function (b, s, px) {
      var B = game.players[b], S = game.players[s];
      B.cash -= px; S.cash += px;
      B.npos[issuer] = (B.npos[issuer] || 0) + 1; S.npos[issuer] = (S.npos[issuer] || 0) - 1;
      return function () { B.cash += px; S.cash -= px; B.npos[issuer] -= 1; S.npos[issuer] += 1; };
    });
    r.chunks.forEach(function (c) {
      game.players[c.buyer].trades += 1; game.players[c.seller].trades += 1;
      game.nlast[issuer] = c.price; game.nvol[issuer] = (game.nvol[issuer] || 0) + c.q;
      logTrade(game, { k: 'n', iss: issuer, price: c.price, qty: c.q, b: c.buyer, s: c.seller });
    });
    game.order.forEach(function (id) { var q = game.players[id].npos; if (q && q[issuer] === 0) delete q[issuer]; });
    var name = issuer === pid ? 'of your own notes' : game.players[issuer].name + ' note' + (qty > 1 ? 's' : '');
    if (!(r.filled > 0 || r.rested > 0)) return { ok: false, msg: fillMsg(r, side === 'buy' ? 'Bought' : 'Sold', name, side, type, qty, price, game), filled: 0 };
    // Say it in loan terms: money now against money back at the close.
    var cash = 0; r.chunks.forEach(function (c) { cash += c.price * c.q; });
    var nm = game.players[issuer].name, parts = [];
    var nowBack = function (now, q) { return money(Math.round(now * 100) / 100) + ' now for ' + money(q * NOTE_FACE) + ' at the close'; };
    var counter = function () { var who = {}; r.chunks.forEach(function (c) { var o = side === 'buy' ? c.seller : c.buyer; if (game.players[o]) who[game.players[o].name] = 1; }); return Object.keys(who).join(', '); };
    if (r.filled) {
      if (issuer === pid && side === 'sell') parts.push('You borrowed ' + money(Math.round(cash * 100) / 100) + ' from ' + counter() + ' and repay ' + money(r.filled * NOTE_FACE) + ' at the close.');
      else if (issuer === pid) parts.push('You paid back ' + money(r.filled * NOTE_FACE) + ' of your loans early for ' + money(Math.round(cash * 100) / 100) + '.');
      else if (side === 'buy') parts.push('You paid ' + money(Math.round(cash * 100) / 100) + ' for a loan to ' + nm + ': they repay ' + money(r.filled * NOTE_FACE) + ' at the close if they can.');
      else parts.push('You sold ' + money(r.filled * NOTE_FACE) + ' of your loan to ' + nm + ' for ' + money(Math.round(cash * 100) / 100) + '.');
    }
    if (r.rested) {
      if (issuer === pid && side === 'sell') parts.push('Your request to borrow ' + nowBack(price * r.rested, r.rested) + ' is posted.');
      else if (issuer === pid) parts.push('Your offer to pay back ' + nowBack(price * r.rested, r.rested) + ' early is posted.');
      else if (side === 'buy') parts.push('Your offer to lend ' + nm + ' ' + nowBack(price * r.rested, r.rested) + ' is posted.');
      else parts.push('Your ' + money(r.rested * NOTE_FACE) + ' loan to ' + nm + ' is for sale at ' + money(Math.round(price * r.rested * 100) / 100) + '.');
    }
    if (type === 'limit' && r.filled + r.rested < qty) parts.push('The rest would have taken you past the limits.');
    return { ok: true, msg: parts.join(' '), filled: r.filled };
  }

  // A live credit grade from what everyone can see: net worth and total borrowing (bank plus other players).
  // It's the share of a player's assets that is borrowed money.
  var GRADES = [[0.08, 'AA'], [0.16, 'A'], [0.25, 'BBB'], [0.35, 'BB'], [0.5, 'B'], [0.7, 'CCC'], [0.9, 'CC']];
  function creditRating(nw, debt) {
    nw = Number(nw) || 0; debt = Math.max(0, Number(debt) || 0);
    if (nw <= 0) return debt > 0 ? 'D' : 'CCC';
    if (debt <= 0) return 'AAA';
    var lev = debt / (nw + debt);
    for (var i = 0; i < GRADES.length; i++) if (lev <= GRADES[i][0]) return GRADES[i][1];
    return 'C';
  }

  // What a player owes other players at the close, and their bank borrowing right now.
  function notesOwed(game, pid) { var p = game.players[pid]; return p ? Math.max(0, -(p.npos[pid] || 0)) * NOTE_FACE : 0; }
  function debtOf(game, pid) { var p = game.players[pid]; return Math.max(0, -p.cash) + notesOwed(game, pid); }

  // ---- deals -------------------------------------------------------------
  function cleanBundle(game, b) {
    b = b || {};
    var out = { c: Math.max(0, Math.min(5000, Math.round(Number(b.c) || 0))), s: [], b: [] };
    for (var i = 0; i < game.nCo; i++) {
      out.s.push(Math.max(0, Math.min(50, Math.round(Number(b.s && b.s[i]) || 0))));
      out.b.push(game.bonds ? Math.max(0, Math.min(100, Math.round(Number(b.b && b.b[i]) || 0))) : 0);
    }
    return out;
  }
  function bundleEmpty(b) { return !b.c && !b.s.some(Boolean) && !b.b.some(Boolean); }
  function bundleText(game, b) {
    var parts = [];
    if (b.c) parts.push(money(b.c));
    b.s.forEach(function (n, i) { if (n) parts.push(n + ' ' + COMPANIES[i].name + ' share' + (n > 1 ? 's' : '')); });
    b.b.forEach(function (n, i) { if (n) parts.push(n + ' ' + COMPANIES[i].name + ' bond' + (n > 1 ? 's' : '')); });
    return parts.join(', ') || 'nothing';
  }
  function proposeDeal(game, pid, o) {
    if (!game.dealsOn) return { ok: false, msg: 'Deals aren’t on at this table.' };
    if (game.status === 'over') return { ok: false, msg: 'The round is over.' };
    var to = String(o.to || '');
    if (!game.players[to] || to === pid) return { ok: false, msg: 'Pick another player for the deal.' };
    var give = cleanBundle(game, o.give), get = cleanBundle(game, o.get);
    if (bundleEmpty(give) && bundleEmpty(get)) return { ok: false, msg: 'Put something in the deal first.' };
    var open = game.deals.filter(function (d) { return d.from === pid; });
    if (open.length >= 5) return { ok: false, msg: 'You already have 5 deals waiting. Cancel one first.' };
    var d = { id: ++game.dealId, from: pid, to: to, give: give, get: get, t: game.elapsed };
    game.deals.push(d);
    return { ok: true, msg: 'Deal sent to ' + game.players[to].name + ': you give ' + bundleText(game, give) + ', you get ' + bundleText(game, get) + '.' };
  }
  function moveBundle(game, fromId, toId, b, sign) {
    var F = game.players[fromId], T = game.players[toId];
    F.cash -= sign * b.c; T.cash += sign * b.c;
    b.s.forEach(function (n, i) { F.h[i] -= sign * n; T.h[i] += sign * n; });
    b.b.forEach(function (n, i) { F.bonds[i] -= sign * n; T.bonds[i] += sign * n; });
  }
  function acceptDeal(game, pid, id) {
    var i = game.deals.findIndex(function (d) { return d.id === id && d.to === pid; });
    if (i < 0) return { ok: false, msg: 'That deal is no longer on offer.' };
    var d = game.deals[i], A = d.from, B = d.to;
    if (!game.players[A]) { game.deals.splice(i, 1); return { ok: false, msg: 'That player has left.' }; }
    var ba = exposure(game, A), bb = exposure(game, B);
    moveBundle(game, A, B, d.give, 1); moveBundle(game, B, A, d.get, 1);
    var okA = within(exposure(game, A), ba), okB = within(exposure(game, B), bb);
    if (!okA || !okB) {
      moveBundle(game, A, B, d.give, -1); moveBundle(game, B, A, d.get, -1);
      return { ok: false, msg: okB ? game.players[A].name + ' can’t cover this deal right now (it would take them past the limits), so it stays open.' : 'This deal would take you past the limits (cash, shares or bonds), so it stays open.' };
    }
    game.deals.splice(i, 1);
    game.players[A].trades += 1; game.players[B].trades += 1;
    logTrade(game, { k: 'd', give: d.give, get: d.get, b: A, s: B });
    note(game, game.players[A], game.players[B].name + ' accepted your deal: you gave ' + bundleText(game, d.give) + ' and got ' + bundleText(game, d.get) + '.');
    return { ok: true, msg: 'Deal done with ' + game.players[A].name + ': you got ' + bundleText(game, d.give) + ' and gave ' + bundleText(game, d.get) + '.' };
  }
  function declineDeal(game, pid, id) {
    var i = game.deals.findIndex(function (d) { return d.id === id && (d.to === pid || d.from === pid); });
    if (i < 0) return { ok: false, msg: 'That deal is no longer on offer.' };
    var d = game.deals.splice(i, 1)[0];
    if (d.to === pid && game.players[d.from]) note(game, game.players[d.from], game.players[pid].name + ' turned down your deal (you’d have given ' + bundleText(game, d.give) + ' for ' + bundleText(game, d.get) + ').');
    return { ok: true, msg: d.from === pid ? 'Deal cancelled.' : 'Deal declined.' };
  }

  // ---- the close: who pays whom ----------------------------------------------
  // After shares and bonds pay out, the bank is repaid first (that's just negative cash plus 10% interest).
  // What's left pays the borrower's notes; if it doesn't cover them, every holder gets the same share of what they're owed.
  function settleNotes(game, vals, bondPay) {
    var ids = game.order;
    var pre = {}, owed = {}, ratio = {};
    ids.forEach(function (id) {
      var p = game.players[id];
      var v = p.cash - interestOn(p.cash) + p.h.reduce(function (s, n, i) { return s + n * vals[i]; }, 0) + p.bonds.reduce(function (s, n, i) { return s + n * bondPay[i]; }, 0);
      pre[id] = v; owed[id] = notesOwed(game, id); ratio[id] = 1;
    });
    // Lenders can be borrowers too, so work it out a few times until the payouts settle.
    for (var pass = 0; pass < 30; pass++) {
      ids.forEach(function (id) {
        if (!owed[id]) return;
        var inflow = 0, p = game.players[id];
        Object.keys(p.npos).forEach(function (iss) { if (iss !== id && p.npos[iss] > 0) inflow += p.npos[iss] * NOTE_FACE * ratio[iss]; });
        ratio[id] = Math.max(0, Math.min(1, (pre[id] + inflow) / owed[id]));
      });
    }
    var paid = {}, recv = {};
    ids.forEach(function (id) { paid[id] = owed[id] * ratio[id]; recv[id] = 0; });
    ids.forEach(function (id) {
      var p = game.players[id];
      Object.keys(p.npos).forEach(function (iss) { if (iss !== id && p.npos[iss] > 0) recv[id] += p.npos[iss] * NOTE_FACE * (ratio[iss] == null ? 0 : ratio[iss]); });
    });
    return { pre: pre, paid: paid, recv: recv, ratio: ratio, owed: owed };
  }

  function cancelOrder(game, pid, orderId) {
    var lists = [];
    game.books.forEach(function (b) { lists.push(b.bids, b.asks); });
    Object.keys(game.obooks).forEach(function (k) { lists.push(game.obooks[k].bids, game.obooks[k].asks); });
    (game.bbooks || []).forEach(function (b) { lists.push(b.bids, b.asks); });
    Object.keys(game.nbooks || {}).forEach(function (k) { lists.push(game.nbooks[k].bids, game.nbooks[k].asks); });
    for (var j = 0; j < lists.length; j++) {
      var i = lists[j].findIndex(function (o) { return o.id === orderId && o.p === pid; });
      if (i >= 0) { lists[j].splice(i, 1); return { ok: true, msg: 'Order cancelled.' }; }
    }
    return { ok: false, msg: 'That order is already gone.' };
  }

  function cancelAll(game, pid) {
    game.books.forEach(function (b) {
      b.bids = b.bids.filter(function (o) { return o.p !== pid; });
      b.asks = b.asks.filter(function (o) { return o.p !== pid; });
    });
    var more = Object.keys(game.obooks).map(function (k) { return game.obooks[k]; }).concat(game.bbooks || [], Object.keys(game.nbooks || {}).map(function (k) { return game.nbooks[k]; }));
    more.forEach(function (b) {
      b.bids = b.bids.filter(function (o) { return o.p !== pid; });
      b.asks = b.asks.filter(function (o) { return o.p !== pid; });
    });
    if (game.deals) game.deals = game.deals.filter(function (d) { return d.from !== pid && d.to !== pid; });
  }

  function peek(game, pid, co) {
    var p = game.players[pid];
    if (!p) return { ok: false, msg: 'You are not seated at this table.' };
    if (game.status !== 'live') return { ok: false, msg: 'You can peek only while the market is open.' };
    co = co | 0;
    if (!(co >= 0 && co < game.nCo)) return { ok: false, msg: 'Unknown company.' };
    var cost = game.peekCost;
    var before = exposure(game, pid);
    p.cash -= cost;
    if (!within(exposure(game, pid), before)) { p.cash += cost; return { ok: false, msg: 'Not enough cash for a peek.' }; }
    var rng = rngFor(game);
    var cards = sample(rng, game.companies[co].stack, 3);
    p.peekCount += 1;
    p.peeks.push({ co: co, cards: cards, t: game.elapsed });
    if (p.peeks.length > 40) p.peeks.shift();
    return { ok: true, msg: 'Peek at ' + COMPANIES[co].name + ': ' + cards.map(cardLabel).join(' ') + ' (' + (sumCards(cards) >= 0 ? '+' : '') + sumCards(cards) + ').', cards: cards };
  }

  // An action as a player sends it over the network: {s: seq, t: 'o'|'x'|'k'|'p'|'e', ...}
  function applyAction(game, pid, a) {
    var p = game.players[pid];
    if (!p || !a || typeof a !== 'object') return null;
    var s = Number(a.s);
    if (!(s > (p.seq || 0))) return null;
    p.seq = s;
    var r;
    if (a.t === 'o') r = placeOrder(game, pid, { co: a.c, side: a.d === 's' ? 'sell' : 'buy', type: a.m === 'm' ? 'market' : 'limit', qty: a.q, price: a.p });
    else if (a.t === 'p') r = placeOption(game, pid, { co: a.c, t: a.y, k: a.k, x: a.x, side: a.d === 's' ? 'sell' : 'buy', type: a.m === 'm' ? 'market' : 'limit', qty: a.q, price: a.p });
    else if (a.t === 'x') r = cancelOrder(game, pid, Number(a.i));
    else if (a.t === 'k') r = peek(game, pid, a.c);
    else if (a.t === 'n') r = exerciseNow(game, pid, String(a.key), a.q);
    else if (a.t === 'b') r = placeBond(game, pid, { co: a.c, side: a.d === 's' ? 'sell' : 'buy', type: a.m === 'm' ? 'market' : 'limit', qty: a.q, price: a.p });
    else if (a.t === 'l') r = placeNote(game, pid, { issuer: a.w, side: a.d === 's' ? 'sell' : 'buy', type: a.m === 'm' ? 'market' : 'limit', qty: a.q, price: a.p });
    else if (a.t === 'dp') r = proposeDeal(game, pid, { to: a.to, give: a.give, get: a.get });
    else if (a.t === 'da') r = acceptDeal(game, pid, Number(a.i));
    else if (a.t === 'dd') r = declineDeal(game, pid, Number(a.i));
    else if (a.t === 'e') r = setExercise(game, pid, String(a.key), a.v === 1 ? 1 : a.v === 0 ? 0 : null);
    else r = { ok: false, msg: 'Unknown action.' };
    p.lastResult = { s: s, ok: !!r.ok, msg: r.msg };
    return r;
  }

  // ---- bots ----------------------------------------------------------------

  var BOT_NAMES = ['Ada', 'Bram', 'Cleo', 'Dov', 'Esme', 'Finn', 'Gus', 'Hale', 'Iris', 'Juno', 'Kip', 'Lark'];
  var BOT_COLORS = ['#9b7bd4', '#d4a017', '#4bb3a7', '#c2577a', '#7a8f3a', '#5c7cfa', '#b8763e', '#8a8a8a', '#e07b53', '#3f9e6e', '#a36bb3', '#5aa9c9'];
  // Personalities. Each bot gets one, with its own random twist on the numbers.
  var BOT_KINDS = {
    maker:    { label: 'liquidity provider', every: [1800, 3500], spread: [1, 3], size: [2, 3], peek: 0.04, maxPeeks: 3, reportW: 1.5, peekW: 0.6, edge: 99, chase: 0 },
    trader:   { label: 'day trader',         every: [1200, 2800], spread: [2, 4], size: [1, 3], peek: 0.03, maxPeeks: 3, reportW: 0.8, peekW: 0.4, edge: 2, chase: 0.6 },
    value:    { label: 'fundamentals',       every: [3500, 7000], spread: [1, 2], size: [2, 4], peek: 0.12, maxPeeks: 8, reportW: 2.5, peekW: 0.8, edge: 4, chase: 0 },
    holder:   { label: 'patient holder',     every: [14000, 30000], spread: [3, 6], size: [1, 2], peek: 0.08, maxPeeks: 3, reportW: 1.5, peekW: 0.6, edge: 8, chase: 0 },
    research: { label: 'researcher',         every: [2500, 5000], spread: [2, 3], size: [1, 3], peek: 0.5, maxPeeks: 30, reportW: 1.2, peekW: 1.4, edge: 4, chase: 0 },
    options:  { label: 'options trader',     every: [2000, 4000], spread: [1, 3], size: [1, 2], peek: 0.25, maxPeeks: 12, reportW: 2, peekW: 1.1, edge: 3, chase: 0 },
    equity:   { label: 'equity specialist',  every: [1500, 3000], spread: [1, 2], size: [2, 4], peek: 0.2, maxPeeks: 12, reportW: 2.2, peekW: 1.2, edge: 2, chase: 0 },
    bonds:    { label: 'fixed income',       every: [2000, 4000], spread: [1, 2], size: [2, 3], peek: 0.15, maxPeeks: 8, reportW: 2, peekW: 1, edge: 4, chase: 0, yield: [0.04, 0.12] },
    dealer:   { label: 'deal maker',         every: [3000, 6000], spread: [2, 3], size: [1, 3], peek: 0.15, maxPeeks: 8, reportW: 2, peekW: 1, edge: 4, chase: 0 }
  };
  // Which personalities a table needs for the features switched on, most important first.
  function neededKinds(game) {
    var out = [];
    if (game.options) out.push('options');
    if (game.bonds || game.lending) out.push('bonds');
    if (game.dealsOn) out.push('dealer');
    return out;
  }
  function kindAllowed(game, kind) {
    if (kind === 'options') return !!game.options;
    if (kind === 'bonds') return !!(game.bonds || game.lending);
    if (kind === 'dealer') return !!game.dealsOn;
    return true;
  }
  var KIND_ORDER = ['maker', 'trader', 'equity', 'value', 'research', 'holder', 'maker', 'trader', 'value', 'equity', 'research', 'holder'];
  function between(rng, r) { return r[0] + rng() * (r[1] - r[0]); }

  function addBot(game, kind) {
    var rng = rngFor(game);
    var bots = game.order.filter(function (id) { return game.players[id].bot; });
    if (bots.length >= MAX_BOTS) return null;
    var used = bots.map(function (id) { return game.players[id].name; });
    var n = 0; while (used.indexOf(BOT_NAMES[n] + ' (bot)') >= 0) n++;
    kind = BOT_KINDS[kind] && kindAllowed(game, kind) ? kind : KIND_ORDER[bots.length % KIND_ORDER.length];
    var k = BOT_KINDS[kind];
    var id = 'bot' + (n + 1) + '-' + Math.floor(rng() * 1e6);
    var r = addPlayer(game, id, BOT_NAMES[n] + ' (bot)', BOT_COLORS[n], true);
    if (!r.ok) return null;
    r.player.kind = kind;
    r.player.style = {
      bias: (rng() - 0.5) * 6,
      every: between(rng, k.every),
      spread: Math.round(between(rng, k.spread)),
      size: [k.size[0], k.size[1]],
      peek: k.peek * (0.6 + rng() * 0.8),
      maxPeeks: k.maxPeeks,
      reportW: k.reportW * (0.7 + rng() * 0.6),
      peekW: k.peekW * (0.7 + rng() * 0.6),
      edge: k.edge === 99 ? 99 : k.edge + Math.round(rng() * 3),
      chase: k.chase * (0.6 + rng() * 0.8),
      yield: k.yield ? between(rng, k.yield) : 0.08
    };
    // About a third of bots get a second personality.
    if (rng() < 0.35) {
      var pool = Object.keys(BOT_KINDS).filter(function (k2) { return k2 !== kind && kindAllowed(game, k2); });
      r.player.kind2 = pool[Math.floor(rng() * pool.length)];
    }
    fitBots(game);
    return r.player;
  }
  function removeBots(game) {
    game.order.filter(function (id) { return game.players[id].bot; }).forEach(function (id) { removePlayer(game, id); });
  }

  // What a bot believes a company is worth, from public releases and its own peeks.
  // Cards in a company's stack at a moment: ten, or nine once its dividend card has gone.
  function stackSizeAt(game, co, t) {
    var n = 10;
    game.news.forEach(function (x) { if (x.kind === 'dividend' && x.co === co && x.value > 0 && x.t <= t) n -= 1; });
    return n;
  }
  // What a bot believes the cards in a company's stack add up to, from public releases and its own peeks.
  function botEstimate(game, p, co, raw) {
    var st = p.style || { reportW: 1.5, peekW: 0.8, bias: 0 }, est = 0, w = 0;
    function add(v, weight, t) {
      // Earnings released later shift it; a dividend paid later takes its card away.
      var adj = 0;
      game.news.forEach(function (n) {
        if (n.co !== co || n.t <= t) return;
        if (n.kind === 'earnings') adj += n.value;
        if (n.kind === 'dividend') adj -= n.value;
      });
      est += (v + adj) * weight; w += weight;
    }
    add(40, 1, -1);
    game.news.forEach(function (n) { if (n.kind === 'report' && n.co === co) add((n.value - 20) * stackSizeAt(game, co, n.t) / 5, st.reportW, n.t - 0.5); });
    p.peeks.forEach(function (k) { if (k.co === co) add(sumCards(k.cards) * stackSizeAt(game, co, k.t) / 3, st.peekW, k.t); });
    return raw ? est / w + st.bias : Math.max(0, est / w + st.bias);
  }
  // A bond is worth $10 times the chance the company ends above $0.
  function bondFair(game, p, co) {
    var mu = botEstimate(game, p, co, true), sd = botSigma(game, p, co), v = 0;
    GRID.forEach(function (g) { v += g[1] * bondPayout(mu + g[0] * sd); });
    return v;
  }
  // How a bot values a bundle in a deal: shares at its estimate, bonds at their fair price, cash at face.
  function bundleWorth(game, p, b) {
    var v = b.c;
    b.s.forEach(function (n, i) { if (n) v += n * botEstimate(game, p, i); });
    b.b.forEach(function (n, i) { if (n) v += n * bondFair(game, p, i); });
    return v;
  }
  function botAnswerDeals(game, id) {
    var p = game.players[id];
    game.deals.filter(function (d) { return d.to === id && game.elapsed - d.t > 1500; }).forEach(function (d) {
      var gain = bundleWorth(game, p, d.give) - bundleWorth(game, p, d.get);
      // The deal maker takes thinner deals; the equity specialist wants more to take bonds.
      var need = hasKind(p, 'dealer') ? 1 : 3;
      if (p.kind === 'equity' && (d.give.b.some(Boolean) || d.get.b.some(Boolean))) need = 6; // wary of bonds
      var r = gain >= need ? acceptDeal(game, id, d.id) : null;
      if (!r || !r.ok) declineDeal(game, id, d.id);
    });
  }

  // ---- how a bot prices an option ----------------------------------------
  function divPending(game, co) { return game.divCos.indexOf(co) >= 0 && !divDone(game); }
  // The dividend a company is likely to pay: its lowest positive card, usually small.
  function expectedDividend(game, p, co) {
    var guess = 7;
    p.peeks.forEach(function (k) { if (k.co === co) k.cards.forEach(function (c) { if (cardValue(c) > 0) guess = Math.min(guess, cardValue(c)); }); });
    return guess;
  }
  // How unsure a bot is about a company's total: each unseen card has a spread of about $14.
  function botSigma(game, p, co) {
    var reports = game.news.filter(function (n) { return n.kind === 'report' && n.co === co; }).length;
    var peeks = p.peeks.filter(function (k) { return k.co === co; }).length;
    return 13.9 * Math.sqrt(Math.max(1.5, 10 - 2.5 * reports - 0.6 * peeks));
  }
  var GRID = (function () { var g = []; for (var i = -40; i <= 40; i++) { var z = i / 10; g.push([z, Math.exp(-z * z / 2)]); } var t = g.reduce(function (a, x) { return a + x[1]; }, 0); return g.map(function (x) { return [x[0], x[1] / t]; }); })();
  // Fair premium: the expected payoff under a normal guess at the share's value after any dividend,
  // with shares never worth less than $0. The halfway expiry is valued on what will be known by then.
  function optionFair(game, p, key) {
    var s = parseKey(key); if (!s) return 0;
    var mu = botEstimate(game, p, s.co);
    if (divPending(game, s.co)) mu -= expectedDividend(game, p, s.co); // dividends are paid before the halfway expiry, and leave the stack
    var sd = botSigma(game, p, s.co) * (s.x === 'm' ? 0.65 : 1);
    var v = 0;
    GRID.forEach(function (g) {
      var x = Math.max(0, mu + g[0] * sd);
      v += g[1] * (s.t === 'C' ? Math.max(0, x - s.k) : Math.max(0, s.k - x));
    });
    if (game.american) {
      // An American option is worth at least exercising it now, and a call can be exercised before the dividend to collect it.
      var now = botEstimate(game, p, s.co);
      v = Math.max(v, s.t === 'C' ? now - s.k : s.k - now);
    }
    return v;
  }
  // The same fair value, worked out on a player's own screen from what they can see: public news and their own peeks.
  function viewOptionFair(pub, priv, key) {
    if (!pub) return 0;
    var kinds = { r: 'report', d: 'dividend', e: 'earnings', x: 'exercise' };
    var shim = {
      news: (pub.nw || []).map(function (n) { return { t: n[0], kind: kinds[n[1]] || 'other', co: n[1] === 'x' ? -1 : n[2], value: n[3] }; }),
      divCos: pub.dv || [], american: !!pub.am,
      schedule: (pub.sc || []).map(function (e) { return { at: e[0], kind: e[1] }; }), done: (pub.dn || []).map(Boolean)
    };
    var p = { style: { reportW: 1.5, peekW: 1, bias: 0 }, peeks: ((priv && priv.k) || []).map(function (k) { return { co: k[0], t: k[1], cards: k[2] }; }) };
    return Math.round(optionFair(shim, p, key) * 100) / 100;
  }

  // A bot holding American calls exercises just before a dividend when collecting it is worth more than holding on.
  function botEarlyExercise(game, p, id) {
    if (!game.american) return;
    var divAt = -1;
    game.schedule.forEach(function (e, i) { if (e.kind === 'div' && !game.done[i]) divAt = e.at * game.durMs; });
    var soon = divAt >= 0 && divAt - game.elapsed < 15000;
    Object.keys(p.opos).forEach(function (key) {
      var s = parseKey(key); if (!s || p.opos[key] <= 0 || s.t !== 'C' || !soon || !divPending(game, s.co)) return;
      var est = botEstimate(game, p, s.co);
      var euro = 0, mu = est - expectedDividend(game, p, s.co), sd = botSigma(game, p, s.co) * (s.x === 'm' ? 0.65 : 1);
      GRID.forEach(function (g) { euro += g[1] * Math.max(0, Math.max(0, mu + g[0] * sd) - s.k); });
      if (est - s.k > euro + 0.5) exerciseNow(game, id, key, p.opos[key]);
    });
  }

  function optionBotAct(game, id, rng) {
    var p = game.players[id], st = p.style;
    var co = Math.floor(rng() * game.nCo);
    var x = midDone(game) || rng() < 0.4 ? 'e' : 'm';
    var mu = botEstimate(game, p, co) - (divPending(game, co) ? expectedDividend(game, p, co) : 0);
    var k = Math.max(0, Math.min(MAX_STRIKE, 5 * Math.round((mu + (rng() - 0.5) * 20) / 5)));
    var t = rng() < 0.5 ? 'C' : 'P';
    var key = seriesKey(co, t, k, x);
    var fair = optionFair(game, p, key);
    var book = game.obooks[key];
    if (book) { book.bids = book.bids.filter(function (o) { return o.p !== id; }); book.asks = book.asks.filter(function (o) { return o.p !== id; }); }
    var bb = book && book.bids[0], ba = book && book.asks[0];
    var q = size(rng, st);
    if (ba && ba.price <= fair - st.edge) placeOption(game, id, { co: co, t: t, k: k, x: x, side: 'buy', type: 'market', qty: q });
    else if (bb && bb.price >= fair + st.edge) placeOption(game, id, { co: co, t: t, k: k, x: x, side: 'sell', type: 'market', qty: q });
    var bid = Math.max(0, Math.floor(fair - st.spread)), ask = Math.max(1, Math.ceil(fair + st.spread));
    if (bid >= 1) placeOption(game, id, { co: co, t: t, k: k, x: x, side: 'buy', type: 'limit', qty: q, price: bid });
    placeOption(game, id, { co: co, t: t, k: k, x: x, side: 'sell', type: 'limit', qty: q, price: ask });
    botEarlyExercise(game, p, id);
    // Decide the halfway exercises from its own estimate.
    Object.keys(p.opos).forEach(function (kk) { var s2 = parseKey(kk); if (s2 && s2.x === 'm' && p.opos[kk] > 0) { var est = botEstimate(game, p, s2.co) - (divPending(game, s2.co) ? expectedDividend(game, p, s2.co) : 0); p.ex[kk] = (s2.t === 'C' ? est > s2.k : est < s2.k) ? 1 : 0; } });
  }

  // Each feature switched on gets one bot that specialises in it (options trader, fixed income, deal maker),
  // most important first when there are few bots. A bot whose feature is switched off goes back to an everyday style.
  function fitBots(game) {
    var bots = game.order.filter(function (id) { return game.players[id].bot; }).map(function (id) { return game.players[id]; });
    bots.forEach(function (b, i) {
      if (!kindAllowed(game, b.kind)) restyle(game, b, KIND_ORDER[i % KIND_ORDER.length]);
      if (b.kind2 && (!kindAllowed(game, b.kind2) || b.kind2 === b.kind)) b.kind2 = undefined;
    });
    var need = neededKinds(game), special = {};
    need.forEach(function (k) { special[k] = 1; });
    need.forEach(function (k) {
      if (bots.some(function (b) { return b.kind === k; })) return;
      // Take the newest bot without a specialty, keeping the equity specialist if another bot can go.
      var free = bots.filter(function (b) { return !special[b.kind]; });
      var pick = free.filter(function (b) { return b.kind !== 'equity'; }).pop() || free.pop();
      if (pick) restyle(game, pick, k);
    });
    // Once the specialists are seated, a table with room for it also gets an equity specialist.
    if (!bots.some(function (b) { return b.kind === 'equity'; })) {
      var spare = bots.filter(function (b) { return !special[b.kind]; });
      if (spare.length >= 2) restyle(game, spare[spare.length - 1], 'equity');
    }
  }
  function restyle(game, p, kind) {
    var rng = rngFor(game), k = BOT_KINDS[kind];
    p.kind = kind;
    p.style = { bias: (rng() - 0.5) * 4, every: between(rng, k.every), spread: Math.round(between(rng, k.spread)), size: [k.size[0], k.size[1]], peek: k.peek, maxPeeks: k.maxPeeks, reportW: k.reportW, peekW: k.peekW, edge: k.edge, chase: k.chase, yield: k.yield ? between(rng, k.yield) : 0.08 };
  }

  function size(rng, st) { return st.size[0] + Math.floor(rng() * (st.size[1] - st.size[0] + 1)); }

  // ---- fixed income bot ---------------------------------------------------
  // What a $10 note from this borrower is worth: the borrower's assets after the bank is repaid, with a spread
  // that grows with how much stock they hold, against everything they owe other players.
  function noteFair(game, p, issuer) {
    var B = game.players[issuer]; if (!B) return 0;
    var owed = notesOwed(game, issuer) + NOTE_FACE;            // as if it lent one more note
    var assets = netWorth(game, B) + notesOwed(game, issuer);  // net worth before the notes they owe
    var gross = 0;
    B.h.forEach(function (n, i) { gross += Math.abs(n) * Math.max(10, game.last[i]); });
    var sd = 25 + 0.18 * gross, v = 0;
    GRID.forEach(function (g) { v += g[1] * Math.max(0, Math.min(1, (assets + g[0] * sd) / owed)); });
    return NOTE_FACE * v;
  }
  // Quote one company's bond around the bot's own value, and take a price that's clearly off.
  function bondQuote(game, id, rng, co, tight) {
    var p = game.players[id], st = p.style;
    var bf = bondFair(game, p, co), bb = game.bbooks[co], w = tight ? 0.4 : 0.75;
    bb.bids = bb.bids.filter(function (o) { return o.p !== id; }); bb.asks = bb.asks.filter(function (o) { return o.p !== id; });
    if (bb.asks[0] && bb.asks[0].price <= bf - w - 0.35) placeBond(game, id, { co: co, side: 'buy', type: 'market', qty: tight ? 2 : 1 });
    else if (bb.bids[0] && bb.bids[0].price >= bf + w + 0.35 && p.bonds[co] > 0) placeBond(game, id, { co: co, side: 'sell', type: 'market', qty: Math.min(tight ? 2 : 1, p.bonds[co]) });
    var q = tight ? size(rng, st) : 1 + Math.floor(rng() * 2);
    var bbid = Math.floor((bf - w) * 4) / 4;
    if (bbid >= 0.25) placeBond(game, id, { co: co, side: 'buy', type: 'limit', qty: q, price: bbid });
    var canSell = tight ? p.bonds[co] + 3 : p.bonds[co];   // the fixed income bot will go a little short
    if (canSell > 0) placeBond(game, id, { co: co, side: 'sell', type: 'limit', qty: Math.min(q, canSell), price: Math.min(BOND_FACE, Math.ceil((bf + w) * 4) / 4) });
  }
  // Lend to players: bid for their notes at a price that earns the bot's target interest after the risk of default,
  // take requests priced at or under that, and sell loans it holds when someone pays more than they're worth to it.
  // Specialists lend up to 20 notes per borrower and $400 in all; other bots up to 6 notes and $120.
  function lendAct(game, id, rng, big) {
    var p = game.players[id], st = p.style, perB = big ? 20 : 6, cap = big ? 400 : 120, lent = 0;
    var y = big ? st.yield : Math.max(st.yield || 0.08, 0.1);
    Object.keys(p.npos).forEach(function (k) { if (p.npos[k] > 0) lent += p.npos[k] * NOTE_FACE; });
    // Bots only lend to other bots that are asking to borrow, which keeps the loan list short.
    var targets = game.order.filter(function (iss) { var B = game.players[iss]; return iss !== id && B && (!B.bot || (game.nbooks[iss] && game.nbooks[iss].asks.some(function (o) { return o.p === iss; }))); });
    if (!big && targets.length) targets = [targets[Math.floor(rng() * targets.length)]];
    targets.forEach(function (iss) {
      var book = game.nbooks[iss] || (game.nbooks[iss] = { bids: [], asks: [] });
      book.bids = book.bids.filter(function (o) { return o.p !== id; }); book.asks = book.asks.filter(function (o) { return o.p !== id; });
      var fair = noteFair(game, p, iss), held = p.npos[iss] || 0;
      var bid = Math.floor(fair / (1 + y) * 4) / 4;
      if (held > 0 && book.bids[0] && book.bids[0].price >= fair) { placeNote(game, id, { issuer: iss, side: 'sell', type: 'market', qty: Math.min(held, book.bids[0].qty) }); return; }
      if (held >= perB || lent >= cap || bid < 1) return;
      var room = Math.min(5, perB - held, Math.floor((cap - lent) / NOTE_FACE));
      if (room < 1) return;
      if (book.asks[0] && book.asks[0].p !== id && book.asks[0].price <= bid) {
        var r = placeNote(game, id, { issuer: iss, side: 'buy', type: 'limit', qty: Math.min(room, book.asks[0].qty), price: bid });
        if (r.filled) { lent += r.filled * NOTE_FACE; room -= r.filled; }
      }
      if (room > 0) placeNote(game, id, { issuer: iss, side: 'buy', type: 'limit', qty: room, price: bid });
    });
  }
  // Bots borrow too: they take a loan offered to them when the interest is low enough, and now and then ask to borrow.
  // Each keeps what it owes other players to $150.
  function borrowAct(game, id, rng) {
    var p = game.players[id], owed = notesOwed(game, id), room = Math.floor((150 - owed) / NOTE_FACE);
    if (room < 1) return;
    var book = game.nbooks[id] || (game.nbooks[id] = { bids: [], asks: [] });
    book.asks = book.asks.filter(function (o) { return o.p !== id; });
    if (takeLoanOffer(game, id)) return;
    if (rng() < 0.5) placeNote(game, id, { issuer: id, side: 'sell', type: 'limit', qty: Math.min(room, 2 + Math.floor(rng() * 4)), price: Math.round((8.5 + rng() * 0.9) * 4) / 4 });
  }
  // A bot takes a loan someone offers it when the interest is at or under what it will pay (about 11 to 18%).
  function takeLoanOffer(game, id) {
    var p = game.players[id], owed = notesOwed(game, id), room = Math.floor((150 - owed) / NOTE_FACE);
    var book = game.nbooks[id], bb = book && book.bids[0];
    if (room < 1 || !bb || bb.p === id || p.kind === 'bonds') return false;
    var min = p.kind === 'dealer' || p.kind === 'trader' ? 8.5 : 9;
    if (bb.price < min) return false;
    return placeNote(game, id, { issuer: id, side: 'sell', type: 'limit', qty: Math.min(room, bb.qty, 5), price: bb.price }).filled > 0;
  }
  function fixedIncomeAct(game, id, rng) {
    if (game.bonds) for (var co = 0; co < game.nCo; co++) bondQuote(game, id, rng, co, true);
    if (game.lending) lendAct(game, id, rng, true);
  }

  // ---- deals any bot can send ---------------------------------------------
  // Offers it thinks are good for it but still fair enough to take: cash for a share it thinks is cheap,
  // a share it thinks is dear for cash, a swap of one company for another, or bonds for cash. It withdraws
  // offers nobody answers. The deal maker sends far more of these than other bots.
  function dealerAct(game, id, rng) {
    var p = game.players[id], dealer = hasKind(p, 'dealer');
    var maxOpen = dealer ? 2 : 1, gap = dealer ? 45000 : 150000;
    var mine = game.deals.filter(function (d) { return d.from === id; });
    mine.forEach(function (d) { if (game.elapsed - d.t > (dealer ? 30000 : 40000)) declineDeal(game, id, d.id); });
    mine = game.deals.filter(function (d) { return d.from === id; });
    if (mine.length >= maxOpen) return;
    // A wait between offers to the same player, so nobody gets flooded with popups.
    p.dealAt = p.dealAt || {};
    // Across all bots, a person gets at most one new offer every 20 seconds, and never more than 2 waiting from bots.
    game.botDealAt = game.botDealAt || {};
    var humans = game.order.filter(function (x) {
      var q = game.players[x];
      if (q.bot || game.elapsed - (p.dealAt[x] || -1e9) < gap || game.elapsed - (game.botDealAt[x] || -1e9) < 20000) return false;
      var waiting = game.deals.filter(function (d) { return d.to === x && game.players[d.from] && game.players[d.from].bot; }).length;
      return waiting < 2 && !game.deals.some(function (d) { return d.from === id && d.to === x; });
    });
    // Bots also deal with each other now and then, which keeps their books moving.
    if (!humans.length || rng() < 0.2) humans = game.order.filter(function (x) { return x !== id && game.players[x].bot; });
    if (!humans.length) return;
    var to = humans[Math.floor(rng() * humans.length)], T = game.players[to];
    var gaps = [];
    for (var i = 0; i < game.nCo; i++) gaps.push({ i: i, gap: botEstimate(game, p, i) - Math.max(0, game.last[i]) });
    gaps.sort(function (a, b) { return b.gap - a.gap; });
    var cheap = gaps[0], dear = gaps[gaps.length - 1];
    var give = { c: 0, s: [], b: [] }, get = { c: 0, s: [], b: [] };
    var q = 1 + Math.floor(rng() * (dealer ? 3 : 2)), lim = dealer ? 2.5 : 3.5;
    if (cheap.gap > lim && dear.gap < -lim && T.h[cheap.i] >= q && p.h[dear.i] >= q && rng() < 0.4) {
      give.s[dear.i] = q; get.s[cheap.i] = q;        // swap
    } else if (cheap.gap > lim && T.h[cheap.i] >= q && rng() < 0.6) {
      get.s[cheap.i] = q; give.c = Math.round(q * (Math.max(0, game.last[cheap.i]) + Math.min(cheap.gap / 2, 6))); // pays a bit over the market
    } else if (dear.gap < -lim && p.h[dear.i] >= q) {
      give.s[dear.i] = q; get.c = Math.max(1, Math.round(q * (Math.max(0, game.last[dear.i]) + Math.max(dear.gap / 2, -6)))); // sells a bit under
    } else if (game.bonds) {
      var bi = Math.floor(rng() * game.nCo), bf = bondFair(game, p, bi);
      if (bf < 8.5 && p.bonds[bi] >= 2) { give.b[bi] = 2; get.c = Math.round(2 * (bf + 0.5)); }            // bonds it thinks are rich
      else if (bf > 9 && T.bonds[bi] >= 2) { get.b[bi] = 2; give.c = Math.round(2 * Math.min(BOND_FACE, bf - 0.25)); } // bonds it thinks are cheap
      else return;
    } else return;
    p.dealAt[to] = game.elapsed;
    if (!T.bot) game.botDealAt[to] = game.elapsed;
    proposeDeal(game, id, { to: to, give: give, get: get });
  }

  // How each personality spends its turns. Every bot does a bit of everything, leaning toward its specialty.
  var BOT_MIX = {
    maker:    { shares: 6, options: 1, bonds: 1.5, lend: 0.5, deal: 0.4 },
    trader:   { shares: 6, options: 1.5, bonds: 0.5, lend: 0.4, deal: 0.8 },
    value:    { shares: 5, options: 1, bonds: 1.5, lend: 1, deal: 0.8 },
    holder:   { shares: 5, options: 0.5, bonds: 1, lend: 1, deal: 0.5 },
    research: { shares: 5, options: 1, bonds: 0.6, lend: 0.5, deal: 0.5 },
    equity:   { shares: 9, options: 0.5, bonds: 0.4, lend: 0.3, deal: 0.5 },
    options:  { shares: 2, options: 7, bonds: 0.5, lend: 0.3, deal: 0.5 },
    bonds:    { shares: 2, options: 0.3, bonds: 4, lend: 4, deal: 0.5 },
    dealer:   { shares: 2.5, options: 0.5, bonds: 0.7, lend: 0.5, deal: 6 }
  };
  // Free peeks get used a lot; a $10 peek only now and then.
  function peekAppetite(cost) { return Math.min(2.5, 1.6 / (0.6 + Math.max(0, Number(cost) || 0))); }
  // A bot with two personalities blends them, about two parts its main style to one part the second.
  function mixOf(p) {
    var a = BOT_MIX[p.kind] || BOT_MIX.value, b = p.kind2 && BOT_MIX[p.kind2], out = {};
    for (var k in a) out[k] = b ? a[k] * 0.65 + b[k] * 0.35 * 1.4 : a[k];
    return out;
  }
  function hasKind(p, k) { return p.kind === k || p.kind2 === k; }
  function pickActivity(game, p, rng) {
    var mix = mixOf(p), on = { shares: true, options: game.options, bonds: game.bonds, lend: game.lending, deal: game.dealsOn };
    var total = 0, k;
    for (k in mix) if (on[k]) total += mix[k];
    var r = rng() * total;
    for (k in mix) if (on[k]) { r -= mix[k]; if (r <= 0) return k; }
    return 'shares';
  }

  function optionTake(game, id, rng) {
    var p = game.players[id];
    var keys = Object.keys(game.obooks).filter(function (k) { var b = game.obooks[k]; return b.bids.length || b.asks.length; });
    if (!keys.length) return false;
    var key = keys[Math.floor(rng() * keys.length)], ob = game.obooks[key], f = optionFair(game, p, key), sk = parseKey(key);
    var pick = { co: sk.co, t: sk.t, k: sk.k, x: sk.x, type: 'market', qty: 1 };
    if (ob.asks[0] && ob.asks[0].p !== id && ob.asks[0].price <= f - 2) { pick.side = 'buy'; placeOption(game, id, pick); return true; }
    if (ob.bids[0] && ob.bids[0].p !== id && ob.bids[0].price >= f + 2) { pick.side = 'sell'; placeOption(game, id, pick); return true; }
    return false;
  }

  function shareAct(game, id, rng, co) {
    var p = game.players[id], st = p.style;
    var book = game.books[co];
    var est = botEstimate(game, p, co);
    var h = game.hist[co];
    // Day traders follow the recent move as much as the fundamentals.
    if (st.chase && h.length > 2) est += st.chase * (h[h.length - 1] - h[Math.max(0, h.length - 4)]);
    // Market makers lean their quotes against what they already hold.
    if (p.kind === 'maker') est -= (p.h[co] - START_SHARES) * 0.8;
    est = Math.max(0, Math.round(est));
    book.bids = book.bids.filter(function (o) { return o.p !== id; });
    book.asks = book.asks.filter(function (o) { return o.p !== id; });
    var bb = book.bids[0], ba = book.asks[0];
    var took = false;
    if (st.edge < 99) {
      if (ba && ba.price <= est - st.edge) { placeOrder(game, id, { co: co, side: 'buy', type: 'market', qty: size(rng, st) }); took = true; }
      else if (bb && bb.price >= est + st.edge) { placeOrder(game, id, { co: co, side: 'sell', type: 'market', qty: size(rng, st) }); took = true; }
    }
    if (p.kind === 'trader' && !took && rng() < 0.35) {
      // Now and then a day trader just jumps in.
      placeOrder(game, id, { co: co, side: rng() < 0.5 ? 'buy' : 'sell', type: 'market', qty: size(rng, st) });
      took = true;
    }
    if (p.kind === 'holder' && rng() < 0.6) return;     // mostly sits tight
    if (p.kind === 'value' && took) return;              // got what it wanted
    if (p.kind === 'trader' && took && rng() < 0.7) return;
    var half = st.spread;
    if (est - half >= MIN_PRICE) placeOrder(game, id, { co: co, side: 'buy', type: 'limit', qty: size(rng, st), price: est - half });
    placeOrder(game, id, { co: co, side: 'sell', type: 'limit', qty: size(rng, st), price: Math.max(MIN_PRICE, est + half) });
  }

  function botsAct(game, now) {
    if (game.status !== 'live') return false;
    var changed = false, rng = rngFor(game);
    game.order.forEach(function (id) {
      var p = game.players[id];
      if (!p || !p.bot || !p.style) return;
      if (game.deals && game.deals.length) botAnswerDeals(game, id);
      if (p.botNext > game.elapsed) return;
      var st = p.style;
      p.botNext = game.elapsed + st.every * (0.6 + rng() * 0.8);
      changed = true;
      var co = Math.floor(rng() * game.nCo);
      // Every bot researches a little: more when peeks are cheap, less when they're dear.
      var pk = Math.max(0.05, st.peek) * peekAppetite(game.peekCost), cap = Math.max(4, st.maxPeeks);
      if (p.kind2 === 'research') { pk *= 2.5; cap = 30; }
      if (game.peekCost <= 0.5) cap *= 2;
      if (rng() < pk && p.peekCount < cap && p.cash > -150) { peek(game, id, co); if (p.kind === 'research' && rng() < 0.7) return; }
      if (game.options && game.american) botEarlyExercise(game, p, id);
      if (game.lending && takeLoanOffer(game, id)) return;
      // Keep the share market open: a company with nobody bidding or selling gets quoted first.
      var thin = [];
      for (var ci = 0; ci < game.nCo; ci++) if (!game.books[ci].bids.length || !game.books[ci].asks.length) thin.push(ci);
      if (thin.length && rng() < 0.7) { shareAct(game, id, rng, thin[Math.floor(rng() * thin.length)]); return; }
      var what = pickActivity(game, p, rng);
      if (what === 'options') {
        if (hasKind(p, 'options') || rng() < 0.4) optionBotAct(game, id, rng);
        else if (!optionTake(game, id, rng)) shareAct(game, id, rng, co);
      } else if (what === 'bonds') {
        if (hasKind(p, 'bonds')) fixedIncomeAct(game, id, rng); else bondQuote(game, id, rng, co, false);
      } else if (what === 'lend') {
        if (!hasKind(p, 'bonds') && rng() < 0.45) borrowAct(game, id, rng); else lendAct(game, id, rng, hasKind(p, 'bonds'));
      } else if (what === 'deal') {
        dealerAct(game, id, rng);
      } else shareAct(game, id, rng, co);
    });
    return changed;
  }

  // ---- views sent over the network -----------------------------------------

  function depth(list, n) {
    var out = [];
    for (var i = 0; i < list.length && out.length <= n; i++) {
      var o = list[i];
      if (out.length && out[out.length - 1][0] === o.price) out[out.length - 1][1] += o.qty;
      else out.push([o.price, o.qty]);
    }
    return out.slice(0, n);
  }

  function publicView(game, opts) {
    opts = opts || {};
    var dep = opts.depth == null ? 5 : opts.depth, ntr = opts.trades == null ? 8 : opts.trades, nh = opts.hist == null ? 24 : opts.hist;
    var idx = {};
    game.order.forEach(function (id, i) { idx[id] = i; });
    var v = {
      g: game.code, s: game.status, r: remaining(game), d: game.durMs, rd: game.round, n: game.nCo, pc: game.peekCost,
      dv: game.divCos, op: game.options ? 1 : 0, am: game.american ? 1 : 0,
      mb: game.maxBorrow, dl: game.dealsOn ? 1 : 0, ln: game.lending ? 1 : 0, bd: game.bonds ? 1 : 0, bs: game.bondStart,
      sc: game.schedule.map(function (e) { return [Math.round(e.at * 10000) / 10000, e.kind, e.kind === 'earnings' ? e.co : e.round || 0]; }),
      dn: game.done.map(function (x) { return x ? 1 : 0; }),
      co: game.books.map(function (b, i) {
        return { l: game.last[i], v: game.vol[i], b: depth(b.bids, dep), a: depth(b.asks, dep), h: game.hist[i].slice(-nh), t: game.htime ? game.htime[i].slice(-nh) : undefined };
      }),
      nw: game.news.map(function (n) {
        if (n.kind === 'report') return [n.t, 'r', n.co, n.value, n.round];
        if (n.kind === 'dividend') return [n.t, 'd', n.co, n.value];
        if (n.kind === 'exercise') return [n.t, 'x', n.key, n.value];
        return [n.t, 'e', n.co, n.value];
      }),
      // Everyone sees each player's net worth, never their cash or shares.
      // Index 8 is everything the player has borrowed: from the bank and from other players.
      pl: game.order.map(function (id) { var p = game.players[id]; return [id, p.name, p.color, p.bot ? 1 : 0, p.trades, p.peekCount, netWorth(game, p), p.bot ? (p.kind || '') + (p.kind2 ? '+' + p.kind2 : '') : '', Math.round(debtOf(game, id) * 100) / 100]; }),
      tr: game.trades.slice(-ntr).map(function (t) { return [t.co, t.price, t.qty, idx[t.b] == null ? -1 : idx[t.b], idx[t.s] == null ? -1 : idx[t.s]]; })
    };
    if (game.bonds) {
      // Each company's bond: bids, offers, last price, bonds traded.
      v.bo = game.bbooks.map(function (b, i) { return [depth(b.bids, opts.bdepth == null ? 3 : opts.bdepth), depth(b.asks, opts.bdepth == null ? 3 : opts.bdepth), game.blast[i], game.bvol[i]]; });
    }
    if (game.lending) {
      // Each borrower with notes out or quoted: id, bids, offers, last price, notes outstanding.
      v.lo = Object.keys(game.nbooks).filter(function (iss) { return game.players[iss]; }).map(function (iss) {
        var b = game.nbooks[iss];
        return [iss, depth(b.bids, opts.ndepth == null ? 2 : opts.ndepth), depth(b.asks, opts.ndepth == null ? 2 : opts.ndepth), game.nlast[iss] == null ? null : game.nlast[iss], Math.max(0, -((game.players[iss].npos || {})[iss] || 0))];
      }).filter(function (r) { return r[1].length || r[2].length || r[3] != null || r[4]; }).slice(0, opts.nmax == null ? 30 : opts.nmax);
      // Each open loan order, so players see who wants to borrow and who offers to lend:
      // [side, borrower index, poster index, price per $10 note, notes]. A borrower's own sell is a request to borrow,
      // a bid is an offer to lend to that borrower, and a holder's sell is a loan for resale.
      v.lq = [];
      Object.keys(game.nbooks).forEach(function (iss) {
        if (!game.players[iss]) return;
        var b = game.nbooks[iss];
        b.asks.forEach(function (o) { v.lq.push(['s', idx[iss], idx[o.p], o.price, o.qty]); });
        b.bids.forEach(function (o) { v.lq.push(['b', idx[iss], idx[o.p], o.price, o.qty]); });
      });
      v.lq = v.lq.filter(function (r) { return r[1] != null && r[2] != null; }).slice(0, (opts.nmax == null ? 30 : opts.nmax) * 2);
    }
    if (game.options) {
      var odep = opts.odepth == null ? 3 : opts.odepth, omax = opts.oseries == null ? 40 : opts.oseries;
      var keys = Object.keys(game.obooks).sort(function (a, b) { return (game.ovol[b] || 0) - (game.ovol[a] || 0); }).slice(0, omax);
      // Each series: key, bids, offers, last premium, contracts traded.
      v.os = keys.map(function (key) { var b = game.obooks[key]; return [key, depth(b.bids, odep), depth(b.asks, odep), game.olast[key] == null ? null : game.olast[key], game.ovol[key] || 0]; });
      v.ot = game.otrades.slice(-(opts.otrades == null ? 6 : opts.otrades)).map(function (t) { return [t.key, t.price, t.qty, idx[t.b] == null ? -1 : idx[t.b], idx[t.s] == null ? -1 : idx[t.s]]; });
    }
    if (game.result && opts.results !== false) {
      v.res = {
        vals: game.result.values, raw: game.result.raw, mk: game.result.market, st: game.result.start,
        cards: game.companies.map(function (co) { return co.stack; }),
        dc: game.companies.map(function (co) { return co.divCard == null ? -1 : co.divCard; }),
        sw: game.companies.map(function (co) { return [co.removed, co.added]; }),
        rows: game.result.rows.map(function (r) { return [r.id, r.interest, r.total, r.trades, r.owed, r.paid, r.recv]; }),
        bp: game.result.raw.map(bondPayout)
      };
      var story = game.result.story;
      if (story && opts.charts !== false) {
        // Charts: times, then one row per player [index, net worth at market..., intrinsic...], thinned to fit.
        var pts = opts.pts || story.t.length, keep = [];
        for (var k = 0; k < pts; k++) keep.push(Math.round(k * (story.t.length - 1) / Math.max(1, pts - 1)));
        keep = keep.filter(function (x, i, a) { return a.indexOf(x) === i; });
        var who = game.result.rows.slice(0, opts.maxPl || 30).map(function (r) { return r.id; });
        v.res.ch = { t: keep.map(function (i) { return story.t[i]; }), p: who.filter(function (id) { return story.nw[id] && idx[id] != null; }).map(function (id) { return [idx[id], keep.map(function (i) { return story.nw[id][i]; }), keep.map(function (i) { return story.iv[id][i]; })]; }) };
        // Best trades: [kind, what, qty, price, winner index, loser index, gain]
        v.res.bt = story.best.slice(0, opts.maxBt || 10).map(function (r) {
          var x = r.x, what = x.k === 's' ? x.co : x.k === 'o' ? x.key : x.k === 'b' ? x.co : x.k === 'n' ? idx[x.iss] : [bundleText(game, x.give), bundleText(game, x.get)];
          var win = r.gain >= 0 ? x.b : x.s, lose = r.gain >= 0 ? x.s : x.b;
          return [x.k, what, x.qty || 0, x.price || 0, idx[win], idx[lose], Math.abs(r.gain), r.gain >= 0 ? 1 : 0];
        });
      }
    }
    if (game.history.length > 1 && opts.results !== false) {
      var tot = {};
      game.history.forEach(function (h) { h.rows.forEach(function (r) { tot[r.id] = (tot[r.id] || 0) + r.ret; }); });
      v.cum = Object.keys(tot).filter(function (id) { return game.players[id]; }).map(function (id) { return [id, Math.round(tot[id] * 10000) / 10000]; });
      v.nr = game.history.length;
    }
    return v;
  }

  // The close, sent on its own so a big table's results never crowd out the market state.
  function resultView(game, opts) {
    if (!game.result) return null;
    var v = publicView(game, Object.assign({ depth: 0, trades: 0, hist: 1 }, opts || {}));
    return { g: game.code, rd: game.round, res: v.res, cum: v.cum, nr: v.nr };
  }

  function privateView(game, pid) {
    var p = game.players[pid];
    if (!p) return null;
    var mine = [];
    game.books.forEach(function (b, i) {
      b.bids.forEach(function (o) { if (o.p === pid) mine.push([o.id, i, 'b', o.price, o.qty]); });
      b.asks.forEach(function (o) { if (o.p === pid) mine.push([o.id, i, 's', o.price, o.qty]); });
    });
    var omine = [];
    Object.keys(game.obooks).forEach(function (key) {
      var b = game.obooks[key];
      b.bids.forEach(function (o) { if (o.p === pid) omine.push([o.id, key, 'b', o.price, o.qty]); });
      b.asks.forEach(function (o) { if (o.p === pid) omine.push([o.id, key, 's', o.price, o.qty]); });
    });
    var ex = exposure(game, pid);
    var bmine = [];
    (game.bbooks || []).forEach(function (b, i) {
      b.bids.forEach(function (o) { if (o.p === pid) bmine.push([o.id, i, 'b', o.price, o.qty]); });
      b.asks.forEach(function (o) { if (o.p === pid) bmine.push([o.id, i, 's', o.price, o.qty]); });
    });
    var nmine = [];
    Object.keys(game.nbooks || {}).forEach(function (iss) {
      var b = game.nbooks[iss];
      b.bids.forEach(function (o) { if (o.p === pid) nmine.push([o.id, iss, 'b', o.price, o.qty]); });
      b.asks.forEach(function (o) { if (o.p === pid) nmine.push([o.id, iss, 's', o.price, o.qty]); });
    });
    // Who holds the notes I've issued.
    var holders = [];
    game.order.forEach(function (id) { var q = (game.players[id].npos || {})[pid]; if (id !== pid && q > 0) holders.push([id, q]); });
    var dealOut = function (d) { return [d.id, d.from, d.to, d.give, d.get]; };
    return {
      g: game.code, p: pid, rd: game.round, a: p.seq || 0, c: p.cash, h: p.h.slice(), o: mine.slice(0, 24),
      oo: omine.slice(0, 24), op: Object.keys(p.opos).map(function (key) { return [key, p.opos[key], p.ex[key] == null ? -1 : p.ex[key]]; }),
      room: { c: Math.round((ex.cash + ex.mb) * 100) / 100, s: ex.sh.map(function (x) { return x + MAX_SHORT; }) },
      k: p.peeks.slice(-30).map(function (k) { return [k.co, k.t, k.cards]; }),
      n: p.trades, pk: p.peekCount, nw: netWorth(game, p), lr: p.lastResult, nt: p.notes || [],
      bn: (p.bonds || []).slice(), bo: bmine.slice(0, 20), np: Object.keys(p.npos || {}).map(function (iss) { return [iss, p.npos[iss]]; }), no: nmine.slice(0, 20), nh: holders,
      di: (game.deals || []).filter(function (d) { return d.to === pid; }).map(dealOut), dq: (game.deals || []).filter(function (d) { return d.from === pid; }).map(dealOut)
    };
  }

  var api = {
    COMPANIES: COMPANIES, SCHEDULE: SCHEDULE, RANKS: RANKS, SUITS: SUITS, BOT_KINDS: BOT_KINDS, makeSchedule: makeSchedule,
    START_SHARES: START_SHARES, START_PRICE: START_PRICE, START_CASH: START_CASH,
    MAX_SHORT: MAX_SHORT, MAX_BORROW: MAX_BORROW, BORROW_RATE: BORROW_RATE, PEEK_COST: PEEK_COST, MAX_PEEK_COST: MAX_PEEK_COST,
    MAX_QTY: MAX_QTY, MAX_PLAYERS: MAX_PLAYERS, MAX_BOTS: MAX_BOTS, MIN_CO: MIN_CO, MAX_CO: MAX_CO, MIN_PRICE: MIN_PRICE, MAX_PRICE: MAX_PRICE,
    cardValue: cardValue, cardLabel: cardLabel, isBlack: isBlack, sumCards: sumCards, cardRank: cardRank, cardSuit: cardSuit,
    parseKey: parseKey, seriesKey: seriesKey, seriesLabel: seriesLabel, placeOption: placeOption, setExercise: setExercise,
    creditRating: creditRating, viewOptionFair: viewOptionFair, placeBond: placeBond, placeNote: placeNote, proposeDeal: proposeDeal, acceptDeal: acceptDeal, declineDeal: declineDeal, debtOf: debtOf, notesOwed: notesOwed,
    BOND_FACE: BOND_FACE, bondPayout: bondPayout, NOTE_FACE: NOTE_FACE, MAX_NOTES: MAX_NOTES, MAX_BORROW_SETTING: MAX_BORROW_SETTING,
    bondFair: bondFair,
    optionFair: optionFair, exposure: exposure, MAX_STRIKE: MAX_STRIKE, midDone: midDone, divDone: divDone, exerciseNow: exerciseNow,
    makeRng: makeRng, createGame: createGame, configure: configure, addPlayer: addPlayer, removePlayer: removePlayer,
    start: start, pause: pause, resume: resume, tick: tick, remaining: remaining, nextRound: nextRound,
    placeOrder: placeOrder, cancelOrder: cancelOrder, cancelAll: cancelAll, peek: peek, applyAction: applyAction,
    addBot: addBot, removeBots: removeBots, botsAct: botsAct, botEstimate: botEstimate, netWorth: netWorth, startValue: startValue,
    liquidationValues: liquidationValues, rawValues: rawValues, publicView: publicView, resultView: resultView, privateView: privateView, finish: finish
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Deckstreet = api;
})(typeof self !== 'undefined' ? self : this);
