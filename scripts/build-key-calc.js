#!/usr/bin/env node
// Merges the two community sheets (data/common_keys_guide.json = sheet 1, data/key_optimisation.json = sheet 2)
// into data/key_calc.json: for every doll, the keys it can use, how good each is (rank), the stats wanted on it,
// any note, and any condition on the rest of the team. The app reads only this file for "Calculate keys".
// Settings (nicknames, per-key team conditions) live in data/key_calc_config.json.
//   node scripts/build-key-calc.js            writes data/key_calc.json
//   node scripts/build-key-calc.js --selftest checks the parsing helpers
'use strict';
const fs = require('fs'), path = require('path');
const DATA = path.join(__dirname, '..', 'data');
const rd = f => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const norm = s => String(s || '').toLowerCase().replace(/\(cn\)/g, '').replace(/[^a-z0-9]/g, '');
const TOK = { atk: 'Attack Boost', cd: 'Crit DMG', cr: 'Crit Rate', hp: 'Health Boost', def: 'Defense Boost' };

function makeResolver(keyDoc, cfg) {
  const canon = {};
  for (const k of keyDoc.keys) canon[norm(k.doll.name)] = k.doll.name;
  const al = {}; for (const [a, b] of Object.entries(cfg.aliases || {})) al[norm(a)] = norm(b);
  return x => { const n = norm(x), k = al[n] || n; return canon[k] || null; };
}

// Team condition from a sheet-2 requirement and/or a sheet-1 note. Returns null or
// { any:[dolls] } | { all:[dolls] } | { elem, n, soft?, alt? }.
function parseRule(resolve, cfg, owner, req, note) {
  const txt = [req, note].filter(Boolean).join(' | ').toLowerCase();
  let names = null, m = txt.match(/([a-z\- ]+?)\s*(?:\bor\b|\/)\s*([a-z\- ]+?)\s+in a team/);
  if (m) names = [resolve(m[1].trim()), resolve(m[2].trim())];
  else { const mm = String(req || '').toLowerCase().match(/^\s*([a-z\-]+)\s+or\s+([a-z\-]+)\s*$/); if (mm) names = [resolve(mm[1]), resolve(mm[2])]; }
  if (names && names.every(Boolean)) return { any: names };
  if (/need (?:s )?springfield/.test(txt)) { const d = resolve('springfield'); if (d) return { all: [d] }; }
  m = txt.match(/need (\d) more (\w+)(?: or (\w+))? doll in team/);
  if (m && (cfg.elements || {})[m[2]]) { const r = { elem: cfg.elements[m[2]], n: +m[1] }; if (m[3]) { r.soft = true; r.alt = m[3]; } return r; }
  if ((cfg.ownerRules || {})[owner]) return cfg.ownerRules[owner];
  // A requirement that simply names other dolls ("Cecilia", "V6 & Mityl", "Requirement: mityl") needs them all in the team.
  // Notes only count when written as "Requirement: ..."; negatives ("No Loreley") and soft preferences are ignored.
  const segs = [];
  for (const t of String(req || '').toLowerCase().split('|')) segs.push(t);
  const rm = String(note || '').toLowerCase().match(/requirement:\s*([^\n]+)/);
  if (rm) segs.push(rm[1]);
  const all = [];
  for (const sg of segs) for (const tok of sg.split(/[,;&\n]|\band\b/)) {
    const t = tok.trim();
    if (!t || /^no\b|^not\b|\bnot\b|\bwithout\b/.test(t)) continue;
    const d = resolve(t);
    if (d && !all.includes(d)) all.push(d);
  }
  return all.length ? { all } : null;
}

// Doll level conditions written like "v3", "lind v6" or "basti v2, spawn". No name means the doll that holds the key.
// Returns [{ doll: name|null, min }].
function parseVreq(resolve, ...texts) {
  const out = [];
  for (const t of texts) for (const tok of String(t || '').toLowerCase().split(/[,;|&\n]|\band\b/)) {
    const m = tok.trim().match(/^(?:([a-z\- ]+?)\s+)?v([0-6])$/);
    if (!m) continue;
    const doll = m[1] ? resolve(m[1].trim()) : null;
    if (m[1] && !doll) continue;
    if (!out.some(q => q.doll === doll && q.min === +m[2])) out.push({ doll, min: +m[2] });
  }
  return out;
}

