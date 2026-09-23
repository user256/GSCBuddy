#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FILES="$ROOT/scripts/release-files.txt"
DIST="$ROOT/dist"
EPOCH="${SOURCE_DATE_EPOCH:-0}"

if ! [[ "$EPOCH" =~ ^[0-9]+$ ]]; then
  echo "SOURCE_DATE_EPOCH must be a Unix timestamp." >&2
  exit 2
fi

node "$ROOT/scripts/validate-release.mjs"
node --test "$ROOT/test/crawl-stats-navigation.test.cjs" "$ROOT/test/crawl-stats-audit.test.cjs" "$ROOT/test/property-groups.test.cjs"

version="$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('$ROOT/manifest.json', 'utf8')).version)")"
archive="$DIST/gsc-buddy-$version.zip"
stage="$(mktemp -d "${TMPDIR:-/tmp}/gsc-buddy-release.XXXXXX")"
cleanup() { rm -rf "$stage"; }
trap cleanup EXIT

mkdir -p "$DIST"
while IFS= read -r file || [[ -n "$file" ]]; do
  [[ -z "$file" || "$file" == \#* ]] && continue
  mkdir -p "$stage/$(dirname "$file")"
  cp "$ROOT/$file" "$stage/$file"
done < "$FILES"

# Normalised timestamps and sorted input make the ZIP reproducible when the
# same source tree and SOURCE_DATE_EPOCH are used.
find "$stage" -exec touch -d "@$EPOCH" {} +
(cd "$stage" && LC_ALL=C find . -type f -print | LC_ALL=C sort | zip -X -q "$archive" -@)

echo "Created $archive"
sha256sum "$archive"
