const assert = require('node:assert/strict');
const test = require('node:test');

const groups = require('../property-groups.js');

test('groups URL-prefix children under their host and recommends the root prefix', () => {
  const result = groups.group([
    { resourceId: 'https://car-booker.com/uk/', authorised: false },
    { resourceId: 'https://car-booker.com/', authorised: false },
    { resourceId: 'https://car-booker.com/us/', authorised: false },
    { resourceId: 'sc-domain:selfhostedseo.com', authorised: false },
  ]);

  assert.equal(result.length, 2);
  assert.equal(result[0].host, 'car-booker.com');
  assert.equal(result[0].recommendedId, 'https://car-booker.com/');
  assert.deepEqual(result[0].properties.map(property => property.info.kind), ['root', 'path', 'path']);
  assert.equal(result[1].host, 'selfhostedseo.com');
});

test('prefers a connected property, then a Domain property, for a host', () => {
  const result = groups.group([
    { resourceId: 'https://example.com/', authorised: false },
    { resourceId: 'sc-domain:example.com', authorised: false },
    { resourceId: 'https://example.com/shop/', authorised: true },
  ]);

  assert.equal(result[0].recommendedId, 'https://example.com/shop/');
});
