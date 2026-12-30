/* Deckstreet: screens, controls and the table connection.
   The host's browser runs the game (engine.js). Players send their orders in their room presence;
   the host answers with the market state on the "st" topic and each player's own desk on "pv". */
{
  const E = window.Deckstreet;
  const CO = E.COMPANIES;
  const $ = (id) => document.getElementById(id);
  const COLORS = ['#ffd34e', '#ff7a6b', '#7df0a8', '#7cc4ff', '#c59bff', '#ff9ed2', '#f7a35c', '#e8e8e8'];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (x, d = 0) => { const n = Number(x); return Number.isFinite(n) ? n : d; };
  const money = (x) => { const n = num(x); const s = Math.abs(n) % 1 ? Math.abs(n).toFixed(2) : String(Math.abs(n)); return (n < 0 ? '−$' : '$') + s.replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
  const signed = (x) => (num(x) > 0 ? '+' : num(x) < 0 ? '−' : '') + Math.abs(num(x));
  const pct = (x) => (num(x) >= 0 ? '+' : '−') + Math.abs(num(x) * 100).toFixed(1) + '%';
  const mmss = (ms) => { const s = Math.max(0, Math.ceil(num(ms) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const okColor = (c) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : '#888888');
  const CODE_RE = /^[A-Z]{4}$/;
  // On its own website (server.js) the server runs every game; on Claude the host's browser does.
  const WEB = !!self.DECKSTREET_WEB;
  const isHost = () => A.mode === 'host' || A.mode === 'solo' || (WEB && A.mode === 'player' && A.isHost);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* private mode */ } }
  };
  const bytes = (s) => new TextEncoder().encode(s).length;

  const A = {
    mode: 'home', me: null, game: null, code: null, pub: null, pubAt: 0, priv: null,
    room: null, user: null, canHost: false, net: 'connecting', peers: [], hosts: {}, online: new Set(), waiting: new Set(),
    pending: [], seq: Date.now(), sel: 0, ticket: { side: 'buy', type: 'limit', qty: 1, price: 40 },
    lastToast: 0, hostSeenAt: 0, tab: { tabsA: 'holdings', tabsB: 'board' }, dirty: true, lastPubKey: '', lastPubAt: 0, lastPv: {}, lastSave: 0, confirmLeave: 0
  };

  function loadMe() {
    const m = store.get('ds-me');
    if (m && typeof m.id === 'string') return { id: m.id.slice(0, 24), name: String(m.name || '').slice(0, 14), color: okColor(m.color) };
    return { id: 'p' + Math.random().toString(36).slice(2, 12), name: '', color: COLORS[Math.floor(Math.random() * COLORS.length)] };
  }
  function saveMe() { store.set('ds-me', A.me); }
  function nextSeq() { A.seq = Math.max(A.seq + 1, Date.now()); return A.seq; }

  // ---- toast ---------------------------------------------------------------
  let toastTimer = 0;
  function toast(msg, ok = true, ms = 3800) {
    const t = $('toast');
    t.innerHTML = colourNames(msg);
    t.className = 'toast ' + (ok ? 'good' : 'bad');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }
  function setHTML(el, html) { if (el._h !== html) { el.innerHTML = html; el._h = html; } }

  // ---- what the current screen shows ----------------------------------------
  function views() {
    if ((A.mode === 'host' || A.mode === 'solo') && A.game) {
      const pub = E.publicView(A.game, { depth: 6 });
      pub.pl = pub.pl.map((p) => p.concat([p[3] || p[0] === A.me.id || A.mode === 'solo' || A.online.has(p[0]) ? 1 : 0]));
      return { pub, priv: E.privateView(A.game, A.me.id), remaining: E.remaining(A.game) };
    }
    if (A.mode === 'player' && A.pub) {
      const live = A.pub.s === 'live' && Date.now() - A.pubAt < 6000;
      let pub = A.pub;
      if (A.res && A.res.rd === pub.rd && pub.s === 'over') pub = Object.assign({}, pub, { res: A.res.res, cum: A.res.cum, nr: A.res.nr });
      return { pub, priv: A.priv && A.priv.rd === A.pub.rd ? A.priv : null, remaining: live ? num(A.pub.r) - (Date.now() - A.pubAt) : num(A.pub.r) };
    }
    return { pub: null, priv: null, remaining: 0 };
  }

  function show(id) {
    for (const s of ['home', 'lobby', 'game']) $(s).classList.toggle('hidden', s !== id);
  }

  function render() {
    A.dirty = false;
    if (A.mode === 'home') { show('home'); renderHome(); return; }
    const v = views();
    if (!v.pub) { show('lobby'); renderWaiting(); return; }
    if (v.pub.s === 'lobby') { show('lobby'); renderLobby(v); return; }
    show('game');
    renderGame(v);
  }

  // ---- home ----------------------------------------------------------------
  function renderHome() {
    const hostBtn = $('hostBtn');
    hostBtn.classList.toggle('hidden', !(A.net === 'ready' && A.canHost));
    const note = $('netNote');
    if (A.net === 'connecting') note.textContent = 'Connecting to the table…';
    else if (A.net === 'off') note.textContent = 'Playing with friends needs everyone signed in to Claude, with this page shared to them by its owner. From here you can practise against bots.';
    else if (WEB) note.textContent = 'Type the code your host gave you, or open the invite link they sent.';
    else note.textContent = A.canHost ? 'Open tables on this page show up here. Host one and give your friends the code.' : 'Tables your friends are hosting show up here. You can also type the code they give you.';
    $('joinForm').classList.toggle('hidden', A.net === 'off');
    renderTables();
    const saved = store.get('ds-host');
    const rejoin = store.get(WEB ? 'ds-web' : 'ds-player');
    const box = $('resumeBox');
    if (saved && saved.game && Date.now() - num(saved.at) < 12 * 3600e3 && (saved.mode === 'solo' || (!WEB && A.net === 'ready' && A.canHost))) {
      const g = saved.game;
      $('resumeText').textContent = (saved.mode === 'solo' ? 'Your practice game' : 'Your table ' + g.code) + ' (round ' + g.round + ', ' + (g.status === 'over' ? 'finished' : g.status === 'lobby' ? 'not started' : mmss(g.durMs - g.elapsed) + ' left') + ') is saved.';
      box.dataset.kind = 'host';
      box.classList.remove('hidden');
    } else if (rejoin && CODE_RE.test(rejoin.code || '') && Date.now() - num(rejoin.at) < 3 * 3600e3 && A.net === 'ready') {
      $('resumeText').textContent = 'Rejoin table ' + rejoin.code + '?';
      box.dataset.kind = 'player';
      box.classList.remove('hidden');
    } else box.classList.add('hidden');
  }

  function renderTables() {
    const list = Object.values(A.hosts).sort((a, b) => a.code.localeCompare(b.code));
    setHTML($('tables'), list.map((h) => '<button type="button" data-code="' + esc(h.code) + '"><span><b>' + esc(h.name) + '’s table</b> · ' + esc(h.code) + '</span><span class="mute">' +
      esc(h.st === 'live' ? 'trading now' : h.st === 'paused' ? 'paused' : h.st === 'over' ? 'between rounds' : 'waiting to start') + ' · ' + num(h.pc) + ' in</span></button>').join(''));
  }

  function needName() {
    const n = $('nameIn').value.trim();
    if (!n) { toast('Pick a name for the table first.', false); $('nameIn').focus(); return false; }
    A.me.name = n.slice(0, 14); saveMe();
    return true;
  }

  // ---- shared bits -------------------------------------------------------------
  // Every company name carries its colour, and every player name is followed by their dot.
  const coName = (i) => { const c = CO[num(i)] || { name: '?', color: '#888' }; return '<span class="cn" style="--c:' + c.color + '">' + c.name + '</span>'; };
  const dot = (color) => '<span class="dot" style="background:' + okColor(color) + '"></span>';
  const who = (name, color, me) => '<span class="who">' + esc(name) + dot(color) + '</span>' + (me ? ' <span class="mute small">(you)</span>' : '');
  const KIND_LABEL = (k) => (E.BOT_KINDS[k] ? E.BOT_KINDS[k].label : '');
  const nCo = (pub) => Math.max(1, Math.min(CO.length, num(pub && pub.n, 4)));
  const startVal = (n) => E.START_CASH + E.START_SHARES * E.START_PRICE * n;
  const peekLabel = (pc) => (num(pc) ? money(pc) : 'free');
  function colourNames(text) {
    let h = esc(text);
    CO.forEach((c, i) => { h = h.split(c.name).join(coName(i)); });
    return h;
  }

  // ---- lobby -----------------------------------------------------------------
  function playerRows(pub) {
    return (pub.pl || []).map((p) => {
      const on = p[8] == null ? 1 : p[8];
      return '<li><span class="grow">' + who(p[1], p[2], p[0] === A.me.id) + (p[3] && KIND_LABEL(p[7]) ? ' <span class="small mute">' + esc(KIND_LABEL(p[7])) + '</span>' : '') + '</span>' +
        (on ? '' : '<span class="small mute">away</span>') + '</li>';
    }).join('');
  }

  function renderWaiting() {
    $('lobbyCode').textContent = A.code || '----';
    $('lobbyRound').textContent = '';
    $('lobbyHint').textContent = 'Looking for table ' + A.code + '. The host needs to have this page open. If nothing happens, check the code with them.';
    $('lobbySettings').textContent = '';
    setHTML($('lobbyPlayers'), '<li><span class="mute">Waiting for the host…</span></li>');
    $('hostControls').classList.add('hidden');
  }

  function renderLobby(v) {
    const host = isHost();
    const pub = v.pub, n = nCo(pub);
    $('lobbyCode').textContent = A.mode === 'solo' ? 'Practice' : pub.g;
    $('lobbyRound').textContent = 'Round ' + num(pub.rd, 1);
    $('lobbyHint').textContent = A.mode === 'solo'
      ? 'Just you and the bots. Set up the game and open the market.'
      : host ? (WEB ? 'Send friends the invite link below, or just the code. They appear here as they join. Open the market when everyone is in; late arrivals can still join.' : 'Friends open this page, enter this code or tap your table, and appear here. Open the market when everyone is in; late arrivals can still join.')
        : 'You’re in. The host opens the market when everyone has arrived.';
    setHTML($('lobbySettings'), Math.round(num(pub.d) / 60000) + ' minutes · ' + n + ' companies · peeks ' + peekLabel(pub.pc) + ' · everyone starts with ' + money(startVal(n)) + '<div class="row" style="margin-top:8px">' + CO.slice(0, n).map((c, i) => coName(i)).join(' ') + '</div>');
    setHTML($('lobbyPlayers'), playerRows(pub));
    $('lobbyCount').textContent = (pub.pl || []).length + ' of ' + E.MAX_PLAYERS + ' seats';
    const boss = isHost();
    $('hostControls').classList.toggle('hidden', !boss);
    if (boss) {
      const g = A.game;
      const dur = g ? g.durMs : num(pub.d), bots = g ? g.order.filter((id) => g.players[id].bot).length : (pub.pl || []).filter((p) => p[3]).length;
      const pc = g ? g.peekCost : num(pub.pc, 1);
      if (document.activeElement !== $('durSel')) $('durSel').value = String(Math.round(dur / 60000));
      $('botCount').value = String(bots);
      $('coCount').value = String(g ? g.nCo : n);
      if (document.activeElement !== $('peekRange')) $('peekRange').value = String(pc);
      $('peekVal').textContent = peekLabel(pc);
    }
    const invite = WEB && A.code ? location.origin + location.pathname + '?t=' + A.code : '';
    $('inviteRow').classList.toggle('hidden', !invite);
    $('inviteLink').textContent = invite;
  }

  // ---- game ----------------------------------------------------------------
  const cardHTML = (c, withVal) => '<span class="mc' + (E.isBlack(c) ? '' : ' r') + '">' + esc(E.cardLabel(c)) + (withVal ? '<small>' + signed(E.cardValue(c)) + '</small>' : '') + '</span>';

  function spark(h, color) {
    const pts = (h || []).map((x) => num(x, 40));
    if (pts.length < 2) return '<svg viewBox="0 0 100 34" preserveAspectRatio="none"><line x1="0" y1="17" x2="100" y2="17" stroke="#ccc" stroke-dasharray="3 3"/></svg>';
    const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
    const d = pts.map((p, i) => (i ? 'L' : 'M') + (i * 100 / (pts.length - 1)).toFixed(1) + ' ' + (30 - (p - lo) / span * 26).toFixed(1)).join(' ');
    return '<svg viewBox="0 0 100 34" preserveAspectRatio="none"><path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2.4" vector-effect="non-scaling-stroke"/></svg>';
  }

  function newsFor(pub, i) {
    const parts = [];
    (pub.nw || []).forEach((n) => { if (n[2] === i) parts.push(n[1] === 'r' ? 'Report ' + num(n[3]) : 'Earnings ' + signed(n[3])); });
    return parts.join(' · ') || 'No news yet';
  }

  function nextEvent(pub, rem) {
    const el = num(pub.d) - rem, sched = E.makeSchedule(nCo(pub));
    for (let i = 0; i < sched.length; i++) {
      if (pub.dn && pub.dn[i]) continue;
      const ev = sched[i];
      const label = ev.kind === 'report' ? 'Analyst report ' + ev.round : CO[ev.co].name + ' earnings';
      return label + ' in ' + mmss(ev.at * num(pub.d) - el);
    }
    return 'Market closes in ' + mmss(rem);
  }

  function renderClock() {
    if (A.mode === 'home') return;
    const v = views();
    if (!v.pub || v.pub.s === 'lobby') return;
    $('clock').textContent = v.pub.s === 'over' ? 'Closed' : mmss(v.remaining);
    $('nextEv').textContent = v.pub.s === 'live' ? nextEvent(v.pub, v.remaining) : v.pub.s === 'paused' ? (A.mode === 'player' ? 'Paused by the host' : 'Paused') : 'Round ' + num(v.pub.rd, 1) + ' finished';
    let banner = '';
    if (A.mode === 'player' && Date.now() - A.hostSeenAt > 8000) banner = 'The host’s page isn’t answering. The game carries on once they’re back.';
    else if (v.pub.s === 'paused') banner = 'The market is paused.';
    else if (A.mode === 'player' && !v.priv && v.pub.s !== 'over') banner = 'Taking your seat…';
    else if (v.pub.s === 'over' && !v.pub.res) banner = 'The market is closed. Turning the cards over…';
    $('banner').textContent = banner;
    $('banner').classList.toggle('hidden', !banner);
  }

  function renderTicker(pub) {
    const n = nCo(pub);
    const items = pub.co.slice(0, n).map((c, i) => {
      const last = num(c.l, 40), chg = last - E.START_PRICE;
      return '<span class="tk"><span class="sw" style="background:' + CO[i].color + '"></span><b>' + CO[i].name + '</b> ' + money(last) + ' <span class="' + (chg > 0 ? 'up' : chg < 0 ? 'down' : '') + '">' + (chg > 0 ? '▲' : chg < 0 ? '▼' : '•') + ' ' + Math.abs(chg) + '</span></span>';
    }).join('');
    const track = $('tickerTrack');
    track.style.animationDuration = Math.max(14, n * 5) + 's';
    setHTML(track, '<span class="tkset">' + items + '</span><span class="tkset" aria-hidden="true">' + items + '</span>');
  }

  function renderGame(v) {
    const { pub, priv } = v;
    const n = nCo(pub);
    if (A.sel >= n) A.sel = 0;
    $('gCode').textContent = A.mode === 'solo' ? 'Practice' : 'Table ' + pub.g;
    const host = isHost();
    $('pauseBtn').classList.toggle('hidden', !host || pub.s === 'over');
    $('pauseBtn').textContent = pub.s === 'paused' ? 'Resume' : 'Pause';
    $('leaveBtn').textContent = A.confirmLeave > Date.now() ? (A.mode === 'host' ? 'Tap again to close the table' : 'Tap again to leave') : 'Leave';
    renderClock();
    renderTicker(pub);
    const over = pub.s === 'over' && pub.res;
    $('results').classList.toggle('hidden', !over);
    $('market').classList.toggle('hidden', !!over);
    if (over) { renderResults(pub); return; }

    // stock tiles
    const h = priv ? priv.h : [];
    setHTML($('tiles'), pub.co.slice(0, n).map((c, i) => {
      const last = num(c.l, 40), chg = last - E.START_PRICE;
      const bb = c.b && c.b[0], ba = c.a && c.a[0];
      return '<button type="button" class="tile" data-co="' + i + '" aria-pressed="' + (A.sel === i) + '" style="--c:' + CO[i].color + '">' +
        '<span class="head"><span class="nm"><span class="sw" style="background:' + CO[i].color + '"></span>' + coName(i) + '</span><span class="small">' + (priv ? 'You hold <b>' + num(h[i]) + '</b>' : '') + '</span></span>' +
        '<span class="head"><span class="px price">' + money(last) + '</span><span class="chg ' + (chg > 0 ? 'up' : chg < 0 ? 'down' : '') + '">' + (chg ? signed(chg) : 'even') + '</span></span>' +
        spark(c.h, CO[i].color) +
        '<span class="meta"><span>Bid ' + (bb ? money(bb[0]) + ' ×' + num(bb[1]) : '—') + '</span><span>Ask ' + (ba ? money(ba[0]) + ' ×' + num(ba[1]) : '—') + '</span><span>Vol ' + num(c.v) + '</span></span>' +
        '<span class="info">' + esc(newsFor(pub, i)) + '</span></button>';
    }).join(''));

    // ticket
    setHTML($('coBtns'), CO.slice(0, n).map((c, i) => '<button type="button" data-co="' + i + '" aria-pressed="' + (A.sel === i) + '">' + coName(i) + '</button>').join(''));
    renderTicket(pub, priv);

    // book
    const c = pub.co[A.sel];
    const bids = c.b || [], asks = c.a || [];
    const maxQ = Math.max(1, ...bids.map((x) => num(x[1])), ...asks.map((x) => num(x[1])));
    const lv = (x, cls) => '<div class="lv ' + cls + '"><i style="width:' + Math.round(num(x[1]) / maxQ * 100) + '%"></i><span>' + money(x[0]) + '</span><span>' + num(x[1]) + '</span></div>';
    setHTML($('bookTitle'), coName(A.sel) + ' order book');
    setHTML($('book'), '<div><div class="small mute">Bids (buyers)</div>' + (bids.map((x) => lv(x, 'bid')).join('') || '<div class="small mute">None</div>') + '</div>' +
      '<div><div class="small mute">Offers (sellers)</div>' + (asks.map((x) => lv(x, 'ask')).join('') || '<div class="small mute">None</div>') + '</div>');

    // holdings, orders, peeks
    const tabs = (id, list) => { for (const b of $(id).querySelectorAll('button[data-tab]')) { const on = b.dataset.tab === A.tab[id]; b.setAttribute('aria-selected', String(on)); const cnt = list[b.dataset.tab]; if (cnt != null) b.querySelector('i').textContent = cnt ? ' ' + cnt : ''; } };
    tabs('tabsA', { orders: priv ? (priv.o || []).length : 0, peeks: priv ? (priv.k || []).length : 0 });
    tabs('tabsB', { news: (pub.nw || []).length });
    for (const t of ['holdings', 'orders', 'peeks']) $('tab-' + t).classList.toggle('hidden', A.tab.tabsA !== t);
    for (const t of ['board', 'news', 'tape']) $('tab-' + t).classList.toggle('hidden', A.tab.tabsB !== t);
    if (priv) {
      const rows = priv.h.slice(0, n).map((sh, i) => {
        const px = Math.max(0, num(pub.co[i].l, 40));
        return '<tr><td>' + coName(i) + '</td><td class="num">' + num(sh) + '</td><td class="num">' + money(px) + '</td><td class="num">' + money(num(sh) * px) + '</td></tr>';
      }).join('');
      const interest = priv.c < 0 ? Math.round(-priv.c * E.BORROW_RATE * 100) / 100 : 0;
      setHTML($('holdings'), '<table><thead><tr><th>Company</th><th>Shares</th><th>Last price</th><th>Worth</th></tr></thead><tbody>' + rows +
        '<tr><td>Cash</td><td></td><td></td><td class="num ' + (priv.c < 0 ? 'down' : '') + '">' + money(priv.c) + '</td></tr>' +
        (interest ? '<tr><td>Interest owed at the close</td><td></td><td></td><td class="num down">' + money(-interest) + '</td></tr>' : '') +
        '<tr class="tot"><td>Net worth</td><td></td><td></td><td class="num"><b>' + money(priv.nw != null ? priv.nw : 0) + '</b></td></tr></tbody></table>' +
        '<p class="small mute">' + num(priv.n) + ' trades · ' + num(priv.pk) + ' peeks. Shares are valued at their last traded price until the cards are revealed.</p>');
      const warns = [];
      if (!num(priv.n)) warns.push('Everyone has to make at least one trade. Players with none rank last.');
      if (priv.c < 0) warns.push('You’re borrowing ' + money(-priv.c) + '. It costs 10% at the close.');
      priv.h.slice(0, n).forEach((x, i) => { if (x < 0) warns.push('You’re short ' + -x + ' ' + CO[i].name + '. You gain if its cards add up low.'); });
      setHTML($('deskWarn'), warns.map((w) => '<div class="warn">' + colourNames(w) + '</div>').join(''));
      setHTML($('orders'), (priv.o || []).map((o) => '<li><span>' + (o[2] === 'b' ? 'Buy ' : 'Sell ') + num(o[4]) + ' ' + coName(o[1]) + ' at ' + money(o[3]) + '</span><button type="button" data-oid="' + num(o[0]) + '">Cancel</button></li>').join('') ||
        '<li class="mute">No open orders</li>');
      setHTML($('peeks'), (priv.k || []).slice().reverse().map((k) => {
        const cards = (k[2] || []).map((x) => num(x)).filter((x) => x >= 0 && x < 52);
        return '<li><span>' + coName(k[0]) + '</span><span class="mini">' + cards.map((x) => cardHTML(x)).join('') + '</span><span class="num">' + signed(E.sumCards(cards)) + '</span></li>';
      }).join('') || '<li class="mute">Peek to see three cards from a stack. Each peek is a fresh random draw.</li>');
    } else {
      setHTML($('holdings'), '<p class="mute small">Waiting for your seat…</p>');
      setHTML($('deskWarn'), ''); setHTML($('orders'), ''); setHTML($('peeks'), '');
    }

    // net worth leaderboard: no cash or shares, just the total
    const sv = startVal(n);
    const board = (pub.pl || []).slice().sort((a, b) => num(b[6]) - num(a[6]));
    setHTML($('board'), '<table><thead><tr><th>#</th><th>Player</th><th>Net worth</th><th>Return</th></tr></thead><tbody>' + board.map((p, i) =>
      '<tr class="' + (p[0] === A.me.id ? 'me' : '') + '"><td>' + (i + 1) + '</td><td>' + who(p[1], p[2], p[0] === A.me.id) + (p[3] && KIND_LABEL(p[7]) ? ' <span class="small mute">' + esc(KIND_LABEL(p[7])) + '</span>' : '') + (p[8] === 0 ? ' <span class="small mute">away</span>' : '') + '</td><td class="num">' + money(p[6]) + '</td><td class="num ' + (num(p[6]) >= sv ? 'up' : 'down') + '">' + pct(num(p[6]) / sv - 1) + '</td></tr>').join('') +
      '</tbody></table><p class="small mute">Shares count at their last traded price (never below $0) until the close. Nobody sees anyone else’s cash or shares.</p>');

    // news
    const d = num(pub.d);
    const items = (pub.nw || []).slice().reverse().map((x) => {
      const when = mmss(d - num(x[0])) + ' left';
      if (x[1] === 'r') return '<li><span>' + coName(x[2]) + ' analyst report #' + num(x[4]) + '</span><span class="num"><b>' + num(x[3]) + '</b> <span class="small mute">' + when + '</span></span></li>';
      return '<li><span>' + coName(x[2]) + ' earnings</span><span class="num"><b>' + signed(x[3]) + '</b> <span class="small mute">' + when + '</span></span></li>';
    });
    setHTML($('news'), items.join('') || '<li class="mute">Nothing yet</li>');

    // trades
    const pl = pub.pl || [];
    const person = (k) => (pl[k] ? who(pl[k][1], pl[k][2], pl[k][0] === A.me.id) : 'Someone');
    setHTML($('tape'), (pub.tr || []).slice().reverse().map((t) => '<li><span>' + person(t[3]) + ' bought ' + num(t[2]) + ' ' + coName(t[0]) + ' from ' + person(t[4]) + '</span><b class="num">' + money(t[1]) + '</b></li>').join('') || '<li class="mute">No trades yet</li>');
  }

  function renderTicket(pub, priv) {
    const t = A.ticket, name = CO[A.sel].name;
    for (const b of $('sideSeg').children) b.setAttribute('aria-pressed', String(b.dataset.v === t.side));
    for (const b of $('typeSeg').children) b.setAttribute('aria-pressed', String(b.dataset.v === t.type));
    $('priceLbl').classList.toggle('hidden', t.type === 'market');
    if (document.activeElement !== $('qtyIn')) $('qtyIn').value = String(t.qty);
    if (document.activeElement !== $('priceIn')) $('priceIn').value = String(t.price);
    const open = pub && pub.s === 'live';
    $('placeBtn').disabled = !open || !priv;
    $('peekBtn').disabled = !open || !priv;
    $('placeBtn').textContent = (t.side === 'buy' ? 'Buy ' : 'Sell ') + t.qty + ' ' + name + (t.type === 'market' ? ' at market' : ' at ' + money(t.price));
    $('placeBtn').style.background = t.side === 'buy' ? '#1f9d5c' : 'var(--red)';
    $('placeBtn').style.color = '#fff';
    $('placeBtn').style.borderBottom = '5px solid ' + CO[A.sel].color;
    setHTML($('peekBtn'), 'Peek at 3 ' + coName(A.sel) + ' cards · ' + peekLabel(pub && pub.pc));
  }

  function renderResults(pub) {
    const res = pub.res, host = isHost(), n = nCo(pub);
    const ppl = {};
    (pub.pl || []).forEach((p) => { ppl[p[0]] = p; });
    const nm = (id) => (ppl[id] ? who(ppl[id][1], ppl[id][2], id === A.me.id) : 'Player');
    const start = num(res.st, startVal(n));
    // rows: [id, interest, total, trades]
    const rows = res.rows.map((r, i) => '<tr class="' + (r[0] === A.me.id ? 'me' : '') + '"><td>' + (i + 1) + '</td><td>' + nm(r[0]) + (num(r[3]) ? '' : ' <span class="small mute">no trade</span>') + '</td><td class="num"><b>' + money(r[2]) + '</b></td><td class="num ' + (r[2] >= start ? 'up' : 'down') + '">' + pct(r[2] / start - 1) + '</td><td class="num">' + num(r[3]) + '</td></tr>').join('');
    const mine = res.rows.find((r) => r[0] === A.me.id);
    let cum = '';
    if (pub.cum && pub.cum.length) {
      cum = '<div class="panel" style="margin-top:16px"><h3>After ' + num(pub.nr) + ' rounds</h3><ul class="list">' + pub.cum.slice().sort((a, b) => b[1] - a[1]).map((c) => '<li><span>' + nm(c[0]) + '</span><b class="num">' + pct(c[1]) + ' total</b></li>').join('') + '</ul></div>';
    }
    setHTML($('results'),
      '<div class="row" style="margin-bottom:12px"><h2 class="grow">The cards are up. Round ' + num(pub.rd, 1) + ' is over.</h2>' +
      (host ? '<button class="primary" type="button" id="nextRoundBtn">Deal the next round</button>' : '<span class="mute">The host deals the next round.</span>') + '</div>' +
      (mine ? '<p style="font-size:18px">You finished <b>' + (res.rows.indexOf(mine) + 1) + ' of ' + res.rows.length + '</b> with <b>' + money(mine[2]) + '</b> (' + pct(mine[2] / start - 1) + ')' + (num(mine[1]) ? ', after ' + money(mine[1]) + ' interest on borrowed cash' : '') + '.</p>' : '<p class="mute">You’ll be dealt in next round.</p>') +
      '<div class="reveal">' + CO.slice(0, n).map((c, i) => {
        const cards = (res.cards[i] || []).map((x) => num(x));
        const sw = res.sw && res.sw[i];
        const raw = res.raw ? num(res.raw[i]) : num(res.vals[i]);
        const swap = sw && sw[0] && sw[0].length ? 'Earnings swapped ' + sw[0].map((x) => esc(E.cardLabel(num(x)))).join(', ') + ' out for ' + sw[1].map((x) => esc(E.cardLabel(num(x)))).join(', ') + '. ' : '';
        return '<div class="revrow"><div><div>' + coName(i) + '</div><div class="v">' + money(res.vals[i]) + '</div>' + (raw < 0 ? '<div class="small mute">Cards add up to ' + signed(raw) + ', so each share pays $0</div>' : '') + '</div><div><div class="cardrow">' + cards.map((x) => cardHTML(x, true)).join('') + '</div><span class="small mute">' + swap + 'Last trade ' + money(pub.co[i].l) + '.</span></div></div>';
      }).join('') + '</div>' +
      '<div class="panel" style="margin-top:16px"><h3>Final net worth</h3><table><thead><tr><th>#</th><th>Player</th><th>Value</th><th>Return</th><th>Trades</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="small mute">Doing nothing (keeping the starting shares and $200) would have ended at ' + money(res.mk) + ' (' + pct(res.mk / start - 1) + ').</p></div>' + cum);
  }

  // ---- actions ----------------------------------------------------------------
  function act(a) {
    a.s = nextSeq();
    if ((A.mode === 'host' || A.mode === 'solo') && A.game) {
      const r = E.applyAction(A.game, A.me.id, a);
      if (r) toast(r.msg, r.ok);
      A.dirty = true; render(); save();
    } else if (A.mode === 'player' && WEB) {
      post('/api/act', { act: a }).then((r) => { if (r && r.msg) toast(r.msg, !!r.ok); });
    } else if (A.mode === 'player') {
      if (A.pending.length >= 12) { toast('Hold on a moment: your last orders are still on their way.', false); return; }
      A.pending.push(a);
      A.lastToast = Math.max(A.lastToast, 0);
      updatePresence();
      toast('Sending…', true, 2500);
    }
  }

  // ---- hosting ----------------------------------------------------------------
  function startHosting(game, mode) {
    // A game saved by the first version of this page predates these settings.
    if (!game.schedule) { game.nCo = game.books.length; game.peekCost = E.PEEK_COST; game.schedule = E.makeSchedule(game.nCo); }
    A.mode = mode;
    A.game = game;
    A.game.lastTick = A.game.status === 'live' ? Date.now() : A.game.lastTick;
    E.addPlayer(A.game, A.me.id, A.me.name, A.me.color, false);
    A.lastPv = {}; A.lastPubKey = '';
    A.sel = 0; A.ticket.price = num(A.game.last[0], 40);
    if (mode === 'host') { updatePresence(); hostIngest(A.peers); }
    save(true);
    A.dirty = true; render();
  }

  function newGame(mode) {
    const g = E.createGame({ durMs: (mode === 'solo' ? 10 : 15) * 60000 });
    E.addPlayer(g, A.me.id, A.me.name, A.me.color, false);
    const bots = mode === 'solo' ? 4 : 2;
    for (let i = 0; i < bots; i++) E.addBot(g);
    startHosting(g, mode);
  }

  function hostIngest(peers) {
    const g = A.game;
    if (!g || A.mode !== 'host') return;
    const online = new Set([A.me.id]);
    let changed = false;
    for (const p of peers || []) {
      const pr = p.presence || {};
      if (pr.app !== 'ds' || pr.role !== 'player' || pr.g !== g.code || typeof pr.id !== 'string') continue;
      const id = pr.id.slice(0, 24);
      if (id === A.me.id || /^bot/.test(id)) continue;
      online.add(id);
      let pl = g.players[id];
      if (!pl) {
        if (g.status === 'over') { A.waiting.add(id); continue; }
        const r = E.addPlayer(g, id, pr.n, pr.c, false);
        if (!r.ok) continue;
        pl = r.player; changed = true;
      } else if (pl.name !== E.addPlayer(g, id, pr.n, pr.c, false).player.name) changed = true;
      if (Array.isArray(pr.acts)) {
        const acts = pr.acts.filter((a) => a && typeof a === 'object' && num(a.s) > (pl.seq || 0)).sort((a, b) => num(a.s) - num(b.s)).slice(0, 20);
        for (const a of acts) { E.applyAction(g, id, a); changed = true; }
      }
    }
    if (g.status === 'lobby') {
      for (const id of g.order.slice()) if (!g.players[id].bot && !online.has(id)) { E.removePlayer(g, id); changed = true; }
    }
    A.online = online;
    if (changed) { A.dirty = true; save(); }
  }

  function trimView(g) {
    const opts = [{ depth: 5 }, { depth: 4, trades: 5, hist: 16 }, { depth: 3, trades: 3, hist: 10 }, { depth: 2, trades: 2, hist: 6 }, { depth: 1, trades: 0, hist: 2 }];
    for (const o of opts) {
      const v = E.publicView(g, Object.assign({ results: false }, o));
      v.pl = v.pl.map((p) => p.concat([p[3] || A.online.has(p[0]) ? 1 : 0]));
      const s = JSON.stringify(v);
      if (bytes(s) <= 3900) return { v, s };
    }
    return null;
  }

  function broadcast() {
    if (A.mode !== 'host' || !A.room || !A.game) return;
    const now = Date.now(), g = A.game;
    const t = trimView(g);
    if (t) {
      const key = t.s.replace(/"r":[\d.]+,/, '');
      if ((key !== A.lastPubKey && now - A.lastPubAt >= 350) || now - A.lastPubAt > 1500) {
        A.lastPubKey = key; A.lastPubAt = now;
        A.room.emit('st', t.v).catch(onEmitError);
      }
    }
    if (g.status === 'over' && now - (A.lastResAt || 0) > 2000) {
      A.lastResAt = now;
      const rv = E.resultView(g);
      if (rv && bytes(JSON.stringify(rv)) <= 4000) A.room.emit('rs', rv).catch(onEmitError);
    }
    // Each player's own desk, oldest first, at most 4 per tick so the table stays well inside the room's send budget.
    const due = [];
    for (const id of A.online) {
      if (id === A.me.id || !g.players[id]) continue;
      const pv = E.privateView(g, id);
      const s = JSON.stringify(pv);
      const last = A.lastPv[id] || { s: '', at: 0 };
      if ((s !== last.s && now - last.at >= 300) || now - last.at > 4000) due.push({ id, pv, s, at: last.at });
    }
    due.sort((x, y) => x.at - y.at).slice(0, 4).forEach((d) => {
      A.lastPv[d.id] = { s: d.s, at: now };
      if (bytes(d.s) <= 3900) A.room.emit('pv', d.pv).catch(onEmitError);
    });
  }

  function onEmitError(e) {
    if (e && e.code === 'not_permitted' && A.mode === 'host') {
      toast('This page won’t let you host. Only its owner or an editor can.', false, 8000);
      A.mode = 'home'; A.game = null; updatePresence(); render();
    }
  }

  function save(force) {
    if (!(A.mode === 'host' || A.mode === 'solo') || !A.game) return;
    const now = Date.now();
    if (!force && now - A.lastSave < 1500) return;
    A.lastSave = now;
    store.set('ds-host', { mode: A.mode, game: A.game, at: now });
  }

  function loop() {
    const now = Date.now();
    if ((A.mode === 'host' || A.mode === 'solo') && A.game) {
      let ch = E.tick(A.game, now);
      if (E.botsAct(A.game, now)) ch = true;
      if (ch) { A.dirty = true; save(); }
      if (A.game.status !== A.lastStatus) { A.lastStatus = A.game.status; updatePresence(); }
      broadcast();
      if (now - A.lastSave > 5000) save();
    }
    if (A.dirty) render(); else renderClock();
  }

  // ---- the website's server ------------------------------------------------------
  async function post(url, body) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ code: A.code, id: A.me.id, token: A.token }, body)) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 403 && A.mode === 'player') { toast(j.msg || 'You’re no longer seated at this table.', false, 6000); }
      return Object.assign({ status: r.status }, j);
    } catch (e) {
      toast('Couldn’t reach the game server. Check your connection.', false);
      return null;
    }
  }

  function openStream() {
    if (A.es) A.es.close();
    const es = new EventSource('/api/stream?code=' + encodeURIComponent(A.code) + '&id=' + encodeURIComponent(A.me.id) + '&token=' + encodeURIComponent(A.token));
    A.es = es;
    const parse = (fn) => (e) => { try { fn({ data: JSON.parse(e.data) }); } catch (err) { /* ignore a bad message */ } };
    es.addEventListener('st', parse(onState));
    es.addEventListener('pv', parse(onPriv));
    es.addEventListener('rs', parse(onRes));
  }

  async function webEnter(r) {
    if (!r || !r.ok) {
      if (r && r.msg === 'taken') { A.me.id = 'p' + Math.random().toString(36).slice(2, 12); saveMe(); toast('Pick the table again: your old seat there is taken.', false); }
      else if (r && r.msg) toast(r.msg, false);
      return;
    }
    A.mode = 'player'; A.code = r.code; A.token = r.token; A.isHost = !!r.host;
    A.pub = null; A.priv = null; A.res = null; A.hostSeenAt = Date.now();
    store.set('ds-web', { code: r.code, token: r.token, host: !!r.host, at: Date.now() });
    openStream();
    A.dirty = true; render();
  }

  function webCreate() { post('/api/create', { name: A.me.name, color: A.me.color }).then(webEnter); }
  function webJoin(code) {
    const saved = store.get('ds-web');
    const tok = saved && saved.code === code ? saved.token : undefined;
    post('/api/join', { code, token: tok, name: A.me.name, color: A.me.color }).then(webEnter);
  }
  const admin = (op, args) => post('/api/admin', Object.assign({ op }, args || {})).then((r) => { if (r && !r.ok && r.msg) toast(r.msg, false); });

  // ---- joining ----------------------------------------------------------------
  function joinTable(code) {
    code = String(code || '').trim().toUpperCase();
    if (!CODE_RE.test(code)) { toast('A table code is four letters.', false); return; }
    if (!needName()) return;
    if (A.net !== 'ready') { toast('Still connecting. Try again in a moment.', false); return; }
    if (WEB) { webJoin(code); return; }
    A.mode = 'player'; A.code = code; A.pub = null; A.priv = null; A.pending = []; A.hostSeenAt = Date.now();
    store.set('ds-player', { code, at: Date.now() });
    updatePresence();
    A.dirty = true; render();
  }

  function onState(msg) {
    const d = msg && msg.data;
    if (A.mode !== 'player' || !d || typeof d !== 'object' || d.g !== A.code || !Array.isArray(d.co) || d.co.length !== nCo(d)) return;
    const first = !A.pub;
    if (A.pub && A.pub.rd !== d.rd) A.priv = null;
    A.pub = d; A.pubAt = Date.now(); A.hostSeenAt = Date.now();
    if (first) A.ticket.price = num(d.co[A.sel].l, 40);
    store.set('ds-player', { code: A.code, at: Date.now() });
    A.dirty = true;
  }

  function onRes(msg) {
    const d = msg && msg.data;
    if (A.mode !== 'player' || !d || typeof d !== 'object' || d.g !== A.code || !d.res || !Array.isArray(d.res.rows) || !Array.isArray(d.res.cards)) return;
    if (A.res && A.res.rd === d.rd && JSON.stringify(A.res) === JSON.stringify(d)) return;
    A.res = d; A.dirty = true;
  }

  function onPriv(msg) {
    const d = msg && msg.data;
    if (A.mode !== 'player' || !d || typeof d !== 'object' || d.g !== A.code || d.p !== A.me.id || !Array.isArray(d.h)) return;
    A.priv = d;
    A.hostSeenAt = Date.now();
    const before = A.pending.length;
    A.pending = A.pending.filter((a) => a.s > num(d.a));
    if (A.pending.length !== before) updatePresence();
    if (d.lr && num(d.lr.s) > A.lastToast) {
      A.lastToast = num(d.lr.s);
      if (num(d.lr.s) >= A.sessionStart) toast(String(d.lr.msg || ''), !!d.lr.ok);
    }
    A.dirty = true;
  }

  // ---- room ------------------------------------------------------------------
  function updatePresence() {
    if (!A.room) return;
    let p;
    if (A.mode === 'host' && A.game) p = { app: 'ds', v: 1, role: 'host', g: A.game.code, n: A.me.name, st: A.game.status, pc: A.game.order.filter((id) => !A.game.players[id].bot).length, id: null, c: null, acts: null };
    else if (A.mode === 'player') p = { app: 'ds', v: 1, role: 'player', g: A.code, id: A.me.id, n: A.me.name, c: A.me.color, acts: A.pending.slice(-12), st: null, pc: null };
    else p = { app: 'ds', v: 1, role: 'idle', g: null, n: null, id: null, c: null, acts: null, st: null, pc: null };
    A.room.presence(p).catch(() => {});
  }

  function onPeers(ch) {
    A.peers = ch.peers;
    const hosts = {};
    for (const p of ch.peers) {
      const pr = p.presence || {};
      if (pr.app === 'ds' && pr.role === 'host' && typeof pr.g === 'string' && CODE_RE.test(pr.g) && !p.sameTab)
        hosts[pr.g] = { code: pr.g, name: String(pr.n || 'Someone').slice(0, 14), st: String(pr.st || ''), pc: num(pr.pc) };
    }
    A.hosts = hosts;
    if (A.mode === 'player' && hosts[A.code]) A.hostSeenAt = Date.now();
    if (A.mode === 'host') hostIngest(ch.peers);
    if (A.mode === 'home') renderTables();
  }

  async function initNet() {
    if (WEB) { A.net = 'ready'; A.canHost = true; A.dirty = true; render(); return; }
    const use = self.claude && self.claude.use;
    const giveUp = setTimeout(() => { if (A.net === 'connecting') { A.net = 'off'; if (A.mode === 'home') renderHome(); } }, 20000);
    if (!use) { clearTimeout(giveUp); A.net = 'off'; renderHome(); return; }
    try {
      const [room, user] = await Promise.all([self.claude.use('room'), self.claude.use('user')]);
      A.user = user;
      if (user) { try { A.canHost = !!(await user.canEdit()); } catch (e) { A.canHost = false; } }
      clearTimeout(giveUp);
      if (!room) { A.net = 'off'; if (A.mode === 'home') renderHome(); return; }
      A.room = room;
      room.onPeers(onPeers, () => { A.net = 'off'; A.room = null; if (A.mode === 'home') renderHome(); });
      room.on('st', onState);
      room.on('pv', onPriv);
      room.on('rs', onRes);
      A.net = 'ready';
      updatePresence();
      if (A.mode === 'host') hostIngest(A.peers);
      A.dirty = true; render();
    } catch (e) {
      clearTimeout(giveUp);
      A.net = 'off'; if (A.mode === 'home') renderHome();
    }
  }

  // ---- controls ----------------------------------------------------------------
  function leave() {
    if (A.confirmLeave < Date.now()) { A.confirmLeave = Date.now() + 3000; A.dirty = true; render(); setTimeout(() => { A.dirty = true; }, 3100); return; }
    A.confirmLeave = 0;
    if (A.mode === 'host' || A.mode === 'solo') store.del('ds-host');
    if (A.mode === 'player' && WEB) { post('/api/leave', {}); if (A.es) A.es.close(); A.es = null; store.del('ds-web'); A.isHost = false; }
    else if (A.mode === 'player') store.del('ds-player');
    A.mode = 'home'; A.game = null; A.pub = null; A.priv = null; A.pending = []; A.code = null;
    updatePresence();
    A.dirty = true; render();
  }

  function selectCo(i) {
    if (!(i >= 0 && i < nCo(views().pub))) return;
    A.sel = i;
    const v = views();
    if (v.pub) A.ticket.price = num(v.pub.co[i].l, 40);
    A.dirty = true; render();
  }

  function bind() {
    $('nameIn').value = A.me.name;
    $('nameIn').addEventListener('change', () => { A.me.name = $('nameIn').value.trim().slice(0, 14); saveMe(); });
    setHTML($('swatches'), COLORS.map((c) => '<button type="button" data-c="' + c + '" style="background:' + c + '" aria-label="Colour ' + c + '" aria-pressed="' + (A.me.color === c) + '"></button>').join(''));
    $('swatches').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-c]'); if (!b) return;
      A.me.color = b.dataset.c; saveMe();
      for (const x of $('swatches').children) x.setAttribute('aria-pressed', String(x === b));
    });
    $('hostBtn').addEventListener('click', () => { if (needName()) { if (WEB) webCreate(); else newGame('host'); } });
    $('soloBtn').addEventListener('click', () => { if (needName()) newGame('solo'); });
    $('joinForm').addEventListener('submit', (e) => { e.preventDefault(); joinTable($('codeIn').value); });
    $('tables').addEventListener('click', (e) => { const b = e.target.closest('button[data-code]'); if (b) joinTable(b.dataset.code); });
    $('resumeBtn').addEventListener('click', () => {
      if ($('resumeBox').dataset.kind === 'player') { const r = store.get(WEB ? 'ds-web' : 'ds-player'); if (r) { $('nameIn').value = A.me.name || $('nameIn').value; joinTable(r.code); } return; }
      const s = store.get('ds-host');
      if (!s || !s.game) return;
      if (!A.me.name) A.me.name = $('nameIn').value.trim() || 'Host';
      startHosting(s.game, s.mode === 'solo' ? 'solo' : 'host');
    });
    $('discardBtn').addEventListener('click', () => { store.del($('resumeBox').dataset.kind === 'player' ? (WEB ? 'ds-web' : 'ds-player') : 'ds-host'); renderHome(); });
    $('copyInvite').addEventListener('click', () => {
      const link = $('inviteLink').textContent;
      if (navigator.clipboard) navigator.clipboard.writeText(link).then(() => toast('Invite link copied.'), () => toast('Couldn’t copy. Select the link and copy it yourself.', false));
    });
    $('leaveLobby').addEventListener('click', () => { A.confirmLeave = Date.now() + 5000; leave(); });
    $('leaveBtn').addEventListener('click', leave);
    const cfg = (c) => { if (WEB && A.isHost) { admin('config', c); return; } if (A.game && A.game.status === 'lobby') { E.configure(A.game, c); A.sel = Math.min(A.sel, A.game.nCo - 1); A.dirty = true; render(); save(true); } };
    $('durSel').addEventListener('change', () => cfg({ durMs: num($('durSel').value, 15) * 60000 }));
    const curCo = () => (A.game ? A.game.nCo : nCo(A.pub));
    $('coMinus').addEventListener('click', () => cfg({ nCo: curCo() - 1 }));
    $('coPlus').addEventListener('click', () => cfg({ nCo: curCo() + 1 }));
    $('peekRange').addEventListener('input', () => { $('peekVal').textContent = peekLabel($('peekRange').value); cfg({ peekCost: num($('peekRange').value, 1) }); });
    for (const id of ['tabsA', 'tabsB']) $(id).addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) { A.tab[id] = b.dataset.tab; A.dirty = true; render(); } });
    $('botMinus').addEventListener('click', () => {
      if (WEB && A.isHost) { admin('removeBot'); return; }
      const g = A.game; if (!g || g.status !== 'lobby') return;
      const bots = g.order.filter((id) => g.players[id].bot);
      if (bots.length) E.removePlayer(g, bots[bots.length - 1]);
      A.dirty = true; render(); save(true);
    });
    $('botPlus').addEventListener('click', () => { if (WEB && A.isHost) { admin('addBot'); return; } const g = A.game; if (!g || g.status !== 'lobby') return; E.addBot(g); A.dirty = true; render(); save(true); });
    $('startBtn').addEventListener('click', () => {
      if (WEB && A.isHost) { admin('start'); return; }
      const g = A.game; if (!g) return;
      E.addPlayer(g, A.me.id, A.me.name, A.me.color, false);
      E.start(g, Date.now()); updatePresence(); A.dirty = true; render(); save(true);
    });
    $('pauseBtn').addEventListener('click', () => {
      if (WEB && A.isHost) { admin(A.pub && A.pub.s === 'paused' ? 'resume' : 'pause'); return; }
      const g = A.game; if (!g) return;
      if (g.status === 'live') E.pause(g, Date.now()); else E.resume(g, Date.now());
      updatePresence(); A.dirty = true; render(); save(true);
    });
    $('results').addEventListener('click', (e) => {
      if (!e.target.closest('#nextRoundBtn')) return;
      if (WEB && A.isHost) { admin('next'); return; }
      if (!A.game) return;
      E.nextRound(A.game);
      for (const id of A.waiting) { const p = (A.peers || []).find((x) => x.presence && x.presence.id === id); if (p) E.addPlayer(A.game, id, p.presence.n, p.presence.c, false); }
      A.waiting.clear();
      if (A.mode === 'host') hostIngest(A.peers);
      updatePresence(); A.dirty = true; render(); save(true);
    });
    const tileClick = (e) => { const b = e.target.closest('button[data-co]'); if (b) selectCo(num(b.dataset.co)); };
    $('tiles').addEventListener('click', tileClick);
    $('coBtns').addEventListener('click', tileClick);
    $('sideSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) { A.ticket.side = b.dataset.v; A.dirty = true; render(); } });
    $('typeSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) { A.ticket.type = b.dataset.v; A.dirty = true; render(); } });
    const clampQ = (q) => Math.max(1, Math.min(E.MAX_QTY, Math.round(num(q, 1))));
    const clampP = (p) => Math.max(E.MIN_PRICE, Math.min(E.MAX_PRICE, Math.round(num(p, 40))));
    $('qMinus').addEventListener('click', () => { A.ticket.qty = clampQ(A.ticket.qty - 1); A.dirty = true; render(); });
    $('qPlus').addEventListener('click', () => { A.ticket.qty = clampQ(A.ticket.qty + 1); A.dirty = true; render(); });
    $('pMinus').addEventListener('click', () => { A.ticket.price = clampP(A.ticket.price - 1); A.dirty = true; render(); });
    $('pPlus').addEventListener('click', () => { A.ticket.price = clampP(A.ticket.price + 1); A.dirty = true; render(); });
    $('qtyIn').addEventListener('change', () => { A.ticket.qty = clampQ($('qtyIn').value); A.dirty = true; render(); });
    $('priceIn').addEventListener('change', () => { A.ticket.price = clampP($('priceIn').value); A.dirty = true; render(); });
    $('qtyIn').addEventListener('input', () => { const q = Math.round(num($('qtyIn').value, 0)); if (q >= 1 && q <= E.MAX_QTY) { A.ticket.qty = q; renderTicket(views().pub, views().priv); } });
    $('priceIn').addEventListener('input', () => { const p = $('priceIn').value.trim(); if (/^-?\d+$/.test(p)) { A.ticket.price = clampP(p); renderTicket(views().pub, views().priv); } });
    $('placeBtn').addEventListener('click', () => {
      const t = A.ticket;
      act({ t: 'o', c: A.sel, d: t.side === 'sell' ? 's' : 'b', m: t.type === 'market' ? 'm' : 'l', q: t.qty, p: t.price });
    });
    $('peekBtn').addEventListener('click', () => act({ t: 'k', c: A.sel }));
    $('orders').addEventListener('click', (e) => { const b = e.target.closest('button[data-oid]'); if (b) act({ t: 'x', i: num(b.dataset.oid) }); });
  }

  function decorate() {
    const rot = [-18, -6, 6, 18], suits = ['\u2660', '\u2665', '\u2663', '\u2666'], prices = [38, 44, 41, 36];
    $('fan').innerHTML = CO.slice(0, 4).map((c, i) => '<div class="pc" style="transform:rotate(' + rot[i] + 'deg) translateY(' + Math.abs(rot[i]) * 0.6 + 'px)"><div class="band" style="background:' + c.color + '"></div><div class="co">' + c.name + '</div><div class="big">$' + prices[i] + '</div><div class="suit" style="color:' + (i % 2 ? '#d2302a' : '#1b1b1b') + '">' + suits[i] + ' ' + suits[i] + ' ' + suits[i] + '</div></div>').join('');
    $('schedSteps').innerHTML = E.makeSchedule(4).map((ev) => '<span>' + mmss((1 - ev.at) * 25 * 60000) + ' left · ' + (ev.kind === 'report' ? 'Analyst report ' + ev.round : CO[ev.co].name + ' earnings') + '</span>').join('') + '<span>0:00 · Market closes, cards revealed</span>';
  }

  function boot(data) {
    A.me = loadMe();
    A.sessionStart = Date.now();
    data = data || {};
    if (data.me && typeof data.me.id === 'string') A.me = data.me;
    decorate();
    bind();
    if (data.mode === 'solo' && data.game) startHosting(data.game, 'solo');
    else if (data.mode === 'host' && data.game && data.game.schedule) { A.game = data.game; A.mode = 'host'; E.addPlayer(A.game, A.me.id, A.me.name, A.me.color, false); A.game.lastTick = Date.now(); }
    else if (data.mode === 'player' && CODE_RE.test(data.code || '')) { A.mode = 'player'; A.code = data.code; A.pending = Array.isArray(data.pending) ? data.pending : []; A.hostSeenAt = Date.now(); }
    if (typeof data.sel === 'number') A.sel = data.sel;
    if (data.ticket) Object.assign(A.ticket, data.ticket);
    if (WEB) {
      const t = new URLSearchParams(location.search).get('t');
      if (t && CODE_RE.test(t.toUpperCase())) { $('codeIn').value = t.toUpperCase(); setTimeout(() => (A.me.name ? $('joinBtn') : $('nameIn')).focus(), 50); }
      // A small ping keeps a free host from putting the server to sleep mid-game.
      setInterval(() => { if (A.mode === 'player' && A.token) post('/api/ping', {}); }, 120000);
    }
    render();
    initNet();
    setInterval(loop, 250);
    const hot = self.claude && self.claude.hot;
    if (hot && hot.snapshot) hot.snapshot(() => ({ mode: A.mode, me: A.me, code: A.code, game: A.mode === 'host' || A.mode === 'solo' ? A.game : null, pending: A.pending, sel: A.sel, ticket: A.ticket }));
  }

  const hot = self.claude && self.claude.hot;
  if (hot && hot.ready) hot.ready(boot); else boot((hot && hot.data) || {});

  // Exposed for automated tests only.
  self.__deckstreet = A;
}
