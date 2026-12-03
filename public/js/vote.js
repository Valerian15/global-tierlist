// The fill-out page. Every load is a fresh, empty tier list with its own
// submission id. Tap an item, then tap a tier.

import { requestJson, plural, toneFor, el, prefersReducedMotion, renderHost } from './common.js';

// Tells js/watchdog.js that the page script arrived and is running.
window.tierlistStarted = true;

const $ = (id) => document.getElementById(id);

const dom = {
  title: $('title'),
  lede: $('lede'),
  loadError: $('load-error'),
  reload: $('reload'),
  form: $('form'),
  ladder: $('ladder'),
  pool: $('pool'),
  poolItems: $('pool-items'),
  poolEmpty: $('pool-empty'),
  poolTitle: $('pool-title'),
  send: $('send'),
  sendHint: $('send-hint'),
  sendError: $('send-error'),
  done: $('done'),
  doneTitle: $('done-title'),
  picker: $('picker'),
  pickerLabel: $('picker-label'),
  pickerTiers: $('picker-tiers'),
  pickerUnplace: $('picker-unplace'),
  pickerClose: $('picker-close'),
};

let config = null;
let selectedId = null;
let sending = false;
let sent = false;
const submissionId = makeId();
const placedTier = new Map(); // item id -> tier name
const tierOrder = new Map(); // tier name -> item ids in the order they were placed
let poolOrder = []; // unplaced item ids
const itemButtons = new Map(); // item id -> button
const tierRows = new Map(); // tier name -> { row, list }
const pickerButtons = new Map(); // tier name -> button

function makeId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  // randomUUID needs HTTPS. This covers plain http on a local network.
  const bytes = new Uint8Array(16);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function shuffle(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const labelOf = (id) => config.items.find((item) => item.id === id).label;

function scrollIntoSight(node) {
  node.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

// ---------- building the page ----------

function build() {
  document.title = `${config.title}: zostav svoj rebríček`;
  dom.title.textContent = config.title;
  renderHost($('host'), config.host);
  const best = config.tiers[0];
  const worst = config.tiers[config.tiers.length - 1];
  dom.lede.textContent = `Ťukni na položku a vyber, do ktorej úrovne patrí. ${best} je najlepšie, ${worst} najhoršie.`;

  config.tiers.forEach((tier, index) => {
    const tone = toneFor(index, config.tiers.length);
    const list = el('div', { class: 'tier-items', role: 'list', 'aria-label': `Úroveň ${tier}` });
    const row = el(
      'div',
      { class: 'tier', 'data-tone': tone, 'data-tier': tier },
      el('div', { class: 'tier-key', 'aria-hidden': 'true' }, tier),
      list
    );
    row.addEventListener('click', (event) => {
      if (event.target.closest('.item')) return;
      if (selectedId) choose(tier);
    });
    makeDropTarget(row, (id) => place(id, tier));
    dom.ladder.append(row);
    tierRows.set(tier, { row, list });
    tierOrder.set(tier, []);

    const pick = el('button', { type: 'button', class: 'picker-tier', 'data-tone': tone }, tier);
    pick.addEventListener('click', () => choose(tier));
    dom.pickerTiers.append(pick);
    pickerButtons.set(tier, pick);
  });

  for (const item of config.items) {
    const button = el('button', { type: 'button', class: 'item', draggable: 'true' }, item.label);
    button.addEventListener('click', () => {
      if (sending || sent) return;
      if (selectedId === item.id) closePicker({ returnFocus: false });
      else select(item.id, { moveFocus: true, scroll: true });
    });
    button.addEventListener('dragstart', (event) => {
      if (sending || sent) {
        event.preventDefault();
        return;
      }
      closePicker({ returnFocus: false });
      event.dataTransfer.setData('text/plain', item.id);
      event.dataTransfer.effectAllowed = 'move';
      button.classList.add('is-dragging');
    });
    button.addEventListener('dragend', () => button.classList.remove('is-dragging'));
    itemButtons.set(item.id, button);
  }
  poolOrder = shuffle(config.items.map((item) => item.id));
  makeDropTarget(dom.pool, (id) => unplace(id));

  render();
  dom.form.hidden = false;
}

function makeDropTarget(node, onDrop) {
  let depth = 0;
  node.addEventListener('dragenter', (event) => {
    event.preventDefault();
    depth += 1;
    node.classList.add('is-drop-target');
  });
  node.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  });
  node.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) node.classList.remove('is-drop-target');
  });
  node.addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    node.classList.remove('is-drop-target');
    const id = event.dataTransfer.getData('text/plain');
    if (itemButtons.has(id) && !sending && !sent) onDrop(id);
  });
}

