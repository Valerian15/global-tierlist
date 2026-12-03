'use strict';

// Turns stored submissions into a CSV file: one row per submission, one
// column per item. Shared by the Node server and the Cloudflare Worker.

function escapeCell(value) {
  let text = String(value ?? '');
  // Stop spreadsheets from treating a label as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// records: iterable of { id, ts, placements: { itemId: tier } }
function recordsToCsv(config, records) {
  const header = ['cas', 'id', ...config.items.map((item) => item.label)];
  const lines = [header.map(escapeCell).join(',')];
  for (const record of records) {
    const row = [record.ts, record.id];
    for (const item of config.items) {
      const tier = record.placements ? record.placements[item.id] : undefined;
      row.push(typeof tier === 'string' && config.tiers.includes(tier) ? tier : '');
    }
    lines.push(row.map(escapeCell).join(','));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

module.exports = { recordsToCsv };
