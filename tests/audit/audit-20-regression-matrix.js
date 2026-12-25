#!/usr/bin/env node
/* AUDIT 20 — Matrice de régression A→Z : lance TOUTES les suites existantes
   (unitaires + émulateurs) et produit le bilan consolidé.
   C'est le test final « tout de A à Z ». */
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const suites = [
  ['tests/credits.test.js', 'unitaires crédits'],
  ['tests/v10-20-audit.test.js', 'audit v10.20 (remboursements)'],
  ['tests/v10-21.test.js', 'v10.21 (résumé fluide)'],
  ['tests/instant-sections-counter.test.js', 'compteur sections instantanées'],
  ['tests/five-issues.test.js', '5 corrections + C1 isolation'],
  ['npm:test:mission:emulator', 'émulateur mission (crédits/OCR/M1/isolation)'],
  ['npm:test:security:emulator', 'émulateur sécurité financière'],
  ['npm:test:finale:emulator', 'émulateur corrections finales'],
  ['npm:test:production:emulator', 'émulateur routes de production'],
  ['npm:test:recovery:emulator', 'émulateur récupération checkouts']
];
let fails = 0;
const results = [];
for (const [cmd, label] of suites) {
  const isNpm = cmd.startsWith('npm:');
  const r = spawnSync(isNpm ? 'npm' : process.execPath, isNpm ? ['run', cmd.slice(4)] : [path.join(ROOT, cmd)], { cwd: ROOT, encoding: 'utf8', timeout: 420000 });
  const ok = r.status === 0;
  if (!ok) fails++;
  results.push({ label, ok, out: (r.stdout || '').slice(-400) });
  console.log((ok ? '✅' : '❌') + ' ' + label);
}
console.log('\n═══ BILAN A→Z ═══');
for (const r of results) console.log((r.ok ? '✅' : '❌') + ' ' + r.label);
console.log(fails === 0 ? 'TOUTES LES SUITES PASSENT — site testé de A à Z' : fails + ' suite(s) en échec');
process.exit(fails ? 1 : 0);
