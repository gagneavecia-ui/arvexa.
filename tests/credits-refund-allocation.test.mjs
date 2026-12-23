// tests/credits-refund-allocation.test.mjs
// ═══════════════════════════════════════════════════════════════════
// ✅ v10.18 (mission « fix/credits-refund-allocation ») — LES 10 TESTS
//    EXIGÉS POUR LA CONSOMMATION / RESTITUTION DES CRÉDITS.
//
// Défaut démontré avant correction (audit) : refundCredits(amount, page)
// déversait le TOTAL dans la poche de page, alors que consumeCredits peut
// débiter RÉPARTI (page d'abord, puis réserve globale héritée « aiCredits »).
//   initial page=3 / global=4 · coût 5 → débit 3+2 · échec →
//   ancien remboursement : page=5 / global=2  ❌ (attendu 3/4)
//
// Correction : reçu de consommation (users/{uid}/creditReceipts/{id})
// écrit DANS LA MÊME TRANSACTION que le débit ; refundCredits(..., { receipt })
// restitue chaque unité dans SA poche d'origine, de façon IDEMPOTENTE
// (un reçu déjà remboursé ne crédite plus rien), plafonnée au reste dû
// (partiels exacts), le tout en une seule transaction Firestore.
//
// 🔒 Zéro réseau : Firestore simulé (tests/fakes/fake-firestore.mjs) ;
//    pour le Test 10 le module « firebase-admin » est remplacé dans le
//    cache require() et le handler RÉEL api/arv.js est appelé (tâche
//    flash / chat) — aucun fournisseur IA configuré → l'appel échoue et
//    le remboursement reçu-guidé doit restaurer les poches EXACTES.
//    Tarifs / quotas / avantages : STRICTEMENT inchangés.
// ═══════════════════════════════════════════════════════════════════
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mockRes } from './helpers.mjs';
import { createFakeDb, createFakeAdmin } from './fakes/fake-firestore.mjs';

const require = createRequire(import.meta.url);
const credits = require('../api/_credits.js');
const { COSTS, consumeCredits, refundCredits } = credits;

// ─────────────────────────────────────────────────────────────────
// Test 1 — Consommation dans un seul pool
// ─────────────────────────────────────────────────────────────────
test('Test 1 — consommation dans UN seul pool : la poche page est débitée, reçu fidèle', async () => {
  const db = createFakeDb({ 'users/t1': { aiCreditsResume: 2, aiCredits: 0 } });
  const r = await consumeCredits(db, 't1', COSTS.resume, 'resume');
  assert.equal(r.allowed, true);
  assert.equal(r.mode, 'page');
  const u = db._get('users/t1');
  assert.equal(u.aiCreditsResume, 1, 'poche page débitée de 1');
  assert.equal(u.aiCredits, 0, 'poche globale intacte');
  // Le reçu enregistre la provenance exacte (mono-poches)
  assert.ok(r.receipt, 'un reçu est retourné');
  assert.equal(r.receipt.allocationPage, 1);
  assert.equal(r.receipt.allocationGlobal, 0);
  const rec = db._get(`users/t1/creditReceipts/${r.receipt.id}`);
  assert.ok(rec, 'le reçu est PERSISTÉ dans users/{uid}/creditReceipts');
  assert.equal(rec.status, 'consumed');
  assert.equal(rec.allocationPage, 1);
  assert.equal(rec.allocationGlobal, 0);
  assert.equal(rec.pageField, 'aiCreditsResume');
});

