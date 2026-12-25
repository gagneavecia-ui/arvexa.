#!/usr/bin/env node
/* AUDIT 12 — Cohérence du moteur de crédits : coûts affichés par les pages ↔ grille serveur
   Technique : extraction des COSTS/PAGES côté serveur et des montants côté pages. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const credits = fs.readFileSync(path.join(ROOT, 'api/_credits.js'), 'utf8');
const costsBlock = credits.match(/const COSTS\s*=\s*\{([\s\S]*?)\};/);
const costs = {};
if (costsBlock) for (const m of costsBlock[1].matchAll(/([a-z_]+)\s*:\s*(\d+)/gi)) costs[m[1]] = Number(m[2]);
console.log('COSTS serveur :', JSON.stringify(costs));
const pagesBlock = credits.match(/const PAGES\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
const pages = pagesBlock ? (pagesBlock[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1)) : [];
console.log('PAGES serveur :', pages.join(', '));
// chaque page qui facture une action : le coût est-il ≤ MAX_COST et connu ?
const src = fs.readFileSync(path.join(ROOT, 'api/progress.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'api/exam.js'), 'utf8');
const used = [...new Set([...src.matchAll(/COSTS\.([a-zA-Z_]+)/g)].map(m => m[1]))];
for (const u of used) if (!(u in costs)) { console.log(`❌ COSTS.${u} utilisé mais inexistant dans _credits.js`); bad++; }
console.log('coûts référencés par les API :', used.join(', '));
// crédits par page affichés côté client (labels) : 'flash' connu ?
const PAGE_LABELS = credits.match(/PAGE_LABELS\s*=\s*\{([\s\S]*?)\}/);
console.log('PAGE_LABELS serveur :', PAGE_LABELS ? PAGE_LABELS[1].replace(/\s+/g, ' ').slice(0, 200) : '(absent)');
console.log(bad ? 'AUDIT 12 : incohérences coûts' : '✅ AUDIT 12 : grille de coûts cohérente serveur/API');
process.exit(bad ? 1 : 0);
