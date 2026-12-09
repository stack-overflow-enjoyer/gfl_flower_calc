// Builds data/units.json from dandegate.net by opening the site in a normal headless browser
// and reading the data the pages load for themselves (like any visitor would).
//
// Run by .github/workflows/sync-units.yml roughly every two weeks. Run it yourself with:
//   npm i --no-save playwright && npx playwright install chromium && node scripts/sync-units.js
//
// Be gentle: ~1 page per doll, spaced out. It stops if the site refuses or shows a challenge,
// and it never overwrites units.json with a result that looks broken.
'use strict';
const fs = require('fs');
const path = require('path');

const SITE = 'https://dandegate.net';
const OUT = path.join(__dirname, '..', 'data', 'units.json');
const DELAY_MS = 1500;                 // pause between doll pages
const MAX_CONSECUTIVE_FAILS = 3;

// ---- pure helpers (unit-testable) ----
const asList = j => Array.isArray(j) ? j : Array.isArray(j && j.data) ? j.data : Array.isArray(j && j.dolls) ? j.dolls : [];
// Same rule the site uses to build doll page addresses: /dolls/<name lowercased, spaces -> dashes>
const dollSlug = name => String(name).toLowerCase().replace(/\s+/g, '-');
const num = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? n : 0; };

// pattern: the `data` object of /api/remolding-patterns/{id}. Its `imagoforms` list has one row per
// remold stage: { stage: 'Embryo', coreLevel, bulwarkFactors, vanguardFactors, supportFactors, sentinelFactors, effect }.
// The site shows the stages in this fixed order, so we do too (unknown stage names go last).
const STAGE_ORDER = ['Embryo', 'Seedling', 'Sprout', 'Shoot', 'Bud', 'Blossom'];
function stagesFromPattern(pattern) {
  const list = ((pattern && pattern.imagoforms) || []).filter(e => e && typeof e === 'object');
  const rank = e => { const i = STAGE_ORDER.indexOf(e.stage); return i < 0 ? STAGE_ORDER.length : i; };
  return list.map((e, i) => ({ e, i }))
    .sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
    .map(({ e, i }) => ({
      name: String(e.stage || e.name || e.title || e.label || 'Stage ' + (i + 1)),
      bulwark: num(e.bulwarkFactors), vanguard: num(e.vanguardFactors),
      support: num(e.supportFactors), sentinel: num(e.sentinelFactors),
    }));
}

function buildDoc(units, now = new Date()) {
  units = [...units].sort((a, b) => a.name.localeCompare(b.name));
  return { schemaVersion: 1, generatedAt: now.toISOString(), source: 'dandegate.net', units };
}
const sameUnits = (a, b) => JSON.stringify(a && a.units) === JSON.stringify(b && b.units);
module.exports = { asList, dollSlug, stagesFromPattern, STAGE_ORDER, buildDoc, sameUnits };

// ---- main ----
if (require.main === module) main().catch(e => { console.error('SYNC FAILED:', e.message); process.exit(1); });

async function main() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36 gfl-flower-calc-sync (+https://github.com/stack-overflow-enjoyer/gfl_flower_calc)`;
  const page = await (await browser.newContext({ userAgent: ua })).newPage();

  const guard = r => { if (r && [403, 429, 503].includes(r.status())) throw new Error(`Site answered ${r.status()}; stopping rather than pushing on.`); };

  // 1. The doll list: whatever the /dolls page itself requests.
  const listWait = page.waitForResponse(r => /\/api\/dolls(\?|$)/.test(r.url()), { timeout: 60000 });
  listWait.catch(() => {});   // avoid an unhandled rejection if goto() fails first; the await below still throws
  guard(await page.goto(SITE + '/dolls', { waitUntil: 'networkidle', timeout: 60000 }));
  const listRes = await listWait; guard(listRes);
  const listJson = await listRes.json();
  const dolls = asList(listJson);
  console.log(`Doll list: ${dolls.length} entries. Top-level keys: ${Object.keys(listJson || {}).join(', ')}`);
  if (dolls.length) console.log('First entry keys:', Object.keys(dolls[0]).join(', '));
  console.log('Pagination:', JSON.stringify(listJson && listJson.pagination));
  const pg = (listJson && listJson.pagination) || {};
  const total = pg.total ?? pg.totalCount ?? pg.totalItems, pages = pg.totalPages ?? pg.pages;
  if ((total != null && total > dolls.length) || (pages != null && pages > 1)) {
    console.log(`WARNING: the list may be incomplete (got ${dolls.length}; total=${total}, pages=${pages}). Paging is not handled yet.`);
  }
  if (!dolls.length) throw new Error('Could not find a list of dolls in the response.');

  // 2. Each doll's remolding page, which loads /api/remolding-patterns/{id}.
  const units = []; let fails = 0, sampleLogged = false;
  for (const d of dolls) {
    const name = d.name || d.displayName;
    if (!d.id || !name) { console.log('Skipping an entry with no id/name'); continue; }
    try {
      const wait = page.waitForResponse(r => r.url().includes('/remolding-patterns/' + d.id), { timeout: 20000 });
      wait.catch(() => {});
      guard(await page.goto(`${SITE}/dolls/${dollSlug(name)}/remolding`, { waitUntil: 'domcontentloaded', timeout: 30000 }));
      const res = await wait; guard(res);
      const body = await res.json();
      const stages = stagesFromPattern(body && body.data);
      if (!sampleLogged && body && body.data && body.data.imagoforms) {
        console.log('Sample imagoform entry:', JSON.stringify(body.data.imagoforms[0])); sampleLogged = true;
      }
      if (stages.length) {
        units.push({ id: String(d.id), name: String(name), stages });
        if (stages.length !== STAGE_ORDER.length) console.log(`${name}: ${stages.length} stage(s) found: ${stages.map(x => x.name).join(', ')}`);
      } else console.log(`${name}: no imagoform data, skipped`);
      fails = 0;
    } catch (e) {
      if (/stopping rather/.test(e.message)) throw e;
      console.log(`${name}: ${e.message.split('\n')[0]} (page: ${page.url()})`);
      if (++fails >= MAX_CONSECUTIVE_FAILS) throw new Error(`${MAX_CONSECUTIVE_FAILS} failures in a row; the site layout probably changed.`);
    }
    await new Promise(r => setTimeout(r, DELAY_MS + Math.random() * 500));
  }
  await browser.close();

  const byCount = {}; for (const u of units) byCount[u.stages.length] = (byCount[u.stages.length] || 0) + 1;
  console.log('Dolls by number of stages found:', JSON.stringify(byCount));

  // 3. Sanity checks before touching the file.
  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  if (!units.length) throw new Error('Found no dolls with imagoform data; leaving units.json alone.');
  if (prev && units.length < prev.units.length * 0.5) throw new Error(`Only ${units.length} dolls vs ${prev.units.length} before; leaving units.json alone.`);

  const doc = buildDoc(units);
  if (sameUnits(prev, doc)) { console.log(`No changes (${units.length} dolls).`); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n');
  console.log(`Wrote ${units.length} dolls to data/units.json`);
}
