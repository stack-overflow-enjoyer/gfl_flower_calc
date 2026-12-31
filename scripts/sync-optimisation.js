// Reads the community "Common Key Optimisation" Google Sheet: for each doll, the ranked (S/A/B/C/D/F) Common Keys with the
// recommended stat combination ("stats", e.g. "atk + cd cr" = base stat atk, crafted cd and cr), requirement and notes (text and cell notes),
// plus the sheet's key-by-key "List" tab and the rank legend.
// Needs SHEETS_API_KEY (Google API key, Sheets API enabled; the sheet is viewable by link).
// Usage: SHEETS_API_KEY=... node scripts/sync-optimisation.js     (--selftest runs without network)
const fs = require('fs'), path = require('path');
const SHEET_ID = '1zmv9JmMXzHT7eBvUUbeQkpx4lcJlTI9hFI9dzCl3eGo';
const OUT = path.join(__dirname, '..', 'data', 'key_optimisation.json');
const RANKS = 'SABCDF';

const cellsOf = sheet => ((sheet.data && sheet.data[0] && sheet.data[0].rowData) || [])
  .map(r => (r.values || []).map(c => ({ t: String(c.formattedValue || '').trim(), note: (c.note || '').trim() })));
const at = (r, i) => (i >= 0 && r[i]) ? r[i] : { t: '', note: '' };

// "ATK  CD CR" (base stat, then the two crafted ones; the sheet now leaves out the "+") -> "atk + cd cr", the form the rest of the code reads.
// Anything that does not look like three stats is passed on unchanged.
function normStats(t) {
  const w = String(t || '').toLowerCase().split(/[\s+]+/).filter(Boolean);
  return w.length === 3 ? `${w[0]} + ${w[1]} ${w[2]}` : String(t || '').trim();
}

// One element tab: blocks of "doll name" then rows of rank / key / requirement / stats / notes.
function parseDollTab(sheet) {
  const rows = cellsOf(sheet), tab = sheet.properties.title;
  // Header names have changed before ("key" / "Common Key", "requirement" / "Requirements"), so accept the variants.
  const is = (c, ...names) => names.includes(c.t.toLowerCase());
  const head = rows.findIndex(r => r.some(c => is(c, 'key', 'common key')) && r.some(c => is(c, 'stats')));
  if (head < 0) return [];
  const col = (...n) => rows[head].findIndex(c => is(c, ...n));
  const cKey = col('key', 'common key'), cReq = col('requirement', 'requirements'), cStats = col('stats'), cNote = col('notes', 'note'), cName = cKey - 1;
  const out = []; let cur = null;
  for (const r of rows.slice(head + 1)) {
    const name = at(r, cName).t, key = at(r, cKey).t;
    if (name && !key && !RANKS.includes(name.toUpperCase())) { cur = { doll: name, tab, entries: [] }; out.push(cur); continue; }
    if (!cur || !key || !RANKS.includes(name.toUpperCase()) || name.length !== 1) continue;
    const e = { rank: name.toUpperCase(), key, requirement: at(r, cReq).t, stats: normStats(at(r, cStats).t), note: at(r, cNote).t };
    const cn = [['key', cKey], ['requirement', cReq], ['stats', cStats], ['note', cNote], ['rank', cName]].map(([k, i]) => at(r, i).note && `${k}: ${at(r, i).note}`).filter(Boolean);
    if (cn.length) e.cellNotes = cn;
    cur.entries.push(e);
  }
  return out;
}

// The "List" tab: key-by-key table (substat / mainstat / requirements / utility) in sections, with an optional tier letter in column A.
function parseListTab(sheet) {
  const rows = cellsOf(sheet);
  // Columns were "substat / mainstat" and are now "Effect / Stats"; the output keeps the old field names.
  const find = (...n) => rows.findIndex(r => r.some(c => n.includes(c.t.toLowerCase())));
  const head = find('substat', 'effect');
  if (head < 0) return [];
  const col = (...n) => rows[head].findIndex(c => n.includes(c.t.toLowerCase()));
  const cSub = col('substat', 'effect'), cMain = col('mainstat', 'stats'), cReq = col('requirements'), cUtil = col('utility'), cName = cSub - 1;
  const out = []; let section = '';
  for (const r of rows.slice(head + 1)) {
    const name = at(r, cName).t; if (!name) continue;
    const rest = [cSub, cMain, cReq, cUtil].map(i => at(r, i).t);
    if (!rest.some(Boolean) && !at(r, 0).t && /keys?$|dolls$/i.test(name)) { section = name; continue; }
    const e = { section, key: name, tier: at(r, 0).t.toUpperCase(), substat: rest[0], mainstat: rest[1], requirement: rest[2], utility: rest[3] };
    const notes = [at(r, cName), at(r, cSub), at(r, cMain), at(r, cReq), at(r, cUtil)].map(c => c.note).filter(Boolean);
    if (notes.length) e.cellNotes = notes;
    out.push(e);
  }
  return out;
}