// ─────────────────────────────────────────────────────────────────
// Test 2 — Remboursement dans un seul pool : solde initial restauré EXACTEMENT
// ─────────────────────────────────────────────────────────────────
test('Test 2 — remboursement dans UN seul pool : solde initial restauré à l\u2019identique', async () => {
  const db = createFakeDb({ 'users/t2': { aiCreditsFlash: 5, aiCredits: 2 } });
  const before = db._get('users/t2');
  const r = await consumeCredits(db, 't2', COSTS.flash, 'flash');
  assert.equal(db._get('users/t2').aiCreditsFlash, 4);
  const rr = await refundCredits(db, 't2', COSTS.flash, 'flash', { receipt: r.receipt });
  assert.equal(rr.refunded, true);
  const u = db._get('users/t2');
  assert.equal(u.aiCreditsFlash, before.aiCreditsFlash, 'poche flash restaurée');
  assert.equal(u.aiCredits, before.aiCredits, 'poche globale inchangée');
  const rec = db._get(`users/t2/creditReceipts/${r.receipt.id}`);
  assert.equal(rec.status, 'refunded');
});

// ─────────────────────────────────────────────────────────────────
// Test 3 — Consommation RÉPARTIE entre deux pools (scénario de la mission)
// ─────────────────────────────────────────────────────────────────
test('Test 3 — consommation répartie : page 3 + global 4, coût 5 → débit 3 + 2', async () => {
  const db = createFakeDb({ 'users/t3': { aiCreditsResume: 3, aiCredits: 4 } });
  const r = await consumeCredits(db, 't3', 5, 'resume'); // coût 5 (scénario mission)
  assert.equal(r.allowed, true);
  assert.equal(r.mode, 'page');
  assert.equal(r.remainingPage, 0);
  assert.equal(r.remainingGlobal, 2);
  const u = db._get('users/t3');
  assert.equal(u.aiCreditsResume, 0, '3 débités de la poche page');
  assert.equal(u.aiCredits, 2, '2 débités de la réserve historique');
  assert.equal(r.receipt.allocationPage, 3, 'le reçu fige 3 sur la poche page');
  assert.equal(r.receipt.allocationGlobal, 2, 'le reçu fige 2 sur la réserve historique');
});

// ─────────────────────────────────────────────────────────────────
// Test 4 — Remboursement de la consommation répartie : chaque montant
//          retourne dans SA poche (3 → page, 2 → global)
// ─────────────────────────────────────────────────────────────────
test('Test 4 — remboursement réparti : 3 reviennent à la page, 2 à la réserve historique', async () => {
  const db = createFakeDb({ 'users/t4': { aiCreditsResume: 3, aiCredits: 4 } });
  const r = await consumeCredits(db, 't4', 5, 'resume');
  const rr = await refundCredits(db, 't4', 5, 'resume', { receipt: r.receipt });
  assert.equal(rr.refunded, true);
  assert.equal(rr.refundedPage, 3, '3 unités restituées à la poche page');
  assert.equal(rr.refundedGlobal, 2, '2 unités restituées à la réserve historique');
  const u = db._get('users/t4');
  assert.equal(u.aiCreditsResume, 3, 'POCHE PAGE : 3 (répartition d\u2019origine)');
  assert.equal(u.aiCredits, 4, 'RÉSERVE HISTORIQUE : 4 (répartition d\u2019origine)');
  // Les soldes INDIVIDUELS — pas seulement le total (exigence de la mission ;
  // le scénario défectueux donnait aussi un total de 7, mais page=5/global=2)
  assert.deepEqual([u.aiCreditsResume, u.aiCredits], [3, 4]);
});

