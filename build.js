// Inlines solver.js into template.html to produce the single-file app: FlowerCalc.html
// Usage: node build.js
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const solver = fs.readFileSync(path.join(dir, 'solver.js'), 'utf8');
if (solver.includes('</script')) throw new Error('solver.js must not contain "</script"');
const tpl = fs.readFileSync(path.join(dir, 'template.html'), 'utf8');
// The skill list (data/skills.json) is embedded so the page works before a flowers CSV is loaded.
const skills = JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'skills.json'), 'utf8'))).replace(/</g, '\\u003c');
// The flower tooltip texts (data/GFL Flower Tooltips.txt) are parsed and embedded the same way.
const tips = JSON.stringify(require('./scripts/flower-tooltips.js').parse(fs.readFileSync(path.join(dir, 'data', 'GFL Flower Tooltips.txt'), 'utf8'))).replace(/</g, '\\u003c');
// A fingerprint of the app's source (not the build time), so rebuilding unchanged code gives the same value.
// It is baked into the page and also written to version.json, which the page compares against on GitHub.
const hash = require('crypto').createHash('sha256').update(tpl + '\0' + solver + '\0' + skills + '\0' + tips).digest('hex').slice(0, 12);
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';   // shown in the app header
fs.writeFileSync(path.join(dir, 'FlowerCalc.html'), tpl.replace('/*SOLVER*/', () => solver).replace('/*SKILLS*/', () => skills).replace('/*TIPS*/', () => tips).replace('/*BUILD*/', stamp).replace('/*HASH*/', hash));
fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ hash, built: stamp }) + '\n');
console.log('Wrote FlowerCalc.html and version.json (' + hash + ')');
