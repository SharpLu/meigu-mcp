#!/usr/bin/env node
/**
 * Are the "also known as" names in src/site-aliases.json still the ones meigu.io uses?
 *
 *   npm run names:check              compare with the live site
 *   npm run names:check -- --write   rewrite the file from the live site
 *
 * The site publishes its investors and members in /search-index.json, which the
 * server reads at run time. The aliases are the one part missing from that file:
 * they ship inside the script of the site's search box, so this reads them there.
 *
 * Exit codes: 0 same, 1 different (or the names could not be found in the
 * site's scripts any more), 2 the site could not be read (never a pass;
 * --allow-unreachable turns that one into a loud warning).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SITE = 'https://meigu.io';
const FILE = fileURLToPath(new URL('../src/site-aliases.json', import.meta.url));
/** An entry of the table that has been there from the start, used to find it. */
const LANDMARK = '"li-lu":[';

/** The `{"slug":["name",...],...}` literal around the landmark, or null. */
export function aliasesIn(js) {
  const at = js.indexOf(LANDMARK);
  if (at < 0) return null;
  const from = js.lastIndexOf('{', at);
  const to = js.indexOf('}', at);
  if (from < 0 || to < 0) return null;
  const literal = js.slice(from, to + 1).replace(/\\x([0-9a-f]{2})/gi, '\\u00$1');
  try {
    const table = JSON.parse(literal);
    return Object.values(table).every((v) => Array.isArray(v) && v.every((n) => typeof n === 'string')) ? table : null;
  } catch {
    return null;
  }
}

/** Human-readable differences, [] when equal. */
export function aliasDiff(ours, theirs) {
  return [...new Set([...Object.keys(ours), ...Object.keys(theirs)])].sort().flatMap((slug) => {
    const a = JSON.stringify(ours[slug] ?? null), b = JSON.stringify(theirs[slug] ?? null);
    return a === b ? [] : [`${slug}: here ${a}, on the site ${b}`];
  });
}

async function text(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

async function siteAliases() {
  const html = await text(`${SITE}/investors/`);
  const scripts = [...new Set([...html.matchAll(/\/_next\/static\/[^"'\\ ]+\.js/g)].map((m) => m[0]))];
  for (const s of scripts) {
    const found = aliasesIn(await text(SITE + s));
    if (found) return found;
  }
  return null;
}

async function main() {
  const file = JSON.parse(readFileSync(FILE, 'utf8'));
  let site;
  try {
    site = await siteAliases();
  } catch (e) {
    const msg = `ALIASES NOT CHECKED: meigu.io could not be read (${e.message}).`;
    if (process.argv.includes('--allow-unreachable')) { console.warn(`WARNING: ${msg}`); return 0; }
    console.error(`FATAL: ${msg}`);
    return 2;
  }
  if (!site) {
    console.error('The alias table is not in the scripts of meigu.io/investors/ any more. Find where the site keeps it and fix this script.');
    return 1;
  }
  if (process.argv.includes('--write')) {
    writeFileSync(FILE, JSON.stringify({ ...file, aliases: site }, null, 2) + '\n');
    console.log(`Wrote ${Object.keys(site).length} entries.`);
    return 0;
  }
  const diff = aliasDiff(file.aliases, site);
  if (diff.length) {
    console.error(`site-aliases.json differs from meigu.io in ${diff.length} entries:\n  ${diff.join('\n  ')}\nRun: npm run names:check -- --write`);
    return 1;
  }
  console.log(`site-aliases.json is what meigu.io uses (${Object.keys(site).length} entries).`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
