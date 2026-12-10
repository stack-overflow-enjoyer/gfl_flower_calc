// Core logic: CSV parsing + optimiser. No DOM access, so it can run in a browser
// (it is inlined into FlowerCalc.html by build.js) or under Node for testing.

const CLASSES = ['Bulwark', 'Vanguard', 'Support', 'Sentinel'];

// ---------- CSV ----------
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
  return rows;
}

// Turns CSV text into { flowers, statClass, skipped }.
// A flower's `levels` maps stat name -> total level (primary + secondary + tertiary).
function loadFlowers(text) {
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('The file is empty.');
  const header = rows[0].map(h => h.trim());
  const need = ['instance_id', 'tier', 'primary_class', 'primary_stat', 'primary_pips',
    'secondary_stat', 'secondary_stat_class', 'secondary_stat_level',
    'tertiary_stat', 'tertiary_stat_class', 'tertiary_stat_level'];
  const missing = need.filter(n => !header.includes(n));
  if (missing.length) throw new Error('This does not look like a flower export. Missing columns: ' + missing.join(', '));
  const col = Object.fromEntries(header.map((h, i) => [h, i]));
  const get = (r, n) => (r[col[n]] || '').trim();

  const flowers = [], statClass = {};
  let skipped = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const cls = get(r, 'primary_class');
    if (!CLASSES.includes(cls) || !get(r, 'primary_stat')) { skipped++; continue; }
    const levels = {};
    const add = (stat, c, lvl) => {
      const n = parseInt(lvl, 10);
      if (!stat || !(n > 0)) return;
      levels[stat] = (levels[stat] || 0) + n;
      if (CLASSES.includes(c)) statClass[stat] = c;
    };
    add(get(r, 'primary_stat'), cls, get(r, 'primary_pips'));
    add(get(r, 'secondary_stat'), get(r, 'secondary_stat_class'), get(r, 'secondary_stat_level'));
    add(get(r, 'tertiary_stat'), get(r, 'tertiary_stat_class'), get(r, 'tertiary_stat_level'));
    flowers.push({
      id: get(r, 'instance_id') || ('row' + (i + 1)),
      tier: get(r, 'tier'),
      cls,
      primary: get(r, 'primary_stat'),
      levels,
    });
  }
  if (!flowers.length) throw new Error('No usable flowers were found in the file.');
  // Per-class totals (the "Imago Factor" a flower contributes) and total pips.
  for (const f of flowers) {
    f.imago = { Bulwark: 0, Vanguard: 0, Support: 0, Sentinel: 0 };
    f.pips = 0;
    for (const [stat, lvl] of Object.entries(f.levels)) {
      if (statClass[stat]) f.imago[statClass[stat]] += lvl;
      f.pips += lvl;
    }
  }
  return { flowers, statClass, skipped };
}

