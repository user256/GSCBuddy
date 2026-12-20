# GSC Buddy Feature Backlog

## Ticket 1: Search Performance Data Exporter (Bypass 1000-row limit)

**Description:**
The GSC UI caps exports at 1,000 rows for Search Performance data (Queries, Pages, Countries, Devices, etc.). This feature will allow users to bypass this limit by automatically paginating through or extracting the full performance dataset. 

**Proposed Implementation:**
- Add a new tool option in the popup: "Performance Data Export".
- User selects properties, dates, and dimensions to export.
- Background script navigates to the Performance report and intercepts the underlying API responses or scrapes the data directly.
- Consolidates the data and provides it as a downloadable CSV.

**Questions for further exploration:**
- Are there specific date ranges or filters that users will most commonly need?
- Can we intercept the GSC internal API calls (like some other extensions do) to get data much faster than scraping the DOM?

---

## Ticket 2: Index Monitor one-off Discovery Audit connector

**Status:** Ready for live verification

**Purpose:** Send representative Page Indexing rows collected by GSC Buddy to
Index Monitor as one-off discovery-audit candidates. This must never create
recurring monitoring rows or expose a Portal token to a Search Console page.

**Delivered:**

- Connection screen for an exact HTTPS Portal origin, a dedicated revocable
  `index_monitoring` token, and `spare`/`high` one-off priority.
- Optional host permission granted only for the configured origin; token kept
  only in `chrome.storage.local` and used solely by the MV3 service worker.
- Connection test via `GET /api/v1/index-monitor/properties`, plus a cached
  authorised-property preflight before upload.
- Bounded 100-row `POST /api/v1/index-monitor/discovery-audits` chunks with a
  stable idempotency key, durable retry queue, manual retry control, and
  fifteen-minute background retry. Authentication failures pause retries until
  the user replaces the token.
- Popup upload status. Existing CSV/JSON export remains available whenever a
  Portal property is missing or upload cannot proceed.

**Live verification checklist:**

- Create a dedicated, revocable `index_monitoring` token in the target Portal.
- Connect GSC Buddy and confirm the property count returned by Portal.
- Extract one Page Indexing category for a Portal-authorised property; verify a
  single batch and its observations in **Tracked URLs → Discovery Audits**.
- Repeat the exact run after interrupting one request; confirm the same
  idempotency key produces no duplicate observations or inspection work.
- Revoke the token, confirm upload pauses without losing the local batch, then
  rotate the token and use **Retry uploads** to complete delivery.
- Confirm a GSC property absent from Portal remains a local CSV/JSON export and
  is not silently posted to another property.

---

## Ticket 3: Chrome Web Store release compliance pack

**Status:** In progress — technical manifest cleanup complete; release assets
and consent still required before Store submission.

**Purpose:** Make GSC Buddy transparent, reviewable, and compliant with Chrome
Web Store user-data and minimum-permission requirements.

**Acceptance criteria:**

- Remove unused permissions and keep optional host access runtime-granted only
  for the exact HTTPS Portal origin chosen by the user.
- Bundle all extension resources locally; no remotely hosted executable
  resources or remote stylesheet imports.
- Publish a stable privacy-policy URL and complete the Web Store privacy/data
  declarations. It must state what Search Console/URL data is extracted,
  retained locally, exported, and sent only after the user enables a connected
  Index Monitor property; it must also cover token handling, retention,
  deletion, and contact details.
- Do not submit until the linked policy is a reviewed public policy with real
  operator/contact details—rather than a generic template or placeholder.
- Present a first-use, affirmative disclosure before collection/use of Search
  Console data, separate from the ordinary Store listing. Do not pre-tick it.
- Prepare Store listing copy, screenshots, support URL, privacy-policy URL,
  permission justifications, and a clear statement that GSC Buddy is not
  affiliated with Google.
- Keep the Index Monitor sales link voluntary, plainly labelled, and without
  redirects, affiliate injection, or tracking unrelated to the user action.

**Delivered in this pass:**

- Removed unused `clipboardWrite` and `notifications` permissions.
- Removed the remote Google Fonts stylesheet import; the popup now uses its
  bundled/system font stack only.
