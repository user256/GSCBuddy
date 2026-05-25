// popup.js

document.addEventListener('DOMContentLoaded', async () => {
  // Get the active tab and store its ID in chrome.storage.local
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTabId = activeTab ? activeTab.id : null;

  updateCumulativeLength();
  updateCrawlingProgress();
  updateUrlCountVisibility();

  const useDefaultValuesCheckbox = document.getElementById('useDefaultValues');
  const checkboxLabel = document.getElementById('checkboxLabel');
  const priorityUrlPathsLabel = document.getElementById('priorityUrlPathsLabel');
  const loadPastedUrlsButton = document.getElementById('loadPastedUrlsButton');

  useDefaultValuesCheckbox.addEventListener('change', function() {
    if (this.checked) {
      checkboxLabel.style.display = 'none';
      priorityUrlPathsLabel.style.display = 'none';
    } else {
      checkboxLabel.style.display = 'block';
      priorityUrlPathsLabel.style.display = 'block';
    }
  });

  checkboxLabel.style.display = useDefaultValuesCheckbox.checked ? 'none' : 'block';
  priorityUrlPathsLabel.style.display = useDefaultValuesCheckbox.checked ? 'none' : 'block';

  setInterval(() => {
    updateCumulativeLength();
    updateCrawlingProgress();
  }, 5000);

  if (loadPastedUrlsButton) {
    loadPastedUrlsButton.addEventListener('click', async () => {
      const priorityUrlsText = document.getElementById('priorityUrlPaths').value.trim();
      const priorityUrls = priorityUrlsText ? priorityUrlsText.split('\n').map(url => url.trim()).filter(url => url) : [];

      if (priorityUrls.length > 0) {
        try {
          const result = await chrome.storage.local.get(['initialUrls']);
          let existingUrls = result.initialUrls || [];
          existingUrls = priorityUrls.concat(existingUrls);
          await chrome.storage.local.set({ initialUrls: existingUrls });
          document.getElementById('urlCount').textContent = `Number of URLs: ${existingUrls.length}`;
          updateUrlCountVisibility();
        } catch (error) {
          console.error('Error updating URL list:', error);
        }
      } else {
        alert('No URLs pasted. Please paste URLs into the textarea.');
      }
    });
  } else {
    console.error('Load Pasted URLs button not found in the DOM.');
  }

  // Add handler for grabbing properties from Search Console left navigation
  const grabPropertiesBtn = document.getElementById('grabProperties');
  if (grabPropertiesBtn) {
    grabPropertiesBtn.addEventListener('click', async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab) return alert('No active tab found');

        const results = await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          func: extractPropertiesFromPage
        });

        const props = results && results[0] && results[0].result ? results[0].result : [];
        const filterValue = (document.getElementById('propertyFilter')?.value || '').trim().toLowerCase();

        const filtered = filterValue
          ? props.filter(p => p.resourceId.toLowerCase().includes(filterValue))
          : props;

        if (filtered.length === 0) return alert('No properties found with that filter.');

        // Save just the resource ids (strings) into initialUrls for navigation
        const resourceIds = filtered.map(p => p.resourceId);
        await chrome.storage.local.set({ initialUrls: resourceIds });
        document.getElementById('urlCount').textContent = `Number of URLs: ${resourceIds.length}`;
        await chrome.storage.local.set({ cumulativeUrlLength: 0 });
        document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: 0`;

        updateUrlCountVisibility();
        await chrome.storage.local.set({
          navigateVisible: true,
          exportInitialUrlsCsvVisible: true,
          exportScrapedDataCsvVisible: true,
          checkboxLabelVisible: true,
          clearAllVisible: true
        });
        showButtons();
      } catch (err) {
        console.error('Error grabbing properties:', err);
        alert('Failed to grab properties. See console for details.');
      }
    });
  }
});

// Event listener to load the pasted URLs into the scraping queue
document.getElementById('loadPastedUrlsButton').addEventListener('click', async () => {
  const priorityUrlsText = document.getElementById('priorityUrlPaths').value.trim();
  if (priorityUrlsText) {
    const priorityUrls = priorityUrlsText.split('\n').map(url => url.trim()).filter(url => url);

    try {
      const result = await chrome.storage.local.get(['initialUrls']);
      let existingUrls = result.initialUrls || [];
      existingUrls = priorityUrls.concat(existingUrls); // Add pasted URLs to the front of the queue
      await chrome.storage.local.set({ initialUrls: existingUrls });
      document.getElementById('urlCount').textContent = `Number of URLs: ${existingUrls.length}`;
      updateUrlCountVisibility();
      showButtons(); // Call showButtons() after updating initialUrls
    } catch (error) {
      console.error('Error updating URL list:', error);
    }
  } else {
    alert('No URLs pasted. Please paste URLs into the textarea.');
  }
});

// Function to update the crawling progress
async function updateCrawlingProgress() {
  chrome.storage.local.get(['totalUrls', 'crawledUrls'], (result) => {
    if (result.totalUrls !== undefined && result.crawledUrls !== undefined) {
      document.getElementById('crawlingProgress').textContent = `Crawled: ${result.crawledUrls} / ${result.totalUrls}`;
    }
  });
}

document.getElementById('pauseScraping').addEventListener('click', async () => {
  try {
    await chrome.storage.local.set({ isPaused: true });
    document.getElementById('pauseScraping').style.display = 'none';
    document.getElementById('resumeScraping').style.display = 'block';
  } catch (error) {
    console.error('Error pausing scraping:', error);
  }
});

document.getElementById('resumeScraping').addEventListener('click', async () => {
  try {
    await chrome.storage.local.set({ isPaused: false });
    document.getElementById('pauseScraping').style.display = 'block';
    document.getElementById('resumeScraping').style.display = 'none';
  } catch (error) {
    console.error('Error resuming scraping:', error);
  }
});

document.getElementById('scrapeUrls').addEventListener('click', async () => {
  resetCrawledValue();
  try {
    // Retrieve the activeTabId from chrome.storage.local
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTabId = activeTab ? activeTab.id : null;

    if (!activeTabId) {
      console.error('Error: activeTabId is not defined.');
      return;
    }

    let uId = '0';
    if (activeTab && activeTab.url) {
      const match = activeTab.url.match(/\/u\/(\d+)\//);
      if (match) {
        uId = match[1];
      }
    }

    // Store the activeTabId in chrome.storage.local for later use
    await chrome.storage.local.set({ activeTabId });

    // Use the stored activeTabId to update the tab
    await chrome.tabs.update(activeTabId, { url: `https://search.google.com/u/${uId}/search-console` });

    chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo, tab) {
      if (tabId === activeTabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);

        chrome.scripting.executeScript({
          target: { tabId: activeTabId },
          func: extractUrlsFromAllScriptTags
        }, async (results) => {
          if (results && results[0] && results[0].result) {
            const urls = results[0].result;
            document.getElementById('urlCount').textContent = `Number of URLs: ${urls.length}`;

            await chrome.storage.local.set({ initialUrls: urls });
            await chrome.storage.local.remove('lastUrlIndex'); // reset resume progress           

            chrome.storage.local.get(['cumulativeUrlLength'], async (result) => {
              if (typeof result.cumulativeUrlLength === 'undefined') {
                await chrome.storage.local.set({ cumulativeUrlLength: urls.length });
                document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: ${urls.length}`;
              } else {
                document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: ${result.cumulativeUrlLength}`;
              }
            });

            await chrome.storage.local.set({ cumulativeUrlLength: 0 });
            document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: 0`;

            updateUrlCountVisibility();
            await chrome.storage.local.set({
              navigateVisible: true,
              exportInitialUrlsCsvVisible: true,
              exportScrapedDataCsvVisible: true,
              checkboxLabelVisible: true,
              clearAllVisible: true
            });
            showButtons();
          }
        });
      }
    });
  } catch (error) {
    console.error('Error scraping URLs:', error);
  }
});

document.getElementById('scrapeXmlSitemap').addEventListener('click', async () => {
  resetCrawledValue();
  try {
    const sitemapUrl = prompt('Enter the URL of the sitemap:', 'https://www.casino.org/sitemap.xml');
    if (sitemapUrl) {
      let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      // Navigate the current tab to the specified sitemap URL
      await chrome.tabs.update(tab.id, { url: sitemapUrl });

      // Wait for the tab to complete loading
      chrome.tabs.onUpdated.addListener(function listener(tabId, changeInfo, tab) {
        if (tabId === tab.id && changeInfo.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);

          chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: extractUrlsFromSitemap
          }, async (results) => {
            if (results && results[0] && results[0].result) {
              const parentUrls = results[0].result;
              console.log('Parent URLs:', parentUrls);

              // Store the scraped URLs in local storage
              await chrome.storage.local.set({ initialUrls: parentUrls });

              // Update the URL count and cumulative length
              document.getElementById('urlCount').textContent = `Number of URLs: ${parentUrls.length}`;
              document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: ${parentUrls.length}`;

              // Reset the cumulative length to 0
              await chrome.storage.local.set({ cumulativeUrlLength: 0 });
              document.getElementById('cumulativeUrlCount').textContent = `Cumulative Length: 0`;

              // Make buttons visible and update visibility state
              
              updateUrlCountVisibility();
              await chrome.storage.local.set({
                navigateVisible: true,
                exportInitialUrlsCsvVisible: true,
                exportScrapedDataCsvVisible: true,
                checkboxLabelVisible: true,
                clearAllVisible: true
              });
			  showButtons();
            }
          });
        }
      });
    }
  } catch (error) {
    console.error('Error scraping XML Sitemap:', error);
  }
});

