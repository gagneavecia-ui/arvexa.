#!/usr/bin/env node
/* AUDIT 09 — Résumé (arv-progress.html) : construction des cartes par matière
   Technique : extraction du pipeline de rendu des cartes (sources de données,
   champs, fallbacks) et contrôle des dépendances manquantes. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const src = fs.readFileSync(path.join(ROOT, 'arv-progress.html'), 'utf8');
// fonctions de rendu de cartes
const renderers = [...src.matchAll(/function\s+(\w*(?:card|Card|render|Render|paint|Paint|matiere|subject|notebook)\w*)\s*\(/g)].map(m => m[1]);
console.log('fonctions de rendu/carte trouvées :', [...new Set(renderers)].join(', ') || '(aucune)');
const dashCalls = [...src.matchAll(/fetch\(\s*[`'"]([^`'"]*(?:progress|dashboard|dashboard[^`'"]*)[^`'"]*)[`'"]/g)].map(m => m[1]);
console.log('appels dashboard/progress :', JSON.stringify([...new Set(dashCalls)]));
// champs du dashboard attendus par la page
const uses = { summary: /summary\.(totalSections|total|streak)/.test(src), activity: /\.activity\b/.test(src), streak: /\.streak\b/.test(src), notebooks: /notebooks/.test(src) };
console.log('champs dashboard consommés :', JSON.stringify(uses));
if (!uses.summary && !uses.notebooks) { console.log('❌ la page ne consomme ni summary ni notebooks — carte par matière probablement cassée'); bad++; }
// cache locale du dash (isolation)
const dashCache = src.match(/(['"])(arvexa_dash_cache_v1[^'"]*)\1/);
if (dashCache) {
  const us = fs.readFileSync(path.join(ROOT, 'arvexa-user-storage.js'), 'utf8');
  const purgeList = us.includes('arvexa_dash_cache_v1');
  console.log(purgeList ? '✅ clé « arvexa_dash_cache_v1 » couverte par la purge au changement de compte' : '❌ clé dash en cache NON purgée au changement de compte');
  if (!purgeList) bad++;
}
// sessionToken / isCurrentSession utilisé pour les réponses tardives ?
const late = /isCurrentSession|sessionToken/.test(src);
console.log(late ? '✅ garde anti-réponse-tardive présente sur la page résumé' : '⚠️  aucune garde anti-réponse-tardive (les réponses d\'un ancien compte peuvent peindre l\'UI)');
console.log(bad ? 'AUDIT 09 : voir ❌ ci-dessus' : '✅ AUDIT 09 : pipeline de cartes du résumé présent et isolé');
process.exit(bad ? 1 : 0);