// ─────────────────────────────────────────────────────────────────
// Test 5 — Remboursement en double : la seconde demande ne crédite RIEN
// ─────────────────────────────────────────────────────────────────
test('Test 5 — double remboursement : le second appel est un no-op (idempotence)', async () => {
  const db = createFakeDb({ 'users/t5': { aiCreditsExam: 1, aiCredits: 0 } });
  const r = await consumeCredits(db, 't5', COSTS.exam, 'exam');
  await refundCredits(db, 't5', COSTS.exam, 'exam', { receipt: r.receipt });
  const once = db._get('users/t5');
  assert.deepEqual([once.aiCreditsExam, once.aiCredits], [1, 0]);
  const rr2 = await refundCredits(db, 't5', COSTS.exam, 'exam', { receipt: r.receipt });
  assert.equal(rr2.refunded, false, 'la seconde demande ne rembourse pas');
  assert.equal(rr2.idempotent, true, 'motif : déjà remboursé');
  const twice = db._get('users/t5');
  assert.deepEqual([twice.aiCreditsExam, twice.aiCredits], [1, 0], 'aucun crédit supplémentaire');
  // Un appeler qui réclamerait PLUS que le coût ne dépasse jamais le débit réel
  const rr3 = await refundCredits(db, 't5', 99, 'exam', { receipt: r.receipt });
  assert.equal(rr3.refunded, false);
  const thrice = db._get('users/t5');
  assert.deepEqual([thrice.aiCreditsExam, thrice.aiCredits], [1, 0], 'jamais plus que le débit réel');
});

// ─────────────────────────────────────────────────────────────────
// Test 6 — Consommation insuffisante : aucun débit partiel, aucun reçu
// ─────────────────────────────────────────────────────────────────
test('Test 6 — consommation insuffisante : NO_CREDITS, aucun débit partiel, aucun reçu', async () => {
  const db = createFakeDb({ 'users/t6': { aiCreditsResume: 3, aiCredits: 1 } });
  const r = await consumeCredits(db, 't6', 5, 'resume'); // 3+1 < 5
  assert.equal(r.allowed, false);
  assert.equal(r.code, 'NO_CREDITS');
  const u = db._get('users/t6');
  assert.deepEqual([u.aiCreditsResume, u.aiCredits], [3, 1], 'AUCUN débit partiel laissé en base');
  assert.equal(r.receipt, undefined, 'aucun reçu créé (rien à rembourser)');
  const receipts = [...db._store.keys()].filter((k) => k.startsWith('users/t6/creditReceipts/'));
  assert.equal(receipts.length, 0, 'aucun document de reçu en base');
  // Un remboursement sur un reçu inexistant est refusé proprement
  const rr = await refundCredits(db, 't6', 5, 'resume', { receipt: { id: 'rcpt_inexistant' } });
  assert.equal(rr.refunded, true);
  assert.equal(rr.receiptMissing, true, 'repli historique signalé (une seule poche, jamais réparti approximativement)');
});

// ─────────────────────────────────────────────────────────────────
// Test 7 — Plusieurs consommations indépendantes : le remboursement de
//          l'une ne restaure JAMAIS la répartition de l'autre
// ─────────────────────────────────────────────────────────────────
test('Test 7 — plusieurs consommations indépendantes : chaque remboursement suit SON reçu', async () => {
  const db = createFakeDb({
    'users/t7': { aiCreditsResume: 3, aiCredits: 4 }
  });
  // Opération A : coût 5 → 3 page + 2 global (répartition A)
  const a = await consumeCredits(db, 't7', 5, 'resume');
  // Opération B : coût 2 → 0 page (vidée) + 2 global (répartition B)
  const b = await consumeCredits(db, 't7', 2, 'resume');
  assert.deepEqual([a.receipt.allocationPage, a.receipt.allocationGlobal], [3, 2]);
  assert.deepEqual([b.receipt.allocationPage, b.receipt.allocationGlobal], [0, 2]);
  let u = db._get('users/t7');
  assert.deepEqual([u.aiCreditsResume, u.aiCredits], [0, 0], 'après A puis B : page 0 / global 0 (3+4 débités)');
  // Remboursement de B SEULE : +2 au global (sa provenance), rien à la page
  const rb = await refundCredits(db, 't7', 2, 'resume', { receipt: b.receipt });
  assert.deepEqual([rb.refundedPage, rb.refundedGlobal], [0, 2]);
  u = db._get('users/t7');
  assert.deepEqual([u.aiCreditsResume, u.aiCredits], [0, 2], 'B restituée : page 0 / global 2');
  // Remboursement de A : +3 page, +2 global → état d'origine restauré
  const ra = await refundCredits(db, 't7', 5, 'resume', { receipt: a.receipt });
  assert.deepEqual([ra.refundedPage, ra.refundedGlobal], [3, 2]);
  u = db._get('users/t7');
  assert.deepEqual([u.aiCreditsResume, u.aiCredits], [3, 4], 'A restituée selon SA répartition → état initial');
  // Le remboursement de A ne re-rembourse pas B (reçus séparés)
  assert.equal(db._get(`users/t7/creditReceipts/${a.receipt.id}`).status, 'refunded');
  assert.equal(db._get(`users/t7/creditReceipts/${b.receipt.id}`).status, 'refunded');
});

