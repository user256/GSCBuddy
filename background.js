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
  } else if (message.action === "startIndexing") {
    stopScrapingFlag = false;

    if (message.tabId) {
      runIndexingQueue(message.tabId, message.urls, message.property, message.delay, message.uId, message.properties)
        .then(() => sendResponse({ success: true }))
        .catch(error => {
          console.error('Error during indexing run:', error);
          sendResponse({ success: false, error: error.message });
        });
    } else {
      sendResponse({ success: false, error: "tabId is not provided" });
    }
  } else if (message.action === "startGrabData") {
    stopScrapingFlag = false;

    if (message.tabId) {
      runGrabDataQueue(message.tabId, message.urls, message.delay, message.uId)
        .then(() => sendResponse({ success: true }))
        .catch(error => {
          console.error('Error during grab data run:', error);
          sendResponse({ success: false, error: error.message });
        });
    } else {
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

// ── Bulk "Request indexing" via URL Inspection ───────────────────────────────
// Drives the inspect deep-link (?resource_id=<property>&id=<url>) one URL at a
// time, clicks Request Indexing, and waits for GSC's live test to finish
// before moving on. There is no client-side submission cap: Google's own
// "Quota Exceeded" dialog is the only thing that retires a property, since the
// real limit is undocumented and appears to vary by account and site.

// Advance to the next property after this many attempts in a row that produced
// no readable outcome — usually a silent rate-limit or a stuck page
const MAX_CONSECUTIVE_FAILURES = 2;

// Give up on an individual URL after this many attempts across properties
const MAX_URL_ATTEMPTS = 2;


async function runIndexingQueue(tabId, urls, property, delayValue, uId = '0', properties = null) {
  const allProps = (properties && properties.length) ? properties : (property ? [property] : []);
  if (!urls || urls.length === 0 || allProps.length === 0) {
    console.error('No URLs or properties provided to index.');
    return;
  }

  const queue = [...new Set(urls)];
  const results = [];           // one row per URL, once its fate is decided
  const decided = new Set();    // URLs needing no further attempts
  const urlAttempts = {};       // per-URL attempts, across properties
  let successCount = 0;
  let backoffAttempts = 0;

  // Per-day usage ledger so repeat runs on the same day respect earlier spend
  const quota = await loadQuotaState();

  await chrome.storage.local.set({
    totalUrls: queue.length, cumulativeUrlLength: 0, crawledUrls: 0,
  });

  // Property-major: stay on one property and submit URL after URL until its
  // quota dialog appears, then advance to the next property and carry on with
  // whatever is still outstanding. Properties already spent today are skipped
  // outright, and least-attempted goes first so a resumed run doesn't return
  // to one that already did its share.
  const alreadySpent = allProps.filter(p => quota.exhausted.includes(p));
  if (alreadySpent.length) {
    console.info(`Skipping ${alreadySpent.length} propert${alreadySpent.length === 1 ? 'y' : 'ies'} already at quota today: ${alreadySpent.join(', ')}`);
  }
  const propOrder = allProps
    .filter(p => !quota.exhausted.includes(p))
    .sort((a, b) => (quota.attempts[a] || 0) - (quota.attempts[b] || 0));

  outer:
  for (let pi = 0; pi < propOrder.length; pi++) {
    const prop = propOrder[pi];
    if (stopScrapingFlag) break;

    const covered = queue.filter(u => !decided.has(u) && eligibleProperties(u, allProps).includes(prop));
    if (!covered.length) continue;

    console.info(`Property ${prop}: ${covered.length} outstanding URL(s).`);
    await chrome.storage.local.set({
      currentProperty: prop,
      currentPropertyIndex: pi + 1,
      currentPropertyReports: covered.length,
      currentReportIndex: 0,
    });

    let k = 0;
    while (k < covered.length) {
      if (stopScrapingFlag) break outer;
      // No client-side cap: keep submitting through this property until Google
      // itself says stop. Only its quota dialog retires a property.
      while (await checkPauseState()) await wait(1000);

      const url = covered[k];
      await chrome.storage.local.set({ currentReportIndex: k + 1 });

      quota.attempts[prop] = (quota.attempts[prop] || 0) + 1;
      await saveQuotaState(quota);

      const outcome = await requestIndexingOnce(tabId, url, prop, delayValue, uId);

      if (outcome === 'rate-limited') {
        backoffAttempts++;
        const backoffTime = Math.min(30, Math.pow(2, backoffAttempts)) * 60 * 1000;
        console.warn(`429 detected (attempt ${backoffAttempts}). Backing off ${backoffTime / 60000} min...`);
        if (await longWait(backoffTime)) break outer;
        continue; // retry the same URL on the same property
      }
      backoffAttempts = 0;

      if (outcome === 'quota') {
        // This property is finished for the day. The current URL stays
        // outstanding and gets picked up by the next property.
        console.warn(`Quota exceeded on ${prop} after ${quota.counts[prop] || 0} submissions — advancing to next property.`);
        quota.exhausted.push(prop);
        quota.failures[prop] = 0;
        await saveQuotaState(quota);
        break;
      }

      if (outcome === 'requested') {
        successCount++;
        quota.counts[prop] = (quota.counts[prop] || 0) + 1;
        quota.failures[prop] = 0;
        await saveQuotaState(quota);
        decided.add(url);
        results.push({ url, property: prop, status: 'requested', detail: '' });
      } else if (outcome === 'not-indexable') {
        decided.add(url);
        results.push({ url, property: prop, status: 'rejected', detail: 'GSC reported the URL cannot be indexed' });
      } else {
        // No readable outcome. Leave the URL outstanding so another property
        // can try it, but give up eventually so it can't circulate forever.
        urlAttempts[url] = (urlAttempts[url] || 0) + 1;
        if (urlAttempts[url] >= MAX_URL_ATTEMPTS) {
          decided.add(url);
          results.push({ url, property: prop, status: outcome, detail: `no readable outcome after ${urlAttempts[url]} attempts` });
        }

        quota.failures[prop] = (quota.failures[prop] || 0) + 1;
        await saveQuotaState(quota);
        if (quota.failures[prop] >= MAX_CONSECUTIVE_FAILURES) {
          console.warn(`${prop}: ${quota.failures[prop]} attempts in a row with no readable outcome — advancing to next property.`);
          quota.exhausted.push(prop);
          await saveQuotaState(quota);
          break;
        }
      }

      k++;
      await saveIndexingProgress(results, successCount, decided.size - 1);
    }
  }

  // Whatever is left is quota-blocked — record it so the CSV doubles as the
  // resume list for the next reset.
  const outstanding = queue.filter(u => !decided.has(u));
  for (const u of outstanding) {
    results.push({ url: u, property: '', status: 'pending', detail: 'daily quota reached — resubmit after reset' });
  }
  await saveIndexingProgress(results, successCount, queue.length - 1);
  await chrome.storage.local.set({
    indexRunSummary: { submitted: successCount, pending: outstanding.length, date: todayKey() }
  });

  console.info(`Run finished: ${successCount} submitted, ${outstanding.length} pending.`);
  if (!stopScrapingFlag) {
    exportScrapedDataToCsv(results, `indexing_requests-${todayKey()}.csv`);
    await chrome.storage.local.remove(['lastUrlIndex']);
  }
}

// One inspect + request-indexing attempt for a single (url, property) pair.
// Returns: requested | quota | not-indexable | no-button | rate-limited | timeout | unknown
async function requestIndexingOnce(tabId, url, property, delayValue, uId) {
  // The inspect deep link 404s when `id` is a raw URL (it wants GSC's opaque
  // token), so drive the property's "Inspect any URL" search box instead.
  // The box also sits atop inspection result pages, so if the tab is already
  // on this property (URL param carries resource_id) we skip the navigation.
  const propertyUrl = `https://search.google.com/u/${uId}/search-console` +
    `?resource_id=${encodeURIComponent(property)}`;

  // Compare the decoded resource_id exactly. A substring test would be unsafe:
  // "https://milroysofsoho.com/" is a prefix of "https://milroysofsoho.com/products/",
  // so it would report a match while the tab sat on the products property and
  // we'd submit under the wrong one.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  let alreadyOnProperty = false;
  try {
    const current = new URL(tab.url);
    alreadyOnProperty = current.pathname.includes('/search-console') &&
      current.searchParams.get('resource_id') === property;
  } catch (e) { alreadyOnProperty = false; }

  if (!alreadyOnProperty) {
    await chrome.tabs.update(tabId, { url: propertyUrl });
    await waitForTabLoad(tabId);
    await wait(delayValue);
  }

  // submitInspectQuery re-checks the property against the search box's own
  // label before typing, so a stale or mis-scoped page can never take the URL
  let submitted = await chrome.scripting.executeScript({
    target: { tabId }, func: submitInspectQuery, args: [url, property]
  });
  if (submitted?.[0]?.result !== true && alreadyOnProperty) {
    // Stale or wrong-scoped page — hard-navigate to the property and retry once
    await chrome.tabs.update(tabId, { url: propertyUrl });
    await waitForTabLoad(tabId);
    await wait(delayValue);
    submitted = await chrome.scripting.executeScript({
      target: { tabId }, func: submitInspectQuery, args: [url, property]
    });
  }
  if (submitted?.[0]?.result === 'wrong-property') return 'wrong-property';
  if (submitted?.[0]?.result !== true) return 'no-button';

  const state = await pollInspectState(tabId, 45, url);

  if (state === 'rate-limited') return 'rate-limited';
  if (state !== 'ready') return 'no-button';

  // Clear any leftover dialog first, so the outcome poll can't read the
  // previous URL's result and attribute it to this one
  await chrome.scripting.executeScript({ target: { tabId }, func: dismissDialogs });
  await wait(500);
  await chrome.scripting.executeScript({ target: { tabId }, func: clickRequestIndexing });

  // The live test takes 1-2 min; poll (up to ~4 min) for the outcome dialog
  let sawDialog = false;
  let outcome = 'timeout';
  for (let attempt = 0; attempt < 80 && !stopScrapingFlag; attempt++) {
    await wait(3000);
    const r = await chrome.scripting.executeScript({ target: { tabId }, func: getIndexingOutcome });
    const o = r?.[0]?.result || 'unknown';
    if (o !== 'unknown') sawDialog = true;
    if (o === 'requested' || o === 'quota' || o === 'not-indexable') { outcome = o; break; }
    // If no dialog has appeared at all within ~75s the click never landed —
    // don't burn the full 4 minutes before moving on
    if (!sawDialog && attempt >= 25) { outcome = 'no-dialog'; break; }
  }

  // Leave the page clean for the next URL on this property
  await chrome.scripting.executeScript({ target: { tabId }, func: dismissDialogs }).catch(() => {});
  return outcome;
}

// Which properties can inspect this URL? Domain properties match the host and
// any subdomain; URL-prefix properties match by literal prefix.
function eligibleProperties(url, properties) {
  let u;
  try { u = new URL(url); } catch (e) { return []; }
  return properties.filter(p => {
    if (p.startsWith('sc-domain:')) {
      const d = p.slice('sc-domain:'.length);
      return u.hostname === d || u.hostname.endsWith('.' + d);
    }
    return url.startsWith(p);
  });
}

// Google's quotas reset at midnight Pacific, so the ledger day must too
function todayKey() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

// Bump when a fix invalidates previously recorded counts, so stale ledgers are
// discarded instead of wrongly benching properties. v2: pre-fix ledgers
// attributed requests to the wrong property when one resource_id was a string
// prefix of another.
const LEDGER_VERSION = 3;

async function loadQuotaState() {
  const { indexQuota } = await chrome.storage.local.get(['indexQuota']);
  if (indexQuota && indexQuota.date === todayKey() && indexQuota.version === LEDGER_VERSION) {
    return {
      version: LEDGER_VERSION,
      date: indexQuota.date,
      counts: indexQuota.counts || {},
      attempts: indexQuota.attempts || {},
      failures: indexQuota.failures || {},
      exhausted: indexQuota.exhausted || [],
    };
  }
  return { version: LEDGER_VERSION, date: todayKey(), counts: {}, attempts: {}, failures: {}, exhausted: [] };
}

// A wait that survives MV3 service-worker idle reaping: ticks in short chunks
// and touches the storage API each tick to reset the idle timer. Returns true
// if the run was stopped while waiting.
async function longWait(ms) {
  const deadline = Date.now() + Math.max(0, ms);
  while (Date.now() < deadline) {
    if (stopScrapingFlag) return true;
    while (await checkPauseState()) await wait(1000);
    await chrome.storage.local.get('isPaused'); // keepalive ping
    await wait(Math.min(15000, deadline - Date.now()));
  }
  return stopScrapingFlag;
}

async function saveQuotaState(quota) {
  await chrome.storage.local.set({ indexQuota: quota });
}

async function saveIndexingProgress(results, successCount, i) {
  await chrome.storage.local.set({
    scrapedData: results,
    cumulativeUrlLength: successCount,
    crawledUrls: i + 1,
    lastUrlIndex: i,
  });
}

// Poll (up to ~90s) for the inspection to render the Request Indexing button.
// expectedUrl guards against the previous inspection's page: 'ready' only
// counts once the page is showing THIS URL's result.
async function pollInspectState(tabId, attempts = 45, expectedUrl = null) {
  let state = 'loading';
  for (let attempt = 0; attempt < attempts && !stopScrapingFlag; attempt++) {
    const r = await chrome.scripting.executeScript({
      target: { tabId }, func: getInspectPageState, args: [expectedUrl]
    });
    state = r?.[0]?.result || 'loading';
    if (state !== 'loading') break;
    await wait(2000);
  }
  return state;
}

// Injected: has the inspection finished rendering? GSC's class names are
// obfuscated and unstable, so match on visible button text instead.
function getInspectPageState(expectedUrl) {
  const bodyText = document.body.innerText || '';
  const title = document.title || '';
  if (
    bodyText.includes('Too Many Requests') ||
    title.includes('429') ||
    (document.querySelector('main#af-error-container') !== null && !title.includes('404'))
  ) return 'rate-limited';
  if (
    title.includes('Error 404') ||
    bodyText.includes('was not found on this server')
  ) return 'not-found';

  // Still showing a previous inspection (or mid-load)? Not ready yet.
  if (expectedUrl) {
    const bare = expectedUrl.replace(/^https?:\/\//, '');
    if (!bodyText.includes(expectedUrl) && !bodyText.includes(bare)) return 'loading';
  }

  const els = document.querySelectorAll('button, div[role="button"], span');
  for (const el of els) {
    if ((el.textContent || '').trim().toLowerCase() === 'request indexing') return 'ready';
  }
  return 'loading';
}

// Injected: fill GSC's "Inspect any URL in ..." search box and press Enter.
// Dismisses any leftover confirmation dialog first, and uses the native value
// setter + input event so the SPA registers the change, with a beat in
// between for its listeners to catch up.
function submitInspectQuery(url, property) {
  return new Promise(resolve => {
    const dismissLabels = ['dismiss', 'got it', 'close', 'ok'];
    let dismissed = false;
    for (const el of document.querySelectorAll('button, div[role="button"], span')) {
      if (dismissLabels.includes((el.textContent || '').trim().toLowerCase())) {
        el.click();
        dismissed = true;
        break;
      }
    }

    setTimeout(() => {
      const input =
        document.querySelector('input[placeholder*="Inspect"]') ||
        document.querySelector('input[aria-label*="Inspect"]') ||
        document.querySelector('header input[type="text"], form input[type="text"]');
      if (!input) return resolve(false);

      // The box is labelled: Inspect any URL in "<property>". Confirm the
      // scope matches before typing, so we can never submit a URL under a
      // different property than the one we're accounting for.
      if (property) {
        const label = input.getAttribute('placeholder') || input.getAttribute('aria-label') || '';
        const quoted = label.match(/"([^"]+)"/) || label.match(/[“”]([^“”]+)[“”]/);
        if (quoted) {
          const expected = property.startsWith('sc-domain:')
            ? property.slice('sc-domain:'.length)
            : property;
          const actual = quoted[1].trim().replace(/\/$/, '');
          if (actual !== expected.replace(/\/$/, '')) return resolve('wrong-property');
        }
      }

      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, url);
      input.dispatchEvent(new Event('input', { bubbles: true }));

      setTimeout(() => {
        const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
        input.dispatchEvent(new KeyboardEvent('keydown', opts));
        input.dispatchEvent(new KeyboardEvent('keypress', opts));
        input.dispatchEvent(new KeyboardEvent('keyup', opts));
        resolve(true);
      }, 800);
    }, dismissed ? 600 : 0);
  });
}

// Injected: click the Request Indexing control (exact text match so we never
// hit a container element that merely includes the phrase).
function clickRequestIndexing() {
  const els = document.querySelectorAll('button, div[role="button"], span');
  for (const el of els) {
    if ((el.textContent || '').trim().toLowerCase() === 'request indexing') {
      el.click();
      return true;
    }
  }
  return false;
}

// Injected: what did the request end in? Read the dialog itself rather than
// the whole page — body text picks up unrelated copy and, worse, a leftover
// dialog from the previous URL, which would mis-attribute the outcome.
function getIndexingOutcome() {
  // GSC leaves earlier dialogs in the tree, so take the last *visible* one.
  // Read aria-label too: it carries the verdict ("Quota Exceeded") and, unlike
  // innerText, is populated even while the dialog is still animating in.
  const visible = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')]
    .filter(d => d.getClientRects().length > 0);
  const dialog = visible[visible.length - 1];
  if (!dialog) return 'unknown';
  const text = [
    dialog.getAttribute('aria-label') || '',
    dialog.innerText || '',
    dialog.textContent || '',
  ].join(' ').toLowerCase();

  // Check quota before success: the quota dialog can coexist with the word
  // "indexing" elsewhere in the dialog stack
  if (text.includes('quota exceeded') || text.includes('exceeded your daily quota') ||
      text.includes('too many indexing requests') || text.includes('try submitting this again tomorrow')) {
    return 'quota';
  }
  if (text.includes('indexing requested') || text.includes('added to a priority crawl queue')) {
    return 'requested';
  }
  if (text.includes('testing if') || text.includes('might take a minute')) return 'testing';
  if (text.includes('cannot be indexed') || text.includes('is not available to google')) return 'not-indexable';
  return 'unknown';
}

// Injected: close any open dialog so the next URL starts from a clean page.
// Scoped to the dialog element rather than scanning the whole page, so we
// can't click a same-named control elsewhere in the UI, and preferring the
// acknowledge button over Cancel (Cancel aborts an in-progress live test).
function dismissDialogs() {
  const ack = ['dismiss', 'got it', 'close', 'ok'];
  let clicked = 0;
  for (const d of document.querySelectorAll('[role="alertdialog"], [role="dialog"]')) {
    if (d.getClientRects().length === 0) continue;
    const buttons = [...d.querySelectorAll('button, div[role="button"]')];
    const pick =
      buttons.find(b => ack.includes(((b.innerText || b.textContent) || '').trim().toLowerCase())) ||
      buttons.find(b => b.getAttribute('data-mdc-dialog-action')) ||
      buttons[0];
    if (pick) { pick.click(); clicked++; }
  }
  return clicked;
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

async function runGrabDataQueue(tabId, urls, delayValue, uId = '0') {
  if (!urls || urls.length === 0) {
    console.error('No properties provided to grab data.');
    return;
  }

  let scrapedData = [];
  const totalUrls = urls.length;
  await chrome.storage.local.set({ totalUrls, cumulativeUrlLength: 0, crawledUrls: 0 });

  let cumulativeLength = 0;
  const lastState = await chrome.storage.local.get(['lastUrlIndex', 'scrapedData', 'cumulativeUrlLength']);
  let urlCounter = lastState.lastUrlIndex || 0;
  if (urlCounter > 0 && lastState.scrapedData) {
    scrapedData = lastState.scrapedData;
    cumulativeLength = lastState.cumulativeUrlLength || 0;
  }

  for (let i = urlCounter; i < urls.length; i++) {
    if (stopScrapingFlag) break;

    const property = urls[i];
    await chrome.storage.local.set({
      currentProperty: property,
      currentPropertyIndex: i + 1,
      currentPropertyReports: 2,
      currentReportIndex: 0,
    });

    const pagesToScrape = [
      { filter: 'ALL_URLS', url: `https://search.google.com/u/${uId}/search-console/index?resource_id=${encodeURIComponent(property)}&pages=ALL_URLS&sitemap` },
      { filter: 'ALL_SUBMITTED_URLS', url: `https://search.google.com/u/${uId}/search-console/index?resource_id=${encodeURIComponent(property)}&pages=ALL_SUBMITTED_URLS&sitemap` }
    ];

    for (let p = 0; p < pagesToScrape.length; p++) {
      if (stopScrapingFlag) break;

      await chrome.storage.local.set({ currentReportIndex: p + 1 });

      const page = pagesToScrape[p];
      await chrome.tabs.update(tabId, { url: page.url });
      await waitForTabLoad(tabId);
      await wait(delayValue);

      while (await checkPauseState()) await wait(1000);

      let backoffAttempts = 0;
      let retry = true;
      while (retry) {
        retry = false;
        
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
          console.warn(`429 detected. Backing off ${backoffTime / 60000} min...`);
          await wait(backoffTime);
          await chrome.tabs.update(tabId, { url: page.url });
          await waitForTabLoad(tabId);
          await wait(delayValue);
          retry = true;
          continue;
        }

        const data = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            let indexed = 0, notIndexed = 0;
            document.querySelectorAll('.yIS0Lc').forEach(div => {
              const titleDiv = div.querySelector('.V3oFR');
              if (!titleDiv) return;
              const title = titleDiv.getAttribute('title') || titleDiv.innerText;
              const countDiv = div.querySelector('.nnLLaf');
              if (!countDiv) return;
              const countStr = countDiv.getAttribute('title') || countDiv.innerText;
              const count = parseInt(countStr.replace(/,/g, ''), 10) || 0;
              if (title === 'Indexed') indexed = count;
              if (title === 'Not indexed') notIndexed = count;
            });

            const reasons = [];
            document.querySelectorAll('table.i3WFpf tbody tr').forEach(row => {
              const reasonCell = row.cells[0];
              const countCell = row.cells[4];
              if (reasonCell && countCell) {
                const reason = reasonCell.getAttribute('data-string-value') || reasonCell.innerText.trim();
                const countStr = countCell.getAttribute('data-numeric-value') || countCell.innerText;
                const count = parseInt(countStr.replace(/,/g, ''), 10) || 0;
                if (reason) {
                  reasons.push({ reason, count });
                }
              }
            });

            return { indexed, notIndexed, reasons };
          }
        });

        if (data?.[0]?.result) {
          const res = data[0].result;
          const baseRow = {
            property: property,
            filter: page.filter,
            indexed: res.indexed,
            notIndexed: res.notIndexed
          };

          if (res.reasons.length === 0) {
            scrapedData.push({ ...baseRow, reason: "None", count: 0 });
            cumulativeLength += 1;
          } else {
            res.reasons.forEach(r => {
              scrapedData.push({ ...baseRow, reason: r.reason, count: r.count });
              cumulativeLength += 1;
            });
          }
        }
      }
    }

    await chrome.storage.local.set({ crawledUrls: i + 1, lastUrlIndex: i, scrapedData, cumulativeUrlLength: cumulativeLength });
  }

  if (!stopScrapingFlag) {
    exportScrapedDataToCsv(scrapedData, `grabbed_index_counts-${todayKey()}.csv`);
    await chrome.storage.local.remove(['lastUrlIndex']);
  }
}
