// Global Tierlist on Cloudflare. The Worker answers the API, one Durable
// Object ("the room") keeps every submission in its SQLite storage and pushes
// the averaged tier list to open main pages over WebSockets. The pages in
// public/ are served by Cloudflare's static assets without touching this code.

import { DurableObject } from 'cloudflare:workers';
import rawConfig from '../config/items.json';
import { parseConfig } from '../lib/config.js';
import { validatePlacements, createTally } from '../lib/aggregate.js';
import { recordsToCsv } from '../lib/csv.js';

const config = parseConfig(rawConfig);

const MAX_BODY_BYTES = 32 * 1024;
const MAX_SUBMISSIONS = 50000;
const MAX_LIVE_CLIENTS = 5000;
const SUBMISSIONS_PER_MINUTE = 600; // per visitor address: a flood guard, not a quota
const ADMIN_TRIES_PER_MINUTE = 20;
const BROADCAST_DELAY_MS = 150;
const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

function json(status, body, extraHeaders = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

// Reads a JSON body, refusing anything larger than the limit.
async function readJsonBody(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return { error: 'too_large', status: 413 };
  const reader = request.body ? request.body.getReader() : null;
  const chunks = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return { error: 'too_large', status: 413 };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { error: 'invalid_json', status: 400 };
  }
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Compares in constant time so the token cannot be guessed byte by byte.
async function isAdmin(request, env) {
  const expected = typeof env.ADMIN_TOKEN === 'string' ? env.ADMIN_TOKEN.trim() : '';
  if (!expected) return false;
  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i] ^ b[i];
  return difference === 0;
}

function publicConfig(env) {
  const publicUrl = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return {
    title: config.title,
    tiers: config.tiers,
    items: config.items,
    requireAll: config.requireAll,
    version: config.version,
    live: 'ws',
    voteUrl: publicUrl ? `${publicUrl}/hlasovat.html` : null,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname !== '/healthz' && pathname !== '/api' && !pathname.startsWith('/api/')) {
      // Static assets are served before the Worker runs, so anything that
      // reaches this point does not exist.
      return new Response('Stránka sa nenašla.', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

    const room = env.ROOM.get(env.ROOM.idFromName('main'));
    const address = request.headers.get('cf-connecting-ip') || 'unknown';
    const route = `${request.method} ${pathname}`;

    try {
      switch (route) {
        case 'GET /healthz':
          return json(200, { ok: true });
        case 'GET /api/config':
          return json(200, publicConfig(env));
        case 'GET /api/results':
          return json(200, await room.results());
        case 'GET /api/live':
          if (request.headers.get('upgrade') !== 'websocket') return json(426, { error: 'websocket_expected' });
          return room.fetch(request);
        case 'POST /api/submissions': {
          const body = await readJsonBody(request);
          if (body.error) return json(body.status, { error: body.error });
          const answer = await room.submit(body.value, address);
          return json(answer.status, answer.body, answer.status === 429 ? { 'Retry-After': '5' } : {});
        }
        case 'POST /api/admin/reset': {
          if (!(await room.allowAdminTry(address))) return json(429, { error: 'rate_limited' });
          if (!(await isAdmin(request, env))) return json(401, { error: 'unauthorized' });
          return json(200, { ok: true, archived: await room.reset() });
        }
        case 'GET /api/admin/export.csv': {
          if (!(await room.allowAdminTry(address))) return json(429, { error: 'rate_limited' });
          if (!(await isAdmin(request, env))) return json(401, { error: 'unauthorized' });
          return new Response(await room.exportCsv(), {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="tierlist-hlasy.csv"',
              'Cache-Control': 'no-store',
              ...CORS_HEADERS,
            },
          });
        }
        default:
          return json(404, { error: 'not_found' });
      }
    } catch (error) {
      console.error('Request failed', route, error && error.stack ? error.stack : error);
      return json(500, { error: 'server_error' });
    }
  },
};

function createRateLimiter(limit, windowMs = 60000) {
  const hits = new Map();
  return {
    allow(key) {
      const now = Date.now();
      if (hits.size > 10000) {
        for (const [other, entry] of hits) if (now - entry.start >= windowMs) hits.delete(other);
      }
      const entry = hits.get(key);
      if (!entry || now - entry.start >= windowMs) {
        hits.set(key, { start: now, count: 1 });
        return true;
      }
      entry.count += 1;
      return entry.count <= limit;
    },
  };
}

