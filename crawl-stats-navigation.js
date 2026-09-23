/* global self */

// Pure validation for Crawl Stats navigation discovered from Search Console's
// rendered overview. Numeric response/file-type ids are private UI state and
// have changed before, so background.js must never manufacture them.
(function exposeCrawlStatsNavigation(root, factory) {
  const api = factory();
  if (root) root.CrawlStatsNavigation = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self === 'object' ? self : null, () => {
  function isSupportedProperty(property) {
    if (typeof property !== 'string') return false;
    if (property.startsWith('sc-domain:')) return property.length > 'sc-domain:'.length;
    try {
      const parsed = new URL(property);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.pathname === '/' && !parsed.search && !parsed.hash;
    } catch (_) {
      return false;
    }
  }

  function discoveredDrilldowns(candidates, property, uId = '0') {
    if (!Array.isArray(candidates) || !isSupportedProperty(property)) return [];
    const expectedPath = `/u/${uId}/search-console/settings/crawl-stats/drilldown`;
    const seen = new Set();
    const accepted = [];

    candidates.forEach(candidate => {
      if (!candidate || typeof candidate.href !== 'string') return;
      try {
        const parsed = new URL(candidate.href, 'https://search.google.com/');
        if (parsed.origin !== 'https://search.google.com' || parsed.pathname !== expectedPath) return;
        if (parsed.searchParams.get('resource_id') !== property) return;
        if (seen.has(parsed.href)) return;
        seen.add(parsed.href);
        accepted.push({
          url: parsed.href,
          label: String(candidate.label || 'Crawl Stats').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Crawl Stats',
        });
      } catch (_) {
        // Search Console occasionally leaves placeholder hrefs in the DOM.
      }
    });

    return accepted;
  }

  return { discoveredDrilldowns, isSupportedProperty };
});