- Replaced extension-page HTML interpolation for Search Console property and
  recommendation values with safe DOM construction.
- Declared Chrome 102 as the minimum supported version, matching the storage
  access-control API used to protect Portal data.

---

## Ticket 4: Protect Portal credentials and make reset behaviour explicit

**Status:** In progress — storage exposure hardening complete.

**Purpose:** Reduce the chance of Portal token or queued audit data exposure,
and prevent routine workflow reset from unexpectedly affecting a connection.

**Acceptance criteria:**

- Set `chrome.storage.local` to `TRUSTED_CONTEXTS` at install/start-up so
  content scripts cannot read the Portal token or retry queue.
- Use only dedicated, revocable, least-privilege Portal API tokens; document
  token rotation and revocation in the connection help.
- Replace broad `storage.local.clear()` reset with an explicit list of
  workflow-state keys. Preserve the connection unless the user selects
  **Disconnect**, and clearly distinguish clearing results from deleting
  queued uploads.
- Show the retention/queue limit in the connection UI and provide an explicit
  delete-pending-uploads control.
- Add tests confirming no message response, export, status, or content-script
  context can expose a bearer token.

**Delivered in this pass:**

- Service-worker install and startup now set local storage to
  `TRUSTED_CONTEXTS` before retry work starts.
- **Clear all** now removes only current-run state. It preserves the Portal
  connection, upload preferences, retry queue, and quota/property settings.
- Added an explicit, confirmed **Delete pending uploads** action. It removes
  only undelivered local batches and never deletes Portal data already received.
- Pending batches and explicit per-property choices are now scoped to their
  originating Portal origin. Changing or disconnecting a profile cannot upload
  old evidence or carry opt-in choices into another Portal instance.

---

## Ticket 8: Encrypted Index Monitor token vault

**Status:** Implemented — requires clean-profile/manual Chrome verification
before Chrome Web Store submission.

**Purpose:** Keep the dedicated Index Monitor bearer token encrypted at rest
and make browser-restart and token-rotation behaviour unambiguous.

**Delivered:**

- The durable connection record now holds AES-256-GCM ciphertext only. Its
  key is derived locally from a user-selected vault passphrase using
  PBKDF2-SHA-256 with 600,000 iterations and a per-connection random salt.
- The passphrase is never stored or sent to Portal. The derived key exists
  only in `chrome.storage.session`, so a Chrome restart requires an explicit
  local unlock before queued uploads resume.
- The connection screen has a required vault-passphrase field for
  **Allow, test and save**, an **Unlock saved connection** action, and clear
  messaging for locked connections.
- Legacy plaintext connection records are not used automatically. Replace one
  by pasting a new dedicated token and vault passphrase; this also rotates the
  token safely.
- **Disconnect** removes both the encrypted record and session key, while
  preserving the separately scoped pending-audit queue unless the operator
  deliberately deletes it.
- The ordinary popup now presents a visible optional setup/unlock prompt beside
  property controls, rather than relying on discovery of the Options page.

---

## Ticket 5: Distribution-quality engineering and accessibility

**Status:** Planned

**Purpose:** Turn the unpacked-extension workflow into a reproducible,
supportable Chrome Web Store release.

**Acceptance criteria:**

- Add a reproducible package/check script that validates the final manifest,
  rejects remote-code references, runs JavaScript syntax checks, and produces
  the upload ZIP from an explicit allow-list.
- Add automated unit tests for connector retry/idempotency, permissions,
  connection migration, and reset semantics; add a small manual smoke-test
  checklist for a clean Chrome profile.
- Adopt semantic release versioning and a changelog; remove obsolete tracked
  files such as the duplicate `Manifest.json` after verifying it is unused.
- Replace DOM string interpolation for property values with safe DOM node
  construction or escaping, and add keyboard/focus behaviour and accessible
  names/statuses for popup controls.
- Add error UX that does not rely solely on DevTools console output or browser
  `alert()` dialogs.

**Delivered in this pass:**

- Added an explicit release-file allow-list, JavaScript/manifest/asset/remote
  resource validation, and a deterministic ZIP builder at `scripts/release.sh`.
- Added release instructions in `README.md`; generated ZIPs are ignored by Git.

---

## Ticket 6: Safe, permission-correct sitemap import

