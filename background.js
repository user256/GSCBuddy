// background.js

chrome.runtime.onInstalled.addListener(() => {
  console.log("Extension installed");
});

let stopScrapingFlag = false;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log(message);

  if (message.action === "startScraping") {
    stopScrapingFlag = false;
    console.log("Tab ID received:", message.tabId);
    if (message.tabId) {
      openNewTabAndNavigate(message.tabId, message.urls, message.initialCumulativeLength, message.delay, message.uId)
        .then(() => sendResponse({ success: true }))
        .catch(error => {
          console.error('Error during navigation:', error);
          sendResponse({ success: false, error: error.message });
        });
    } else {
      sendResponse({ success: false, error: "tabId is not provided" });
    }

  } else if (message.action === "stopScraping") {
    stopScrapingFlag = true;
    sendResponse({ success: true });

  } else if (message.action === "scrapeTab") {
    const funcMap = {
      extractUrlsFromAllScriptTags,
      extractPropertiesFromPage,
      extractUrlsFromSitemap,
    };
    const func = funcMap[message.func];
    if (!func) { sendResponse({ ok: true }); return true; }

    // Write a "pending" marker so the popup knows a scrape is in flight
    chrome.storage.local.set({ scrapeTabResult: null, scrapeTabDone: false });
    sendResponse({ ok: true }); // respond immediately — popup will poll storage

    chrome.tabs.create({ url: message.url, active: false }, (tab) => {
      chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo) {
        if (tabId !== tab.id || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);
        chrome.scripting.executeScript(
          { target: { tabId: tab.id }, func },
          (results) => {
            chrome.tabs.remove(tab.id);
            // Store result so popup can pick it up whenever it (re-)opens
            chrome.storage.local.set({
              scrapeTabResult: results?.[0]?.result || [],
              scrapeTabDone: true
            });
          }
        );
      });
    });
  }

  return true;
});

async function openNewTabAndNavigate(tabId, urls, initialCumulativeLength, delayValue, uId = '0') {
  if (!urls || urls.length === 0) {
    console.error('No URLs provided to navigate.');
    return;
  }

  let backoffAttempts = 0; // ← Tracks consecutive 429s

  const results = {};
  let cumulativeLength = initialCumulativeLength || 0;
  let scrapedData = [];
  const totalUrls = urls.length;
  await chrome.storage.local.set({ totalUrls });

  const gscResourceUrls = urls.map(url =>
    `https://search.google.com/u/${uId}/search-console/index?resource_id=${encodeURIComponent(url)}`
  );

  const lastState = await chrome.storage.local.get(['lastUrlIndex']);
  let urlCounter = lastState.lastUrlIndex || 0;

  for (let i = urlCounter; i < gscResourceUrls.length; i++) {
    if (stopScrapingFlag) break;

    const gscUrl = gscResourceUrls[i];
    await chrome.tabs.update(tabId, { url: gscUrl });
    await waitForTabLoad(tabId);
    await wait(delayValue);

    while (await checkPauseState()) await wait(1000);

    const suffixesResult = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const reasonSuffixMap = {
          "blocked due to access forbidden (403)": "CAMYMyAC",
          "excluded by ‘noindex’ tag": "CAMYCCAC",
          "page with redirect": "CAMYCyAC",
          "blocked by robots.txt": "CAMYByAC",
          "alternate page with proper canonical tag": "CAMYGCAC",
          "not found (404)": "CAMYDSAC",
          "duplicate without user-selected canonical": "CAMYDyAC",
          "soft 404": "CAMYDiAC",
          "server error (5xx)": "CAMYEyAC",
          "blocked due to other 4xx issue": "CAMYNCAC",
          "redirect error": "CAMYFCAC",
          "crawled - currently not indexed": "CAMYFyAC",
          "discovered - currently not indexed": "CAMYFiAC",
          "duplicate, google chose different canonical than user": "CAMYECAC"
        };

        const suffixes = [];
        const rows = document.querySelectorAll('table.i3WFpf tbody tr[data-rowid]');
        rows.forEach(row => {
          const reason = row.cells[0]?.getAttribute('data-string-value') || '';
          const count = parseInt(row.cells[4]?.getAttribute('data-numeric-value') || '0', 10);
          if (reasonSuffixMap[reason] && count > 0) {
            suffixes.push(reasonSuffixMap[reason]);
          }
        });

        return suffixes;
      }
    });

    const suffixes = suffixesResult?.[0]?.result || [];
    const propertyName = new URL(gscUrl).searchParams.get('resource_id') || gscUrl;
    await chrome.storage.local.set({
      currentProperty: propertyName,
      currentPropertyIndex: i + 1,
      currentPropertyReports: suffixes.length,
      currentReportIndex: 0,
    });

    for (let j = 0; j < suffixes.length; j++) {
      if (stopScrapingFlag) break;
      await chrome.storage.local.set({ currentReportIndex: j + 1 });

      const encodedResourceId = new URL(gscUrl).searchParams.get('resource_id');
      const drillUrl = `https://search.google.com/u/${uId}/search-console/index/drilldown?resource_id=${encodeURIComponent(encodedResourceId)}&item_key=${suffixes[j]}`;

      let retry = true;

      while (retry) {
        retry = false;

        await chrome.tabs.update(tabId, { url: drillUrl });
        await waitForTabLoad(tabId);
        await wait(delayValue);

        while (await checkPauseState()) await wait(1000);

        const is429 = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const bodyText = document.body.innerText || '';
            const titleText = document.title || '';
            return (
              bodyText.includes("Too Many Requests") ||
              titleText.includes("429") ||
              document.querySelector("main#af-error-container") !== null
            );
          }
        });


        if (is429?.[0]?.result) {
          backoffAttempts++;
          const backoffTime = Math.min(30, Math.pow(2, backoffAttempts)) * 60 * 1000; // exponential, capped at 30 mins
          console.warn(`429 error detected (attempt ${backoffAttempts}). Backing off for ${backoffTime / 60000} min...`);
          await wait(backoffTime);
          retry = true;
          continue;
        } else {
          backoffAttempts = 0; // reset on success
        }

        const data = await chrome.scripting.executeScript({
          target: { tabId },
          func: extractAndLogDataFromPage
        });

        if (data?.[0]?.result) {
          results[gscUrl] = results[gscUrl] || [];
          results[gscUrl].push(...data[0].result);
          scrapedData.push(...data[0].result);
          cumulativeLength += data[0].result.length;
          await chrome.storage.local.set({ scrapedData, cumulativeUrlLength: cumulativeLength });
        }
      }
    }
    await chrome.storage.local.set({ crawledUrls: i + 1, lastUrlIndex: i });
  }



  if (!stopScrapingFlag) {
    saveResultsToFile(results);
    exportScrapedDataToCsv(scrapedData, 'scraped_data.csv');
    await chrome.storage.local.remove(['lastUrlIndex']);
  }
}

