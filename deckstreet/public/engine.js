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
  var MIN_PRICE = 0, MAX_PRICE = 300, MAX_QTY = 20;
  var MAX_PLAYERS = 30, MAX_BOTS = 12, MIN_CO = 2, MAX_CO = 8, MAX_PEEK_COST = 10;
  // Public releases, as a share of the game's length that has passed.
  // For a 25-minute market these land at 25:00, 20:00, 15:00, 12:00, 10:00 and 5:00 left.
  // With more or fewer companies the earnings spread evenly between 20% and 80% of the way through.
  function makeSchedule(n) {
    var ev = [{ at: 0, kind: 'report', round: 1 }, { at: 0.52, kind: 'report', round: 2 }];
    for (var i = 0; i < n; i++) ev.push({ at: n === 1 ? 0.5 : Math.round((0.2 + i * 0.6 / (n - 1)) * 1000) / 1000, kind: 'earnings', co: i });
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
      elapsed: 0,
      lastTick: null,
      round: 0,
      players: {},
      order: [],
      history: [],
      nextOrderId: 1
    };
    resetRound(game, true);
    return game;
  }

  function clampInt(v, lo, hi, d) { v = Math.round(Number(v)); return v >= lo && v <= hi ? v : d; }
  function clampNum(v, lo, hi, d) { v = Number(v); return v >= lo && v <= hi ? Math.round(v * 100) / 100 : d; }
  function cos(game) { return COMPANIES.slice(0, game.nCo); }

  // Settings the host can change before the market opens. Changing the number of companies re-deals the cards.
  function configure(game, cfg) {
    if (game.status !== 'lobby') return false;
    if (cfg.durMs != null) game.durMs = clampInt(cfg.durMs, 60000, 60 * 60000, game.durMs);
    if (cfg.peekCost != null) game.peekCost = clampNum(cfg.peekCost, 0, MAX_PEEK_COST, game.peekCost);
    if (cfg.nCo != null) {
      var n = clampInt(cfg.nCo, MIN_CO, MAX_CO, game.nCo);
      if (n !== game.nCo) { game.nCo = n; resetRound(game, false); }
    }
    return true;
  }

  function resetRound(game, bump) {
    var rng = rngFor(game);
    if (bump !== false) game.round += 1;
    game.schedule = makeSchedule(game.nCo);
    game.status = 'lobby';
    game.elapsed = 0;
    game.lastTick = null;
    game.done = game.schedule.map(function () { return false; });
    game.news = [];
    game.trades = [];
    game.result = null;
    game.companies = cos(game).map(function () {
      var deck = []; for (var c = 0; c < 52; c++) deck.push(c);
      var stack = sample(rng, deck, 10);
      var rest = deck.filter(function (c) { return stack.indexOf(c) < 0; });
      return { stack: stack, rest: rest, removed: [], added: [] };
    });
    game.books = cos(game).map(function () { return { bids: [], asks: [] }; });
    game.last = cos(game).map(function () { return START_PRICE; });
    game.hist = cos(game).map(function () { return [START_PRICE]; });
    game.vol = cos(game).map(function () { return 0; });
    Object.keys(game.players).forEach(function (id) { resetPlayer(game, game.players[id]); });
  }

  function startValue(game) { return START_CASH + START_SHARES * START_PRICE * game.nCo; }

  function resetPlayer(game, p) {
    p.cash = START_CASH;
    p.h = cos(game).map(function () { return START_SHARES; });
    p.trades = 0;
    p.peeks = [];
    p.peekCount = 0;
    p.lastResult = null;
    p.botNext = 0;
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
  function rawValues(game) { return game.companies.map(function (co) { return sumCards(co.stack); }); }
  function liquidationValues(game) { return rawValues(game).map(function (v) { return Math.max(0, v); }); }
  function interestOn(cash) { return cash < 0 ? Math.round(-cash * BORROW_RATE * 100) / 100 : 0; }
  // Net worth during play: cash (less interest owed) plus shares at their last traded price.
  function netWorth(game, p) {
    var v = p.cash - interestOn(p.cash);
    for (var i = 0; i < p.h.length; i++) v += p.h[i] * Math.max(0, game.last[i]);
    return Math.round(v * 100) / 100;
  }

  function finish(game) {
    game.elapsed = game.durMs;
    game.status = 'over';
    game.books.forEach(function (b) { b.bids = []; b.asks = []; });
    var vals = liquidationValues(game);
    var start = startValue(game);
    var market = START_CASH + vals.reduce(function (s, v) { return s + START_SHARES * v; }, 0);
    var rows = game.order.map(function (id) {
      var p = game.players[id];
      var interest = interestOn(p.cash);
      var stock = p.h.reduce(function (s, n, i) { return s + n * vals[i]; }, 0);
      var total = Math.round((p.cash - interest + stock) * 100) / 100;
      return { id: id, name: p.name, color: p.color, bot: p.bot, cash: p.cash, interest: interest, h: p.h.slice(), stock: stock, total: total, ret: total / start - 1, trades: p.trades, peeks: p.peekCount };
    });
    // Everyone has to trade at least once: players who never traded rank after those who did.
    rows.sort(function (a, b) { return ((b.trades > 0) - (a.trades > 0)) || (b.total - a.total); });
    rows.forEach(function (r, i) { r.rank = i + 1; });
    game.result = { values: vals, raw: rawValues(game), market: market, marketRet: market / start - 1, start: start, rows: rows };
    game.history.push({ round: game.round, rows: rows.map(function (r) { return { id: r.id, name: r.name, ret: r.ret, total: r.total, rank: r.rank }; }), marketRet: market / start - 1 });
  }

  function nextRound(game) {
    if (game.status !== 'over') return false;
    resetRound(game);
    return true;
  }

  // ---- trading -----------------------------------------------------------

  function restingCommit(game, pid) {
    var buyCash = 0, sellQty = game.books.map(function () { return 0; }), buyQty = game.books.map(function () { return 0; });
    game.books.forEach(function (b, i) {
      b.bids.forEach(function (o) { if (o.p === pid) { buyCash += o.price * o.qty; buyQty[i] += o.qty; } });
      b.asks.forEach(function (o) { if (o.p === pid) sellQty[i] += o.qty; });
    });
    return { buyCash: buyCash, sellQty: sellQty, buyQty: buyQty };
  }

  // Largest quantity this player can trade right now at this price without breaking the limits.
  function maxFill(p, co, side, price) {
    if (side === 'buy') {
      if (price <= 0) return MAX_QTY * 10;
      return Math.max(0, Math.floor((p.cash + MAX_BORROW) / price + 1e-9));
    }
    if (price < 0) return Math.max(0, Math.floor((p.cash + MAX_BORROW) / -price + 1e-9)) ;
    return Math.max(0, p.h[co] + MAX_SHORT);
  }

  function insert(list, o, better) {
    var i = 0;
    while (i < list.length && !better(o, list[i])) i++;
    list.splice(i, 0, o);
  }
  var bidBetter = function (a, b) { return a.price > b.price; };
  var askBetter = function (a, b) { return a.price < b.price; };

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
    var name = COMPANIES[co].name;

    // Check the limits as if the whole order filled, counting the player's other resting orders.
    var c = restingCommit(game, pid);
    if (side === 'sell' && p.h[co] - c.sellQty[co] - qty < -MAX_SHORT)
      return { ok: false, msg: 'That would take you below -' + MAX_SHORT + ' ' + name + ' shares (counting your open sell orders).' };
    if (side === 'buy' && type === 'limit' && p.cash - c.buyCash - qty * price < -MAX_BORROW)
      return { ok: false, msg: 'Not enough cash: you can borrow down to -$' + MAX_BORROW + ' (counting your open buy orders).' };

    var book = game.books[co], opp = side === 'buy' ? book.asks : book.bids;
    var left = qty, fills = [];
    while (left > 0 && opp.length) {
      var best = opp[0];
      if (type === 'limit' && (side === 'buy' ? best.price > price : best.price < price)) break;
      if (best.p === pid) { opp.shift(); continue; } // never trade with yourself: drop your own crossing order
      var maker = game.players[best.p];
      if (!maker) { opp.shift(); continue; }
      var makerSide = side === 'buy' ? 'sell' : 'buy';
      var q = Math.min(left, best.qty, maxFill(maker, co, makerSide, best.price));
      if (q <= 0) { opp.shift(); continue; }       // the resting order can no longer be honoured
      var qt = Math.min(q, maxFill(p, co, side, best.price));
      if (qt <= 0) break;                           // the taker has run out of room
      execute(game, co, best.price, qt, side === 'buy' ? pid : best.p, side === 'buy' ? best.p : pid);
      fills.push([best.price, qt]);
      left -= qt;
      best.qty -= qt;
      if (best.qty <= 0) opp.shift();
      if (qt < q) break;
    }
    var msg;
    var filled = qty - left;
    var avg = filled ? fills.reduce(function (s, f) { return s + f[0] * f[1]; }, 0) / filled : 0;
    var verb = side === 'buy' ? 'Bought' : 'Sold';
    if (left > 0 && type === 'limit') {
      var ro = { id: game.nextOrderId++, p: pid, side: side, price: price, qty: left, t: game.elapsed };
      insert(side === 'buy' ? book.bids : book.asks, ro, side === 'buy' ? bidBetter : askBetter);
      msg = (filled ? verb + ' ' + filled + ' ' + name + ' at ' + money(avg) + '; ' : '') +
        (side === 'buy' ? 'bid' : 'offer') + ' for ' + left + ' at ' + money(price) + ' is in the book.';
    } else if (filled) {
      msg = verb + ' ' + filled + ' ' + name + ' at ' + money(avg) + (left ? ' (' + left + ' could not fill).' : '.');
    } else {
      msg = 'Nothing filled: ' + (opp.length ? 'you have no room left within the limits.' : 'nobody is ' + (side === 'buy' ? 'selling' : 'buying') + ' ' + name + ' right now. Try a limit order.');
    }
    return { ok: filled > 0 || (left > 0 && type === 'limit'), msg: msg, filled: filled };
  }

  function fmt(n) { return Math.round(n * 100) / 100; }
  function money(n) { n = fmt(n); return (n < 0 ? '\u2212$' : '$') + Math.abs(n); }

  function execute(game, co, price, qty, buyerId, sellerId) {
    var b = game.players[buyerId], s = game.players[sellerId];
    b.cash -= price * qty; b.h[co] += qty; b.trades += 1;
    s.cash += price * qty; s.h[co] -= qty; s.trades += 1;
    game.last[co] = price;
    game.vol[co] += qty;
    game.hist[co].push(price);
    if (game.hist[co].length > 40) game.hist[co].shift();
    game.trades.push({ co: co, price: price, qty: qty, b: buyerId, s: sellerId, t: game.elapsed });
    if (game.trades.length > 60) game.trades.shift();
  }

  function cancelOrder(game, pid, orderId) {
    for (var i = 0; i < game.books.length; i++) {
      var b = game.books[i];
      var lists = [b.bids, b.asks];
      for (var j = 0; j < 2; j++) {
        var k = lists[j].findIndex(function (o) { return o.id === orderId && o.p === pid; });
        if (k >= 0) { lists[j].splice(k, 1); return { ok: true, msg: 'Order cancelled.' }; }
      }
    }
    return { ok: false, msg: 'That order is already gone.' };
  }

  function cancelAll(game, pid) {
    game.books.forEach(function (b) {
      b.bids = b.bids.filter(function (o) { return o.p !== pid; });
      b.asks = b.asks.filter(function (o) { return o.p !== pid; });
    });
  }

  function peek(game, pid, co) {
    var p = game.players[pid];
    if (!p) return { ok: false, msg: 'You are not seated at this table.' };
    if (game.status !== 'live') return { ok: false, msg: 'You can peek only while the market is open.' };
    co = co | 0;
    if (!(co >= 0 && co < game.nCo)) return { ok: false, msg: 'Unknown company.' };
    var cost = game.peekCost;
    var c = restingCommit(game, pid);
    if (p.cash - c.buyCash - cost < -MAX_BORROW) return { ok: false, msg: 'Not enough cash for a peek.' };
    var rng = rngFor(game);
    var cards = sample(rng, game.companies[co].stack, 3);
    p.cash -= cost;
    p.peekCount += 1;
    p.peeks.push({ co: co, cards: cards, t: game.elapsed });
    if (p.peeks.length > 30) p.peeks.shift();
    return { ok: true, msg: 'Peek at ' + COMPANIES[co].name + ': ' + cards.map(cardLabel).join(' ') + ' (' + (sumCards(cards) >= 0 ? '+' : '') + sumCards(cards) + ').', cards: cards };
  }

  // An action as a player sends it over the network: {s: seq, t: 'o'|'x'|'k', ...}
  function applyAction(game, pid, a) {
    var p = game.players[pid];
    if (!p || !a || typeof a !== 'object') return null;
    var s = Number(a.s);
    if (!(s > (p.seq || 0))) return null;
    p.seq = s;
    var r;
    if (a.t === 'o') r = placeOrder(game, pid, { co: a.c, side: a.d === 's' ? 'sell' : 'buy', type: a.m === 'm' ? 'market' : 'limit', qty: a.q, price: a.p });
    else if (a.t === 'x') r = cancelOrder(game, pid, Number(a.i));
    else if (a.t === 'k') r = peek(game, pid, a.c);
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
    research: { label: 'researcher',         every: [2500, 5000], spread: [2, 3], size: [1, 3], peek: 0.5, maxPeeks: 30, reportW: 1.2, peekW: 1.4, edge: 4, chase: 0 }
  };
  var KIND_ORDER = ['maker', 'trader', 'value', 'research', 'holder', 'maker', 'trader', 'value', 'research', 'holder', 'trader', 'maker'];
  function between(rng, r) { return r[0] + rng() * (r[1] - r[0]); }

  function addBot(game, kind) {
    var rng = rngFor(game);
    var bots = game.order.filter(function (id) { return game.players[id].bot; });
    if (bots.length >= MAX_BOTS) return null;
    var used = bots.map(function (id) { return game.players[id].name; });
    var n = 0; while (used.indexOf(BOT_NAMES[n] + ' (bot)') >= 0) n++;
    kind = BOT_KINDS[kind] ? kind : KIND_ORDER[bots.length % KIND_ORDER.length];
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
      chase: k.chase * (0.6 + rng() * 0.8)
    };
    return r.player;
  }
  function removeBots(game) {
    game.order.filter(function (id) { return game.players[id].bot; }).forEach(function (id) { removePlayer(game, id); });
  }

  // What a bot believes a company is worth, from public releases and its own peeks.
  function botEstimate(game, p, co) {
    var st = p.style, est = 0, w = 0;
    function add(v, weight, t) {
      // Earnings released after this piece of information shift it.
      var adj = 0;
      game.news.forEach(function (n) { if (n.kind === 'earnings' && n.co === co && n.t > t) adj += n.value; });
      est += (v + adj) * weight; w += weight;
    }
    add(40, 1, -1);
    game.news.forEach(function (n) { if (n.kind === 'report' && n.co === co) add(2 * (n.value - 20), st.reportW, n.t - 0.5); });
    p.peeks.forEach(function (k) { if (k.co === co) add(sumCards(k.cards) * 10 / 3, st.peekW, k.t); });
    return Math.max(0, est / w + st.bias);
  }

  function size(rng, st) { return st.size[0] + Math.floor(rng() * (st.size[1] - st.size[0] + 1)); }

  function botsAct(game, now) {
    if (game.status !== 'live') return false;
    var changed = false, rng = rngFor(game);
    game.order.forEach(function (id) {
      var p = game.players[id];
      if (!p || !p.bot || !p.style) return;
      if (p.botNext > game.elapsed) return;
      var st = p.style;
      p.botNext = game.elapsed + st.every * (0.6 + rng() * 0.8);
      changed = true;
      var co = Math.floor(rng() * game.nCo);
      if (rng() < st.peek && p.peekCount < st.maxPeeks && p.cash > -150) { peek(game, id, co); if (p.kind === 'research') return; }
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
      placeOrder(game, id, { co: co, side: 'buy', type: 'limit', qty: size(rng, st), price: Math.max(0, est - half) });
      placeOrder(game, id, { co: co, side: 'sell', type: 'limit', qty: size(rng, st), price: est + half });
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
      dn: game.done.map(function (x) { return x ? 1 : 0; }),
      co: game.books.map(function (b, i) {
        return { l: game.last[i], v: game.vol[i], b: depth(b.bids, dep), a: depth(b.asks, dep), h: game.hist[i].slice(-nh) };
      }),
      nw: game.news.map(function (n) { return n.kind === 'report' ? [n.t, 'r', n.co, n.value, n.round] : [n.t, 'e', n.co, n.value]; }),
      // Everyone sees each player's net worth, never their cash or shares.
      pl: game.order.map(function (id) { var p = game.players[id]; return [id, p.name, p.color, p.bot ? 1 : 0, p.trades, p.peekCount, netWorth(game, p), p.bot ? (p.kind || '') : '']; }),
      tr: game.trades.slice(-ntr).map(function (t) { return [t.co, t.price, t.qty, idx[t.b] == null ? -1 : idx[t.b], idx[t.s] == null ? -1 : idx[t.s]]; })
    };
    if (game.result && opts.results !== false) {
      v.res = {
        vals: game.result.values, raw: game.result.raw, mk: game.result.market, st: game.result.start,
        cards: game.companies.map(function (co) { return co.stack; }),
        sw: game.companies.map(function (co) { return [co.removed, co.added]; }),
        rows: game.result.rows.map(function (r) { return [r.id, r.interest, r.total, r.trades]; })
      };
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
  function resultView(game) {
    if (!game.result) return null;
    var v = publicView(game, { depth: 0, trades: 0, hist: 1 });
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
    return {
      g: game.code, p: pid, rd: game.round, a: p.seq || 0, c: p.cash, h: p.h.slice(), o: mine.slice(0, 20),
      k: p.peeks.slice(-8).map(function (k) { return [k.co, k.t, k.cards]; }),
      n: p.trades, pk: p.peekCount, nw: netWorth(game, p), lr: p.lastResult
    };
  }

  var api = {
    COMPANIES: COMPANIES, SCHEDULE: SCHEDULE, RANKS: RANKS, SUITS: SUITS, BOT_KINDS: BOT_KINDS, makeSchedule: makeSchedule,
    START_SHARES: START_SHARES, START_PRICE: START_PRICE, START_CASH: START_CASH,
    MAX_SHORT: MAX_SHORT, MAX_BORROW: MAX_BORROW, BORROW_RATE: BORROW_RATE, PEEK_COST: PEEK_COST, MAX_PEEK_COST: MAX_PEEK_COST,
    MAX_QTY: MAX_QTY, MAX_PLAYERS: MAX_PLAYERS, MAX_BOTS: MAX_BOTS, MIN_CO: MIN_CO, MAX_CO: MAX_CO, MIN_PRICE: MIN_PRICE, MAX_PRICE: MAX_PRICE,
    cardValue: cardValue, cardLabel: cardLabel, isBlack: isBlack, sumCards: sumCards, cardRank: cardRank, cardSuit: cardSuit,
    makeRng: makeRng, createGame: createGame, configure: configure, addPlayer: addPlayer, removePlayer: removePlayer,
    start: start, pause: pause, resume: resume, tick: tick, remaining: remaining, nextRound: nextRound,
    placeOrder: placeOrder, cancelOrder: cancelOrder, cancelAll: cancelAll, peek: peek, applyAction: applyAction,
    addBot: addBot, removeBots: removeBots, botsAct: botsAct, botEstimate: botEstimate, netWorth: netWorth, startValue: startValue,
    liquidationValues: liquidationValues, rawValues: rawValues, publicView: publicView, resultView: resultView, privateView: privateView, finish: finish
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Deckstreet = api;
})(typeof self !== 'undefined' ? self : this);
