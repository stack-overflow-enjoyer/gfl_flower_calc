// Builds data/common_keys.json and data/common_keys/*.webp from dandegate.net/keys ("Common Key" entries only), by opening the
// site in a normal headless browser and reading the data the page loads for itself (like any visitor would).
//
// Run by .github/workflows/sync-keys.yml. Run it yourself with:
//   npm i --no-save playwright sharp && npx playwright install chromium && node scripts/sync-keys.js
//
// Be gentle: a handful of list requests plus one small image per key, spaced out. It stops if the site refuses, and it never
// overwrites common_keys.json with a result that looks broken.
'use strict';
const fs = require('fs');
const path = require('path');

const SITE = process.env.SYNC_SITE || 'https://dandegate.net';
const DATA_DIR = process.env.SYNC_DATA_DIR || path.join(__dirname, '..', 'data');
const OUT = path.join(DATA_DIR, 'common_keys.json');
const IMG_DIR = path.join(DATA_DIR, 'common_keys');
const KEY_TYPE = 'Common Key';
const PAGE_SIZE = 100, MAX_PAGES = 30;
const IMG_PX = 128;                              // longest side of the stored picture (the site shows them at 120)
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DELAY_MS = 400;
const MAX_CONSECUTIVE_FAILS = 3;

// ---- pure helpers (unit-testable) ----
// The longest array of objects near the top of a response, wherever it is nested.
function findList(b, depth = 0) {
  if (Array.isArray(b)) return b;
  if (!b || typeof b !== 'object' || depth > 3) return null;
  let best = null;
  for (const v of Object.values(b)) { const f = findList(v, depth + 1); if (f && (!best || f.length >= best.length)) best = f; }
  return best;
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
// "<p>Crit rate <span style=...>10%</span>.</p>" -> "Crit rate 10%."  (paragraph / line breaks become newlines)
function htmlToText(html) {
  if (typeof html !== 'string') return '';
  return html.replace(/<\s*br\s*\/?>|<\/\s*(p|div|li|h\d)\s*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#?\w+);/g, (m, e) => (e in ENT ? ENT[e] : m)).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const clean = (v, max = 400) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// One record from /api/keys/paginated -> what the app needs. Returns null if it is not a usable Common Key.
function keyFromRecord(r) {
  if (!r || typeof r !== 'object' || r.keyType !== KEY_TYPE || !r.id) return null;
  const name = clean(r.keyTitle || String(r.displayTitle || '').replace(/^Common Key\s*-\s*/i, ''));
  const doll = r.doll && typeof r.doll === 'object' ? r.doll : null;
  const dollId = String(r.dollId || (doll && doll.id) || '');
  const dollName = clean(doll && doll.name);
  if (!name || !dollId) return null;
  const attributes = [1, 2, 3].map(i => ({ name: clean(r['attributeName' + i], 80), value: clean(r['attributeValue' + i], 40) })).filter(a => a.name && a.value);
  const level = Math.floor(Number(r.level != null ? r.level : r.keyNumber));
  return {
    id: String(r.id), name, ...(Number.isFinite(level) ? { level } : {}),
    doll: { id: dollId, name: dollName }, attributes,
    effect: htmlToText(r.effect), materials: htmlToText(r.materialsData),
    imageSrc: typeof r.imageUrl === 'string' && /^https?:\/\//i.test(r.imageUrl) ? r.imageUrl : '',
  };
}
// One file per key; the id keeps names unique.
const imageFileName = k => `${slug(k.doll.name) || 'doll'}-${slug(k.name) || 'key'}-${k.id.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}.webp`;
const sortKeys = list => [...list].sort((a, b) => a.doll.name.localeCompare(b.doll.name) || (a.level || 0) - (b.level || 0) || a.name.localeCompare(b.name));
function buildDoc(keys, now = new Date()) {
  return { schemaVersion: 1, generatedAt: now.toISOString(), source: 'dandegate.net', keyType: KEY_TYPE, keys: sortKeys(keys) };
}
const sameKeys = (a, b) => JSON.stringify(a && a.keys) === JSON.stringify(b && b.keys);
module.exports = { findList, htmlToText, keyFromRecord, imageFileName, buildDoc, sameKeys, sortKeys };

// ---- main ----
if (require.main === module) main().catch(e => { console.error('SYNC FAILED:', e.message); process.exit(1); });

async function main() {
  const { chromium } = require('playwright');
  const sharp = require('sharp');
  const browser = await chromium.launch();
  const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36 gfl-flower-calc-sync (+https://github.com/stack-overflow-enjoyer/gfl_flower_calc)`;
  const context = await browser.newContext({ userAgent: ua });
  const page = await context.newPage();
  const res0 = await page.goto(SITE + '/keys', { waitUntil: 'networkidle', timeout: 60000 });
  if (res0 && [403, 429, 503].includes(res0.status())) throw new Error(`Site answered ${res0.status()}; stopping rather than pushing on.`);

  // 1. The list, asked for the same way the page asks (from inside the page), one big page at a time.
  const records = [], seenIds = new Set();
  for (let p = 1; p <= MAX_PAGES; p++) {
    const r = await page.evaluate(async ({ p, size, type }) => {
      const res = await fetch(`https://api.dandegate.net/api/keys/paginated?page=${p}&itemsPerPage=${size}&keyType=${encodeURIComponent(type)}`, { credentials: 'include' });
      return { status: res.status, body: res.ok ? await res.json() : null };
    }, { p, size: PAGE_SIZE, type: KEY_TYPE });
    if ([403, 429, 503].includes(r.status)) throw new Error(`API answered ${r.status}; stopping rather than pushing on.`);
    if (!r.body) throw new Error(`List request failed (HTTP ${r.status}).`);
    const list = findList(r.body) || [];
    if (p === 1) console.log(`List response: top level ${Object.keys(r.body).join(', ')}; ${list.length} records on page 1.`, JSON.stringify(r.body.pagination || (r.body.data && r.body.data.pagination) || null));
    let added = 0;
    for (const rec of list) if (rec && rec.id && !seenIds.has(rec.id)) { seenIds.add(rec.id); records.push(rec); added++; }
    if (list.length < PAGE_SIZE || !added) break;
    await new Promise(r2 => setTimeout(r2, DELAY_MS));
  }
  const keys = records.map(keyFromRecord).filter(Boolean);
  console.log(`Records: ${records.length}; Common Keys: ${keys.length}; dolls: ${new Set(keys.map(k => k.doll.id)).size}.`);
  if (!keys.length) throw new Error('Found no Common Keys; leaving common_keys.json alone.');

  // 2. Pictures: only for keys that are new or whose picture address changed.
  fs.mkdirSync(IMG_DIR, { recursive: true });
  const prevDoc = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const prevById = new Map(((prevDoc && prevDoc.keys) || []).map(k => [k.id, k]));
  let imgNew = 0, imgKept = 0, imgFails = 0, consecutive = 0;
  for (const k of keys) {
    const prev = prevById.get(k.id), file = imageFileName(k), target = path.join(IMG_DIR, file);
    if (prev && prev.imageSrc === k.imageSrc && prev.image && fs.existsSync(path.join(DATA_DIR, prev.image))) { k.image = prev.image; imgKept++; continue; }
    if (!k.imageSrc) { console.log(`${k.doll.name} / ${k.name}: no image address`); continue; }
    if (consecutive >= MAX_CONSECUTIVE_FAILS) continue;
    try {
      const res = await context.request.get(k.imageSrc, { timeout: 30000 });
      if (!res.ok()) throw new Error('HTTP ' + res.status());
      if (!/^image\//i.test(res.headers()['content-type'] || '')) throw new Error('not an image');
      const body = await res.body();
      if (body.length > MAX_IMAGE_BYTES) throw new Error('image too large');
      fs.writeFileSync(target, await sharp(body).resize(IMG_PX, IMG_PX, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer());
      k.image = 'common_keys/' + file; imgNew++; consecutive = 0;
    } catch (e) {
      console.log(`${k.doll.name} / ${k.name}: image skipped (${e.message.split('\n')[0]})`);
      imgFails++; consecutive++;
      if (prev && prev.image && fs.existsSync(path.join(DATA_DIR, prev.image))) { k.image = prev.image; k.imageSrc = prev.imageSrc; }   // keep the old picture
    }
    await new Promise(r2 => setTimeout(r2, DELAY_MS));
  }
  await browser.close();
  console.log(`Images: ${imgNew} downloaded, ${imgKept} unchanged, ${keys.filter(k => !k.image).length} keys without one.`);
  if (consecutive >= MAX_CONSECUTIVE_FAILS) console.log('WARNING: image downloads kept failing, so some images were not fetched this run.');

  // 3. Sanity checks, then write. Pictures no longer used are removed.
  if (prevDoc && keys.length < prevDoc.keys.length * 0.5) throw new Error(`Only ${keys.length} keys vs ${prevDoc.keys.length} before; leaving common_keys.json alone.`);
  const used = new Set(keys.map(k => k.image && path.basename(k.image)).filter(Boolean));
  for (const f of fs.readdirSync(IMG_DIR)) if (!used.has(f)) fs.unlinkSync(path.join(IMG_DIR, f));
  const doc = buildDoc(keys);
  if (sameKeys(prevDoc, doc)) { console.log(`No changes (${keys.length} keys).`); return; }
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n');
  console.log(`Wrote ${keys.length} keys to data/common_keys.json`);
}
