// Turns data/GFL Flower Tooltips.txt (one stat per line: name, tabs, description) into
// { "Stat name": [ segment, ... ] } for the flower tooltips. build.js embeds the result in the page.
//   ["t", text, colour]            plain or coloured text; colour is "", "o" orange, "p" purple, "b" blue, "c" cyan, "y" yellow
//   ["v", [value, ...], suffix]    the per-level values ("0.8/1.2/2/2.4/3.2/3.6" + "%"): value i is the one for level i + 1
// Colour markup in the file: **orange**, (purp)..(/purp), (blue)..(/blue), (cyan)..(/cyan), (yelw)..(/yelw).
'use strict';
const COLOURS = { '**': 'o', purp: 'p', blue: 'b', cyan: 'c', yelw: 'y' };
const MARK = /\*\*(.+?)\*\*|\((purp|blue|cyan|yelw)\)(.+?)\(\/\2\)/g;

function valuesOf(text) {
  const parts = text.split(/(?<=\d)\/(?=\d)/);                      // "1/2 point/s" splits only between digits
  if (parts.length < 2) return null;
  const last = /^([\d.]+)(.*)$/.exec(parts[parts.length - 1]);
  if (!last || !parts.slice(0, -1).every(p => /^[\d.]+$/.test(p))) return null;
  return ['v', [...parts.slice(0, -1), last[1]], last[2]];
}

function parseDescription(desc) {
  const out = []; let at = 0, m;
  const text = (s, c) => { if (s) out.push(['t', s, c || '']); };
  desc = desc.replace(/<(?=\*\*)/g, '');                              // a stray "<" in the source text
  MARK.lastIndex = 0;
  while ((m = MARK.exec(desc))) {
    text(desc.slice(at, m.index));
    if (m[1] != null) out.push(valuesOf(m[1]) || ['t', m[1], 'o']);
    else text(m[3], COLOURS[m[2]]);
    at = MARK.lastIndex;
  }
  text(desc.slice(at));
  return out;
}

function parse(txt) {
  const tips = {};
  for (const line of txt.split(/\r?\n/)) {
    if (/^_{2,}.*LEGEND/i.test(line.trim())) break;                   // the colour legend at the bottom
    const m = /^([^\t]+?)\s*\t+\s*(\S.*)$/.exec(line);
    if (m) tips[m[1].trim()] = parseDescription(m[2].trim());
  }
  return tips;
}
module.exports = { parse, parseDescription };
if (require.main === module) {
  const fs = require('fs'), path = require('path');
  const tips = parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'GFL Flower Tooltips.txt'), 'utf8'));
  const sk = require('../data/skills.json'), known = new Set([...Object.values(sk.primary), ...Object.values(sk.secondary)].flat());
  console.log(Object.keys(tips).length + ' tooltips; missing for: ' + [...known].filter(n => !tips[n]).join(', ') + '; not a known stat: ' + Object.keys(tips).filter(n => !known.has(n)).join(', '));
}
