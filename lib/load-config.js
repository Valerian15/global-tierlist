'use strict';

// Reads config/items.json from disk for the Node server.

const fs = require('node:fs');
const { parseConfig, ConfigError } = require('./config');

function loadConfig(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new ConfigError(`Cannot read ${filePath}: ${error.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`${filePath} is not valid JSON: ${error.message}`);
  }
  return parseConfig(raw);
}

module.exports = { loadConfig };