// Update showButtons to handle pause and resume button visibility
function showButtons() {
  chrome.storage.local.get(['initialUrls', 'isPaused'], (result) => {
    const urlsCount = result.initialUrls ? result.initialUrls.length : 0;

    // Show/hide the navigate button
    document.getElementById('navigate').style.display = urlsCount > 0 ? 'block' : 'none';

    // Show/hide the export buttons
    document.getElementById('exportInitialUrlsCsv').style.display = urlsCount > 0 ? 'block' : 'none';
    document.getElementById('exportScrapedDataCsv').style.display = urlsCount > 0 ? 'block' : 'none';

    // Show/hide the checkbox label
    document.getElementById('checkboxLabel').style.display = urlsCount > 0 ? 'block' : 'none';

    // Show/hide the clear all button
    document.getElementById('clearAll').style.display = urlsCount > 0 ? 'block' : 'none';

    // Toggle visibility of pause/resume buttons based on the isPaused state
    if (urlsCount > 0) {
      if (result.isPaused) {
        document.getElementById('pauseScraping').style.display = 'none';
        document.getElementById('resumeScraping').style.display = 'block';
      } else {
        document.getElementById('pauseScraping').style.display = 'block';
        document.getElementById('resumeScraping').style.display = 'none';
      }
    } else {
      document.getElementById('pauseScraping').style.display = 'none';
      document.getElementById('resumeScraping').style.display = 'none';
    }

    // Update the visibility state in Chrome storage
    chrome.storage.local.set({
      navigateVisible: urlsCount > 0,
      exportInitialUrlsCsvVisible: urlsCount > 0,
      exportScrapedDataCsvVisible: urlsCount > 0,
      checkboxLabelVisible: urlsCount > 0,
      clearAllVisible: urlsCount > 0,
      pauseScrapingVisible: urlsCount > 0 && !result.isPaused,
      resumeScrapingVisible: urlsCount > 0 && result.isPaused
    });
  });
}


