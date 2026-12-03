'use strict';

// End-to-end tests for the Cloudflare Worker, run against `wrangler dev`
// (the local Cloudflare simulator) with throwaway storage. Skipped when
// wrangler is not installed, for example on a machine that only runs the
// Node server.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const wranglerBin = path.join(root, 'node_modules', '.bin', 'wrangler');
const hasWrangler = fs.existsSync(wranglerBin);
const rawConfig = JSON.parse(fs.readFileSync(path.join(root, 'config', 'items.json'), 'utf8'));
const { parseConfig } = require('../lib/config');
const config = parseConfig(rawConfig);

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startWorker(t) {
  const port = await freePort();
  const inspectorPort = await freePort();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'tierlist-worker-'));
  const child = spawn(
    wranglerBin,
    [
      'dev',
      '--port', String(port),
      '--inspector-port', String(inspectorPort),
      '--ip', '127.0.0.1',
      '--persist-to', state,
      '--var', 'ADMIN_TOKEN:tajne-heslo-na-testy',
      '--show-interactive-dev-session=false',
    ],
    { cwd: root, stdio: 'ignore', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } }
  );
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(state, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/config`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return base;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('wrangler dev did not start');
}

const everything = (tier) => Object.fromEntries(config.items.map((item) => [item.id, tier]));

function submit(base, id, placements, extra = {}) {
  return fetch(`${base}/api/submissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, placements, ...extra }),
  });
}

const firstItem = config.items[0].id;
const tierOf = (results, id) => results.items.find((item) => item.id === id).tier;
const admin = { Authorization: 'Bearer tajne-heslo-na-testy' };

test('Cloudflare Worker', { skip: hasWrangler ? false : 'wrangler is not installed' }, async (t) => {
  const base = await startWorker(t);
  const best = config.tiers[0];
  const worst = config.tiers[config.tiers.length - 1];

  await t.test('config says the live channel is a WebSocket', async () => {
    const answer = await (await fetch(`${base}/api/config`)).json();
    assert.equal(answer.live, 'ws');
    assert.equal(answer.version, config.version);
    assert.equal(answer.items.length, config.items.length);
    assert.deepEqual(answer.host, config.host);
  });

  await t.test('pages are served', async () => {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<html lang="sk">/);
    // .html addresses redirect to the short form and still arrive.
    const form = await fetch(`${base}/hlasovat.html`);
    assert.equal(form.status, 200);
    assert.match(await form.text(), /id="ladder"/);
    assert.equal((await fetch(`${base}/nic-tu-nie-je`)).status, 404);
  });

  await t.test('submissions are averaged, repeats count once', async () => {
    assert.equal((await submit(base, 'worker-aaaa-1', everything(best), { version: config.version })).status, 201);
    assert.equal((await submit(base, 'worker-aaaa-2', everything(worst))).status, 201);
    const again = await submit(base, 'worker-aaaa-1', everything(worst));
    assert.equal(again.status, 200);
    assert.equal((await again.json()).duplicate, true);

    const results = await (await fetch(`${base}/api/results`)).json();
    assert.equal(results.total, 2);
    const middle = (config.tiers.length - 1) / 2;
    const expected = config.tiers[config.tiers.length - 1 - Math.round(middle)];
    assert.equal(tierOf(results, firstItem), expected);
  });

  await t.test('the same id sent many times at once counts once', async () => {
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => submit(base, 'worker-bbbb-1', everything(best)))
    );
    assert.equal(answers.filter((answer) => answer.status === 201).length, 1);
    assert.equal(answers.filter((answer) => answer.status === 200).length, 7);
  });

  await t.test('bad submissions are refused', async () => {
    const errorOf = async (response) => (await response.json()).error;
    assert.equal(await errorOf(await submit(base, 'short', everything(best))), 'invalid_id');
    assert.equal(await errorOf(await submit(base, 'worker-cccc-1', { [firstItem]: 'ZZZ' })), 'unknown_tier');
    assert.equal(await errorOf(await submit(base, 'worker-cccc-2', { 'no-such-item': best })), 'unknown_item');
    assert.equal((await submit(base, 'worker-cccc-3', everything(best), { version: 'old' })).status, 409);
    assert.equal((await fetch(`${base}/api/submissions`, { method: 'POST', body: '{nope' })).status, 400);
    const huge = await fetch(`${base}/api/submissions`, { method: 'POST', body: 'x'.repeat(64 * 1024) });
    assert.equal(huge.status, 413);
    assert.equal((await (await fetch(`${base}/api/results`)).json()).total, 3);
  });

  await t.test('live WebSocket sends the list on connect, on every change, and answers ping', async () => {
    const messages = [];
    let notify = null;
    const socket = new WebSocket(`${base.replace('http', 'ws')}/api/live`);
    socket.addEventListener('message', (event) => {
      messages.push(event.data);
      if (notify) notify();
    });
    const waitFor = async (count) => {
      const deadline = Date.now() + 5000;
      while (messages.length < count && Date.now() < deadline) {
        await new Promise((resolve) => {
          notify = resolve;
          setTimeout(resolve, 200);
        });
      }
      assert.ok(messages.length >= count, `expected ${count} messages, got ${messages.length}`);
    };

    await waitFor(1);
    assert.equal(JSON.parse(messages[0]).total, 3);

    socket.send('ping');
    await waitFor(2);
    assert.equal(messages[1], 'pong');

    await submit(base, 'worker-dddd-1', everything(best));
    await waitFor(3);
    assert.equal(JSON.parse(messages[2]).total, 4);
    socket.close();
  });

  await t.test('admin needs the token; export and reset work', async () => {
    assert.equal((await fetch(`${base}/api/admin/export.csv`)).status, 401);
    assert.equal((await fetch(`${base}/api/admin/reset`, { method: 'POST' })).status, 401);

    const csv = await fetch(`${base}/api/admin/export.csv`, { headers: admin });
    assert.equal(csv.status, 200);
    const rows = (await csv.text()).replace('﻿', '').trim().split('\r\n');
    assert.equal(rows.length, 5); // header + 4 submissions
    assert.ok(rows[0].startsWith('cas,id,'));

    const reset = await fetch(`${base}/api/admin/reset`, { method: 'POST', headers: admin });
    assert.equal(reset.status, 200);
    const after = await (await fetch(`${base}/api/results`)).json();
    assert.equal(after.total, 0);
    assert.equal(tierOf(after, firstItem), null);
    // An old id may be used again after a reset.
    assert.equal((await submit(base, 'worker-aaaa-1', everything(best))).status, 201);
  });

  await t.test('cross-origin pages may call the API', async () => {
    const preflight = await fetch(`${base}/api/submissions`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  });
});
