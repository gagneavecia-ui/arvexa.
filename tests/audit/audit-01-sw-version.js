#!/usr/bin/env node
/* AUDIT 01 — Service Worker : version, précachage vs fichiers réels
   Technique : comparaison statique SW ↔ disque. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0, warn = 0;
function line(s, isErr) { console.log((isErr ? '❌ ' : '⚠️  ') + s); if (isErr) bad++; else warn++; }

const sw = fs.readFileSync(path.join(ROOT, 'service-worker.js'), 'utf8');
const ver = (sw.match(/let SW_VERSION = '([^']+)'/) || [])[1];
const precacheName = (sw.match(/const PRECACHE = '([^']+)'/) || [])[1];
console.log('SW_VERSION =', ver, '| cache =', precacheName);
if (!ver || !precacheName || ver !== precacheName.replace('arvexa-precache-', 'arvexa-fast-')) line('version SW et nom de cache désynchronisés', true);

function extractArray(name) {
  const m = sw.match(new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];'));
  if (!m) return [];
  /* extraction LIGNE par ligne : seules les lignes d'items comptent — les
     commentaires (// … ou / … ) et leurs apostrophes sont ignorés, tout
     comme les « /api/** » qui ressemblent à des débuts de commentaires. */
  const items = [];
  for (const line of m[1].split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) continue;
    const q = line.match(/'([^']+)'/);
    if (q) items.push(q[1]);
  }
  return items;
}
const core = extractArray('CORE_ASSETS'), pages = extractArray('ALL_PAGES');
console.log('CORE_ASSETS:', core.length, 'fichiers | ALL_PAGES:', pages.length, 'pages');

for (const f of [...core, ...pages]) {
  if (!fs.existsSync(path.join(ROOT, f))) line(`précaché mais ABSENT du dépôt : ${f}`, true);
}
// fichiers client .js réels non précachés
const jsOnDisk = fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && !f.startsWith('service-worker') && f !== 'firebase-messaging-sw.js');
const missing = jsOnDisk.filter(f => !core.includes(f));
if (missing.length) line('JS client présents sur disque mais NON précachés (chargés en SWR au 1er passage, plus lents hors ligne) : ' + missing.join(', '));
// pages HTML réelles non précachées
const htmlOnDisk = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
const missingPages = htmlOnDisk.filter(f => !pages.includes(f));
if (missingPages.length) line('pages HTML présentes mais NON précachées : ' + missingPages.join(', '), true);
// garde douce anti-oubli : les ALL_PAGES doivent couvrir toutes les pages naviguées
console.log(bad === 0 && warn === 0 ? '✅ AUDIT 01 : SW cohérent (version, précachage ↔ disque)' : `AUDIT 01 : ${bad} erreur(s), ${warn} avertissement(s)`);
process.exit(bad ? 1 : 0);
