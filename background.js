// background.js
chrome.runtime.onInstalled.addListener(() => {
  console.log("Extension installed");
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "startScraping") {
    openNewTabAndNavigate(message.urls, message.initialCumulativeLength);
  }
});

async function openNewTabAndNavigate(urls, initialCumulativeLength) {
  const suffixes = [
    "&item_key=CAMYByAC", "&item_key=CAMYDSAC", "&item_key=CAMYCCAC",
    "&item_key=CAMYGCAC", "&item_key=CAMYCyAC", "&item_key=CAMYDiAC",
    "&item_key=CAMYNCAC", "&item_key=CAMYMyAC", "&item_key=CAMYEyAC",
    "&item_key=CAMYFCAC", "&item_key=CAMYFyAC", "&item_key=CAMYFiAC",
    "&item_key=CAMYECAC", "&item_key=CAMYBCAD"
  ];

  // Open a new tab
  let tab;
  try {
    tab = await chrome.tabs.create({ url: 'about:blank' });
    if (!tab || !tab.id) {
      throw new Error('Failed to create a new tab');
    }
  } catch (error) {
    console.error('Error creating new tab:', error);
    return;
  }

  const results = {};
  let cumulativeLength = initialCumulativeLength;
  let scrapedData = [];
  let totalUrls = urls.length;
  let crawledUrls = 0;

  for (let url of urls) {
    results[url] = [];
    for (let suffix of suffixes) {
      const formattedUrl = `https://search.google.com/u/1/search-console/index/drilldown?resource_id=${encodeURIComponent(url)}${suffix}`;

      // Update the new tab URL
      await chrome.tabs.update(tab.id, { url: formattedUrl });

      // Wait for 5 seconds before extracting data
      await new Promise(resolve => setTimeout(resolve, 5000));

      // Extract data and store it
      const data = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractAndLogDataFromPage
      });

      if (data && data[0] && data[0].result) {
        results[url].push(...data[0].result);
        scrapedData.push(...data[0].result);

        // Update the cumulative length
        cumulativeLength += data[0].result.length;

        // Store the scraped data and cumulative length in local storage
        await chrome.storage.local.set({ scrapedData, cumulativeUrlLength: cumulativeLength });
      }
    }
    crawledUrls++;
    await chrome.storage.local.set({ totalUrls, crawledUrls });
  }

  // Save results to a file
  saveResultsToFile(results);

  // Automatically export the data to CSV
  exportScrapedDataToCsv(scrapedData, 'scraped_data.csv');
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
    const url = urlDiv ? urlDiv.textContent.trim() : null;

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
  const url = URL.createObjectURL(blob);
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
