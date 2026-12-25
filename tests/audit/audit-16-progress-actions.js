#!/usr/bin/env node
/* AUDIT 16 — Contrat API progress : chaque action appelée côté client existe côté serveur
   Technique : actions extraites des pages ↔ cases du routeur api/progress.js. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const routers = ['api/progress.js', 'api/exam.js', 'api/arv-history.js'].map(f => fs.readFileSync(path.join(ROOT, f), 'utf8'));
const serverActions = new Set();
for (const src of routers) {
  for (const m of src.matchAll(/case\s+'([a-zA-Z_]+)'/g)) serverActions.add(m[1]);
  for (const m of src.matchAll(/action\s*===\s*'([a-zA-Z_]+)'/g)) serverActions.add(m[1]);
  for (const m of src.matchAll(/ALLOWED_ACTIONS\s*=\s*new Set\(\[([\s\S]*?)\]\)/g)) {
    for (const a of m[1].match(/'([a-zA-Z_]+)'/g) || []) serverActions.add(a.slice(1, -1));
  }
}
const pages = ['arv-progress.html', 'flashcards.html', 'flashcards-deck.html', 'index.html', 'exam.html', 'arv.html', 'profil.html', 'progression.html', 'planificateur.html'];
const called = new Map();
for (const p of pages) {
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp)) continue;
  const src = fs.readFileSync(fp, 'utf8');
  for (const m of src.matchAll(/(?:callApi|callProgress|progressAction)\(\s*'([a-zA-Z_]+)'/g)) {
    if (!called.has(m[1])) called.set(m[1], []);
    called.get(m[1]).push(p);
  }
  for (const m of src.matchAll(/action\s*[:=]\s*'([a-zA-Z_]+)'/g)) {
    if (!called.has(m[1])) called.set(m[1], []);
    called.get(m[1]).push(p);
  }
}
for (const [a, files] of [...called].sort()) {
  const ok = serverActions.has(a);
  if (!ok) { console.log(`❌ action « ${a} » appelée par ${[...new Set(files)].join(', ')} mais ABSENTE du routeur serveur`); bad++; }
}
console.log(`${called.size} actions client vérifiées contre ${serverActions.size} actions serveur`);
console.log(bad ? 'AUDIT 16 : actions manquantes côté serveur' : '✅ AUDIT 16 : toutes les actions progress appelées par les pages existent côté serveur');
process.exit(bad ? 1 : 0);
