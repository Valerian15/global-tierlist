// The main page: the global tier list, kept current over Server-Sent Events
// with polling as a fallback.

import { apiUrl, requestJson, toneFor, el, prefersReducedMotion, renderHost } from './common.js';

// Tells js/watchdog.js that the page script arrived and is running.
window.tierlistStarted = true;

const $ = (id) => document.getElementById(id);

const dom = {
  title: $('title'),
  count: $('count'),
  live: $('live'),
  liveText: $('live-text'),
  empty: $('empty'),
  ladder: $('ladder'),
  unranked: $('unranked'),
  unrankedItems: $('unranked-items'),
  qr: $('qr'),
  joinNote: $('join-note'),
  voteLink: $('vote-link'),
};

const POLL_MS = 4000;
const PING_MS = 20000; // WebSocket: the page pings, the server answers "pong"
const SILENCE_MS = 45000; // SSE: the server pings every 20 s

const itemNodes = new Map(); // item id -> <li>
const tierLists = new Map(); // tier name -> <ul>
let tiersKey = '';
let firstRender = true;

// ---------- rendering ----------

function buildLadder(tiers) {
  dom.ladder.replaceChildren();
  dom.ladder.style.setProperty('--tier-count', String(tiers.length));
  tierLists.clear();
  tiers.forEach((tier, index) => {
    const list = el('ul', { class: 'tier-items', 'aria-label': `Úroveň ${tier}` });
    dom.ladder.append(
      el(
        'div',
        { class: 'tier', 'data-tone': toneFor(index, tiers.length) },
        el('div', { class: 'tier-key', 'aria-hidden': 'true' }, tier),
        list
      )
    );
    tierLists.set(tier, list);
  });
}

const formatAverage = (value) => value.toLocaleString('sk-SK', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function nodeFor(item) {
  let node = itemNodes.get(item.id);
  if (!node) {
    node = el('li', { class: 'item' });
    itemNodes.set(item.id, node);
  }
  node.textContent = item.label;
  return node;
}

function syncChildren(parent, nodes) {
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null);
  });
  while (parent.children.length > nodes.length) parent.lastElementChild.remove();
}

function render(results) {
  if (results.title) {
    dom.title.textContent = results.title;
    document.title = results.title;
  }
  dom.count.textContent = `Odoslaných rebríčkov: ${results.total.toLocaleString('sk-SK')}`;
  dom.empty.hidden = results.total > 0;

  const key = results.tiers.join('\u0000');
  if (key !== tiersKey) {
    tiersKey = key;
    buildLadder(results.tiers);
  }

  // Remember where every item is now, so it can glide to its new place.
  const animate = !firstRender && !prefersReducedMotion();
  const before = new Map();
  if (animate) {
    for (const [id, node] of itemNodes) {
      if (node.isConnected) before.set(id, node.getBoundingClientRect());
    }
  }

  const maxScore = results.tiers.length - 1;
  const byTier = new Map(results.tiers.map((tier) => [tier, []]));
  const unranked = [];
  for (const item of results.items) {
    if (item.tier !== null && byTier.has(item.tier)) byTier.get(item.tier).push(item);
    else unranked.push(item);
  }

  const collator = new Intl.Collator('sk');
  for (const [tier, items] of byTier) {
    items.sort((a, b) => b.average - a.average || collator.compare(a.label, b.label));
    const nodes = items.map((item) => {
      const node = nodeFor(item);
      node.title = `Priemer ${formatAverage(item.average)} z ${maxScore}, počet hlasov: ${item.count}`;
      return node;
    });
    syncChildren(tierLists.get(tier), nodes);
  }

  // Items nobody has placed yet. Before the first submission the page shows
  // the empty message instead of listing everything here.
  const showUnranked = results.total > 0 && unranked.length > 0;
  syncChildren(
    dom.unrankedItems,
    showUnranked
      ? unranked.map((item) => {
          const node = nodeFor(item);
          node.removeAttribute('title');
          return node;
        })
      : []
  );
  dom.unranked.hidden = !showUnranked;

  const current = new Set(results.items.map((item) => item.id));
  for (const id of itemNodes.keys()) if (!current.has(id)) itemNodes.delete(id);

  // Settle the text size before measuring where the items end up.
  fitToScreen();

  if (animate) {
    for (const [id, node] of itemNodes) {
      if (!node.isConnected) continue;
      const from = before.get(id);
      const to = node.getBoundingClientRect();
      if (!from) {
        node.animate([{ opacity: 0, transform: 'scale(0.9)' }, { opacity: 1, transform: 'none' }], {
          duration: 300,
          easing: 'ease-out',
        });
        continue;
      }
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
        duration: 500,
        easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      });
    }
  }
  firstRender = false;
}

