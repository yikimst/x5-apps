'use strict';
// The daemon keeps its own settings file. The file holds the normalized settings (settings.js), written as one JSON
// object: { "settings": {...} }. Writes are atomic (a temp file, then rename), so a power cut leaves the old file.
const fs = require('fs');
const { readSettings } = require('./settings.js');

// the file's settings, or null when there is no file; a file that cannot be read is an error (the caller decides)
function load(file) {
  if (!fs.existsSync(file)) return null;
  const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!obj || typeof obj.settings !== 'object') throw new Error('settings file has no "settings" object');
  return readSettings(obj.settings);
}

function save(file, normalized) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ settings: normalized }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

module.exports = { load, save };
