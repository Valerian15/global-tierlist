'use strict';

// End-to-end tests against a real server on a random port with a temporary
// data folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server');

const ITEMS = ['Jablko', 'Hruška', 'Slivka'];

function startApp(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierlist-test-'));
  const configPath = path.join(dir, 'items.json');
  if (!overrides.keepConfig) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ title: 'Ovocie', tiers: ['S', 'A', 'B', 'C', 'D', 'E', 'F'], items: ITEMS })
    );
  }
  const app = createApp({
    dataDir: overrides.dataDir || path.join(dir, 'data'),
    configPath: overrides.configPath || configPath,
    adminToken: 'tajne-heslo-na-testy',
    publicUrl: overrides.publicUrl,
    submissionsPerMinute: overrides.submissionsPerMinute,
  });
  return new Promise((resolve) => {
    app.server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${app.server.address().port}`;
      t.after(
        () =>
          new Promise((done) => {
            app.closeStreams();
            app.server.close(done);
            app.server.closeAllConnections();
          })
      );
      resolve({ app, base, dir, configPath });
    });
  });
}

const full = (a, b, c) => ({ jablko: a, hruska: b, slivka: c });

function submit(base, id, placements, extra = {}) {
  return fetch(`${base}/api/submissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, placements, ...extra }),
  });
}

const tierOf = (results, id) => results.items.find((item) => item.id === id).tier;

test('config endpoint describes the list', async (t) => {
  const { base } = await startApp(t, { publicUrl: 'https://example.org/' });
  const config = await (await fetch(`${base}/api/config`)).json();
  assert.equal(config.title, 'Ovocie');
  assert.deepEqual(config.tiers, ['S', 'A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(config.items.map((item) => item.id), ['jablko', 'hruska', 'slivka']);
  assert.equal(config.voteUrl, 'https://example.org/hlasovat.html');
  assert.equal(config.host, null);
});

test('submissions are averaged into the global tier list', async (t) => {
  const { base } = await startApp(t);
  assert.equal((await submit(base, 'aaaaaaaa-1', full('S', 'F', 'B'))).status, 201);
  assert.equal((await submit(base, 'aaaaaaaa-2', full('B', 'F', 'C'))).status, 201);
  const results = await (await fetch(`${base}/api/results`)).json();
  assert.equal(results.total, 2);
  assert.equal(tierOf(results, 'jablko'), 'A');
  assert.equal(tierOf(results, 'hruska'), 'F');
  assert.equal(tierOf(results, 'slivka'), 'B'); // B (4) and C (3) = 3.5, rounds up to B
});

test('the same submission id counts once', async (t) => {
  const { base } = await startApp(t);
  const first = await submit(base, 'bbbbbbbb-1', full('S', 'A', 'B'));
  const again = await submit(base, 'bbbbbbbb-1', full('F', 'F', 'F'));
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).duplicate, true);
  const results = await (await fetch(`${base}/api/results`)).json();
  assert.equal(results.total, 1);
  assert.equal(tierOf(results, 'jablko'), 'S');
});

test('the same id sent twice at once still counts once', async (t) => {
  const { base } = await startApp(t);
  const answers = await Promise.all(
    Array.from({ length: 8 }, () => submit(base, 'cccccccc-1', full('S', 'A', 'B')))
  );
  assert.equal(answers.filter((answer) => answer.status === 201).length, 1);
  assert.equal(answers.filter((answer) => answer.status === 200).length, 7);
  assert.equal((await (await fetch(`${base}/api/results`)).json()).total, 1);
});

test('bad submissions are refused', async (t) => {
  const { base } = await startApp(t);
  const errorOf = async (response) => (await response.json()).error;

  assert.equal(await errorOf(await submit(base, 'short', full('S', 'A', 'B'))), 'invalid_id');
  assert.equal(await errorOf(await submit(base, 'dddddddd-1', { jablko: 'S' })), 'incomplete');
  assert.equal(await errorOf(await submit(base, 'dddddddd-2', full('S', 'A', 'Z'))), 'unknown_tier');
  assert.equal(
    await errorOf(await submit(base, 'dddddddd-3', { ...full('S', 'A', 'B'), banan: 'S' })),
    'unknown_item'
  );
  const stale = await submit(base, 'dddddddd-4', full('S', 'A', 'B'), { version: 'old-version' });
  assert.equal(stale.status, 409);

  const notJson = await fetch(`${base}/api/submissions`, { method: 'POST', body: '{nope' });
  assert.equal(notJson.status, 400);

  const huge = await fetch(`${base}/api/submissions`, { method: 'POST', body: 'x'.repeat(64 * 1024) });
  assert.equal(huge.status, 413);

  assert.equal((await (await fetch(`${base}/api/results`)).json()).total, 0);
});

test('votes survive a restart', async (t) => {
  const first = await startApp(t);
  await submit(first.base, 'eeeeeeee-1', full('S', 'A', 'B'));
  await submit(first.base, 'eeeeeeee-2', full('S', 'A', 'B'));

  const second = await startApp(t, {
    keepConfig: true,
    dataDir: path.join(first.dir, 'data'),
    configPath: first.configPath,
  });
  const results = await (await fetch(`${second.base}/api/results`)).json();
  assert.equal(results.total, 2);
  // An id from before the restart is still recognised.
  assert.equal((await submit(second.base, 'eeeeeeee-1', full('F', 'F', 'F'))).status, 200);
});

