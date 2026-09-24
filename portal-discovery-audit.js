/* global chrome */

// Runs only in the MV3 service worker. Do not import this from a content
// script: the API token must never enter a Search Console document context.
const PortalDiscoveryAudit = (() => {
  const CONNECTION_KEY = 'portalDiscoveryAuditConnection';
  const VAULT_SESSION_KEY = 'portalDiscoveryAuditVaultKey';
  const PENDING_KEY = 'portalDiscoveryAuditPendingBatches';
  const STATUS_KEY = 'portalDiscoveryAuditStatus';
  const PROPERTY_PREFERENCES_KEY = 'portalDiscoveryAuditPropertyPreferences';
  const KNOWN_PROPERTIES_KEY = 'portalDiscoveryAuditKnownProperties';
  // One Web Lock name for every read-modify-write of PENDING_KEY. The service
  // worker and the options page each load this module; Web Locks are shared
  // across same-origin extension contexts, so both serialise on this name.
  const PENDING_LOCK = 'gsc-buddy:portal-pending-queue';
  const MAX_PENDING_BATCHES = 100;
  const MAX_ROWS = 100;
  const PROPERTY_CACHE_MS = 5 * 60 * 1000;
  let portalPropertyCache = null;

  function bytesToBase64(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  function base64ToBytes(value) {
    try {
      const binary = atob(String(value || ''));
      return Uint8Array.from(binary, char => char.charCodeAt(0));
    } catch (_) {
      throw new Error('The saved Portal vault is invalid. Save the connection again with a new token.');
    }
  }

  function connectionMetadata(value) {
    if (!value || typeof value !== 'object') return null;
    try {
      const origin = normaliseOrigin(value.origin);
      const queueMode = value.queueMode === 'high' ? 'high' : 'spare';
      const verifiedAt = typeof value.verifiedAt === 'string' ? value.verifiedAt : '';
      const vaulted = value.version === 2 && value.vault && typeof value.vault === 'object';
      // A pre-vault record whose plaintext token was removed at start-up stays
      // recognisable, so its origin, queue and choices are not orphaned.
      const legacy = (typeof value.token === 'string' && value.token.trim() !== '') || value.legacyTokenRemoved === true;
      if (!vaulted && !legacy) return null;
      return { origin, queueMode, verified: verifiedAt !== '', verifiedAt, vaulted, legacy };
    } catch (_) {
      return null;
    }
  }

  async function getConnectionMetadata() {
    const stored = await chrome.storage.local.get([CONNECTION_KEY]);
    const metadata = connectionMetadata(stored[CONNECTION_KEY]);
    if (!metadata) return null;
    // `state` is the single definition of "unlocked" shared with the popup
    // (via the background message), so the two can never disagree.
    if (!metadata.vaulted || !metadata.verified) return { ...metadata, locked: true, state: 'needs_resave' };
    const session = await chrome.storage.session.get([VAULT_SESSION_KEY]);
    const key = session[VAULT_SESSION_KEY];
    const locked = !key || key.origin !== metadata.origin || !key.jwk;
    return { ...metadata, locked, state: locked ? 'locked' : 'unlocked' };
  }

  // Pre-vault records held the bearer token in plaintext and are never used.
  // Delete that token at start-up; keep the origin and settings (and the
  // separately stored queue and choices) so the connection page can ask for
  // a token into the vault.
  async function removeLegacyToken() {
    const stored = await chrome.storage.local.get([CONNECTION_KEY]);
    const value = stored[CONNECTION_KEY];
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, 'token')) return false;
    const { token: _removed, ...rest } = value;
    const vaulted = rest.version === 2 && rest.vault && typeof rest.vault === 'object';
    await chrome.storage.local.set({ [CONNECTION_KEY]: vaulted ? rest : { ...rest, legacyTokenRemoved: true } });
    return true;
  }

  async function importSessionKey(origin) {
    const session = await chrome.storage.session.get([VAULT_SESSION_KEY]);
    const saved = session[VAULT_SESSION_KEY];
    if (!saved || saved.origin !== origin || !saved.jwk) return null;
    try {
      return await crypto.subtle.importKey('jwk', saved.jwk, { name: 'AES-GCM' }, false, ['decrypt']);
    } catch (_) {
      await chrome.storage.session.remove([VAULT_SESSION_KEY]);
      return null;
    }
  }

  async function deriveVaultKey(passphrase, salt, usages) {
    const value = String(passphrase || '');
    if (value.length < 12) throw new Error('Use a vault passphrase with at least 12 characters.');
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(value), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, material, { name: 'AES-GCM', length: 256 }, true, usages);
  }

  async function encryptToken(token, passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveVaultKey(passphrase, salt, ['encrypt', 'decrypt']);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
    const jwk = await crypto.subtle.exportKey('jwk', key);
    return {
      vault: {
        algorithm: 'AES-GCM',
        kdf: 'PBKDF2-SHA-256',
        iterations: 600000,
        salt: bytesToBase64(salt),
        iv: bytesToBase64(iv),
        ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
      },
      jwk,
    };
  }

  async function decryptToken(value, key) {
    const vault = value?.vault;
    if (!vault || vault.algorithm !== 'AES-GCM' || vault.kdf !== 'PBKDF2-SHA-256' || vault.iterations !== 600000) {
      throw new Error('The saved Portal vault uses an unsupported format. Save the connection again with a new token.');
    }
    try {
      const token = new TextDecoder().decode(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(vault.iv) }, key, base64ToBytes(vault.ciphertext),
      )).trim();
      if (!token) throw new Error('empty token');
      return token;
    } catch (_) {
      throw new Error('Incorrect vault passphrase or damaged saved connection.');
    }
  }

  function normaliseOrigin(value) {
    let parsed;
    try {
      parsed = new URL(String(value || '').trim());
    } catch (_) {
      throw new Error('Enter a valid HTTPS Portal origin.');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
        (parsed.pathname !== '/' && parsed.pathname !== '')) {
      throw new Error('Portal origin must be an HTTPS origin without a path or credentials.');
    }
    return parsed.origin;
  }

  function permissionFor(origin) {
    return `${origin}/*`;
  }

  function makeIdempotencyKey() {
    const id = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return `gsc-buddy:${id}`;
  }

  async function getConnection() {
    const stored = await chrome.storage.local.get([CONNECTION_KEY]);
    const value = stored[CONNECTION_KEY];
    const metadata = connectionMetadata(value);
    if (!metadata?.vaulted) return null;
    const key = await importSessionKey(metadata.origin);
    if (!key) return null;
    try {
      const token = await decryptToken(value, key);
      return { ...metadata, token };
    } catch (_) {
      await chrome.storage.session.remove([VAULT_SESSION_KEY]);
      return null;
    }
  }

  async function unlockConnection(passphrase) {
    const stored = await chrome.storage.local.get([CONNECTION_KEY]);
    const metadata = connectionMetadata(stored[CONNECTION_KEY]);
    if (!metadata) throw new Error('No saved Index Monitor connection to unlock.');
    if (!metadata.vaulted) throw new Error('This older connection must be saved again with a new token and vault passphrase.');
    const salt = base64ToBytes(stored[CONNECTION_KEY].vault.salt);
    const key = await deriveVaultKey(passphrase, salt, ['decrypt']);
    const token = await decryptToken(stored[CONNECTION_KEY], key);
    const jwk = await crypto.subtle.exportKey('jwk', key);
    await chrome.storage.session.set({ [VAULT_SESSION_KEY]: { origin: metadata.origin, jwk } });
    await writeStatus({ state: 'unlocked', message: 'Portal connection unlocked for this Chrome session.' });
    await flushPending();
    return { ...metadata, token };
  }

  function normalisePreferences(value) {
    if (value && typeof value === 'object' && value.byOrigin && typeof value.byOrigin === 'object') {
      return { byOrigin: value.byOrigin, legacy: {} };
    }
    const legacy = {};
    if (value && typeof value === 'object') {
      Object.entries(value).forEach(([resourceId, enabled]) => {
        if (typeof enabled === 'boolean') legacy[resourceId] = enabled;
      });
    }
    return { byOrigin: {}, legacy };
  }

  async function preferenceScope(connection, { migrateLegacy = false } = {}) {
    if (!connection?.origin) return {};
    const stored = await chrome.storage.local.get([PROPERTY_PREFERENCES_KEY]);
    const preferences = normalisePreferences(stored[PROPERTY_PREFERENCES_KEY]);
    let scope = preferences.byOrigin[connection.origin];
    if (!scope && Object.keys(preferences.legacy).length > 0) {
      scope = preferences.legacy;
      if (migrateLegacy) {
        preferences.byOrigin[connection.origin] = scope;
        await chrome.storage.local.set({ [PROPERTY_PREFERENCES_KEY]: { version: 1, byOrigin: preferences.byOrigin } });
      }
    }
    return scope && typeof scope === 'object' ? scope : {};
  }

  // Never call a lock-taking function from inside `task`: the lock is not
  // re-entrant, so that would deadlock. Do not hold it across a network fetch.
  function withPendingLock(task) {
    return navigator.locks.request(PENDING_LOCK, task);
  }

  async function readPending() {
    const stored = await chrome.storage.local.get([PENDING_KEY]);
    return Array.isArray(stored[PENDING_KEY]) ? stored[PENDING_KEY] : [];
  }

  function bindLegacyPending(origin) {
    if (!origin) return Promise.resolve();
    return withPendingLock(async () => {
      const pending = await readPending();
      let changed = false;
      pending.forEach(batch => {
        if (batch && !batch.origin) {
          batch.origin = origin;
          changed = true;
        }
      });
      if (changed) await chrome.storage.local.set({ [PENDING_KEY]: pending });
    });
  }

  // Remove one acknowledged batch from a fresh read. Writing back a copy held
  // across the POST would drop batches enqueued (or resurrect batches deleted)
  // by another context meanwhile.
  function removeDelivered(idempotencyKey) {
    return withPendingLock(async () => {
      const pending = await readPending();
      const remaining = pending.filter(batch => batch?.idempotencyKey !== idempotencyKey);
      if (remaining.length !== pending.length) await chrome.storage.local.set({ [PENDING_KEY]: remaining });
      return remaining.length;
    });
  }

  async function writeStatus(status) {
    // Never include a bearer token or request payload in user-visible state.
    await chrome.storage.local.set({
      [STATUS_KEY]: {
        at: new Date().toISOString(),
        pending: Number(status.pending || 0),
        state: String(status.state || 'idle'),
        message: String(status.message || ''),
      },
    });
  }

  async function request(origin, token, path, options = {}) {
    const response = await fetch(`${origin}${path}`, {
      method: options.method || 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
      body: options.body,
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      // Keep the message generic; a proxied error page must never be stored as
      // status or mistaken for a successful API response.
    }
    if (!response.ok || !payload || payload.error === true) {
      const message = payload && typeof payload.message === 'string'
        ? payload.message
        : `Portal request failed (${response.status || 'network error'}).`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return payload.data;
  }

  async function testConnection(originValue, tokenValue) {
    const origin = normaliseOrigin(originValue);
    const token = String(tokenValue || '').trim();
    if (!token) throw new Error('Enter an Index Monitor API token.');
    const hasPermission = await chrome.permissions.contains({ origins: [permissionFor(origin)] });
    if (!hasPermission) throw new Error('Allow this exact Portal origin before testing the connection.');
    const data = await request(origin, token, '/api/v1/index-monitor/properties');
    return { origin, propertyCount: Number(data.total || 0) };
  }

  async function saveConnection({ origin: originValue, token: tokenValue, passphrase, queueMode = 'spare' }) {
    const origin = normaliseOrigin(originValue);
    const token = String(tokenValue || '').trim();
    if (!token) throw new Error('Enter an Index Monitor API token.');
    if (String(passphrase || '').length < 12) throw new Error('Use a vault passphrase with at least 12 characters.');
    const originPermission = permissionFor(origin);
    const granted = await chrome.permissions.request({ origins: [originPermission] });
    if (!granted) throw new Error('GSC Buddy needs permission for that exact Portal origin.');

    const checked = await testConnection(origin, token);
    const previous = await getConnectionMetadata();
    // Never let legacy local data lose its Portal ownership during a profile
    // switch. Batches and explicit choices must not cross to another account.
    if (previous) {
      await bindLegacyPending(previous.origin);
      await preferenceScope(previous, { migrateLegacy: true });
    }
    const encrypted = await encryptToken(token, passphrase);
    await chrome.storage.local.set({
      [CONNECTION_KEY]: {
        version: 2,
        origin,
        queueMode: queueMode === 'high' ? 'high' : 'spare',
        // The popup may show upload controls only after this exact token and
        // origin have passed the Portal connection test.
        verifiedAt: new Date().toISOString(),
        vault: encrypted.vault,
      },
    });
    await chrome.storage.session.set({ [VAULT_SESSION_KEY]: { origin, jwk: encrypted.jwk } });
    portalPropertyCache = null;
    if (previous && previous.origin !== origin) {
      await chrome.permissions.remove({ origins: [permissionFor(previous.origin)] });
    }
    await writeStatus({ state: 'connected', message: 'Portal connection verified.' });
    await flushPending();
    return checked;
  }

  async function portalProperties(connection) {
    const now = Date.now();
    if (!portalPropertyCache || portalPropertyCache.origin !== connection.origin || now - portalPropertyCache.at > PROPERTY_CACHE_MS) {
      const data = await request(connection.origin, connection.token, '/api/v1/index-monitor/properties');
      portalPropertyCache = { at: now, origin: connection.origin, properties: Array.isArray(data.properties) ? data.properties : [] };
    }
    return portalPropertyCache.properties;
  }

  async function rememberProperty(resourceId) {
    if (!resourceId) return;
    const stored = await chrome.storage.local.get([KNOWN_PROPERTIES_KEY]);
    const known = Array.isArray(stored[KNOWN_PROPERTIES_KEY]) ? stored[KNOWN_PROPERTIES_KEY] : [];
    if (!known.includes(resourceId)) {
      known.push(resourceId);
      await chrome.storage.local.set({ [KNOWN_PROPERTIES_KEY]: known.slice(-200) });
    }
  }

  async function uploadSetting(resourceId) {
    const connection = await getConnection();
    const preferences = await preferenceScope(connection);
    if (typeof preferences[resourceId] === 'boolean') {
      return { enabled: preferences[resourceId], source: 'choice' };
    }
    if (!connection || !connection.verified) return { enabled: false, source: 'not_connected' };
    try {
      const properties = await portalProperties(connection);
      const authorised = properties.some(property => property?.site_url === resourceId && property.is_authorized === true);
      return { enabled: authorised, source: authorised ? 'authorised_default' : 'unconfigured_default' };
    } catch (_) {
      // Do not opt somebody in after a failed lookup. They can explicitly opt in.
      return { enabled: false, source: 'unavailable_default' };
    }
  }

  async function setUploadEnabled(resourceId, enabled) {
    if (!resourceId) throw new Error('Open a Search Console property before changing its upload setting.');
    const connection = await getConnection();
    if (!connection) throw new Error('Connect Index Monitor before changing upload settings.');
    await rememberProperty(resourceId);
    const preferences = await preferenceScope(connection, { migrateLegacy: true });
    preferences[resourceId] = Boolean(enabled);
    const stored = await chrome.storage.local.get([PROPERTY_PREFERENCES_KEY]);
    const allPreferences = normalisePreferences(stored[PROPERTY_PREFERENCES_KEY]);
    allPreferences.byOrigin[connection.origin] = preferences;
    await chrome.storage.local.set({ [PROPERTY_PREFERENCES_KEY]: { version: 1, byOrigin: allPreferences.byOrigin } });
    // This is a local preference. Do not make a checkbox wait on an optional
    // Portal-property lookup: a slow/offline portal must not leave the control
    // disabled or prevent an operator withdrawing consent.
    return { enabled: Boolean(enabled), source: 'choice', verified: connection.verified };
  }

  async function listUploadProperties() {
    const stored = await chrome.storage.local.get([KNOWN_PROPERTIES_KEY]);
    const known = Array.isArray(stored[KNOWN_PROPERTIES_KEY]) ? stored[KNOWN_PROPERTIES_KEY] : [];
    const connection = await getConnection();
    const preferences = await preferenceScope(connection);
    let portal = [];
    if (connection?.verified) {
      try { portal = await portalProperties(connection); } catch (_) { /* render local settings anyway */ }
    }
    const ids = [...new Set([...known, ...portal.map(property => property?.site_url).filter(Boolean)])].sort();
    return Promise.all(ids.map(async resourceId => {
      const setting = await uploadSetting(resourceId);
      return { resourceId, enabled: setting.enabled, explicit: typeof preferences[resourceId] === 'boolean', authorised: portal.some(property => property?.site_url === resourceId && property.is_authorized === true) };
    }));
  }

  async function clearConnection() {
    const metadata = await getConnectionMetadata();
    if (metadata) {
      await bindLegacyPending(metadata.origin);
      await preferenceScope(metadata, { migrateLegacy: true });
    }
    await chrome.storage.local.remove([CONNECTION_KEY]);
    await chrome.storage.session.remove([VAULT_SESSION_KEY]);
    if (metadata) await chrome.permissions.remove({ origins: [permissionFor(metadata.origin)] });
    await writeStatus({ state: 'disconnected', message: 'Portal connection removed.' });
  }

  async function clearPending() {
    const pending = await withPendingLock(async () => {
      const current = await readPending();
      await chrome.storage.local.remove([PENDING_KEY]);
      return current;
    });
    await writeStatus({ pending: 0, state: 'cleared', message: pending.length ? 'Pending Portal uploads deleted from this browser.' : 'No Portal uploads were pending.' });
    return { deleted: pending.length };
  }

  async function enqueuePageIndexingRows(resourceId, rows) {
    const connection = await getConnection();
    if (!resourceId || !Array.isArray(rows) || rows.length === 0 || !connection?.verified) return;
    await rememberProperty(resourceId);
    const setting = await uploadSetting(resourceId);
    if (!setting.enabled) {
      await writeStatus({ state: 'disabled', message: `Index Monitor upload is off for ${resourceId}. CSV/JSON export remains available.` });
      return;
    }
    if (!connection) return;

    // Portal accepts an owner-scoped audit-only inbox entry when the exact GSC
    // property has not been connected there yet. Do not preflight /properties:
    // Portal still needs an explicit Google OAuth connection before inspection.
    const capturedAt = new Date().toISOString();
    const queued = await withPendingLock(async () => {
      const pending = await readPending();
      for (let offset = 0; offset < rows.length; offset += MAX_ROWS) {
        if (pending.length >= MAX_PENDING_BATCHES) {
          await chrome.storage.local.set({ [PENDING_KEY]: pending });
          await writeStatus({ pending: pending.length, state: 'paused', message: 'Portal retry queue is full; CSV/JSON export remains available.' });
          return false;
        }
        const chunk = rows.slice(offset, offset + MAX_ROWS)
          .filter(row => row && typeof row.url === 'string' && row.url.trim() !== '')
          .map(row => ({
            url: row.url.trim(),
            report_category: String(row.pageHeading || 'Page Indexing report').trim().slice(0, 256),
            reported_last_crawled: row.lastCrawled == null ? null : String(row.lastCrawled).trim().slice(0, 128),
          }));
        if (chunk.length === 0) continue;
        pending.push({
          origin: connection.origin,
          idempotencyKey: makeIdempotencyKey(),
          body: {
            source: 'gsc_page_indexing',
            property_resource_id: resourceId,
            queue_mode: connection.queueMode,
            captured_at: capturedAt,
            extension_version: chrome.runtime.getManifest().version,
            rows: chunk,
          },
        });
      }
      await chrome.storage.local.set({ [PENDING_KEY]: pending });
      return true;
    });
    // Flush only after releasing the lock; flushPending takes it itself.
    if (queued) await flushPending();
  }

  async function flushPending({ automatic = false } = {}) {
    const connection = await getConnection();
    const stored = await chrome.storage.local.get([PENDING_KEY, STATUS_KEY]);
    const pending = Array.isArray(stored[PENDING_KEY]) ? stored[PENDING_KEY] : [];
    if (automatic && stored[STATUS_KEY]?.state === 'auth_required') {
      return { delivered: 0, pending: pending.length };
    }
    if (!connection) {
      const metadata = await getConnectionMetadata();
      const message = !metadata
        ? 'Connect Index Monitor to upload queued audits.'
        : metadata.state === 'needs_resave'
          ? 'Save the Index Monitor connection again with a token and vault passphrase to upload queued audits.'
          : 'Unlock the saved Index Monitor connection to upload queued audits.';
      await writeStatus({ pending: pending.length, state: metadata ? 'locked' : 'disconnected', message });
      return { delivered: 0, pending: pending.length };
    }

    await bindLegacyPending(connection.origin);

    let delivered = 0;
    let retained = 0;
    while (true) {
      // Re-read every pass: other contexts may enqueue or delete meanwhile.
      // Reading needs no lock; only writes back to PENDING_KEY do.
      const pending = await readPending();
      const batch = pending.find(item => item?.origin === connection.origin);
      if (!batch) {
        retained = pending.length;
        break;
      }
      try {
        const accepted = await request(connection.origin, connection.token, '/api/v1/index-monitor/discovery-audits', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': batch.idempotencyKey,
          },
          body: JSON.stringify(batch.body),
        });
        if (accepted && accepted.ingress_state === 'audit_inbox') {
          await writeStatus({ pending: pending.length, state: 'inbox', message: 'Discovery evidence saved in Portal. Connect the property there to start its one-off audit.' });
        }
      } catch (error) {
        // The failed batch was never removed, so it stays first for the retry.
        const authRequired = error && (error.status === 401 || error.status === 403);
        const message = authRequired
          ? 'Portal token was rejected or expired. Update the connection to retry.'
          : (error && error.message) || 'Portal upload will retry later.';
        const remaining = (await readPending()).length;
        await writeStatus({ pending: remaining, state: authRequired ? 'auth_required' : 'retrying', message });
        return { delivered, pending: remaining };
      }
      delivered += 1;
      // Persist after every acknowledgement. If Chrome reaps the service
      // worker during the next fetch, the remaining first key is unchanged.
      await removeDelivered(batch.idempotencyKey);
    }
    const message = retained
      ? `${retained} upload batch${retained === 1 ? '' : 'es'} retained for a different Portal connection.`
      : (delivered ? 'Discovery audits uploaded.' : 'No audit uploads pending.');
    await writeStatus({ pending: retained, state: retained ? 'retained' : 'delivered', message });
    return { delivered, pending: retained };
  }

  return { clearConnection, clearPending, enqueuePageIndexingRows, flushPending, getConnection, getConnectionMetadata, listUploadProperties, removeLegacyToken, saveConnection, setUploadEnabled, testConnection, unlockConnection, uploadSetting };
})();

// Node test harness only; the service worker and options page use the global.
if (typeof module === 'object' && module.exports) module.exports = PortalDiscoveryAudit;