function parseHome(sheet) {
  const lines = cellsOf(sheet).flatMap(r => r.map(c => c.t).filter(Boolean));
  const legend = {}; for (const l of lines) { const m = /^([SABCDF])\s*-\s*(.+)$/.exec(l); if (m) legend[m[1]] = m[2]; }
  const i = lines.findIndex(l => /^(latest )?updates?$/i.test(l));
  return { legend, latestUpdate: i >= 0 ? lines[i + 1] || '' : '' };
}

function parseDoc(doc) {
  const sheets = doc.sheets, byName = n => sheets.find(s => s.properties.title.toLowerCase() === n);
  const dolls = sheets.filter(s => !['home', 'list'].includes(s.properties.title.toLowerCase())).flatMap(parseDollTab).filter(d => d.entries.length);
  const home = byName('home') ? parseHome(byName('home')) : { legend: {}, latestUpdate: '' };
  return { ...home, dolls, keyList: byName('list') ? parseListTab(byName('list')) : [] };
}

function selftest() {
  const c = (t, note) => ({ formattedValue: t, ...(note ? { note } : {}) });
  const row = (...v) => ({ values: v.map(x => (Array.isArray(x) ? c(x[0], x[1]) : c(x))) });
  const doc = { sheets: [
    { properties: { title: 'Home' }, data: [{ rowData: [row('x'), row('', 'Updates'), row('', 'koleda patch'), row('', '', '', '', '', 'S - outperforms A')] }] },
    { properties: { title: 'Physical' }, data: [{ rowData: [
      row('Rating', '', 'Common Key', 'Requirements', 'Stats', 'Notes'),
      row('', 'Asteria'), row('', 'S', 'vector', 'loreley', 'ATK  CD CR', ['', 'n']), row('', 'F', 'asteria', 'nuh uh', 'CR   ATK CD', 'low uptime'),
      row('', 'Cheyanne'), row('', 'A', 'yoohee', '', ['ATK  CD CR', 'hover note']),
    ] }] },
    { properties: { title: 'List' }, data: [{ rowData: [
      row('Common Keys', '', 'Effect', 'Stats', 'Requirements', 'Utility'),
      row('', 'Damage keys'), row('', 'harpsy', '10% dmg', '5% cr', 'holder applied a debuff'),
    ] }] },
  ] };
  const r = parseDoc(doc), d = r.dolls;
  const ok = d.length === 2 && d[0].doll === 'Asteria' && d[0].entries.length === 2 && d[0].entries[0].stats === 'atk + cd cr' && d[0].entries[1].rank === 'F' &&
    d[1].entries[0].cellNotes[0] === 'stats: hover note' && r.legend.S === 'outperforms A' && r.latestUpdate === 'koleda patch' &&
    r.keyList.length === 1 && r.keyList[0].section === 'Damage keys' && r.keyList[0].mainstat === '5% cr';
  console.log(ok ? 'selftest ok' : 'selftest FAILED ' + JSON.stringify(r)); process.exit(ok ? 0 : 1);
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const key = process.env.SHEETS_API_KEY;
  if (!key) throw new Error('SHEETS_API_KEY is not set.');
  const fields = 'sheets(properties(title,hidden),data.rowData.values(formattedValue,note))';
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}?includeGridData=true&fields=${encodeURIComponent(fields)}&key=${key}`);
  if (!res.ok) throw new Error(`Sheets API answered ${res.status}: ${(await res.text()).replace(key, '***').slice(0, 400)}`);
  const doc = await res.json();
  const parsed = parseDoc(doc);
  const entries = parsed.dolls.reduce((n, d) => n + d.entries.length, 0);
  const noted = parsed.dolls.reduce((n, d) => n + d.entries.filter(e => e.cellNotes).length, 0);
  console.log(`Tabs: ${doc.sheets.length}, dolls: ${parsed.dolls.length}, entries: ${entries}, entries with a cell note: ${noted}, list rows: ${parsed.keyList.length}, legend: ${Object.keys(parsed.legend).join('')}`);
  if (parsed.dolls.length < 10 || entries < 100) throw new Error('Found far less than expected; the sheet layout may have changed. Not saving.');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (_) {}
  const strip = o => JSON.stringify({ ...o, generatedAt: undefined });
  if (prev && strip(prev) === strip({ schemaVersion: 1, source: prev.source, ...parsed })) { console.log('No changes.'); return; }
  fs.writeFileSync(OUT, JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), source: 'Common Key Optimisation (Google Sheet)', ...parsed }, null, 1) + '\n');
  console.log('Wrote ' + path.relative(process.cwd(), OUT));
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { parseDoc };