function build() {
  const keyDoc = rd('common_keys.json'), cfg = rd('key_calc_config.json');
  const guide = rd('common_keys_guide.json'), opt = rd('key_optimisation.json');
  const resolve = makeResolver(keyDoc, cfg), warn = new Set();
  const note1 = {};                       // sheet-1 notes, by "doll|key"
  const dolls = {};
  for (const g of guide.dolls) {
    const d = resolve(g.doll); if (!d) { warn.add('guide doll: ' + g.doll); continue; }
    const e = dolls[d] = dolls[d] || { elem: g.tab || '', sheet1: [], sheet2: [], other: [] };
    if (g.tab) e.elem = g.tab;
    for (const [lv, es] of Object.entries(g.levels || {})) for (const x of es) {
      const k = resolve(x.name);
      if (!k) { (e.other = e.other || []).push({ level: lv, text: x.name, note: x.note || '' }); if (!/^any/i.test(x.name)) warn.add('guide key: ' + x.name); continue; }
      if (x.note) note1[d + '|' + k] = x.note;
      e.sheet1.push({ key: k, level: lv, note: x.note || '' });
    }
  }
  for (const b of opt.dolls) {
    const d = resolve(b.doll); if (!d) { warn.add('stats doll: ' + b.doll); continue; }
    const e = dolls[d] = dolls[d] || { elem: b.tab || '', sheet1: [], sheet2: [], other: [] };
    if (!e.elem && b.tab) e.elem = b.tab;
    for (const x of b.entries) {
      const k = resolve(x.key); if (!k) { warn.add('stats key: ' + x.key); continue; }
      e.sheet2.push({ key: k, rank: x.rank, requirement: x.requirement || '', stats: x.stats || '', note: x.note || '' });
    }
  }
  const LV = { best: 'BIS', good: 'Good', okay: 'Okay' };
  const out = {};
  for (const [d, e] of Object.entries(dolls)) {
    const entries = [];
    if (e.sheet2.length) {
      for (const x of e.sheet2) {
        if (x.rank === 'F') continue;     // AVOID: never suggested
        const m = x.stats.match(/^\s*(\w+)\s*\+\s*(\w+)\s+(\w+)\s*$/);
        const want = (m ? [m[1], m[2], m[3]] : [x.stats.trim()]).map(t => TOK[t] || t);
        entries.push({ key: x.key, rank: x.rank, want, req: x.requirement, note: x.note,
          rule: parseRule(resolve, cfg, x.key, x.requirement, note1[d + '|' + x.key] || x.note),
          vreq: parseVreq(resolve, x.requirement, x.note, note1[d + '|' + x.key]), src: 2 });
      }
    } else {
      for (const x of e.sheet1) entries.push({ key: x.key, rank: LV[x.level] || x.level, want: null, req: '', note: x.note,
        rule: parseRule(resolve, cfg, x.key, '', x.note), vreq: parseVreq(resolve, x.note), src: 1 });
    }
    // Display-only data for the Keys page: the guide sheet's BIS/Good/Okay lists, and the AVOID rows of the stats sheet.
    const rec = { best: [], good: [], okay: [] };
    for (const x of e.sheet1) (rec[x.level] = rec[x.level] || []).push({ key: x.key, note: x.note });
    const other = (e.other || []).map(x => ({ lv: x.level, text: x.text, note: x.note }));
    const avoid = e.sheet2.filter(x => x.rank === 'F').map(x => ({ key: x.key, note: x.note }));
    out[d] = { elem: e.elem, src: e.sheet2.length ? 2 : 1, entries, rec, other, avoid };
  }
  return { out, warn: [...warn], legend: opt.legend };
}

if (process.argv.includes('--selftest')) {
  const cfg = rd('key_calc_config.json'), kd = rd('common_keys.json'), r = makeResolver(kd, cfg);
  const eq = (a, b, n) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.error('FAIL', n, JSON.stringify(a), JSON.stringify(b)); process.exit(1); } };
  eq(r('Qj'), 'Qiongjiu', 'alias'); eq(r('ots-14'), 'OTs-14', 'norm');
  eq(parseRule(r, cfg, 'Vector', 'loreley', ''), { any: ['Vector', 'Loreley'] }, 'vector default');
  eq(parseRule(r, cfg, 'Nemesis Gnosis', '', 'need 1 more corro doll in team'), { elem: 'Corrosion', n: 1 }, 'elem');
  eq(parseRule(r, cfg, 'Nemesis Gnosis', '', 'need springfield'), { all: ['Springfield'] }, 'all');
  eq(parseRule(r, cfg, 'Yoohee', '', ''), null, 'none');
  eq(parseRule(r, cfg, 'Robella', 'Cecilia', ''), { all: ['Cecilia'] }, 'named doll');
  eq(parseRule(r, cfg, 'Nikketa', 'V6 & Mityl', ''), { all: ['Mityl'] }, 'named doll with v');
  eq(parseRule(r, cfg, 'Nikketa', '', 'Requirement: mityl\nmust stand on tile'), { all: ['Mityl'] }, 'note requirement');
  eq(parseRule(r, cfg, 'Ksenia', 'No Loreley', ''), null, 'negative');
  eq(parseRule(r, cfg, 'Robella', '', 'Slightly lower uptime without Cecilia'), null, 'soft');
  eq(parseVreq(r, 'basti v2, spawn', 'v6, zero-form'), [{ doll: 'Basti', min: 2 }, { doll: null, min: 6 }], 'vreq');
  eq(parseVreq(r, 'V1 & Bonded', 'v6 and basti v2'), [{ doll: null, min: 1 }, { doll: null, min: 6 }, { doll: 'Basti', min: 2 }], 'vreq &');
  eq(parseVreq(r, 'slightly better uptime at v6 or with loreley'), [], 'vreq prose');
  console.log('selftest ok'); process.exit(0);
}
const { out, warn, legend } = build();
const n = Object.values(out).reduce((a, d) => a + d.entries.length, 0);
if (Object.keys(out).length < 30 || n < 300) { console.error('Too little data (' + Object.keys(out).length + ' dolls, ' + n + ' entries); not saving.'); process.exit(1); }
fs.writeFileSync(path.join(DATA, 'key_calc.json'), JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(),
  sources: ['GFL2 EN Gunsmoke Frontline Doll Info (BPD and contributors)', 'Common Key Optimizations (Hibiki61)'], legend, dolls: out }, null, 1) + '\n');
console.log('Wrote data/key_calc.json: ' + Object.keys(out).length + ' dolls, ' + n + ' entries' + (warn.length ? '; unresolved: ' + warn.join(', ') : ''));
