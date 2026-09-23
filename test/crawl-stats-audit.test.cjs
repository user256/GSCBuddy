const assert = require('node:assert/strict');
const test = require('node:test');

const audit = require('../crawl-stats-audit.js');

test('groups Crawl Stats observations and ranks only page-like leads', () => {
  const result = audit.auditRows({
    rows: [
      ['sc-domain:example.com', '200 OK', 'https://www.example.com/known', 'Aug 11'],
      ['sc-domain:example.com', 'HTML', 'https://www.example.com/known', 'Aug 11'],
      ['sc-domain:example.com', '200 OK', 'https://www.example.com/cheap-viagra', 'Aug 12'],
      ['sc-domain:example.com', '301 Moved', 'https://www.example.com/login', 'Aug 12'],
      ['sc-domain:example.com', '301 Moved', 'https://cdn.example.com/app.css', 'Aug 12'],
    ],
    sitemapUrls: ['https://www.example.com/known'],
    expectedHosts: ['www.example.com'],
    reviewTerms: 'viagra, casino',
  });

  assert.equal(result.summary.uniquePropertyUrls, 4);
  assert.equal(result.summary.redirectCandidates, 2);
  const viagra = result.findings.find(finding => finding.url.includes('viagra'));
  assert.equal(viagra.priority, 'medium');
  assert.deepEqual(viagra.flags, ['not_in_sitemap', 'review_term']);
  const redirect = result.findings.find(finding => finding.url.endsWith('/login'));
  assert.equal(redirect.priority, 'high');
  assert.equal(redirect.needsLiveRedirectCheck, true);
  const asset = result.findings.find(finding => finding.url.endsWith('.css'));
  assert.equal(asset.priority, 'none');
  assert.equal(asset.likelyResource, true);
});

test('does not claim a sitemap gap when no sitemap baseline was supplied', () => {
  const result = audit.auditRows({
    rows: [['https://example.com/', '200 OK', 'https://example.com/a', 'Aug 11']],
  });
  assert.equal(result.findings[0].sitemapState, 'not_checked');
  assert.equal(result.findings[0].flags.includes('not_in_sitemap'), false);
});

test('audit CSV defangs spreadsheet formulas', () => {
  const result = audit.auditRows({
    rows: [['https://example.com/', '=2+2', 'https://example.com/a', 'Aug 11']],
  });
  assert.match(audit.toCsv(result), /"'=2\+2"/);
});
