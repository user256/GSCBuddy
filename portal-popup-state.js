/* global self */

// Popup presentation of the Portal connection. The popup never decides for
// itself whether a connection is unlocked: `state` comes from the service
// worker's getConnectionMetadata(), the same definition uploads use.
(function exposePortalPopupState(root, factory) {
  const api = factory();
  if (root) root.GscBuddyPortalPopup = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self === 'object' ? self : null, () => {
  const VIEWS = {
    unlocked: {
      controls: true,
      saved: true,
      footer: 'Manage Index Monitor',
      label: '',
    },
    locked: {
      controls: false,
      saved: true,
      prompt: 'Unlock your saved connection before uploads can resume.',
      button: 'Unlock Index Monitor',
      footer: 'Unlock Index Monitor',
      label: 'Index Monitor: connection is locked. Unlock it to resume uploads.',
    },
    needs_resave: {
      controls: false,
      saved: true,
      prompt: 'Your saved connection predates the encrypted vault. Save it again with a token and vault passphrase before uploads can resume.',
      button: 'Re-save Index Monitor',
      footer: 'Re-save Index Monitor',
      label: 'Index Monitor: connection needs re-saving into the encrypted vault. Queued uploads are kept.',
    },
    none: {
      controls: false,
      saved: false,
      prompt: 'Set up a dedicated connection now; after that, choose exactly which Search Console properties may upload.',
      button: 'Set up Index Monitor',
      footer: 'Set up Index Monitor (optional)',
      label: '',
    },
  };

  function view(state) {
    return VIEWS[state] || VIEWS.none;
  }

  // Apply one checkbox flip through `send`. On failure, put the checkbox back
  // to the stored setting and show the error, rather than leaving a flipped
  // control that does not match what uploads will actually do.
  async function applyToggleChange(toggle, hint, stored, send) {
    toggle.disabled = true;
    try {
      await send(toggle.checked);
      return true;
    } catch (error) {
      toggle.checked = Boolean(stored);
      hint.textContent = error?.message || 'Portal setting could not be updated.';
      return false;
    } finally {
      toggle.disabled = false;
    }
  }

  return { applyToggleChange, view };
});
