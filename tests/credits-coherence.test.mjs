// tests/credits-coherence.test.mjs
// ═══════════════════════════════════════════════════════════════════
// ✅ v10.17 (revue DT) — AUDIT PRÉCIS DE LA COHÉRENCE DES CRÉDITS :
//    api/_credits.js (moteur transactionnel) + activation SasPay
//    (api/_activation.mjs), exécutés sur un Firestore simulé
//    (tests/fakes/fake-firestore.mjs — transactions sérialisées,
//    sémantique Firestore observable, zéro réseau).
//
// Points vérifiés (sans JAMAIS modifier tarifs, quotas ou avantages) :
//   - statuts Premium cohérents (abonnements SANS date de fin inclus) ;
//   - crédits par page (aiCreditsResume/Chat/Exam/Flash) vs crédits
//     historiques (réserve globale héritée aiCredits, secours) ;
//   - remboursements après échec DANS LA MÊME poche que le débit ;
//   - absence de double débit (concurrence : une transaction gagne) ;
//   - activation SasPay : premium:true + subscriptionEndDate posés
//     ENSEMBLE, un seul crédit par paiement, idempotence totale.
// ═══════════════════════════════════════════════════════════════════
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createFakeDb } from './fakes/fake-firestore.mjs';

const require = createRequire(import.meta.url);
const credits = require('../api/_credits.js');
const { COSTS, consumeCredits, addCredits, refundCredits, isPremiumUser } = credits;

const FUTURE = { toDate: () => new Date(Date.now() + 30 * 24 * 3600 * 1000) };
const PAST = { toDate: () => new Date(Date.now() - 1000) };

// ─── Statuts Premium — cohérence inter-pages (exam.js / progress.js / arv.js) ───

test('isPremiumUser : cohérence des statuts, y compris abonnement SANS date de fin', () => {
  // abonnement actif SANS date de fin → premium (compat historique — le
  // champ a pu être perdu avant v8.x ; l'activation SasPay moderne écrit
  // toujours premium:true + subscriptionEndDate ensemble)
  assert.equal(isPremiumUser({ premium: true, subscriptionStatus: 'active' }), true);
  assert.equal(isPremiumUser({ isUnlocked: true }), true);
  assert.equal(isPremiumUser({ hasDeposited: true }), true);
  // date de fin FUTURE → premium quelle que soit la forme du Timestamp
  assert.equal(isPremiumUser({ premium: true, subscriptionEndDate: FUTURE }), true);
  assert.equal(isPremiumUser({ premium: true, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 } }), true);
  // date de fin PASSEE → plus premium, même si le drapeau reste vrai
  assert.equal(isPremiumUser({ premium: true, subscriptionEndDate: PAST }), false);
  // 'pending' (paiement en cours) → JAMAIS premium, avec ou sans drapeau
  assert.equal(isPremiumUser({ premium: true, subscriptionStatus: 'pending' }), false);
  assert.equal(isPremiumUser({ premium: true, subscriptionStatus: 'pending', subscriptionEndDate: FUTURE }), false);
  // 'expired' sans date → jamais premium (reliquat)
  assert.equal(isPremiumUser({ premium: true, subscriptionStatus: 'expired' }), false);
  // rien du tout → non
  assert.equal(isPremiumUser({}), false);
  assert.equal(isPremiumUser(null), false);
});

// ─── Consommation : poches page d'abord, réserve globale héritée en secours ───

test('consumeCredits : la poche PAGE est débitée d\u2019abord, puis la réserve HISTORIQUE en secours', async () => {
  const db = createFakeDb({ 'users/u1': { aiCreditsResume: 3, aiCredits: 4 } });
  // Coût 5 posé explicitement (le moteur fractionne sur les deux poches —
  // scission : personne ne perd un crédit) ; la grille réelle est validée
  // séparément (resume = 1, test « grille des coûts »).
  const r = await consumeCredits(db, 'u1', 5, 'resume');
  assert.equal(r.allowed, true);
  assert.equal(r.mode, 'page');
  assert.equal(r.remainingPage, 0);
  assert.equal(r.remainingGlobal, 2);
  assert.equal(r.remaining, 2);
  const u = db._get('users/u1');
  assert.equal(u.aiCreditsResume, 0, 'page débitée en premier');
  assert.equal(u.aiCredits, 2, 'reliquat pris sur la réserve historique (3+4 couvrent 5)');
  // Jamais de solde négatif
  assert.ok(u.aiCreditsResume >= 0 && u.aiCredits >= 0);
});