**Status:** Planned — release blocker for the sitemap-import feature.

**Problem:** The current sitemap path navigates the user’s active tab to a
third-party sitemap and then attempts to inject extraction code. `activeTab`
access is revoked by cross-origin navigation and the extension has not asked
for permission for that sitemap origin, so the workflow is both unreliable and
needlessly disruptive.

**Acceptance criteria:**

- Do not repurpose the active user tab for sitemap parsing.
- Ask for the exact sitemap origin only after a clear user action, or fetch it
  from the extension after that exact origin permission is granted.
- Explain the additional origin access in the UI and provide a useful failure
  message when permission or the sitemap response is unavailable.
- Test same-origin, cross-origin, permission-denied, and malformed-sitemap
  cases.

---

## Ticket 7: Crawl Stats property validation and error classification

**Status:** In progress — rendered-link discovery, non-root validation and
non-retryable error handling delivered; validate the remaining row selectors
against live GSC.

**Purpose:** Keep Crawl Stats extraction separate from Page Indexing delivery
and ensure an unsupported Google report URL can never stall the overall run.

**Delivered in this pass:**

- Crawl Stats is now opt-in, rather than selected by default alongside Page
  Indexing extraction.
- Domain and root-level URL-prefix eligibility is checked before navigation;
  subdirectory properties are skipped with a visible reason.
- The extension no longer sweeps a guessed table of private numeric filters.
  It follows only drill-down links rendered by the property's current overview,
  uses Google's current row label, and ignores explicit no-data pages.
- Google error pages are classified: only actual rate-limit responses retry;
  a stale 400-style drill-down is skipped and the tab returns to the valid
  property overview.
- Multi-task storage is reset between Page Indexing and Crawl Stats so their
  incompatible row shapes cannot corrupt progress or the generated CSV.

---

## Ticket 9: Serialise the Portal upload queue so batches cannot be lost

**Status:** Implemented — needs manual Chrome verification (service worker +
options page flushing concurrently). The race was reproduced and fixed in node
tests with a fake `chrome.storage`, fake `fetch` and an in-memory
`navigator.locks` fake (`test/portal-upload-queue.test.cjs`); no browser run.
Note: the code only chunks by 100 rows; no 48 KiB byte cap exists to preserve.

**Problem:** `flushPending()` (`portal-discovery-audit.js:436`) reads the
pending queue once, holds its own copy across each network `await`, and after
every delivered batch writes that whole copy back to `chrome.storage.local`.
`enqueuePageIndexingRows()` (`:388`) does its own read-modify-write of the
same key. Several writers can overlap:

- the 15-minute `portal-discovery-audit-retry` alarm;
- the popup **Retry uploads** button;
- `enqueuePageIndexingRows()` during a scrape, which then calls `flushPending()`;
- the options page, which loads its **own** copy of this module
  (`portal-connection.html:50`) and flushes on save and unlock (`:163`, `:295`).

**Failure scenario:** the alarm flush is awaiting a slow POST. The scrape
enqueues batch B and writes the queue. The alarm flush's POST returns, and it
writes its stale copy, which has no B. B is never uploaded and nothing
reports it. (Two writers POSTing the *same* batch are harmless because of the
idempotency key. Losing a batch is not.)

**Acceptance criteria:**

- Every read-modify-write of the pending queue (enqueue, flush, clear,
  legacy-bind) runs under one lock shared by the service worker and the options
  page. `navigator.locks` is shared across same-origin extension contexts.
  The alternative is routing the options page's flushes through the service
  worker by message.
- After each acknowledgement, flush removes the delivered batch by
  `idempotencyKey` from a **fresh** read, rather than writing its held copy.
- A test that interleaves an enqueue with an in-flight flush (fake `fetch`
  held open) fails against the current code and passes after the change.
- Existing retry, back-off, 401-pause and 100-row/48 KiB chunking behaviour is
  unchanged.

---

## Ticket 10: Legacy plaintext-token connection shown as unlocked in the popup

**Status:** Implemented — needs manual Chrome verification (upgrade from a
real pre-vault profile, popup rendering, toggle failure in the live popup).
Covered by node tests with a fake `chrome` (`test/portal-legacy-connection.test.cjs`);
the popup's state-to-view mapping and toggle failure handling live in
`portal-popup-state.js` and are tested there, not through popup.js/DOM.