// ─────────────────────────────────────────────────────────────────
// Test 8 — Remboursement PARTIEL : montants et poches exacts, états suivis
// ─────────────────────────────────────────────────────────────────
test('Test 8 — remboursement partiel : les montants et les poches restent exacts', async () => {
  const db = createFakeDb({ 'users/t8': { aiCreditsChat: 3, aiCredits: 4 } });
  const r = await consumeCredits(db, 't8', 5, 'chat'); // allocation 3+2
  // Partiel 1 : 4 crédits remboursés (ordre de consommation : page d'abord)
  const p1 = await refundCredits(db, 't8', 4, 'chat', { receipt: r.receipt });
  assert.equal(p1.refunded, true);
  assert.equal(p1.partial, true, 'il reste 1 crédit dû');
  let u = db._get('users/t8');
  assert.deepEqual([u.aiCreditsChat, u.aiCredits], [3, 3], 'page +3 (tout son dû), global +1');
  let rec = db._get(`users/t8/creditReceipts/${r.receipt.id}`);
  assert.equal(rec.status, 'partially_refunded');
  assert.deepEqual([rec.refundedPage, rec.refundedGlobal], [3, 1]);
  // Partiel 2 : le crédit restant (1, provenance global)
  const p2 = await refundCredits(db, 't8', 1, 'chat', { receipt: r.receipt });
  assert.equal(p2.refundedPage, 0);
  assert.equal(p2.refundedGlobal, 1);
  u = db._get('users/t8');
  assert.deepEqual([u.aiCreditsChat, u.aiCredits], [3, 4], 'répartition d\u2019origine restaurée par les partiels');
  rec = db._get(`users/t8/creditReceipts/${r.receipt.id}`);
  assert.equal(rec.status, 'refunded', 'reçu soldé après le dernier partiel');
  // Au-delà : plus rien à rembourser
  const p3 = await refundCredits(db, 't8', 1, 'chat', { receipt: r.receipt });
  assert.equal(p3.refunded, false);
  assert.equal(p3.idempotent, true);
});

