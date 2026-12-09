// One-off probe: loads ONE doll's remolding page (a single page view) and prints what the site
// provides about the "Equippable growth data relics" section, so we can see where the six flower
// types live. Nothing in data/ is changed. Doll: env DOLL (a name from data/units.json), else the first.
const fs = require('fs');
const path = require('path');
const SITE = process.env.SYNC_SITE || 'https://dandegate.net';
const OUT = process.env.PROBE_OUT || path.join(__dirname, '..', 'probe-output');
const slug = n => String(n).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

async function main() {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'units.json'), 'utf8'));
  const want = (process.env.DOLL || '').trim().toLowerCase();
  const unit = doc.units.find(u => u.name.toLowerCase() === want) || doc.units[0];
  console.log('Probing one doll:', unit.name);
  fs.mkdirSync(OUT, { recursive: true });

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36 gfl-flower-calc-sync (+https://github.com/stack-overflow-enjoyer/gfl_flower_calc)`;
  const page = await (await browser.newContext({ userAgent: ua })).newPage();

  const apis = [];   // JSON the page itself loads from the site's API
  page.on('response', async r => {
    if (!/\/api\//.test(r.url())) return;
    try { apis.push({ url: r.url(), status: r.status(), body: await r.json() }); } catch (_) {}
  });
  const res = await page.goto(`${SITE}/dolls/${slug(unit.name)}/remolding`, { waitUntil: 'networkidle', timeout: 60000 });
  if (res && [403, 429, 503].includes(res.status())) throw new Error(`Site answered ${res.status()}; stopping.`);

  console.log('\nAPI calls made by the page:');
  for (const a of apis) console.log(' ', a.status, a.url.replace(/[?].*/, ''), '-> keys:', Object.keys(a.body || {}).join(', '));
  fs.writeFileSync(path.join(OUT, 'api-responses.json'), JSON.stringify(apis, null, 2));

  // Everything in the remolding pattern except the (already understood) imagoforms.
  const pat = apis.find(a => /remolding-patterns/.test(a.url));
  if (pat && pat.body && pat.body.data) {
    const rest = { ...pat.body.data }; delete rest.imagoforms;
    const txt = JSON.stringify(rest, null, 1);
    console.log(`\nremolding-patterns data without imagoforms (${txt.length} chars, first 6000):\n` + txt.slice(0, 6000));
  }
  // Any key or value mentioning relics anywhere in the API data.
  const hits = [];
  (function walk(v, p) {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p + '.' + k);
    else if (/relic|growth/i.test(p) || (typeof v === 'string' && /relic/i.test(v))) hits.push(p + ' = ' + JSON.stringify(v));
  })(apis.map(a => a.body), '');
  console.log(`\nPaths/values mentioning relic or growth: ${hits.length}`); hits.slice(0, 40).forEach(h => console.log(' ', h));

  // What a person sees under that heading.
  const text = await page.evaluate(() => document.body.innerText);
  fs.writeFileSync(path.join(OUT, 'page-text.txt'), text);
  const i = text.search(/equippable|relic/i);
  console.log('\nPage text from the relics heading (first 1500 chars):\n' + (i < 0 ? '(heading not found in page text)' : text.slice(i, i + 1500)));
  await page.screenshot({ path: path.join(OUT, 'page.png'), fullPage: true });
  await browser.close();
}
main().catch(e => { console.error('PROBE FAILED:', e.message); process.exit(1); });
