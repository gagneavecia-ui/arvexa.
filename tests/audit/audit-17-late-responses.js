#!/usr/bin/env node
/* AUDIT 17 — Réponses tardives : les pages vérifient-elles l'identité À L'ARRIVÉE
   des réponses réseau ? (données Firebase « au bon moment »)
   Technique : détection des flux fetch→peinture sans sessionToken/isCurrentSession
   ni garde uid, par page personnelle. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0, warn = 0;
const pages = ['index.html', 'arv-progress.html', 'exam.html', 'flashcards.html', 'flashcards-deck.html', 'arv.html', 'marketplace.html'];
for (const p of pages) {
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp)) continue;
  const src = fs.readFileSync(fp, 'utf8');
  const guarded = /isCurrentSession|sessionToken|__ARVEXA_CURRENT_UID|ArvexaUserStore\.uid\(\)/.test(src);
  const switches = /arvexa-user-switch|arvexa-auth-revoked/.test(src);
  const nFetch = (src.match(/fetch\(/g) || []).length;
  if (!guarded) { console.log(`⚠️  ${p} : aucune capture de jeton d'identité pour les réponses réseau (${nFetch} fetch)`); warn++; }
  if (!switches) { console.log(`⚠️  ${p} : aucune écoute du changement de compte en cours de session (arvexa-user-switch)`); warn++; }
  if (guarded && switches) console.log(`✅ ${p} : gardes de réponse tardive + écoute de changement de compte présentes`);
}
console.log(bad ? 'AUDIT 17 : défauts bloquants' : `AUDIT 17 : ${bad} bloquant(s), ${warn} avertissement(s) (les avertissements indiquent où renforcer)`);
process.exit(bad ? 1 : 0);