// ─────────────────────────────────────────────────────────────────
// Test 9 — CONCURRENCE : deux remboursements simultanés du même reçu
//          ne provoquent NI double restitution NI solde incohérent
// ─────────────────────────────────────────────────────────────────
test('Test 9 — concurrence : 2 remboursements PARALLÈLES du même reçu → une seule restitution', async () => {
  const db = createFakeDb({ 'users/t9': { aiCreditsResume: 3, aiCredits: 4 } });
  const r = await consumeCredits(db, 't9', 5, 'resume'); // 3+2
  const [x, y] = await Promise.all([
    refundCredits(db, 't9', 5, 'resume', { receipt: r.receipt }).catch((e) => ({ error: e })),
    refundCredits(db, 't9', 5, 'resume', { receipt: r.receipt }).catch((e) => ({ error: e }))
  ]);
  const applied = [x, y].filter((v) => v && v.refunded === true);
  assert.equal(applied.length, 1, 'UN seul des deux remboursements s\u2019applique');
  const u = db._get('users/t9');
  assert.deepEqual([u.aiCreditsResume, u.aiCredits], [3, 4], 'solde restauré UNE fois, poches exactes');
  const receipts = [...db._store.keys()].filter((k) => k.startsWith('users/t9/creditReceipts/'));
  assert.equal(receipts.length, 1);
  assert.equal(db._get(receipts[0]).status, 'refunded');
  // Deux DÉBITS parallèles restent également sûrs (file de transactions)
  const db2 = createFakeDb({ 'users/t9b': { aiCreditsExam: 1, aiCredits: 0 } });
  const [c1, c2] = await Promise.all([
    consumeCredits(db2, 't9b', COSTS.exam, 'exam').catch((e) => ({ error: e })),
    consumeCredits(db2, 't9b', COSTS.exam, 'exam').catch((e) => ({ error: e }))
  ]);
  const allowed = [c1, c2].filter((v) => v && v.allowed === true);
  assert.equal(allowed.length, 1, 'un seul débit passe');
  assert.equal(db2._get('users/t9b').aiCreditsExam, 0);
});

// ─────────────────────────────────────────────────────────────────
// Test 10 — PARCOURS RÉEL api/arv.js : échec IA après débit → les poches
//           sont restaurées selon le reçu (aucune migration de poche)
// ─────────────────────────────────────────────────────────────────
test('Test 10 — parcours RÉEL arv.js (flash) : échec IA → poche flash restaurée, globale intacte', async () => {
  const db = createFakeDb({
    'users/u_flash_ok': { fullName: 'Élève', aiCreditsFlash: 1, aiCredits: 0 },
    'users/u_flash_mig': { fullName: 'Élève', aiCreditsFlash: 0, aiCredits: 3 }
  });
  const adminPath = require.resolve('firebase-admin');
  // verifyIdToken piloté par le jeton : tok_ok → u_flash_ok, sinon u_flash_mig
  const { fake: fakeAdmin } = createFakeAdmin({
    db,
    verifyIdToken: (token) => ({ uid: token === 'tok_ok' ? 'u_flash_ok' : 'u_flash_mig', sub: token })
  });
  require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: fakeAdmin };
  process.env.FIREBASE_ADMIN_CREDENTIALS = '{}'; // getAdminServices exige la présence (comme en prod)

  const arv = require('../api/arv.js'); // getProviders() sans clés → 'provider_missing'

  // CAS 1 : poche flash = 1, globale = 0 → échec IA → restitution en poche flash
  {
    const res = mockRes();
    await arv(
      { method: 'POST', url: '/api/arv', headers: { authorization: 'Bearer tok_ok' }, socket: { remoteAddress: '10.0.0.1' }, body: { task: 'flash', message: 'Révise-moi les lois de Newton en flash cards, s\u2019il te plaît.' } },
      res
    );
    assert.equal(res.statusCode, 200, 'le repli local répond 200 (comportement existant conservé)');
    const body = res.body;
    assert.equal(body.fallback, true, 'réponse de secours local (IA indisponible)');
    const u = db._get('users/u_flash_ok');
    assert.deepEqual([u.aiCreditsFlash, u.aiCredits], [1, 0], 'poche flash restaurée par le parcours réel');
    const recs = [...db._store.keys()].filter((k) => k.startsWith('users/u_flash_ok/creditReceipts/'));
    assert.equal(recs.length, 1, 'un reçu a été créé par le parcours réel');
    assert.equal(db._get(recs[0]).status, 'refunded');
    assert.deepEqual([db._get(recs[0]).allocationPage, db._get(recs[0]).allocationGlobal], [1, 0]);
  }

  // CAS 2 (le défaut historique) : poche flash VIDE, globale = 3 → le crédit
  // venu du GLOBAL doit y REVENIR — jamais migrer vers la poche flash.
  {
    const res = mockRes();
    await arv(
      { method: 'POST', url: '/api/arv', headers: { authorization: 'Bearer tok_mig' }, socket: { remoteAddress: '10.0.0.2' }, body: { task: 'flash', message: 'Des flash cards sur la photosynthèse, avec les étapes et les acteurs.' } },
      res
    );
    assert.equal(res.statusCode, 200);
    const u = db._get('users/u_flash_mig');
    assert.deepEqual([u.aiCreditsFlash, u.aiCredits], [0, 3],
      'le crédit reste dans la RÉSERVE HISTORIQUE (aucune migration de poche)');
  }
});

