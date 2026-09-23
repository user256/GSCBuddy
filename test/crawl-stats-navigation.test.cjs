const assert = require('node:assert/strict');
const test = require('node:test');

const navigation = require('../crawl-stats-navigation.js');

test('Crawl Stats accepts only Domain and root URL-prefix properties', () => {
  assert.equal(navigation.isSupportedProperty('sc-domain:example.com'), true);
  assert.equal(navigation.isSupportedProperty('https://example.com/'), true);
  assert.equal(navigation.isSupportedProperty('https://example.com/uk/'), false);
  assert.equal(navigation.isSupportedProperty('not a property'), false);
});

test('uses only drill-down URLs rendered for the exact property and account', () => {
  const property = 'https://example.com/';
  const rows = navigation.discoveredDrilldowns([
    {
      href: '/u/0/search-console/settings/crawl-stats/drilldown?resource_id=https%3A%2F%2Fexample.com%2F&response=5',
      label: '  DNS error   0% ',
    },
    {
      href: '/u/0/search-console/settings/crawl-stats/drilldown?resource_id=https%3A%2F%2Fother.example%2F&response=5',
      label: 'Other tenant',
    },
    {
      href: '/u/1/search-console/settings/crawl-stats/drilldown?resource_id=https%3A%2F%2Fexample.com%2F&response=8',
      label: 'Wrong account',
    },
    { href: 'https://evil.example/drilldown?resource_id=https%3A%2F%2Fexample.com%2F', label: 'External' },
  ], property, '0');

  assert.deepEqual(rows, [{
    url: 'https://search.google.com/u/0/search-console/settings/crawl-stats/drilldown?resource_id=https%3A%2F%2Fexample.com%2F&response=5',
    label: 'DNS error 0%',
  }]);
});

test('does not invent a drill-down when the overview exposes none', () => {
  assert.deepEqual(navigation.discoveredDrilldowns([], 'https://example.com/', '0'), []);
});