test('consumeCredits : page vide → réserve historique seule (crédits historiques préservés)', async () => {
  const db = createFakeDb({ 'users/u2': { aiCreditsResume: 0, aiCredits: 4 } });
  const r = await consumeCredits(db, 'u2', COSTS.exam, 'exam');
  // poche exam vide mais pageField 'exam' + global 4 >= 1 → secours global
  assert.equal(r.allowed, true);
  assert.equal(r.mode, 'credits');
  const u = db._get('users/u2');
  assert.equal(u.aiCredits, 3);
  assert.equal(u.aiCreditsExam, 0, 'la poche exam vide reste à 0');
});

test('consumeCredits : Premium → illimité, AUCUNE mutation des poches', async () => {
  const db = createFakeDb({ 'users/u3': { premium: true, subscriptionEndDate: FUTURE, aiCreditsExam: 9, aiCredits: 7 } });
  const r = await consumeCredits(db, 'u3', COSTS.exam, 'exam');
  assert.deepEqual(r, { allowed: true, mode: 'premium', remaining: null });
  assert.deepEqual(db._get('users/u3'), { premium: true, subscriptionEndDate: FUTURE, aiCreditsExam: 9, aiCredits: 7 },
    'aucun champ modifié pour un Premium');
});

test('consumeCredits : solde insuffisant → NO_CREDITS sans la moindre écriture', async () => {
  const db = createFakeDb({ 'users/u4': { aiCreditsResume: 0, aiCredits: 0 } });
  const r = await consumeCredits(db, 'u4', COSTS.resume, 'resume');
  assert.equal(r.allowed, false);
  assert.equal(r.code, 'NO_CREDITS');
  assert.deepEqual(db._get('users/u4'), { aiCreditsResume: 0, aiCredits: 0 });
});

test('consumeCredits : expiration des crédits → toutes les poches à zéro (aucun débit possible)', async () => {
  const db = createFakeDb({ 'users/u5': { aiCreditsExam: 5, aiCredits: 5, creditsExpiry: PAST } });
  const r = await consumeCredits(db, 'u5', COSTS.exam, 'exam');
  assert.equal(r.allowed, false);
  assert.equal(r.code, 'NO_CREDITS');
  assert.deepEqual(db._get('users/u5'), { aiCreditsExam: 5, aiCredits: 5, creditsExpiry: PAST },
    'les crédits expirés ne sont ni consommés ni purgés');
});

test('consumeCredits : profil inexistant → NO_CREDITS (fail-closed)', async () => {
  const db = createFakeDb({});
  const r = await consumeCredits(db, 'ghost', COSTS.chat, 'chat');
  assert.equal(r.allowed, false);
  assert.equal(r.code, 'NO_CREDITS');
});

// ─── Absence de DOUBLE DÉBIT (concurrence) ───

test('consumeCredits : 1 crédit + 2 consommations PARALLÈLES → une seule passe, solde jamais négatif', async () => {
  const db = createFakeDb({ 'users/u6': { aiCreditsFlash: 1, aiCredits: 0 } });
  const [a, b] = await Promise.all([
    consumeCredits(db, 'u6', COSTS.flash, 'flash').catch((e) => ({ error: e })),
    consumeCredits(db, 'u6', COSTS.flash, 'flash').catch((e) => ({ error: e }))
  ]);
  const allowed = [a, b].filter((r) => r && r.allowed === true);
  assert.equal(allowed.length, 1, 'une seule consommation obtient le crédit');
  const u = db._get('users/u6');
  assert.equal(u.aiCreditsFlash, 0);
  assert.equal(u.aiCredits, 0);
  assert.ok(u.aiCreditsFlash >= 0, 'jamais de solde négatif');
});

test('consumeCredits : double débit impossible sur la réserve globale (planner, coût 5)', async () => {
  const db = createFakeDb({ 'users/u7': { aiCredits: 6 } });
  const [a, b] = await Promise.all([
    consumeCredits(db, 'u7', COSTS.planner, null),
    consumeCredits(db, 'u7', COSTS.planner, null)
  ]);
  const allowed = [a, b].filter((r) => r && r.allowed === true);
  assert.equal(allowed.length, 1, '6 crédits ne paient qu\u2019UN seul plan (coût 5)');
  assert.equal(db._get('users/u7').aiCredits, 1);
});

// ─── Créditement d'un achat SasPay (addCredits) ───

