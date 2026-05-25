// background.js

chrome.runtime.onInstalled.addListener(() => {
  console.log("Extension installed");
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "startScraping") {
    console.log("Tab ID received:", message.tabId);
    
    if (message.tabId) {
      openNewTabAndNavigate(message.tabId, message.urls, message.initialCumulativeLength, message.delay, message.uId);
    } else {
      console.error("Error: tabId is not provided.");
    }
  }
});

let stopScrapingFlag = false;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log(message)
  if (message.action === "startScraping") {
    stopScrapingFlag = false;  // Reset the stop flag when starting a new scraping session
    console.log("Tab ID received:", message.tabId);

    if (message.tabId) {
      openNewTabAndNavigate(message.tabId, message.urls, message.initialCumulativeLength, message.delay, message.uId)
        .then(() => {
          sendResponse({ success: true });
        })
        .catch(error => {
          console.error('Error during navigation:', error);
          sendResponse({ success: false, error: error.message });
        });
    } else {
      console.error("Error: tabId is not provided.");
      sendResponse({ success: false, error: "tabId is not provided" });
    }
  } else if (message.action === "stopScraping") {
    stopScrapingFlag = true;  // Set the flag to stop scraping
    sendResponse({ success: true });
  }

  return true;  // Indicates that the response will be sent asynchronously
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

    for (let j = 0; j < suffixes.length; j++) {
      if (stopScrapingFlag) break;

      const encodedResourceId = new URL(gscUrl).searchParams.get('resource_id');
      const drillUrl = `https://search.google.com/u/${uId}/search-console/index/drilldown?resource_id=${encodeURIComponent(encodedResourceId)}&item_key=${suffixes[j]}`;

      let retry = true;

      while (retry) {
        retry = false;

        await chrome.tabs.update(tabId, { url: drillUrl });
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
    await chrome.storage.local.set({ crawledUrls: `${i + 1} / ${gscResourceUrls.length}` });
    await chrome.storage.local.set({ lastUrlIndex: i });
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

function saveResultsToFile(results) {
  const blob = new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'results.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function exportScrapedDataToCsv(data, filename) {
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
  const blob = new Blob([csvContent], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
