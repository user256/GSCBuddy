// popup.js

document.addEventListener('DOMContentLoaded', () => {
  updateCumulativeLength();
  updateCrawlingProgress();
  // Polling mechanism to update the cumulative length and crawling progress every 5 seconds
  setInterval(() => {
    updateCumulativeLength();
    updateCrawlingProgress();
  }, 5000);
});

document.getElementById('extract').addEventListener('click', async () => {
  try {
    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractUrlsFromAllScriptTags
    }, async (results) => {
      if (results && results[0] && results[0].result) {
        const urls = results[0].result;
        document.getElementById('urlCount').textContent = `Number of URLs: ${urls.length}`;

        // Store the initial URLs in local storage for later use
        await chrome.storage.local.set({ initialUrls: urls });

        // Initialize cumulative length if not already initialized
        chrome.storage.local.get(['cumulativeUrlLength'], async (result) => {
          if (typeof result.cumulativeUrlLength === 'undefined') {
            await chrome.storage.local.set({ cumulativeUrlLength: urls.length });
            document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: ${urls.length}`;
          } else {
            document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: ${result.cumulativeUrlLength}`;
          }
        });

        // Reset the cumulative length to 0 at the end
        await chrome.storage.local.set({ cumulativeUrlLength: 0 });
        document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: 0`;
      }
    });
  } catch (error) {
    console.error('Error extracting URLs:', error);
  }
});

document.getElementById('navigate').addEventListener('click', async () => {
  try {
    chrome.storage.local.get(['initialUrls', 'cumulativeUrlLength'], async (result) => {
      if (result.initialUrls && result.initialUrls.length > 0) {
        const sortedUrls = result.initialUrls.sort((a, b) => a.length - b.length);
        const cumulativeLength = result.cumulativeUrlLength || 0;

        // Send message to background script to start scraping
        chrome.runtime.sendMessage({
          action: "startScraping",
          urls: sortedUrls,
          initialCumulativeLength: cumulativeLength
        }).catch(error => {
          console.error('Error sending message to background script:', error);
        });
      } else {
        alert('No URLs extracted. Please extract URLs first.');
      }
    });
  } catch (error) {
    console.error('Error navigating URLs:', error);
  }
});

document.getElementById('exportInitialUrlsCsv').addEventListener('click', async () => {
  try {
    chrome.storage.local.get(['initialUrls'], (result) => {
      if (result.initialUrls && result.initialUrls.length > 0) {
        const datetime = new Date().toISOString().replace(/[:.-]/g, '');
        exportToCsv(result.initialUrls, `gscScrape-${datetime}.csv`);
      } else {
        alert('No initial URLs to export. Please extract URLs first.');
      }
    });
  } catch (error) {
    console.error('Error exporting initial URLs:', error);
  }
});

document.getElementById('exportScrapedDataCsv').addEventListener('click', async () => {
  try {
    chrome.storage.local.get(['scrapedData'], (result) => {
      if (result.scrapedData && result.scrapedData.length > 0) {
        const datetime = new Date().toISOString().replace(/[:.-]/g, '');
        exportScrapedDataToCsv(result.scrapedData, `gscScrape-${datetime}.csv`);
      } else {
        alert('No scraped data to export. Please navigate URLs first.');
      }
    });
  } catch (error) {
    console.error('Error exporting scraped data:', error);
  }
});

// Function to update the cumulative length
async function updateCumulativeLength() {
  chrome.storage.local.get(['cumulativeUrlLength'], (result) => {
    if (result.cumulativeUrlLength !== undefined) {
      document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: ${result.cumulativeUrlLength}`;
    }
  });
}

// Function to update the crawling progress
async function updateCrawlingProgress() {
  chrome.storage.local.get(['totalUrls', 'crawledUrls'], (result) => {
    if (result.totalUrls !== undefined && result.crawledUrls !== undefined) {
      document.getElementById('crawlingProgress').textContent = `Crawled: ${result.crawledUrls} / ${result.totalUrls}`;
    }
  });
}

function extractUrlsFromAllScriptTags() {
  const scriptTags = document.querySelectorAll('script');
  const urls = [];

  scriptTags.forEach(scriptTag => {
    const scriptContent = scriptTag.innerHTML;
    if (scriptContent.includes('AF_initDataCallback') && scriptContent.includes('favicons')) {
      const dataMatch = scriptContent.match(/data:\s*(\[\[.*?\]\]),\s*sideChannel/);
      if (dataMatch) {
        let jsonString = dataMatch[1];
        jsonString = jsonString.replace(/\\u003d/g, '=').replace(/\\u0026/g, '&');
        try {
          const data = JSON.parse(jsonString);
          data.forEach(subArray => {
            subArray.forEach(item => {
              if (item[0] && typeof item[0] === 'string' && item[0].startsWith('http')) {
                urls.push(item[0]);
              }
            });
          });
        } catch (error) {
          console.error('Failed to parse data:', error);
        }
      }
    }
  });
  return urls;
}

function exportToCsv(urls, filename) {
  const csvContent = "data:text/csv;charset=utf-8," + urls.map(e => e).join("\n");
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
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