test('addCredits : crédite la poche DÉDIÉE de la page + validité cumulée', async () => {
  const in30 = { toDate: () => new Date(Date.now() + 30 * 24 * 3600 * 1000) };
  const db = createFakeDb({ 'users/u8': { aiCreditsExam: 2, creditsExpiry: in30 } });
  const r = await addCredits(db, 'u8', { credits: 5, validityDays: 30, page: 'exam' });
  const u = db._get('users/u8');
  assert.equal(u.aiCreditsExam, 7, '2 existants + 5 achetés');
  assert.equal(r.credits, 7);
  // validité cumulée : la nouvelle période démarre à la FIN du pack courant
  assert.ok(u.creditsExpiry.getTime() > in30.toDate().getTime() + 29 * 24 * 3600 * 1000,
    'l\u2019acheteur ne perd pas un jour de validité de son pack en cours');
  assert.equal(u.aiCredits, undefined, 'la réserve historique n\u2019est pas touchée');
});

test('addCredits : pack sans page → réserve globale héritée (compat anciens packs)', async () => {
  const db = createFakeDb({ 'users/u9': { aiCredits: 1 } });
  const r = await addCredits(db, 'u9', { credits: 10, validityDays: 15, page: null });
  assert.equal(r.credits, 11);
  const u = db._get('users/u9');
  assert.equal(u.aiCredits, 11);
});

// ─── Remboursement après échec : la MÊME poche que le débit ───

test('refundCredits : remboursé dans la poche PAGE qui a été débitée', async () => {
  const db = createFakeDb({ 'users/u10': { aiCreditsExam: 1, aiCredits: 0 } });
  await consumeCredits(db, 'u10', COSTS.exam, 'exam'); // débit : 1 → 0
  assert.equal(db._get('users/u10').aiCreditsExam, 0);
  await refundCredits(db, 'u10', COSTS.exam, 'exam'); // échec → remboursement
  const u = db._get('users/u10');
  assert.equal(u.aiCreditsExam, 1, 'crédit « exam » restitué dans SA poche');
  assert.equal(u.aiCredits, 0, 'la réserve historique n\u2019est pas gonflée par erreur');
});

test('refundCredits : remboursement global (planner) + zéro = no-op', async () => {
  const db = createFakeDb({ 'users/u11': { aiCredits: 0 } });
  await refundCredits(db, 'u11', COSTS.planner, null);
  assert.equal(db._get('users/u11').aiCredits, COSTS.planner, 'poche globale restituée');
  const before = JSON.stringify(db._get('users/u11'));
  await refundCredits(db, 'u11', 0, null); // zéro → aucune écriture
  assert.equal(JSON.stringify(db._get('users/u11')), before);
});

// ─── Activation SasPay : cohérence abonnement + idempotence ───

test('activation SasPay abonnement : premium:true + subscriptionEndDate posés ENSEMBLE, un seul enregistrement', async () => {
  const { activateCheckout } = await import('../api/_activation.mjs');
  const db = createFakeDb({ 'users/u12': { fullName: 'Élève Test', email: 'test@arvexa.example' } });
  db._set('saspayPendingCheckouts/ARV-777777-subscr01', {
    uid: 'u12', kind: 'subscription', plan: 'monthly', amount: 3000, status: 'pending'
  });
  const pendingRef = db.collection('saspayPendingCheckouts').doc('ARV-777777-subscr01');
  const pending = db._get('saspayPendingCheckouts/ARV-777777-subscr01');

  const r = await activateCheckout(db, pendingRef, pending, 3000, { processedVia: 'webhook' });
  assert.equal(r.activated, true);

  const u = db._get('users/u12');
  assert.equal(u.subscriptionStatus, 'active');
  assert.equal(u.premium, true, 'drapeau premium posé par le SERVEUR');
  assert.equal(u.isUnlocked, true);
  assert.ok(u.subscriptionEndDate, 'date de fin posée EN MÊME TEMPS que le drapeau');
  assert.ok(u.subscriptionEndDate.toMillis() > Date.now(), 'abonnement mensuel → fin future');
  assert.equal(db._get('saspayPendingCheckouts/ARV-777777-subscr01').status, 'processed');

  // Idempotence : une seconde activation du MÊME paiement est refusée
  const r2 = await activateCheckout(db, pendingRef, pending, 3000, { processedVia: 'verifier' });
  assert.equal(r2.activated, false);
  assert.match(r2.reason, /already/);
  const purchases = [...db._store.keys()].filter((k) => k.startsWith('users/u12/purchases/'));
  assert.equal(purchases.length, 1, 'un paiement = un seul enregistrement d\u2019achat');
});

test('grille des coûts : inchangée (aucun tarif modifié sans autorisation du propriétaire)', () => {
  assert.deepEqual(COSTS, { chat: 1, exam: 1, correct: 0, planner: 5, resume: 1, flash: 1 });
});
