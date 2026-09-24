const assert = require('node:assert/strict');
const test = require('node:test');

const audit = require('../portal-discovery-audit.js');

const ORIGIN = 'https://portal.example.com';
const PROPERTY = 'sc-domain:example.com';
const PENDING_KEY = 'portalDiscoveryAuditPendingBatches';
const STATUS_KEY = 'portalDiscoveryAuditStatus';

// chrome.storage clones values across the API boundary; a fake that hands out
// live references would hide exactly the stale-copy bug these tests target.
function fakeArea(initial = {}) {
  let data = structuredClone(initial);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  return {
    dump: () => structuredClone(data),
    async get(keys) {
      await tick();
      const out = {};
      for (const key of [].concat(keys)) if (key in data) out[key] = structuredClone(data[key]);
      return out;
    },
    async set(values) {
      await tick();
      data = { ...data, ...structuredClone(values) };
    },
    async remove(keys) {
      await tick();
      for (const key of [].concat(keys)) delete data[key];
    },
  };
}

// Same request(name, callback) contract as navigator.locks: one holder per
// name, FIFO, released when the callback's promise settles.
function fakeLocks() {
  const tails = new Map();
  const names = [];
  return {
    names,
    request(name, callback) {
      names.push(name);
      const previous = tails.get(name) || Promise.resolve();
      const run = previous.then(() => callback({ name }));
      tails.set(name, run.catch(() => {}));
      return run;
    },
  };
}

async function vaultedConnection(token = 'test-token') {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token)));
  const b64 = bytes => Buffer.from(bytes).toString('base64');
  return {
    connection: {
      version: 2,
      origin: ORIGIN,
      queueMode: 'spare',
      verifiedAt: '2026-09-24T00:00:00.000Z',
      vault: { algorithm: 'AES-GCM', kdf: 'PBKDF2-SHA-256', iterations: 600000, salt: b64(new Uint8Array(16)), iv: b64(iv), ciphertext: b64(ciphertext) },
    },
    jwk: await crypto.subtle.exportKey('jwk', key),
  };
}

function batch(key, origin = ORIGIN) {
  return { origin, idempotencyKey: key, body: { source: 'gsc_page_indexing', property_resource_id: PROPERTY, rows: [{ url: `https://example.com/${key}` }] } };
}

async function install({ pending = [], fetchImpl }) {
  const { connection, jwk } = await vaultedConnection();
  const local = fakeArea({
    portalDiscoveryAuditConnection: connection,
    portalDiscoveryAuditPropertyPreferences: { version: 1, byOrigin: { [ORIGIN]: { [PROPERTY]: true } } },
    [PENDING_KEY]: pending,
  });
  const session = fakeArea({ portalDiscoveryAuditVaultKey: { origin: ORIGIN, jwk } });
  const locks = fakeLocks();
  globalThis.chrome = { storage: { local, session }, runtime: { getManifest: () => ({ version: '9.9.9' }) } };
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true, writable: true });
  const posts = [];
  globalThis.fetch = async (url, options) => {
    if (options.method === 'POST') posts.push({ url, options, key: options.headers['Idempotency-Key'], rows: JSON.parse(options.body).rows });
    return fetchImpl(url, options, posts.length);
  };
  return { local, locks, posts };
}

