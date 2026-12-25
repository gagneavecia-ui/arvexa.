#!/usr/bin/env node
/* AUDIT 10 — Endpoints : tout fetch('/api/...') côté client a un handler existant
   Technique : croisement client ↔ fichiers api/. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const apiFiles = new Set(fs.readdirSync(path.join(ROOT, 'api')).map(f => f.replace(/\.(mjs|js)$/, '').toLowerCase()));
const clientFiles = [...fs.readdirSync(ROOT).filter(f => f.endsWith('.html') || (f.endsWith('.js') && f !== 'service-worker.js' && f !== 'firebase-messaging-sw.js'))];
const endpointRe = /fetch\(\s*[`'"]([^`'"]*\/api\/[a-z0-9_-]+)[`'"]/gi;
const seen = new Map();
for (const f of clientFiles) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const m of src.matchAll(endpointRe)) {
    if (/^https?:\/\//i.test(m[1])) continue; /* URLs externes (autre origine) : hors périmètre */
    let ep = m[1].replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\//, '').split(/[?#]/)[0];
    if (!ep) ep = '/';
    if (!seen.has(ep)) seen.set(ep, new Set());
    seen.get(ep).add(f);
  }
}
for (const [ep, files] of seen) {
  const exists = apiFiles.has(ep.toLowerCase());
  console.log((exists ? '✅' : '❌') + ' /api/' + ep + ' ← ' + [...files].slice(0, 4).join(', ') + (files.size > 4 ? ` (+${files.size - 4})` : ''));
  if (!exists) bad++;
}
console.log(bad ? `AUDIT 10 : ${bad} endpoint(s) appelé(s) SANS handler serveur` : '✅ AUDIT 10 : tous les endpoints appelés par le client existent');
process.exit(bad ? 1 : 0);
