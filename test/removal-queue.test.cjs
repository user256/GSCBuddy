const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../background.js'), 'utf8');
const part = source.slice(source.indexOf('async function runRemovalQueue('), source.indexOf('\nfunction clickNewRemovalRequest()', source.indexOf('async function runRemovalQueue(')));
const eligibility = source.slice(source.indexOf('function eligibleProperties('), source.indexOf("// Google's quotas reset", source.indexOf('function eligibleProperties(')));

test('removals stop on an unconfirmed submission and retain the remaining URLs', async () => {
  const state = {}; const navigated = []; let calls = 0;
  const context = { URL, Set, console, stopScrapingFlag: false,
    checkPauseState: async () => false, wait: async () => {}, waitForTabLoad: async () => {},
    clickNewRemovalRequest() {}, submitRemovalUrl() {}, checkRemovalOutcome() {},
    getExportDomainName: () => 'example', todayKey: () => 'today', exportScrapedDataToCsv() {},
    chrome: { storage: { local: { set: async data => Object.assign(state, data) } },
      tabs: { update: async (id, data) => navigated.push(data.url) },
      scripting: { executeScript: async () => [{ result: ++calls % 3 === 0 ? 'unknown' : true }] },
      runtime: { sendMessage: async () => {} } } };
  vm.createContext(context); vm.runInContext(eligibility + part, context);
  await context.runRemovalQueue(1, ['https://example.com/a', 'https://example.com/b'], '', 0, '0', ['sc-domain:other.com', 'sc-domain:example.com']);
  assert.equal(navigated.length, 1);
  assert.match(navigated[0], /sc-domain%3Aexample.com/);
  assert.equal(state.scrapedData[0].status, 'pending');
  assert.match(state.scrapedData[0].detail, /check Search Console/);
  assert.equal(state.scrapedData[1].detail, 'Not attempted');
  assert.match(state.extensionRunStatus, /Stopped/);
});

test('a URL outside all mapped properties is never sent', async () => {
  const context = { URL }; vm.createContext(context); vm.runInContext(eligibility, context);
  assert.equal(context.eligibleProperties('https://other.com/a', ['sc-domain:example.com']).length, 0);
});
