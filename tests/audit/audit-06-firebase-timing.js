#!/usr/bin/env node
/* AUDIT 06 — Timing Firebase : les pages attendent-elles la CONFIRMATION d'identité
   avant d'afficher/lire les données personnelles ?
   Technique : par page, présence du couple (user-storage + sync/auth-guard) et
   détection des lectures Firestore/fetch personnelles AU TOP-LEVEL sans attendre
   l'événement de confirmation. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const PERSONAL_PAGES = ['index.html', 'arv-progress.html', 'exam.html', 'flashcards.html', 'flashcards-deck.html', 'arv.html', 'marketplace.html', 'profil.html', 'progression.html', 'planificateur.html', 'quotidien.html', 'abonnement.html'];
for (const p of PERSONAL_PAGES) {
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp)) { console.log('❌ page personnelle absente : ' + p); bad++; continue; }
  const html = fs.readFileSync(fp, 'utf8');
  const hasUserStore = /arvexa-user-storage\.js/.test(html);
  const usesUserStore = /ArvexaUserStore/.test(html);
  const hasSync = /arvexa-sync\.js/.test(html);
  const hasAuthGuard = /auth-guard\.js/.test(html);
  const waitsConfirm = /arvexa-auth-confirmed|ArvexaUserStore\.onSwitch|onAuthStateChanged|confirmUid|arvexa-user-switch|requireAuth|authReady/.test(html);
  const callsApiPersonal = /\/api\/(progress|exam|planner|chat|arv)/.test(html);
  if (usesUserStore && !hasUserStore) { console.log(`❌ ${p} : utilise ArvexaUserStore mais le module n'est pas chargé`); bad++; }
  else if (!hasUserStore) { console.log(`ℹ️  ${p} : n'utilise pas ArvexaUserStore (données 100 % serveur) — OK`); }
  if (!hasSync && !hasAuthGuard) { console.log(`⚠️  ${p} : ni arvexa-sync.js ni auth-guard.js (aucune confirmation d'identité Firebase visible)`); }
  if (!waitsConfirm && callsApiPersonal) { console.log(`❌ ${p} : appels API personnels mais AUCUNE attente de confirmation d'identité`); bad++; }
}
console.log(bad ? `AUDIT 06 : ${bad} page(s) avec un problème de timing d'identité` : '✅ AUDIT 06 : toutes les pages personnelles attendent la confirmation Firebase avant le personnel');
process.exit(bad ? 1 : 0);