// ---------- Optimiser ----------
// slotTypes : array of 6 class names (one per slot, in slot order)
// imagoGoals: { Bulwark, Vanguard, Support, Sentinel } minimum Imago Factor wanted
// statGoals : [{ stat, level }] minimum total level wanted per stat
//
// Objective (strictly in this order):
//   1. minimise total shortfall (sum over every goal of how far under target we are)
//   2. then maximise the total pips of the chosen flowers
// Branch & bound over the slots; exact unless the time limit is hit.
function solve(flowers, slotTypes, imagoGoals, statGoals, opts = {}) {
  const timeLimitMs = opts.timeLimitMs || 20000;
  const t0 = Date.now();

  // Goal dimensions (zero targets are always met, so ignore them).
  const dims = [];
  for (const c of CLASSES) {
    const t = Math.max(0, Math.floor(Number(imagoGoals[c]) || 0));
    if (t > 0) dims.push({ kind: 'imago', key: c, target: t });
  }
  const merged = new Map();
  for (const g of statGoals) {
    const t = Math.max(0, Math.floor(Number(g.level) || 0));
    if (g.stat && t > 0) merged.set(g.stat, Math.max(merged.get(g.stat) || 0, t));
  }
  for (const [stat, t] of merged) dims.push({ kind: 'stat', key: stat, target: t });
  const D = dims.length;
  const targets = dims.map(d => d.target);

  const slotsPerType = {};
  for (const t of slotTypes) slotsPerType[t] = (slotsPerType[t] || 0) + 1;

  // Candidate list per type, with dominated flowers removed.
  const cand = {};
  for (const type of Object.keys(slotsPerType)) {
    const k = slotsPerType[type];
    let list = flowers.filter(f => f.cls === type).map(f => ({
      f,
      vec: dims.map(d => d.kind === 'imago' ? f.imago[d.key] : (f.levels[d.key] || 0)),
      pips: f.pips,
    }));
    if (list.length < k) {
      throw new Error(`You asked for ${k} ${type} flower${k > 1 ? 's' : ''} but the file only has ${list.length}.`);
    }
    // A flower can be dropped if at least k others are at least as good on every
    // dimension (k = slots of this type, so a free replacement always exists).
    list = list.filter((a, ai) => {
      let dom = 0;
      for (let bi = 0; bi < list.length && dom < k; bi++) {
        if (bi === ai) continue;
        const b = list[bi];
        if (b.pips < a.pips) continue;
        let ge = true, strict = b.pips > a.pips;
        for (let d = 0; d < D; d++) {
          if (b.vec[d] < a.vec[d]) { ge = false; break; }
          if (b.vec[d] > a.vec[d]) strict = true;
        }
        if (ge && (strict || bi < ai)) dom++;
      }
      return dom < k;
    });
    // Promising flowers first so good solutions are found early.
    const heur = c => {
      let s = c.pips / 100;
      for (let d = 0; d < D; d++) s += Math.min(c.vec[d], targets[d]);
      return s;
    };
    list.sort((a, b) => heur(b) - heur(a));
    cand[type] = list;
  }

  // Group slots of the same type together; remember each slot's original position.
  const order = slotTypes.map((type, pos) => ({ type, pos }))
    .sort((a, b) => cand[a.type].length - cand[b.type].length || a.type.localeCompare(b.type));
  const n = order.length;

  // Optimistic bound: best any single flower of that type can add, per dimension.
  const maxVec = {}, maxPips = {};
  for (const type of Object.keys(cand)) {
    maxVec[type] = dims.map((_, d) => Math.max(...cand[type].map(c => c.vec[d])));
    maxPips[type] = Math.max(...cand[type].map(c => c.pips));
  }
  const remVec = Array.from({ length: n + 1 }, () => new Array(D).fill(0));
  const remPips = new Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    for (let d = 0; d < D; d++) remVec[i][d] = remVec[i + 1][d] + maxVec[order[i].type][d];
    remPips[i] = remPips[i + 1] + maxPips[order[i].type];
  }

  const SHORT_W = 1000; // > max possible total pips, so shortfall always dominates
  let bestScore = -Infinity, bestPick = null, nodes = 0, timedOut = false;
  const pick = new Array(n);
  const cur = new Array(D).fill(0);

  function dfs(i, pips) {
    if (timedOut) return;
    if (i === n) {
      let short = 0;
      for (let d = 0; d < D; d++) short += Math.max(0, targets[d] - cur[d]);
      const score = -SHORT_W * short + pips;
      if (score > bestScore) { bestScore = score; bestPick = pick.slice(); }
      return;
    }
    const list = cand[order[i].type];
    const sameAsPrev = i > 0 && order[i - 1].type === order[i].type;
    // Within one type the order of picks doesn't matter, so only go "forward".
    const start = sameAsPrev ? pick[i - 1] + 1 : 0;
    for (let ci = start; ci < list.length; ci++) {
      if ((++nodes & 8191) === 0 && Date.now() - t0 > timeLimitMs) { timedOut = true; return; }
      const c = list[ci];
      let lb = 0;
      for (let d = 0; d < D; d++) {
        cur[d] += c.vec[d];
        const gap = targets[d] - cur[d] - remVec[i + 1][d];
        if (gap > 0) lb += gap;
      }
      const ub = -SHORT_W * lb + pips + c.pips + remPips[i + 1];
      if (ub > bestScore) { pick[i] = ci; dfs(i + 1, pips + c.pips); }
      for (let d = 0; d < D; d++) cur[d] -= c.vec[d];
      if (timedOut) return;
    }
  }
  dfs(0, 0);
  if (!bestPick) throw new Error('No valid combination of flowers exists for these slots.');

  // Rebuild in original slot order.
  const chosen = new Array(n);
  for (let i = 0; i < n; i++) chosen[order[i].pos] = cand[order[i].type][bestPick[i]].f;
  return { chosen, ...evaluate(chosen, imagoGoals, statGoals), optimal: !timedOut, nodes, ms: Date.now() - t0 };
}

