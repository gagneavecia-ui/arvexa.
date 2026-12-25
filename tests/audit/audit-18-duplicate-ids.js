#!/usr/bin/env node
/* AUDIT 18 — IDs dupliqués réellement présents SIMULTANÉMENT dans le DOM
   Technique : compte les id= dans les balises ouvrantes du HTML statique,
   en EXCLUANT le contenu des template literals JS (une seule instance injectée
   à la fois) et les affectations dynamiques (el.id = 'x'). */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
function stripBackticks(html) {
  /* remplace le CONTENU des template literals par des espaces de même longueur */
  let out = '';
  let inTpl = false;
  for (let i = 0; i < html.length; i++) {
    const c = html[i];
    if (c === '\\' && inTpl) { out += '  '; i++; continue; }
    if (c === '`') { inTpl = !inTpl; out += ' '; continue; }
    out += inTpl ? (c === '\n' ? '\n' : ' ') : c;
  }
  return out;
}
for (const p of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
  const html = stripBackticks(fs.readFileSync(path.join(ROOT, p), 'utf8'));
  const ids = new Map();
  for (const m of html.matchAll(/<[a-zA-Z][^>]*?\sid\s*=\s*["']([^"']+)["']/g)) {
    ids.set(m[1], (ids.get(m[1]) || 0) + 1);
  }
  const dupes = [...ids.entries()].filter(([, n]) => n > 1);
  if (dupes.length) {
    console.log(`❌ ${p} : IDs dupliqués (DOM statique) → ` + dupes.map(([id, n]) => `${id}×${n}`).join(', '));
    bad++;
  }
}
console.log(bad ? `AUDIT 18 : ${bad} page(s) avec IDs dupliqués réels` : '✅ AUDIT 18 : aucun ID dupliqué simultané (templates JS exclus)');
process.exit(bad ? 1 : 0);
