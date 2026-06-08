// popup.js

document.addEventListener('DOMContentLoaded', async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.url) {
    const m = activeTab.url.match(/\/u\/(\d+)\//);
    if (m) await chrome.storage.local.set({ gscUserId: m[1] });
  }

  // ── Page routing ───────────────────────────────────────────────────────────
  function showPage(n) {
    document.querySelectorAll('.page').forEach((p, i) => {
      p.classList.toggle('active', i + 1 === n);
    });
    document.querySelectorAll('.dot').forEach((d, i) => {
      d.classList.remove('active', 'done');
      if (i + 1 < n) d.classList.add('done');
      else if (i + 1 === n) d.classList.add('active');
    });
  }

  // ── Source option selection ────────────────────────────────────────────────
  document.querySelectorAll('.option').forEach(opt => {
    opt.addEventListener('click', () => {
      document.querySelectorAll('.option').forEach(o => o.classList.remove('selected'));
      opt.classList.add('selected');
    });
  });

  // Open GSC option by default
  document.getElementById('opt-gsc').classList.add('selected');

  // ── Restore page state on popup open ──────────────────────────────────────
  {
    const state = await chrome.storage.local.get(['initialUrls', 'totalUrls', 'crawledUrls']);
    const hasUrls = state.initialUrls?.length > 0;
    const isRunning = (state.totalUrls || 0) > 0;
    if (isRunning) {
      showPage(3);
      refreshProgress();
    } else if (hasUrls) {
      goToStep2(state.initialUrls.length);
    }
  }

  // ── Helper: ask background to scrape a temp tab, poll storage for result ──
  // The popup may close/reopen while the tab loads, so we can't use
  // sendResponse. Background writes the result to storage; we poll for it.
  function scrapeInTempTab(url, funcName, onResult) {
    const btn = document.activeElement;
    const origText = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }

    chrome.storage.local.set({ scrapeTabDone: false, scrapeTabResult: null }, () => {
      chrome.runtime.sendMessage({ action: 'scrapeTab', url, func: funcName });

      const poll = setInterval(() => {
        chrome.storage.local.get(['scrapeTabDone', 'scrapeTabResult'], (data) => {
          if (!data.scrapeTabDone) return;
          clearInterval(poll);
          chrome.storage.local.remove(['scrapeTabDone', 'scrapeTabResult']);
          if (btn) { btn.disabled = false; btn.textContent = origText; }
          onResult(data.scrapeTabResult || []);
        });
      }, 500);
    });
  }

  // ── Load from GSC (all properties) ────────────────────────────────────────
  document.getElementById('scrapeUrls').addEventListener('click', async () => {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      let uId = '0';
      if (activeTab?.url) {
        const m = activeTab.url.match(/\/u\/(\d+)\//);
        if (m) { uId = m[1]; await chrome.storage.local.set({ gscUserId: uId }); }
      }
      const gscUrl = `https://search.google.com/u/${uId}/search-console`;
      scrapeInTempTab(gscUrl, 'extractUrlsFromAllScriptTags', async (urls) => {
        if (!urls.length) return alert('No URLs found. Make sure you are logged in to GSC.');
        await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0 });
        await chrome.storage.local.remove('lastUrlIndex');
        goToStep2(urls.length);
      });
    } catch (e) { console.error(e); }
  });

  // ── Filter & load properties ───────────────────────────────────────────────
  document.getElementById('grabProperties').addEventListener('click', async () => {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      let uId = '0';
      if (activeTab?.url) {
        const m = activeTab.url.match(/\/u\/(\d+)\//);
        if (m) { uId = m[1]; await chrome.storage.local.set({ gscUserId: uId }); }
      }
      const filter = document.getElementById('propertyFilter').value.trim().toLowerCase();
      const gscUrl = `https://search.google.com/u/${uId}/search-console`;
      scrapeInTempTab(gscUrl, 'extractPropertiesFromPage', async (props) => {
        const filtered = filter ? props.filter(p => p.resourceId.toLowerCase().includes(filter)) : props;
        if (!filtered.length) return alert('No properties found with that filter.');
        const ids = filtered.map(p => p.resourceId);
        await chrome.storage.local.set({ initialUrls: ids, cumulativeUrlLength: 0 });
        await chrome.storage.local.remove('lastUrlIndex');
        goToStep2(ids.length);
      });
    } catch (e) { console.error(e); alert('Failed to grab properties.'); }
  });

  // ── Load from sitemap ──────────────────────────────────────────────────────
  document.getElementById('scrapeXmlSitemap').addEventListener('click', async () => {
    try {
      const url = document.getElementById('sitemapUrlInput').value.trim();
      if (!url) return;
      scrapeInTempTab(url, 'extractUrlsFromSitemap', async (urls) => {
        if (!urls.length) return alert('No parent URLs found in sitemap.');
        await chrome.storage.local.set({ initialUrls: urls, cumulativeUrlLength: 0 });
        await chrome.storage.local.remove('lastUrlIndex');
        goToStep2(urls.length);
      });
    } catch (e) { console.error(e); }
  });

  // ── Paste URLs ─────────────────────────────────────────────────────────────
  document.getElementById('loadPastedUrlsButton').addEventListener('click', async () => {
    const text = document.getElementById('priorityUrlPaths').value.trim();
    if (!text) return alert('No URLs pasted.');
    const pasted = text.split('\n').map(u => u.trim()).filter(Boolean);
    const existing = (await chrome.storage.local.get(['initialUrls'])).initialUrls || [];
    const merged = pasted.concat(existing);
    await chrome.storage.local.set({ initialUrls: merged });
    goToStep2(merged.length);
  });

  // ── Navigate to step 2 ────────────────────────────────────────────────────
  function goToStep2(count) {
    document.getElementById('configUrlCount').textContent = `${count} URLs`;
    document.getElementById('page2Sub').textContent =
      count === 1 ? '1 URL ready to scan.' : `${count} URLs ready to scan.`;
    showPage(2);
  }

  document.getElementById('backToStep1').addEventListener('click', () => showPage(1));

  // ── Start scraping ─────────────────────────────────────────────────────────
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

      // Set all state before opening window so restore logic sees it immediately
      await chrome.storage.local.set({
        isPaused: false,
        crawledUrls: 0,
        totalUrls: initialUrls.length,
        currentProperty: null,
        currentPropertyIndex: 0,
        currentPropertyReports: 0,
        currentReportIndex: 0,
      });

      showPage(3);
      refreshProgress();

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

  // ── Pause / Resume ─────────────────────────────────────────────────────────
  document.getElementById('pauseScraping').addEventListener('click', async () => {
    await chrome.storage.local.set({ isPaused: true });
    refreshProgress();
  });
  document.getElementById('resumeScraping').addEventListener('click', async () => {
    await chrome.storage.local.set({ isPaused: false });
    refreshProgress();
  });

  // ── Progress polling ───────────────────────────────────────────────────────
  async function refreshProgress() {
    const data = await chrome.storage.local.get([
      'totalUrls', 'crawledUrls', 'cumulativeUrlLength', 'isPaused',
      'currentProperty', 'currentPropertyIndex', 'currentPropertyReports', 'currentReportIndex'
    ]);

    const total      = parseInt(data.totalUrls) || 0;
    const crawled    = parseInt(data.crawledUrls) || 0;
    const found      = parseInt(data.cumulativeUrlLength) || 0;
    const isPaused   = !!data.isPaused;
    const propIdx    = parseInt(data.currentPropertyIndex) || 0;
    const propTotal  = total;
    const repIdx     = parseInt(data.currentReportIndex) || 0;
    const repTotal   = parseInt(data.currentPropertyReports) || 0;
    const property   = data.currentProperty || '—';
    const pct        = total > 0 ? Math.round((crawled / total) * 100) : 0;

    // Big number
    document.getElementById('bigFound').textContent = found;

    // Property progress
    document.getElementById('statPropCurrent').textContent = propIdx || '—';
    document.getElementById('statPropTotal').textContent   = propTotal || '—';

    // Report progress within current property
    document.getElementById('statRepCurrent').textContent = repIdx || '—';
    document.getElementById('statRepTotal').textContent   = repTotal || '—';

    // Current property label (truncate long URLs)
    const shortProp = property.replace(/^https?:\/\//, '').replace(/\/$/, '');
    document.getElementById('currentPropertyLabel').textContent =
      shortProp.length > 38 ? '…' + shortProp.slice(-36) : shortProp;

    // Overall bar
    document.getElementById('progressFill').style.width = `${pct}%`;
    document.getElementById('progressText').textContent = total > 0 ? `${crawled} / ${total} properties` : '—';
    document.getElementById('progressPct').textContent  = total > 0 ? `${pct}%` : '';

    // Report bar within property
    const repPct = repTotal > 0 ? Math.round((repIdx / repTotal) * 100) : 0;
    document.getElementById('reportFill').style.width = `${repPct}%`;

    document.getElementById('pauseScraping').style.display  = isPaused ? 'none'        : 'inline-flex';
    document.getElementById('resumeScraping').style.display = isPaused ? 'inline-flex' : 'none';
  }

  setInterval(refreshProgress, 3000);

  // ── Exports ────────────────────────────────────────────────────────────────
  document.getElementById('exportInitialUrlsCsv').addEventListener('click', async () => {
    const { initialUrls } = await chrome.storage.local.get(['initialUrls']);
    if (!initialUrls?.length) return alert('No URLs to export.');
    const dt = new Date().toISOString().replace(/[:.-]/g, '');
    downloadBlob(initialUrls.join('\n'), `gscUrls-${dt}.csv`, 'text/csv');
  });

  document.getElementById('exportScrapedDataCsv').addEventListener('click', async () => {
    const { scrapedData } = await chrome.storage.local.get(['scrapedData']);
    if (!scrapedData?.length) return alert('No scraped data yet.');
    const dt = new Date().toISOString().replace(/[:.-]/g, '');
    downloadBlob(toCsv(scrapedData), `gscScrape-${dt}.csv`, 'text/csv');
  });

  // ── Reset ──────────────────────────────────────────────────────────────────
  document.getElementById('clearAll').addEventListener('click', async () => {
    chrome.runtime.sendMessage({ action: 'stopScraping' }, () => {});
    await chrome.storage.local.clear();
    showPage(1);
    document.querySelectorAll('.option').forEach(o => o.classList.remove('selected'));
    document.getElementById('opt-gsc').classList.add('selected');
  });
});

// ── Utility: download via chrome.downloads (avoids xdg-open dialog) ────────
function downloadBlob(content, filename) {
  const dataUri = 'data:text/csv;charset=utf-8,' + encodeURIComponent(content);
  chrome.downloads.download({ url: dataUri, filename });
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

// ── Injected functions ─────────────────────────────────────────────────────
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
  const count = u => all.filter(o => o.startsWith(u) && o !== u).length;
  return all
    .filter(u => count(u) >= 5)
    .map(u => ({ u, c: count(u) }))
    .sort((a, b) => b.c - a.c)
    .map(i => i.u);
}
