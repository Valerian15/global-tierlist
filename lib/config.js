'use strict';

// Validates the tier list config (config/items.json): the title, the tiers
// and the items people sort. Pure and runtime-neutral, so the Node server and
// the Cloudflare Worker share it. Reading the file lives in lib/load-config.js.

const MAX_ITEMS = 200;
const MAX_TIERS = 10;
const MAX_LABEL_LENGTH = 120;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LOGO_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(svg|png|webp|jpg|jpeg)$/;

class ConfigError extends Error {}

// "Bryndzové halušky" -> "bryndzove-halusky"
function slugify(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

// Short fingerprint of a string (two rounds of FNV-1a). Not for security,
// only to notice that the list changed.
function fingerprint(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ ((code << 5) | (code >>> 3) | i), 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

// Who runs the tier list: shown above the title. All parts are optional.
// "logo" is a file inside public/, for example "img/logo.svg".
function parseHost(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('"host" must be an object.');
  const text = (value, name) => {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string' || value.trim().length > 160) {
      throw new ConfigError(`"host.${name}" must be a string of at most 160 characters.`);
    }
    return value.trim();
  };
  const name = text(raw.name, 'name');
  const organisation = text(raw.organisation, 'organisation');
  const logo = text(raw.logo, 'logo');
  if (logo && (!LOGO_PATTERN.test(logo) || logo.includes('..'))) {
    throw new ConfigError('"host.logo" must be an image file inside public/, for example "img/logo.svg".');
  }
  if (!name && !organisation && !logo) return null;
  return { name, organisation, logo };
}

function parseConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('Config must be a JSON object.');
  }

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) throw new ConfigError('"title" must be a non-empty string.');
  if (title.length > MAX_LABEL_LENGTH) throw new ConfigError('"title" is too long.');

  if (!Array.isArray(raw.tiers) || raw.tiers.length < 2 || raw.tiers.length > MAX_TIERS) {
    throw new ConfigError(`"tiers" must list between 2 and ${MAX_TIERS} tiers, best first.`);
  }
  const tiers = raw.tiers.map((tier) => (typeof tier === 'string' ? tier.trim() : ''));
  for (const tier of tiers) {
    if (!tier || tier.length > 3) {
      throw new ConfigError('Each tier must be a string of 1 to 3 characters.');
    }
  }
  if (new Set(tiers).size !== tiers.length) throw new ConfigError('"tiers" contains duplicates.');

  if (!Array.isArray(raw.items) || raw.items.length < 1 || raw.items.length > MAX_ITEMS) {
    throw new ConfigError(`"items" must list between 1 and ${MAX_ITEMS} items.`);
  }
  const seen = new Set();
  const items = raw.items.map((entry, index) => {
    const isObject = entry && typeof entry === 'object' && !Array.isArray(entry);
    const label = (typeof entry === 'string' ? entry : isObject ? entry.label : '') || '';
    const cleanLabel = typeof label === 'string' ? label.trim() : '';
    if (!cleanLabel) throw new ConfigError(`Item ${index + 1} has no label.`);
    if (cleanLabel.length > MAX_LABEL_LENGTH) {
      throw new ConfigError(`Item ${index + 1} is longer than ${MAX_LABEL_LENGTH} characters.`);
    }
    const id = isObject && entry.id !== undefined ? String(entry.id) : slugify(cleanLabel);
    if (!ID_PATTERN.test(id)) {
      throw new ConfigError(
        `Item ${index + 1} ("${cleanLabel}") needs an explicit "id" made of a-z, 0-9 and dashes.`
      );
    }
    if (seen.has(id)) throw new ConfigError(`Two items share the id "${id}". Give one an explicit "id".`);
    seen.add(id);
    return { id, label: cleanLabel };
  });

  const requireAll = raw.requireAll === undefined ? true : Boolean(raw.requireAll);
  const host = parseHost(raw.host);

  // Changes whenever the tiers or the set of items change, so a form that was
  // opened before an edit cannot submit against the new list.
  const version = fingerprint(JSON.stringify([tiers, items.map((item) => item.id), requireAll]));

  return { title, tiers, items, requireAll, host, version };
}

module.exports = { parseConfig, slugify, ConfigError };
