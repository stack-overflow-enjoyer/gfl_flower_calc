// Builds data/units.json from dandegate.net by opening the site in a normal headless browser
// and reading the data the pages load for themselves (like any visitor would).
//
// Run by .github/workflows/sync-units.yml roughly every two weeks. Run it yourself with:
//   npm i --no-save playwright sharp && npx playwright install chromium && node scripts/sync-units.js
//
// It also saves a small square thumbnail of each doll to data/DollAvatar/ (only when new or changed).
//
// Be gentle: ~1 page per doll, spaced out. It stops if the site refuses or shows a challenge,
// and it never overwrites units.json with a result that looks broken.
'use strict';
const fs = require('fs');
const path = require('path');

const SITE = process.env.SYNC_SITE || 'https://dandegate.net';          // overridable for tests
const DATA_DIR = process.env.SYNC_DATA_DIR || path.join(__dirname, '..', 'data');   // overridable for tests
const OUT = path.join(DATA_DIR, 'units.json');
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
// ---- doll thumbnails ----
const IMG_DIR = path.join(DATA_DIR, 'DollAvatar');
const THUMB_PX = 128;                    // stored size; the app shows it smaller
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const isUrlish = v => typeof v === 'string' && /^(https?:\/\/|\/)/i.test(v.trim());

// Where a doll's picture lives: its avatarUrl, else its Chibi image. Absolute or site-relative.
function imageSourceOf(d) {
  const chibi = ((d && d.dollImages) || []).find(i => i && i.category === 'Chibi');
  const pick = [d && d.avatarUrl, chibi && chibi.imageUrl].find(isUrlish);
  return pick ? new URL(pick.trim(), SITE + '/').href : null;
}
const baseFileName = name => (String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'doll');
// One file per doll; if two names would collide, the later one gets part of its id.
function fileNameFor(name, id, taken) {
  let f = baseFileName(name) + '.png';
  if (taken.has(f)) f = baseFileName(name) + '-' + String(id).replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase() + '.png';
  taken.add(f); return f;
}
// Square crop from the top (where faces are, matching how the site frames these), shrunk to THUMB_PX.
async function makeThumb(buffer) {
  const sharp = require('sharp');
  return sharp(buffer).resize(THUMB_PX, THUMB_PX, { fit: 'cover', position: 'top' }).png({ compressionLevel: 9, palette: true }).toBuffer();
}
// Downloads one image with a Playwright request context and returns the thumbnail bytes.
async function fetchThumb(request, url) {
  const res = await request.get(url, { timeout: 30000 });
  if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
  if (!/^image\//i.test(res.headers()['content-type'] || '')) throw new Error('not an image');
  const body = await res.body();
  if (body.length > MAX_IMAGE_BYTES) throw new Error('image too large');
  return makeThumb(body);
}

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

// How many flowers of each type the doll can equip: `coreSlots` = { bulwark, support, sentinel, vanguard }.
// Only trusted when it adds up to the six flower slots; otherwise null (the app then leaves the slots alone).
function slotsFromPattern(pattern) {
  const cs = pattern && pattern.coreSlots;
  if (!cs || typeof cs !== 'object' || Array.isArray(cs)) return null;
  const slots = { bulwark: num(cs.bulwark), vanguard: num(cs.vanguard), support: num(cs.support), sentinel: num(cs.sentinel) };
  return slots.bulwark + slots.vanguard + slots.support + slots.sentinel === 6 ? slots : null;
}

function buildDoc(units, now = new Date()) {
  units = [...units].sort((a, b) => a.name.localeCompare(b.name));
  return { schemaVersion: 1, generatedAt: now.toISOString(), source: 'dandegate.net', units };
}
const sameUnits = (a, b) => JSON.stringify(a && a.units) === JSON.stringify(b && b.units);
module.exports = { slotsFromPattern, asList, dollSlug, stagesFromPattern, STAGE_ORDER, buildDoc, sameUnits, imageSourceOf, fileNameFor, makeThumb, fetchThumb };

// ---- main ----
if (require.main === module) main().catch(e => { console.error('SYNC FAILED:', e.message); process.exit(1); });

async function main() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36 gfl-flower-calc-sync (+https://github.com/stack-overflow-enjoyer/gfl_flower_calc)`;
  const context = await browser.newContext({ userAgent: ua });
  const page = await context.newPage();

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
  const prevDoc = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const prevById = new Map(((prevDoc && prevDoc.units) || []).map(u => [u.id, u]));
  const takenFiles = new Set(); let imgFails = 0, imgNew = 0, imgKept = 0;
  fs.mkdirSync(IMG_DIR, { recursive: true });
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
        const slots = slotsFromPattern(body.data) || (prevById.get(String(d.id)) || {}).slots;   // keep the old value if this run lacked it
        const unit = { id: String(d.id), name: String(name), stages, ...(slots ? { slots } : {}) };
        if (!slots) console.log(`${name}: no flower type counts (coreSlots) found`);
        // Thumbnail: skip the download when the source URL hasn't changed and the file is there.
        const src = imageSourceOf(d);
        if (src) {
          const file = fileNameFor(name, d.id, takenFiles), target = path.join(IMG_DIR, file), prev = prevById.get(unit.id);
          if (prev && prev.avatarSrc === src && fs.existsSync(target)) { unit.avatar = 'DollAvatar/' + file; unit.avatarSrc = src; imgKept++; }
          else if (imgFails < MAX_CONSECUTIVE_FAILS) {
            try {
              fs.writeFileSync(target, await fetchThumb(context.request, src));
              unit.avatar = 'DollAvatar/' + file; unit.avatarSrc = src; imgNew++; imgFails = 0;
            } catch (e) {
              console.log(`${name}: image skipped (${e.message.split('\n')[0]})`);
              imgFails++;
            }
          }
          // Whatever went wrong, don't lose a picture we already have.
          if (!unit.avatar && prev && prev.avatar && fs.existsSync(path.join(DATA_DIR, prev.avatar))) {
            unit.avatar = prev.avatar; unit.avatarSrc = prev.avatarSrc;
          }
        } else console.log(`${name}: no image address`);
        units.push(unit);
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
  console.log(`Flower type counts: ${units.filter(u => u.slots).length} of ${units.length} dolls.`);
  console.log(`Images: ${imgNew} downloaded, ${imgKept} unchanged, ${units.filter(u => !u.avatar).length} dolls without one.`);
  if (imgFails >= MAX_CONSECUTIVE_FAILS) console.log('WARNING: image downloads kept failing, so some images were not fetched this run.');

  // 3. Sanity checks before touching the file.
  const prev = prevDoc;
  if (!units.length) throw new Error('Found no dolls with imagoform data; leaving units.json alone.');
  if (prev && units.length < prev.units.length * 0.5) throw new Error(`Only ${units.length} dolls vs ${prev.units.length} before; leaving units.json alone.`);

  const doc = buildDoc(units);
  if (sameUnits(prev, doc)) { console.log(`No changes (${units.length} dolls).`); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n');
  console.log(`Wrote ${units.length} dolls to data/units.json`);
}
