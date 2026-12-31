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

// Turns CSV text into { flowers, statClass, primaryClass, skipped }. `primaryClass` lists the primary (guaranteed) stats;
// every other stat is a secondary.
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

  const flowers = [], statClass = {}, primaryClass = {};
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
    primaryClass[get(r, 'primary_stat')] = cls;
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
  return { flowers, statClass, primaryClass, skipped };
}

// ---------- Optimiser ----------
// slotTypes : array of 6 class names (one per slot, in slot order)
// imagoGoals: { Bulwark, Vanguard, Support, Sentinel } minimum Imago Factor wanted
// statGoals : [{ stat, level, pool?, w? }] minimum total level wanted per stat. pool 'secondary' marks a ranked,
//             optional goal (list order = rank); anything else is a required one (primary skills).
// sec       : { manual: bool } how secondaries are weighted: by rank (N, N-1 ... 1) or by the typed-in w of each goal.
//
// Objective, in this order:
//   1. minimise the shortfall on required goals (Imago Factor + primary skills)
//   2. maximise the secondary score: the sum of weight x share of the goal's pips reached (unreachable goals still earn what they reach)
//   3. then maximise the total pips of the chosen flowers
// Branch & bound over the slots; exact unless the time limit is hit.

// Splits the goals into required and secondary dimensions. dims = [imago..., required stats..., secondary stats (rank order)].
function buildGoals(imagoGoals, statGoals, sec) {
  const dims = [];
  for (const c of CLASSES) {
    const t = Math.max(0, Math.floor(Number(imagoGoals[c]) || 0));
    if (t > 0) dims.push({ kind: 'imago', key: c, target: t, req: true });
  }
  const req = new Map(), secs = new Map();
  for (const g of statGoals) {
    const t = Math.max(0, Math.floor(Number(g.level) || 0));
    if (!g.stat || t <= 0) continue;
    if (g.pool === 'secondary') { if (!secs.has(g.stat)) secs.set(g.stat, { t, w: Number(g.w) > 0 ? Number(g.w) : 1 }); else secs.get(g.stat).t = Math.max(secs.get(g.stat).t, t); }
    else req.set(g.stat, Math.max(req.get(g.stat) || 0, t));
  }
  for (const [stat, t] of req) dims.push({ kind: 'stat', key: stat, target: t, req: true });
  const manual = !!(sec && sec.manual);
  const list = [...secs].filter(([stat]) => !req.has(stat));
  list.forEach(([stat, o], i) => {
    // automatic weights: the ranks step down one at a time (N, N-1 ... 1)
    const w = manual ? o.w : list.length - i;
    dims.push({ kind: 'stat', key: stat, target: o.t, req: false, w });
  });
  const reqIdx = [], secIdx = [];
  dims.forEach((d, i) => (d.req ? reqIdx : secIdx).push(i));
  return { dims, reqIdx, secIdx };
}
// Fills out[] with the objective vector (compare lexicographically, bigger is better). `rem` is what the remaining
// slots could still add at best (omit it for a finished pick).
function objective(G, cur, rem, pips, out) {
  let k = 0, short = 0;
  for (const i of G.reqIdx) { const gap = G.dims[i].target - cur[i] - (rem ? rem[i] : 0); if (gap > 0) short += gap; }
  out[k++] = -short;
  if (G.secIdx.length) {
    let sum = 0;
    for (const i of G.secIdx) { const d = G.dims[i]; sum += d.w * Math.min(d.target, cur[i] + (rem ? rem[i] : 0)) / d.target; }
    out[k++] = sum;
  }
  out[k++] = pips;
  return out;
}
const EPS = 1e-9;
function lexGreater(a, b) {
  for (let i = 0; i < a.length; i++) { if (a[i] > b[i] + EPS) return true; if (a[i] < b[i] - EPS) return false; }
  return false;
}

