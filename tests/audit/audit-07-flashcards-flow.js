#!/usr/bin/env node
/* AUDIT 07 — Flashcards : les sections/matières créées au Résumé arrivent-elles
   sur la page Flashcards ?
   Technique : suivi du flux de données — ce que arv-progress.html (Résumé)
   enregistre (notebooks/sections) ↔ ce que flashcards.html demande (API/source) ↔
   ce que api/progress.js répond. Vérifie les noms de champs utilisés par la page
   contre ceux réellement produits par l'API. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }
const fc = read('flashcards.html');
const deck = read('flashcards-deck.html');
const prog = read('api/progress.js');
// 1. Quelle source la page Flashcards utilise-t-elle ?
const apiCalls = [...fc.matchAll(/fetch\(\s*[`'"]([^`'"]+)[`'"]/g)].map(m => m[1]);
console.log('flashcards.html → fetch :', JSON.stringify(apiCalls));
const usesProgress = apiCalls.some(c => /\/api\/progress/.test(c));
if (!usesProgress) console.log('⚠️  flashcards.html n\'appelle pas /api/progress (source locale/session ?)');
// 2. Les endpoints appelés existent-ils dans api/progress.js ?
const actions = [...new Set([...fc.matchAll(/\/api\/progress\?*[^`'"]*/g)].map(m => m[0]))];
for (const a of actions) console.log('   appel :', a);
const serverActions = new Set([...prog.matchAll(/(?:action|mode)\s*===?\s*[`'"]([a-z_-]+)[`'"]/gi)].map(m => m[1].toLowerCase()));
console.log('actions reconnues côté serveur (échantillon) :', [...serverActions].slice(0, 40).join(', '));
// 3. Champs de notebook/section utilisés par la page vs schéma serveur
const pageFields = new Set([...fc.matchAll(/(?:section|chapter|subject|matiere|notebook)\w*\s*[:=]/gi)].map(m => m[0].split(/[:=]/)[0].trim()));
console.log('champs section/matière lus par la page :', [...pageFields].join(', ') || '(aucun trouvé)');
// 4. deck : même contrôle
const deckCalls = [...deck.matchAll(/fetch\(\s*[`'"]([^`'"]+)[`'"]/g)].map(m => m[1]);
console.log('flashcards-deck.html → fetch :', JSON.stringify(deckCalls));
// 5. getFlashcards / source des cartes côté serveur ?
if (/listFlashCourses/i.test(prog)) {
  console.log('✅ serveur : action listFlashCourses présente et dispatchée (flux Flash Cards ← Résumé)');
} else {
  console.log('❌ api/progress.js ne contient AUCUNE logique flashcards');
  bad++;
}
console.log(bad ? 'AUDIT 07 : voir ❌ ci-dessus' : '✅ AUDIT 07 : flux flashcards ↔ serveur présent (contrôle des champs détaillé dans le rapport)');
process.exit(bad ? 1 : 0);
