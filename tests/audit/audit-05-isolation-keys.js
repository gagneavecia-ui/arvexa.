#!/usr/bin/env node
/* AUDIT 05 — Isolation comptes : clés localStorage personnelles NON scoppées par uid
   Technique : recensement de toutes les écritures localStorage/sessionStorage du
   client, classification « clé personnelle vs préférence d'appareil », et vérification
   qu'elles passent par ArvexaUserStore (scoping key@uid) ou figurent dans la liste
   de purge LEGACY_PERSONAL_KEYS. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
// préférences d'appareil légitimes (communes à tous les comptes du téléphone)
const DEVICE_PREFS = /^(theme|arvexa-theme|lang|arvexa-lang|arvx-lang|arvexa-sons|arvexa-sound|arvexa_sounds|arvexa_pwa_installed|arvexa-sw-applied|arvexa-loading-cap|arvexa_banner|cookie|onboarding_seen|arvexa-install|arvexa_sons|arv_sons|redirectAfterLogin|redirectAfterAuth|arvexa-dial|arvexa_pending_cleanup|arvexa_new_registration|arvexa_sync_legacy|arvexa_last_uid|arvexa_splash_seen|arvexa_prewarm_done|arvexa_avis_envoye|arvexa_notif_dot|arvexa_analytics_optout|arvexaRef|arvexa_session|arvexa_account_blocked|arvx_first|arvexa_uid_cache|arvexa_ocr_pipeline)/i; /* drapeaux d'APPAREIL (navigation/son/langue/UI) ou marqueur de session estampillé+gardé par le stamp uid v10.21 — aucun contenu personnel servi sans concordance ; arvexa_ocr_pipeline = id de pipeline en sessionStorage (portée onglet, effacé en fin de pipeline) */
const us = fs.readFileSync(path.join(ROOT, 'arvexa-user-storage.js'), 'utf8');
const legacyKeys = ((us.match(/LEGACY_PERSONAL_KEYS = \[([\s\S]*?)\];/) || [])[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1));
const legacyPrefixes = ((us.match(/LEGACY_PERSONAL_PREFIXES = \[([\s\S]*?)\];/) || []) [1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1));
const files = [...fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && f !== 'service-worker.js' && f !== 'arvexa-user-storage.js'),
               ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))];
const suspects = [];
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  // écritures directes : localStorage.setItem('key', …) hors enveloppe ArvexaUserStore
  for (const m of src.matchAll(/(?:localStorage|sessionStorage)\.setItem\(\s*[`'"]([^`'"]+)[`'"]/g)) {
    const key = m[1];
    if (key.includes('@') || key.includes('+') || key.includes('${') || /\(/.test(key)) continue; // dynamique/scoppé
    if (DEVICE_PREFS.test(key)) continue;
    if (legacyKeys.includes(key)) continue; // purge au switch (filet)
    if (legacyPrefixes.some(p => key.startsWith(p))) continue;
    suspects.push({ file: f, key });
  }
}
if (suspects.length) {
  console.log('❌ clés personnelles écrites DIRECTEMENT (hors ArvexaUserStore) et hors filet de purge :');
  suspects.forEach(s => console.log(`   - ${s.file} → « ${s.key} »`));
  bad = suspects.length;
} else {
  console.log('✅ AUDIT 05 : aucune clé personnelle non isolée ni purgeable détectée');
}
process.exit(bad ? 1 : 0);