// Utility wait function
function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Wait for a tab to finish loading, with a timeout fallback
function waitForTabLoad(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(); // proceed anyway after timeout
    }, timeoutMs);

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);

    // Also check if the tab is already complete
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (tab.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    });
  });
}

// Function to check if the scraping process should be paused
async function checkPauseState() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['isPaused'], (result) => {
      resolve(result.isPaused);
    });
  });
}

function extractAndLogDataFromPage() {
  // Get the page heading (assuming there's only one with role="heading")
  const pageHeading = document.querySelector('div[class="Iq9klb"]').textContent.trim();

  // Select all table rows with data
  const rowsWithUrls = document.querySelectorAll('tr[data-rowid]');

  // Array to store the extracted data as objects
  const data = [];

  rowsWithUrls.forEach(row => {
    // Extract URL
    const urlDiv = row.querySelector('.OOHai');
    let url = urlDiv ? urlDiv.textContent.trim() : null;

    // Remove any unwanted characters using a regular expression
    if (url) {
      url = url.replace(/[^\x20-\x7E]/g, '').trim(); // Remove non-ASCII characters
    }

    // Extract Last Crawled Date
    const lastCrawledSpan = row.querySelector('td[data-numeric-value] .PkjLuf');
    const lastCrawled = lastCrawledSpan ? lastCrawledSpan.textContent.trim() : null;

    // Create a data object and push to the array
    const rowData = {
      url: url,
      lastCrawled: lastCrawled,
      pageHeading: pageHeading
    };

    data.push(rowData);
    console.log(rowData); // Log the data to the console
  });

  return data;
}

// ── Page-injection functions (referenced by scrapeTab handler) ────────────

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

function saveResultsToFile(results) {
  const jsonString = JSON.stringify(results, null, 2);
  const dataUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(jsonString);
  chrome.downloads.download({
    url: dataUri,
    filename: 'results.json'
  });
}

function exportScrapedDataToCsv(data, filename) {
  if (!data || data.length === 0) return;
  const csvRows = [];
  const headers = Object.keys(data[0]);
  csvRows.push(headers.join(','));

  for (const row of data) {
    const values = headers.map(header => {
      const val = row[header];
      return typeof val === 'string' ? `"${val.replace(/"/g, '""')}"` : val;
    });
    csvRows.push(values.join(','));
  }

  const csvContent = csvRows.join('\n');
  const dataUri = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csvContent);
  chrome.downloads.download({
    url: dataUri,
    filename: filename
  });
}
