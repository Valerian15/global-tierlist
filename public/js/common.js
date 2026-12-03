// Helpers shared by the fill-out page, the main page and the admin page.

const settings = window.TIERLIST_CONFIG || {};
const apiBase = String(settings.apiBase || '').replace(/\/+$/, '');

export function apiUrl(path) {
  return apiBase + path;
}

// Fetches JSON with a timeout. Resolves to { status, ok, data }; rejects only
// when the request never got an answer (offline, timeout).
export async function requestJson(path, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl(path), { ...options, signal: controller.signal });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { status: response.status, ok: response.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

// Slovak plural: 1 položku, 2 to 4 položky, 5 and more položiek.
export function plural(count, one, few, many) {
  if (count === 1) return one;
  if (count >= 2 && count <= 4) return few;
  return many;
}

// Spreads any number of tiers over the seven colour steps (0 = best).
export function toneFor(index, count) {
  if (count <= 1) return 0;
  return Math.round((index * 6) / (count - 1));
}

// Small DOM builder: el('button', { class: 'item', type: 'button' }, 'Text')
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue;
    node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(child);
  }
  return node;
}

export const prefersReducedMotion = () =>
  window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Fills the "who runs this" line above the title from the config.
export function renderHost(node, host) {
  if (!node) return;
  node.replaceChildren();
  if (!host || (!host.name && !host.organisation && !host.logo)) {
    node.hidden = true;
    return;
  }
  if (host.logo) {
    const logo = el('img', { class: 'host-logo', src: host.logo, alt: '' });
    logo.addEventListener('error', () => logo.remove());
    node.append(logo);
  }
  const text = el('span', { class: 'host-text' });
  if (host.name) text.append(el('span', { class: 'host-name' }, host.name));
  if (host.organisation) text.append(el('span', { class: 'host-organisation' }, host.organisation));
  node.append(text);
  node.hidden = false;
}
