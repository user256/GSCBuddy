// popup.js

document.addEventListener('DOMContentLoaded', async () => {

  // Ask the service worker: it owns the one definition of "unlocked". A
  // pre-vault plaintext-token profile is 'needs_resave', never connected.
  function portalConnectionState() {
    return new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'getPortalDiscoveryAuditConnectionState' }, response => {
        resolve(!chrome.runtime.lastError && response?.success ? response.result.state : 'none');
      });
    });
  }

  // Connecting an optional Portal does not read Search Console data, so this
  // remains available from the permanent top-right control before the user
  // acknowledges the separate Search Console data-use notice.
  document.querySelectorAll('[data-open-portal-connection]').forEach(button => {
    button.addEventListener('click', () => chrome.runtime.openOptionsPage());
  });

  // Search Console data must not be read until the user has made this
  // first-use acknowledgement. Keeping this in extension storage also lets
  // the background worker enforce the same gate for every run it starts.
  async function requireDataUseConsent() {
    const { dataUseConsent } = await chrome.storage.local.get(['dataUseConsent']);
    if (dataUseConsent?.version === 1 && dataUseConsent.acknowledgedAt) return false;

    const consent = document.getElementById('dataUseConsent');
    const checkbox = document.getElementById('dataUseConsentCheck');
    const accept = document.getElementById('acceptDataUseConsent');
    const error = document.getElementById('dataUseConsentError');
    consent.hidden = false;
    document.querySelectorAll('.page').forEach(page => page.classList.remove('active'));
    document.querySelector('.step-dots').hidden = true;

    checkbox.addEventListener('change', () => {
      accept.disabled = !checkbox.checked;
      error.textContent = '';
    });
    accept.addEventListener('click', async () => {
      if (!checkbox.checked) return;
      accept.disabled = true;
      try {
        await chrome.storage.local.set({
          dataUseConsent: { version: 1, acknowledgedAt: new Date().toISOString() }
        });
        window.location.reload();
      } catch (err) {
        console.error('Could not save data-use acknowledgement:', err);
        error.textContent = 'Could not save your acknowledgement. Please try again.';
        accept.disabled = false;
      }
    });
    return true;
  }

  if (await requireDataUseConsent()) return;

  // ── Page routing ────────────────────────────────────────────────────────────
  function showPage(n) {
    document.querySelectorAll('.page').forEach((p, i) => p.classList.toggle('active', i + 1 === n));
    document.querySelectorAll('.dot').forEach((d, i) => {
      d.classList.remove('active', 'done');
      if (i + 1 < n) d.classList.add('done');
      else if (i + 1 === n) d.classList.add('active');
    });
  }

  function goToStep2(count, mode) {
    document.getElementById('configUrlCount').textContent = (mode === 'grab-data' || mode === 'crawl-stats' || mode === 'sitemaps') ? `${count} propert${count === 1 ? 'y' : 'ies'}` : `${count} URL${count === 1 ? '' : 's'}`;
    document.getElementById('page2Sub').textContent = mode === 'index'
      ? `${count} URL${count === 1 ? '' : 's'} queued for indexing requests.`
      : mode === 'removal'
      ? `${count} URL${count === 1 ? '' : 's'} queued for removal.`
      : mode === 'sitemaps'
      ? `${count} propert${count === 1 ? 'y' : 'ies'} ready to extract sitemaps.`
      : mode === 'grab-data'
      ? `${count} propert${count === 1 ? 'y' : 'ies'} ready to grab counts.`
      : mode === 'crawl-stats'
      ? `${count} propert${count === 1 ? 'y' : 'ies'} ready for crawl stats.`
      : `${count} URL${count === 1 ? '' : 's'} ready to scan.`;
    document.getElementById('navigate').textContent = mode === 'index'
      ? 'Start requesting →'
      : mode === 'removal'
      ? 'Start removal →'
      : mode === 'sitemaps'
      ? 'Extract sitemaps →'
      : mode === 'grab-data'
      ? 'Start grabbing →'
      : mode === 'crawl-stats'
      ? 'Start stats extract →'
      : 'Start extracting →';
    showPage(2);
  }

  // ── Option row selection ────────────────────────────────────────────────────
  function selectOption(id) {
    document.querySelectorAll('.option').forEach(o => o.classList.toggle('selected', o.id === id));
  }

  document.querySelectorAll('.option').forEach(opt => {
    opt.querySelector('.option-header').addEventListener('click', () => {
      selectOption(opt.id);
      chrome.storage.local.set({ selectedOption: opt.id });
    });
  });

  {
    const { selectedOption } = await chrome.storage.local.get(['selectedOption']);
    if (selectedOption) selectOption(selectedOption);
  }

  // A single page only exposes part of the account's property list, so keep
  // the union of everything seen per Google account (/u/<n>/). Entries unseen
  // for 30 days drop out, so a property you lost access to does not linger.
  const KNOWN_PROPERTY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  async function rememberProperties(uId, fresh) {
    const key = `knownProperties_${uId || '0'}`;
    const stored = (await chrome.storage.local.get([key]))[key] || {};
    const now = Date.now();
    (fresh || []).forEach(p => {
      const id = typeof p === 'string' ? p : p?.resourceId;
      if (id) stored[id] = now;
    });
    for (const [id, seenAt] of Object.entries(stored)) {
      if (now - seenAt > KNOWN_PROPERTY_TTL_MS) delete stored[id];
    }
    await chrome.storage.local.set({ [key]: stored });
    return Object.keys(stored).sort();
  }

  // Runs use what the account shows right now, so a logged-out page still
  // fails loudly and a property you lost access to is not swept into "Extract
  // all". Only an explicit dropdown choice may reach a remembered property,
  // which is the point of remembering them.
  async function runProperties(uId, live) {
    const known = await rememberProperties(uId, live);
    return document.getElementById('propertyDropdown')?.value ? known : live;
  }

  function populateDropdowns(props) {
    const groups = {};
    props.forEach(p => {
      const id = typeof p === 'string' ? p : p.resourceId;
      let domain = id;
      if (id.startsWith('sc-domain:')) domain = id.substring(10);
      else if (id.startsWith('http')) {
        try { domain = new URL(id).hostname; } catch(e){}
      }
      if (!groups[domain]) groups[domain] = [];
      groups[domain].push(id);
    });

    const el = document.getElementById('propertyDropdown');
    if (el) {
      // These values originate in Search Console. Build nodes instead of
      // interpolating them into extension-page HTML.
      const previous = el.value;
      const defaultOption = document.createElement('option');
      defaultOption.value = '';
      defaultOption.textContent = 'All properties (or filter below)';
      el.replaceChildren(defaultOption);
      for (const domain of Object.keys(groups).sort()) {
        const items = groups[domain];
        if (items.length > 1) {
          const group = document.createElement('optgroup');
          group.label = domain;
          const allOption = document.createElement('option');
          allOption.value = `domain:${domain}`;
          allOption.textContent = `[All ${domain} properties]`;
          group.append(allOption);
          items.forEach(id => {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = id;
            group.append(option);
          });
          el.append(group);
        } else {
          const option = document.createElement('option');
          option.value = items[0];
          option.textContent = items[0];
          el.append(option);
        }
      }
      // Called twice on open (remembered list, then the live page), so keep
      // any selection made in between.
      if (previous && [...el.options].some(o => o.value === previous)) el.value = previous;
      el.style.display = 'block';
      if (el.dataset.bound) return;
      el.dataset.bound = '1';
      el.addEventListener('change', (e) => {
        const filterEl = document.getElementById('propertyFilter');
        if (filterEl) filterEl.disabled = !!e.target.value;
        const btnEl = document.getElementById('extractSelectedReports');
        if (btnEl) btnEl.textContent = e.target.value ? 'Extract Selected' : 'Extract all';
        const btnDataEl = document.getElementById('loadPropertiesForData');
        if (btnDataEl) btnDataEl.textContent = e.target.value ? 'Extract Selected' : 'Extract all properties';
      });
    }
  }

  function getFilteredProperties(urls, dropdownVal, textFilterVal) {
    if (dropdownVal) {
      if (dropdownVal.startsWith('domain:')) {
        const domain = dropdownVal.substring(7);
        return urls.filter(u => {
          const id = typeof u === 'string' ? u : u.resourceId;
          if (id.startsWith('sc-domain:')) return id.substring(10) === domain;
          try { return new URL(id).hostname === domain; } catch(e){ return false; }
        });
      }
      return [dropdownVal];
    } else if (textFilterVal) {
      const lower = textFilterVal.toLowerCase();
      return urls.filter(u => {
        const id = typeof u === 'string' ? u : u.resourceId;
        return id.toLowerCase().includes(lower);
      });
    }
    return urls;
  }

  async function discardPreviousCollectionRun() {
    // A browser/extension reload deliberately leaves local storage intact so a
    // genuinely interrupted collection can resume and Portal uploads survive.
    // Choosing a new report collection is an explicit fresh run, however, so
    // it must not inherit another task's cursor or rows.
    await chrome.storage.local.remove([
      'crawledUrls',
      'currentProperty',
      'currentPropertyIndex',
      'currentPropertyReports',
      'currentReportIndex',
      'currentTaskIndex',
      'lastUrlIndex',
      'results',
      'scrapedData',
      'totalUrls',
    ]);
  }

  // ── Restore state on popup open ─────────────────────────────────────────────
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const openUserMatch = activeTab?.url?.match(/\/u\/(\d+)\//);
  const openUserId = openUserMatch ? openUserMatch[1] : ((await chrome.storage.local.get(['gscUserId'])).gscUserId || '0');
  {
    const known = await rememberProperties(openUserId, []);
    if (known.length > 0) populateDropdowns(known);
  }
  if (activeTab?.url) {
    const m = activeTab.url.match(/\/u\/(\d+)\//);
    if (m) await chrome.storage.local.set({ gscUserId: m[1] });

    try {
      const rid = new URL(activeTab.url).searchParams.get('resource_id');
      if (rid) document.getElementById('indexProperty').value = decodeURIComponent(rid);
    } catch (e) {}

    if (activeTab.url.includes('search.google.com')) {
      try {
        chrome.scripting.executeScript(
          { target: { tabId: activeTab.id }, func: collectAllProperties },
          async (results) => {
            const props = await rememberProperties(openUserId, results?.[0]?.result || []);
            if (props.length > 0) populateDropdowns(props);
          }
        );
      } catch (e) {}
    }
  }

  {
    // totalUrls survives a finished (or killed) run, so it cannot mean
    // "running". Ask the service worker, which only knows about a live run.
    const state = await chrome.storage.local.get(['initialUrls', 'totalUrls', 'runMode']);
    const running = await new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'getRunState' }, response => {
        resolve(!chrome.runtime.lastError && Boolean(response?.running));
      });
    });
    const viewLastRun = document.getElementById('viewLastRun');
    if (running) {
      showPage(3);
      refreshProgress();
    } else if ((state.totalUrls || 0) > 0) {
      viewLastRun.hidden = false;
    } else if (state.initialUrls?.length > 0) {
      goToStep2(state.initialUrls.length, state.runMode);
    }
    viewLastRun.addEventListener('click', () => {
      showPage(3);
      refreshProgress();
    });
  }

  setInterval(refreshProgress, 3000);

  function portalMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, response => {
        if (chrome.runtime.lastError || !response?.success) {
          reject(new Error(chrome.runtime.lastError?.message || response?.error || 'Portal setting could not be updated.'));
          return;
        }
        resolve(response.result);
      });
    });
  }

  async function refreshPortalUploadToggle() {
    const toggle = document.getElementById('portalUploadToggle');
    const hint = document.getElementById('portalUploadToggleHint');
    const preference = document.getElementById('portalUploadPreference');
    const setupPrompt = document.getElementById('portalConnectionPrompt');
    const connectionView = GscBuddyPortalPopup.view(await portalConnectionState());
    preference.hidden = !connectionView.controls;
    setupPrompt.hidden = connectionView.controls;
    const setupButton = setupPrompt.querySelector('button');
    const setupCopy = document.getElementById('portalConnectionPromptCopy');
    if (!connectionView.controls) {
      setupCopy.textContent = connectionView.prompt;
      setupButton.textContent = connectionView.button;
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let resourceId = '';
    try { resourceId = new URL(tab?.url || '').searchParams.get('resource_id') || ''; } catch (_) {}
    toggle.disabled = !resourceId;
    if (!resourceId) return;
    const setting = await portalMessage({ action: 'getPortalDiscoveryAuditUploadSetting', resourceId });
    toggle.checked = setting.enabled;
    hint.textContent = setting.source === 'authorised_default'
      ? 'On by default: this property is authorised in Index Monitor. You can turn it off.'
      : setting.enabled
        ? 'On by your choice: samples for this property will be sent to Portal.'
        : 'Off by default until you choose to send this property’s samples to Portal.';
    toggle.onchange = async () => {
      const saved = await GscBuddyPortalPopup.applyToggleChange(toggle, hint, setting.enabled,
        enabled => portalMessage({ action: 'setPortalDiscoveryAuditUploadEnabled', resourceId, enabled }));
      if (saved) await refreshPortalUploadToggle().catch(() => {});
    };
  }
  refreshPortalUploadToggle().catch(() => {});

  document.getElementById('retryPortalUploads').addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'flushPortalDiscoveryAudits' }, response => {
      if (chrome.runtime.lastError || !response?.success) {
        console.error('Portal retry failed:', chrome.runtime.lastError?.message || response?.error);
      }
      refreshProgress();
    });
  });

  // ── Extract Reports (Page Index & Crawl Stats) ─────────────────────────────
  const crawlStatsTask = document.getElementById('taskCrawlStats');
  const crawlStatsAuditOptions = document.getElementById('crawlStatsAuditOptions');
  const refreshCrawlStatsAuditOptions = () => {
    crawlStatsAuditOptions.hidden = !crawlStatsTask.checked;
  };
  crawlStatsTask.addEventListener('change', refreshCrawlStatsAuditOptions);
  refreshCrawlStatsAuditOptions();

  document.getElementById('extractSelectedReports').addEventListener('click', async () => {
    try {
      const doPageIndex = document.getElementById('taskPageIndex').checked;
      const doCrawlStats = document.getElementById('taskCrawlStats').checked;
      if (!doPageIndex && !doCrawlStats) return alert('Please select at least one report to extract.');
      const crawlStatsAuditSettings = {
        enabled: doCrawlStats && document.getElementById('taskCrawlStatsAudit').checked,
        sitemapUrls: document.getElementById('crawlStatsSitemapUrls').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean),
        expectedHosts: document.getElementById('crawlStatsExpectedHosts').value.split(',').map(value => value.trim()).filter(Boolean),
        reviewTerms: document.getElementById('crawlStatsReviewTerms').value.split(/[\n,]/).map(value => value.trim()).filter(Boolean),
      };

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;

      let uId = '0';
      if (tab.url) {
        const m = tab.url.match(/\/u\/(\d+)\//);
        if (m) { uId = m[1]; await chrome.storage.local.set({ gscUserId: uId }); }
      }

      await chrome.tabs.update(tab.id, { url: `https://search.google.com/u/${uId}/search-console` });

      chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo) {
        if (tabId !== tab.id || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);

        chrome.scripting.executeScript(
          { target: { tabId: tab.id }, func: collectAllProperties },
          async (results) => {
            let urls = await runProperties(uId, results?.[0]?.result || []);
            
            const ddVal = document.getElementById('propertyDropdown')?.value;
            const filterVal = document.getElementById('propertyFilter')?.value.trim();
            urls = getFilteredProperties(urls, ddVal, filterVal);
            const pagesFilter = document.getElementById('pagesFilterSelect')?.value || 'all';

            if (!urls.length) return alert('No properties found matching criteria. Make sure you are logged in to GSC.');
            
            let tasks = [];
            if (doPageIndex) tasks.push('scrape');
            if (doCrawlStats) tasks.push('crawl-stats');

            await discardPreviousCollectionRun();
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0, extensionRunStatus: '', runMode: 'multi', pagesFilter, multiTasks: tasks, crawlStatsAuditSettings });
            
            // Autoscrape: start immediately
            const delayValue = parseInt(document.getElementById('navigationDelay').value, 10) * 1000 || 5000;
            showPage(3);
            refreshProgress();
            chrome.runtime.sendMessage({
              action: 'startScraping',
              tabId: tab.id,
              urls,
              initialCumulativeLength: 0,
              delay: delayValue,
              uId,
              pagesFilter,
              runMode: 'multi',
              multiTasks: tasks
            });
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Grab Data ──────────────────────────────────────────────────────────────
  document.getElementById('loadPropertiesForData').addEventListener('click', async () => {
    try {
      const doGrabIndex = document.getElementById('taskGrabIndex').checked;
      const doGrabCrawlPurpose = document.getElementById('taskGrabCrawlPurpose').checked;
      if (!doGrabIndex && !doGrabCrawlPurpose) return alert('Please select at least one stat to extract.');

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;

      let uId = '0';
      if (tab.url) {
        const m = tab.url.match(/\/u\/(\d+)\//);
        if (m) { uId = m[1]; await chrome.storage.local.set({ gscUserId: uId }); }
      }

      await chrome.tabs.update(tab.id, { url: `https://search.google.com/u/${uId}/search-console` });

      chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo) {
        if (tabId !== tab.id || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);

        chrome.scripting.executeScript(
          { target: { tabId: tab.id }, func: collectAllProperties },
          async (results) => {
            let urls = await runProperties(uId, results?.[0]?.result || []);
            
            const ddVal = document.getElementById('propertyDropdown')?.value;
            const filterVal = document.getElementById('propertyFilter')?.value.trim();
            urls = getFilteredProperties(urls, ddVal, filterVal);

            if (!urls.length) return alert('No properties found matching criteria. Make sure you are logged in to GSC.');
            
            let tasks = [];
            if (doGrabIndex) tasks.push('grab-index');
            if (doGrabCrawlPurpose) tasks.push('grab-crawl-purpose');

            await discardPreviousCollectionRun();
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0, runMode: 'multi', multiTasks: tasks });
            
            // Autoscrape: start immediately
            const delayValue = parseInt(document.getElementById('navigationDelay').value, 10) * 1000 || 5000;
            showPage(3);
            refreshProgress();
            chrome.runtime.sendMessage({
              action: 'startScraping',
              tabId: tab.id,
              urls,
              initialCumulativeLength: 0,
              delay: delayValue,
              uId,
              runMode: 'multi',
              multiTasks: tasks
            });
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Discover Missing Properties ───────────────────────────────────────────────
  document.getElementById('findMissingProperties').addEventListener('click', async () => {
    try {
      const sitemapUrl = document.getElementById('discoverySitemapInput').value.trim();
      const pastedText = document.getElementById('discoveryUrlsInput').value.trim();
      const threshold = parseInt(document.getElementById('discoveryThreshold').value, 10) || 5;

      if (!sitemapUrl && !pastedText) return alert('Please provide a sitemap URL or paste some URLs.');

      document.getElementById('findMissingProperties').textContent = 'Analyzing...';
      
      let urls = pastedText ? pastedText.split('\n').map(u => u.trim()).filter(Boolean) : [];

      if (sitemapUrl) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.tabs.update(tab.id, { url: sitemapUrl });
        
        await new Promise(resolve => {
          chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo) {
            if (tabId !== tab.id || changeInfo.status !== 'complete') return;
            chrome.tabs.onUpdated.removeListener(listener);
            chrome.scripting.executeScript(
              { target: { tabId: tab.id }, func: () => Array.from(document.querySelectorAll('loc')).map(l => l.textContent) },
              (results) => {
                if (results?.[0]?.result?.length) urls.push(...results[0].result);
                resolve();
              }
            );
          });
        });
      }

      // Extract existing properties
      const existingProps = new Set();
      document.querySelectorAll('#propertyDropdown option').forEach(opt => {
        if (opt.value && !opt.value.startsWith('domain:')) {
          let val = opt.value;
          // allow matching with or without trailing slash
          existingProps.add(val);
          if (val.endsWith('/')) existingProps.add(val.slice(0, -1));
          else existingProps.add(val + '/');
        }
      });

      // Find clusters
      const prefixCounts = {};
      urls.forEach(u => {
        try {
          const urlObj = new URL(u);
          let currentPath = urlObj.origin;
          const parts = urlObj.pathname.split('/').filter(Boolean);
          
          prefixCounts[currentPath + '/'] = (prefixCounts[currentPath + '/'] || 0) + 1;
          
          for (let p of parts) {
            currentPath += '/' + p;
            prefixCounts[currentPath + '/'] = (prefixCounts[currentPath + '/'] || 0) + 1;
          }
        } catch(e) {}
      });

      const recommendations = Object.entries(prefixCounts)
        .filter(([prefix, count]) => count >= threshold && !existingProps.has(prefix))
        .sort((a, b) => b[1] - a[1]);

      const listEl = document.getElementById('discoveryList');
      listEl.replaceChildren();
      
      if (recommendations.length === 0) {
        const empty = document.createElement('div');
        empty.style.fontSize = '12px';
        empty.style.color = 'var(--gray-500)';
        empty.textContent = 'No missing properties found!';
        listEl.append(empty);
      } else {
        recommendations.forEach(([prefix, count]) => {
          const row = document.createElement('div');
          row.style.display = 'flex';
          row.style.justifyContent = 'space-between';
          row.style.alignItems = 'center';
          row.style.padding = '8px';
          row.style.background = 'var(--lavender)';
          row.style.borderRadius = '6px';
          row.style.border = '1px solid var(--gray-200)';

          const details = document.createElement('div');
          details.style.overflow = 'hidden';
          details.style.marginRight = '8px';
          const prefixLabel = document.createElement('div');
          prefixLabel.style.cssText = 'font-size:12px; font-weight:500; color:var(--ink); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';
          prefixLabel.title = prefix;
          prefixLabel.textContent = prefix;
          const countLabel = document.createElement('div');
          countLabel.style.cssText = 'font-size:10px; color:var(--gray-500);';
          countLabel.textContent = `${count} URLs`;
          details.append(prefixLabel, countLabel);
          const addButton = document.createElement('button');
          addButton.type = 'button';
          addButton.className = 'btn btn-primary btn-sm';
          addButton.style.cssText = 'padding:4px 8px; font-size:11px;';
          addButton.textContent = 'Add';
          addButton.addEventListener('click', () => {
            const addUrl = `https://search.google.com/search-console?resource_id=${encodeURIComponent(prefix)}`;
            chrome.tabs.create({ url: addUrl });
          });
          row.append(details, addButton);
          listEl.appendChild(row);
        });
      }

      document.getElementById('discoveryResults').style.display = 'block';
      document.getElementById('findMissingProperties').textContent = 'Find Properties';

    } catch (e) {
      console.error(e);
      alert('An error occurred. Make sure your sitemap URL is valid.');
      document.getElementById('findMissingProperties').textContent = 'Find Properties';
    }
  });

  // ── Request indexing queue ──────────────────────────────────────────────────
  function setMapStatus(props) {
    document.getElementById('mapStatus').textContent = props?.length
      ? `${props.length} propert${props.length === 1 ? 'y' : 'ies'} mapped — URLs will be spread across every property that covers them.`
      : 'No map loaded — quota is per property, so mapping every property that covers a URL multiplies your daily allowance.';
  }

  {
    const { indexPropertyMap } = await chrome.storage.local.get(['indexPropertyMap']);
    setMapStatus(indexPropertyMap);
  }

  document.getElementById('mapProperties').addEventListener('click', async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url?.includes('search.google.com')) {
        return alert('Open a GSC page first (ideally the property switcher / home), then click Auto-map.');
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: collectAllProperties
      });
      const m = tab.url.match(/\/u\/(\d+)\//);
      const props = results?.[0]?.result || [];
      await rememberProperties(m ? m[1] : '0', props);
      if (!props.length) return alert('No properties found on this page. Try the GSC home page.');

      await chrome.storage.local.set({ indexPropertyMap: props });
      setMapStatus(props);
    } catch (e) { console.error(e); alert('Failed to map properties. See console for details.'); }
  });

  // A file picker would destroy the popup before its change event fired, so
  // CSV comes in by paste instead: detect a results export (comma- or
  // tab-separated, e.g. copied out of Sheets), keep only the URLs that still
  // need submitting, and rewrite the textarea in place.
  const indexUrlsEl = document.getElementById('indexUrls');
  const indexPropertyEl = document.getElementById('indexProperty');

  // The popup is torn down every time it loses focus, so keep the in-progress
  // form in storage rather than making the user retype it
  function persistIndexForm() {
    chrome.storage.local.set({
      indexFormDraft: { urls: indexUrlsEl.value, property: indexPropertyEl.value }
    });
  }
  indexUrlsEl.addEventListener('input', persistIndexForm);
  indexPropertyEl.addEventListener('input', persistIndexForm);

  {
    const { indexFormDraft, selectedOption } = await chrome.storage.local.get(['indexFormDraft', 'selectedOption']);
    if (indexFormDraft?.urls) indexUrlsEl.value = indexFormDraft.urls;
    if (indexFormDraft?.property && !indexPropertyEl.value) indexPropertyEl.value = indexFormDraft.property;
    if (!selectedOption && indexFormDraft?.urls) selectOption('opt-index');
  }

  indexUrlsEl.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') || '';
    const filtered = filterResultsCsv(text);
    if (!filtered) return; // not a results CSV — let it paste normally

    e.preventDefault();
    indexUrlsEl.value = filtered.urls.join('\n');
    document.getElementById('importStatus').textContent = filtered.urls.length
      ? `${filtered.urls.length} of ${filtered.total} pasted URLs still need submitting.`
      : `All ${filtered.total} pasted URLs are already submitted or rejected — nothing left to queue.`;
    persistIndexForm();
  });

  document.getElementById('loadIndexQueue').addEventListener('click', async () => {
    const property = document.getElementById('indexProperty').value.trim();
    const { indexPropertyMap = [] } = await chrome.storage.local.get(['indexPropertyMap']);
    if (!property && !indexPropertyMap.length) {
      return alert('Auto-map your properties or enter a single property resource id first.');
    }

    const text = document.getElementById('indexUrls').value.trim();
    if (!text) return alert('No URLs pasted.');
    const urls = text.split('\n').map(u => u.trim()).filter(Boolean);

    await chrome.storage.local.set({
      initialUrls: urls, indexProperty: property, cumulativeUrlLength: 0, runMode: 'index'
    });
    await chrome.storage.local.remove('lastUrlIndex');
    goToStep2(urls.length, 'index');
  });

  // ── Sitemaps Status ──────────────────────────────────────────────────────────
  document.getElementById('loadSitemapsQueue').addEventListener('click', async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      let uId = '0';
      if (tab.url) {
        const m = tab.url.match(/\/u\/(\d+)\//);
        if (m) { uId = m[1]; await chrome.storage.local.set({ gscUserId: uId }); }
      }
      await chrome.tabs.update(tab.id, { url: `https://search.google.com/u/${uId}/search-console` });
      chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo) {
        if (tabId !== tab.id || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);
        chrome.scripting.executeScript(
          { target: { tabId: tab.id }, func: collectAllProperties },
          async (results) => {
            let urls = await runProperties(uId, results?.[0]?.result || []);
            const ddVal = document.getElementById('propertyDropdown')?.value;
            const filterVal = document.getElementById('propertyFilter')?.value.trim();
            urls = getFilteredProperties(urls, ddVal, filterVal);
            if (!urls.length) return alert('No properties found matching criteria.');
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0, runMode: 'sitemaps' });
            await chrome.storage.local.remove('lastUrlIndex');
            const delayValue = parseInt(document.getElementById('navigationDelay').value, 10) * 1000 || 5000;
            showPage(3);
            refreshProgress();
            chrome.runtime.sendMessage({
              action: 'startSitemaps', tabId: tab.id, urls, delay: delayValue, uId, runMode: 'sitemaps'
            });
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Bulk URL Removal ─────────────────────────────────────────────────────────
  document.getElementById('mapPropertiesRemoval').addEventListener('click', async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url?.includes('search.google.com')) return alert('Open GSC first.');
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectAllProperties });
      const m = tab.url.match(/\/u\/(\d+)\//);
      const props = results?.[0]?.result || [];
      await rememberProperties(m ? m[1] : '0', props);
      if (!props.length) return alert('No properties found on this page.');
      await chrome.storage.local.set({ indexPropertyMap: props });
      document.getElementById('mapStatusRemoval').textContent = `${props.length} properties mapped.`;
    } catch (e) { console.error(e); }
  });

  const removalUrlsEl = document.getElementById('removalUrls');
  const removalPropertyEl = document.getElementById('removalProperty');
  const persistRemovalForm = () => chrome.storage.local.set({
    removalFormDraft: { urls: removalUrlsEl.value, property: removalPropertyEl.value }
  });
  removalUrlsEl.addEventListener('input', persistRemovalForm);
  removalPropertyEl.addEventListener('input', persistRemovalForm);
  {
    const { removalFormDraft, selectedOption } = await chrome.storage.local.get(['removalFormDraft', 'selectedOption']);
    if (removalFormDraft) {
      removalUrlsEl.value = removalFormDraft.urls || '';
      removalPropertyEl.value = removalFormDraft.property || '';
      if (!selectedOption && removalFormDraft.urls) selectOption('opt-removal');
    }
  }

  document.getElementById('loadRemovalQueue').addEventListener('click', async () => {
    const property = document.getElementById('removalProperty').value.trim();
    const { indexPropertyMap = [] } = await chrome.storage.local.get(['indexPropertyMap']);
    if (!property && !indexPropertyMap.length) {
      return alert('Auto-map your properties or enter a single property resource id first.');
    }
    const text = document.getElementById('removalUrls').value.trim();
    if (!text) return alert('No URLs pasted.');
    const lines = text.split(/\r?\n/).map(u => u.trim()).filter(Boolean);
    const invalid = lines.find(u => {
      try { const parsed = new URL(u); return !['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || !!parsed.username || !!parsed.password; }
      catch { return true; }
    });
    if (invalid) { removalUrlsEl.focus(); return alert(`Enter one full HTTP or HTTPS URL per line. Invalid entry: ${invalid.slice(0, 150)}`); }
    const urls = [...new Set(lines)];
    await chrome.storage.local.set({
      initialUrls: urls, indexProperty: property, cumulativeUrlLength: 0, runMode: 'removal'
    });
    await chrome.storage.local.remove('lastUrlIndex');
    goToStep2(urls.length, 'removal');
  });

  // ── Back ────────────────────────────────────────────────────────────────────
  document.getElementById('backToStep1').addEventListener('click', () => showPage(1));
  const backToMainBtn = document.getElementById('backToMain');
  if (backToMainBtn) backToMainBtn.addEventListener('click', () => showPage(1));

  // ── Start scraping ──────────────────────────────────────────────────────────
  document.getElementById('navigate').addEventListener('click', async () => {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      let uId = (await chrome.storage.local.get(['gscUserId'])).gscUserId || '0';
      if (activeTab?.url) {
        const m = activeTab.url.match(/\/u\/(\d+)\//);
        if (m) { uId = m[1]; await chrome.storage.local.set({ gscUserId: uId }); }
      }

      const delay = parseInt(document.getElementById('navigationDelay').value, 10) * 1000 || 5000;
      const { initialUrls = [], cumulativeUrlLength = 0, runMode = 'scrape', indexProperty = '', indexPropertyMap = [], pagesFilter = 'all' } =
        await chrome.storage.local.get(['initialUrls', 'cumulativeUrlLength', 'runMode', 'indexProperty', 'indexPropertyMap', 'pagesFilter']);

      if (!initialUrls.length) return alert('No URLs loaded. Go back and load some first.');

      await chrome.storage.local.set({
        isPaused: false,
        started: true,
        totalUrls: initialUrls.length,
        crawledUrls: 0,
        results: [],
        currentPropertyReports: 0, currentReportIndex: 0,
      });

      showPage(3);
      refreshProgress();

      // Original behaviour: open a new window, pass tabId to background
      chrome.windows.create({ url: 'about:blank', focused: true }, async (win) => {
        const tabId = win.tabs[0].id;
        await chrome.storage.local.set({ activeTabId: tabId });
        
        let msg = { action: 'startScraping', tabId, urls: initialUrls, initialCumulativeLength: cumulativeUrlLength, delay, uId, pagesFilter };
        if (runMode === 'index') {
          msg = { action: 'startIndexing', tabId, urls: initialUrls, property: indexProperty, properties: indexPropertyMap, delay, uId };
        } else if (runMode === 'removal') {
          msg = { action: 'startRemoval', tabId, urls: initialUrls, property: indexProperty, properties: indexPropertyMap, delay, uId };
        } else if (runMode === 'sitemaps') {
          msg = { action: 'startSitemaps', tabId, urls: initialUrls, delay, uId };
        }
        
        chrome.runtime.sendMessage(msg, (response) => {
          if (chrome.runtime.lastError) console.error(chrome.runtime.lastError.message);
          else if (!response?.success) console.error('Nav error:', response?.error);
        });
      });
    } catch (e) { console.error(e); }
  });

  // ── Pause / Resume ──────────────────────────────────────────────────────────
  document.getElementById('pauseScraping').addEventListener('click', async () => {
    await chrome.storage.local.set({ isPaused: true });
    document.getElementById('pauseScraping').style.display = 'none';
    document.getElementById('resumeScraping').style.display = 'inline-flex';
  });
  document.getElementById('resumeScraping').addEventListener('click', async () => {
    await chrome.storage.local.set({ isPaused: false });
    document.getElementById('pauseScraping').style.display = 'inline-flex';
    document.getElementById('resumeScraping').style.display = 'none';
  });

  // ── Progress display ────────────────────────────────────────────────────────
  async function refreshProgress() {
    const data = await chrome.storage.local.get([
      'totalUrls', 'crawledUrls', 'cumulativeUrlLength', 'isPaused', 'runMode', 'multiTasks',
      'currentProperty', 'currentPropertyIndex', 'currentPropertyReports', 'currentReportIndex',
      'extensionRunStatus', 'portalDiscoveryAuditStatus'
    ]);

    const isRemovalMode = data.runMode === 'removal';
    const isIndexMode = data.runMode === 'index' || isRemovalMode;
    const isGrabDataMode = data.runMode === 'grab-data' || (data.runMode === 'multi' && data.multiTasks && data.multiTasks.some(t => t.startsWith('grab-')));
    const isCrawlStatsMode = data.runMode === 'crawl-stats' || (data.runMode === 'multi' && data.multiTasks && data.multiTasks.includes('crawl-stats'));
    document.querySelector('.big-stat-label').textContent =
      isRemovalMode ? 'Removal requests checked' : isIndexMode ? 'Indexing requested' : isGrabDataMode ? 'Counts grabbed' : isCrawlStatsMode ? 'Stats grabbed' : 'URLs found';
    document.getElementById('topBlockLabel').textContent = (isIndexMode || isCrawlStatsMode) ? 'URLs' : 'Properties';
    document.getElementById('bottomBlockLabel').textContent =
      isIndexMode ? 'Submitting via' : 'Current property';
    document.getElementById('repUnit').textContent = isIndexMode ? 'on this property' : (isGrabDataMode || isCrawlStatsMode) ? 'pages' : 'reports';

    const total    = parseInt(data.totalUrls) || 0;
    const crawled  = parseInt(data.crawledUrls) || 0;
    const found    = parseInt(data.cumulativeUrlLength) || 0;
    const isPaused = !!data.isPaused;
    const propIdx  = parseInt(data.currentPropertyIndex) || 0;
    const repIdx   = parseInt(data.currentReportIndex) || 0;
    const repTotal = parseInt(data.currentPropertyReports) || 0;
    const property = data.currentProperty || '—';
    const pct      = total > 0 ? Math.round((crawled / total) * 100) : 0;
    const repPct   = repTotal > 0 ? Math.round((repIdx / repTotal) * 100) : 0;

    document.getElementById('bigFound').textContent        = found;
    // In index mode the top block tracks URLs, and the lower block tracks
    // progress within the property currently being submitted through
    document.getElementById('statPropCurrent').textContent = (isIndexMode ? crawled : propIdx) || '—';
    document.getElementById('statPropTotal').textContent   = total || '—';
    document.getElementById('statRepCurrent').textContent  = repIdx || '—';
    document.getElementById('statRepTotal').textContent    = repTotal || '—';

    const shortProp = property.replace(/^https?:\/\//, '').replace(/\/$/, '');
    document.getElementById('currentPropertyLabel').textContent =
      shortProp.length > 38 ? '…' + shortProp.slice(-36) : shortProp;

    document.getElementById('progressFill').style.width = `${pct}%`;
    document.getElementById('progressText').textContent =
      total > 0 ? `${crawled} of ${total} ${isIndexMode ? 'URLs' : 'properties'}` : '—';
    document.getElementById('progressPct').textContent  = total > 0 ? `${pct}%` : '';
    document.getElementById('reportFill').style.width   = `${repPct}%`;

    document.getElementById('pauseScraping').style.display  = isPaused ? 'none'        : 'inline-flex';
    document.getElementById('resumeScraping').style.display = isPaused ? 'inline-flex' : 'none';

    const runStatus = document.getElementById('runStatus');
    runStatus.hidden = !data.extensionRunStatus;
    runStatus.textContent = data.extensionRunStatus || '';

    const portalStatus = data.portalDiscoveryAuditStatus;
    const portalLabel = document.getElementById('portalUploadStatus');
    const connectionView = GscBuddyPortalPopup.view(await portalConnectionState());
    portalLabel.hidden = !connectionView.saved;
    document.getElementById('portalConnectionFooter').hidden = false;
    document.getElementById('retryPortalUploads').hidden = !connectionView.controls;
    document.getElementById('portalConnectionFooter').textContent = connectionView.footer;
    if (!connectionView.controls) {
      portalLabel.textContent = connectionView.label;
    } else if (portalStatus?.message) {
      const pending = Number(portalStatus.pending || 0);
      portalLabel.textContent = `Index Monitor: ${portalStatus.message}${pending ? ` (${pending} batch${pending === 1 ? '' : 'es'} pending)` : ''}`;
    } else {
      portalLabel.textContent = 'Index Monitor: connected; Page Indexing samples upload as one-off audits.';
    }
  }

  // ── Exports ─────────────────────────────────────────────────────────────────
  document.getElementById('exportInitialUrlsCsv').addEventListener('click', async () => {
    const { initialUrls } = await chrome.storage.local.get(['initialUrls']);
    if (!initialUrls?.length) return alert('No URLs to export.');
    const dt = new Date().toISOString().replace(/[:.-]/g, '');
    chrome.downloads.download({
      url: 'data:text/csv;charset=utf-8,' + encodeURIComponent(initialUrls.join('\n')),
      filename: `gscUrls-${dt}.csv`
    });
  });

  document.getElementById('exportScrapedDataCsv').addEventListener('click', async () => {
    const { scrapedData } = await chrome.storage.local.get(['scrapedData']);
    if (!scrapedData?.length) return alert('No scraped data yet.');
    const dt = new Date().toISOString().replace(/[:.-]/g, '');
    chrome.downloads.download({
      url: 'data:text/csv;charset=utf-8,' + encodeURIComponent(toCsv(scrapedData)),
      filename: `gscScrape-${dt}.csv`
    });
  });

  // ── Reset ───────────────────────────────────────────────────────────────────
  document.getElementById('clearAll').addEventListener('click', async () => {
    chrome.runtime.sendMessage({ action: 'stopScraping' }, () => {});
    document.getElementById('viewLastRun').hidden = true;
    // Reset only this run's transient data. In particular, do not use clear():
    // that would silently remove the separately managed Portal connection,
    // bearer token, upload choices, and pending audit queue.
    await chrome.storage.local.remove([
      'activeTabId',
      'crawledUrls',
      'cumulativeUrlLength',
      'currentProperty',
      'currentPropertyIndex',
      'currentPropertyReports',
      'currentReportIndex',
      'currentTaskIndex',
      'extensionRunStatus',
      'indexFormDraft',
      'removalFormDraft',
      'indexProperty',
      'indexRunSummary',
      'initialUrls',
      'isPaused',
      'lastUrlIndex',
      'multiTasks',
      'pagesFilter',
      'results',
      'runMode',
      'scrapedData',
      'started',
      'totalUrls',
    ]);
    showPage(1);
    indexUrlsEl.value = '';
    removalUrlsEl.value = '';
    removalPropertyEl.value = '';
    selectOption('opt-gsc');
  });

});

// ── Helpers ──────────────────────────────────────────────────────────────────

// Pull the still-outstanding URLs out of a pasted results export. Returns null
// when the text isn't one (no `url` header), so plain URL lists paste as-is.
function filterResultsCsv(text) {
  if (!text.trim()) return null;
  const delimiter = text.slice(0, text.indexOf('\n') + 1 || undefined).includes('\t') ? '\t' : ',';
  const rows = parseCsv(text, delimiter);
  if (rows.length < 2) return null;

  const headers = rows[0].map(h => h.trim().toLowerCase());
  const urlCol = headers.indexOf('url');
  if (urlCol === -1) return null;
  const statusCol = headers.indexOf('status');

  const done = ['requested', 'rejected'];
  const body = rows.slice(1).filter(r => (r[urlCol] || '').trim().startsWith('http'));
  const urls = [...new Set(
    body
      .filter(r => statusCol === -1 || !done.includes((r[statusCol] || '').trim().toLowerCase()))
      .map(r => r[urlCol].trim())
  )];

  return { urls, total: body.length };
}

// Minimal CSV parser handling quoted fields with doubled-quote escapes —
// enough for our own exports and spreadsheet copy-paste (tab-separated)
function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

function toCsv(data) {
  const headers = Object.keys(data[0]);
  const rows = [headers.join(',')];
  for (const row of data) {
    rows.push(headers.map(h => {
      const v = row[h];
      return typeof v === 'string' ? `"${v.replace(/"/g, '""')}"` : v;
    }).join(','));
  }
  return rows.join('\n');
}

function extractUrlsFromAllScriptTags() {
  const urls = [];
  document.querySelectorAll('script').forEach(tag => {
    const c = tag.innerHTML;
    if (c.includes('AF_initDataCallback') && c.includes('favicons')) {
      const m = c.match(/data:\s*(\[\[.*?\]\]),\s*sideChannel/);
      if (m) {
        try {
          JSON.parse(m[1].replace(/\\u003d/g, '=').replace(/\\u0026/g, '&'))
            .forEach(sub => sub.forEach(item => {
              if (typeof item[0] === 'string' && item[0].startsWith('http')) urls.push(item[0]);
            }));
        } catch (e) { console.error(e); }
      }
    }
  });
  return urls;
}

function extractPropertiesFromPage() {
  const props = [];
  document.querySelectorAll('a[href*="resource_id="]').forEach(a => {
    try {
      const url = new URL(a.getAttribute('href') || '', window.location.origin);
      const id = decodeURIComponent(url.searchParams.get('resource_id') || '').trim();
      if (id && !props.find(p => p.resourceId === id))
        props.push({ resourceId: id, label: (a.textContent || '').trim() });
    } catch (e) {}
  });
  return props;
}



// Injected into the GSC page: gathers EVERY property (both URL-prefix and
// domain types) by merging the favicons script blob with the nav resource_id
// links. Polls until the property switcher has rendered, since GSC is a SPA.
function collectAllProperties() {
  function gatherOnce() {
    const set = new Set();

    // 1. URL-prefix properties live in the favicons AF_initDataCallback blob
    document.querySelectorAll('script').forEach(tag => {
      const c = tag.innerHTML;
      if (c.includes('AF_initDataCallback') && c.includes('favicons')) {
        const m = c.match(/data:\s*(\[\[.*?\]\]),\s*sideChannel/);
        if (m) {
          try {
            JSON.parse(m[1].replace(/\\u003d/g, '=').replace(/\\u0026/g, '&'))
              .forEach(sub => sub.forEach(item => {
                if (typeof item[0] === 'string' && /^(https?:\/\/|sc-domain:)/.test(item[0])) set.add(item[0]);
              }));
          } catch (e) {}
        }
      }
    });

    // 2. Domain properties are not always rendered as links (only the current
    //    one, or all of them once the switcher is opened), but their ids sit
    //    in the page's data blobs as plain `sc-domain:<host>` strings.
    document.querySelectorAll('script').forEach(tag => {
      const c = tag.innerHTML;
      if (!c.includes('AF_initDataCallback') || !c.includes('sc-domain:')) return;
      for (const m of c.matchAll(/sc-domain:([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)/gi)) {
        set.add(`sc-domain:${m[1].toLowerCase()}`);
      }
    });

    // 3. Domain (and prefix) properties appear as nav links carrying resource_id
    document.querySelectorAll('a[href*="resource_id="]').forEach(a => {
      try {
        const url = new URL(a.getAttribute('href') || '', window.location.origin);
        const id = decodeURIComponent(url.searchParams.get('resource_id') || '').trim();
        if (id) set.add(id);
      } catch (e) {}
    });

    return [...set];
  }

  // Poll up to ~8s for the SPA to render. The current property's own nav
  // links appear first, so stopping at the first hit returned just that one;
  // wait until the set has stopped growing for three ticks instead.
  return new Promise(resolve => {
    let attempts = 0;
    let lastCount = -1;
    let stableTicks = 0;
    const maxAttempts = 16;
    const tick = () => {
      const props = gatherOnce();
      attempts++;
      stableTicks = props.length === lastCount ? stableTicks + 1 : 0;
      lastCount = props.length;
      if ((props.length > 0 && stableTicks >= 2) || attempts >= maxAttempts) {
        resolve(props);
      } else {
        setTimeout(tick, 500);
      }
    };
    tick();
  });
}