// ---------- Formation (several dolls sharing one pool of flowers) ----------
// dolls: [{ slots: [6 class names], imago: {Bulwark..}, stats: [{stat, level}] }] in priority order.
// Each flower can be used once across the whole formation. Not an exact search (36 slots is too many):
//   1. solve the dolls one after another, each from the flowers the earlier ones left (exact per doll);
//   2. then hill-climb: swap flowers between dolls, or replace one with an unused flower, as long as that
//      lowers the shortfall (priority mode: doll 1 first, then doll 2...; balanced mode: the total).
// With a single doll this is exactly solve().
function goalDims(imagoGoals, statGoals) {
  const dims = [];
  for (const c of CLASSES) {
    const t = Math.max(0, Math.floor(Number(imagoGoals[c]) || 0));
    if (t > 0) dims.push({ kind: 'imago', key: c, target: t });
  }
  const merged = new Map();
  for (const g of statGoals) {
    const t = Math.max(0, Math.floor(Number(g.level) || 0));
    if (g.stat && t > 0) merged.set(g.stat, Math.max(merged.get(g.stat) || 0, t));
  }
  for (const [stat, t] of merged) dims.push({ kind: 'stat', key: stat, target: t });
  return dims;
}

function solveFormation(flowers, dolls, opts = {}) {
  const t0 = Date.now(), priority = opts.priority !== false, totalMs = opts.timeLimitMs || 25000;
  const n = dolls.length;
  if (!n) throw new Error('No dolls to calculate.');
  const used = new Set(), solved = [];
  const perDollMs = Math.max(1500, Math.floor(totalMs * 0.5 / n));
  for (let i = 0; i < n; i++) {
    const d = dolls[i];
    const pool = flowers.filter(f => !used.has(f));
    let res;
    try { res = solve(pool, d.slots, d.imago, d.stats, { timeLimitMs: perDollMs }); }
    catch (e) { throw new Error(`${d.label || 'Doll ' + (i + 1)}: ${e.message}`); }
    res.chosen.forEach(f => used.add(f));
    solved.push(res);
    if (opts.onProgress) opts.onProgress(i + 1, n);
  }
  const chosen = solved.map(r => r.chosen.slice());
  const finish = () => {
    const out = chosen.map((c, i) => ({ chosen: c, ...evaluate(c, dolls[i].imago, dolls[i].stats), optimal: n === 1 && solved[0].optimal, nodes: 0, ms: 0 }));
    return { dolls: out, shortfall: out.reduce((a, r) => a + r.shortfall, 0), metCount: out.filter(r => r.allMet).length,
      exact: n === 1 && solved[0].optimal, ms: Date.now() - t0 };
  };
  if (n === 1) { const r = finish(); r.dolls[0].nodes = solved[0].nodes; r.dolls[0].ms = solved[0].ms; return r; }

  // ----- hill climbing over the whole formation -----
  const dims = dolls.map(d => goalDims(d.imago, d.stats));
  const caches = dims.map(() => new Map());
  const vec = (di, f) => {
    let v = caches[di].get(f);
    if (!v) { v = dims[di].map(g => g.kind === 'imago' ? f.imago[g.key] : (f.levels[g.key] || 0)); caches[di].set(f, v); }
    return v;
  };
  const shortOf = (di, arr) => {
    let s = 0;
    for (let k = 0; k < dims[di].length; k++) {
      let sum = 0;
      for (let j = 0; j < arr.length; j++) sum += vec(di, arr[j])[k];
      if (sum < dims[di][k].target) s += dims[di][k].target - sum;
    }
    return s;
  };
  const sf = chosen.map((c, i) => shortOf(i, c));
  let pips = chosen.reduce((a, c) => a + c.reduce((x, f) => x + f.pips, 0), 0);
  const inUse = new Set(); chosen.forEach(c => c.forEach(f => inUse.add(f)));
  const free = {}; for (const c of CLASSES) free[c] = flowers.filter(f => f.cls === c && !inUse.has(f));
  // Is (newSf, newPips) better than the current state? Lexicographic in priority mode, summed otherwise.
  const better = (nsf, npips) => {
    if (priority) {
      for (let i = 0; i < n; i++) if (nsf[i] !== sf[i]) return nsf[i] < sf[i];
    } else {
      const a = nsf.reduce((x, y) => x + y, 0), b = sf.reduce((x, y) => x + y, 0);
      if (a !== b) return a < b;
    }
    return npips > pips;
  };
  const deadline = t0 + totalMs;
  let improved = true, guard = 0;
  const apply = (nsf, npips) => { for (let i = 0; i < n; i++) sf[i] = nsf[i]; pips = npips; };
  while (improved && Date.now() < deadline && guard++ < 200) {
    improved = false;
    for (let d1 = 0; d1 < n && Date.now() < deadline; d1++) {
      for (let s1 = 0; s1 < chosen[d1].length; s1++) {
        const cur = chosen[d1][s1];
        // (a) replace with an unused flower of the same class
        const fl = free[cur.cls];
        for (let k = 0; k < fl.length; k++) {
          const g = fl[k];
          chosen[d1][s1] = g;
          const nsf = sf.slice(); nsf[d1] = shortOf(d1, chosen[d1]);
          if (better(nsf, pips - cur.pips + g.pips)) { apply(nsf, pips - cur.pips + g.pips); fl[k] = cur; improved = true; break; }
          chosen[d1][s1] = cur;
        }
        const now = chosen[d1][s1];
        // (b) swap with another doll's flower of the same class; (c) the same, but the doll giving it up takes an unused one
        for (let d2 = 0; d2 < n; d2++) {
          if (d2 === d1) continue;
          for (let s2 = 0; s2 < chosen[d2].length; s2++) {
            const other = chosen[d2][s2];
            if (other.cls !== now.cls) continue;
            chosen[d1][s1] = other; chosen[d2][s2] = now;
            const nsf = sf.slice(); nsf[d1] = shortOf(d1, chosen[d1]); nsf[d2] = shortOf(d2, chosen[d2]);
            if (better(nsf, pips)) { apply(nsf, pips); improved = true; break; }
            // (c) d1 takes `other`, d2 gets a fresh unused flower g instead of `now`
            chosen[d1][s1] = other; chosen[d2][s2] = now;   // (restored below if nothing fits)
            const fl2 = free[now.cls];
            let done = false;
            // d2 loses `other` and takes `g`; d1 takes `other` and releases `now`
            for (let k = 0; k < fl2.length && !done; k++) {
              const g = fl2[k];
              chosen[d1][s1] = other; chosen[d2][s2] = g;
              const nsf2 = sf.slice(); nsf2[d1] = shortOf(d1, chosen[d1]); nsf2[d2] = shortOf(d2, chosen[d2]);
              const np = pips - now.pips + g.pips;
              if (better(nsf2, np)) { apply(nsf2, np); fl2[k] = now; improved = done = true; }
            }
            if (done) break;
            chosen[d1][s1] = now; chosen[d2][s2] = other;
          }
          if (chosen[d1][s1] !== now) break;
        }
      }
    }
  }
  return finish();
}

