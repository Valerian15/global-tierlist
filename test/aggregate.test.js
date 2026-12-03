'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseConfig, slugify } = require('../lib/config');
const { validatePlacements, createTally, tierIndexForAverage } = require('../lib/aggregate');

const config = parseConfig({
  title: 'Test',
  tiers: ['S', 'A', 'B', 'C', 'D', 'E', 'F'],
  items: ['Jablko', 'Hruška', { id: 'sliva', label: 'Slivka' }],
});

const tierOf = (results, id) => results.items.find((item) => item.id === id).tier;

test('slugify strips Slovak diacritics', () => {
  assert.equal(slugify('Bryndzové halušky'), 'bryndzove-halusky');
  assert.equal(slugify('  Šúľance s makom! '), 'sulance-s-makom');
  assert.equal(slugify('ľščťžýáíéúäôňŕĺď'), 'lsctzyaieuaonrld');
});

test('config derives ids, keeps explicit ids, defaults requireAll to true', () => {
  assert.deepEqual(config.items.map((item) => item.id), ['jablko', 'hruska', 'sliva']);
  assert.equal(config.requireAll, true);
  assert.match(config.version, /^[0-9a-f]{16}$/);
});

test('config version changes when items change', () => {
  const other = parseConfig({ title: 'Test', tiers: config.tiers, items: ['Jablko', 'Hruška'] });
  assert.notEqual(other.version, config.version);
});

test('config rejects duplicates and unusable input', () => {
  const base = { title: 'T', tiers: ['S', 'F'], items: ['A'] };
  assert.throws(() => parseConfig({ ...base, items: ['Čaj', 'Caj'] }), /share the id/);
  assert.throws(() => parseConfig({ ...base, tiers: ['S'] }), /tiers/);
  assert.throws(() => parseConfig({ ...base, tiers: ['S', 'S'] }), /duplicates/);
  assert.throws(() => parseConfig({ ...base, items: [] }), /items/);
  assert.throws(() => parseConfig({ ...base, items: ['!!!'] }), /explicit "id"/);
  assert.throws(() => parseConfig({ ...base, title: '' }), /title/);
  assert.throws(() => parseConfig(null), /JSON object/);
});

test('config keeps the optional host block and refuses unsafe logo paths', () => {
  const base = { title: 'T', tiers: ['S', 'F'], items: ['A'] };
  assert.equal(parseConfig(base).host, null);
  assert.equal(parseConfig({ ...base, host: { name: '', organisation: '', logo: '' } }).host, null);
  assert.deepEqual(parseConfig({ ...base, host: { name: ' Ústav ', logo: 'img/logo.svg' } }).host, {
    name: 'Ústav',
    organisation: '',
    logo: 'img/logo.svg',
  });
  for (const logo of ['logo.svg', 'logo.v2.png', 'img/praf-uk.white.svg']) {
    assert.equal(parseConfig({ ...base, host: { logo } }).host.logo, logo);
  }
  // The host line is decoration: it must not invalidate forms that are already open.
  assert.equal(parseConfig({ ...base, host: { name: 'Ústav' } }).version, parseConfig(base).version);
  for (const logo of ['https://example.org/a.svg', '//example.org/a.svg', '../a.svg', 'img/../../a.svg', '/a.svg', '.hidden/a.svg', 'img/.a.svg', 'img/a.html', 'javascript:alert(1)']) {
    assert.throws(() => parseConfig({ ...base, host: { logo } }), /host\.logo/, logo);
  }
  assert.throws(() => parseConfig({ ...base, host: 'Ústav' }), /host/);
  assert.throws(() => parseConfig({ ...base, host: { name: 'x'.repeat(161) } }), /host\.name/);
  assert.throws(() => parseConfig({ ...base, host: { name: 5 } }), /host\.name/);
});

test('validatePlacements accepts a complete tier list', () => {
  const result = validatePlacements(config, { jablko: 'S', hruska: 'F', sliva: 'B' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.placements, { jablko: 'S', hruska: 'F', sliva: 'B' });
});

test('validatePlacements rejects bad input', () => {
  assert.equal(validatePlacements(config, null).error, 'invalid_placements');
  assert.equal(validatePlacements(config, []).error, 'invalid_placements');
  assert.equal(validatePlacements(config, {}).error, 'empty');
  assert.equal(validatePlacements(config, { jablko: 'S' }).error, 'incomplete');
  assert.equal(validatePlacements(config, { jablko: 'S', hruska: 'A', banan: 'B' }).error, 'unknown_item');
  assert.equal(validatePlacements(config, { jablko: 'S', hruska: 'A', sliva: 'Z' }).error, 'unknown_tier');
  assert.equal(validatePlacements(config, { jablko: 'S', hruska: 'A', sliva: 3 }).error, 'unknown_tier');
  assert.equal(
    validatePlacements(config, JSON.parse('{"jablko":"S","hruska":"A","__proto__":"B"}')).error,
    'unknown_item'
  );
});

test('validatePlacements allows partial lists when requireAll is off', () => {
  const loose = parseConfig({ title: 'T', tiers: ['S', 'F'], items: ['A', 'B'], requireAll: false });
  assert.equal(validatePlacements(loose, { a: 'S' }).ok, true);
  assert.equal(validatePlacements(loose, {}).error, 'empty');
});

test('tierIndexForAverage rounds halves toward the better tier', () => {
  // 7 tiers: score 6 is S (index 0), score 0 is F (index 6)
  assert.equal(tierIndexForAverage(6, 7), 0);
  assert.equal(tierIndexForAverage(0, 7), 6);
  assert.equal(tierIndexForAverage(5.5, 7), 0);
  assert.equal(tierIndexForAverage(5.49, 7), 1);
  assert.equal(tierIndexForAverage(0.5, 7), 5);
  assert.equal(tierIndexForAverage(0.49, 7), 6);
});

test('tally averages placements across submissions', () => {
  const tally = createTally(config);
  assert.equal(tally.results().total, 0);
  assert.equal(tierOf(tally.results(), 'jablko'), null);

  tally.add({ jablko: 'S', hruska: 'F', sliva: 'B' });
  tally.add({ jablko: 'B', hruska: 'F', sliva: 'B' });
  const results = tally.results();
  assert.equal(results.total, 2);
  assert.equal(tierOf(results, 'jablko'), 'A'); // S (6) and B (4) average to 5 = A
  assert.equal(tierOf(results, 'hruska'), 'F');
  assert.equal(tierOf(results, 'sliva'), 'B');
  const apple = results.items.find((item) => item.id === 'jablko');
  assert.equal(apple.average, 5);
  assert.equal(apple.count, 2);
});

test('tally: an exact half lands in the better tier', () => {
  const tally = createTally(config);
  tally.add({ jablko: 'S', hruska: 'A', sliva: 'A' });
  tally.add({ jablko: 'A', hruska: 'A', sliva: 'A' });
  assert.equal(tierOf(tally.results(), 'jablko'), 'S'); // 5.5 rounds up to S
});

test('tally skips placements for items or tiers that left the config', () => {
  const tally = createTally(config);
  tally.add({ jablko: 'S', zmazane: 'A', hruska: 'ZZ' });
  const results = tally.results();
  assert.equal(results.total, 1);
  assert.equal(tierOf(results, 'jablko'), 'S');
  assert.equal(tierOf(results, 'hruska'), null);
});

test('tally reset starts from zero', () => {
  const tally = createTally(config);
  tally.add({ jablko: 'S', hruska: 'F', sliva: 'B' });
  tally.reset();
  assert.equal(tally.results().total, 0);
  assert.equal(tierOf(tally.results(), 'jablko'), null);
});
