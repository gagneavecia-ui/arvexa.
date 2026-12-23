// tests/vercel-config.test.mjs
// ✅ Audit §11 — configuration Vercel : JSON valide, cron rescan SasPay
//    présent exactement une fois, entêtes et routages d'identité conservés.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));

test('vercel.json : strictement valide (pas de commentaires)', () => {
  // JSON.parse ci-dessus a déjà levé en cas de commentaire/JSONC invalide.
  assert.equal(vercel.version, 2);
});

test('cron rescan SasPay : présent UNE seule fois, cible existante', () => {
  assert.ok(Array.isArray(vercel.crons), 'crons manquant');
  assert.equal(vercel.crons.length, 1, 'exactement un cron (pas de doublon)');
  const cron = vercel.crons[0];
  assert.equal(cron.path, '/api/verifier-paiement');
  assert.match(cron.schedule, /^\d+ \d+ \* \* \*$/, 'planification quotidienne');
  assert.ok(existsSync(join(root, 'api', 'verifier-paiement.mjs')), 'la cible du cron n’existe pas');
});

test('identité visuelle / routages de protection conservés', () => {
  const routes = (vercel.routes || []).map((r) => r.src);
  // Les src sont des REGEX JSON (points échappés « \. ») — on cherche les
  // fragments sans le point littéral.
  assert.ok(routes.some((s) => s.includes('_shared')), 'le blocage /_shared doit rester');
  assert.ok(routes.some((s) => s.includes('firestore') && s.includes('storage.rules'.replace('.', '\\.')) || s.includes('firestore')),
    'le blocage /firestore.rules + /storage.rules doit rester');
  assert.ok(routes.some((s) => s.includes('storage')), 'le blocage /storage.rules doit rester');
  const cacheControl = JSON.stringify(vercel.headers);
  assert.match(cacheControl, /service-worker\.js/, 'l’entête SW doit rester');
  assert.match(cacheControl, /nosniff/, 'X-Content-Type-Options conservé');
  assert.match(cacheControl, /SAMEORIGIN/, 'X-Frame-Options conservé');
});
