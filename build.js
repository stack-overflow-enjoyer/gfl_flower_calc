// Inlines solver.js into template.html to produce the single-file app: FlowerCalc.html
// Usage: node build.js
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const solver = fs.readFileSync(path.join(dir, 'solver.js'), 'utf8');
if (solver.includes('</script')) throw new Error('solver.js must not contain "</script"');
const tpl = fs.readFileSync(path.join(dir, 'template.html'), 'utf8');
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';   // shown in the app header
fs.writeFileSync(path.join(dir, 'FlowerCalc.html'), tpl.replace('/*SOLVER*/', () => solver).replace('/*BUILD*/', stamp));
console.log('Wrote FlowerCalc.html');
