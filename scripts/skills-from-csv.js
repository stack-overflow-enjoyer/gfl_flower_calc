// Rebuilds data/skills.json (the list of skills, so the app works before a flowers CSV is loaded) from a flowers CSV export.
// Usage: node scripts/skills-from-csv.js path/to/flowers.csv   then   node build.js
// Run it again whenever the game adds skills. New skills found in a user's own CSV are also picked up automatically at load time.
const fs = require('fs'), path = require('path');
const S = require('../solver.js');
const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/skills-from-csv.js flowers.csv'); process.exit(1); }
const d = S.loadFlowers(fs.readFileSync(file, 'utf8'));
const out = { schemaVersion: 1, primary: {}, secondary: {} };
for (const c of S.CLASSES) {
  out.primary[c] = Object.keys(d.primaryClass).filter(n => d.primaryClass[n] === c).sort();
  out.secondary[c] = Object.keys(d.statClass).filter(n => d.statClass[n] === c && !d.primaryClass[n]).sort();
}
fs.writeFileSync(path.join(__dirname, '..', 'data', 'skills.json'), JSON.stringify(out, null, 1) + '\n');
console.log('Wrote data/skills.json:', S.CLASSES.map(c => `${c} ${out.primary[c].length}+${out.secondary[c].length}`).join(', '));
