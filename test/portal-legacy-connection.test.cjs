const assert = require('node:assert/strict');
const test = require('node:test');

const audit = require('../portal-discovery-audit.js');
const popup = require('../portal-popup-state.js');

const ORIGIN = 'https://portal.example.com';
const CONNECTION_KEY = 'portalDiscoveryAuditConnection';
const PENDING_KEY = 'portalDiscoveryAuditPendingBatches';
const STATUS_KEY = 'portalDiscoveryAuditStatus';

function fakeArea(initial = {}) {
  let data = structuredClone(initial);
  return {
    dump: () => structuredClone(data),
    async get(keys) {
      const out = {};
      for (const key of [].concat(keys)) if (key in data) out[key] = structuredClone(data[key]);
      return out;
    },
    async set(values) { data = { ...data, ...structuredClone(values) }; },
    async remove(keys) { for (const key of [].concat(keys)) delete data[key]; },
  };
}

// The pre-vault (pre-Ticket 8) record shape: a plaintext bearer token.
function legacyRecord() {
  return { origin: ORIGIN, token: 'plaintext-legacy-token', queueMode: 'high', verifiedAt: '2026-06-01T00:00:00.000Z' };
}

const queued = [{ origin: ORIGIN, idempotencyKey: 'gsc-buddy:a', body: { rows: [{ url: 'https://example.com/a' }] } }];

function install({ connection, session = {} }) {
  const local = fakeArea({ [CONNECTION_KEY]: connection, [PENDING_KEY]: queued });
  globalThis.chrome = {
    storage: { local, session: fakeArea(session) },
    runtime: { getManifest: () => ({ version: '9.9.9' }) },
  };
  globalThis.fetch = async () => { throw new Error('no network expected in this test'); };
  return { local };
}

test('a legacy plaintext-token profile is needs_resave, never unlocked, and the popup hides the controls', async () => {
  install({ connection: legacyRecord() });
  const metadata = await audit.getConnectionMetadata();
  assert.equal(metadata.state, 'needs_resave');
  assert.equal(await audit.getConnection(), null, 'the service worker must not treat it as usable either');

  const shown = popup.view(metadata.state);
  assert.equal(shown.controls, false, 'upload toggle and Retry uploads stay hidden');
  assert.equal(shown.saved, true);
  assert.match(shown.footer, /Re-save/);
  assert.match(shown.label, /re-saving/);
});

test('start-up migration removes the plaintext token and keeps origin, settings and the queue', async () => {
  const { local } = install({ connection: legacyRecord() });
  assert.equal(await audit.removeLegacyToken(), true);

  const stored = local.dump();
  assert.equal('token' in stored[CONNECTION_KEY], false);
  assert.doesNotMatch(JSON.stringify(stored), /plaintext-legacy-token/);
  assert.equal(stored[CONNECTION_KEY].origin, ORIGIN);
  assert.equal(stored[CONNECTION_KEY].queueMode, 'high');
  assert.deepEqual(stored[PENDING_KEY], queued);

  // The connection page still sees an older connection to re-save, so it
  // prompts for a token into the vault instead of offering a blank setup.
  const metadata = await audit.getConnectionMetadata();
  assert.equal(metadata.legacy, true);
  assert.equal(metadata.origin, ORIGIN);
  assert.equal(metadata.state, 'needs_resave');
  assert.equal(await audit.removeLegacyToken(), false, 'second start-up is a no-op');
});

test('queued audits for a legacy profile report re-saving, not unlocking', async () => {
  const { local } = install({ connection: legacyRecord() });
  await audit.removeLegacyToken();
  assert.deepEqual(await audit.flushPending({ automatic: true }), { delivered: 0, pending: 1 });
  assert.match(local.dump()[STATUS_KEY].message, /Save the Index Monitor connection again/);
});

test('changing an upload setting on a legacy profile is refused', async () => {
  install({ connection: legacyRecord() });
  await assert.rejects(audit.setUploadEnabled('sc-domain:example.com', true), /Connect Index Monitor/);
});

test('vaulted profiles are locked without a session key and unlocked with one', async () => {
  const vaulted = { version: 2, origin: ORIGIN, queueMode: 'spare', verifiedAt: '2026-09-01T00:00:00.000Z', vault: { algorithm: 'AES-GCM' } };
  install({ connection: vaulted });
  assert.equal((await audit.getConnectionMetadata()).state, 'locked');
  install({ connection: vaulted, session: { portalDiscoveryAuditVaultKey: { origin: ORIGIN, jwk: { kty: 'oct' } } } });
  assert.equal((await audit.getConnectionMetadata()).state, 'unlocked');
  assert.equal(popup.view('unlocked').controls, true);
  install({ connection: undefined });
  assert.equal(await audit.getConnectionMetadata(), null);
});

test('a failed toggle change restores the stored state and shows the error', async () => {
  const toggle = { checked: true, disabled: false }; // user just flipped it on
  const hint = { textContent: 'Off by default until you choose…' };
  const saved = await popup.applyToggleChange(toggle, hint, false, async () => {
    throw new Error('Connect Index Monitor before changing upload settings.');
  });
  assert.equal(saved, false);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);
  assert.equal(hint.textContent, 'Connect Index Monitor before changing upload settings.');
});

test('a successful toggle change keeps the new state', async () => {
  const toggle = { checked: true, disabled: false };
  const hint = { textContent: '' };
  let sent;
  assert.equal(await popup.applyToggleChange(toggle, hint, false, async enabled => { sent = enabled; }), true);
  assert.equal(sent, true);
  assert.equal(toggle.checked, true);
});