**Problem:** the popup's `isPortalSessionUnlocked()` (`popup.js:5`) returns
`true` for any verified profile without a `vault`, which is the pre-vault
`{ token }` shape. The service worker treats that same profile as locked:
`getConnection()` (`portal-discovery-audit.js:136`) returns `null` unless the
record is vaulted (version 2).

**Failure scenario:** a user who connected before the vault (Ticket 8) opens
the popup and sees the upload toggle and **Retry uploads** as if connected.
Flipping the toggle sends `setPortalDiscoveryAuditUploadEnabled`, and
`setUploadEnabled()` throws "Connect Index Monitor before changing upload
settings." The handler at `popup.js:341` has a `finally` but no `catch`, so
the rejection goes unhandled and the checkbox keeps the flipped state even
though nothing changed. Uploads stay paused, and the plaintext token remains
in `chrome.storage.local` until the user saves the connection again.

**Acceptance criteria:**

- The popup and the service worker share one definition of "unlocked". A
  legacy profile shows as **needs re-saving**, not connected, and hides the
  toggle and Retry.
- A legacy plaintext token is deleted from storage at first startup after
  upgrade (or on first popup open). The origin and settings are kept, and the
  user is prompted to re-enter the token into the vault. Pending batches are
  kept.
- The toggle's `onchange` catches failures, shows the error, and puts the
  checkbox back to its stored state.
- A test with a legacy-shaped record: the popup reports it as locked or
  needing re-saving; after the migration no `token` field remains in storage;
  a failed toggle call leaves the checkbox unchanged.

---

## Ticket 11: Honour 429 Retry-After instead of parking the upload queue

**Status:** Open

