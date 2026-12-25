#!/usr/bin/env node
/* AUDIT 02 — Risque de mélange de versions après déploiement (SWR)
   Technique : git — fichiers client modifiés depuis le dernier bump SW
   alors que SW_VERSION n'a pas bougé → fenêtre de mélange ancien/nouveau. */
'use strict';
const { execSync } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
function git(a) { return execSync('git -C ' + ROOT + ' ' + a, { encoding: 'utf8' }).trim(); }
let bad = 0;
const swNow = git('show HEAD:service-worker.js');
const ver = (swNow.match(/let SW_VERSION = '([^']+)'/) || [])[1];
console.log('SW_VERSION déployée :', ver);
const lastSw = git('log -1 --format=%h -- service-worker.js');
const lastSwDate = git('log -1 --format=%ci -- service-worker.js');
console.log('Dernier bump SW :', lastSw, lastSwDate);
const changed = git('diff --name-only ' + lastSw + '..HEAD').split('\n').filter(Boolean);
const client = changed.filter(f => /\.(html|js|css|json)$/i.test(f) && !/^(tests|api|scripts)\//.test(f) && f !== 'service-worker.js' && f !== 'package.json');
if (client.length) {
  console.log('❌ ' + client.length + ' fichier(s) CLIENT changé(s) depuis le dernier bump SW sans montée de version :');
  client.forEach(f => console.log('   -', f));
  console.log("→ Les navigateurs servent un MÉLANGE ancien/nouveau (SWR par ressource visitée) jusqu'au prochain bump.");
  bad++;
} else {
  console.log('✅ aucun fichier client modifié depuis le dernier bump SW');
}
process.exit(bad ? 1 : 0);
