/* global self */

// Presentation-only grouping for the Portal opt-in screen. Portal remains the
// authority for ownership; this prevents similarly named URL-prefix properties
// from looking like equally good choices to an operator.
(function exposePropertyGroups(root, factory) {
  const api = factory();
  if (root) root.GscBuddyPropertyGroups = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self === 'object' ? self : null, () => {
  function describe(resourceId) {
    const value = String(resourceId || '');
    if (value.startsWith('sc-domain:')) {
      const host = value.slice('sc-domain:'.length).toLowerCase();
      return { host, kind: 'domain', scope: 'All protocols, subdomains, and paths' };
    }
    try {
      const parsed = new URL(value);
      const root = parsed.pathname === '/' && !parsed.search && !parsed.hash;
      return {
        host: parsed.hostname.toLowerCase(),
        kind: root ? 'root' : 'path',
        scope: root ? 'Root URL-prefix — includes every path on this host' : `Path-only URL-prefix — ${parsed.pathname}`,
      };
    } catch (_) {
      return { host: 'Other properties', kind: 'other', scope: 'Unrecognised property scope' };
    }
  }

  function preferenceRank(property) {
    const info = describe(property.resourceId);
    // A connected property is the strongest signal. Otherwise, prefer the
    // broadest valid scope: Domain first, then a root URL prefix.
    const connected = property.authorised ? 0 : 10;
    const scope = info.kind === 'domain' ? 0 : info.kind === 'root' ? 1 : info.kind === 'path' ? 2 : 3;
    return connected + scope;
  }

  function group(properties) {
    const groups = new Map();
    (Array.isArray(properties) ? properties : []).forEach(property => {
      const info = describe(property.resourceId);
      const group = groups.get(info.host) || { host: info.host, properties: [] };
      group.properties.push({ ...property, info });
      groups.set(info.host, group);
    });
    return [...groups.values()]
      .map(group => {
        group.properties.sort((left, right) => preferenceRank(left) - preferenceRank(right) || left.resourceId.localeCompare(right.resourceId));
        return { ...group, recommendedId: group.properties[0]?.resourceId || '' };
      })
      .sort((left, right) => left.host.localeCompare(right.host));
  }

  return { describe, group };
});
