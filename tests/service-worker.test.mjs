// tests/service-worker.test.mjs
// ✅ Audit §12 — cohérence du Service Worker : les 28 pages A→Z précachées
//    existent toutes réellement dans le dépôt, les CORE_ASSETS aussi, et
//    AUCUNE page HTML du site n'est oubliée.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sw = readFileSync(join(root, 'service-worker.js'), 'utf8');

function extractArray(name) {
  const m = sw.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  assert.ok(m, `const ${name} introuvable dans service-worker.js`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

test('SW_VERSION et PRECACHE sont définis et versionnés', () => {
  const v = sw.match(/let SW_VERSION = '([^']+)'/);
  const p = sw.match(/const PRECACHE = '([^']+)'/);
  assert.ok(v, 'SW_VERSION manquant');
  assert.ok(p, 'PRECACHE manquant');
  assert.match(v[1], /^arvexa-fast-v\d/);
  assert.match(p[1], /^arvexa-precache-v\d/);
});

test('les 28 pages HTML du site sont exactement les ALL_PAGES du SW', () => {
  const allPages = extractArray('ALL_PAGES');
  const diskPages = readdirSync(root).filter((f) => f.endsWith('.html')).sort();
  assert.equal(allPages.length, diskPages.length,
    `ALL_PAGES (${allPages.length}) vs pages sur disque (${diskPages.length}) — une page manque ou est en trop`);
  assert.deepEqual([...allPages].sort(), diskPages, 'les listes doivent coïncider exactement');
});

test('chaque page et chaque ressource du précachage existe réellement', () => {
  const files = [...extractArray('ALL_PAGES'), ...extractArray('CORE_ASSETS')];
  const missing = files.filter((f) => !existsSync(join(root, f)));
  assert.deepEqual(missing, [], 'fichiers précachés absents du dépôt');
});

test('aucun doublon dans les listes de précachage', () => {
  for (const name of ['ALL_PAGES', 'CORE_ASSETS']) {
    const arr = extractArray(name);
    assert.equal(new Set(arr).size, arr.length, `${name} contient des doublons`);
  }
});
