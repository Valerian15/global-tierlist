'use strict';

// Keeps every submission in an append-only file (data/votes.jsonl) and the
// running totals in memory. A submission is acknowledged only after it is on
// disk, and a submission id is stored at most once.

const fs = require('node:fs');
const path = require('node:path');
const { createTally } = require('./aggregate');
const { recordsToCsv } = require('./csv');

const MAX_SUBMISSIONS = 200000;

class StoreFullError extends Error {}

function createStore({ dataDir, config, now = () => new Date() }) {
  const votesFile = path.join(dataDir, 'votes.jsonl');
  const tally = createTally(config);
  const submissions = []; // { id, ts, placements }
  const ids = new Set();
  const pending = new Map(); // id -> promise of the in-flight write
  let queue = Promise.resolve(); // serialises file writes and resets
  let updatedAt = null;
  let skippedLines = 0;

  fs.mkdirSync(dataDir, { recursive: true });

  function remember(record) {
    ids.add(record.id);
    submissions.push(record);
    tally.add(record.placements);
    updatedAt = record.ts;
  }

  function load() {
    let text = '';
    try {
      text = fs.readFileSync(votesFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        skippedLines += 1;
        continue;
      }
      const valid =
        record &&
        typeof record.id === 'string' &&
        typeof record.ts === 'string' &&
        record.placements &&
        typeof record.placements === 'object';
      if (!valid || ids.has(record.id)) {
        skippedLines += 1;
        continue;
      }
      remember({ id: record.id, ts: record.ts, placements: record.placements });
    }
    // A crash can leave the last line without a newline. Make sure the next
    // append starts on a fresh line so it cannot merge with a broken one.
    if (text && !text.endsWith('\n')) fs.appendFileSync(votesFile, '\n');
    return { loaded: submissions.length, skipped: skippedLines };
  }

  function enqueue(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  // Resolves to { duplicate } once the submission is safely stored.
  function add(id, placements) {
    if (ids.has(id)) return Promise.resolve({ duplicate: true });
    if (pending.has(id)) return pending.get(id).then(() => ({ duplicate: true }));
    if (submissions.length + pending.size >= MAX_SUBMISSIONS) {
      return Promise.reject(new StoreFullError('Submission limit reached.'));
    }

    const record = { id, ts: now().toISOString(), placements };
    const write = enqueue(async () => {
      await fs.promises.appendFile(votesFile, JSON.stringify(record) + '\n');
      remember(record);
    });
    pending.set(id, write);
    const forget = () => pending.delete(id);
    write.then(forget, forget);
    return write.then(() => ({ duplicate: false }));
  }

  // Moves the votes file aside and starts from zero. Returns the archive name
  // (or null when there was nothing to archive).
  function reset() {
    return enqueue(async () => {
      const stamp = now().toISOString().replace(/[:.]/g, '-');
      const archiveName = `votes-archive-${stamp}.jsonl`;
      let archived = null;
      try {
        await fs.promises.rename(votesFile, path.join(dataDir, archiveName));
        archived = archiveName;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      submissions.length = 0;
      ids.clear();
      tally.reset();
      updatedAt = now().toISOString();
      return archived;
    });
  }

  function results() {
    return { ...tally.results(), title: config.title, version: config.version, updatedAt };
  }

  function toCsv() {
    return recordsToCsv(config, submissions);
  }

  return {
    load,
    add,
    reset,
    results,
    toCsv,
    get total() {
      return submissions.length;
    },
  };
}

module.exports = { createStore, StoreFullError, MAX_SUBMISSIONS };