// Totals and goal status for a set of chosen flowers.
function evaluate(chosen, imagoGoals, statGoals) {
  const imago = { Bulwark: 0, Vanguard: 0, Support: 0, Sentinel: 0 };
  const stats = {};
  for (const f of chosen) {
    for (const c of CLASSES) imago[c] += f.imago[c];
    for (const [s, l] of Object.entries(f.levels)) stats[s] = (stats[s] || 0) + l;
  }
  const imagoRows = CLASSES.map(c => {
    const target = Math.max(0, Math.floor(Number(imagoGoals[c]) || 0));
    return { name: c, target, got: imago[c], short: Math.max(0, target - imago[c]) };
  });
  const merged = new Map();
  for (const g of statGoals) {
    const t = Math.max(0, Math.floor(Number(g.level) || 0));
    if (g.stat && t > 0) merged.set(g.stat, Math.max(merged.get(g.stat) || 0, t));
  }
  const statRows = [...merged].map(([name, target]) => {
    const got = stats[name] || 0;
    return { name, target, got, short: Math.max(0, target - got) };
  });
  const shortfall = [...imagoRows, ...statRows].reduce((a, r) => a + r.short, 0);
  return { imagoRows, statRows, stats, shortfall, allMet: shortfall === 0 };
}

// ---------- Screenshot text helpers (used after OCR) ----------
// Matches a skill row's level badge at the start of a line: "Lv.3", "Lv3", "Ly.3", "Bv:3"...
const LEVEL_RE = /^[^a-z0-9]*[lbi1][vy][\s.:;\-]*(\d{1,2})\b/i;