**Context:** 2026-11-20, extension 1.1.1. A wettformat.com capture (17 chunks)
followed by wentworth.global (4 chunks) exceeded Index Monitor's 20/min limit on
`POST /discovery-audits`. `flushPending` stopped on the first `429`, showed
"Too many requests (7 batches pending)" and waited for the 15-minute
`portal-discovery-audit-retry` alarm; the user had to press Retry uploads.
Portal ticket 4405 (user256/portal#2624) raises the route to 60/min, but a large
multi-property capture can still exceed any fixed limit.

**Acceptance criteria:**

- On `429`, read `Retry-After` (seconds; default 60 if absent or invalid, cap at
  300), keep the same batch and `Idempotency-Key`, wait, and continue the queue
  in the same flush instead of returning.
- Pace uploads to stay under the limit (for example at most one chunk per
  second) so a normal capture never sees a 429.
- The popup shows "Waiting N s for Index Monitor rate limit" rather than an
  error while it backs off; 401/403 handling is unchanged.
- If the service worker is reaped during the wait, the next alarm or popup open
  resumes with the same first batch (no duplicate keys).
- A unit test in `test/` covers 429 → wait → resend with the same key, and a
  missing `Retry-After`.

---

## Ticket 12: Bulk removal URL entry

**Status:** Live tested in Chromium (Codex/GPT-6); independent QA outstanding.

Automated checks: 25 Node tests and release validation pass. On 2026-12-15, tested with 30 user-supplied milroysofsoho.com URLs: one initial test and a 29-URL automatic batch. Search Console showed 30 requests; the latest entries were processing. Fixed dialog selection and delayed confirmation discovered during the test. Independent QA remains outstanding.

Allow large manually pasted URL lists to be queued for exact-URL temporary
removal. Preserve drafts, validate and deduplicate input, use only covering
properties, and make uncertain outcomes and outstanding URLs visible. Verify
with automated checks and a live Search Console smoke test before release.

---

## Ticket 13: Push Page Indexing counts to Index Monitor

**Status:** Open (filed 2026-12-20). Server half: Portal ticket 4553.

**Purpose:** The index-counts run already scrapes indexed and not-indexed
totals and the count per reason, for all pages and for submitted pages
(`background.js` index counts). It writes a CSV only. None of this is in the
Search Console API, so it is the most valuable data the extension can add.

**Acceptance:**

- After an index-counts run, each property's summary is queued for upload to
  the Portal endpoint defined by Portal ticket 4553, through the existing
  durable upload queue (Web Lock, retry, idempotency key).
- The CSV export is unchanged and still works with no Portal connection.
- Reasons are sent as Search Console displays them; nothing is dropped because
  it is missing from the 14-entry map.
- Node tests cover the payload mapping and chunking.

---

## Ticket 14: One-click pairing with Index Monitor

**Status:** Open (filed 2026-12-20). Server half: Portal ticket 4554.

**Purpose:** Connecting takes seven manual steps, and the vault passphrase must
be re-entered after every Chrome restart. Replace the paste-a-token flow with
pairing started from the popup.

**Acceptance:**

- "Send to Index Monitor" while unconnected starts pairing instead of opening
  settings: the extension generates a one-time code and verifier, opens the
  Portal Connect page, and collects a push-only token once the user approves.
- The token never appears in a URL or on a Search Console page, and is used
  only by the service worker.
- The Portal origin is remembered after the first pairing; the host permission
  is requested for that exact origin only.
- A decision is recorded on the vault passphrase for a push-only token (ticket
  8 assumed a full-scope token): either no passphrase for the narrow scope, or
  unlock inline in the popup. The restart lockout must not remain.
- The existing manual token flow stays available as a fallback.

---

## Ticket 15: Auto-match the active property and Google account

**Status:** Open (filed 2026-12-20). Server half: Portal ticket 4555.

**Purpose:** Remove the per-property toggle and the separate Claim step.

**Acceptance:**

- The active Search Console property is matched to an Index Monitor property
  from `GET /properties` using the match rule the Portal documents, for
  URL-prefix and domain properties.
- The `/u/N` Google account is tied to the Portal's `google_account_email`, and
  a mismatch is explained to the user, not silently uploaded to the wrong
  property.
- When the property is not in Index Monitor, the push creates or claims it as
  Portal ticket 4555 allows, and the popup says the property is waiting for a
  Google connection.

---

## Ticket 16: Request Indexing work queue from Index Monitor

**Status:** Open (filed 2026-12-20). Server half: Portal ticket 4556.

**Purpose:** Bulk Request Indexing needs the user to paste URLs, and outcomes
stay in a local CSV. Index Monitor knows which URLs are worth requesting.

**Acceptance:**

- The popup can pull a bounded list of URLs for the active property from the
  Portal and feed it to the existing indexing queue, within the per-property
  daily quota ledger.
- Each outcome (requested, quota exceeded, rejected, error) is pushed back.
- Pasting URLs by hand still works.

---

## Ticket 17: Queue rows while disconnected or locked, then prompt

**Status:** Open (filed 2026-12-20). Extension only.

**Purpose:** `enqueuePageIndexingRows` returns silently when there is no
connection or the vault is locked (`portal-discovery-audit.js:439`). Rows
scraped in that state exist only in the CSV and can never be uploaded.

**Acceptance:**

- Rows captured while disconnected or locked are held in the durable queue,
  bounded by the existing batch limit, with the oldest dropped first and the
  drop counted.
- The popup shows how many rows are waiting and offers Connect or Unlock.
- Held rows upload after connecting or unlocking, with the same idempotency
  keys they would have had.
- A user who has never asked for Portal sync is not nagged: nothing is held
  until they have used a Portal action once or chosen to connect.
- Node tests cover hold, flush, overflow and the never-opted-in case.

---

## Ticket 18: Full Page Indexing drill-down capture

**Status:** Open (filed 2026-12-20). Extension only.

**Purpose:** Each drill-down yields only the rows first rendered; there is no
pagination. Reasons outside the 14-entry `item_key` map are skipped silently,
and the Indexed list is never drilled.

**Acceptance:**

- Drill-downs paginate to the report's limit (1,000 rows), with the existing
  pause, resume, stop and 429 back-off.
- Reasons are discovered from the links rendered on the report, as Crawl Stats
  drill-downs already are; an unrecognised reason is captured under its
  displayed label.
- The Indexed list can be captured as an option.
- When the expected table is not found the run fails closed with a "Search
  Console layout changed" state and uploads nothing.
- Extractors are tested against saved DOM fixtures.
