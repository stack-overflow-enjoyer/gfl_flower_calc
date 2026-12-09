// Inlines solver.js into template.html to produce the single-file app: index.html
// Usage: node build.js
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const solver = fs.readFileSync(path.join(dir, 'solver.js'), 'utf8');
if (solver.includes('</script')) throw new Error('solver.js must not contain "</script"');
const tpl = fs.readFileSync(path.join(dir, 'template.html'), 'utf8');
fs.writeFileSync(path.join(dir, 'index.html'), tpl.replace('/*SOLVER*/', () => solver));
console.log('Wrote index.html');
