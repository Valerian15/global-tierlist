'use strict';

// Global Tierlist server. Serves the pages in public/, accepts tier list
// submissions, and pushes the averaged global tier list to every open main
// page over Server-Sent Events. Node standard library only.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ConfigError } = require('./lib/config');
const { loadConfig } = require('./lib/load-config');
const { validatePlacements } = require('./lib/aggregate');
const { createStore, StoreFullError } = require('./lib/store');

const MAX_BODY_BYTES = 32 * 1024;
const MAX_STREAM_CLIENTS = 5000;
const BROADCAST_DELAY_MS = 150;
const HEARTBEAT_MS = 20000;
const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const MIN_ADMIN_TOKEN_LENGTH = 16; // long enough that guessing is hopeless without a rate limit
const MAX_STREAM_BACKLOG_BYTES = 256 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; connect-src 'self' https: wss:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

// Reads the admin token from the environment, or creates one on first start
// and keeps it in data/admin-token.txt.
function resolveAdminToken(dataDir, fromEnv) {
  if (fromEnv && fromEnv.trim()) {
    if (fromEnv.trim().length < MIN_ADMIN_TOKEN_LENGTH) {
      throw new ConfigError(`ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters long.`);
    }
    return fromEnv.trim();
  }
  const tokenFile = path.join(dataDir, 'admin-token.txt');
  try {
    const saved = fs.readFileSync(tokenFile, 'utf8').trim();
    if (saved) return saved;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const token = crypto.randomBytes(18).toString('base64url');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  return token;
}

// Allows `limit` hits per minute per key. A flood guard, not a quota: a whole
// room behind one Wi-Fi address has to fit under it.
function createRateLimiter(limit, windowMs = 60000) {
  const hits = new Map();
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, entry] of hits) if (entry.start < cutoff) hits.delete(key);
  }, windowMs);
  timer.unref();
  return {
    allow(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || now - entry.start >= windowMs) {
        hits.set(key, { start: now, count: 1 });
        return true;
      }
      entry.count += 1;
      return entry.count <= limit;
    },
    stop: () => clearInterval(timer),
  };
}

