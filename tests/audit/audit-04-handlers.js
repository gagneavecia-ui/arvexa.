#!/usr/bin/env node
/* AUDIT 04 — Boutons : chaque onclick inline référence une fonction réellement définie
   Technique : extraction des handlers inline ↔ déclarations (inline + .js chargés). */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const pages = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
// fonctions définies dans les .js globaux (approx : function name / name = function / const name = )
let globalFns = new Set();
for (const j of fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && f !== 'service-worker.js')) {
  const src = fs.readFileSync(path.join(ROOT, j), 'utf8');
  for (const m of src.matchAll(/function\s+([A-Za-z_$][\w$]*)/g)) globalFns.add(m[1]);
  for (const m of src.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) globalFns.add(m[1]);
  for (const m of src.matchAll(/(?:^|\s)(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\()/g)) globalFns.add(m[1]);
}
for (const p of pages) {
  const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
  const inlineFns = new Set();
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    const src = m[1];
    if (/src=/.test(m[0])) continue;
    for (const f of src.matchAll(/function\s+([A-Za-z_$][\w$]*)/g)) inlineFns.add(f[1]);
    for (const f of src.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) inlineFns.add(f[1]);
    for (const f of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\()/g)) inlineFns.add(f[1]);
  }
  const available = new Set([...inlineFns, ...globalFns]);
  const handlers = new Set();
  for (const m of html.matchAll(/on(?:click|change|submit|input|load|error|keydown)\s*=\s*"([^"]+)"/g)) {
    // ✅ ne retient que les appels GLOBAUX (pas les méthodes : history.back(), location.reload(), document.getElementById()…)
    for (const c of m[1].matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) handlers.add(c[1]);
  }
  // native fns to ignore
  const NATIVE = new Set(['alert', 'confirm', 'prompt', 'setTimeout', 'setInterval', 'parseFloat', 'parseInt', 'String', 'Number', 'Boolean', 'encodeURIComponent', 'decodeURIComponent', 'open', 'fetch', 'print', 'stopPropagation', 'preventDefault']);
  for (const h of handlers) {
    if (NATIVE.has(h)) continue;
    if (!available.has(h)) { console.log(`❌ ${p} : onclick référence « ${h}() » qui n'est définie NI inline NI dans un .js global`); bad++; }
  }
}
console.log(bad ? `AUDIT 04 : ${bad} handler(s) cassé(s)` : '✅ AUDIT 04 : tous les handlers inline des pages sont définis');
process.exit(bad ? 1 : 0);
