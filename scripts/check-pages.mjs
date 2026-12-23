#!/usr/bin/env node
// scripts/check-pages.mjs — ✅ Audit §12 : contrôle des 28 pages HTML
//   - chaque script/CSS référencé existe réellement ;
//   - chaque lien interne (.html) pointe vers une page existante ;
//   - syntaxe JavaScript de tous les fichiers .js racine (node --check).
//   - les appels /api/… référencés ciblent une fonction existante.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let problems = 0;

function fail(msg) { console.error('  ✗ ' + msg); problems++; }

const htmls = readdirSync(root).filter((f) => f.endsWith('.html')).sort();
console.log(`Pages HTML : ${htmls.length}`);

const jsFiles = readdirSync(root).filter((f) => f.endsWith('.js') && f !== 'service-worker.js' && f !== 'firebase-messaging-sw.js');

// 1) Syntaxe JS de tous les modules racine
console.log('\n— Syntaxe JS racine —');
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', join(root, f)], { stdio: 'pipe' });
  } catch (e) {
    fail(`${f} : erreur de syntaxe (${String(e.stderr || e.message).slice(0, 160)})`);
  }
}
console.log(`  ${jsFiles.length} fichiers .js vérifiés (node --check)`);

// 2) Syntaxe du Service Worker (contexte worker — mêmes règles de parse)
for (const f of ['service-worker.js', 'firebase-messaging-sw.js']) {
  try {
    execFileSync(process.execPath, ['--check', join(root, f)], { stdio: 'pipe' });
  } catch (e) {
    fail(`${f} : erreur de syntaxe (${String(e.stderr || e.message).slice(0, 160)})`);
  }
}
console.log('  service-worker.js + firebase-messaging-sw.js vérifiés');

// 3) Ressources et liens de chaque page
console.log('\n— Ressources référencées et liens internes —');
for (const page of htmls) {
  const raw = readFileSync(join(root, page), 'utf8');
  // On retire les blocs <script> et <style> : le JS inline contient des
  // affectations « src = "..." » qui ne sont pas des attributs réels.
  const html = raw
    .replace(/<script[\s\S]*?<\/script>/gi, '<script></script>')
    .replace(/<style[\s\S]*?<\/style>/gi, '<style></style>');
  // src/href relatifs : scripts, css, images, pages.
  // (?<![\w-]) : évite les faux positifs « __src = », « dataHref = » du JS.
  const refs = [...html.matchAll(/(?<![\w-])(?:src|href)\s*=\s*["']([^"'#?]+?)(?:\?[^"']*)?["']/g)]
    .map((m) => m[1])
    .filter((u) => !/^(https?:|\/\/|mailto:|tel:|data:|blob:)/.test(u))
    .filter((u) => !/^\$\{?/.test(u), ); // template literals JS (`${x}`) — pas des attributs
  for (const ref of refs) {
    const path = ref.split('/').pop();
    if (path.startsWith('api/')) {
      const fn = path.replace(/^api\//, '').replace(/\.(js|mjs)$/, '');
      if (!existsSync(join(root, 'api', fn + '.js')) && !existsSync(join(root, 'api', fn + '.mjs'))) {
        fail(`${page} → ${ref} : fonction d'API inexistante`);
      }
      continue;
    }
    const clean = ref.replace(/^\.\//, '').split('/')[0];
    if (!clean) continue;
    if (!existsSync(join(root, clean)) && !existsSync(join(root, path))) {
      // les liens vers des chemins avec dossier (assets/…) : vérifie le chemin complet
      if (!existsSync(join(root, ref))) {
        fail(`${page} → ${ref} : cible introuvable`);
      }
    }
  }
}
console.log(`  ${htmls.length} pages scannées`);

// 4) Fonctions /api/ appelées depuis le JS racine
console.log('\n— Appels /api/ depuis le JS racine —');
const apiCalls = new Set();
for (const f of jsFiles) {
  const src = readFileSync(join(root, f), 'utf8');
  for (const m of src.matchAll(/\/api\/([a-z-]+)\.(js|mjs)/g)) apiCalls.add(m[0]);
}
for (const call of [...apiCalls].sort()) {
  const file = call.replace('/api/', '');
  if (!existsSync(join(root, 'api', file))) fail(`appel ${call} sans fonction correspondante`);
}
console.log(`  ${apiCalls.size} endpoints distincts appelés depuis le JS racine`);

console.log(problems === 0 ? '\n✅ AUCUN PROBLÈME DÉTECTÉ' : `\n✗ ${problems} problème(s)`);
process.exit(problems === 0 ? 0 : 1);
