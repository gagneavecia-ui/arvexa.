// tests/health.test.mjs
// ✅ Audit §11 + §4 — P0 /api/health.js :
//    - l'endpoint PUBLIC ne renvoie que la disponibilité non sensible ;
//    - les diagnostics avancés exigent un jeton admin vérifié côté serveur ;
//    - « deployrules » est retiré (403 systématique — plus aucun déploiement
//      de règles Firestore possible via HTTP).
// Le fichier source est copié en .mjs pour être importé en ESM (Vercel le
// traite comme module ES ; Node seul a besoin de l'extension explicite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mockRes } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tmpTarget = join(here, '.tmp-health.mjs');
if (!existsSync(tmpTarget)) copyFileSync(join(here, '..', 'api', 'health.js'), tmpTarget);
const health = (await import('./.tmp-health.mjs')).default;

test('health public : disponibilité uniquement, AUCUN bloc avancé exposé', async () => {
  const res = mockRes();
  await health({ method: 'GET', headers: {}, query: {}, url: '/' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(typeof res.body.ok, 'boolean');
  assert.equal(typeof res.body.time, 'string');
  assert.equal(typeof res.body.firebase.works, 'boolean');
  // Booléens de présence de variables — jamais de valeurs
  for (const [k, v] of Object.entries(res.body.env)) {
    assert.equal(typeof v, 'boolean', `env.${k} doit être un booléen`);
  }
  for (const forbidden of ['providers', 'fsProbe', 'rulesInfo', 'oauthTest', 'admin', 'rulesDeploy']) {
    assert.equal(forbidden in res.body, false, `${forbidden} ne doit jamais apparaître dans la réponse publique`);
  }
  // Aucune valeur ressemblant à une clé/jeton dans le corps
  const raw = JSON.stringify(res.body);
  assert.equal(/kado_live|sk_live|AIza|AQ\.|ya29\./.test(raw), false, 'aucun secret dans la réponse publique');
});

test('health ?deployrules=1 : retiré — 403 systématique, sans effet de bord', async () => {
  const res = mockRes();
  await health({ method: 'GET', headers: {}, query: { deployrules: '1' }, url: '/?deployrules=1' }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'route_retiree');
  assert.equal(res.body.rulesDeploy, undefined);
});

test('health ?providers=1 sans jeton → 401 (diagnostic réservé admin)', async () => {
  const res = mockRes();
  await health({ method: 'GET', headers: {}, query: { providers: '1' }, url: '/?providers=1' }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.providers, undefined);
  assert.equal(res.body.error, 'auth_requise');
});

test('health ?fsprobe=1 / ?rulesinfo=1 / ?oauthtest=1 sans jeton → 401', async () => {
  for (const name of ['fsprobe', 'rulesinfo', 'oauthtest']) {
    const res = mockRes();
    await health({ method: 'GET', headers: {}, query: { [name]: '1' }, url: `/?${name}=1` }, res);
    assert.equal(res.statusCode, 401, `${name}=1 doit exiger l'admin`);
  }
});

test('health ?providers=1 avec jeton bidon → 401 jeton_invalide (pas d’effet de bord)', async () => {
  const res = mockRes();
  await health({ method: 'GET', headers: { authorization: 'Bearer not-a-real-token' }, query: { providers: '1' }, url: '/?providers=1' }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, 'jeton_invalide');
});

test('health : OPTIONS préflight 200', async () => {
  const res = mockRes();
  await health({ method: 'OPTIONS', headers: {} }, res);
  assert.equal(res.statusCode, 200);
});
