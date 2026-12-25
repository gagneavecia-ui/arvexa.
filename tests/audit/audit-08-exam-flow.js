#!/usr/bin/env node
/* AUDIT 08 — Page Épreuve : contrat exam.html ↔ api/exam.js (champs, coûts,
   remboursement, délais) — technique : extraction des deux côtés + confrontations. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }
const page = read('exam.html');
const api = read('api/exam.js');
const credits = read('api/_credits.js');
// coût côté client vs grille serveur
const clientCosts = [...page.matchAll(/cost\s*[:=]\s*([0-9]+)/gi)].map(m => Number(m[1]));
const serverCosts = {};
for (const m of credits.matchAll(/([a-z_]+)\s*:\s*([0-9]+)/g)) serverCosts[m[1]] = Number(m[2]);
console.log('coûts trouvés côté page épreuve :', JSON.stringify([...new Set(clientCosts)]));
console.log('grille COSTS serveur :', JSON.stringify(serverCosts));
const MAX = Number((credits.match(/MAX_COST\s*=\s*(\d+)/) || [])[1] || 0);
for (const c of new Set(clientCosts)) {
  if (c > 0 && MAX && c > MAX) { console.log(`❌ la page envoie un coût ${c} > MAX_COST ${MAX} → REFUS serveur (page qui « ne marche plus »)`); bad++; }
}
// endpoints
const calls = [...page.matchAll(/fetch\(\s*[`'"]([^`'"]+)[`'"]/g)].map(m => m[1]);
console.log('exam.html → fetch :', JSON.stringify([...new Set(calls)]));
if (!calls.some(c => /\/api\/exam/.test(c))) { console.log('❌ exam.html n\'appelle jamais /api/exam'); bad++; }
// remboursement en cas d'échec présent ?
const hasRefund = /refund|rembours/i.test(page) || /refund|rembours/i.test(api);
console.log(hasRefund ? '✅ chemin de remboursement présent (page ou api)' : '❌ aucun remboursement visible en cas d\'échec de génération');
// gestion des boutons désactivés pendant la génération (spin infini = bouton jamais réactivé)
const disables = [...page.matchAll(/(\w+)\.disabled\s*=\s*true/g)].map(m => m[1]);
const reenables = [...page.matchAll(/(\w+)\.disabled\s*=\s*false/g)].map(m => m[1]);
console.log('boutons désactivés :', [...new Set(disables)].join(', ') || '(aucun)', '| réactivés :', [...new Set(reenables)].join(', ') || '(aucun)');
const neverReenabled = disables.filter(b => !reenables.includes(b));
if (neverReenabled.length) { console.log('⚠️  boutons désactivés sans réactivation explicite (risque spin infini) : ' + [...new Set(neverReenabled)].join(', ')); }
console.log(bad ? 'AUDIT 08 : voir ❌ ci-dessus' : '✅ AUDIT 08 : contrat épreuve cohérent');
process.exit(bad ? 1 : 0);
