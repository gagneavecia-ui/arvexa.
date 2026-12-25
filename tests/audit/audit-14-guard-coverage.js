#!/usr/bin/env node
/* AUDIT 14 — Couverture des gardes d'authentification par page
   Technique : chaque page personnelle doit charger le bon ensemble
   (auth-guard OU sync, session-guard pour les pages à écoute directe). */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const PERSONAL = {
  'index.html': ['arvexa-sync.js', 'arvexa-user-storage.js', 'arvexa-session-guard.js'],
  'arv-progress.html': ['auth-guard.js', 'arvexa-user-storage.js'],
  'exam.html': ['auth-guard.js', 'arvexa-user-storage.js'],
  'flashcards.html': ['arvexa-session-guard.js', 'arvexa-user-storage.js'],
  'flashcards-deck.html': ['arvexa-user-storage.js'],
  'marketplace.html': ['arvexa-session-guard.js', 'arvexa-user-storage.js'],
  'abonnement.html': ['arvexa-session-guard.js'],
  'profil.html': ['arvexa-session-guard.js'],
  'progression.html': [],
  'planificateur.html': [],
  'quotidien.html': [],
  'arv.html': []
};
for (const [p, required] of Object.entries(PERSONAL)) {
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp)) continue;
  const html = fs.readFileSync(fp, 'utf8');
  for (const dep of required) {
    if (!html.includes(dep)) { console.log(`❌ ${p} : ${dep} manquant (attendu pour cette page)`); bad++; }
  }
}
// arv.html / profil : utilisent Firebase directement — doivent AU MOINS écouter onAuthStateChanged
for (const p of ['arv.html', 'profil.html', 'progression.html', 'planificateur.html', 'quotidien.html']) {
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp)) continue;
  const html = fs.readFileSync(fp, 'utf8');
  const listens = /onAuthStateChanged|authReady|requireAuth/.test(html);
  const guarded = /auth-guard\.js/.test(html);
  if (!listens && !guarded) { console.log(`❌ ${p} : aucune écoute d'état Firebase détectée`); bad++; }
}
console.log(bad ? `AUDIT 14 : ${bad} couverture(s) manquante(s)` : '✅ AUDIT 14 : couverture des gardes d\'authentification conforme');
process.exit(bad ? 1 : 0);
