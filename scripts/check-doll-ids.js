// Lists dolls that have a Common Key but no game id in data/doll_ids.json, and ids that point at an unknown doll.
// Usage: node scripts/check-doll-ids.js   (exit code is always 0; it is a reminder, not a gate)
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'data');
const keys = JSON.parse(fs.readFileSync(path.join(dir, 'common_keys.json'), 'utf8')).keys;
const map = JSON.parse(fs.readFileSync(path.join(dir, 'doll_ids.json'), 'utf8')).dolls;
const byDoll = new Map(keys.map(k => [k.doll.id, k.doll.name]));
const mapped = new Map();
for (const [id, d] of Object.entries(map)) {
  if (!byDoll.has(d.doll)) console.log(`::warning::doll_ids.json: game id ${id} (${d.name}) points at a doll that has no Common Key`);
  if (mapped.has(d.doll)) console.log(`::warning::doll_ids.json: ${d.name} is listed twice (${mapped.get(d.doll)} and ${id})`);
  mapped.set(d.doll, id);
}
const missing = [...byDoll].filter(([id]) => !mapped.has(id)).map(([, n]) => n);
console.log(missing.length ? `::warning::${missing.length} dolls have no game id in data/doll_ids.json (shown as Coming soon in the app until one is added): ${missing.join(', ')}` : 'Every doll with a Common Key has a game id.');