function respond(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const accepted = () => respond(202, { data: { ingress_state: 'queued' } });
const unavailable = () => respond(503, { error: true, message: 'Portal unavailable.' });

async function waitFor(predicate) {
  for (let i = 0; i < 500 && !predicate(); i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.ok(predicate(), 'condition was never reached');
}

test('a batch enqueued while a flush POST is in flight is not lost', async () => {
  let releaseFirst;
  const held = new Promise(resolve => { releaseFirst = resolve; });
  const { local, posts } = await install({
    pending: [batch('A')],
    // First POST (A, from the "alarm" flush) is held open. Every later POST
    // fails, so batch B can only survive if nothing overwrites the queue.
    fetchImpl: (url, options, postCount) => (postCount === 1 ? held.then(accepted) : unavailable()),
  });

  const alarmFlush = audit.flushPending({ automatic: true });
  await waitFor(() => posts.length === 1);

  await audit.enqueuePageIndexingRows(PROPERTY, [{ url: 'https://example.com/b', pageHeading: 'Crawled - currently not indexed' }]);
  const afterEnqueue = local.dump()[PENDING_KEY];
  assert.equal(afterEnqueue.length, 2);
  const keyB = afterEnqueue.find(item => item.idempotencyKey !== 'A').idempotencyKey;

  releaseFirst();
  await alarmFlush;

  const queue = local.dump()[PENDING_KEY];
  assert.deepEqual(queue.map(item => item.idempotencyKey), [keyB], 'A is acknowledged and removed; B must remain queued');
});

test('delete pending uploads during an in-flight flush is not undone by the flush', async () => {
  let releaseFirst;
  const held = new Promise(resolve => { releaseFirst = resolve; });
  const { local, posts } = await install({
    pending: [batch('A'), batch('B')],
    fetchImpl: (url, options, postCount) => (postCount === 1 ? held.then(accepted) : accepted()),
  });

  const flush = audit.flushPending();
  await waitFor(() => posts.length === 1);
  assert.deepEqual(await audit.clearPending(), { deleted: 2 });
  releaseFirst();
  const result = await flush;

  assert.deepEqual(posts.map(post => post.key), ['A'], 'B was deleted by the operator and must not be uploaded');
  assert.equal(result.delivered, 1);
  assert.deepEqual(local.dump()[PENDING_KEY] || [], []);
});

test('concurrent enqueues from two contexts keep every batch', async () => {
  const { local } = await install({ fetchImpl: unavailable });
  await Promise.all(Array.from({ length: 5 }, (_, index) => audit.enqueuePageIndexingRows(PROPERTY, [{ url: `https://example.com/c${index}` }])));
  assert.equal(local.dump()[PENDING_KEY].length, 5);
});

test('queue writes go through one named lock', async () => {
  const { locks } = await install({ pending: [batch('A')], fetchImpl: accepted });
  await audit.flushPending();
  await audit.clearPending();
  assert.ok(locks.names.length >= 2);
  assert.equal(new Set(locks.names).size, 1);
});

test('a 401 pauses the queue intact and automatic retries stay paused', async () => {
  const { local, posts } = await install({
    pending: [batch('A'), batch('B')],
    fetchImpl: () => respond(401, { error: true, message: 'Unauthenticated.' }),
  });
  assert.deepEqual(await audit.flushPending(), { delivered: 0, pending: 2 });
  assert.equal(local.dump()[STATUS_KEY].state, 'auth_required');
  assert.deepEqual(await audit.flushPending({ automatic: true }), { delivered: 0, pending: 2 });
  assert.equal(posts.length, 1);
  assert.deepEqual(local.dump()[PENDING_KEY].map(item => item.idempotencyKey), ['A', 'B']);
});

test('a transient failure keeps the failed batch first for the next retry', async () => {
  const { local } = await install({
    pending: [batch('A'), batch('B'), batch('X', 'https://other.example.com')],
    fetchImpl: (url, options, postCount) => (postCount === 1 ? accepted() : unavailable()),
  });
  assert.deepEqual(await audit.flushPending(), { delivered: 1, pending: 2 });
  assert.equal(local.dump()[STATUS_KEY].state, 'retrying');
  assert.deepEqual(local.dump()[PENDING_KEY].map(item => item.idempotencyKey), ['B', 'X']);
});

test('other-origin batches are retained after a full delivery', async () => {
  const { local } = await install({ pending: [batch('X', 'https://other.example.com'), batch('A')], fetchImpl: accepted });
  assert.deepEqual(await audit.flushPending(), { delivered: 1, pending: 1 });
  assert.equal(local.dump()[STATUS_KEY].state, 'retained');
  assert.deepEqual(local.dump()[PENDING_KEY].map(item => item.idempotencyKey), ['X']);
});

test('enqueue still splits rows into 100-row batches and uploads each', async () => {
  const { local, posts } = await install({ fetchImpl: accepted });
  const rows = Array.from({ length: 250 }, (_, index) => ({ url: `https://example.com/p${index}`, lastCrawled: 'Sep 1, 2026' }));
  await audit.enqueuePageIndexingRows(PROPERTY, rows);
  assert.deepEqual(posts.map(post => post.rows.length), [100, 100, 50]);
  assert.equal(new Set(posts.map(post => post.key)).size, 3);
  assert.deepEqual(local.dump()[PENDING_KEY], []);
});