// "Lv.3 Attack Boost mam" -> { level: 3, rest: "Attack Boost mam" }, or null when there is no badge.
function splitLevel(text) {
  const m = LEVEL_RE.exec(text.trim());
  return m ? { level: parseInt(m[1], 10), rest: text.trim().slice(m[0].length).trim() } : null;
}

function normName(s) { return s.toLowerCase().replace(/[^a-z]/g, ''); }

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]; prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

// Best known skill for some OCR'd text. OCR often tacks junk on the end (the pip squares),
// so every leading run of words is tried and the best-scoring one wins.
// Returns { name, score } (score 0..1) or null.
function matchSkillName(text, known, minScore = 0.78) {
  const tokens = text.split(/\s+/).filter(t => /[a-z]{2,}/i.test(t));
  const targets = known.map(k => [k, normName(k)]);
  let best = null;
  for (let n = 1; n <= tokens.length; n++) {
    const q = normName(tokens.slice(0, n).join(' '));
    if (!q) continue;
    for (const [name, nk] of targets) {
      const score = 1 - editDistance(q, nk) / Math.max(q.length, nk.length);
      if (!best || score > best.score) best = { name, score };
    }
  }
  return best && best.score >= minScore ? best : null;
}

// rows: [{ level, text }] (level may be null) -> { matched: [{stat, level, raw}], unmatched: [{level, raw}] }
// The same skill read twice keeps the higher level.
function matchSkillRows(rows, known) {
  const matched = [], unmatched = [], seen = new Map();
  for (const r of rows) {
    const m = matchSkillName(r.text, known);
    if (!m) { unmatched.push({ level: r.level, raw: r.text }); continue; }
    const level = r.level == null ? 1 : r.level;
    if (seen.has(m.name)) { const e = seen.get(m.name); e.level = Math.max(e.level, level); continue; }
    const entry = { stat: m.name, level, raw: r.text, score: m.score, levelGuessed: r.level == null };
    seen.set(m.name, entry); matched.push(entry);
  }
  return { matched, unmatched };
}