function createApp(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const publicDir = path.resolve(options.publicDir || path.join(rootDir, 'public'));
  const dataDir = path.resolve(options.dataDir || path.join(rootDir, 'data'));
  const configPath = options.configPath || path.join(rootDir, 'config', 'items.json');
  let publicUrl = (options.publicUrl || '').trim().replace(/\/+$/, '');
  if (publicUrl && !/^https?:\/\/[^/\s]+/i.test(publicUrl)) {
    throw new ConfigError('PUBLIC_URL must be a full address starting with http:// or https://');
  }
  const trustProxy = Boolean(options.trustProxy);
  const log = options.log || (() => {});

  const config = loadConfig(configPath);
  const store = createStore({ dataDir, config });
  const loaded = store.load();
  const adminToken = resolveAdminToken(dataDir, options.adminToken);
  const submitLimiter = createRateLimiter(options.submissionsPerMinute || 600);

  const streamClients = new Set();
  let resultsJson = null; // cached until the next change
  let broadcastTimer = null;

  const publicConfig = JSON.stringify({
    title: config.title,
    tiers: config.tiers,
    items: config.items,
    requireAll: config.requireAll,
    host: config.host,
    version: config.version,
    live: 'sse',
    voteUrl: publicUrl ? `${publicUrl}/hlasovat.html` : null,
  });

  function currentResultsJson() {
    if (resultsJson === null) resultsJson = JSON.stringify(store.results());
    return resultsJson;
  }

  // A listener that stopped reading (stalled phone, dead link) would make the
  // server buffer every update for it. Drop it instead; its page reconnects.
  function sendToStreams(frame) {
    for (const client of streamClients) {
      if (client.writableLength > MAX_STREAM_BACKLOG_BYTES) {
        streamClients.delete(client);
        client.destroy();
        continue;
      }
      client.write(frame);
    }
  }

  function broadcastSoon() {
    resultsJson = null;
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      sendToStreams(`event: results\ndata: ${currentResultsJson()}\n\n`);
    }, BROADCAST_DELAY_MS);
  }

  const heartbeat = setInterval(() => {
    sendToStreams('event: ping\ndata: 1\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  function clientAddress(req) {
    if (trustProxy) {
      // The last entry is the one our own proxy added. Earlier ones are
      // whatever the visitor chose to send.
      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      if (forwarded) return forwarded;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function sendJson(res, status, body, extraHeaders = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders,
    });
    res.end(payload);
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (declared > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('too large'), { status: 413, code: 'too_large' }));
        return;
      }
      const chunks = [];
      let size = 0;
      let failed = false;
      req.on('data', (chunk) => {
        if (failed) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          failed = true;
          reject(Object.assign(new Error('too large'), { status: 413, code: 'too_large' }));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (failed) return;
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(Object.assign(new Error('bad json'), { status: 400, code: 'invalid_json' }));
        }
      });
      req.on('error', (error) => {
        if (!failed) reject(error);
      });
    });
  }

  function isAdmin(req) {
    const header = String(req.headers.authorization || '');
    const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(adminToken).digest();
    return crypto.timingSafeEqual(a, b);
  }

  async function handleSubmission(req, res) {
    if (!submitLimiter.allow(clientAddress(req))) {
      sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '5' });
      return;
    }
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { error: 'invalid_json' });
      return;
    }
    if (typeof body.id !== 'string' || !SUBMISSION_ID_PATTERN.test(body.id)) {
      sendJson(res, 400, { error: 'invalid_id' });
      return;
    }
    if (body.version !== undefined && body.version !== config.version) {
      sendJson(res, 409, { error: 'config_changed' });
      return;
    }
    const checked = validatePlacements(config, body.placements);
    if (!checked.ok) {
      sendJson(res, 400, { error: checked.error });
      return;
    }
    const { duplicate } = await store.add(body.id, checked.placements);
    if (!duplicate) broadcastSoon();
    sendJson(res, duplicate ? 200 : 201, { ok: true, duplicate, total: store.total });
  }

  function handleStream(req, res) {
    if (streamClients.size >= MAX_STREAM_CLIENTS) {
      sendJson(res, 503, { error: 'too_many_listeners' }, { 'Retry-After': '10' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...CORS_HEADERS,
    });
    res.write(`retry: 3000\nevent: results\ndata: ${currentResultsJson()}\n\n`);
    streamClients.add(res);
    const drop = () => streamClients.delete(res);
    req.on('close', drop);
    res.on('error', drop);
  }

  async function handleApi(req, res, pathname) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    const route = `${req.method} ${pathname}`;
    switch (route) {
      case 'GET /api/config':
        sendJson(res, 200, publicConfig);
        return;
      case 'GET /api/results':
        sendJson(res, 200, currentResultsJson());
        return;
      case 'GET /api/stream':
        handleStream(req, res);
        return;
      case 'POST /api/submissions':
        await handleSubmission(req, res);
        return;
      case 'POST /api/admin/reset': {
        if (!isAdmin(req)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        const archived = await store.reset();
        log(`Votes reset. Archive: ${archived || 'none'}`);
        broadcastSoon();
        sendJson(res, 200, { ok: true, archived });
        return;
      }
      case 'GET /api/admin/export.csv': {
        if (!isAdmin(req)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        const csv = store.toCsv();
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': Buffer.byteLength(csv),
          'Content-Disposition': 'attachment; filename="tierlist-hlasy.csv"',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        });
        res.end(csv);
        return;
      }
      default:
        sendJson(res, 404, { error: 'not_found' });
    }
  }

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', ...SECURITY_HEADERS });
      res.end();
      return;
    }
    let relative;
    try {
      relative = decodeURIComponent(pathname);
    } catch {
      relative = null;
    }
    if (relative === null || relative.includes('\0')) {
      res.writeHead(400, SECURITY_HEADERS);
      res.end();
      return;
    }
    if (relative.endsWith('/')) relative += 'index.html';

    const candidates = [relative];
    if (!path.extname(relative)) candidates.push(`${relative}.html`);

    for (const candidate of candidates) {
      const filePath = path.resolve(publicDir, `.${path.posix.normalize(`/${candidate}`)}`);
      if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) continue;
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      const extension = path.extname(filePath).toLowerCase();
      const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const headers = {
        'Content-Type': CONTENT_TYPES[extension] || 'application/octet-stream',
        'Cache-Control': extension === '.woff2' ? 'public, max-age=604800' : 'no-cache',
        ETag: etag,
        ...SECURITY_HEADERS,
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      headers['Content-Length'] = stat.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    const body = 'Stránka sa nenašla.';
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      ...SECURITY_HEADERS,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }

    if (pathname === '/healthz') {
      sendJson(res, 200, { ok: true, total: store.total });
      return;
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      handleApi(req, res, pathname).catch((error) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error instanceof StoreFullError) {
          sendJson(res, 503, { error: 'full' });
        } else if (error && error.status) {
          // The body was refused before it was fully read, so the connection
          // cannot be reused.
          sendJson(res, error.status, { error: error.code }, { Connection: 'close' });
        } else {
          log(`Request failed: ${error && error.stack ? error.stack : error}`);
          sendJson(res, 500, { error: 'server_error' });
        }
      });
      return;
    }
    serveStatic(req, res, pathname);
  });

  server.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(broadcastTimer);
    submitLimiter.stop();
  });

  // Ends the open event streams so server.close() can finish.
  function closeStreams() {
    for (const client of streamClients) client.end();
    streamClients.clear();
  }

  return { server, config, store, adminToken, loaded, closeStreams };
}

function main() {
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '0.0.0.0';
  const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);

  let app;
  try {
    app = createApp({
      dataDir: process.env.DATA_DIR,
      configPath: process.env.CONFIG_PATH,
      publicUrl: process.env.PUBLIC_URL,
      adminToken: process.env.ADMIN_TOKEN,
      trustProxy: process.env.TRUST_PROXY === '1',
      submissionsPerMinute: Number(process.env.SUBMISSIONS_PER_MINUTE) || undefined,
      log,
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`Config problem: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const { server, config, loaded, adminToken, closeStreams } = app;
  server.listen(port, host, () => {
    log(`Global Tierlist "${config.title}" listening on http://${host}:${port}`);
    log(`${config.items.length} items, ${config.tiers.length} tiers (${config.tiers.join(' ')})`);
    log(`Loaded ${loaded.loaded} submissions` + (loaded.skipped ? `, skipped ${loaded.skipped} unreadable lines` : ''));
    log(`Admin page: /admin.html   Admin token: ${adminToken}`);
    if (process.env.PUBLIC_URL) log(`QR code points to ${process.env.PUBLIC_URL.replace(/\/+$/, '')}/hlasovat.html`);
  });

  const shutdown = () => {
    log('Shutting down');
    closeStreams();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) main();

module.exports = { createApp };
