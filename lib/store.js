'use strict';
/**
 * Tiny JSON-file data store.
 *
 * Each collection lives in data/<name>.json as a JSON array. All writes are
 * serialised through a single promise queue and written atomically
 * (temp file + rename), so concurrent requests can never corrupt a file
 * or lose an append.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

let queue = Promise.resolve();

function fileFor(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

async function readAll(name) {
  try {
    const raw = await fs.promises.readFile(fileFor(name), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function append(name, record) {
  const run = async () => {
    const rows = await readAll(name);
    rows.push(record);
    const tmp = `${fileFor(name)}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(rows, null, 2), 'utf8');
    await fs.promises.rename(tmp, fileFor(name));
    return record;
  };
  // Chain onto the queue so appends happen one at a time.
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

module.exports = { readAll, append, DATA_DIR };
