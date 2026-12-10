// Run before every push: node tools/stamp-sw.mjs
// Puts a hash of all app files into sw.js, so devices notice the new version and replace their cache.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const sw = readFileSync('sw.js', 'utf8');
const shell = JSON.parse(sw.match(/const SHELL = (\[.*?\]);/)[1]).filter((f) => f !== './');
const h = createHash('sha256');
for (const f of shell) h.update(f).update(readFileSync(f));
const id = h.digest('hex').slice(0, 12);
writeFileSync('sw.js', sw.replace(/const CACHE = 'lt-[0-9a-f]+'/, `const CACHE = 'lt-${id}'`));
console.log('sw.js stamped lt-' + id);
