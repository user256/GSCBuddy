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

  function goToStep2(count) {
    document.getElementById('configUrlCount').textContent = `${count} URL${count === 1 ? '' : 's'}`;
    document.getElementById('page2Sub').textContent = `${count} URL${count === 1 ? '' : 's'} ready to scan.`;
    showPage(2);
  }

  // ── Option row selection ────────────────────────────────────────────────────
  document.querySelectorAll('.option').forEach(opt => {
    opt.querySelector('.option-header').addEventListener('click', () => {
      document.querySelectorAll('.option').forEach(o => o.classList.remove('selected'));
      opt.classList.add('selected');
    });
  });

  // ── Restore state on popup open ─────────────────────────────────────────────
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.url) {
    const m = activeTab.url.match(/\/u\/(\d+)\//);
    if (m) await chrome.storage.local.set({ gscUserId: m[1] });
  }

  {
    const state = await chrome.storage.local.get(['initialUrls', 'totalUrls']);
    if ((state.totalUrls || 0) > 0) {
      showPage(3);
      refreshProgress();
    } else if (state.initialUrls?.length > 0) {
      goToStep2(state.initialUrls.length);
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

        // GSC renders its property switcher client-side after load, so poll the
        // page until properties appear (or we give up). Grab every property —
        // both URL-prefix (script blob) and domain (nav links) types.
        chrome.scripting.executeScript(
          { target: { tabId: tab.id }, func: collectAllProperties },
          async (results) => {
            const urls = results?.[0]?.result || [];
            if (!urls.length) return alert('No properties found. Make sure you are logged in to GSC.');
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0 });
            await chrome.storage.local.remove('lastUrlIndex');
            goToStep2(urls.length);
          }
        );
      });
    } catch (e) { console.error(e); }
  });

  // ── Filter & load from current GSC tab ─────────────────────────────────────
  document.getElementById('grabProperties').addEventListener('click', async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return alert('No active tab found.');

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: extractPropertiesFromPage
      });

      const props = results?.[0]?.result || [];
      const filter = document.getElementById('propertyFilter').value.trim().toLowerCase();
      const filtered = filter ? props.filter(p => p.resourceId.toLowerCase().includes(filter)) : props;
      if (!filtered.length) return alert('No properties found. Make sure you are on a GSC page.');

      const ids = filtered.map(p => p.resourceId);
      await chrome.storage.local.set({ initialUrls: ids, cumulativeUrlLength: 0 });
      await chrome.storage.local.remove('lastUrlIndex');
      goToStep2(ids.length);
    } catch (e) { console.error(e); alert('Failed to grab properties. See console for details.'); }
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
            await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0 });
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
    await chrome.storage.local.set({ initialUrls: merged });
    goToStep2(merged.length);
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
      const { initialUrls = [], cumulativeUrlLength = 0 } =
        await chrome.storage.local.get(['initialUrls', 'cumulativeUrlLength']);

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
          { action: 'startScraping', tabId, urls: initialUrls,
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
      'totalUrls', 'crawledUrls', 'cumulativeUrlLength', 'isPaused',
      'currentProperty', 'currentPropertyIndex', 'currentPropertyReports', 'currentReportIndex'
    ]);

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
    document.getElementById('statPropCurrent').textContent = propIdx || '—';
    document.getElementById('statPropTotal').textContent   = total || '—';
    document.getElementById('statRepCurrent').textContent  = repIdx || '—';
    document.getElementById('statRepTotal').textContent    = repTotal || '—';

    const shortProp = property.replace(/^https?:\/\//, '').replace(/\/$/, '');
    document.getElementById('currentPropertyLabel').textContent =
      shortProp.length > 38 ? '…' + shortProp.slice(-36) : shortProp;

    document.getElementById('progressFill').style.width = `${pct}%`;
    document.getElementById('progressText').textContent = total > 0 ? `${crawled} of ${total} properties` : '—';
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
    await chrome.storage.local.clear();
    showPage(1);
    document.querySelectorAll('.option').forEach(o => o.classList.remove('selected'));
    document.getElementById('opt-gsc').classList.add('selected');
  });

});

// ── Helpers ──────────────────────────────────────────────────────────────────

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