// Update the visibility of elements based on the URL count
function updateUrlCountVisibility() {
  chrome.storage.local.get(['initialUrls'], (result) => {
    const urlsCount = result.initialUrls ? result.initialUrls.length : 0;
    document.getElementById('urlCount').textContent = `Number of URLs: ${urlsCount}`;
    showButtons();
  });
}

// Function to reset the crawled value
function resetCrawledValue() {
  chrome.storage.local.set({ crawledUrls: 0, totalUrls: 0 }, () => {
    document.getElementById('crawlingProgress').textContent = 'Crawled: 0 / 0';
  });
}

document.getElementById('clearAll').addEventListener('click', async () => {
  try {
    // Send a message to stop the scraping process
    chrome.runtime.sendMessage({ action: 'stopScraping' }, (response) => {
      if (chrome.runtime.lastError) {
        console.error('Runtime error:', chrome.runtime.lastError.message);
      } else if (response && response.success) {
        console.log('Scraping stopped successfully.');
      } else {
        console.error('Error stopping scraping:', response?.error || 'Unknown error');
      }
    });

    // Set the scraping state to paused and clear all data in storage
    await chrome.storage.local.set({ isPaused: true });
    await chrome.storage.local.remove('lastUrlIndex'); // <- remove resume progress
    await chrome.storage.local.clear();

    // Reset UI elements
    document.getElementById('urlCount').textContent = 'Number of URLs: 0';
    document.getElementById('cumulativeUrlCount').textContent = 'Cumulative Length: 0';
    document.getElementById('crawlingProgress').textContent = 'Crawled: 0 / 0';

    // Hide all buttons and elements
    await chrome.storage.local.set({
      navigateVisible: false,
      exportInitialUrlsCsvVisible: false,
      exportScrapedDataCsvVisible: false,
      checkboxLabelVisible: false,
      clearAllVisible: false,
      pauseScrapingVisible: false,
      resumeScrapingVisible: false
    });

    // Update UI visibility
    updateUrlCountVisibility();
  } catch (error) {
    console.error('Error clearing all data:', error);
  }
});


