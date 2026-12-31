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
    lastToast: 0, hostSeenAt: 0, tab: { tabsA: 'holdings', tabsB: 'board' }, ot: { t: 'C', x: 'e', k: 40, side: 'buy', type: 'limit', qty: 1, price: 5 }, lb: { now: 40, back: 50 }, ll: { who: '', now: 45, back: 50 }, lr: {}, bt: { side: 'buy', type: 'limit', qty: 1, price: 9 }, dealTo: null, dirty: true, lastPubKey: '', lastPubAt: 0, lastPv: {}, lastSave: 0, confirmLeave: 0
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
    // Deal cards belong to a live round: clear them whenever the market isn't on screen or the round has ended.
    { const pv = A.mode === 'home' ? null : views().pub; if (!pv || pv.s === 'lobby' || pv.s === 'over') { setHTML($('dealStack'), ''); A.dealNotes = []; } }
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
  const KIND_LABEL = (k) => String(k || '').split('+').filter((x) => E.BOT_KINDS[x]).map((x) => E.BOT_KINDS[x].label).join(' + ');
  const nCo = (pub) => Math.max(1, Math.min(CO.length, num(pub && pub.n, 4)));
  const startVal = (n, pub) => E.START_CASH + E.START_SHARES * E.START_PRICE * n + (pub && pub.bd ? num(pub.bs) * E.BOND_FACE * n : 0);
  const peekLabel = (pc) => (num(pc) ? money(pc) : 'free');
  function colourNames(text) {
    let h = esc(text);
    CO.forEach((c, i) => { h = h.split(c.name).join(coName(i)); });
    return h;
  }

  // ---- lobby -----------------------------------------------------------------
  function playerRows(pub) {
    return (pub.pl || []).map((p) => {
      const on = p[9] == null ? 1 : p[9];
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
    const dv = Array.isArray(pub.dv) ? pub.dv : [];
    setHTML($('lobbySettings'), Math.round(num(pub.d) / 60000) + ' minutes · ' + n + ' companies · peeks ' + peekLabel(pub.pc) + ' · everyone starts with ' + money(startVal(n, pub)) +
      (dv.length ? ' · dividends from ' + dv.map((i) => coName(i)).join(', ') + ' at halfway' : '') + (pub.op ? ' · ' + (pub.am ? 'American' : 'European') + ' options' : '') + ' · cash can go to −' + money(pub.mb == null ? 200 : pub.mb) +
      (pub.dl ? ' · deals' : '') + (pub.ln ? ' · player loans' : '') + (pub.bd ? ' · ' + num(pub.bs) + ' bonds of each company' : '') + '<div class="row" style="margin-top:8px">' + CO.slice(0, n).map((c, i) => coName(i)).join(' ') + '</div>');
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
      $('divCount').value = String(g ? g.divCount : dv.length);
      $('optToggle').checked = g ? !!g.options : !!pub.op;
      const am = g ? !!g.american : !!pub.am;
      $('mbCount').value = money(g ? g.maxBorrow : num(pub.mb, 200));
      $('dealToggle').checked = g ? !!g.dealsOn : !!pub.dl;
      $('lendToggle').checked = g ? !!g.lending : !!pub.ln;
      $('bondToggle').checked = g ? !!g.bonds : !!pub.bd;
      $('bsCount').value = String(g ? g.bondStart : num(pub.bs, 5));
      $('bondRow').classList.toggle('hidden', !$('bondToggle').checked);
      $('styleRow').classList.toggle('hidden', !$('optToggle').checked);
      for (const b of $('styleSeg').children) b.setAttribute('aria-pressed', String((b.dataset.v === 'am') === am));
      if (document.activeElement !== $('peekRange')) $('peekRange').value = String(pc);
      $('peekVal').textContent = peekLabel(pc);
    }
    const invite = WEB && A.code ? location.origin + location.pathname + '?t=' + A.code : '';
    $('inviteRow').classList.toggle('hidden', !invite);
    $('inviteLink').textContent = invite;
  }

  // ---- game ----------------------------------------------------------------
  const cardHTML = (c, withVal) => '<span class="mc' + (E.isBlack(c) ? '' : ' r') + '">' + esc(E.cardLabel(c)) + (withVal ? '<small>' + signed(E.cardValue(c)) + '</small>' : '') + '</span>';

  // A small price chart with its axes labelled: price up the side, time into the round along the bottom.
  function spark(h, color, times, nowSec) {
    const pts = (h || []).map((x) => num(x, 40));
    const ts = Array.isArray(times) && times.length === pts.length ? times.map((x) => num(x, 0)) : pts.map((_, i) => i);
    const clock = (sec) => Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
    const end = Math.max(ts[ts.length - 1] || 0, num(nowSec, 0), ts[0] + 1);
    if (pts.length && pts[pts.length - 1] != null) { pts.push(pts[pts.length - 1]); ts.push(end); } // the line runs on to now
    const lo0 = Math.min(...pts), hi0 = Math.max(...pts);
    const pad = Math.max(1, (hi0 - lo0) * 0.1), lo = Math.max(0, Math.floor(lo0 - pad)), hi = Math.ceil(hi0 + pad), span = hi - lo || 1;
    const t0 = ts[0], tspan = end - t0 || 1;
    const d = pts.map((p, i) => (i ? 'L' : 'M') + ((ts[i] - t0) * 100 / tspan).toFixed(1) + ' ' + (32 - (p - lo) / span * 30).toFixed(1)).join(' ');
    const grid = [1, 17, 32].map((y) => '<line x1="0" y1="' + y + '" x2="100" y2="' + y + '" stroke="currentColor" stroke-opacity=".15" vector-effect="non-scaling-stroke"/>').join('');
    return '<span class="chart"><span class="yax" aria-hidden="true"><i>' + money(hi) + '</i><i>' + money(Math.round((hi + lo) / 2)) + '</i><i>' + money(lo) + '</i></span>' +
      '<svg viewBox="0 0 100 34" preserveAspectRatio="none" role="img" aria-label="Price from ' + money(lo) + ' to ' + money(hi) + ' between ' + clock(t0) + ' and ' + clock(end) + ' into the round">' + grid +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2.4" vector-effect="non-scaling-stroke"/></svg>' +
      '<span class="xax" aria-hidden="true"><i>' + clock(t0) + '</i><i class="mute">price · time</i><i>' + clock(end) + '</i></span></span>';
  }

  function newsFor(pub, i) {
    const parts = [];
    (pub.nw || []).forEach((n) => {
      if (n[2] !== i) return;
      if (n[1] === 'r') parts.push('Report ' + num(n[3]));
      else if (n[1] === 'e') parts.push('Earnings ' + signed(n[3]));
      else if (n[1] === 'd') parts.push('Dividend ' + money(n[3]));
    });
    if ((pub.dv || []).indexOf(i) >= 0 && !divPassed(pub)) parts.push('Pays a dividend at halfway');
    return parts.join(' · ') || 'No news yet';
  }

  function nextEvent(pub, rem) {
    const el = num(pub.d) - rem, sched = schedOf(pub);
    for (let i = 0; i < sched.length; i++) {
      if (pub.dn && pub.dn[i]) continue;
      const ev = sched[i];
      const label = ev.kind === 'report' ? 'Analyst report ' + ev.round : ev.kind === 'div' ? 'Dividends' : ev.kind === 'optmid' ? 'Halfway options expire' : CO[ev.co].name + ' earnings';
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
    renderReminders(v.pub, v.remaining);
    renderUpcoming(v.pub, v.remaining);
    checkNotes(v.pub, v.priv);
  }

  // News tab: what's still to come, with a countdown to each.
  function renderUpcoming(pub, rem) {
    if (!$('upcoming')) return;
    const el = num(pub.d) - rem, d = num(pub.d);
    const dv = Array.isArray(pub.dv) ? pub.dv : [];
    const items = schedOf(pub).map((e, i) => ({ e, i })).filter(({ i }) => !(pub.dn && pub.dn[i])).sort((a, b) => a.e.at - b.e.at).map(({ e }) => {
      const label = e.kind === 'report' ? 'Analyst report #' + e.round + ' for every company'
        : e.kind === 'earnings' ? coName(e.co) + ' earnings'
          : e.kind === 'div' ? 'Dividends from ' + dv.map((i) => coName(i)).join(', ')
            : 'Halfway options expire';
      return '<li><span>' + label + '</span><span class="num">in <b>' + mmss(e.at * d - el) + '</b></span></li>';
    });
    if (pub.s !== 'over') items.push('<li><span>Market closes and the cards are revealed' + (pub.op ? ', closing options settle' : '') + '</span><span class="num">in <b>' + mmss(rem) + '</b></span></li>');
    setHTML($('upcoming'), items.join('') || '<li class="mute">Nothing left. The market has closed.</li>');
  }

  // Popups for things that happen to you, like an option you sold being exercised early.
  function checkNotes(pub, priv) {
    if (!priv || !Array.isArray(priv.nt)) return;
    const key = 'ds-notes-' + pub.g + '-' + num(pub.rd, 1);
    if (A.notesKey !== key) { A.notesKey = key; A.notesSeen = num(store.get(key), 0); A.noteQueue = []; }
    priv.nt.forEach((n) => {
      if (!Array.isArray(n) || num(n[0]) <= A.notesSeen) return;
      A.notesSeen = num(n[0]);
      const msg = String(n[1] || '');
      // Answers to your deals go to the corner; anything else (like an early exercise) still gets the big popup.
      if (/ your deal/.test(msg)) { (A.dealNotes = A.dealNotes || []).push({ id: num(n[0]), at: Date.now(), html: colourNames(msg) }); A.dirty = true; }
      else A.noteQueue.push(msg);
    });
    store.set(key, A.notesSeen);
    if (A.noteQueue.length && $('popup').classList.contains('hidden')) {
      $('popupText').innerHTML = colourNames(A.noteQueue.shift());
      $('popup').classList.remove('hidden');
      $('popupOk').focus();
    }
  }

  // The host sends the schedule, so everyone counts down to the same moments.
  function schedOf(pub) {
    if (Array.isArray(pub.sc)) return pub.sc.map((e) => ({ at: num(e[0]), kind: String(e[1]), co: num(e[2]), round: num(e[2]) }));
    return E.makeSchedule(nCo(pub));
  }
  function evIndex(pub, kind) { return schedOf(pub).findIndex((e) => e.kind === kind); }
  function evPassed(pub, kind) { const i = evIndex(pub, kind); return i >= 0 && !!(pub.dn && pub.dn[i]); }
  function evIn(pub, kind, rem) { const e = schedOf(pub).find((x) => x.kind === kind); return e ? e.at * num(pub.d) - (num(pub.d) - rem) : 0; }
  const divPassed = (pub) => evPassed(pub, 'div');
  const midPassed = (pub) => evPassed(pub, 'optmid');

  // The strip under the ticker: dividends coming up or paid, and when options expire.
  function renderReminders(pub, rem) {
    const parts = [];
    const dv = Array.isArray(pub.dv) ? pub.dv : [];
    if (pub.s !== 'over') {
      if (dv.length) {
        if (!divPassed(pub)) parts.push('<span><span class="badge">Dividends</span> ' + dv.map((i) => coName(i)).join(', ') + (dv.length === 1 ? ' pays' : ' pay') + ' out at halfway, in ' + mmss(evIn(pub, 'div', rem)) + '</span>');
        else parts.push('<span><span class="badge">Dividends paid</span> ' + (pub.nw || []).filter((x) => x[1] === 'd').map((x) => coName(x[2]) + ' ' + (num(x[3]) ? money(x[3]) + ' a share' : 'nothing (no positive card)')).join(' · ') + '</span>');
      }
      if (pub.op) parts.push('<span><span class="badge">' + (pub.am ? 'American' : 'European') + ' options</span> ' + (midPassed(pub) ? 'Closing options settle when the market closes, in ' + mmss(rem) : 'Halfway options expire in ' + mmss(evIn(pub, 'optmid', rem)) + (dv.length ? ', a few seconds after the dividends' : '') + '; closing options at the close') + (pub.am ? '. You can exercise any time before expiry.' : '') + '</span>');
    }
    $('remind').classList.toggle('hidden', !parts.length);
    setHTML($('remind'), parts.join(''));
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
    if (over) { setHTML($('dealStack'), ''); renderResults(pub); return; }

    // stock tiles
    const h = priv ? priv.h : [];
    setHTML($('tiles'), pub.co.slice(0, n).map((c, i) => {
      const last = num(c.l, 40), chg = last - E.START_PRICE;
      const bb = c.b && c.b[0], ba = c.a && c.a[0];
      return '<button type="button" class="tile" data-co="' + i + '" aria-pressed="' + (A.sel === i) + '" style="--c:' + CO[i].color + '">' +
        '<span class="head"><span class="nm"><span class="sw" style="background:' + CO[i].color + '"></span>' + coName(i) + ((pub.dv || []).indexOf(i) >= 0 ? ' <span class="badge">' + (divPassed(pub) ? 'Paid div' : 'Dividend') + '</span>' : '') + '</span><span class="small">' + (priv ? 'You hold <b>' + num(h[i]) + '</b>' : '') + '</span></span>' +
        '<span class="head"><span class="px price">' + money(last) + '</span><span class="chg ' + (chg > 0 ? 'up' : chg < 0 ? 'down' : '') + '">' + (chg ? signed(chg) : 'even') + '</span></span>' +
        spark(c.h, CO[i].color, c.t, (num(pub.d) - num(pub.r)) / 1000) +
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
    tabs('tabsA', { orders: priv ? (priv.o || []).length + (priv.oo || []).length + (priv.bo || []).length + (priv.no || []).length : 0, peeks: priv ? (priv.k || []).length : 0 });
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
        (priv.op || []).map((o) => { const m = optMark(pub, o[0]); return '<tr><td>' + optName(o[0]) + '</td><td class="num">' + num(o[1]) + '</td><td class="num">' + money(m) + '</td><td class="num">' + money(num(o[1]) * m) + '</td></tr>'; }).join('') +
        (pub.bd ? (priv.bn || []).slice(0, n).map((q, i) => { if (!q) return ''; const m = bondMark(pub, i); return '<tr><td>' + coName(i) + (q < 0 ? ' bonds (short)' : ' bonds') + '</td><td class="num">' + num(q) + '</td><td class="num">' + money(m) + '</td><td class="num">' + money(num(q) * m) + '</td></tr>'; }).join('') : '') +
        (priv.np || []).filter((x) => x[0] !== A.me.id && num(x[1]) > 0).map((x) => { const m = noteMark(pub, x[0]); return '<tr><td>' + who(nameOf(pub, x[0]), colorOf(pub, x[0])) + ' owes you ' + money(num(x[1]) * E.NOTE_FACE) + ' at the close</td><td class="num">' + num(x[1]) + ' notes</td><td class="num">' + money(m) + '</td><td class="num">' + money(num(x[1]) * m) + '</td></tr>'; }).join('') +
        ((priv.np || []).some((x) => x[0] === A.me.id && num(x[1]) < 0) ? (() => { const q = -num((priv.np.find((x) => x[0] === A.me.id) || [0, 0])[1]); return '<tr><td>You owe ' + money(q * E.NOTE_FACE) + ' at the close to ' + ((priv.nh || []).map((h) => who(nameOf(pub, h[0]), colorOf(pub, h[0])) + ' ' + money(num(h[1]) * E.NOTE_FACE)).join(', ') || 'note holders') + '</td><td class="num">' + q + ' notes</td><td class="num">' + money(E.NOTE_FACE) + '</td><td class="num down">' + money(-q * E.NOTE_FACE) + '</td></tr>'; })() : '') +
        '<tr><td>Cash</td><td></td><td></td><td class="num ' + (priv.c < 0 ? 'down' : '') + '">' + money(priv.c) + '</td></tr>' +
        (interest ? '<tr><td>Interest owed at the close</td><td></td><td></td><td class="num down">' + money(-interest) + '</td></tr>' : '') +
        '<tr class="tot"><td>Net worth</td><td></td><td></td><td class="num"><b>' + money(priv.nw != null ? priv.nw : 0) + '</b></td></tr></tbody></table>' +
        '<p class="small mute">' + num(priv.n) + ' trades · ' + num(priv.pk) + ' peeks. Shares are valued at their last traded price until the cards are revealed.</p>');
      const warns = [];
      if (!num(priv.n)) warns.push('Everyone has to make at least one trade. Players with none rank last.');
      if (priv.c < 0) warns.push('You’re borrowing ' + money(-priv.c) + '. It costs 10% at the close.');
      priv.h.slice(0, n).forEach((x, i) => { if (x < 0) warns.push('You’re short ' + -x + ' ' + CO[i].name + '. You gain if its cards add up low.'); });
      setHTML($('deskWarn'), warns.map((w) => '<div class="warn">' + colourNames(w) + '</div>').join(''));
      setHTML($('orders'), (priv.o || []).map((o) => '<li><span>' + (o[2] === 'b' ? 'Buy ' : 'Sell ') + num(o[4]) + ' ' + coName(o[1]) + ' at ' + money(o[3]) + '</span><button type="button" data-oid="' + num(o[0]) + '">Cancel</button></li>').join('') +
        (priv.oo || []).map((o) => '<li><span>' + (o[2] === 'b' ? 'Buy ' : 'Sell ') + num(o[4]) + ' ' + optName(o[1]) + ' at ' + money(o[3]) + '</span><button type="button" data-oid="' + num(o[0]) + '">Cancel</button></li>').join('') +
        (priv.bo || []).map((o) => '<li><span>' + (o[2] === 'b' ? 'Buy ' : 'Sell ') + num(o[4]) + ' ' + coName(o[1]) + ' bonds at ' + money(o[3]) + '</span><button type="button" data-oid="' + num(o[0]) + '">Cancel</button></li>').join('') +
        (priv.no || []).map((o) => '<li><span>' + (o[2] === 'b' ? 'Buy ' : 'Sell ') + num(o[4]) + ' ' + (o[1] === A.me.id ? 'of your own notes' : esc(nameOf(pub, o[1])) + ' notes') + ' at ' + money(o[3]) + '</span><button type="button" data-oid="' + num(o[0]) + '">Cancel</button></li>').join('') ||
        '<li class="mute">No open orders</li>');
      setHTML($('peeks'), (priv.k || []).slice().reverse().map((k) => {
        const cards = (k[2] || []).map((x) => num(x)).filter((x) => x >= 0 && x < 52);
        return '<li><span>' + coName(k[0]) + '</span><span class="mini">' + cards.map((x) => cardHTML(x)).join('') + '</span><span class="num">' + signed(E.sumCards(cards)) + '</span></li>';
      }).join('') || '<li class="mute">Peek to see three cards from a stack. Each peek is a fresh random draw.</li>');
    } else {
      setHTML($('holdings'), '<p class="mute small">Waiting for your seat…</p>');
      setHTML($('deskWarn'), ''); setHTML($('orders'), ''); setHTML($('peeks'), '');
    }

    renderOptions(pub, priv);
    renderCredit(pub, priv);

    // net worth leaderboard: no cash or shares, just the total
    const sv = startVal(n, pub);
    const board = (pub.pl || []).slice().sort((a, b) => num(b[6]) - num(a[6]));
    const canDeal = pub.dl && pub.s !== 'over';
    setHTML($('board'), '<table><thead><tr><th>#</th><th>Player</th><th>Net worth</th><th>Return</th><th>Borrowed</th><th>Credit</th>' + (canDeal ? '<th></th>' : '') + '</tr></thead><tbody>' + board.map((p, i) =>
      '<tr class="' + (p[0] === A.me.id ? 'me' : '') + '"><td>' + (i + 1) + '</td><td>' + who(p[1], p[2], p[0] === A.me.id) + (p[3] && KIND_LABEL(p[7]) ? ' <span class="small mute">' + esc(KIND_LABEL(p[7])) + '</span>' : '') + (p[9] === 0 ? ' <span class="small mute">away</span>' : '') + '</td><td class="num">' + money(p[6]) + '</td><td class="num ' + (num(p[6]) >= sv ? 'up' : 'down') + '">' + pct(num(p[6]) / sv - 1) + '</td><td class="num">' + money(p[8] || 0) + '</td><td>' + gradeBadge(p) + '</td>' +
      (canDeal ? '<td>' + (p[0] === A.me.id ? '' : '<button type="button" class="dealbtn" data-deal="' + esc(p[0]) + '">Deal ▾</button>') + '</td>' : '') + '</tr>').join('') +
      '</tbody></table><p class="small mute">Shares count at their last traded price (never below $0) until the close. Borrowed is bank borrowing plus loans from other players. Credit grades run from AAA (no borrowing) to D (owes more than they’re worth), by how much of a player’s assets is borrowed. Nobody sees anyone else’s cash or holdings.</p>');

    // news
    const d = num(pub.d);
    const items = (pub.nw || []).slice().reverse().map((x) => {
      const when = mmss(d - num(x[0])) + ' left';
      if (x[1] === 'r') return '<li><span>' + coName(x[2]) + ' analyst report #' + num(x[4]) + '</span><span class="num"><b>' + num(x[3]) + '</b> <span class="small mute">' + when + '</span></span></li>';
      if (x[1] === 'd') return '<li><span>' + coName(x[2]) + (num(x[3]) ? ' paid a dividend per share' : ' had no positive card, so no dividend') + '</span><span class="num"><b>' + money(x[3]) + '</b> <span class="small mute">' + when + '</span></span></li>';
      if (x[1] === 'x') return '<li><span>' + optName(x[2]) + ' exercised</span><span class="num"><b>' + num(x[3]) + '</b> <span class="small mute">' + when + '</span></span></li>';
      return '<li><span>' + coName(x[2]) + ' earnings</span><span class="num"><b>' + signed(x[3]) + '</b> <span class="small mute">' + when + '</span></span></li>';
    });
    setHTML($('news'), items.join('') || '<li class="mute">Nothing yet</li>');

    // trades
    const pl = pub.pl || [];
    const person = (k) => (pl[k] ? who(pl[k][1], pl[k][2], pl[k][0] === A.me.id) : 'Someone');
    setHTML($('tape'), (pub.tr || []).slice().reverse().map((t) => '<li><span>' + person(t[3]) + ' bought ' + num(t[2]) + ' ' + coName(t[0]) + ' from ' + person(t[4]) + '</span><b class="num">' + money(t[1]) + '</b></li>').join('') || '<li class="mute">No trades yet</li>');
  }

  // ---- options ---------------------------------------------------------------
  const optName = (key) => { const s = E.parseKey(key); return s ? coName(s.co) + ' ' + s.k + ' ' + (s.t === 'C' ? 'call' : 'put') + ' <span class="small mute">' + (s.x === 'm' ? 'halfway' : 'close') + '</span>' : '?'; };
  const optKey = () => E.seriesKey(A.sel, A.ot.t, A.ot.k, A.ot.x);
  function optMark(pub, key) {
    const row = (pub.os || []).find((r) => r[0] === key);
    if (row && row[3] != null) return num(row[3]);
    const s = E.parseKey(key); if (!s || !pub.co[s.co]) return 0;
    const px = Math.max(0, num(pub.co[s.co].l, 40));
    return s.t === 'C' ? Math.max(0, px - s.k) : Math.max(0, s.k - px);
  }

  function renderOptions(pub, priv) {
    const on = !!pub.op;
    $('optArea').classList.toggle('hidden', !on);
    if (!on) return;
    const t = A.ot, mid = midPassed(pub);
    if (mid && t.x === 'm') t.x = 'e';
    $('oFor').innerHTML = 'Trading ' + (pub.am ? 'American' : 'European') + ' options on ' + coName(A.sel) + '. Pick another company above to switch.';
    for (const [id, val] of [['oTypeSeg', t.t], ['oExpSeg', t.x], ['oSideSeg', t.side], ['oKindSeg', t.type]]) for (const b of $(id).children) b.setAttribute('aria-pressed', String(b.dataset.v === val));
    $('oExpSeg').children[0].disabled = mid;
    $('oPriceLbl').classList.toggle('hidden', t.type === 'market');
    if (document.activeElement !== $('oKIn')) $('oKIn').value = String(t.k);
    if (document.activeElement !== $('oQIn')) $('oQIn').value = String(t.qty);
    if (document.activeElement !== $('oPIn')) $('oPIn').value = String(t.price);
    const key = optKey();
    const pos = priv ? ((priv.op || []).find((o) => o[0] === key) || [key, 0])[1] : 0;
    // Which part of the order closes an existing position and which opens a new one.
    const closing = t.side === 'buy' ? Math.min(t.qty, Math.max(0, -pos)) : Math.min(t.qty, Math.max(0, pos));
    const opening = t.qty - closing;
    const verb = t.side === 'buy' ? 'Buy' : 'Sell';
    const what = (closing ? verb + ' ' + closing + ' to close' : '') + (closing && opening ? ', ' : '') + (opening ? (closing ? '' : verb + ' ') + opening + ' to open' : '');
    const b = $('oPlaceBtn');
    b.textContent = what + ': ' + CO[A.sel].name + ' ' + t.k + ' ' + (t.t === 'C' ? 'call' : 'put') + (t.qty > 1 ? 's' : '') + (t.type === 'market' ? ' at market' : ' at ' + money(t.price));
    b.style.background = t.side === 'buy' ? '#1f9d5c' : 'var(--red)'; b.style.color = '#fff';
    b.disabled = !(pub.s === 'live' && priv);
    setHTML($('oRoom'), priv && priv.room ? 'You can commit ' + money(priv.room.c) + ' more before reaching the −' + money(pub.mb == null ? 200 : pub.mb) + ' cash limit, and sell or be called for ' + num((priv.room.s || [])[A.sel]) + ' more ' + coName(A.sel) + ' shares. A sold put counts its strike against your cash; a sold call counts as a share you may have to deliver.' : '');
    // your positions
    setHTML($('oPos'), priv && (priv.op || []).length ? priv.op.map((o) => {
      const s = E.parseKey(o[0]); if (!s) return '';
      const q = num(o[1]), ex = num(o[2], -1);
      const exRow = s.x === 'm' && q > 0 && !mid ? '<span class="row"><span class="small mute">At halfway:</span>' +
        [[-1, 'Auto'], [1, 'Exercise'], [0, 'Let lapse']].map(([v, l]) => '<button type="button" data-ex="' + esc(o[0]) + '" data-v="' + v + '" aria-pressed="' + (ex === v) + '">' + l + '</button>').join('') + '</span>' : '';
      const now = pub.am && q > 0 && pub.s === 'live' ? '<button type="button" data-now="' + esc(o[0]) + '">Exercise now</button>' : '';
      return '<li><div class="opos"><span class="row"><span class="grow">' + (q > 0 ? 'Long ' : 'Short ') + Math.abs(q) + ' ' + optName(o[0]) + '</span><span class="num">' + money(optMark(pub, o[0])) + '</span>' + now + '<button type="button" data-close="' + esc(o[0]) + '" data-q="' + q + '">Close</button></span>' + exRow + '</div></li>';
    }).join('') : '<li class="mute">No option positions yet.</li>');
    // the chain for this company
    const rows = (pub.os || []).filter((r) => { const s = E.parseKey(r[0]); return s && s.co === A.sel; })
      .sort((a, b) => { const x = E.parseKey(a[0]), y = E.parseKey(b[0]); return (x.x === y.x ? 0 : x.x === 'm' ? -1 : 1) || x.k - y.k || (x.t < y.t ? -1 : 1); });
    setHTML($('oBookTitle'), coName(A.sel) + ' options');
    setHTML($('oChain'), '<thead><tr><th>Expires</th><th>Strike</th><th>Type</th><th>Bid</th><th>Offer</th><th>Last</th></tr></thead><tbody>' + (rows.map((r) => {
      const s = E.parseKey(r[0]), bb = r[1] && r[1][0], ba = r[2] && r[2][0];
      return '<tr data-key="' + esc(r[0]) + '" class="' + (r[0] === key ? 'sel' : '') + '"><td>' + (s.x === 'm' ? 'Halfway' : 'Close') + '</td><td class="num">' + s.k + '</td><td>' + (s.t === 'C' ? 'Call' : 'Put') + '</td><td class="num">' + (bb ? money(bb[0]) + ' ×' + num(bb[1]) : '—') + '</td><td class="num">' + (ba ? money(ba[0]) + ' ×' + num(ba[1]) : '—') + '</td><td class="num">' + (r[3] == null ? '—' : money(r[3])) + '</td></tr>';
    }).join('') || '<tr><td colspan="6" class="mute">No ' + CO[A.sel].name + ' options are quoted yet. Post the first bid or offer.</td></tr>') + '</tbody>');
    const sel = (pub.os || []).find((r) => r[0] === key);
    setHTML($('oDepthTitle'), 'Depth: ' + optName(key));
    const lv = (x, cls) => '<div class="lv ' + cls + '"><i style="width:' + Math.min(100, num(x[1]) * 20) + '%"></i><span>' + money(x[0]) + '</span><span>' + num(x[1]) + '</span></div>';
    setHTML($('oDepth'), '<div><div class="small mute">Bids</div>' + ((sel && sel[1] || []).map((x) => lv(x, 'bid')).join('') || '<div class="small mute">None</div>') + '</div><div><div class="small mute">Offers</div>' + ((sel && sel[2] || []).map((x) => lv(x, 'ask')).join('') || '<div class="small mute">None</div>') + '</div>');
    const pl = pub.pl || [];
    const person = (k) => (pl[k] ? who(pl[k][1], pl[k][2], pl[k][0] === A.me.id) : 'Someone');
    setHTML($('oTape'), (pub.ot || []).slice().reverse().map((x) => '<li><span>' + person(x[3]) + ' bought ' + num(x[2]) + ' ' + optName(x[0]) + ' from ' + person(x[4]) + '</span><b class="num">' + money(x[1]) + '</b></li>').join('') || '<li class="mute">No option trades yet</li>');
  }

  // ---- deals, loans and bonds ---------------------------------------------------
  const nameOf = (pub, id) => { const p = (pub.pl || []).find((x) => x[0] === id); return p ? p[1] : 'Someone'; };
  const colorOf = (pub, id) => { const p = (pub.pl || []).find((x) => x[0] === id); return p ? p[2] : '#888888'; };
  const pctRate = (price, face) => (num(price) > 0 ? ((face / num(price) - 1) * 100).toFixed(1) + '%' : '—');
  function bondMark(pub, i) { const r = (pub.bo || [])[i]; return r && r[2] != null ? num(r[2]) : E.BOND_FACE; }
  function noteMark(pub, id) { const r = (pub.lo || []).find((x) => x[0] === id); return r && r[3] != null ? num(r[3]) : E.NOTE_FACE; }
  // A player's credit grade as a small coloured badge.
  function gradeBadge(p) {
    if (!p) return '';
    const g = E.creditRating(num(p[6]), num(p[8]));
    const tone = g[0] === 'A' ? 'ga' : g[0] === 'B' ? 'gb' : 'gc';
    return '<span class="grade ' + tone + '" title="Credit grade from net worth and borrowing">' + g + '</span>';
  }
  function bundleText(b, n) {
    const parts = [];
    if (num(b.c)) parts.push(money(b.c));
    (b.s || []).slice(0, n).forEach((q, i) => { if (num(q)) parts.push(num(q) + ' ' + coName(i) + ' share' + (q > 1 ? 's' : '')); });
    (b.b || []).slice(0, n).forEach((q, i) => { if (num(q)) parts.push(num(q) + ' ' + coName(i) + ' bond' + (q > 1 ? 's' : '')); });
    return parts.join(', ') || 'nothing';
  }

  function renderCredit(pub, priv) {
    const n = nCo(pub);
    const any = pub.dl || pub.ln || pub.bd;
    $('creditArea').classList.toggle('hidden', !any);
    if (!any) return;
    $('lendPanel').classList.toggle('hidden', !(pub.dl || pub.ln));
    $('dealBox').classList.toggle('hidden', !pub.dl);
    $('loanBox').classList.toggle('hidden', !pub.ln);
    $('bondPanel').classList.toggle('hidden', !pub.bd);
    // pending deals
    if (pub.dl) {
      const inc = (priv && priv.di) || [], out = (priv && priv.dq) || [];
      setHTML($('dealList'), inc.map((d) => '<li><span>' + who(nameOf(pub, d[1]), colorOf(pub, d[1])) + ' offers ' + bundleText(d[3], n) + ' for your ' + bundleText(d[4], n) + '</span><span class="row"><button type="button" data-dacc="' + num(d[0]) + '">Accept</button><button type="button" data-ddec="' + num(d[0]) + '">Decline</button></span></li>').join('') +
        out.map((d) => '<li><span>To ' + who(nameOf(pub, d[2]), colorOf(pub, d[2])) + ': you give ' + bundleText(d[3], n) + ' for ' + bundleText(d[4], n) + ' <span class="small mute">waiting</span></span><button type="button" data-ddec="' + num(d[0]) + '">Cancel</button></li>').join('') ||
        '<li class="mute">No deals waiting.</li>');
    }
    // loans: borrowers post requests, lenders post offers, and either side can take the other's
    if (pub.ln) {
      const pl = pub.pl || [], humans = pl.filter((p) => !p[3]), me = A.me.id;
      const idOf = (i) => (pl[i] || [])[0];
      const lq = (pub.lq || []).map((r) => ({ side: r[0], iss: idOf(r[1]), by: idOf(r[2]), px: num(r[3]), q: num(r[4]) })).filter((r) => r.iss && r.by);
      const live = pub.s === 'live' && !!priv;
      const tag = (id) => { const p = pl.find((x) => x[0] === id) || []; return who(p[1] || '?', p[2], id === me) + ' ' + gradeBadge(p) + (p[3] && KIND_LABEL(p[7]) ? ' <span class="small mute">' + esc(KIND_LABEL(p[7])) + '</span>' : ''); };
      const credit = (id) => { const p = pl.find((x) => x[0] === id) || []; return '<span class="small mute">worth ' + money(p[6] || 0) + ', borrowed ' + money(p[8] || 0) + ' in all</span>'; };
      const deal = (r) => money(Math.round(r.px * r.q * 100) / 100) + ' now, ' + money(r.q * E.NOTE_FACE) + ' back at the close (' + pctRate(r.px, E.NOTE_FACE) + ')';
      // Borrow side
      const b = A.lb, bq = Math.max(1, Math.round(b.back / E.NOTE_FACE)), bpx = Math.round(b.now / bq * 100) / 100;
      if (document.activeElement !== $('lbNow')) $('lbNow').value = String(b.now);
      if (document.activeElement !== $('lbBack')) $('lbBack').value = String(b.back);
      setHTML($('lbExplain'), bpx > E.NOTE_FACE * 2 || bpx <= 0 ? 'You can get at most ' + money(b.back * 2) + ' now for repaying ' + money(b.back) + '.' :
        'You ask for ' + money(Math.round(bpx * bq * 100) / 100) + ' now and repay ' + money(bq * E.NOTE_FACE) + ' at the close: ' + pctRate(bpx, E.NOTE_FACE) + ' interest. Anyone can take it.');
      $('lbPost').disabled = !live || bpx > E.NOTE_FACE * 2 || bpx <= 0;
      const offersToMe = lq.filter((r) => r.side === 'b' && r.iss === me && r.by !== me);
      setHTML($('lbOffers'), offersToMe.map((r) => '<li><span>' + tag(r.by) + ' lends you ' + deal(r) + '</span><button type="button" data-lborrow="' + esc(r.by) + '" data-px="' + r.px + '" data-q="' + r.q + '"' + (live ? '' : ' disabled') + '>Borrow</button></li>').join('') || '<li class="mute">Nobody has offered to lend to you yet.</li>');
      // Lend side
      const requests = lq.filter((r) => r.side === 's' && r.by === r.iss && r.iss !== me);
      setHTML($('llRequests'), requests.map((r) => '<li><span>' + tag(r.iss) + ' wants ' + deal(r) + '<br>' + credit(r.iss) + '</span><button type="button" data-llend="' + esc(r.iss) + '" data-px="' + r.px + '" data-q="' + r.q + '"' + (live ? '' : ' disabled') + '>Lend</button></li>').join('') || '<li class="mute">Nobody is asking to borrow right now.</li>');
      const others = pl.filter((p) => p[0] !== me);
      if (!others.some((p) => p[0] === A.ll.who)) A.ll.who = others.length ? others[0][0] : '';
      const opts = others.map((p) => '<option value="' + esc(p[0]) + '">' + esc(p[1]) + ' · ' + E.creditRating(num(p[6]), num(p[8])) + ' (worth ' + esc(money(p[6])) + ', borrowed ' + esc(money(p[8] || 0)) + ')</option>').join('');
      if (document.activeElement !== $('llWho')) { setHTML($('llWho'), opts || '<option value="">No other players</option>'); $('llWho').value = A.ll.who; }
      const l = A.ll, lqn = Math.max(1, Math.round(l.back / E.NOTE_FACE)), lpx = Math.round(l.now / lqn * 100) / 100;
      if (document.activeElement !== $('llNow')) $('llNow').value = String(l.now);
      if (document.activeElement !== $('llBack')) $('llBack').value = String(l.back);
      const ln = nameOf(pub, l.who);
      setHTML($('llExplain'), !l.who ? 'There’s nobody else to lend to yet.' : lpx > E.NOTE_FACE * 2 || lpx <= 0 ? 'You can lend at most ' + money(l.back * 2) + ' for ' + money(l.back) + ' back.' :
        'You offer ' + esc(ln) + ' ' + money(Math.round(lpx * lqn * 100) / 100) + ' now and get back ' + money(lqn * E.NOTE_FACE) + ' at the close if they can pay: ' + pctRate(lpx, E.NOTE_FACE) + ' interest. ' + esc(ln) + ' can take it.');
      $('llPost').disabled = !live || !l.who || lpx > E.NOTE_FACE * 2 || lpx <= 0;
      // Your own requests and offers
      const mine = (priv && priv.no) || [];
      setHTML($('lMine'), mine.map((o) => {
        const r = { px: num(o[3]), q: num(o[4]) };
        const what = o[1] === me ? (o[2] === 's' ? 'You ask to borrow ' + deal(r) : 'You offer to buy back your own loans: ' + deal(r)) :
          o[2] === 'b' ? 'You offer ' + tag(o[1]) + ' a loan: ' + deal(r) : 'You’re selling a loan to ' + tag(o[1]) + ': ' + deal(r);
        return '<li><span>' + what + '</span><button type="button" data-oid="' + num(o[0]) + '">Cancel</button></li>';
      }).join('') || '<li class="mute">You have no loan requests or offers out.</li>');
      // Trading loans you hold
      const held = ((priv && priv.np) || []).filter((x) => x[0] !== me && num(x[1]) > 0);
      const resale = lq.filter((r) => r.side === 's' && r.by !== r.iss && r.by !== me);
      if (!$('lResale').contains(document.activeElement)) setHTML($('lResale'), held.map((x) => {
        const q = num(x[1]), ask = A.lr[x[0]] != null ? A.lr[x[0]] : q * 9;
        return '<li><span>' + tag(x[0]) + ' owes you ' + money(q * E.NOTE_FACE) + '. Sell it for <input class="fixed" style="width:70px" data-lrin="' + esc(x[0]) + '" inputmode="decimal" value="' + esc(String(ask)) + '"></span><button type="button" data-lsell="' + esc(x[0]) + '" data-q="' + q + '"' + (live ? '' : ' disabled') + '>Sell</button></li>';
      }).join('') + resale.map((r) => '<li><span>' + tag(r.by) + ' sells a loan to ' + tag(r.iss) + ': you pay ' + deal(r) + '</span><button type="button" data-lbuy="' + esc(r.iss) + '" data-px="' + r.px + '" data-q="' + r.q + '"' + (live ? '' : ' disabled') + '>Buy</button></li>').join('') ||
        '<li class="mute">No loans to trade yet.</li>');
      // Who owes what
      const rows = pl.filter((h) => !h[3] || (pub.lo || []).some((x) => x[0] === h[0] && x[4])).map((h) => {
        const r = (pub.lo || []).find((x) => x[0] === h[0]) || [h[0], [], [], null, 0];
        return '<tr><td>' + who(h[1], h[2], h[0] === me) + '</td><td>' + gradeBadge(h) + '</td><td class="num">' + money(h[6]) + '</td><td class="num">' + money(h[8] || 0) + '</td><td class="num">' + money(num(r[4]) * E.NOTE_FACE) + '</td><td class="num">' + (r[3] == null ? '—' : pctRate(r[3], E.NOTE_FACE)) + '</td></tr>';
      }).join('');
      setHTML($('loanTable'), '<thead><tr><th>Player</th><th>Credit</th><th>Net worth</th><th>Borrowed in all</th><th>Owes players</th><th>Last rate</th></tr></thead><tbody>' + rows + '</tbody>');
    }
    // bonds
    if (pub.bd) {
      setHTML($('bondTable'), '<thead><tr><th>Company</th><th>You hold</th><th>Bid</th><th>Offer</th><th>Last</th><th>Implied rate</th></tr></thead><tbody>' + CO.slice(0, n).map((c, i) => {
        const r = (pub.bo || [])[i] || [[], [], null, 0], bb = r[0][0], ba = r[1][0];
        const ref = r[2] != null ? r[2] : ba ? ba[0] : bb ? bb[0] : null;
        return '<tr data-bco="' + i + '" class="' + (i === A.sel ? 'sel' : '') + '"><td>' + coName(i) + '</td><td class="num">' + (priv ? num((priv.bn || [])[i]) : '') + '</td><td class="num">' + (bb ? money(bb[0]) + ' ×' + num(bb[1]) : '—') + '</td><td class="num">' + (ba ? money(ba[0]) + ' ×' + num(ba[1]) : '—') + '</td><td class="num">' + (r[2] == null ? '—' : money(r[2])) + '</td><td class="num">' + (ref == null ? '—' : pctRate(ref, E.BOND_FACE)) + '</td></tr>';
      }).join('') + '</tbody>');
      const t = A.bt;
      for (const [id, val] of [['bSideSeg', t.side], ['bKindSeg', t.type]]) for (const b of $(id).children) b.setAttribute('aria-pressed', String(b.dataset.v === val));
      $('bPriceLbl').classList.toggle('hidden', t.type === 'market');
      if (document.activeElement !== $('bQIn')) $('bQIn').value = String(t.qty);
      if (document.activeElement !== $('bPIn')) $('bPIn').value = String(t.price);
      setHTML($('bFor'), 'Ticket for ' + coName(A.sel) + ' bonds. Tap a row to switch company.');
      $('bPlaceBtn').textContent = (t.side === 'buy' ? 'Buy ' : 'Sell ') + t.qty + ' ' + CO[A.sel].name + ' bond' + (t.qty > 1 ? 's' : '') + (t.type === 'market' ? ' at market' : ' at ' + money(t.price) + ' (' + pctRate(t.price, E.BOND_FACE) + ' implied interest)');
      $('bPlaceBtn').disabled = !(pub.s === 'live' && priv);
    }
    checkDeals(pub, priv);
  }

  // Deal offers, and answers to your own deals, show as small cards in the corner that don't block the screen.
  // An offer's card stays until you answer it, close it, or the offer goes away.
  function checkDeals(pub, priv) {
    if (!priv || !Array.isArray(priv.di)) return;
    const key = 'ds-dealx-' + pub.g + '-' + num(pub.rd, 1);
    if (A.dealsKey !== key) { A.dealsKey = key; A.dealsClosed = new Set((store.get(key) || '').split(',').filter(Boolean).map(Number)); }
    const n = nCo(pub);
    const offers = priv.di.filter((d) => !A.dealsClosed.has(num(d[0])));
    const notes = (A.dealNotes || []).filter((x) => Date.now() - x.at < 6000);
    A.dealNotes = notes;
    // What a bundle is worth at the market: shares at their last trade, bonds at their last trade ($10 if none yet).
    const worth = (b) => {
      if (!b) return 0;
      let v = num(b.c);
      (b.s || []).slice(0, n).forEach((q, i) => { v += num(q) * Math.max(0, num(pub.co[i] && pub.co[i].l, 40)); });
      (b.b || []).slice(0, n).forEach((q, i) => { const r = (pub.bo || [])[i]; v += num(q) * (r && r[2] != null ? num(r[2]) : E.BOND_FACE); });
      return Math.round(v * 100) / 100;
    };
    // A small "Deals" button in the top bar shows how many offers are waiting. Tapping it opens the oldest offer
    // just under the bar; nothing covers the screen unless you open it.
    const top = offers[0];
    if (!offers.length) A.dealOpen = false;
    const newest = offers.length ? num(offers[offers.length - 1][0]) : 0;
    if (newest > num(A.dealSeenMax)) { A.dealSeenMax = newest; A.dealFlashAt = Date.now(); }
    const flash = Date.now() - num(A.dealFlashAt) < 2500;
    let html = '';
    if (offers.length) html += '<button type="button" class="dealpill' + (flash ? ' flash' : '') + '" data-dtoggle="1" aria-expanded="' + !!A.dealOpen + '">Deals <b>' + offers.length + '</b></button>';
    const note = notes[notes.length - 1];
    if (note) html += '<span class="dealnote" data-note="' + note.id + '">' + note.html + '</span>';
    if (top && A.dealOpen) {
      const get = worth(top[3]), give = worth(top[4]), net = Math.round((get - give) * 100) / 100;
      html += '<div class="dealdrop"><div class="dealcard" data-deal="' + num(top[0]) + '">' +
        '<h4>Deal from ' + who(nameOf(pub, top[1]), colorOf(pub, top[1])) + (offers.length > 1 ? ' <span class="small mute">&nbsp;1 of ' + offers.length + '</span>' : '') + '<button type="button" class="x" data-dclose="' + num(top[0]) + '" aria-label="Skip this deal">×</button></h4>' +
        '<span>You get ' + bundleText(top[3], n) + ' <span class="small mute">(' + money(get) + ' at market)</span></span>' +
        '<span>You give ' + bundleText(top[4], n) + ' <span class="small mute">(' + money(give) + ' at market)</span></span>' +
        '<span class="small"><b class="' + (net > 0 ? 'up' : net < 0 ? 'down' : '') + '">' + (net > 0 ? 'You gain ' + money(net) : net < 0 ? 'You lose ' + money(-net) : 'Even') + '</b> at today’s prices</span>' +
        '<span class="row"><button type="button" class="primary" data-cacc="' + num(top[0]) + '">Accept</button><button type="button" data-cdec="' + num(top[0]) + '">Decline</button></span></div></div>';
    }
    setHTML($('dealStack'), html);
  }
  function closeDealCard(id) {
    A.dealsClosed.add(num(id));
    store.set(A.dealsKey, [...A.dealsClosed].slice(-60).join(','));
    A.dirty = true; render();
  }

  function openDeal(toId) {
    const pub = views().pub; if (!pub) return;
    A.dealTo = toId;
    const n = nCo(pub);
    const fields = (side) => '<label>Cash<input type="number" min="0" step="1" data-side="' + side + '" data-k="c" value="0"></label>' +
      CO.slice(0, n).map((c, i) => '<label>' + coName(i) + ' shares<input type="number" min="0" step="1" data-side="' + side + '" data-k="s" data-i="' + i + '" value="0"></label>').join('') +
      (pub.bd ? CO.slice(0, n).map((c, i) => '<label>' + coName(i) + ' bonds<input type="number" min="0" step="1" data-side="' + side + '" data-k="b" data-i="' + i + '" value="0"></label>').join('') : '');
    $('dealGive').innerHTML = fields('give');
    $('dealGet').innerHTML = fields('get');
    $('dealModalTitle').innerHTML = 'Propose a deal to ' + who(nameOf(pub, toId), colorOf(pub, toId));
    dealSummary();
    $('dealModal').classList.remove('hidden');
  }
  function readBundle(side) {
    const n = nCo(views().pub), b = { c: 0, s: Array(n).fill(0), b: Array(n).fill(0) };
    document.querySelectorAll('#dealModal input[data-side="' + side + '"]').forEach((el) => {
      const v = Math.max(0, Math.round(num(el.value, 0)));
      if (el.dataset.k === 'c') b.c = v; else b[el.dataset.k][num(el.dataset.i)] = v;
    });
    return b;
  }
  function dealSummary() {
    const n = nCo(views().pub);
    $('dealSummary').innerHTML = 'You give ' + bundleText(readBundle('give'), n) + ' and get ' + bundleText(readBundle('get'), n) + '. They’ll see it under Deals at the top of their screen.';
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
    const start = num(res.st, startVal(n, pub));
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
      (mine ? '<p style="font-size:18px">You finished <b>' + (res.rows.indexOf(mine) + 1) + ' of ' + res.rows.length + '</b> with <b>' + money(mine[2]) + '</b> (' + pct(mine[2] / start - 1) + ')' + (num(mine[1]) ? ', after ' + money(mine[1]) + ' interest on borrowed cash' : '') + '.' + (num(mine[4]) ? ' You repaid ' + money(mine[5]) + ' of the ' + money(mine[4]) + ' you owed other players.' : '') + (num(mine[6]) ? ' Other players repaid you ' + money(mine[6]) + '.' : '') + '</p>' : '<p class="mute">You’ll be dealt in next round.</p>') +
      '<div class="reveal">' + CO.slice(0, n).map((c, i) => {
        const cards = (res.cards[i] || []).map((x) => num(x));
        const sw = res.sw && res.sw[i];
        const raw = res.raw ? num(res.raw[i]) : num(res.vals[i]);
        const dcard = res.dc && num(res.dc[i], -1) >= 0 ? 'Paid ' + esc(E.cardLabel(num(res.dc[i]))) + ' as a ' + money(E.cardValue(num(res.dc[i]))) + ' dividend. ' : '';
        const swap = dcard + (sw && sw[0] && sw[0].length ? 'Earnings swapped ' + sw[0].map((x) => esc(E.cardLabel(num(x)))).join(', ') + ' out for ' + sw[1].map((x) => esc(E.cardLabel(num(x)))).join(', ') + '. ' : '');
        return '<div class="revrow"><div><div>' + coName(i) + '</div><div class="v">' + money(res.vals[i]) + '</div>' + (raw < 0 ? '<div class="small mute">Cards add up to ' + signed(raw) + ', so each share pays $0</div>' : '') + '</div><div><div class="cardrow">' + cards.map((x) => cardHTML(x, true)).join('') + '</div><span class="small mute">' + swap + 'Last trade ' + money(pub.co[i].l) + '.</span></div></div>';
      }).join('') + '</div>' +
      '<div class="panel" style="margin-top:16px"><h3>Final net worth</h3><table><thead><tr><th>#</th><th>Player</th><th>Value</th><th>Return</th><th>Trades</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="small mute">Doing nothing (keeping the starting shares and $200) would have ended at ' + money(res.mk) + ' (' + pct(res.mk / start - 1) + ').</p></div>' + roundCharts(pub, start) + bestTrades(pub) + cum);
  }

  // Two charts with a line per player: net worth at market prices as the round went, and intrinsic value,
  // which prices everything at what the cards turned out to be worth.
  function lineChart(title, note, ch, pl, series, start) {
    const W = 600, H = 230, L = 58, R = 12, T = 12, B = 34;
    const all = [start];
    ch.p.forEach((r) => r[series].forEach((v) => { if (v != null) all.push(num(v)); }));
    let lo = Math.min(...all), hi = Math.max(...all);
    const pad = Math.max(10, (hi - lo) * 0.08); lo = Math.floor((lo - pad) / 10) * 10; hi = Math.ceil((hi + pad) / 10) * 10;
    const t0 = num(ch.t[0]), t1 = Math.max(t0 + 1, num(ch.t[ch.t.length - 1]));
    const x = (t) => L + (num(t) - t0) / (t1 - t0) * (W - L - R), y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
    const clock = (sec) => Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
    let g = '';
    for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4; g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '" stroke="currentColor" stroke-opacity=".12"/><text x="' + (L - 6) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="currentColor" fill-opacity=".7">' + esc(money(Math.round(v))) + '</text>'; }
    for (let i = 0; i <= 4; i++) { const tt = t0 + (t1 - t0) * i / 4; g += '<text x="' + x(tt).toFixed(1) + '" y="' + (H - B + 16) + '" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity=".7">' + clock(tt) + '</text>'; }
    g += '<text x="' + ((L + W - R) / 2) + '" y="' + (H - 3) + '" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity=".6">time into the round</text>';
    g += '<text transform="translate(12 ' + ((T + H - B) / 2) + ') rotate(-90)" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity=".6">value ($)</text>';
    g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(start).toFixed(1) + '" y2="' + y(start).toFixed(1) + '" stroke="currentColor" stroke-opacity=".45" stroke-dasharray="4 4"/>';
    const lines = ch.p.map((r) => {
      const p = pl[num(r[0])] || [], me = p[0] === A.me.id;
      let d = '', pen = false;
      r[series].forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(ch.t[i]).toFixed(1) + ' ' + y(num(v)).toFixed(1) + ' '; pen = true; });
      return { me, path: '<path d="' + d + '" fill="none" stroke="' + esc(p[2] || '#999') + '" stroke-width="' + (me ? 3.5 : 1.8) + '" stroke-opacity="' + (me ? 1 : 0.85) + '"><title>' + esc(p[1] || '') + '</title></path>' };
    });
    // Your own line goes on top.
    lines.sort((a, b) => a.me - b.me);
    return '<div class="panel" style="margin-top:16px"><h3>' + title + '</h3><p class="small mute">' + note + '</p>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;display:block" role="img" aria-label="' + esc(title) + ' for each player over the round">' + g + lines.map((l) => l.path).join('') + '</svg></div>';
  }
  function roundCharts(pub, start) {
    const ch = pub.res && pub.res.ch;
    if (!ch || !Array.isArray(ch.t) || ch.t.length < 2 || !Array.isArray(ch.p)) return '';
    const pl = pub.pl || [];
    const legend = '<div class="legend">' + ch.p.map((r) => { const p = pl[num(r[0])] || []; return '<span><i style="background:' + esc(p[2] || '#999') + '"></i>' + esc(p[1] || 'Player') + (p[0] === A.me.id ? ' (you)' : '') + '</span>'; }).join('') + '</div>';
    return lineChart('Net worth during the round', 'At market prices as the round went: last trades for shares, options, bonds and loans. The dashed line is where everyone started.', ch, pl, 1, start) +
      lineChart('Intrinsic value during the round', 'The same holdings priced at what the cards turned out to be worth, including dividends still to come and loans at what they really repaid.', ch, pl, 2, start) + legend;
  }
  function bestTrades(pub) {
    const bt = pub.res && pub.res.bt;
    if (!Array.isArray(bt) || !bt.length) return '';
    const pl = pub.pl || [];
    const nm = (i) => { const p = pl[num(i)] || []; return who(p[1] || 'Player', p[2], p[0] === A.me.id); };
    const items = bt.map((r) => {
      const [k, what, q, px, win, lose, gain, wb] = r;
      const buyer = wb ? win : lose, seller = wb ? lose : win;
      let line;
      if (k === 's') line = nm(buyer) + ' bought ' + num(q) + ' ' + coName(num(what)) + ' share' + (q > 1 ? 's' : '') + ' from ' + nm(seller) + ' at ' + money(px);
      else if (k === 'o') line = nm(buyer) + ' bought ' + num(q) + ' ' + esc(E.seriesLabel(String(what), q > 1)) + ' from ' + nm(seller) + ' at ' + money(px);
      else if (k === 'b') line = nm(buyer) + ' bought ' + num(q) + ' ' + coName(num(what)) + ' bond' + (q > 1 ? 's' : '') + ' from ' + nm(seller) + ' at ' + money(px);
      else if (k === 'n') line = nm(buyer) + ' paid ' + nm(seller) + ' ' + money(Math.round(px * q * 100) / 100) + ' for a ' + money(q * E.NOTE_FACE) + ' loan to ' + nm(what);
      else line = 'Deal: ' + nm(buyer) + ' gave ' + esc(Array.isArray(what) ? what[0] : '') + ' to ' + nm(seller) + ' for ' + esc(Array.isArray(what) ? what[1] : '');
      return '<li><span>' + line + '</span><span class="num"><b class="up">' + nm(win) + ' +' + money(gain) + '</b></span></li>';
    }).join('');
    return '<div class="panel" style="margin-top:16px"><h3>Most profitable trades</h3><p class="small mute">Each trade valued at what the cards turned out to be worth. What one side made, the other lost.</p><ol class="list besttrades">' + items + '</ol></div>';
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
    if (game.schedule.some((e) => e.kind === 'mid')) {
      const i = game.schedule.findIndex((e) => e.kind === 'mid'), was = game.done[i];
      game.schedule.splice(i, 1, { at: 0.5, kind: 'div' }, { at: 0.5, kind: 'optmid' }); game.done.splice(i, 1, was, was);
    }
    if (!game.bbooks) {
      game.bbooks = game.books.map(() => ({ bids: [], asks: [] })); game.blast = game.books.map(() => null); game.bvol = game.books.map(() => 0);
      game.nbooks = {}; game.nlast = {}; game.nvol = {}; game.deals = []; game.dealId = 0;
      if (game.maxBorrow == null) game.maxBorrow = 200;
      if (game.dealsOn == null) game.dealsOn = true;
      Object.values(game.players).forEach((p) => { p.bonds = p.bonds || game.books.map(() => 0); p.npos = p.npos || {}; p.notes = p.notes || []; });
    }
    if (!game.obooks) { game.obooks = {}; game.olast = {}; game.ovol = {}; game.otrades = []; game.divCos = []; game.divCount = 0; game.options = false; Object.values(game.players).forEach((p) => { p.opos = p.opos || {}; p.ex = p.ex || {}; }); }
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
    const opts = [{ depth: 5 }, { depth: 4, trades: 5, hist: 16, odepth: 2, oseries: 24 }, { depth: 3, trades: 3, hist: 10, odepth: 1, oseries: 16, otrades: 3 }, { depth: 2, trades: 2, hist: 6, odepth: 1, oseries: 10, otrades: 2 }, { depth: 1, trades: 0, hist: 2, odepth: 1, oseries: 6, otrades: 0, bdepth: 1, ndepth: 1, nmax: 12 }, { depth: 1, trades: 0, hist: 1, odepth: 0, oseries: 4, otrades: 0, bdepth: 1, ndepth: 1, nmax: 6 }];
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
      // The results go out in one message of at most 4 KB, so thin the charts until they fit.
      const tries = [{}, { pts: 16 }, { pts: 12, maxBt: 8 }, { pts: 8, maxBt: 6 }, { pts: 6, maxBt: 5, maxPl: 12 }, { pts: 5, maxBt: 4, maxPl: 8 }, { charts: false }];
      for (const o of tries) {
        const rv = E.resultView(g, o);
        if (rv && bytes(JSON.stringify(rv)) <= 4000) { A.room.emit('rs', rv).catch(onEmitError); break; }
      }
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
    $('popupOk').addEventListener('click', () => { $('popup').classList.add('hidden'); A.dirty = true; });
    // deals
    $('board').addEventListener('click', (e) => { const b = e.target.closest('button[data-deal]'); if (b) openDeal(b.dataset.deal); });
    $('dealModal').addEventListener('input', dealSummary);
    $('dealCancel').addEventListener('click', () => { $('dealModal').classList.add('hidden'); });
    $('dealSend').addEventListener('click', () => {
      const give = readBundle('give'), get = readBundle('get');
      if (!give.c && !get.c && !give.s.some(Boolean) && !get.s.some(Boolean) && !give.b.some(Boolean) && !get.b.some(Boolean)) { toast('Put something in the deal first.', false); return; }
      act({ t: 'dp', to: A.dealTo, give, get });
      $('dealModal').classList.add('hidden');
    });
    $('dealStack').addEventListener('click', (e) => {
      const acc = e.target.closest('button[data-cacc]'); if (acc) { const id = num(acc.dataset.cacc); closeDealCard(id); act({ t: 'da', i: id }); return; }
      const dec = e.target.closest('button[data-cdec]'); if (dec) { const id = num(dec.dataset.cdec); closeDealCard(id); act({ t: 'dd', i: id }); return; }
      const cl = e.target.closest('button[data-dclose]'); if (cl) { closeDealCard(cl.dataset.dclose); return; }
      const tg = e.target.closest('button[data-dtoggle]'); if (tg) { A.dealOpen = !A.dealOpen; A.dirty = true; render(); }
    });
    $('dealList').addEventListener('click', (e) => {
      const a = e.target.closest('button[data-dacc]'); if (a) { act({ t: 'da', i: num(a.dataset.dacc) }); return; }
      const d = e.target.closest('button[data-ddec]'); if (d) act({ t: 'dd', i: num(d.dataset.ddec) });
    });
    // loans
    const seg = (id, obj, field) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) { A[obj][field] = b.dataset.v; A.dirty = true; render(); } });
    seg('bSideSeg', 'bt', 'side'); seg('bKindSeg', 'bt', 'type');
    const cq = (q) => Math.max(1, Math.min(50, Math.round(num(q, 1))));
    const cp = (p, hi) => Math.max(0.25, Math.min(hi, Math.round(num(p, 8) * 4) / 4));
    const cNow = (v) => Math.max(1, Math.min(1000, Math.round(num(v, 40) * 100) / 100));
    const cBack = (v) => Math.max(E.NOTE_FACE, Math.min(500, Math.round(num(v, 50) / E.NOTE_FACE) * E.NOTE_FACE));
    const step = (id, obj, field, fn) => $(id).addEventListener('click', () => { A[obj][field] = fn(A[obj][field]); A.dirty = true; render(); });
    step('lbNowMinus', 'lb', 'now', (v) => cNow(v - 1)); step('lbNowPlus', 'lb', 'now', (v) => cNow(v + 1));
    step('lbBackMinus', 'lb', 'back', (v) => cBack(v - E.NOTE_FACE)); step('lbBackPlus', 'lb', 'back', (v) => cBack(v + E.NOTE_FACE));
    step('llNowMinus', 'll', 'now', (v) => cNow(v - 1)); step('llNowPlus', 'll', 'now', (v) => cNow(v + 1));
    step('llBackMinus', 'll', 'back', (v) => cBack(v - E.NOTE_FACE)); step('llBackPlus', 'll', 'back', (v) => cBack(v + E.NOTE_FACE));
    $('lbNow').addEventListener('change', () => { A.lb.now = cNow($('lbNow').value); A.dirty = true; render(); });
    $('lbBack').addEventListener('change', () => { A.lb.back = cBack($('lbBack').value); A.dirty = true; render(); });
    $('llNow').addEventListener('change', () => { A.ll.now = cNow($('llNow').value); A.dirty = true; render(); });
    $('llBack').addEventListener('change', () => { A.ll.back = cBack($('llBack').value); A.dirty = true; render(); });
    $('llWho').addEventListener('change', () => { A.ll.who = $('llWho').value; A.dirty = true; render(); });
    const notesFor = (now, back) => { const q = Math.max(1, Math.round(back / E.NOTE_FACE)); return { q, p: Math.round(now / q * 100) / 100 }; };
    $('lbPost').addEventListener('click', () => { const n = notesFor(A.lb.now, A.lb.back); act({ t: 'l', w: A.me.id, d: 's', m: 'l', q: n.q, p: n.p }); });
    $('llPost').addEventListener('click', () => { if (!A.ll.who) return; const n = notesFor(A.ll.now, A.ll.back); act({ t: 'l', w: A.ll.who, d: 'b', m: 'l', q: n.q, p: n.p }); });
    $('lbOffers').addEventListener('click', (e) => { const x = e.target.closest('button[data-lborrow]'); if (x) act({ t: 'l', w: A.me.id, d: 's', m: 'l', q: num(x.dataset.q), p: num(x.dataset.px) }); });
    $('llRequests').addEventListener('click', (e) => { const x = e.target.closest('button[data-llend]'); if (x) act({ t: 'l', w: x.dataset.llend, d: 'b', m: 'l', q: num(x.dataset.q), p: num(x.dataset.px) }); });
    $('lMine').addEventListener('click', (e) => { const x = e.target.closest('button[data-oid]'); if (x) act({ t: 'x', i: num(x.dataset.oid) }); });
    $('lResale').addEventListener('change', (e) => { const x = e.target.closest('input[data-lrin]'); if (x) { A.lr[x.dataset.lrin] = Math.max(0.01, Math.round(num(x.value, 0) * 100) / 100); A.dirty = true; } });
    $('lResale').addEventListener('click', (e) => {
      const s2 = e.target.closest('button[data-lsell]');
      if (s2) { const id = s2.dataset.lsell, q = num(s2.dataset.q), inp = $('lResale').querySelector('input[data-lrin="' + id + '"]'); const tot = Math.max(0.01, num(inp ? inp.value : A.lr[id], q * 9)); A.lr[id] = tot; act({ t: 'l', w: id, d: 's', m: 'l', q: q, p: Math.round(tot / q * 100) / 100 }); return; }
      const bu = e.target.closest('button[data-lbuy]'); if (bu) act({ t: 'l', w: bu.dataset.lbuy, d: 'b', m: 'l', q: num(bu.dataset.q), p: num(bu.dataset.px) });
    });
    step('bQMinus', 'bt', 'qty', (v) => cq(v - 1)); step('bQPlus', 'bt', 'qty', (v) => cq(v + 1));
    step('bPMinus', 'bt', 'price', (v) => cp(v - 0.25, 20)); step('bPPlus', 'bt', 'price', (v) => cp(v + 0.25, 20));
    $('bQIn').addEventListener('change', () => { A.bt.qty = cq($('bQIn').value); A.dirty = true; render(); });
    $('bPIn').addEventListener('change', () => { A.bt.price = cp($('bPIn').value, 20); A.dirty = true; render(); });
    $('bondTable').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-bco]'); if (tr) selectCo(num(tr.dataset.bco)); });
    $('bPlaceBtn').addEventListener('click', () => { const t = A.bt; act({ t: 'b', c: A.sel, d: t.side === 'sell' ? 's' : 'b', m: t.type === 'market' ? 'm' : 'l', q: t.qty, p: t.price }); });
    $('copyInvite').addEventListener('click', () => {
      const link = $('inviteLink').textContent;
      if (navigator.clipboard) navigator.clipboard.writeText(link).then(() => toast('Invite link copied.'), () => toast('Couldn’t copy. Select the link and copy it yourself.', false));
    });
    $('leaveLobby').addEventListener('click', () => { A.confirmLeave = Date.now() + 5000; leave(); });
    $('leaveBtn').addEventListener('click', leave);
    // On the website, settings round-trip through the server, so quick repeated taps build on what was just asked for.
    A.shadow = A.shadow || {};
    const cfg = (c) => { if (WEB && A.isHost) { Object.assign(A.shadow, c, { at: Date.now() }); admin('config', c); return; } if (A.game && A.game.status === 'lobby') { E.configure(A.game, c); A.sel = Math.min(A.sel, A.game.nCo - 1); A.dirty = true; render(); save(true); } };
    $('durSel').addEventListener('change', () => cfg({ durMs: num($('durSel').value, 15) * 60000 }));
    const sh = (k, v) => (WEB && A.shadow && A.shadow[k] != null && Date.now() - A.shadow.at < 4000 ? A.shadow[k] : v);
    const curCo = () => sh('nCo', A.game ? A.game.nCo : nCo(A.pub));
    $('coMinus').addEventListener('click', () => cfg({ nCo: curCo() - 1 }));
    $('coPlus').addEventListener('click', () => cfg({ nCo: curCo() + 1 }));
    const curDiv = () => sh('divCount', A.game ? A.game.divCount : ((A.pub && A.pub.dv) || []).length);
    $('divMinus').addEventListener('click', () => cfg({ divCount: curDiv() - 1 }));
    $('divPlus').addEventListener('click', () => cfg({ divCount: curDiv() + 1 }));
    $('optToggle').addEventListener('change', () => cfg({ options: $('optToggle').checked }));
    const curMb = () => sh('maxBorrow', A.game ? A.game.maxBorrow : num(A.pub && A.pub.mb, 200));
    const curBs = () => sh('bondStart', A.game ? A.game.bondStart : num(A.pub && A.pub.bs, 5));
    $('mbMinus').addEventListener('click', () => cfg({ maxBorrow: Math.max(0, curMb() - 50) }));
    $('mbPlus').addEventListener('click', () => cfg({ maxBorrow: curMb() + 50 }));
    $('dealToggle').addEventListener('change', () => cfg({ deals: $('dealToggle').checked }));
    $('lendToggle').addEventListener('change', () => cfg({ lending: $('lendToggle').checked }));
    $('bondToggle').addEventListener('change', () => cfg({ bonds: $('bondToggle').checked }));
    $('bsMinus').addEventListener('click', () => cfg({ bondStart: curBs() - 1 }));
    $('bsPlus').addEventListener('click', () => cfg({ bondStart: curBs() + 1 }));
    $('styleSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) cfg({ american: b.dataset.v === 'am' }); });
    const oseg = (id, field) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b && !b.disabled) { A.ot[field] = b.dataset.v; A.dirty = true; render(); } });
    oseg('oTypeSeg', 't'); oseg('oExpSeg', 'x'); oseg('oSideSeg', 'side'); oseg('oKindSeg', 'type');
    const clampK = (k) => Math.max(0, Math.min(E.MAX_STRIKE, 5 * Math.round(num(k, 40) / 5)));
    const clampOQ = (q) => Math.max(1, Math.min(E.MAX_QTY, Math.round(num(q, 1))));
    const clampOP = (p) => Math.max(0, Math.min(E.MAX_PRICE, Math.round(num(p, 5))));
    $('oKMinus').addEventListener('click', () => { A.ot.k = clampK(A.ot.k - 5); A.dirty = true; render(); });
    $('oKPlus').addEventListener('click', () => { A.ot.k = clampK(A.ot.k + 5); A.dirty = true; render(); });
    $('oQMinus').addEventListener('click', () => { A.ot.qty = clampOQ(A.ot.qty - 1); A.dirty = true; render(); });
    $('oQPlus').addEventListener('click', () => { A.ot.qty = clampOQ(A.ot.qty + 1); A.dirty = true; render(); });
    $('oPMinus').addEventListener('click', () => { A.ot.price = clampOP(A.ot.price - 1); A.dirty = true; render(); });
    $('oPPlus').addEventListener('click', () => { A.ot.price = clampOP(A.ot.price + 1); A.dirty = true; render(); });
    $('oKIn').addEventListener('change', () => { A.ot.k = clampK($('oKIn').value); A.dirty = true; render(); });
    $('oQIn').addEventListener('change', () => { A.ot.qty = clampOQ($('oQIn').value); A.dirty = true; render(); });
    $('oPIn').addEventListener('change', () => { A.ot.price = clampOP($('oPIn').value); A.dirty = true; render(); });
    $('oPlaceBtn').addEventListener('click', () => {
      const t = A.ot;
      act({ t: 'p', c: A.sel, y: t.t, k: t.k, x: t.x, d: t.side === 'sell' ? 's' : 'b', m: t.type === 'market' ? 'm' : 'l', q: t.qty, p: t.price });
    });
    $('oChain').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-key]'); if (!tr) return;
      const s = E.parseKey(tr.dataset.key); if (!s) return;
      Object.assign(A.ot, { t: s.t, k: s.k, x: s.x });
      const row = (views().pub.os || []).find((r) => r[0] === tr.dataset.key);
      if (row) { const px = A.ot.side === 'buy' ? (row[2][0] || row[1][0]) : (row[1][0] || row[2][0]); if (px) A.ot.price = num(px[0], A.ot.price); }
      A.dirty = true; render();
    });
    $('oPos').addEventListener('click', (e) => {
      const ex = e.target.closest('button[data-ex]');
      if (ex) { act({ t: 'e', key: ex.dataset.ex, v: num(ex.dataset.v, -1) }); return; }
      const nw = e.target.closest('button[data-now]');
      if (nw) { act({ t: 'n', key: nw.dataset.now }); return; }
      const cl = e.target.closest('button[data-close]');
      if (cl) {
        const s = E.parseKey(cl.dataset.close); if (!s) return;
        A.sel = s.co; const q = num(cl.dataset.q);
        Object.assign(A.ot, { t: s.t, k: s.k, x: s.x, side: q > 0 ? 'sell' : 'buy', qty: Math.min(E.MAX_QTY, Math.abs(q)) });
        A.dirty = true; render(); toast('Loaded into the options ticket. Set a price and place it to close.');
      }
    });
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
    else if (data.mode === 'host' && data.game && data.game.schedule && data.game.obooks) { A.game = data.game; A.mode = 'host'; E.addPlayer(A.game, A.me.id, A.me.name, A.me.color, false); A.game.lastTick = Date.now(); }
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