// ---------- state changes ----------

function removeFromLists(id) {
  poolOrder = poolOrder.filter((other) => other !== id);
  for (const ids of tierOrder.values()) {
    const index = ids.indexOf(id);
    if (index !== -1) ids.splice(index, 1);
  }
}

function place(id, tier) {
  if (placedTier.get(id) === tier) return;
  removeFromLists(id);
  tierOrder.get(tier).push(id);
  placedTier.set(id, tier);
  render();
}

function unplace(id) {
  if (!placedTier.has(id)) return;
  removeFromLists(id);
  placedTier.delete(id);
  poolOrder.push(id);
  render();
}

// A tier was picked for the selected item.
function choose(tier) {
  if (!selectedId || sending || sent) return;
  const id = selectedId;
  const cameFromPool = !placedTier.has(id);
  // Was the tier picked with the keyboard? Only then does focus move on, so a
  // touch user never sees the next item highlighted as if it were selected.
  const viaKeyboard = dom.picker.contains(document.activeElement) && document.activeElement.matches(':focus-visible');
  place(id, tier);

  // Every placement ends here: the next item is picked by hand, nothing is
  // selected automatically.
  closePicker({ returnFocus: false });
  if (poolOrder.length > 0) {
    // Keyboard users carry on with the next unplaced item.
    if (viaKeyboard) itemButtons.get(poolOrder[0]).focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  } else if (cameFromPool) {
    // That was the last one: bring the send button into view.
    dom.send.focus({ preventScroll: true });
    scrollIntoSight(dom.send);
  } else {
    itemButtons.get(id).focus({ preventScroll: true });
  }
}

function select(id, { moveFocus, scroll }) {
  selectedId = id;
  const currentTier = placedTier.get(id) || null;
  dom.pickerLabel.textContent = labelOf(id);
  for (const [tier, button] of pickerButtons) {
    const isCurrent = tier === currentTier;
    button.classList.toggle('is-current', isCurrent);
    button.setAttribute('aria-pressed', String(isCurrent));
    button.setAttribute('aria-label', `Úroveň ${tier}`);
  }
  dom.pickerUnplace.hidden = currentTier === null;
  dom.picker.hidden = false;
  // Leave room at the bottom so the picker never covers the last items.
  document.body.style.paddingBottom = `${dom.picker.offsetHeight + 16}px`;
  document.documentElement.style.scrollPaddingBottom = `${dom.picker.offsetHeight + 16}px`;
  renderSelection();
  if (scroll) scrollIntoSight(itemButtons.get(id));
  if (moveFocus) {
    const target = (currentTier && pickerButtons.get(currentTier)) || pickerButtons.get(config.tiers[0]);
    target.focus({ preventScroll: true });
  }
}

function closePicker({ returnFocus }) {
  const id = selectedId;
  selectedId = null;
  dom.picker.hidden = true;
  document.body.style.paddingBottom = '';
  document.documentElement.style.scrollPaddingBottom = '';
  renderSelection();
  if (returnFocus && id) itemButtons.get(id).focus({ preventScroll: true });
}

// ---------- rendering ----------

function renderSelection() {
  for (const [id, button] of itemButtons) {
    const isSelected = id === selectedId;
    button.classList.toggle('is-selected', isSelected);
    button.setAttribute('aria-pressed', String(isSelected));
  }
}

function render() {
  for (const [tier, { list }] of tierRows) {
    const wanted = tierOrder.get(tier).map((id) => wrapped(id));
    syncChildren(list, wanted);
  }
  syncChildren(dom.poolItems, poolOrder.map((id) => wrapped(id)));

  for (const [id, button] of itemButtons) {
    const tier = placedTier.get(id);
    button.setAttribute('aria-label', `${labelOf(id)}, ${tier ? `úroveň ${tier}` : 'nezaradené'}`);
  }

  const left = poolOrder.length;
  const placed = placedTier.size;
  dom.poolTitle.textContent = left > 0 ? `Nezaradené (${left})` : 'Nezaradené';
  dom.poolEmpty.hidden = left > 0;
  dom.poolItems.hidden = left === 0;

  const canSend = config.requireAll ? left === 0 : placed > 0;
  dom.send.disabled = !canSend || sending;
  if (config.requireAll && left > 0) {
    dom.sendHint.textContent = `Ešte zaraď ${left} ${plural(left, 'položku', 'položky', 'položiek')}, potom môžeš odoslať.`;
  } else if (!config.requireAll && placed === 0) {
    dom.sendHint.textContent = 'Zaraď aspoň jednu položku, potom môžeš odoslať.';
  } else if (!config.requireAll && left > 0) {
    dom.sendHint.textContent = 'Nezaradené položky sa do výsledku nezapočítajú.';
  } else {
    dom.sendHint.textContent = 'Hotovo? Odoslaný rebríček sa už nedá zmeniť.';
  }
  renderSelection();
}

