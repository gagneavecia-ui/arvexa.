// tests/verifier-paiement.test.mjs
// ✅ Audit §11 — sécurité du rescan SasPay (api/verifier-paiement.mjs) :
//    CRON_SECRET en temps constant, grâce « creating » de 60 min,
//    clôture « pending » sans session à 7 jours — jamais de clôture
//    prématurée d'un paiement légitime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeTokenCompare, decideNoSessionAction } from '../api/verifier-paiement.mjs';

test('safeTokenCompare : égalité exacte, différence sûre, pas de crash sur vide', () => {
  assert.equal(safeTokenCompare('Bearer abc123', 'Bearer abc123'), true);
  assert.equal(safeTokenCompare('Bearer abc124', 'Bearer abc123'), false);
  assert.equal(safeTokenCompare('wrong', 'Bearer abc123'), false);
  assert.equal(safeTokenCompare('', ''), true);
  assert.equal(safeTokenCompare(undefined, 'Bearer abc123'), false);
  assert.equal(safeTokenCompare('Bearer abc123', undefined), false);
});

test('decideNoSessionAction : « creating » attend la grâce de 60 minutes', () => {
  assert.equal(decideNoSessionAction('creating', 0), 'wait', 'âge inconnu → on attend (jamais fermer à l’aveugle)');
  assert.equal(decideNoSessionAction('creating', 5 * 60 * 1000), 'wait', '5 min → création en cours');
  assert.equal(decideNoSessionAction('creating', 59 * 60 * 1000), 'wait', '59 min → encore dans la grâce');
  assert.equal(decideNoSessionAction('creating', 60 * 60 * 1000), 'close_creating_stale', '60 min → grâce écoulée');
  assert.equal(decideNoSessionAction('creating', 48 * 60 * 60 * 1000), 'close_creating_stale');
});

test('decideNoSessionAction : « pending » sans session → clôture à 7 jours seulement', () => {
  assert.equal(decideNoSessionAction('pending', 0), 'wait', 'âge inconnu → on attend');
  assert.equal(decideNoSessionAction('pending', 6 * 24 * 60 * 60 * 1000), 'wait');
  assert.equal(decideNoSessionAction('pending', 7 * 24 * 60 * 60 * 1000 + 1), 'close_stale');
});

test('decideNoSessionAction : statut inattendu → comportement « pending » prudent', () => {
  assert.equal(decideNoSessionAction('processing', 1000), 'wait');
});