function solve(flowers, slotTypes, imagoGoals, statGoals, opts = {}) {
  const timeLimitMs = opts.timeLimitMs || 20000;
  const t0 = Date.now();

  const G = buildGoals(imagoGoals, statGoals, opts.sec);
  const dims = G.dims;
  const D = dims.length;
  const targets = dims.map(d => d.target);
  const K = objective(G, new Array(D).fill(0), null, 0, []).length;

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

  let bestVec = new Array(K).fill(-Infinity), bestPick = null, nodes = 0, timedOut = false;
  const pick = new Array(n);
  const cur = new Array(D).fill(0);
  const tmp = new Array(K).fill(0);

  function dfs(i, pips) {
    if (timedOut) return;
    if (i === n) {
      objective(G, cur, null, pips, tmp);
      if (lexGreater(tmp, bestVec)) { bestVec = tmp.slice(); bestPick = pick.slice(); }
      return;
    }
    const list = cand[order[i].type];
    const sameAsPrev = i > 0 && order[i - 1].type === order[i].type;
    // Within one type the order of picks doesn't matter, so only go "forward".
    const start = sameAsPrev ? pick[i - 1] + 1 : 0;
    for (let ci = start; ci < list.length; ci++) {
      if ((++nodes & 8191) === 0 && Date.now() - t0 > timeLimitMs) { timedOut = true; return; }
      const c = list[ci];
      for (let d = 0; d < D; d++) cur[d] += c.vec[d];
      objective(G, cur, remVec[i + 1], pips + c.pips + remPips[i + 1], tmp);   // optimistic bound
      if (lexGreater(tmp, bestVec)) { pick[i] = ci; dfs(i + 1, pips + c.pips); }
      for (let d = 0; d < D; d++) cur[d] -= c.vec[d];
      if (timedOut) return;
    }
  }
  dfs(0, 0);
  if (!bestPick) throw new Error('No valid combination of flowers exists for these slots.');

  // Rebuild in original slot order.
  const chosen = new Array(n);
  for (let i = 0; i < n; i++) chosen[order[i].pos] = cand[order[i].type][bestPick[i]].f;
  return { chosen, ...evaluate(chosen, imagoGoals, statGoals, opts.sec), optimal: !timedOut, nodes, ms: Date.now() - t0 };
}