// ---------- Doll list (units.json) ----------
// Format:  { "schemaVersion": 1, "generatedAt": "2026-12-09T00:00:00Z", "source": "...",
//            "units": [ { "id": "...", "name": "Doll name",
//                         "avatar": "DollAvatar/doll-name.png",   (optional, relative to this file)
//                         "stages": [ { "name": "Embryo", "bulwark": 0, "vanguard": 1, "support": 0, "sentinel": 5 }, ... ] } ] }
// Returns a cleaned copy, or throws if nothing usable is in it. Bad entries are dropped, not fatal.
function normalizeUnits(doc) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.units)) throw new Error('This is not a doll list file.');
  if (doc.schemaVersion != null && doc.schemaVersion > 1) {
    throw new Error('The doll list is in a newer format than this version of the app understands. Please get the latest app.');
  }
  const num = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 99 ? n : 0; };
  const units = [];
  for (const u of doc.units) {
    if (!u || typeof u.name !== 'string' || !u.name.trim() || !Array.isArray(u.stages)) continue;
    const stages = u.stages.filter(st => st && typeof st === 'object').map((st, i) => ({
      name: typeof st.name === 'string' && st.name.trim() ? st.name.trim() : 'Stage ' + (i + 1),
      // accept lower-case (the file format) or capitalised (an already-cleaned copy) so cleaning twice is safe
      Bulwark: num(st.bulwark ?? st.Bulwark), Vanguard: num(st.vanguard ?? st.Vanguard),
      Support: num(st.support ?? st.Support), Sentinel: num(st.sentinel ?? st.Sentinel),
    }));
    // `avatar` is a path relative to the list file (e.g. "DollAvatar/agent.png"); anything else is ignored.
    const avatar = typeof u.avatar === 'string' && /^[A-Za-z0-9][A-Za-z0-9._\-\/]*\.(png|webp|jpe?g)$/i.test(u.avatar) && !u.avatar.includes('..') ? u.avatar : undefined;
    // `slots` = how many flowers of each type the doll equips; kept only if it adds up to the six slots.
    let slots;
    if (u.slots && typeof u.slots === 'object') {
      const s = { Bulwark: num(u.slots.bulwark ?? u.slots.Bulwark), Vanguard: num(u.slots.vanguard ?? u.slots.Vanguard),
                  Support: num(u.slots.support ?? u.slots.Support), Sentinel: num(u.slots.sentinel ?? u.slots.Sentinel) };
      if (s.Bulwark + s.Vanguard + s.Support + s.Sentinel === 6) slots = s;
    }
    if (stages.length) units.push({ id: String(u.id ?? u.name), name: u.name.trim(), stages, ...(avatar ? { avatar } : {}), ...(slots ? { slots } : {}) });
  }
  if (!units.length) throw new Error('The doll list file has no usable dolls in it.');
  units.sort((a, b) => a.name.localeCompare(b.name));
  return { schemaVersion: 1, generatedAt: typeof doc.generatedAt === 'string' ? doc.generatedAt : '', source: typeof doc.source === 'string' ? doc.source : '', units };
}

