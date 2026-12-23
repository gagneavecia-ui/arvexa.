// tests/credits.test.mjs
// ✅ Audit §11 — moteur de crédits par page (api/_credits.js) :
//    poches séparées (résumé / chat / exam / flash), réserve globale héritée
//    consommée EN SECOURS, expiration commune — la logique commerciale est
//    inchangée (débit exactement une fois, pas de modification client).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const credits = require('../api/_credits.js');

test('grille des coûts : inchangée (1 requête = processus complet)', () => {
  assert.deepEqual(credits.COSTS, {
    chat: 1, exam: 1, correct: 0, planner: 5, resume: 1, flash: 1
  });
});

test('isPremiumUser : premium avec date future / sans date / expiré', () => {
  // Le champ subscriptionEndDate est un Timestamp Firestore (toDate()/seconds).
  // ✅ v10.16 — sémantique ALIGNÉE sur api/progress.js : 'pending' → jamais
  // premium ; 'expired' sans date de fin → jamais premium (l'activation
  // SasPay écrit premium:true + subscriptionEndDate ensemble, donc un
  // premium légitime a toujours sa date — les reliquats sans date + statut
  // expiré ne doivent pas ouvrir l'illimité).
  const future = { toDate: () => new Date(Date.now() + 10 * 24 * 3600 * 1000) };
  const past = { toDate: () => new Date(Date.now() - 10 * 24 * 3600 * 1000) };
  const futureSec = { seconds: Math.floor(Date.now() / 1000) + 10 * 86400 };
  assert.equal(credits.isPremiumUser({ premium: true, subscriptionEndDate: future }), true);
  assert.equal(credits.isPremiumUser({ premium: true, subscriptionEndDate: futureSec }), true);
  assert.equal(credits.isPremiumUser({ premium: true }), true, 'actif sans date = premium (compat historique)');
  assert.equal(credits.isPremiumUser({ premium: true, subscriptionStatus: 'active' }), true);
  assert.equal(credits.isPremiumUser({ premium: true, subscriptionEndDate: past }), false);
  assert.equal(credits.isPremiumUser({ premium: true, subscriptionStatus: 'expired' }), false);
  assert.equal(credits.isPremiumUser({ premium: true, subscriptionStatus: 'pending' }), false);
  assert.equal(credits.isPremiumUser({ premium: false }), false);
  assert.equal(credits.isPremiumUser({}), false);
  assert.equal(credits.isPremiumUser(null), false);
});

test('readCreditsBalance : poche page + réserve globale héritée en secours', () => {
  const data = {
    aiCreditsResume: 2,
    aiCredits: 4,
    creditsExpiry: new Date(Date.now() + 5 * 24 * 3600 * 1000)
  };
  const bal = credits.readCreditsBalance(data, 'resume');
  assert.equal(bal.pageCredits, 2);
  assert.equal(bal.globalCredits, 4);
  assert.equal(bal.credits, 6, 'le total vu par la page = page + global');
  assert.equal(bal.active, true);
});

test('readCreditsBalance : l’expiration touche TOUTES les poches', () => {
  const data = { aiCreditsResume: 2, aiCredits: 4, creditsExpiry: new Date(Date.now() - 1000) };
  const bal = credits.readCreditsBalance(data, 'resume');
  assert.equal(bal.pageCredits, 0);
  assert.equal(bal.globalCredits, 0);
  assert.equal(bal.credits, 0);
  assert.equal(bal.active, false);
});

test('readCreditsBalance : page sans réserve dédiée → solde global seul', () => {
  const data = { aiCredits: 7 };
  const bal = credits.readCreditsBalance(data, null);
  assert.equal(bal.credits, 7);
  assert.equal(bal.pageCredits, 0);
});

test('readCreditsBalance : aucun solde négatif possible', () => {
  const bal = credits.readCreditsBalance({ aiCreditsResume: -50, aiCredits: -10 }, 'resume');
  assert.equal(bal.pageCredits, 0);
  assert.equal(bal.globalCredits, 0);
  assert.equal(bal.credits, 0);
});
