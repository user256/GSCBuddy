/* global chrome, PortalDiscoveryAudit */

document.addEventListener('DOMContentLoaded', async () => {
  const origin = document.getElementById('origin');
  const token = document.getElementById('token');
  const vaultPassphrase = document.getElementById('vaultPassphrase');
  const queueMode = document.getElementById('queueMode');
  const status = document.getElementById('status');
  const save = document.getElementById('save');
  const unlock = document.getElementById('unlock');
  const portalTokensLink = document.getElementById('portalTokensLink');
  const propertySettings = document.getElementById('propertySettings');

  async function renderPropertySettings() {
    const properties = await PortalDiscoveryAudit.listUploadProperties();
    if (properties.length === 0) {
      propertySettings.textContent = 'Open a Page Indexing report to add its Search Console property here.';
      return;
    }
    propertySettings.replaceChildren();
    GscBuddyPropertyGroups.group(properties).forEach(group => {
      const section = document.createElement('section');
      section.className = 'property-group';
      const heading = document.createElement('h3');
      heading.textContent = group.host;
      const note = document.createElement('p');
      note.className = 'hint property-group-note';
      const recommended = group.properties.find(property => property.resourceId === group.recommendedId);
      note.textContent = recommended?.authorised
        ? `Recommended: ${recommended.resourceId} is already connected in Index Monitor.`
        : `Recommended: ${recommended?.resourceId || 'none'} is the broadest available scope for this site.`;
      section.append(heading, note);

      group.properties.forEach(property => {
        const row = document.createElement('label');
        row.className = 'property-setting'
          + (property.resourceId === group.recommendedId ? ' recommended' : '')
          + (property.info.kind === 'path' ? ' path-scope' : '');
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = property.enabled;
        const copy = document.createElement('span');
        const name = document.createElement('code');
        name.textContent = property.resourceId;
        if (property.resourceId === group.recommendedId) {
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = 'Recommended';
          copy.append(name, badge);
        } else {
          copy.append(name);
        }
        if (property.authorised) {
          const detail = document.createElement('span');
          detail.className = 'hint';
          detail.textContent = ' Connected in Index Monitor.';
          copy.append(detail);
        }
        toggle.addEventListener('change', async () => {
          const groupToggles = Array.from(section.querySelectorAll('input[type="checkbox"]'));
          const disableGroup = property.resourceId === group.recommendedId && !toggle.checked;
          (disableGroup ? groupToggles : [toggle]).forEach(control => { control.disabled = true; });
          try {
            if (disableGroup) {
              // The parent represents the whole site scope. Turning it off is
              // an explicit withdrawal for every child, including properties
              // that were previously enabled by Portal authorisation.
              // Each preference update reads then writes the same scoped map,
              // so preserve every false value by applying them serially.
              for (const candidate of group.properties) {
                await PortalDiscoveryAudit.setUploadEnabled(candidate.resourceId, false);
              }
              await renderPropertySettings();
              return;
            }

            const saved = await PortalDiscoveryAudit.setUploadEnabled(property.resourceId, toggle.checked);
            if (!saved.verified) status.textContent = 'Choice saved locally. Use “Allow, test and save” before captures can upload.';
          }
          catch (error) { toggle.checked = !toggle.checked; status.textContent = error?.message || 'Could not update upload preference.'; }
          finally { (disableGroup ? groupToggles : [toggle]).forEach(control => { control.disabled = false; }); }
        });
        row.append(toggle, copy);
        section.append(row);
      });
      propertySettings.append(section);
    });
  }

  function refreshPortalTokensLink() {
    try {
      const parsed = new URL(origin.value.trim());
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
          (parsed.pathname !== '/' && parsed.pathname !== '')) throw new Error('invalid origin');
      portalTokensLink.href = `${parsed.origin}/account/index-monitor/api-tokens.php`;
      portalTokensLink.hidden = false;
    } catch (_) {
      portalTokensLink.hidden = true;
      portalTokensLink.removeAttribute('href');
    }
  }

  const existing = await PortalDiscoveryAudit.getConnectionMetadata();
  if (existing) {
    origin.value = existing.origin;
    queueMode.value = existing.queueMode;
    token.placeholder = existing.legacy
      ? 'Paste a new token to replace the older saved connection'
      : 'Paste a new token to rotate it';
    if (existing.locked && existing.vaulted) {
      unlock.hidden = false;
      vaultPassphrase.placeholder = 'Enter the passphrase used when saving this connection';
      status.textContent = 'This connection is locked. Enter its vault passphrase and choose “Unlock saved connection” before uploads can resume.';
    } else if (existing.legacy) {
      status.textContent = 'This older connection kept its token unencrypted, so that token is no longer used or kept. Paste a dedicated token, choose a vault passphrase and save before it can upload.';
    }
  }
  await renderPropertySettings();
  refreshPortalTokensLink();
  origin.addEventListener('input', refreshPortalTokensLink);
  const savedStatus = await chrome.storage.local.get(['portalDiscoveryAuditStatus']);
  if (savedStatus.portalDiscoveryAuditStatus?.message && !existing?.locked) status.textContent = savedStatus.portalDiscoveryAuditStatus.message;

  save.addEventListener('click', async () => {
    save.disabled = true;
    status.textContent = 'Requesting permission and testing Portal…';
    try {
      const result = await PortalDiscoveryAudit.saveConnection({
        origin: origin.value,
        token: token.value,
        passphrase: vaultPassphrase.value,
        queueMode: queueMode.value,
      });
      token.value = '';
      vaultPassphrase.value = '';
      unlock.hidden = true;
      status.textContent = `Connected. Portal returned ${result.propertyCount} available Search Console propert${result.propertyCount === 1 ? 'y' : 'ies'}.`;
      await renderPropertySettings();
    } catch (error) {
      status.textContent = error?.message || 'Could not connect to Portal.';
    } finally {
      save.disabled = false;
    }
  });

  unlock.addEventListener('click', async () => {
    unlock.disabled = true;
    status.textContent = 'Unlocking the saved connection…';
    try {
      const connection = await PortalDiscoveryAudit.unlockConnection(vaultPassphrase.value);
      vaultPassphrase.value = '';
      unlock.hidden = true;
      status.textContent = `Connection unlocked for ${connection.origin}. Pending uploads can now resume.`;
      await renderPropertySettings();
    } catch (error) {
      status.textContent = error?.message || 'Could not unlock the saved connection.';
    } finally {
      unlock.disabled = false;
    }
  });

  document.getElementById('disconnect').addEventListener('click', async () => {
    await PortalDiscoveryAudit.clearConnection();
    token.value = '';
    vaultPassphrase.value = '';
    unlock.hidden = true;
    status.textContent = 'Disconnected. Pending data remains local and will not upload until a new connection is saved.';
    await renderPropertySettings();
  });

  document.getElementById('deletePending').addEventListener('click', async () => {
    if (!confirm('Delete all undelivered Index Monitor uploads from this browser? This cannot be undone.')) return;
    const response = await chrome.runtime.sendMessage({ action: 'clearPortalDiscoveryAuditPending' });
    status.textContent = response?.success
      ? `${response.result.deleted} pending upload batch${response.result.deleted === 1 ? '' : 'es'} deleted.`
      : (response?.error || 'Could not delete pending uploads.');
  });
});