// ---------- Skill templates ----------
// One template = { schemaVersion: 1, name, author?, description?, doll?, skills: [{ name, level }] }.
// Templates come from other people (shared files), so everything is cleaned and length-limited here.
const TEMPLATE_LIMITS = { name: 60, author: 40, description: 300, doll: 60, skills: 40, skillName: 60 };
function normalizeTemplate(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('This is not a template.');
  if (t.schemaVersion != null && t.schemaVersion > 1) throw new Error('This template is in a newer format than this version of the app understands.');
  const clean = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
  const name = clean(t.name, TEMPLATE_LIMITS.name);
  if (!name) throw new Error('The template has no name.');
  if (!Array.isArray(t.skills)) throw new Error('The template has no skill list.');
  const byName = new Map();
  for (const sk of t.skills) {
    if (!sk || typeof sk !== 'object') continue;
    const n = clean(sk.name ?? sk.stat, TEMPLATE_LIMITS.skillName);
    const lv = Math.floor(Number(sk.level));
    if (!n || !Number.isFinite(lv) || lv < 1) continue;
    byName.set(n, Math.max(byName.get(n) || 0, Math.min(99, lv)));
  }
  if (!byName.size) throw new Error('The template has no usable skills.');
  if (byName.size > TEMPLATE_LIMITS.skills) throw new Error(`The template has more than ${TEMPLATE_LIMITS.skills} skills.`);
  const out = { schemaVersion: 1, name, skills: [...byName].map(([n, level]) => ({ name: n, level })) };
  const author = clean(t.author, TEMPLATE_LIMITS.author), description = clean(t.description, TEMPLATE_LIMITS.description), doll = clean(t.doll, TEMPLATE_LIMITS.doll);
  if (author) out.author = author;
  if (description) out.description = description;
  if (doll) out.doll = doll;
  const stage = Math.floor(Number(t.stage));
  if (doll && stage >= 1 && stage <= 6) out.stage = stage;
  return out;
}
// A whole formation: { kind: 'formation', name, author?, description?, priority?, dolls: [1..6 x
//   { doll?, slots: [6 classes], imago: {Bulwark..Sentinel}, skills: [{ name, level }] }] }
function normalizeFormationTemplate(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t) || !Array.isArray(t.dolls)) throw new Error('This is not a formation template.');
  if (t.schemaVersion != null && t.schemaVersion > 1) throw new Error('This template is in a newer format than this version of the app understands.');
  const clean = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
  const name = clean(t.name, TEMPLATE_LIMITS.name);
  if (!name) throw new Error('The template has no name.');
  if (!t.dolls.length) throw new Error('The formation has no dolls.');
  if (t.dolls.length > 6) throw new Error('A formation has at most 6 dolls.');
  const dolls = t.dolls.map((d, i) => {
    if (!d || typeof d !== 'object') throw new Error(`Doll ${i + 1} is not valid.`);
    if (!Array.isArray(d.slots) || d.slots.length !== 6 || d.slots.some(c => !CLASSES.includes(c))) throw new Error(`Doll ${i + 1} needs six flower types.`);
    const imago = {};
    for (const c of CLASSES) imago[c] = Math.min(99, Math.max(0, Math.floor(Number(d.imago && d.imago[c])) || 0));
    const byName = new Map();
    for (const sk of Array.isArray(d.skills) ? d.skills : []) {
      if (!sk || typeof sk !== 'object') continue;
      const n = clean(sk.name ?? sk.stat, TEMPLATE_LIMITS.skillName), lv = Math.floor(Number(sk.level));
      if (n && Number.isFinite(lv) && lv >= 1) byName.set(n, Math.max(byName.get(n) || 0, Math.min(99, lv)));
    }
    if (byName.size > TEMPLATE_LIMITS.skills) throw new Error(`Doll ${i + 1} has more than ${TEMPLATE_LIMITS.skills} skills.`);
    const out = { slots: d.slots.slice(), imago, skills: [...byName].map(([n, level]) => ({ name: n, level })) };
    const doll = clean(d.doll, TEMPLATE_LIMITS.doll);
    if (doll) out.doll = doll;
    const stage = Math.floor(Number(d.stage));
    if (doll && stage >= 1 && stage <= 6) out.stage = stage;
    return out;
  });
  const out = { schemaVersion: 1, kind: 'formation', name, dolls };
  const author = clean(t.author, TEMPLATE_LIMITS.author), description = clean(t.description, TEMPLATE_LIMITS.description);
  if (author) out.author = author;
  if (description) out.description = description;
  if (typeof t.priority === 'boolean') out.priority = t.priority;
  return out;
}
const normalizeAnyTemplate = t => t && typeof t === 'object' && Array.isArray(t.dolls) ? normalizeFormationTemplate(t) : normalizeTemplate(t);
// Text from a file or a paste: one template, an array of them, or a { templates: [...] } index.
// Returns { templates, errors }; bad entries are reported, not fatal, unless nothing is usable.
function parseTemplates(text) {
  let raw;
  try { raw = typeof text === 'string' ? JSON.parse(text) : text; } catch (_) { throw new Error('That is not valid template text (it could not be read as JSON).'); }
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.templates)) {
    if (raw.schemaVersion != null && raw.schemaVersion > 1) throw new Error('The template list is in a newer format than this version of the app understands.');
    raw = raw.templates;
  }
  const list = Array.isArray(raw) ? raw : [raw];
  const templates = [], errors = [];
  list.forEach((t, i) => { try { const n = normalizeAnyTemplate(t); if (t && typeof t.id === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(t.id)) n.id = t.id; templates.push(n); } catch (e) { errors.push(`#${i + 1}: ${e.message}`); } });
  if (!templates.length) throw new Error(errors[0] ? errors[0].replace(/^#\d+: /, '') : 'No templates found.');
  return { templates, errors };
}

if (typeof module !== 'undefined') module.exports = { CLASSES, parseCSV, loadFlowers, solve, solveFormation, evaluate, splitLevel, matchSkillName, matchSkillRows, normalizeUnits, normalizeTemplate, normalizeFormationTemplate, normalizeAnyTemplate, parseTemplates };
