# GSC Buddy

Chrome Manifest V3 extension for extracting Search Console indexing data.

## Local release workflow

The upload is built from an explicit allow-list, so it never includes Git
metadata, editor files, tickets, or unreferenced source files. Run:

```bash
./scripts/release.sh
```

This validates the manifest, checks JavaScript syntax, rejects remotely hosted
JavaScript/stylesheets, verifies referenced local assets, then writes the Chrome
Web Store upload ZIP to `dist/gsc-buddy-<version>.zip`.

For a byte-reproducible archive across machines, use the same release checkout,
version, and timestamp:

```bash
SOURCE_DATE_EPOCH=0 ./scripts/release.sh
```

Upload only the generated ZIP. Before publishing, reload the unpacked extension
from this repository in `chrome://extensions` and complete a manual smoke test
of the Search Console extraction and optional Index Monitor connection.

### Index Monitor credential vault

When connecting Index Monitor, paste a dedicated `index_monitoring` token and
create a local vault passphrase of at least 12 characters. The passphrase is
never saved or sent anywhere; it encrypts the token before the extension saves
it. After a full Chrome restart, open the connection page, enter that same
passphrase, and select **Unlock saved connection** before audit uploads can
resume. If the passphrase is lost, create a new dedicated Portal token and save
a replacement connection.

Crawl Stats follows only drill-downs linked from the rendered property
overview. It does not guess Google's private numeric filter ids; categories
with no rendered link, explicit no-data pages, and stale rejected links are
skipped and reported in the run status.

### Crawl Stats anomaly audit

When **Extract Crawl Stats** is selected, the popup exposes an optional local
audit. Paste the known sitemap URLs for the property (and, if useful, expected
hosts and off-topic review terms). Alongside the existing raw Crawl Stats CSV,
GSC Buddy writes an audit CSV that groups duplicate samples by property and
URL, then labels sitemap gaps, response-code 3xx redirect candidates,
unexpected hosts, and matching review terms.

The report preserves its limits: Crawl Stats is a representative request
sample, not a complete crawl log; a missing sitemap match is a review lead;
and a 3xx row does not establish the redirect destination. The audit does not
open sampled URLs, fetch them, or send the report to Portal.

### Bulk temporary removals

Select **Bulk URL Removal**, paste one full HTTP or HTTPS URL per line, and
enter a Search Console property or auto-map properties. The list is saved in
this browser while the popup is closed; duplicates are removed when the queue
is loaded. Requests use Google’s exact-URL option and are temporary; Google says it also
affects HTTP/HTTPS and www/non-www variations of that URL. The results
CSV lists submitted and pending URLs. If Google does not provide a readable
confirmation, the run stops and marks the URL pending: check Search Console
before retrying it. Google controls quotas and its interface can change.
