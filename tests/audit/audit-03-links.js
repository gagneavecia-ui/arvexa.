#!/usr/bin/env node
/* AUDIT 03 — Navigation : tous les liens et redirections des pages existent
   Technique : crawl statique des .html → href/src/captures location.href. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const pages = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
// toutes les cibles réelles du dépôt (CHEMINS RELATIFS complets)
const targets = new Set(['/', '#']);
function addDir(dir, rel) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + f.name : f.name;
    if (f.isDirectory()) { if (!/^node_modules$/.test(f.name)) addDir(path.join(dir, f.name), r); }
    else targets.add(r);
  }
}
addDir(ROOT, '');
const HREF_RE = /\b(href|src)\s*=\s*["']([^"'#?]+?)((?:\?[^"']*)?)["']/g;
const NAV_RE = /(?:location(?:\.href|\.(?:assign|replace))|window\.open)\s*\(?\s*["'`]([^"'`]+)["'`]/g;
for (const p of pages) {
  const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
  const found = new Set();
  let m;
  while ((m = HREF_RE.exec(html))) if (!/^(https?:|data:|mailto:|tel:|\/\/)/.test(m[2])) found.add(m[2].trim());
  while ((m = NAV_RE.exec(html))) if (!/^(https?:)?\/\//.test(m[1])) found.add(m[1].trim());
  for (const t of found) {
    const clean = t.replace(/^\.\//, '').split('#')[0];
    if (!clean || clean.startsWith('{{') || clean.includes('${') || /^\$\d+$/.test(clean)) continue;
    if (!targets.has(clean)) { console.log(`❌ ${p} → cible inexistante : « ${t} »`); bad++; }
  }
}
console.log(bad ? `AUDIT 03 : ${bad} lien(s) cassé(s)` : '✅ AUDIT 03 : tous les liens internes de toutes les pages pointent vers des fichiers existants');
process.exit(bad ? 1 : 0);