// On a projector the whole ladder must be visible without scrolling. Long
// labels can make it taller than the screen, so shrink the item text (down to
// 60%) until it fits. Phones scroll anyway and keep the normal size.
const FIT_MIN = 0.6;

function fitToScreen() {
  const root = document.body;
  if (!window.matchMedia('(min-width: 900px)').matches) {
    root.style.removeProperty('--fit');
    return;
  }
  const target = dom.unranked.hidden ? dom.ladder : dom.unranked;
  const room = window.innerHeight - 24;
  const overflows = (fit) => {
    root.style.setProperty('--fit', String(fit));
    return target.getBoundingClientRect().bottom + window.scrollY > room;
  };
  if (!overflows(1)) return;
  if (overflows(FIT_MIN)) return;
  let fits = FIT_MIN;
  let tooBig = 1;
  for (let step = 0; step < 7; step += 1) {
    const middle = (fits + tooBig) / 2;
    if (overflows(middle)) tooBig = middle;
    else fits = middle;
  }
  root.style.setProperty('--fit', fits.toFixed(3));
}

let fitTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(fitToScreen, 150);
});
if (document.fonts) document.fonts.ready.then(fitToScreen);

function setLive(state) {
  if (dom.live.dataset.state === state) return;
  dom.live.dataset.state = state;
  dom.liveText.textContent = state === 'live' ? 'Naživo' : 'Obnovujem spojenie…';
}

// ---------- staying current ----------
//
// The server says which live channel it speaks: Server-Sent Events (the Node
// server) or a WebSocket (Cloudflare). While the channel is down the page
// polls instead, and it stops polling while the tab is hidden.

let transport = null; // 'sse' or 'ws', learnt from /api/config
let channel = null; // the open EventSource or WebSocket
let pollTimer = null;
let pingTimer = null;
let silenceTimer = null;
let reconnectTimer = null;

// Answers can arrive out of order (a slow poll after a newer live message).
// Every request and live message takes a number, and an answer is dropped
// when something newer is already on screen.
let issued = 0;
let applied = 0;

function applyLive(text) {
  let results;
  try {
    results = JSON.parse(text);
  } catch {
    return; // a broken message is followed by a good one
  }
  if (!results || !Array.isArray(results.items) || !Array.isArray(results.tiers)) return;
  issued += 1;
  applied = issued;
  stopPolling();
  setLive('live');
  render(results);
}

async function fetchOnce() {
  issued += 1;
  const mine = issued;
  try {
    const response = await requestJson('/api/results', {}, 8000);
    if (!response.ok || !response.data || !Array.isArray(response.data.items)) throw new Error('bad answer');
    if (mine < applied) return;
    applied = mine;
    render(response.data);
    setLive('live');
  } catch {
    if (mine >= applied) setLive('offline');
  }
}

function startPolling() {
  if (pollTimer || document.hidden) return;
  pollTimer = setInterval(fetchOnce, POLL_MS);
  fetchOnce();
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}

function watchSilence() {
  clearTimeout(silenceTimer);
  // The channel went quiet without an error (sleeping laptop, dead Wi-Fi).
  silenceTimer = setTimeout(connect, SILENCE_MS);
}

// A heartbeat proves the channel works even when no vote has come in.
function heardFromServer() {
  watchSilence();
  if (applied > 0) {
    stopPolling();
    setLive('live');
  }
}

