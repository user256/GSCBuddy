#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const releaseList = resolve(import.meta.dirname, 'release-files.txt');
let failed = false;

function fail(message) {
  failed = true;
  console.error(`FAIL: ${message}`);
}

function localPath(value, context) {
  if (typeof value !== 'string' || value.length === 0) {
    fail(`${context} must be a non-empty local path`);
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('/') || value.includes('..')) {
    fail(`${context} must be a relative extension path, not ${JSON.stringify(value)}`);
    return null;
  }
  const path = resolve(root, value);
  if (relative(root, path).startsWith(`..${sep}`) || !existsSync(path)) {
    fail(`${context} is missing: ${value}`);
    return null;
  }
  return value;
}

const files = readFileSync(releaseList, 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'));

if (new Set(files).size !== files.length) fail('release-files.txt contains duplicate entries');
for (const file of files) localPath(file, 'release allow-list entry');

let manifest;
try {
  manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'));
} catch (error) {
  fail(`manifest.json is not valid JSON (${error.message})`);
}

if (manifest) {
  if (manifest.manifest_version !== 3) fail('manifest_version must be 3');
  if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
    fail('manifest must contain name and version strings');
  }

  const manifestAssets = [];
  if (manifest.icons) manifestAssets.push(...Object.values(manifest.icons));
  if (manifest.action?.default_icon) {
    manifestAssets.push(...(typeof manifest.action.default_icon === 'string'
      ? [manifest.action.default_icon]
      : Object.values(manifest.action.default_icon)));
  }
  if (manifest.action?.default_popup) manifestAssets.push(manifest.action.default_popup);
  if (manifest.background?.service_worker) manifestAssets.push(manifest.background.service_worker);
  if (manifest.options_ui?.page) manifestAssets.push(manifest.options_ui.page);
  for (const script of manifest.content_scripts ?? []) {
    manifestAssets.push(...(script.js ?? []), ...(script.css ?? []));
  }
  for (const resource of manifest.web_accessible_resources ?? []) {
    manifestAssets.push(...(resource.resources ?? []));
  }
  for (const asset of manifestAssets) {
    const checked = localPath(asset, 'manifest asset');
    if (checked && !files.includes(checked)) fail(`manifest asset is absent from release allow-list: ${checked}`);
  }
}

for (const file of files) {
  const source = readFileSync(resolve(root, file), 'utf8');
  if (file.endsWith('.js')) {
    const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) fail(`${file} has invalid JavaScript syntax: ${result.stderr.trim()}`);
    if (/\bimportScripts\s*\([^)]*https?:\/\//i.test(source) ||
        /\bimport\s*(?:\([^)]*|(?:[\s\S]*?from\s*)?)['"]https?:\/\//i.test(source)) {
      fail(`${file} loads remote JavaScript`);
    }
  }
  if (file.endsWith('.html')) {
    if (/<script\b[^>]*\bsrc\s*=\s*["']https?:\/\//i.test(source) ||
        /<link\b(?=[^>]*\brel\s*=\s*["'][^"']*stylesheet)[^>]*\bhref\s*=\s*["']https?:\/\//i.test(source) ||
        /@import\s+(?:url\()?\s*["']?https?:\/\//i.test(source)) {
      fail(`${file} includes a remotely hosted code or stylesheet resource`);
    }
    const assetPattern = /<(?:script|img|audio|video|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
    const stylesheetPattern = /<link\b(?=[^>]*\brel\s*=\s*["'][^"']*stylesheet)[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
    for (const pattern of [assetPattern, stylesheetPattern]) {
      for (const match of source.matchAll(pattern)) {
        if (!/^[a-z][a-z0-9+.-]*:/i.test(match[1])) localPath(match[1], `${file} asset`);
      }
    }
  }
}

if (failed) process.exit(1);
console.log(`Release validation passed: ${files.length} explicitly allowed files.`);
