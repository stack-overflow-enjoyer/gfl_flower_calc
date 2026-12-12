// Reads the community "Gunsmoke Frontline Doll Info" Google Sheet and saves each doll's Common Keys recommendations
// (best in slot / good alternatives / okay to use), including the colour highlight and the note on each cell.
// Needs a Google API key in the environment variable SHEETS_API_KEY (Sheets API enabled; the sheet is viewable by link).
// Usage: SHEETS_API_KEY=... node scripts/sync-guide.js        (node scripts/sync-guide.js --selftest runs without network)
const fs = require('fs'), path = require('path');
const SHEET_ID = '1JJaNW9P0SMlK2HgTBm-h8EAgGAnik1YTxOSjQMtPXp8';
const OUT = path.join(__dirname, '..', 'data', 'common_keys_guide.json');
const LEVELS = { 'best in slot': 'best', 'good alternatives': 'good', 'okay to use': 'okay' };

// A cell is "highlighted" when its background is clearly reddish (the sheet uses pink #f4cccc), not the normal grey/white.
function isReddish(bg) {
  if (!bg) return false;
  const r = bg.red || 0, g = bg.green || 0, b = bg.blue || 0;
  return r - Math.max(g, b) > 0.1;
}
const hex = bg => bg ? '#' + ['red', 'green', 'blue'].map(k => Math.round((bg[k] || 0) * 255).toString(16).padStart(2, '0')).join('') : null;

// sheet = one entry of the API's `sheets` array (with grid data). Returns one block per doll.
function parseSheet(sheet) {
  const tab = sheet.properties.title;
  const rows = ((sheet.data && sheet.data[0] && sheet.data[0].rowData) || []).map(r => (r.values || []).map(c => ({
    text: String(c.formattedValue || '').trim(), note: (c.note || '').trim(),
    bg: c.effectiveFormat && c.effectiveFormat.backgroundColor,
  })));
  const out = []; let doll = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], t = r.map(c => c.text);
    const first = t.findIndex(Boolean);                    // columns A and B can be empty, so find things by position, not index
    if (first === 0 && t.slice(1).filter(Boolean)[0] === 'Fixed Keys') doll = t[0];
    const col = t.indexOf('Common Keys');
    if (col < 0 || !doll) continue;
    const block = { doll, tab, note: [t.slice(col + 1).filter(Boolean).join(' '), r[col].note].filter(Boolean).join(' | '), levels: { best: [], good: [], okay: [] } };
    let cur = null;
    for (let j = i + 1; j < rows.length; j++) {
      const lab = ((rows[j][col] && rows[j][col].text) || '').toLowerCase();
      if (LEVELS[lab]) cur = LEVELS[lab];
      else if (!(lab === '' && cur && rows[j].slice(0, col).every(c => !c.text) && rows[j].slice(col + 1).some(c => c.text))) break;   // blank-label row = continuation of the level above
      for (const c of rows[j].slice(col + 1)) {
        if (!c.text) continue;
        const e = { name: c.text, highlighted: isReddish(c.bg) };
        if (c.note) e.note = c.note;
        block.levels[cur].push(e);
      }
    }
    out.push(block);
  }
  return out;
}