// Each item button lives in a role="listitem" wrapper that travels with it.
const wrappers = new Map();
function wrapped(id) {
  let wrapper = wrappers.get(id);
  if (!wrapper) {
    wrapper = el('div', { role: 'listitem', class: 'item-slot' }, itemButtons.get(id));
    wrappers.set(id, wrapper);
  }
  return wrapper;
}

// Makes `parent` contain exactly `nodes` in order, moving as little as needed.
function syncChildren(parent, nodes) {
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null);
  });
  while (parent.children.length > nodes.length) parent.lastElementChild.remove();
}

// ---------- sending ----------

const ERROR_TEXT = {
  offline: 'Nepodarilo sa odoslať. Skontroluj pripojenie a ťukni na Odoslať rebríček ešte raz.',
  rate_limited: 'Práve odosiela veľa ľudí naraz. Počkaj pár sekúnd a ťukni na Odoslať rebríček ešte raz.',
  config_changed: 'Zoznam položiek sa medzitým zmenil. Načítaj stránku znova a zostav rebríček nanovo.',
  full: 'Hlasovanie je už uzavreté, ďalšie rebríčky sa neprijímajú.',
  server: 'Server práve neodpovedá správne. Skús to o chvíľu znova, tvoj rebríček tu zostane.',
};

function showSendError(kind) {
  dom.sendError.textContent = ERROR_TEXT[kind] || ERROR_TEXT.server;
  if (kind === 'config_changed') {
    const reload = el('button', { type: 'button', class: 'button' }, 'Načítať znova');
    reload.addEventListener('click', () => window.location.reload());
    dom.sendError.append(' ', reload);
  }
}

async function send() {
  if (sending || sent || dom.send.disabled) return;
  sending = true;
  closePicker({ returnFocus: false });
  dom.sendError.textContent = '';
  dom.send.disabled = true;
  dom.send.textContent = 'Odosielam…';
  dom.form.classList.add('is-sending');

  let outcome = 'server';
  try {
    const response = await requestJson('/api/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: submissionId,
        version: config.version,
        placements: Object.fromEntries(placedTier),
      }),
    });
    if (response.ok && response.data && response.data.ok) outcome = 'ok';
    else if (response.status === 429) outcome = 'rate_limited';
    else if (response.status === 409) outcome = 'config_changed';
    else if (response.status === 400) outcome = 'config_changed';
    else if (response.data && response.data.error === 'full') outcome = 'full';
  } catch {
    outcome = 'offline';
  }

  sending = false;
  dom.form.classList.remove('is-sending');
  dom.send.textContent = 'Odoslať rebríček';

  if (outcome === 'ok') {
    sent = true;
    dom.form.hidden = true;
    dom.lede.hidden = true;
    dom.done.hidden = false;
    window.scrollTo(0, 0);
    dom.doneTitle.focus({ preventScroll: true });
    return;
  }
  render();
  showSendError(outcome);
}

// ---------- start ----------

async function start() {
  try {
    const response = await requestJson('/api/config');
    if (!response.ok || !response.data || !Array.isArray(response.data.items)) throw new Error('bad config');
    config = response.data;
  } catch {
    dom.lede.hidden = true;
    dom.loadError.hidden = false;
    return;
  }
  build();
}

dom.reload.addEventListener('click', () => window.location.reload());
dom.send.addEventListener('click', send);
dom.pickerClose.addEventListener('click', () => closePicker({ returnFocus: true }));
dom.pickerUnplace.addEventListener('click', () => {
  if (!selectedId || sending || sent) return;
  const id = selectedId;
  unplace(id);
  closePicker({ returnFocus: true });
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && selectedId) closePicker({ returnFocus: true });
});

// Coming back to an already sent tier list (back button) must start a fresh
// form. A half-filled one is kept, so a stray back/forward loses nothing.
window.addEventListener('pageshow', (event) => {
  if (event.persisted && sent) window.location.reload();
});

start();
