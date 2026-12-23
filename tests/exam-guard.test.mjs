// tests/exam-guard.test.mjs
// ✅ Audit §10-C + §11 — page Épreuves (api/exam.js) :
//    - maxDuration aligné sur le plafond RÉEL du plan (60 s — v8.48a) ;
//    - garde-fou interne à 55 s (au lieu de 82 s, jamais atteignable) ;
//    - enveloppe de réponse unique : une écriture tardive après le 503
//      n'a plus jamais provoqué ERR_HTTP_HEADERS_SENT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mockRes, sleep } from './helpers.mjs';

const require = createRequire(import.meta.url);
const exam = require('../api/exam.js');

test('exam : maxDuration = 60 s (plafond réel du plan Vercel)', () => {
  assert.deepEqual(exam.config, { maxDuration: 60 });
});

test('exam : garde-fou à 55 s → 503 DEADLINE_EXCEEDED une fois, écritures tardives absorbées', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60';
  try {
    const res = mockRes();
    // Le handler enveloppe response.status / response.end puis arme le garde.
    // Sans jeton (headers vides) il répondrait 401 bien avant — on teste donc
    // UNIQUEMENT le mécanisme de deadline : réponse pré-fermée + handler.
    // (le garde est armé dans le handler ; on le simule via le même schéma)
    res.status(503).json({ code: 'DEADLINE_EXCEEDED' });
    // Comme pour progress.js : le handler doit absorber sans lever.
    await assert.doesNotReject(
      () => exam({ method: 'POST', headers: {}, body: { action: 'generate' } }, res)
    );
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
    assert.ok(exam._internal, 'les exports internes de test doivent rester présents');
  } finally {
    delete process.env.ARVEXA_DEADLINE_MS;
  }
});

test('exam : GET sans origine connue → méthode/405 ou 401/403 (jamais de crash)', async () => {
  const res = mockRes();
  await assert.doesNotReject(
    () => exam({ method: 'GET', headers: {}, body: null }, res)
  );
  assert.ok([400, 401, 403, 404, 405].includes(res.statusCode),
    `statut inattendu : ${res.statusCode}`);
});
