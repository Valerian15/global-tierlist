'use strict';

// Pure tier list maths: validating one person's placements and turning all
// placements into the global tier list.
//
// Scoring: with n tiers, the best tier scores n-1 and the worst scores 0.
// An item's average is the mean score over the submissions that placed it.
// Its global tier is the one whose score equals the rounded average, with
// exact halves rounding toward the better tier.

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function tierScore(tierIndex, tierCount) {
  return tierCount - 1 - tierIndex;
}

function tierIndexForAverage(average, tierCount) {
  const rounded = Math.round(average);
  const clamped = Math.min(tierCount - 1, Math.max(0, rounded));
  return tierCount - 1 - clamped;
}

// Checks a submission against the config. Returns { ok: true, placements }
// with a clean copy, or { ok: false, error } with a machine-readable code.
function validatePlacements(config, placements) {
  if (!placements || typeof placements !== 'object' || Array.isArray(placements)) {
    return { ok: false, error: 'invalid_placements' };
  }
  const keys = Object.keys(placements);
  if (keys.length > config.items.length) return { ok: false, error: 'unknown_item' };

  const itemIds = new Set(config.items.map((item) => item.id));
  const clean = {};
  for (const key of keys) {
    if (!itemIds.has(key)) return { ok: false, error: 'unknown_item' };
    const tier = placements[key];
    if (typeof tier !== 'string' || !config.tiers.includes(tier)) {
      return { ok: false, error: 'unknown_tier' };
    }
    clean[key] = tier;
  }

  const placedCount = Object.keys(clean).length;
  if (placedCount === 0) return { ok: false, error: 'empty' };
  if (config.requireAll && placedCount !== config.items.length) {
    return { ok: false, error: 'incomplete' };
  }
  return { ok: true, placements: clean };
}

// Running totals for every item, updated one submission at a time.
function createTally(config) {
  const tierCount = config.tiers.length;
  const tierIndex = new Map(config.tiers.map((tier, index) => [tier, index]));
  const totals = new Map();
  let submissions = 0;

  function reset() {
    totals.clear();
    for (const item of config.items) totals.set(item.id, { sum: 0, count: 0 });
    submissions = 0;
  }
  reset();

  // Tolerant on purpose: placements for items or tiers that are no longer in
  // the config (after an edit) are skipped instead of failing the replay.
  function add(placements) {
    submissions += 1;
    if (!placements || typeof placements !== 'object') return;
    for (const itemId of Object.keys(placements)) {
      const total = totals.get(itemId);
      const index = tierIndex.get(placements[itemId]);
      if (!total || index === undefined || !hasOwn(placements, itemId)) continue;
      total.sum += tierScore(index, tierCount);
      total.count += 1;
    }
  }

  function results() {
    const items = config.items.map((item) => {
      const total = totals.get(item.id);
      if (total.count === 0) {
        return { id: item.id, label: item.label, count: 0, average: null, tier: null };
      }
      const average = total.sum / total.count;
      return {
        id: item.id,
        label: item.label,
        count: total.count,
        average: Math.round(average * 1000) / 1000,
        tier: config.tiers[tierIndexForAverage(average, tierCount)],
      };
    });
    return { total: submissions, tiers: config.tiers, items };
  }

  return { add, reset, results };
}

module.exports = { validatePlacements, createTally, tierScore, tierIndexForAverage };