function selftest() {
  const cell = (text, o = {}) => ({ formattedValue: text, ...o });
  const pink = { effectiveFormat: { backgroundColor: { red: 0.957, green: 0.8, blue: 0.8 } } };
  const grey = { effectiveFormat: { backgroundColor: { red: 0.953, green: 0.953, blue: 0.953 } } };
  const sheet = { properties: { title: 'Test' }, data: [{ rowData: [
    { values: [cell('Asteria'), cell(''), cell('Fixed Keys')] },
    { values: [cell(''), cell(''), cell('Common Keys'), cell('Use main dps first')] },
    { values: [cell(''), cell(''), cell('Best in slot'), cell('vector', { ...pink, note: 'Only with burn team' }), cell('yoohee', grey)] },
    { values: [cell(''), cell(''), cell(''), cell('lainie', grey)] },
    { values: [cell(''), cell(''), cell('Good alternatives'), cell('harpsy', grey)] },
    { values: [cell(''), cell(''), cell('Okay to use')] },
    { values: [cell('Gunsmoke rotations:')] },
  ] }] };
  const b = parseSheet(sheet);
  const ok = b.length === 1 && b[0].doll === 'Asteria' && b[0].note === 'Use main dps first' && b[0].levels.best.length === 3 &&
    b[0].levels.best[0].highlighted && b[0].levels.best[0].note === 'Only with burn team' && !b[0].levels.best[1].highlighted &&
    b[0].levels.good.length === 1 && b[0].levels.okay.length === 0;
  console.log(ok ? 'selftest ok' : 'selftest FAILED ' + JSON.stringify(b)); process.exit(ok ? 0 : 1);
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const key = process.env.SHEETS_API_KEY;
  if (!key) throw new Error('SHEETS_API_KEY is not set.');
  const fields = 'sheets(properties(title,hidden),data.rowData.values(formattedValue,note,effectiveFormat.backgroundColor))';
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}?includeGridData=true&fields=${encodeURIComponent(fields)}&key=${key}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = (await res.text()).replace(key, '***').slice(0, 400);
    throw new Error(`Sheets API answered ${res.status}: ${body}`);
  }
  const doc = await res.json();
  for (const sh of doc.sheets) {   // short layout summary for the log
    const rd = (sh.data && sh.data[0] && sh.data[0].rowData) || [];
    const rowsTxt = rd.map(r => (r.values || []).map(c => c.formattedValue || ''));
    const hits = rowsTxt.filter(r => r.some(t => t.trim() === 'Common Keys')).length;
    console.log(`- "${sh.properties.title}"${sh.properties.hidden ? ' (hidden)' : ''}: ${rd.length} rows, ${hits} "Common Keys" rows`);
    if (false) {
      globalThis.shown = true;
      const k = rowsTxt.findIndex(r => r.some(t => t.trim() === 'Common Keys'));
      rowsTxt.slice(Math.max(0, k - 2), k + 7).forEach((r, i) => console.log('   ' + (k - 2 + i) + ': ' + JSON.stringify(r.map(t => t.slice(0, 20)).slice(0, 14))));
    }
  }
  // Visible tabs first; hidden tabs (class lists, import helpers) only add dolls the visible ones do not have.
  const blocks = [], have = new Set();
  for (const sh of [...doc.sheets.filter(x => !x.properties.hidden), ...doc.sheets.filter(x => x.properties.hidden)]) {
    for (const b of parseSheet(sh)) if (!have.has(b.doll)) { have.add(b.doll); blocks.push(b); }
  }
  const entries = blocks.reduce((n, b) => n + Object.values(b.levels).reduce((m, l) => m + l.length, 0), 0);
  const noted = blocks.reduce((n, b) => n + Object.values(b.levels).reduce((m, l) => m + l.filter(e => e.note).length, 0), 0);
  const pinkNoNote = blocks.reduce((n, b) => n + Object.values(b.levels).reduce((m, l) => m + l.filter(e => e.highlighted && !e.note).length, 0), 0);
  console.log(`Tabs: ${doc.sheets.length}, dolls: ${blocks.length}, entries: ${entries}, with a note: ${noted}, highlighted without a note: ${pinkNoNote}`);
  if (blocks.length < 30) throw new Error('Found far fewer dolls than expected; the sheet layout may have changed. Not saving.');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (_) {}
  const same = prev && JSON.stringify(prev.dolls) === JSON.stringify(blocks);
  if (same) { console.log('No changes.'); return; }
  fs.writeFileSync(OUT, JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), source: 'Gunsmoke Frontline Doll Info (Google Sheet)', dolls: blocks }, null, 1) + '\n');
  console.log('Wrote ' + path.relative(process.cwd(), OUT));
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { parseSheet, isReddish };