document.getElementById('useDefaultValues').addEventListener('change', function() {
  const checkboxLabel = document.getElementById('checkboxLabel');
  if (this.checked) {
    checkboxLabel.style.display = 'none';
  } else {
    checkboxLabel.style.display = 'block';
  }
});

// Initial setup to hide/show the label based on the checkbox state
document.addEventListener('DOMContentLoaded', () => {
  const checkboxLabel = document.getElementById('checkboxLabel');
  const useDefaultValuesCheckbox = document.getElementById('useDefaultValues');
  checkboxLabel.style.display = useDefaultValuesCheckbox.checked ? 'none' : 'block';
});

// Function to handle the scraping process
document.getElementById('navigate').addEventListener('click', async () => {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let uId = '0';
    if (activeTab && activeTab.url) {
      const match = activeTab.url.match(/\/u\/(\d+)\//);
      if (match) {
        uId = match[1];
      }
    }

    await chrome.storage.local.set({ isPaused: false });
    const delayInput = document.getElementById('navigationDelay');
    const delayValue = delayInput ? parseInt(delayInput.value, 10) * 1000 : 5000;

    const priorityUrlsText = document.getElementById('priorityUrlPaths').value.trim();
    const priorityUrls = priorityUrlsText ? priorityUrlsText.split('\n').map(url => url.trim()).filter(url => url) : [];

    chrome.storage.local.get(['initialUrls', 'cumulativeUrlLength'], async (result) => {
      let urls = result.initialUrls || [];

      if (priorityUrls.length > 0) {
        urls = priorityUrls.concat(urls);
      }

      if (urls.length > 0) {
        const cumulativeLength = result.cumulativeUrlLength || 0;

        // Open a new window starting with the first URL
        chrome.windows.create({ url: urls[0], focused: true }, async (newWindow) => {
          const tabId = newWindow.tabs[0].id;

          // Store the tab ID for later use
          await chrome.storage.local.set({ activeTabId: tabId });

          // Start the scraping process from the first URL
          chrome.runtime.sendMessage({
            action: "startScraping",
            tabId: tabId,
            urls: urls,
            initialCumulativeLength: cumulativeLength,
            delay: delayValue,
            uId: uId
          }, (response) => {
            if (chrome.runtime.lastError) {
              console.error('Runtime error:', chrome.runtime.lastError.message);
            } else if (response && response.success) {
              console.log('Navigation started successfully');
            } else {
              console.error('Error in navigation:', response?.error || 'Unknown error');
            }
          });
        });

      } else {
        alert('No URLs provided. Please extract or paste URLs first.');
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
        alert('No initial URLs to export. Please scrape URLs first.');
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
        alert('No scraped data to export. Please scrape URLs first.');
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

// Extract properties (resource_id values) from Search Console left navigation
function extractPropertiesFromPage() {
  const anchors = Array.from(document.querySelectorAll('a[href*="resource_id="]'));
  const props = [];

  anchors.forEach(a => {
    try {
      const href = a.getAttribute('href') || '';
      const url = new URL(href, window.location.origin);
      const encoded = url.searchParams.get('resource_id') || '';
      if (!encoded) return;
      // decode once (if encoded) and trim
      const resourceId = decodeURIComponent(encoded).trim();
      const label = (a.textContent || '').trim();
      // avoid duplicates
      if (!props.find(p => p.resourceId === resourceId)) {
        props.push({ resourceId, label });
      }
    } catch (e) {
      // ignore invalid hrefs
    }
  });

  // If nothing found, attempt to parse visible nav items text as fallback
  if (props.length === 0) {
    const navItems = Array.from(document.querySelectorAll('div, span')).map(n => n.textContent || '');
    // no-op fallback
  }

  return props;
}

function extractUrlsFromSitemap() {
  const locElements = document.querySelectorAll('loc');
  const urls = Array.from(locElements).map(loc => loc.textContent);

  // Function to determine the number of child URLs for a given URL
  function getChildCount(url, allUrls) {
    return allUrls.filter(otherUrl => otherUrl.startsWith(url) && otherUrl !== url).length;
  }

  // Function to determine if a URL is a parent to 5 or more URLs
  function isParentUrl(url, allUrls) {
    const childCount = getChildCount(url, allUrls);
    return childCount >= 5;
  }

  // Filter the list to include only parent URLs with 5 or more children
  const parentUrls = urls
    .filter(url => isParentUrl(url, urls))
    .map(url => ({ url, childCount: getChildCount(url, urls) }))
    .sort((a, b) => b.childCount - a.childCount)
    .map(item => item.url);

  console.log(parentUrls); // Log the parent URLs to the console
  return parentUrls;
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
