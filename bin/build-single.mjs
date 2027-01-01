#!/usr/bin/env node
/**
 * Build the one Code.js that the live Apps Script projects run: a version line, the live
 * SETTINGS block exactly as it stands, then src/ joined in load order (#9).
 * Author: Vincent Wachira <vwachira@opencapital.com>
 * Usage: bin/build-single.mjs <live Code.js> <out file> <short sha>
 * Exit 1 and no file when the live copy holds no single, complete SETTINGS block.
 */
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ORDER = ['Config', 'Util', 'Log', 'Walker', 'Main', 'Cleanup'];
const root = new URL('..', import.meta.url);

/** The settings block with the comment above it, unchanged. */
export function settingsBlock(live) {
  const found = [...live.matchAll(/^(?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n)?const SETTINGS = \{\n[\s\S]*?^\};$/gm)];
  if (found.length !== 1) throw new Error(`expected one SETTINGS block in the live copy, found ${found.length}`);
  const block = found[0][0];
  for (const key of ['oldOwner', 'rootId'])
    if (!new RegExp(`^\\s*${key}: '[^']+'`, 'm').test(block)) throw new Error(`live SETTINGS has no ${key}`);
  return block;
}

export function build(live, sources, version, sha) {
  const head = `// Hamisha v${version} (${sha}) — single-file build of Intellify-IT/hamisha src/. Do not edit here; edit the repo.`;
  return `${head}\n${settingsBlock(live)}\n\n${sources.join('\n')}`;
}

export function repoSources() {
  const files = readdirSync(new URL('src/', root)).filter((f) => f.endsWith('.js') && !f.startsWith('Settings'));
  const unknown = files.map((f) => f.slice(0, -3)).filter((name) => !ORDER.includes(name));
  if (unknown.length) throw new Error(`add ${unknown.join(', ')} to ORDER in bin/build-single.mjs`);
  return ORDER.map((name) => readFileSync(new URL(`src/${name}.js`, root), 'utf8'));
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [live, out, sha] = process.argv.slice(2);
  if (!sha) { console.error('usage: bin/build-single.mjs <live Code.js> <out file> <short sha>'); process.exit(2); }
  try {
    const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
    writeFileSync(out, build(readFileSync(live, 'utf8'), repoSources(), version.replace(/\.0$/, ''), sha));
  } catch (err) { console.error(`build-single: ${err.message}`); process.exit(1); }
}