test('a damaged votes file does not stop the server or swallow new votes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierlist-test-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const good = JSON.stringify({ id: 'ffffffff-1', ts: '2026-01-01T00:00:00.000Z', placements: full('S', 'A', 'B') });
  // A good line, garbage, and a line cut off mid-write without a newline.
  fs.writeFileSync(path.join(dataDir, 'votes.jsonl'), `${good}\nnot json\n{"id":"ffffffff-2","ts":"2026`);

  const { app, base } = await startApp(t, { dataDir });
  assert.deepEqual(app.loaded, { loaded: 1, skipped: 2 });
  assert.equal((await submit(base, 'ffffffff-3', full('A', 'A', 'A'))).status, 201);

  const lines = fs.readFileSync(path.join(dataDir, 'votes.jsonl'), 'utf8').trim().split('\n');
  assert.equal(JSON.parse(lines[lines.length - 1]).id, 'ffffffff-3');
});

test('live stream sends the current list, then every change', async (t) => {
  const { base } = await startApp(t);
  const events = [];
  let waiting = null;
  const request = http.get(`${base}/api/stream`, (response) => {
    assert.equal(response.statusCode, 200);
    assert.match(response.headers['content-type'], /text\/event-stream/);
    let buffer = '';
    response.setEncoding('utf8');
    response.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame.split('\n').find((line) => line.startsWith('data: '));
        if (frame.includes('event: results') && data) {
          events.push(JSON.parse(data.slice(6)));
          if (waiting) waiting();
        }
      }
    });
  });
  t.after(() => request.destroy());

  const nextEvent = async (count) => {
    while (events.length < count) {
      await new Promise((resolve) => {
        waiting = resolve;
        setTimeout(resolve, 2000);
      });
      waiting = null;
    }
  };

  await nextEvent(1);
  assert.equal(events[0].total, 0);

  await submit(base, 'gggggggg-1', full('S', 'A', 'B'));
  await nextEvent(2);
  assert.equal(events[1].total, 1);
  assert.equal(tierOf(events[1], 'jablko'), 'S');
});

test('admin reset needs the token, archives the votes and empties the list', async (t) => {
  const { base, dir } = await startApp(t);
  await submit(base, 'hhhhhhhh-1', full('S', 'A', 'B'));

  const refused = await fetch(`${base}/api/admin/reset`, { method: 'POST' });
  assert.equal(refused.status, 401);
  const wrong = await fetch(`${base}/api/admin/reset`, {
    method: 'POST',
    headers: { Authorization: 'Bearer nie' },
  });
  assert.equal(wrong.status, 401);
  assert.equal((await (await fetch(`${base}/api/results`)).json()).total, 1);

  const done = await fetch(`${base}/api/admin/reset`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tajne-heslo-na-testy' },
  });
  assert.equal(done.status, 200);
  const { archived } = await done.json();
  assert.ok(fs.existsSync(path.join(dir, 'data', archived)));
  assert.equal((await (await fetch(`${base}/api/results`)).json()).total, 0);

  // The old id may be used again after a reset, and new votes are stored.
  assert.equal((await submit(base, 'hhhhhhhh-1', full('F', 'F', 'F'))).status, 201);
});

test('admin export returns CSV with one row per submission', async (t) => {
  const { base } = await startApp(t);
  await submit(base, 'iiiiiiii-1', full('S', 'A', 'B'));
  assert.equal((await fetch(`${base}/api/admin/export.csv`)).status, 401);
  const response = await fetch(`${base}/api/admin/export.csv`, {
    headers: { Authorization: 'Bearer tajne-heslo-na-testy' },
  });
  assert.equal(response.status, 200);
  const rows = (await response.text()).replace('﻿', '').trim().split('\r\n');
  assert.equal(rows[0], 'cas,id,Jablko,Hruška,Slivka');
  assert.match(rows[1], /,iiiiiiii-1,S,A,B$/);
});

test('flood guard answers 429 past the per-minute limit', async (t) => {
  const { base } = await startApp(t, { submissionsPerMinute: 3 });
  const statuses = [];
  for (let i = 0; i < 5; i += 1) {
    statuses.push((await submit(base, `jjjjjjjj-${i}`, full('S', 'A', 'B'))).status);
  }
  assert.deepEqual(statuses, [201, 201, 201, 429, 429]);
});

test('static pages are served and paths cannot escape public/', async (t) => {
  const { base } = await startApp(t);
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.match(await home.text(), /<html lang="sk">/);

  assert.equal((await fetch(`${base}/hlasovat.html`)).status, 200);
  assert.equal((await fetch(`${base}/hlasovat`)).status, 200);
  assert.equal((await fetch(`${base}/js/vote.js`)).status, 200);
  assert.equal((await fetch(`${base}/nic-tu-nie-je`)).status, 404);

  // Raw request so the client cannot normalise the path first.
  const status = await new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: new URL(base).port, path: '/..%2f..%2fserver.js', method: 'GET' },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      }
    );
    request.on('error', reject);
    request.end();
  });
  assert.equal(status, 404);

  const cached = await fetch(`${base}/css/style.css`);
  const again = await fetch(`${base}/css/style.css`, { headers: { 'If-None-Match': cached.headers.get('etag') } });
  assert.equal(again.status, 304);
});

test('cross-origin pages may call the API', async (t) => {
  const { base } = await startApp(t);
  const preflight = await fetch(`${base}/api/submissions`, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-headers'), /Content-Type/);
});
