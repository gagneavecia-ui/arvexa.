#!/usr/bin/env node
/* AUDIT 19 — Performance page Épreuve : scripts bloquants, gros inlines, images non différées
   Technique : analyse du <head> et des poids. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const src = fs.readFileSync(path.join(ROOT, 'exam.html'), 'utf8');
const head = src.slice(0, src.indexOf('</head>'));
// scripts synchrones dans le head (bloquent le premier rendu)
const syncScripts = [...head.matchAll(/<script(?![^>]*(?:defer|async|type="module"))[^>]*src=["']([^"']+)["']/g)].map(m => m[1]);
if (syncScripts.length) { console.log('⚠️  scripts SYNCHRONES dans <head> (bloquent le rendu) : ' + syncScripts.join(', ')); }
// poids de la page
const kb = Math.round(src.length / 1024);
console.log('taille exam.html :', kb, 'Ko (inline)');
if (kb > 150) { console.log('⚠️  page volumique — vérifier que les gros blocs sont différés'); }
// listeners de boutons principaux présents ?
for (const btn of ['generateBtn', 'startBtn', 'submitBtn', 'correctionBtn', 'retryBtn', 'backBtn']) {
  if (src.includes(`id="${btn}"`) && !new RegExp(`${btn}` + `'\\)\\.addEventListener|getElementById\\('${btn}`).test(src)) {
    console.log(`⚠️  bouton « ${btn} » présent dans le DOM mais aucun addEventListener détecté`);
  }
}
// Spinner / timeouts : des setTimeout de sécurité contre le spin infini ?
const hasTimeoutGuard = /setTimeout[\s\S]{0,120}(abandon|timeout|annul|retry|retries)/i.test(src) || /AbortController/.test(src);
console.log(hasTimeoutGuard ? '✅ garde de timeout/abandon présente (anti-spin infini)' : '❌ aucun timeout/AbortController — risque de spin infini sur appel IA suspendu');
if (!hasTimeoutGuard) bad++;
// images without loading=defer (heavy inline base64 ?)
const base64Imgs = (src.match(/data:image\/[^;]+;base64,/g) || []).length;
if (base64Imgs > 3) console.log('⚠️  ' + base64Imgs + ' images base64 inline (poids)');
console.log(bad ? 'AUDIT 19 : voir ❌' : '✅ AUDIT 19 : performance/robustesse épreuve OK');
process.exit(bad ? 1 : 0);