function closeChannel() {
  clearTimeout(reconnectTimer);
  clearTimeout(silenceTimer);
  clearInterval(pingTimer);
  const old = channel;
  channel = null;
  if (old) old.close();
}

// Spread reconnects out so a restarted server is not hit by everyone at once.
function reconnectLater() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, 2000 + Math.random() * 3000);
}

function connect() {
  closeChannel();
  if (transport === 'ws' && 'WebSocket' in window) connectSocket();
  else if (transport === 'sse' && 'EventSource' in window) connectStream();
  else startPolling();
}

function connectStream() {
  const stream = new EventSource(apiUrl('/api/stream'));
  channel = stream;
  stream.addEventListener('results', (event) => {
    if (channel !== stream) return;
    watchSilence();
    applyLive(event.data);
  });
  stream.addEventListener('ping', () => {
    if (channel === stream) heardFromServer();
  });
  stream.onerror = () => {
    if (channel !== stream) return;
    // Keep the page current by polling until the stream is back. The browser
    // retries on its own unless it gave up (the server refused the stream).
    startPolling();
    if (stream.readyState === EventSource.CLOSED) reconnectLater();
  };
  watchSilence();
  // A proxy can accept the stream and then hold everything back without any
  // error. Poll until the first message really arrives (applyLive stops it).
  startPolling();
}

function connectSocket() {
  const url = new URL(apiUrl('/api/live'), window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket;
  try {
    socket = new WebSocket(url);
  } catch {
    startPolling();
    reconnectLater();
    return;
  }
  channel = socket;
  socket.onopen = () => {
    if (channel !== socket) return;
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send('ping');
    }, PING_MS);
  };
  socket.onmessage = (event) => {
    if (channel !== socket) return;
    if (event.data === 'pong') heardFromServer();
    else {
      watchSilence();
      applyLive(event.data);
    }
  };
  socket.onclose = () => {
    if (channel !== socket) return;
    channel = null;
    clearInterval(pingTimer);
    clearTimeout(silenceTimer);
    startPolling();
    reconnectLater();
  };
  watchSilence();
  // Same as for the stream: poll until the socket proves it delivers.
  startPolling();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopPolling();
    return;
  }
  fetchOnce();
  if (!channel && transport) connect();
});

// ---------- QR code ----------

function drawQr(url) {
  const qr = window.qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const size = qr.getModuleCount();
  const margin = 2;
  let path = '';
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (qr.isDark(row, col)) path += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const full = size + margin * 2;
  svg.setAttribute('viewBox', `0 0 ${full} ${full}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  const background = document.createElementNS(NS, 'rect');
  background.setAttribute('width', String(full));
  background.setAttribute('height', String(full));
  background.setAttribute('fill', '#fff');
  const modules = document.createElementNS(NS, 'path');
  modules.setAttribute('d', path);
  modules.setAttribute('fill', '#000');
  svg.append(background, modules);
  dom.qr.replaceChildren(svg);
}

function showJoin(voteUrl) {
  dom.qr.href = voteUrl;
  dom.voteLink.href = voteUrl;
  try {
    drawQr(voteUrl);
    dom.qr.hidden = false;
  } catch {
    dom.qr.hidden = true;
  }
  const host = new URL(voteUrl).hostname;
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  dom.joinNote.textContent = local
    ? 'Tento kód vedie na localhost, takže z telefónu fungovať nebude. Otvor stránku cez verejnú adresu alebo nastav PUBLIC_URL.'
    : '';
  dom.joinNote.hidden = !local;
}

// ---------- start ----------

async function start() {
  try {
    const response = await requestJson('/api/config');
    if (!response.ok || !response.data) throw new Error('bad answer');
    transport = response.data.live === 'ws' ? 'ws' : 'sse';
    renderHost($('host'), response.data.host);
    if (response.data.voteUrl) showJoin(response.data.voteUrl);
    connect();
  } catch {
    // Server unreachable for now: show what polling can get and try again.
    startPolling();
    setTimeout(start, 5000);
  }
}

// Until the server says otherwise, the form lives next to this page.
showJoin(new URL('hlasovat.html', window.location.href).href);
start();
