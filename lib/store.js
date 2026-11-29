'use strict';
/**
 * Data store with two backends behind one API: readAll(name), append(name, record).
 *
 *  - Vercel KV (Upstash Redis): used when KV_REST_API_URL and
 *    KV_REST_API_TOKEN are present in the environment. Vercel sets these
 *    automatically when a KV store is attached to the project. Each
 *    collection is stored as a single Redis key holding a JSON array.
 *    This is the mode used on Vercel, whose filesystem is ephemeral.
 *
 *  - Local JSON files (default): each collection lives in
 *    data/<name>.json as a JSON array. All writes are serialised through
 *    a single promise queue and written atomically (temp file + rename),
 *    so concurrent requests can never corrupt a file or lose an append.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {
  // Read-only filesystem (serverless). The file backend is unused there —
  // KV mode is active whenever this happens in practice.
}

const KV_ENABLED = Boolean(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);

let redis = null;
if (KV_ENABLED) {
  const { Redis } = require('@upstash/redis');
  redis = new Redis({
    url: process.env.KV_REST_API_URL,
    token: process.env.KV_REST_API_TOKEN,
  });
}

/* ------------------------------------------------------- serialisation */
let queue = Promise.resolve();

function serialised(run) {
  // Chain onto the queue so appends happen one at a time.
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

/* -------------------------------------------------------- file backend */
function fileFor(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

async function readAllFromFiles(name) {
  try {
    const raw = await fs.promises.readFile(fileFor(name), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function appendToFiles(name, record) {
  const rows = await readAllFromFiles(name);
  rows.push(record);
  const tmp = `${fileFor(name)}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(rows, null, 2), 'utf8');
  await fs.promises.rename(tmp, fileFor(name));
  return record;
}

/* ---------------------------------------------------------- KV backend */
function kvKey(name) {
  return `sst:${name}`;
}

async function readAllFromKv(name) {
  // @upstash/redis parses JSON values automatically, so a stored array
  // comes back as an array (or null when the key does not exist yet).
  const rows = await redis.get(kvKey(name));
  return Array.isArray(rows) ? rows : [];
}

async function appendToKv(name, record) {
  const rows = await readAllFromKv(name);
  rows.push(record);
  await redis.set(kvKey(name), rows);
  return record;
}

/* -------------------------------------------------------------- public */
function readAll(name) {
  return KV_ENABLED ? readAllFromKv(name) : readAllFromFiles(name);
}

function append(name, record) {
  return serialised(() => (KV_ENABLED ? appendToKv(name, record) : appendToFiles(name, record)));
}

module.exports = { readAll, append, DATA_DIR, KV_ENABLED };
