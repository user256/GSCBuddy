/* global self */

// Local-only analysis for the representative Crawl Stats request samples that
// GSC Buddy already exports. It never opens a sampled URL or follows a
// redirect: a 3xx is deliberately only a lead for a separate live check.
(function exposeCrawlStatsAudit(root, factory) {
  const api = factory();
  if (root) root.CrawlStatsAudit = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self === 'object' ? self : null, () => {
  const STATIC_EXTENSION = /\.(?:avif|bmp|css|eot|gif|ico|jpe?g|js|map|mp3|mp4|ogg|otf|pdf|png|svg|ttf|txt|webm|webp|woff2?)(?:$|[?#])/i;

  function clean(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function split(value) {
    if (Array.isArray(value)) return value.map(clean).filter(Boolean);
    return clean(value).split(/[\n,]/).map(clean).filter(Boolean);
  }

  function comparableUrl(raw) {
    try {
      const parsed = new URL(clean(raw));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      parsed.hash = '';
      return parsed.href;
    } catch (_) {
      return null;
    }
  }

  function host(raw) {
    try { return new URL(raw).hostname.toLowerCase(); } catch (_) { return null; }
  }

  function responseCode(label) {
    const match = clean(label).match(/(?:^|\D)([1-5]\d\d)(?:\D|$)/);
    return match ? Number(match[1]) : null;
  }

  function isStatic(url) {
    return STATIC_EXTENSION.test(url);
  }

  function csvCell(value) {
    const text = value === null || value === undefined ? '' : String(value);
    // A local audit is likely to be opened in a spreadsheet. Prevent cells
    // that begin with formula prefixes from being evaluated on open.
    const safe = /^[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  }

  /**
   * Merge duplicate Crawl Stats sample rows for the same property/URL and rank
   * review leads. `sitemapUrls` is an operator-supplied baseline; when absent,
   * the result says `not_checked` rather than treating all URLs as unlisted.
   */
  function auditRows({ rows, sitemapUrls = [], expectedHosts = [], reviewTerms = [] }) {
    if (!Array.isArray(rows)) throw new Error('Crawl Stats rows must be an array.');
    const sitemapRaw = new Set(split(sitemapUrls));
    const sitemapComparable = new Set(split(sitemapUrls).map(comparableUrl).filter(Boolean));
    const hosts = new Set(split(expectedHosts).map(value => value.toLowerCase()));
    const terms = split(reviewTerms).map(value => value.toLowerCase());
    const grouped = new Map();

    rows.forEach(row => {
      const property = clean(Array.isArray(row) ? row[0] : row.property);
      const drilldown = clean(Array.isArray(row) ? row[1] : row.drilldown);
      const url = clean(Array.isArray(row) ? row[2] : row.url);
      const date = clean(Array.isArray(row) ? row[3] : row.date);
      if (!property || !url) return;
      const key = property + '\u0000' + url;
      let item = grouped.get(key);
      if (!item) {
        item = { property, url, drilldowns: [], dates: [], responseCodes: [] };
        grouped.set(key, item);
      }
      if (drilldown && !item.drilldowns.includes(drilldown)) item.drilldowns.push(drilldown);
      if (date && !item.dates.includes(date)) item.dates.push(date);
      const code = responseCode(drilldown);
      if (code !== null && !item.responseCodes.includes(code)) item.responseCodes.push(code);
    });

    const findings = Array.from(grouped.values()).map(item => {
      const comparable = comparableUrl(item.url);
      const urlHost = comparable ? host(comparable) : null;
      const resource = isStatic(item.url);
      const flags = [];
      let sitemapState = sitemapRaw.size === 0 ? 'not_checked' : 'absent';
      if (sitemapRaw.has(item.url)) sitemapState = 'exact_match';
      else if (comparable && sitemapComparable.has(comparable)) sitemapState = 'normalised_match';
      if (sitemapState === 'absent' && !resource) flags.push('not_in_sitemap');
      if (hosts.size > 0 && urlHost && !hosts.has(urlHost)) flags.push('unexpected_host');
      if (item.responseCodes.some(code => code >= 300 && code < 400)) flags.push('redirect_candidate');
      if (item.responseCodes.some(code => code >= 400 && code < 600)) flags.push('error_response');
      const matchedTerms = terms.filter(term => item.url.toLowerCase().includes(term));
      if (matchedTerms.length > 0) flags.push('review_term');
      if (!comparable) flags.push('invalid_or_non_http_url');
      if (resource) flags.push('likely_resource');

      let score = 0;
      if (flags.includes('redirect_candidate')) score += 70;
      if (flags.includes('not_in_sitemap')) score += 40;
      if (flags.includes('unexpected_host')) score += 30;
      if (flags.includes('review_term')) score += 25;
      if (flags.includes('error_response')) score += 10;
      // Resources are evidence, but CSS/image/CDN rows should not be promoted
      // to page-compromise leads without an operator's separate review.
      if (resource) score = 0;
      const priority = score >= 80 ? 'high' : score >= 40 ? 'medium' : score > 0 ? 'low' : 'none';

      return {
        property: item.property,
        url: item.url,
        drilldowns: item.drilldowns,
        dates: item.dates,
        responseCodes: item.responseCodes.sort((a, b) => a - b),
        sitemapState,
        expectedHostState: hosts.size === 0 ? 'not_checked' : (urlHost && hosts.has(urlHost) ? 'expected' : 'unexpected'),
        matchedTerms,
        flags,
        likelyResource: resource,
        score,
        priority,
        needsLiveRedirectCheck: flags.includes('redirect_candidate'),
      };
    }).sort((left, right) => right.score - left.score || left.url.localeCompare(right.url));

    const count = flag => findings.filter(finding => finding.flags.includes(flag)).length;
    return {
      representative: true,
      limitations: [
        'Crawl Stats is a representative request sample, not a complete crawl log.',
        'A 3xx label identifies a redirect candidate but does not reveal its destination.',
        'A URL absent from the supplied sitemap list is a review lead, not proof of compromise.',
      ],
      summary: {
        uniquePropertyUrls: findings.length,
        actionablePageLeads: findings.filter(finding => finding.priority !== 'none' && !finding.likelyResource).length,
        redirectCandidates: count('redirect_candidate'),
        sitemapAbsentPageLeads: count('not_in_sitemap'),
        unexpectedHosts: count('unexpected_host'),
        reviewTerms: count('review_term'),
      },
      findings,
    };
  }

  function toCsv(audit) {
    const headers = [
      'property', 'url', 'response_codes', 'crawl_dates', 'drilldowns',
      'sitemap_state', 'expected_host_state', 'matched_terms', 'flags',
      'priority', 'score', 'needs_live_redirect_check',
    ];
    const rows = (audit?.findings || []).map(finding => [
      finding.property, finding.url, finding.responseCodes.join('|'),
      finding.dates.join(' | '), finding.drilldowns.join(' | '),
      finding.sitemapState, finding.expectedHostState, finding.matchedTerms.join('|'),
      finding.flags.join('|'), finding.priority, finding.score,
      finding.needsLiveRedirectCheck ? 'yes' : 'no',
    ]);
    return [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\n');
  }

  return { auditRows, toCsv };
});
