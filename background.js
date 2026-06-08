// background.js

chrome.runtime.onInstalled.addListener(() => {
  console.log("Extension installed");
});

let stopScrapingFlag = false;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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
      console.error("Error: tabId is not provided.");
      sendResponse({ success: false, error: "tabId is not provided" });
    }
  } else if (message.action === "stopScraping") {
    stopScrapingFlag = true;
    sendResponse({ success: true });
  }

  return true;
});

async function openNewTabAndNavigate(tabId, urls, initialCumulativeLength, delayValue, uId = '0') {
  if (!urls || urls.length === 0) {
    console.error('No URLs provided to navigate.');
    return;
  }

  let backoffAttempts = 0;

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
          "excluded by 'noindex' tag": "CAMYCCAC",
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

    // Track per-property progress for the popup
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
          const backoffTime = Math.min(30, Math.pow(2, backoffAttempts)) * 60 * 1000;
          console.warn(`429 detected (attempt ${backoffAttempts}). Backing off ${backoffTime / 60000} min...`);
          await wait(backoffTime);
          retry = true;
          continue;
        } else {
          backoffAttempts = 0;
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

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function waitForTabLoad(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);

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

async function checkPauseState() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['isPaused'], (result) => {
      resolve(result.isPaused);
    });
  });
}

function extractAndLogDataFromPage() {
  const pageHeading = document.querySelector('div[class="Iq9klb"]').textContent.trim();
  const rowsWithUrls = document.querySelectorAll('tr[data-rowid]');
  const data = [];

  rowsWithUrls.forEach(row => {
    const urlDiv = row.querySelector('.OOHai');
    let url = urlDiv ? urlDiv.textContent.trim() : null;
    if (url) url = url.replace(/[^\x20-\x7E]/g, '').trim();

    const lastCrawledSpan = row.querySelector('td[data-numeric-value] .PkjLuf');
    const lastCrawled = lastCrawledSpan ? lastCrawledSpan.textContent.trim() : null;

    data.push({ url, lastCrawled, pageHeading });
  });

  return data;
}

function saveResultsToFile(results) {
  const dataUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(results, null, 2));
  chrome.downloads.download({ url: dataUri, filename: 'results.json' });
}

function exportScrapedDataToCsv(data, filename) {
  if (!data || data.length === 0) return;
  const headers = Object.keys(data[0]);
  const rows = [headers.join(',')];
  for (const row of data) {
    rows.push(headers.map(h => {
      const v = row[h];
      return typeof v === 'string' ? `"${v.replace(/"/g, '""')}"` : v;
    }).join(','));
  }
  const dataUri = 'data:text/csv;charset=utf-8,' + encodeURIComponent(rows.join('\n'));
  chrome.downloads.download({ url: dataUri, filename });
}
