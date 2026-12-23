// tests/progress-response-guard.test.mjs
// ✅ Audit §11 — cycle de vie de la requête api/progress.js :
//    UNE SEULE réponse HTTP par requête, même après le délai 55 s
//    (correctif ERR_HTTP_HEADERS_SENT — 21 occurrences / 14 utilisateurs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mockRes, sleep } from './helpers.mjs';

const require = createRequire(import.meta.url);
const progress = require('../api/progress.js');
const hooks = progress._testHooks;

test('handler : GET → 405 (méthode non autorisée)', async () => {
  const res = mockRes();
  await progress({ method: 'GET', headers: {}, body: null }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.body.success, false);
});

test('handler : POST sans jeton → 401 AUTH_REQUIRED, une seule réponse', async () => {
  const res = mockRes();
  await progress({ method: 'POST', headers: {}, body: { action: 'getDashboard' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'AUTH_REQUIRED');
});

test('sendJson : AUCUNE seconde écriture après une réponse déjà envoyée', () => {
  const res = mockRes();
  hooks.sendJson(res, 200, { ok: true }, 'premier');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true });
  // La res est « fermée » : tout nouvel envoi est ignoré SANS lever
  // ERR_HTTP_HEADERS_SENT (c'est exactement le scénario du 503 tardif).
  hooks.sendJson(res, 500, { boom: true }, 'tardif');
  hooks.jsonError(res, 503, 'tardif', 'CODE');
  assert.equal(res.statusCode, 200);           // inchangé
  assert.deepEqual(res.body, { ok: true });    // inchangé
});

test('responseAlreadySent : détecte headersSent ET writableEnded', () => {
  const res = mockRes();
  assert.equal(hooks.responseAlreadySent(res), false);
  res.status(200).json({ a: 1 });
  assert.equal(hooks.responseAlreadySent(res), true);
  const res2 = mockRes();
  res2.end();
  assert.equal(hooks.responseAlreadySent(res2), true);
  assert.equal(hooks.responseAlreadySent(null), true);
});

test('armHardDeadline : à échéance → 503 DEADLINE_EXCEEDED UNE fois + signal aborté', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60'; // variable de test uniquement
  try {
    const res = mockRes();
    const guard = hooks.armHardDeadline(res, 'test');
    assert.equal(guard.signal.aborted, false);
    await sleep(160);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
    assert.equal(guard.signal.aborted, true);
    // Un traitement tardif (catch / finally) ne peut plus réécrire :
    hooks.jsonError(res, 500, 'trop tard');
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
    guard.disarm(); // no-op après coup — ne relève rien
  } finally {
    delete process.env.ARVEXA_DEADLINE_MS;
  }
});

test('armHardDeadline : disarm() AVANT échéance → aucune réponse, signal intact', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60';
  try {
    const res = mockRes();
    const guard = hooks.armHardDeadline(res, 'test');
    guard.disarm();
    await sleep(140);
    assert.equal(res.statusCode, null);
    assert.equal(res.body, null);
    assert.equal(guard.signal.aborted, false);
  } finally {
    delete process.env.ARVEXA_DEADLINE_MS;
  }
});

test('handler : réponse déjà envoyée (client répondu) → le handler ne lève pas', async () => {
  // Simule « le 503 du délai est déjà parti, un traitement tardif arrive » :
  // la garde doit absorber chaque tentative d'écriture sans crash.
  const res = mockRes();
  res.status(503).json({ code: 'DEADLINE_EXCEEDED' });
  await assert.doesNotReject(
    () => progress({ method: 'POST', headers: {}, body: { action: 'getDashboard' } }, res)
  );
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
});
