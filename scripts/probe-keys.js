// One-off probe: opens dandegate.net/keys in a normal headless browser (like any visitor), filters to "Common Key",
// and reports what the page's own data requests return, so we can see the JSON shape before writing the real scraper.
// It saves nothing to the repo. Output goes to the Actions log and to probe-output/ (uploaded as an artifact).
// Run via .github/workflows/probe-keys.yml, or:  npm i --no-save playwright && npx playwright install chromium && node scripts/probe-keys.js
'use strict';
const fs = require('fs'), path = require('path');
const SITE = process.env.SYNC_SITE || 'https://dandegate.net';
const OUT = path.join(__dirname, '..', 'probe-output');
const short = (v, n = 300) => { const s = typeof v === 'string' ? v : JSON.stringify(v); if (s === undefined) return String(v); return s.length > n ? s.slice(0, n) + '…' : s; };
// The longest array of objects anywhere near the top of a response (the list of keys, wherever it is nested), with its path.
function findList(b, p = 'body', depth = 0) {
  if (Array.isArray(b)) return { list: b, path: p };
  if (!b || typeof b !== 'object' || depth > 3) return null;
  let best = null;
  for (const [k, v] of Object.entries(b)) { const f = findList(v, p + '.' + k, depth + 1); if (f && f.list.length >= (best ? best.list.length : -1)) best = f; }
  return best;
}
const countBy = (list, f) => { const m = {}; list.forEach(x => { const k = f(x); m[k] = (m[k] || 0) + 1; }); return JSON.stringify(m); };
const shape = v => Array.isArray(v) ? `array(${v.length})` : v && typeof v === 'object' ? 'object{' + Object.keys(v).join(', ') + '}' : typeof v;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36 gfl-flower-calc-sync (+https://github.com/stack-overflow-enjoyer/gfl_flower_calc)`;
  const page = await (await browser.newContext({ userAgent: ua })).newPage();
  const seen = [];
  page.on('response', async r => {
    const u = r.url();
    if (!/api\.dandegate\.net\/api\/keys/.test(u)) return;
    let body = null; try { body = await r.json(); } catch (_) {}
    seen.push({ url: u, status: r.status(), body });
  });

  const res = await page.goto(SITE + '/keys', { waitUntil: 'networkidle', timeout: 60000 });
  console.log('Page status:', res && res.status());
  if (res && [403, 429, 503].includes(res.status())) throw new Error('Site refused; stopping.');
  // Choose the "Common Key" filter the way a visitor would.
  const pill = page.getByText('Common Key', { exact: true }).first();
  if (await pill.count()) { await pill.click(); await page.waitForLoadState('networkidle'); await page.waitForTimeout(1500); }
  else console.log('Could not find the "Common Key" filter button.');

  console.log(`\nCaptured ${seen.length} key request(s):`);
  seen.forEach((s, i) => {
    console.log(`\n#${i + 1} ${s.status} ${s.url}`);
    const b = s.body; if (!b) return;
    console.log('  top level:', shape(b));
    const found = findList(b), list = found && found.list;
    console.log('  everything except the list:', short(JSON.parse(JSON.stringify(b, (k, v) => Array.isArray(v) && v.length > 3 ? '[array of ' + v.length + ']' : v)), 600));
    if (list) {
      console.log(`  list at ${found.path}: ${list.length} records; by keyType: ${countBy(list, k => k && k.keyType)}`);
      if (list[0]) {
        console.log('  first record fields:', Object.keys(list[0]).join(', '));
        console.log('  first record:', short(list[0], 2500));
        console.log('  keyType values:', [...new Set(list.map(k => k.keyType))].join(' | '));
      }
    }
    fs.writeFileSync(path.join(OUT, `keys-response-${i + 1}.json`), JSON.stringify(b, null, 1));
  });

  // Can the page itself ask for a bigger page in one go? (Same endpoint the site uses, from inside the page.)
  const big = await page.evaluate(async () => {
    try {
      const r = await fetch('https://api.dandegate.net/api/keys/paginated?page=1&itemsPerPage=100&keyType=' + encodeURIComponent('Common Key'), { credentials: 'include' });
      return { status: r.status, body: r.ok ? await r.json() : await r.text() };
    } catch (e) { return { error: String(e) }; }
  });
  console.log('\nBig-page request from inside the page:', big.status || big.error);
  if (big.body && typeof big.body === 'object') {
    const found = findList(big.body), list = (found && found.list) || [];
    console.log('  top level:', shape(big.body), ' list at', found && found.path, ':', list.length, 'records; by keyType:', countBy(list, k => k && k.keyType));
    console.log('  everything except the list:', short(JSON.parse(JSON.stringify(big.body, (k, v) => Array.isArray(v) && v.length > 3 ? '[array of ' + v.length + ']' : v)), 600));
    fs.writeFileSync(path.join(OUT, 'keys-common-page1-100.json'), JSON.stringify(big.body, null, 1));
    // Image hosts + one image header check (not saved).
    const urls = list.map(k => k.imageUrl).filter(Boolean);
    console.log('  records with imageUrl:', urls.length, ' sample:', urls.slice(0, 3).join(' , '));
    console.log('  image hosts:', [...new Set(urls.map(u => { try { return new URL(u, SITE).host; } catch (_) { return '?'; } }))].join(', '));
    if (urls[0]) {
      const ir = await page.request.get(new URL(urls[0], SITE).href);
      console.log('  first image:', ir.status(), ir.headers()['content-type'], (await ir.body()).length + ' bytes');
    }
    const withDoll = list.filter(k => k.doll && k.doll.id).length;
    const withD = list.find(k => k.doll);
    console.log('  records with doll {id,name}:', withDoll, ' sample doll:', short(withD ? withD.doll : null, 200));
    console.log('  one Common Key record:', short(list.find(k => k.keyType === 'Common Key') || null, 2500));
  } else if (big.body) console.log('  body:', short(big.body, 200));
  await browser.close();
})().catch(e => { console.error('PROBE FAILED:', e.message); process.exit(1); });