// ---------- Formation (several dolls sharing one pool of flowers) ----------
// dolls: [{ slots: [6 class names], imago: {Bulwark..}, stats: [{stat, level}] }] in priority order.
// Each flower can be used once across the whole formation. Not an exact search (36 slots is too many):
//   1. solve the dolls one after another, each from the flowers the earlier ones left (exact per doll);
//   2. then hill-climb: swap flowers between dolls, or replace one with an unused flower, as long as that
//      lowers the shortfall (priority mode: doll 1 first, then doll 2...; balanced mode: the total).
// With a single doll this is exactly solve().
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
    try { res = solve(pool, d.slots, d.imago, d.stats, { timeLimitMs: perDollMs, sec: d.sec }); }
    catch (e) { throw new Error(`${d.label || 'Doll ' + (i + 1)}: ${e.message}`); }
    res.chosen.forEach(f => used.add(f));
    solved.push(res);
    if (opts.onProgress) opts.onProgress(i + 1, n);
  }
  const chosen = solved.map(r => r.chosen.slice());
  const finish = () => {
    const out = chosen.map((c, i) => ({ chosen: c, ...evaluate(c, dolls[i].imago, dolls[i].stats, dolls[i].sec), optimal: n === 1 && solved[0].optimal, nodes: 0, ms: 0 }));
    return { dolls: out, shortfall: out.reduce((a, r) => a + r.shortfall, 0), metCount: out.filter(r => r.allMet).length,
      secScore: out.reduce((a, r) => a + r.secScore, 0) / n,
      exact: n === 1 && solved[0].optimal, ms: Date.now() - t0 };
  };
  if (n === 1) { const r = finish(); r.dolls[0].nodes = solved[0].nodes; r.dolls[0].ms = solved[0].ms; return r; }

  // ----- hill climbing over the whole formation -----
  const Gs = dolls.map(d => buildGoals(d.imago, d.stats, d.sec));
  const dims = Gs.map(G => G.dims);
  const caches = dims.map(() => new Map());
  const vec = (di, f) => {
    let v = caches[di].get(f);
    if (!v) { v = dims[di].map(g => g.kind === 'imago' ? f.imago[g.key] : (f.levels[g.key] || 0)); caches[di].set(f, v); }
    return v;
  };
  // Quality of one doll's picks: the objective vector without the pips entry (bigger is better).
  const qOf = (di, arr) => {
    const cur = new Array(dims[di].length).fill(0);
    for (let j = 0; j < arr.length; j++) { const v = vec(di, arr[j]); for (let k = 0; k < cur.length; k++) cur[k] += v[k]; }
    const out = objective(Gs[di], cur, null, 0, []); out.pop(); return out;
  };
  const q = chosen.map((c, i) => qOf(i, c));
  let pips = chosen.reduce((a, c) => a + c.reduce((x, f) => x + f.pips, 0), 0);
  const inUse = new Set(); chosen.forEach(c => c.forEach(f => inUse.add(f)));
  const free = {}; for (const c of CLASSES) free[c] = flowers.filter(f => f.cls === c && !inUse.has(f));
  const sumQ = qs => { const m = Math.max(...qs.map(x => x.length)); const o = new Array(m).fill(0); qs.forEach(x => x.forEach((v, k) => { o[k] += v; })); return o; };
  const sameQ = (a, b) => a.length === b.length && a.every((v, k) => Math.abs(v - b[k]) <= EPS);
  // Is (nq, npips) better than the current state? Lexicographic doll by doll in priority mode, summed otherwise.
  const better = (nq, npips) => {
    if (priority) {
      for (let i = 0; i < n; i++) if (!sameQ(nq[i], q[i])) return lexGreater(nq[i], q[i]);
    } else {
      const a = sumQ(nq), b = sumQ(q);
      if (!sameQ(a, b)) return lexGreater(a, b);
    }
    return npips > pips;
  };
  const deadline = t0 + totalMs;
  let improved = true, guard = 0;
  const apply = (nq, npips) => { for (let i = 0; i < n; i++) q[i] = nq[i]; pips = npips; };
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
          const nsf = q.slice(); nsf[d1] = qOf(d1, chosen[d1]);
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
            const nsf = q.slice(); nsf[d1] = qOf(d1, chosen[d1]); nsf[d2] = qOf(d2, chosen[d2]);
            if (better(nsf, pips)) { apply(nsf, pips); improved = true; break; }
            // (c) d1 takes `other`, d2 gets a fresh unused flower g instead of `now`
            chosen[d1][s1] = other; chosen[d2][s2] = now;   // (restored below if nothing fits)
            const fl2 = free[now.cls];
            let done = false;
            // d2 loses `other` and takes `g`; d1 takes `other` and releases `now`
            for (let k = 0; k < fl2.length && !done; k++) {
              const g = fl2[k];
              chosen[d1][s1] = other; chosen[d2][s2] = g;
              const nsf2 = q.slice(); nsf2[d1] = qOf(d1, chosen[d1]); nsf2[d2] = qOf(d2, chosen[d2]);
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
// shortfall counts only the required goals (Imago Factor + primary skills); secondary goals are reported in
// secShort / secScore (0..1, share of the total weight reached, with unreachable goals earning partial credit).
function evaluate(chosen, imagoGoals, statGoals, sec) {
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
  const G = buildGoals(imagoGoals, statGoals, sec);
  const statRows = G.dims.filter(d => d.kind === 'stat').map(d => {
    const got = stats[d.key] || 0;
    const row = { name: d.key, target: d.target, got, short: Math.max(0, d.target - got), pool: d.req ? 'primary' : 'secondary' };
    if (!d.req) { row.w = d.w; row.frac = Math.min(1, got / d.target); }
    return row;
  });
  const shortfall = [...imagoRows, ...statRows.filter(r => r.pool === 'primary')].reduce((a, r) => a + r.short, 0);
  const secRows = statRows.filter(r => r.pool === 'secondary');
  const secShort = secRows.reduce((a, r) => a + r.short, 0);
  const wTotal = secRows.reduce((a, r) => a + r.w, 0);
  const secScore = wTotal ? secRows.reduce((a, r) => a + r.w * r.frac, 0) / wTotal : 1;
  return { imagoRows, statRows, stats, shortfall, secShort, secScore, allMet: shortfall === 0 && secShort === 0, reqMet: shortfall === 0 };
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
// Skill list of a template: order is kept (secondary skills are ranked by it); optional weight `w` (0.5-10).
function cleanSkillList(list, clean) {
  const byName = new Map();
  for (const sk of Array.isArray(list) ? list : []) {
    if (!sk || typeof sk !== 'object') continue;
    const n = clean(sk.name ?? sk.stat, TEMPLATE_LIMITS.skillName), lv = Math.floor(Number(sk.level));
    if (!n || !Number.isFinite(lv) || lv < 1) continue;
    const e = byName.get(n) || { name: n, level: 0 };
    e.level = Math.max(e.level, Math.min(99, lv));
    const w = Number(sk.w);
    if (w > 0) e.w = Math.min(10, Math.max(0.5, Math.round(w * 10) / 10));
    byName.set(n, e);
  }
  return [...byName.values()];
}
// Scoring options shared by both template kinds. Secondaries are always weighted; "mode" is still written so older copies can read the file,
// and a template saved as "strict" is simply scored by weight now.
function applySecOptions(out, t) {
  out.mode = 'weighted'; if (t.manual === true) out.manual = true;
}
function normalizeTemplate(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('This is not a template.');
  if (t.schemaVersion != null && t.schemaVersion > 1) throw new Error('This template is in a newer format than this version of the app understands.');
  const clean = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
  const name = clean(t.name, TEMPLATE_LIMITS.name);
  if (!name) throw new Error('The template has no name.');
  if (!Array.isArray(t.skills)) throw new Error('The template has no skill list.');
  const skills = cleanSkillList(t.skills, clean);
  if (!skills.length) throw new Error('The template has no usable skills.');
  if (skills.length > TEMPLATE_LIMITS.skills) throw new Error(`The template has more than ${TEMPLATE_LIMITS.skills} skills.`);
  const out = { schemaVersion: 1, name, skills };
  applySecOptions(out, t);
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
    const skills = cleanSkillList(d.skills, clean);
    if (skills.length > TEMPLATE_LIMITS.skills) throw new Error(`Doll ${i + 1} has more than ${TEMPLATE_LIMITS.skills} skills.`);
    const out = { slots: d.slots.slice(), imago, skills };
    applySecOptions(out, d);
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


// ---------- Skill keys (Keys tab) ----------
const KEY_STAT_NAMES = { 'crit chance': 'Crit Rate', 'crit rate': 'Crit Rate', 'crit damage': 'Crit DMG', 'crit dmg': 'Crit DMG',
  'attack boost': 'Attack Boost', 'health boost': 'Health Boost', 'defense boost': 'Defense Boost', 'defence boost': 'Defense Boost' };
function keyStatName(n) { const t = String(n || '').trim(); return KEY_STAT_NAMES[t.toLowerCase()] || t; }

// Reads the owned-keys CSV from the logger. Returns { keys, error }. Each key: { gid, upgraded, equipped, onGid, stats:[{name,rank,value}] }.
function parseKeysCsv(text) {
  const rows = parseCSV(String(text || ''));
  if (rows.length < 2) return { keys: [], error: 'That file has no rows.' };
  const head = rows[0].map(c => c.trim().toLowerCase());
  const col = n => head.indexOf(n);
  if (col('doll_id') < 0 || col('upgraded') < 0) return { keys: [], error: 'This does not look like the skill keys CSV (no doll_id / upgraded columns).' };
  const keys = [];
  for (const r of rows.slice(1)) {
    const get = n => (col(n) >= 0 ? (r[col(n)] || '').trim() : '');
    const gid = parseInt(get('doll_id'), 10);
    if (!(gid > 0)) continue;
    const stats = [];
    for (let i = 1; i <= 3; i++) {
      const name = keyStatName(get('stat_' + i + '_name'));
      if (!name) continue;
      const rank = parseInt(get('stat_' + i + '_rank'), 10), value = parseFloat(get('stat_' + i + '_value'));
      stats.push({ name, rank: rank > 0 ? rank : null, value: isFinite(value) ? value : null });
    }
    const eq = parseInt(get('equipped_doll_id'), 10);
    keys.push({ gid, upgraded: /^true$/i.test(get('upgraded')), equipped: /^true$/i.test(get('equipped')), onGid: eq > 0 ? eq : null, stats });
  }
  return { keys, error: keys.length ? '' : 'No keys were found in that file.' };
}

// Joins the scraped key list (data/common_keys.json), the id table (data/doll_ids.json) and the owned keys.
// Returns { entries:[{key, copies, best}], unknown:[game ids in the CSV that the table does not know], nameOf(gid) }.
function buildKeyView(keyDoc, idDoc, owned) {
  const toDoll = {}, toGid = {};
  for (const [gid, d] of Object.entries((idDoc && idDoc.dolls) || {})) { toDoll[gid] = d.doll; toGid[d.doll] = +gid; }
  const list = (keyDoc && keyDoc.keys) || [];
  const dollName = {}; for (const k of list) dollName[k.doll.id] = k.doll.name;
  const byDoll = {}, unknown = new Set();
  for (const o of owned || []) {
    const d = toDoll[o.gid];
    if (!d) { unknown.add(o.gid); continue; }
    (byDoll[d] = byDoll[d] || []).push(o);
  }
  const entries = list.map(key => {
    // The logger lists a key's stats in its own order (the key's built-in stat usually comes last), so put that one first.
    const baseName = key.attributes && key.attributes[0] ? keyStatName(key.attributes[0].name) : '';
    const copies = (byDoll[key.doll.id] || []).map(o => {
      const i = o.stats.findIndex(x => x.name === baseName);
      return i > 0 ? { ...o, stats: [o.stats[i], ...o.stats.filter((_, j) => j !== i)] } : o;
    }).sort((a, b) => (b.upgraded - a.upgraded));
    const gid = toGid[key.doll.id] || null;
    return { key, copies, best: copies[0] || null, gid, soon: !gid };   // no game id yet = not released in Global
  });
  const nameOf = gid => (toDoll[gid] && dollName[toDoll[gid]]) || null;
  return { entries, unknown: [...unknown].sort((a, b) => a - b), nameOf };
}


// ---------- combined logger export ----------
// One CSV can hold several kinds of rows, told apart by the record_type column: flower, skill_key, doll.
// Older single-purpose files (no record_type column) still work: flower files have instance_id, key files have upgraded + doll_id.
function csvQuote(v) { v = String(v == null ? '' : v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function splitDump(text) {
  const rows = parseCSV(String(text || '').replace(/^﻿/, '')).filter(r => r.length > 1 || (r[0] || '').trim());
  const out = { flowersText: '', keysText: '', dolls: [], counts: { flowers: 0, keys: 0, dolls: 0 }, combined: false, other: {} };
  if (!rows.length) return out;
  const head = rows[0].map(c => c.trim()), col = n => head.indexOf(n), body = rows.slice(1);
  const rt = col('record_type');
  if (rt < 0) {   // an older file
    if (col('instance_id') >= 0) { out.flowersText = text; out.counts.flowers = body.length; }
    else if (col('doll_id') >= 0 && col('upgraded') >= 0) { out.keysText = text; out.counts.keys = body.length; }
    return out;
  }
  out.combined = true;
  const by = {};
  for (const r of body) { const t = (r[rt] || '').trim(); (by[t] = by[t] || []).push(r); }
  const ser = list => [head, ...list].map(r => r.map(csvQuote).join(',')).join('\n') + '\n';
  if (by.flower) { out.flowersText = ser(by.flower); out.counts.flowers = by.flower.length; }
  if (by.skill_key) { out.keysText = ser(by.skill_key); out.counts.keys = by.skill_key.length; }
  for (const r of by.doll || []) {
    const get = n => (col(n) >= 0 ? (r[col(n)] || '').trim() : '');
    const gid = parseInt(get('doll_id'), 10);
    if (!(gid > 0)) continue;
    const label = /^v(\d)$/i.exec(get('fortification_label')), vn = parseInt(get('fortification'), 10);
    const v = isFinite(vn) && vn >= 0 && vn <= 6 ? vn : label ? +label[1] : null, lv = parseInt(get('level'), 10);
    out.dolls.push({ gid, v, level: lv > 0 ? lv : null });
  }
  out.counts.dolls = out.dolls.length;
  for (const t of Object.keys(by)) if (!['flower', 'skill_key', 'doll'].includes(t)) out.other[t] = by[t].length;
  return out;
}

// ---------- key optimiser ----------
// Scores every key a doll could use from the keys you own. score = rank weight x stat match.
// calc = data/key_calc.json, defs = keyDefs(keyDoc), own = keyOwned(...) (owner doll name -> your copies).
// Rank weights follow the stats sheet's damage tiers (S: more than 10%, A: 10%, B: 7-10%, C: 7%) and are steep on purpose: a key that can be used
// without a penalty or a team conflict should be used, and D is only a last resort. AVOID (F) is never suggested.
// The guide sheet (dolls the stats sheet does not cover) has BIS / Good / Okay only, so those sit on the same scale.
const KEY_W2 = { S: 1, A: 0.9, B: 0.6, C: 0.4, D: 0.1 }, KEY_W1 = { BIS: 0.9, Good: 0.5, Okay: 0.15 };
// Crafting is the smaller part of a key's value: an uncrafted key keeps half of its rank's weight, a perfectly rolled one all of it.
const KEY_CRAFT = 0.5;
const keyValue = (w, q) => w * (KEY_CRAFT + (1 - KEY_CRAFT) * q);
const KEY_ABBR = { 'Attack Boost': 'ATK', 'Crit DMG': 'CD', 'Crit Rate': 'CR', 'Health Boost': 'HP', 'Defense Boost': 'DEF' };
const KEY_FALLBACK = ['Attack Boost', 'Crit DMG', 'Crit Rate'];   // stat priority for dolls with no stat data
const keyWeight = c => ((c.src === 2 ? KEY_W2 : KEY_W1)[c.rank]) || 0;
function keyDefs(keyDoc) {
  const out = {};
  for (const k of (keyDoc && keyDoc.keys) || []) {
    const a = k.attributes && k.attributes[0], v = a ? parseFloat(a.value) : NaN;
    out[k.doll.name] = { name: k.name, image: k.image, base: a && isFinite(v) ? { name: keyStatName(a.name), value: v } : null, effect: k.effect || '' };
  }
  return out;
}
// Your keys, grouped by the doll they belong to: { ownerName: [{ gid, upgraded, equipped, stats }] } (upgraded ones first).
function keyOwned(keyDoc, idDoc, owned) {
  const out = {};
  for (const e of buildKeyView(keyDoc, idDoc, owned).entries) if (e.copies.length) out[e.key.doll.name] = e.copies;
  return out;
}
function keyRuleText(r) {
  if (!r) return '';
  if (r.any) return r.any.slice().sort().join(' or ') + ' in the team';
  if (r.all) return r.all.slice().sort().join(' and ') + ' in the team';
  if (r.elem) return r.n + ' more ' + r.elem + ' doll in the team' + (r.alt ? ' (' + r.alt + ' also counts, not checked here)' : '');
  return '';
}
// ctx = { dolls:[names of the team], i:index of the doll that would hold the key, elemOf(name) } or null (no team conditions).
function keyRuleCheck(r, ctx) {
  if (!r || !ctx) return { ok: true };
  const team = ctx.dolls;
  if (r.any) { const met = r.any.filter(n => team.includes(n)); return { ok: met.length > 0, met }; }
  if (r.all) return { ok: r.all.every(n => team.includes(n)), met: r.all.filter(n => team.includes(n)) };
  if (r.elem) {
    const met = team.filter((d, j) => j !== ctx.i && d && ctx.elemOf(d) === r.elem);
    return { ok: met.length >= r.n || !!r.soft, soft: !!r.soft && met.length < r.n, met };
  }
  return { ok: true };
}
// How well one of your copies fills the wanted stats: each wanted stat is worth a third, a stat counts min(value, 5) / 5.
function keyQuality(def, cand, copy) {
  if (copy.ideal) return { q: 1, chips: (cand.want || [0, 1, 2]).map((nm, i) => ({ name: cand.want ? nm : '-', val: 5, state: 'full', i })) };   // the ideal layout assumes a fully crafted key
  const have = copy.upgraded && copy.stats.length ? copy.stats : (def && def.base ? [def.base] : []);
  if (cand.want) {
    let sum = 0;
    const chips = cand.want.map((nm, i) => {
      const f = have.find(x => x.name === nm), v = f ? Math.min(f.value, 5) : 0; sum += v / 5;
      return { name: nm, val: f ? f.value : null, state: !f ? 'none' : v >= 5 ? 'full' : 'part', i };
    });
    return { q: sum / 3, chips };
  }
  const sum = have.reduce((a, x) => a + Math.min(x.value, 5) / 5, 0);   // no stat data: any stat counts
  return { q: sum / 3, chips: [0, 1, 2].map(i => { const f = have[i]; return f ? { name: f.name, val: f.value, state: f.value >= 5 ? 'full' : 'part', i } : { name: '-', val: null, state: 'none', i }; }) };
}
// Every candidate for one doll, one row per copy you own (plus a row for keys you do not own).
// vinfo = { v:{dollName: V level} } from the doll rows of the export (or null). A requirement on the doll that would hold the key is always checked;
// one on another doll needs a team (ctx), so it only applies in a formation or with restrictions on.
function keyVCheck(vreq, holder, ctx, vinfo) {
  const fails = [];
  for (const q of vreq || []) {
    const who = q.doll || holder, has = vinfo && vinfo.v ? vinfo.v[who] : undefined;
    if (q.doll && q.doll !== holder) {
      if (!ctx) continue;
      if (!ctx.dolls.includes(who)) { fails.push('needs ' + who + ' at V' + q.min + ' in the team'); continue; }
    }
    if (has == null) continue;   // no data about that doll: do not block
    if (has < q.min) fails.push('needs ' + who + ' at V' + q.min + ' (yours: V' + has + ')');
  }
  return fails;
}
function keyScoreAll(calc, defs, own, doll, ctx, vinfo) {
  const out = [], d = doll && calc.dolls[doll];
  if (!d) return out;
  for (const c0 of d.entries) {
    const c = { ...c0, owner: c0.key, w: keyWeight(c0) };
    const def = defs[c.owner];
    if (!c.want && def) { const b = def.base && def.base.name; c.want = [b, ...KEY_FALLBACK.filter(n => n !== b)].filter(Boolean).slice(0, 3); c.fallback = true; }
    const copies = own[c.owner] || [], rc = keyRuleCheck(c.rule, ctx);
    const fails = []; if (!rc.ok) fails.push('needs ' + keyRuleText(c.rule)); fails.push(...keyVCheck(c.vreq, doll, ctx, vinfo));
    if (!def) continue;
    if (!copies.length) out.push({ ...c, copy: null, idx: -1, score: 0, q: 0, owned: false, chips: [], potential: c.w });
    copies.forEach((cp, i) => {
      const r = keyQuality(def, c, cp);
      out.push({ ...c, copy: cp, idx: i, score: fails.length ? 0 : keyValue(c.w, r.q), rawScore: keyValue(c.w, r.q), q: r.q, chips: r.chips, owned: true, potential: c.w, blocked: fails.length > 0, why: fails.join('; '), rc });
    });
  }
  return out;
}
// Best three different keys for a doll (a doll cannot use two copies of the same key); `used` holds "owner#copy" ids taken by others.
function keyTop3(list, used) {
  const u = used || new Set(), res = [];
  [...list].filter(x => x.owned && !x.blocked).sort((a, b) => b.score - a.score || a.rank.localeCompare(b.rank)).forEach(x => {
    if (res.length < 3 && !u.has(x.owner + '#' + x.idx) && !res.some(p => p.owner === x.owner)) res.push(x);
  });
  return res;
}
// Tier order for the 'pri' allocation: S and guide BIS first, then A, B and guide Good, C, D and guide Okay.
const KEY_PASS = { S: 0, BIS: 0, A: 1, B: 2, Good: 2, C: 3, D: 4, Okay: 4 };
// A key that is badly crafted drops one tier, so crafting you actually have still counts (an uncrafted S key does not beat a crafted A key).
const keyPass = x => Math.min(4, (KEY_PASS[x.rank] == null ? 4 : KEY_PASS[x.rank]) + (x.q < 0.5 ? 1 : 0));
// Hands keys out one tier at a time. In each tier a key only one team doll can use at that tier goes to that doll first,
// then the rest go left to right (earlier dolls pick first, up to three keys each). Free keys that beat a pick finish it off.
function keyTiered(alls, used, res) {
  const id = x => x.owner + '#' + x.idx, n = alls.length;
  const pool = alls.map(a => a.filter(x => x.owned && !x.blocked));
  const has = (i, x) => res[i].picks.some(p => p.owner === x.owner);
  const open = (i, p) => pool[i].filter(x => keyPass(x) === p && !used.has(id(x)) && !has(i, x)).sort((a, b) => b.score - a.score || a.rank.localeCompare(b.rank));
  const give = (i, x) => { res[i].picks.push(x); used.add(id(x)); };
  for (let p = 0; p < 5; p++) {
    const holders = {};
    for (let i = 0; i < n; i++) if (res[i].picks.length < 3) for (const x of open(i, p)) (holders[x.owner] = holders[x.owner] || new Set()).add(i);
    for (const [owner, set] of Object.entries(holders)) {
      if (set.size !== 1) continue;
      const i = [...set][0], x = open(i, p).find(y => y.owner === owner);
      if (x && res[i].picks.length < 3) give(i, x);
    }
    for (let i = 0; i < n; i++) for (const x of open(i, p)) if (res[i].picks.length < 3 && !used.has(id(x)) && !has(i, x)) give(i, x);
  }
  for (let i = 0; i < n; i++) for (let a = 0; a < res[i].picks.length; a++) {   // an unused key that scores higher replaces the pick
    const cur = res[i].picks[a], b = pool[i].filter(x => !used.has(id(x)) && !res[i].picks.some((q, k) => k !== a && q.owner === x.owner)).sort((u, v) => v.score - u.score)[0];
    if (b && b.score > cur.score + 1e-9) { used.delete(id(cur)); used.add(id(b)); res[i].picks[a] = b; }
  }
}
// Gives every doll in the formation its keys. Keys can only be used once. mode 'pri': earlier dolls pick first;
// 'bal': best total for the team (greedy by score, then swaps). Returns { res:[{picks}], alls, solos }.
function keyAssign(calc, defs, own, dolls, mode, elemOf, vinfo) {
  const alls = dolls.map((d, i) => keyScoreAll(calc, defs, own, d, { dolls, i, elemOf }, vinfo));
  const used = new Set(), res = dolls.map(() => ({ picks: [] })), id = x => x.owner + '#' + x.idx;
  if (mode === 'bal') {
    const cand = []; alls.forEach((all, i) => all.filter(x => x.owned && !x.blocked).forEach(x => cand.push({ i, x })));
    cand.sort((a, b) => b.x.score - a.x.score);
    cand.forEach(({ i, x }) => { if (res[i].picks.length < 3 && !used.has(id(x)) && x.score > 0 && !res[i].picks.some(p => p.owner === x.owner)) { used.add(id(x)); res[i].picks.push(x); } });
    let better = true, guard = 0;
    while (better && guard++ < 50) {
      better = false;
      for (let i = 0; i < dolls.length && !better; i++) for (let a = 0; a < res[i].picks.length && !better; a++) {
        const cur = res[i].picks[a];
        for (const x of alls[i]) {
          if (!x.owned || x.blocked || used.has(id(x)) || res[i].picks.some(p => p.owner === x.owner)) continue;
          if (x.score > cur.score + 1e-9) { used.delete(id(cur)); used.add(id(x)); res[i].picks[a] = x; better = true; break; }
        }
        for (let j = 0; j < dolls.length && !better; j++) {
          if (j === i) continue;
          for (let b = 0; b < res[j].picks.length; b++) {
            const oth = res[j].picks[b];
            const xi = alls[i].find(y => y.owner === oth.owner && y.idx === oth.idx && y.owned && !y.blocked);
            const xj = alls[j].find(y => y.owner === cur.owner && y.idx === cur.idx && y.owned && !y.blocked);
            if (!xi || !xj || res[i].picks.some((p, pi) => pi !== a && p.owner === xi.owner) || res[j].picks.some((p, pi) => pi !== b && p.owner === xj.owner)) continue;
            if (xi.score + xj.score > cur.score + oth.score + 1e-9) { res[i].picks[a] = xi; res[j].picks[b] = xj; better = true; break; }
          }
        }
      }
    }
  } else keyTiered(alls, used, res);
  res.forEach(r => r.picks.sort((a, b) => b.score - a.score));
  const solos = alls.map(a => keyTop3(a));
  return { res, alls, solos };
}
// Keys that would be in a doll's top three if the team condition did not exist, grouped by the doll that owns the key.
function keyBlocked(calc, defs, own, dolls, alls) {   // groups by key owner; `why` comes from the first doll it was blocked for
  const blk = {};
  dolls.forEach((d, i) => {
    keyTop3(keyScoreAll(calc, defs, own, d, null)).forEach(x => {
      const row = alls[i].find(y => y.owner === x.owner && y.idx === x.idx);
      if (!row || !row.blocked) return;
      const o = blk[x.owner] = blk[x.owner] || { owner: x.owner, rule: x.rule, rank: x.rank, dolls: [], gain: 0, whys: [] };
      if (row.why && !o.whys.includes(row.why)) o.whys.push(row.why);
      if (!o.dolls.includes(d)) { o.dolls.push(d); o.gain += x.score; }
    });
  });
  return Object.values(blk);
}
// ---- the "ideal" layout: every key counts, owned or not, upgraded or not ----
// One fully crafted copy of every key (as many copies as you already own, or `copies` if given); copy.real is your actual copy, if any.
function idealOwn(defs, own, copies) {
  const out = {};
  for (const owner of Object.keys(defs)) {
    const real = own[owner] || [], n = copies || Math.max(1, real.length);
    out[owner] = Array.from({ length: n }, (_, i) => ({ ideal: true, upgraded: true, stats: [], equipped: false, real: real[i] || null }));
  }
  return out;
}
// The ideal layout plus a cloning footnote. A key can be cloned up to 3 times (4 copies in all). The footnote is separate from the layout:
// for every key the team would use more often than you have copies of it, how many clones and how much the team score would rise.
function keyIdeal(calc, defs, own, dolls, mode, elemOf, vinfo) {
  const io = idealOwn(defs, own), a = keyAssign(calc, defs, io, dolls, mode, elemOf, vinfo);
  const total = r => r.res.reduce((t, x) => t + x.picks.reduce((u, p) => u + p.score, 0), 0), base = total(a);
  const wish = keyAssign(calc, defs, idealOwn(defs, own, 4), dolls, mode, elemOf, vinfo), demand = {};
  wish.res.forEach((r, i) => r.picks.forEach(p => { (demand[p.owner] = demand[p.owner] || []).push(dolls[i]); }));
  const clones = [];
  for (const [owner, who] of Object.entries(demand)) {
    const have = io[owner].length, need = Math.min(3, who.length - have);
    if (need <= 0) continue;
    const o2 = { ...io, [owner]: idealOwn(defs, own, have + need)[owner] };
    clones.push({ owner, have, need, dolls: who, gain: total(keyAssign(calc, defs, o2, dolls, mode, elemOf, vinfo)) - base });
  }
  clones.sort((x, y) => y.gain - x.gain);
  return { ...a, ideal: true, clones, wishTotal: total(wish), base };
}
// Upgrades worth making for one doll: keys you own that are not crafted yet and could beat your weakest pick.
function keyUpgrades(all, pick) {
  const chosen = new Set(pick.map(x => x.owner + '#' + x.idx)), worst = pick.length < 3 ? 0 : pick[pick.length - 1].score;
  const inTop = pick.filter(x => !x.copy.upgraded).map(x => ({ x, gain: x.potential - x.score, inTop: true }));
  const others = all.filter(x => x.owned && !x.blocked && !x.copy.upgraded && !chosen.has(x.owner + '#' + x.idx) && x.potential > worst + 0.02)
    .sort((a, b) => b.potential - a.potential).filter((x, i, arr) => arr.findIndex(y => y.owner === x.owner) === i).slice(0, 3)
    .map(x => ({ x, gain: x.potential - worst, inTop: false }));
  return [...inTop, ...others];
}

if (typeof module !== 'undefined') module.exports = { CLASSES, parseCSV, loadFlowers, buildGoals, solve, solveFormation, evaluate, splitLevel, matchSkillName, matchSkillRows, normalizeUnits, normalizeTemplate, normalizeFormationTemplate, normalizeAnyTemplate, parseTemplates, parseKeysCsv, buildKeyView, keyStatName, splitDump, keyVCheck, keyDefs, keyOwned, keyRuleText, keyRuleCheck, keyQuality, keyScoreAll, keyTop3, keyAssign, keyIdeal, idealOwn, keyQuality, keyValue, keyBlocked, keyUpgrades, KEY_ABBR };
