// popup.js

document.addEventListener('DOMContentLoaded', async () => {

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
    document.getElementById('configUrlCount').textContent = mode === 'grab-data' ? `${count} propert${count === 1 ? 'y' : 'ies'}` : `${count} URL${count === 1 ? '' : 's'}`;
    document.getElementById('page2Sub').textContent = mode === 'index'
      ? `${count} URL${count === 1 ? '' : 's'} queued for indexing requests.`
      : mode === 'grab-data'
      ? `${count} propert${count === 1 ? 'y' : 'ies'} ready to grab counts.`
      : `${count} URL${count === 1 ? '' : 's'} ready to scan.`;
    document.getElementById('navigate').textContent = mode === 'index'
      ? 'Start requesting →'
      : mode === 'grab-data'
      ? 'Start grabbing →' : 'Start scraping →';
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

    const buildHTML = () => {
      let html = '<option value="">All properties (or filter below)</option>';
      for (const domain of Object.keys(groups).sort()) {
        const items = groups[domain];
        if (items.length > 1) {
          html += `<optgroup label="${domain}">`;
          html += `<option value="domain:${domain}">[All ${domain} properties]</option>`;
          items.forEach(id => { html += `<option value="${id}">${id}</option>`; });
          html += `</optgroup>`;
        } else {
          html += `<option value="${items[0]}">${items[0]}</option>`;
        }
      }
      return html;
    };

    const html = buildHTML();
    ['propertyDropdown', 'propertyDropdownData'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.innerHTML = html;
        el.style.display = 'block';
        el.addEventListener('change', (e) => {
          const filterId = id === 'propertyDropdown' ? 'propertyFilter' : 'propertyFilterData';
          const filterEl = document.getElementById(filterId);
          if (filterEl) filterEl.disabled = !!e.target.value;
          
          const btnId = id === 'propertyDropdown' ? 'scrapeUrls' : 'loadPropertiesForData';
          const btnEl = document.getElementById(btnId);
          if (btnEl) btnEl.textContent = e.target.value ? 'Scrape selected' : 'Scrape all';
        });
      }
    });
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

  // ── Restore state on popup open ─────────────────────────────────────────────
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
          (results) => {
            const props = results?.[0]?.result || [];
            if (props.length > 0) populateDropdowns(props);
          }
        );
      } catch (e) {}
    }
  }

  {
    const state = await chrome.storage.local.get(['initialUrls', 'totalUrls', 'runMode']);
    if ((state.totalUrls || 0) > 0) {
      showPage(3);
      refreshProgress();
    } else if (state.initialUrls?.length > 0) {
      goToStep2(state.initialUrls.length, state.runMode);
    }
  }

  setInterval(refreshProgress, 3000);

  // ── Scrape all from GSC (navigates current tab, original behaviour) ─────────
  document.getElementById('scrapeUrls').addEventListener('click', async () => {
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
            let urls = results?.[0]?.result || [];
            
            const ddVal = document.getElementById('propertyDropdown')?.value;
            const filterVal = document.getElementById('propertyFilter')?.value.trim();
            urls = getFilteredProperties(urls, ddVal, filterVal);

            if (!urls.length) return alert('No properties found matching criteria. Make sure you are logged in to GSC.');
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0, runMode: 'scrape' });
            await chrome.storage.local.remove('lastUrlIndex');
            goToStep2(urls.length);
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Grab Data ──────────────────────────────────────────────────────────────
  document.getElementById('loadPropertiesForData').addEventListener('click', async () => {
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
            let urls = results?.[0]?.result || [];
            
            const ddVal = document.getElementById('propertyDropdownData')?.value;
            const filterVal = document.getElementById('propertyFilterData')?.value.trim();
            urls = getFilteredProperties(urls, ddVal, filterVal);

            if (!urls.length) return alert('No properties found matching criteria. Make sure you are logged in to GSC.');
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0, runMode: 'grab-data' });
            await chrome.storage.local.remove('lastUrlIndex');
            goToStep2(urls.length, 'grab-data');
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Sitemap (navigates current tab, original behaviour) ────────────────────
  document.getElementById('scrapeXmlSitemap').addEventListener('click', async () => {
    try {
      const url = document.getElementById('sitemapUrlInput').value.trim();
      if (!url) return;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      await chrome.tabs.update(tab.id, { url });

      chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo) {
        if (tabId !== tab.id || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);

        chrome.scripting.executeScript(
          { target: { tabId: tab.id }, func: extractUrlsFromSitemap },
          async (results) => {
            if (!results?.[0]?.result?.length) return;
            const urls = results[0].result;
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0, runMode: 'scrape' });
            await chrome.storage.local.remove('lastUrlIndex');
            goToStep2(urls.length);
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Paste URLs ──────────────────────────────────────────────────────────────
  document.getElementById('loadPastedUrlsButton').addEventListener('click', async () => {
    const text = document.getElementById('priorityUrlPaths').value.trim();
    if (!text) return alert('No URLs pasted.');
    const pasted = text.split('\n').map(u => u.trim()).filter(Boolean);
    const { initialUrls = [] } = await chrome.storage.local.get(['initialUrls']);
    const merged = pasted.concat(initialUrls);
    await chrome.storage.local.set({ initialUrls: merged, runMode: 'scrape' });
    goToStep2(merged.length);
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
      const props = results?.[0]?.result || [];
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

  // ── Back ────────────────────────────────────────────────────────────────────
  document.getElementById('backToStep1').addEventListener('click', () => showPage(1));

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
      const { initialUrls = [], cumulativeUrlLength = 0, runMode = 'scrape', indexProperty = '', indexPropertyMap = [] } =
        await chrome.storage.local.get(['initialUrls', 'cumulativeUrlLength', 'runMode', 'indexProperty', 'indexPropertyMap']);

      if (!initialUrls.length) return alert('No URLs loaded. Go back and load some first.');

      await chrome.storage.local.set({
        isPaused: false, crawledUrls: 0, totalUrls: initialUrls.length,
        currentProperty: null, currentPropertyIndex: 0,
        currentPropertyReports: 0, currentReportIndex: 0,
      });

      showPage(3);
      refreshProgress();

      // Original behaviour: open a new window, pass tabId to background
      chrome.windows.create({ url: 'about:blank', focused: true }, async (win) => {
        const tabId = win.tabs[0].id;
        await chrome.storage.local.set({ activeTabId: tabId });
        chrome.runtime.sendMessage(
          runMode === 'index'
            ? { action: 'startIndexing', tabId, urls: initialUrls,
                property: indexProperty, properties: indexPropertyMap, delay, uId }
            : runMode === 'grab-data'
            ? { action: 'startGrabData', tabId, urls: initialUrls, delay, uId }
            : { action: 'startScraping', tabId, urls: initialUrls,
                initialCumulativeLength: cumulativeUrlLength, delay, uId },
          (response) => {
            if (chrome.runtime.lastError) console.error(chrome.runtime.lastError.message);
            else if (!response?.success) console.error('Nav error:', response?.error);
          }
        );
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
      'totalUrls', 'crawledUrls', 'cumulativeUrlLength', 'isPaused', 'runMode',
      'currentProperty', 'currentPropertyIndex', 'currentPropertyReports', 'currentReportIndex'
    ]);

    const isIndexMode = data.runMode === 'index';
    const isGrabDataMode = data.runMode === 'grab-data';
    document.querySelector('.big-stat-label').textContent =
      isIndexMode ? 'Indexing requested' : isGrabDataMode ? 'Counts grabbed' : 'URLs found';
    document.getElementById('topBlockLabel').textContent = isIndexMode ? 'URLs' : 'Properties';
    document.getElementById('bottomBlockLabel').textContent =
      isIndexMode ? 'Submitting via' : 'Current property';
    document.getElementById('repUnit').textContent = isIndexMode ? 'on this property' : isGrabDataMode ? 'pages' : 'reports';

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
    // Keep the per-day quota ledger and property map across resets — losing the
    // ledger would let a same-day rerun overspend a property's manual quota
    const keep = await chrome.storage.local.get(['indexQuota', 'indexPropertyMap']);
    await chrome.storage.local.clear();
    await chrome.storage.local.set(keep);
    showPage(1);
    indexUrlsEl.value = '';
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

function extractUrlsFromSitemap() {
  const all = Array.from(document.querySelectorAll('loc')).map(l => l.textContent);
  const childCount = u => all.filter(o => o.startsWith(u) && o !== u).length;
  return all
    .filter(u => childCount(u) >= 5)
    .map(u => ({ u, c: childCount(u) }))
    .sort((a, b) => b.c - a.c)
    .map(i => i.u);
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
                if (typeof item[0] === 'string' && item[0].startsWith('http')) set.add(item[0]);
              }));
          } catch (e) {}
        }
      }
    });

    // 2. Domain (and prefix) properties appear as nav links carrying resource_id
    document.querySelectorAll('a[href*="resource_id="]').forEach(a => {
      try {
        const url = new URL(a.getAttribute('href') || '', window.location.origin);
        const id = decodeURIComponent(url.searchParams.get('resource_id') || '').trim();
        if (id) set.add(id);
      } catch (e) {}
    });

    return [...set];
  }

  // Poll up to ~8s for the SPA to render the property switcher
  return new Promise(resolve => {
    let attempts = 0;
    const maxAttempts = 16;
    const tick = () => {
      const props = gatherOnce();
      attempts++;
      if (props.length > 0 || attempts >= maxAttempts) {
        resolve(props);
      } else {
        setTimeout(tick, 500);
      }
    };
    tick();
  });
}