export class TierlistRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, ts TEXT NOT NULL, placements TEXT NOT NULL)'
    );
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS archive (reset_at TEXT NOT NULL, id TEXT NOT NULL, ts TEXT NOT NULL, placements TEXT NOT NULL)'
    );
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

    // The totals live in memory and are rebuilt from storage whenever the
    // object wakes up. Storage is the source of truth.
    this.tally = createTally(config);
    this.total = 0;
    this.updatedAt = null;
    for (const row of this.sql.exec('SELECT ts, placements FROM submissions ORDER BY ts')) {
      this.count(row.ts, row.placements);
    }
    const resetAt = this.sql.exec("SELECT value FROM meta WHERE key = 'reset_at'").toArray()[0];
    if (resetAt && (!this.updatedAt || resetAt.value > this.updatedAt)) this.updatedAt = resetAt.value;

    this.resultsJson = null;
    this.broadcastTimer = null;
    this.submitLimiter = createRateLimiter(SUBMISSIONS_PER_MINUTE);
    this.adminLimiter = createRateLimiter(ADMIN_TRIES_PER_MINUTE);

    // Open pages send "ping" to notice a dead connection. Answering it here
    // does not wake the object up.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  count(ts, placementsJson) {
    let placements = null;
    try {
      placements = JSON.parse(placementsJson);
    } catch {
      placements = null;
    }
    this.tally.add(placements);
    this.total += 1;
    if (!this.updatedAt || ts > this.updatedAt) this.updatedAt = ts;
  }

  currentResultsJson() {
    if (this.resultsJson === null) {
      this.resultsJson = JSON.stringify({
        ...this.tally.results(),
        title: config.title,
        version: config.version,
        updatedAt: this.updatedAt,
      });
    }
    return this.resultsJson;
  }

  broadcastSoon() {
    this.resultsJson = null;
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      const message = this.currentResultsJson();
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.send(message);
        } catch {
          /* the socket is closing; its close handler cleans up */
        }
      }
    }, BROADCAST_DELAY_MS);
  }

  // ----- called by the Worker -----

  async results() {
    return JSON.parse(this.currentResultsJson());
  }

  async allowAdminTry(address) {
    return this.adminLimiter.allow(address);
  }

  async submit(body, address) {
    if (!this.submitLimiter.allow(address)) return { status: 429, body: { error: 'rate_limited' } };
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { status: 400, body: { error: 'invalid_json' } };
    }
    if (typeof body.id !== 'string' || !SUBMISSION_ID_PATTERN.test(body.id)) {
      return { status: 400, body: { error: 'invalid_id' } };
    }
    if (body.version !== undefined && body.version !== config.version) {
      return { status: 409, body: { error: 'config_changed' } };
    }
    const checked = validatePlacements(config, body.placements);
    if (!checked.ok) return { status: 400, body: { error: checked.error } };

    const known = this.sql.exec('SELECT 1 FROM submissions WHERE id = ?', body.id).toArray().length > 0;
    if (known) return { status: 200, body: { ok: true, duplicate: true, total: this.total } };
    if (this.total >= MAX_SUBMISSIONS) return { status: 503, body: { error: 'full' } };

    // Storage first, memory second. The answer is held back by the runtime
    // until the write is durable.
    const ts = new Date().toISOString();
    const placementsJson = JSON.stringify(checked.placements);
    this.sql.exec('INSERT INTO submissions (id, ts, placements) VALUES (?, ?, ?)', body.id, ts, placementsJson);
    this.count(ts, placementsJson);
    this.broadcastSoon();
    return { status: 201, body: { ok: true, duplicate: false, total: this.total } };
  }

  // Moves every vote into the archive table and starts from zero.
  async reset() {
    const resetAt = new Date().toISOString();
    const archived = this.total;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO archive (reset_at, id, ts, placements) SELECT ?, id, ts, placements FROM submissions', resetAt);
      this.sql.exec('DELETE FROM submissions');
      this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('reset_at', ?)", resetAt);
    });
    this.tally.reset();
    this.total = 0;
    this.updatedAt = resetAt;
    this.broadcastSoon();
    return archived > 0 ? `archive ${resetAt} (${archived})` : null;
  }

  async exportCsv() {
    const records = [];
    for (const row of this.sql.exec('SELECT id, ts, placements FROM submissions ORDER BY ts')) {
      let placements = null;
      try {
        placements = JSON.parse(row.placements);
      } catch {
        placements = null;
      }
      records.push({ id: row.id, ts: row.ts, placements });
    }
    return recordsToCsv(config, records);
  }

  // ----- live connections (WebSocket hibernation) -----

  async fetch(request) {
    if (request.headers.get('upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    if (this.ctx.getWebSockets().length >= MAX_LIVE_CLIENTS) {
      return new Response('Too many listeners', { status: 503, headers: { 'Retry-After': '10' } });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.send(this.currentResultsJson());
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage() {
    // Pages only ever send "ping", which is answered automatically.
  }

  async webSocketClose(socket, code) {
    try {
      // 1005 and 1006 are reserved and cannot be sent back.
      socket.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      /* already closed */
    }
  }

  async webSocketError(socket) {
    try {
      socket.close(1011);
    } catch {
      /* already closed */
    }
  }
}
