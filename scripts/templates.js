// Maintains data/flower_templates/:
//   node scripts/templates.js            rebuild index.json from the template files (skips bad files with a warning)
//   node scripts/templates.js --check    same, but exit 1 if any file is invalid (used on pull requests)
//   TEMPLATE_JSON='...' node scripts/templates.js --add    validate pasted template text, save it as a new file, rebuild
// The app reads index.json only (it contains every template), because a browser cannot list a folder.
const fs = require('fs');
const path = require('path');
const { normalizeAnyTemplate, parseTemplates } = require('../solver.js');

const DIR = process.env.TEMPLATES_DIR || path.join(__dirname, '..', 'data', 'flower_templates');
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'template';
const isTemplateFile = f => /\.json$/i.test(f) && f !== 'index.json';

function build({ check }) {
  fs.mkdirSync(DIR, { recursive: true });
  const templates = [], problems = [];
  for (const f of fs.readdirSync(DIR).filter(isTemplateFile).sort()) {
    try {
      const t = normalizeAnyTemplate(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
      t.id = f.replace(/\.json$/i, '');
      templates.push(t);
    } catch (e) { problems.push(`${f}: ${e.message}`); }
  }
  templates.sort((a, b) => a.name.localeCompare(b.name));
  problems.forEach(p => console.log('PROBLEM ' + p));
  const file = path.join(DIR, 'index.json');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  if (prev && JSON.stringify(prev.templates) === JSON.stringify(templates)) console.log(`index.json is up to date (${templates.length} templates).`);
  else {
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), templates }, null, 1) + '\n');
    console.log(`Wrote index.json with ${templates.length} templates.`);
  }
  if (check && problems.length) process.exit(1);
}

function add() {
  const { templates } = parseTemplates(process.env.TEMPLATE_JSON || '');
  fs.mkdirSync(DIR, { recursive: true });
  for (const t of templates) {
    const { id, schemaVersion, ...body } = t;
    let base = slug(t.name), name = base, n = 2;
    while (fs.existsSync(path.join(DIR, name + '.json'))) name = `${base}-${n++}`;
    fs.writeFileSync(path.join(DIR, name + '.json'), JSON.stringify({ schemaVersion: 1, ...body }, null, 1) + '\n');
    console.log(`Added ${name}.json`);
  }
}

if (require.main === module) {
  try {
    if (process.argv.includes('--add')) add();
    build({ check: process.argv.includes('--check') });
  } catch (e) { console.error('FAILED:', e.message); process.exit(1); }
}
module.exports = { slug };