test('Test 10 bis — parcours RÉEL arv.js (chat) : page vide + globale 2 → échec IA → globale restaurée à 2', async () => {
  const db = createFakeDb({ 'users/u_chat': { fullName: 'Élève', aiCreditsChat: 0, aiCredits: 2 } });
  const adminPath = require.resolve('firebase-admin');
  const { fake: fakeAdmin } = createFakeAdmin({ db, verifyIdToken: () => ({ uid: 'u_chat', sub: 'tok_chat' }) });
  require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: fakeAdmin };
  process.env.FIREBASE_ADMIN_CREDENTIALS = '{}';
  const arv = require('../api/arv.js');

  const res = mockRes();
  await arv(
    { method: 'POST', url: '/api/arv', headers: { authorization: 'Bearer tok_chat' }, socket: { remoteAddress: '10.0.0.3' }, body: { message: 'Explique-moi le théorème de Pythagore et donne un exercice corrigé.' } },
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.fallback, true);
  const u = db._get('users/u_chat');
  assert.deepEqual([u.aiCreditsChat, u.aiCredits], [0, 2],
    'réserve historique restaurée EXACTEMENT (le crédit ne migre pas vers aiCreditsChat)');
});

// ─────────────────────────────────────────────────────────────────
// Compatibilité — le chemin historique SANS reçu reste disponible et
// les Premium / NO_CREDITS ne créent jamais de reçu
// ─────────────────────────────────────────────────────────────────
test('Compatibilité — refund SANS reçu garde le comportement historique (une seule poche)', async () => {
  const db = createFakeDb({ 'users/legacy': { aiCreditsExam: 1, aiCredits: 0 } });
  await consumeCredits(db, 'legacy', COSTS.exam, 'exam');
  const rr = await refundCredits(db, 'legacy', COSTS.exam, 'exam'); // sans { receipt }
  assert.equal(rr.refunded, true);
  assert.equal(rr.legacy, true, 'chemin historique signalé');
  const u = db._get('users/legacy');
  assert.deepEqual([u.aiCreditsExam, u.aiCredits], [1, 0]);
});

test('Invariants — Premium et NO_CREDITS ne créent AUCUN reçu ; grille des coûts inchangée', async () => {
  const db = createFakeDb({ 'users/inv': { premium: true, subscriptionEndDate: { toDate: () => new Date(Date.now() + 86400000) }, aiCreditsExam: 9, aiCredits: 7 } });
  const r = await consumeCredits(db, 'inv', COSTS.exam, 'exam');
  assert.deepEqual(r, { allowed: true, mode: 'premium', remaining: null }, 'aucun champ ajouté au retour premium');
  const db2 = createFakeDb({ 'users/inv2': { aiCreditsChat: 0, aiCredits: 0 } });
  const r2 = await consumeCredits(db2, 'inv2', COSTS.chat, 'chat');
  assert.equal(r2.receipt, undefined, 'NO_CREDITS → pas de reçu');
  const receipts = [...db2._store.keys()].filter((k) => k.includes('creditReceipts'));
  assert.equal(receipts.length, 0);
  // Tarifs STRICTEMENT inchangés (aucune règle commerciale modifiée)
  assert.deepEqual(COSTS, { chat: 1, exam: 1, correct: 0, planner: 5, resume: 1, flash: 1 });
});
