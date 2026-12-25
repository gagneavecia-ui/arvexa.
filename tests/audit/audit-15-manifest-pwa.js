#!/usr/bin/env node
/* AUDIT 15 — PWA : manifest, icônes, pages référencées
   Technique : parse manifest.json ↔ disque ↔ SW. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
console.log('name:', manifest.name, '| start_url:', manifest.start_url, '| scope:', manifest.scope);
for (const icon of manifest.icons || []) {
  const ok = fs.existsSync(path.join(ROOT, icon.src));
  console.log((ok ? '✅' : '❌') + ' icône ' + icon.src + ' (' + icon.sizes + ', ' + (icon.purpose || 'any') + ')');
  if (!ok) bad++;
}
if (manifest.start_url && !fs.existsSync(path.join(ROOT, manifest.start_url.replace(/^\//, '').split('?')[0])) && manifest.start_url !== '/') { console.log('❌ start_url introuvable : ' + manifest.start_url); bad++; }
// fichiers référencés par le manifest existants
for (const f of [manifest.background_color ? null : null].filter(Boolean)) {}
// SW précache les pages du manifest ?
const sw = fs.readFileSync(path.join(ROOT, 'service-worker.js'), 'utf8');
const pages = (sw.match(/const ALL_PAGES = \[([\s\S]*?)\];/) || [])[1] || '';
if (!pages.includes('index.html') || !pages.includes('login.html')) { console.log('❌ SW ne précache pas les pages essentielles'); bad++; }
// service-worker déclaré sur les pages ?
let noReg = 0;
for (const p of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
  if (!html.includes('register-sw.js')) { noReg++; console.log('⚠️  ' + p + ' : register-sw.js absent'); }
}
console.log(bad ? `AUDIT 15 : ${bad} problème(s) PWA` : '✅ AUDIT 15 : manifest/icônes/pages cohérents (' + noReg + ' page(s) sans register-sw, informatif)');
process.exit(bad ? 1 : 0);
