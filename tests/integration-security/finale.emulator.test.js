/* ═══════════════════════════════════════════════════════════════════
   tests/integration-security/finale.emulator.test.js — MISSION FINALE
   ═══════════════════════════════════════════════════════════════════
   Correction N°1 : refundCredits() — montant demandé EXACTEMENT égal au
   débit prouvé (refus < ou >, codes explicites, soldes intacts).
   Correction N°2 : compensateOcrPipeline() — machine à états récupérable
   pending/compensating/compensated/failed avec pannes réellement
   injectées aux points d'interruption (patch du module _credits au moment
   de l'appel / transaction Firestore rejetée une fois) — JAMAIS de
   modification manuelle de journaux pour faire passer les assertions.
   Fonctions et transactions RÉELLES sur le VRAI Firestore Emulator.
   ═══════════════════════════════════════════════════════════════════ */
'use strict';
if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : FIRESTORE_EMULATOR_HOST absent — cette suite ne tourne QUE sur l\'émulateur.');
  process.exit(1);
}
const admin = require('firebase-admin');
const PROJECT_ID = 'arvexa-finale-test';
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_ADMIN_CREDENTIALS)), projectId: PROJECT_ID });
const db = admin.firestore();

const credits = require('../../api/_credits.js');
const ocr = require('../../api/_ocr_pipeline.js');

let passed = 0, failed = 0;
function check(label, cond, extra) {
  if (cond) { passed++; console.log('  ✅ ' + label); }
  else { failed++; console.log('  ❌ ' + label + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); }
}
async function freshUid(tag) {
  const uid = 'fin-' + tag + '-' + Math.random().toString(36).slice(2, 8);
  await db.collection('users').doc(uid).set({
    createdAt: new Date(), firstName: tag,
    aiCreditsResume: 5, aiCreditsExam: 5, aiCreditsChat: 5, aiCreditsFlash: 5, aiCredits: 3
  });
  return uid;
}
async function balances(uid) {
  const snap = await db.collection('users').doc(uid).get();
  const d = snap.data() || {};
  return { resume: d.aiCreditsResume || 0, exam: d.aiCreditsExam || 0, chat: d.aiCreditsChat || 0, flash: d.aiCreditsFlash || 0, global: d.aiCredits || 0 };
}
const NEWPID = () => 'fin-' + Math.random().toString(36).slice(2, 12);
async function pipeDoc(pid) {
  const snap = await db.collection('ocr_pipelines').doc(pid).get();
  return snap.exists ? snap.data() : null;
}
async function ledger(uid, id) {
  const snap = await db.collection('users').doc(uid).collection('credit_ledger').doc(id).get();
  return snap.exists ? snap.data() : null;
}
/* Wrapper db pour injecter une VRAIE erreur Firestore (transaction rejetée) */
function wrapDbWithTxFailure(realDb, failRef) {
  return {
    collection: (name) => realDb.collection(name),
    runTransaction: (fn, ...rest) => {
      if (failRef.flag) { failRef.flag = false; return Promise.reject(new Error('SIMULATED_FIRESTORE_ERROR')); }
      return realDb.runTransaction(fn, ...rest);
    }
  };
}

(async () => {
  console.log('MISSION FINALE — montant exact + compensation récupérable (Firestore EMULATOR réel)');
  const hub = await (await fetch('http://127.0.0.1:4405/emulators')).json();
  check('hub émulateur répond (127.0.0.1:4405, Firestore actif)', Boolean(hub && hub.firestore));

  /* ══════════ A. TESTS FINANCIERS — montant EXACT exigé ══════════ */
  console.log('A. Financiers — refundCredits exige le montant EXACT du débit prouvé');

  const uidA = await freshUid('amt');
  const cA = await credits.consumeCredits(db, uidA, 3, 'resume', { reqId: 'fin-amt', reason: 'test' });
  let b0 = await balances(uidA);
  check('A0 : débit de 3 confirmé (resume 5 → 2) et journalisé', cA.allowed === true && b0.resume === 2 && b0.global === 3, b0);

  let r = await credits.refundCredits(db, uidA, 1, 'resume', { reqId: 'fin-amt' });
  let b1 = await balances(uidA);
  check('A1 : débit de 3, remboursement demandé de 1 → REFUS (AMOUNT_BELOW_DEBIT), soldes inchangés', r.refused === true && r.code === 'AMOUNT_BELOW_DEBIT' && b1.resume === 2 && b1.global === 3, { r: r, b: b1 });

  r = await credits.refundCredits(db, uidA, 4, 'resume', { reqId: 'fin-amt' });
  b1 = await balances(uidA);
  check('A2 : débit de 3, remboursement demandé de 4 → REFUS (AMOUNT_EXCEEDS_DEBIT), soldes inchangés', r.refused === true && r.code === 'AMOUNT_EXCEEDS_DEBIT' && b1.resume === 2 && b1.global === 3, { r: r, b: b1 });

  r = await credits.refundCredits(db, uidA, 3, 'resume', { reqId: 'fin-amt' });
  b1 = await balances(uidA);
  check('A3 : débit de 3, remboursement demandé de 3 → SUCCÈS (soldes restaurés à l\'identique)', r.refused !== true && r.refunded === 3 && b1.resume === 5 && b1.global === 3, { r: r, b: b1 });
  const jr = await ledger(uidA, 'refund:fin-amt');
  check('A3 : journal du remboursement écrit (refund:fin-amt, amount 3)', Boolean(jr) && jr.amount === 3 && jr.proof === 'consume:fin-amt', jr);

  const uidB = await freshUid('sim');
  await credits.consumeCredits(db, uidB, 3, 'resume', { reqId: 'fin-sim', reason: 'test' });
  b0 = await balances(uidB);
  const [s1, s2] = await Promise.all([
    credits.refundCredits(db, uidB, 3, 'resume', { reqId: 'fin-sim' }),
    credits.refundCredits(db, uidB, 3, 'resume', { reqId: 'fin-sim' })
  ]);
  b1 = await balances(uidB);
  const effective = [s1, s2].filter((x) => x.refunded === 3).length;
  check('A4 : deux remboursements SIMULTANÉS → une seule restitution (resume 2 → 5, jamais 8)', b0.resume === 2 && effective === 1 && b1.resume === 5 && b1.global === 3, { b0: b0, rs: [s1, s2], b: b1 });

  const uidC = await freshUid('nop');
  await credits.consumeCredits(db, uidC, 3, 'resume', { reqId: 'fin-nop', reason: 'test' });
  b0 = await balances(uidC);
  r = await credits.refundCredits(db, uidC, 3, 'resume', { reqId: 'fin-nop-inconnu' });
  b1 = await balances(uidC);
  check('A5 : ABSENCE de journal de débit (reqId inconnu) → REFUS (NO_PROOF_OF_DEBIT), soldes inchangés', r.refused === true && r.code === 'NO_PROOF_OF_DEBIT' && b1.resume === b0.resume && b1.global === b0.global, { r: r, b: b1 });

  const uidD = await freshUid('pock');
  await credits.consumeCredits(db, uidD, 3, 'exam', { reqId: 'fin-pock', reason: 'test' });
  b0 = await balances(uidD);
  r = await credits.refundCredits(db, uidD, 3, 'resume', { reqId: 'fin-pock' });
  b1 = await balances(uidD);
  check('A6 : MAUVAISE POCHE (débit exam, demande resume, montant exact) → REFUS (WRONG_POCKET), exam ET resume inchangés', r.refused === true && r.code === 'WRONG_POCKET' && b1.exam === 2 && b1.resume === 5 && b1.global === 3, { r: r, b: b1 });

  /* ══════════ B. TESTS DE COMPENSATION OCR — machine à états récupérable ══════════ */
  console.log('B. Compensation OCR — pannes réellement injectées aux points d\'interruption');

  /* K1 : compensation normale */
  const uidK = await freshUid('k1');
  const P1 = NEWPID();
  await ocr.reserveWithDebit(db, uidK, P1, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK, P1, 'done');
  b0 = await balances(uidK);
  const k1 = await ocr.compensateOcrPipeline(db, uidK, P1);
  b1 = await balances(uidK);
  const p1 = await pipeDoc(P1);
  const jr1 = await ledger(uidK, 'refund:ocr-comp:' + P1);
  check('K1 : compensation normale → succès, +1 une fois, state compensated, journal refund présent', k1.ok && k1.compensated && k1.confirmed === true && b1.resume - b0.resume === 1 && p1.compensation && p1.compensation.state === 'compensated' && Boolean(jr1), { k: k1, b0: b0, b: b1, p: p1.compensation, j: Boolean(jr1) });

  /* K2 : deux appels SIMULTANÉS → une seule restitution */
  const uidK2 = await freshUid('k2');
  const P2 = NEWPID();
  await ocr.reserveWithDebit(db, uidK2, P2, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK2, P2, 'done');
  b0 = await balances(uidK2);
  const [w1, w2] = await Promise.all([
    ocr.compensateOcrPipeline(db, uidK2, P2),
    ocr.compensateOcrPipeline(db, uidK2, P2)
  ]);
  b1 = await balances(uidK2);
  check('K2 : deux compensations SIMULTANÉS → UNE SEULE restitution (total +1, jamais +2)', b1.resume - b0.resume === 1 && w1.ok && w2.ok, { b0: b0, b: b1, w: [w1, w2] });

  /* K3 : deux appels SUCCESSIFS → une seule restitution, idempotence conservée */
  const uidK3 = await freshUid('k3');
  const P3 = NEWPID();
  await ocr.reserveWithDebit(db, uidK3, P3, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK3, P3, 'done');
  b0 = await balances(uidK3);
  const q1 = await ocr.compensateOcrPipeline(db, uidK3, P3);
  const q2 = await ocr.compensateOcrPipeline(db, uidK3, P3);
  b1 = await balances(uidK3);
  check('K3 : deux compensations SUCCESSIVES → une seule restitution et alreadyCompensated', b1.resume - b0.resume === 1 && q1.ok && q1.compensated && q2.ok && q2.compensated === false && q2.alreadyCompensated === true, { b: b1, q: [q1, q2] });

  /* K4 : PANNE réelle après VERROU mais AVANT remboursement → reprise réussie */
  const uidK4 = await freshUid('k4');
  const P4 = NEWPID();
  await ocr.reserveWithDebit(db, uidK4, P4, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK4, P4, 'done');
  b0 = await balances(uidK4);
  const origRefund = credits.refundCredits;
  credits.refundCredits = async () => { throw new Error('SIMULATED_CRASH_AFTER_LOCK'); }; /* panne au point d'interruption réel : entre verrou et remboursement */
  let k4a = null;
  try {
    k4a = await ocr.compensateOcrPipeline(db, uidK4, P4);
  } finally {
    credits.refundCredits = origRefund; /* le processus « redémarre » */
  }
  const bCrash = await balances(uidK4);
  const pCrash = await pipeDoc(P4);
  const k4b = await ocr.compensateOcrPipeline(db, uidK4, P4); /* reprise */
  b1 = await balances(uidK4);
  const pFinal4 = await pipeDoc(P4);
  check('K4 : panne après verrou AVANT remboursement → erreur explicite (ok:false), AUCUN crédit restitué, état récupérable', k4a && k4a.ok === false && k4a.code === 'COMPENSATION_REFUND_ERROR' && bCrash.resume === b0.resume && pCrash.compensation && (pCrash.compensation.state === 'failed' || pCrash.compensation.state === 'compensating'), { k: k4a, b: bCrash, p: pCrash.compensation });
  check('K4 : reprise après panne → compensation RÉUSSIE, total +1 UNE FOIS, state compensated', k4b.ok && k4b.compensated && k4b.resuming === true && b1.resume - b0.resume === 1 && pFinal4.compensation.state === 'compensated', { k: k4b, b0: b0, b: b1, p: pFinal4.compensation });

  /* K5 : PANNE réelle APRÈS remboursement mais AVANT confirmation finale → reprise SANS double */
  const uidK5 = await freshUid('k5');
  const P5 = NEWPID();
  await ocr.reserveWithDebit(db, uidK5, P5, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK5, P5, 'done');
  b0 = await balances(uidK5);
  credits.refundCredits = async (...args) => { const rr = await origRefund(...args); throw new Error('SIMULATED_CRASH_AFTER_REFUND'); }; /* le remboursement RÉEL commite puis le processus meurt */
  let k5a = null;
  try {
    k5a = await ocr.compensateOcrPipeline(db, uidK5, P5);
  } finally {
    credits.refundCredits = origRefund;
  }
  const bMid5 = await balances(uidK5); /* le remboursement EST déjà effectif ici */
  const k5b = await ocr.compensateOcrPipeline(db, uidK5, P5); /* reprise */
  b1 = await balances(uidK5);
  const pFinal5 = await pipeDoc(P5);
  const jr5 = await ledger(uidK5, 'refund:ocr-comp:' + P5);
  check('K5 : panne après remboursement avant confirmation → PAS de faux succès (ok:false) alors que les crédits SONT restitués', k5a && k5a.ok === false && bMid5.resume - b0.resume === 1, { k: k5a, b0: b0, b: bMid5 });
  check('K5 : reprise → journal refund reconnu (recoveredFromJournal), UNE SEULE restitution au total, state compensated', k5b.ok && k5b.compensated && k5b.recoveredFromJournal === true && b1.resume === bMid5.resume && pFinal5.compensation.state === 'compensated' && Boolean(jr5), { k: k5b, b: b1, p: pFinal5.compensation, j: Boolean(jr5) });

  /* K6 : journal de débit ABSENT (pipeline premium) → aucun crédit créé */
  const uidK6 = await freshUid('k6');
  await db.collection('users').doc(uidK6).set({ premium: true, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 } }, { merge: true });
  const P6 = NEWPID();
  await ocr.reserveWithDebit(db, uidK6, P6, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK6, P6, 'done');
  b0 = await balances(uidK6);
  const k6 = await ocr.compensateOcrPipeline(db, uidK6, P6);
  b1 = await balances(uidK6);
  const p6 = await pipeDoc(P6);
  const anom6 = await ledger(uidK6, 'ocr-anomaly:' + P6);
  check('K6 : journal de débit ABSENT → NO_PROOF_OF_DEBIT, AUCUN crédit créé, state failed + anomalie journalisée', k6.ok === false && k6.code === 'NO_PROOF_OF_DEBIT' && b1.resume === b0.resume && b1.global === b0.global && p6.compensation && p6.compensation.state === 'failed' && Boolean(anom6), { k: k6, b: b1, p: p6.compensation, a: Boolean(anom6) });

  /* K7 : mauvais UID → refus */
  const uidK7 = await freshUid('k7');
  const uidK7b = await freshUid('k7b');
  const P7 = NEWPID();
  await ocr.reserveWithDebit(db, uidK7, P7, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK7, P7, 'done');
  b0 = await balances(uidK7);
  const k7 = await ocr.compensateOcrPipeline(db, uidK7b, P7);
  b1 = await balances(uidK7);
  const p7 = await pipeDoc(P7);
  check('K7 : MAUVAIS UID → PIPELINE_OWNERSHIP, aucun état ni solde modifié', k7.ok === false && k7.code === 'PIPELINE_OWNERSHIP' && b1.resume === b0.resume && (!p7.compensation || !p7.compensation.state || p7.compensation.state === 'pending' || p7.compensation.state === undefined), { k: k7, b: b1, p: p7.compensation });

  /* K8 : pipeline NON ÉLIGIBLE (abandoned) → refus */
  const uidK8 = await freshUid('k8');
  const P8 = NEWPID();
  await ocr.reserveWithDebit(db, uidK8, P8, { cost: 1, page: 'resume', partsExpected: 2 });
  await ocr.markOcrPipeline(db, uidK8, P8, { failed: false });
  await ocr.finishOcrPipeline(db, uidK8, P8, 'abandoned'); /* partsDone=1 → abandoned (service rendu) */
  b0 = await balances(uidK8);
  const k8 = await ocr.compensateOcrPipeline(db, uidK8, P8);
  b1 = await balances(uidK8);
  check('K8 : pipeline NON ÉLIGIBLE (abandoned, pas completed) → PIPELINE_NOT_COMPLETED, aucun remboursement', k8.ok === false && k8.code === 'PIPELINE_NOT_COMPLETED' && b1.resume === b0.resume && b1.global === b0.global, { k: k8, b: b1 });

  /* K9 : ERREUR Firestore réelle (transaction du verrou rejetée) → aucune fausse confirmation */
  const uidK9 = await freshUid('k9');
  const P9 = NEWPID();
  await ocr.reserveWithDebit(db, uidK9, P9, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidK9, P9, 'done');
  b0 = await balances(uidK9);
  const failRef = { flag: true };
  const k9 = await ocr.compensateOcrPipeline(wrapDbWithTxFailure(db, failRef), uidK9, P9);
  b1 = await balances(uidK9);
  const p9a = await pipeDoc(P9);
  check('K9 : erreur Firestore sur le verrou → COMPENSATION_LOCK_ERROR (ok:false), AUCUN état écrit, AUCUN crédit, AUCUNE fausse confirmation', k9.ok === false && k9.code === 'COMPENSATION_LOCK_ERROR' && b1.resume === b0.resume && (!p9a.compensation || !p9a.compensation.state), { k: k9, b: b1, p: p9a.compensation });
  const k9b = await ocr.compensateOcrPipeline(db, uidK9, P9); /* après rétablissement */
  b1 = await balances(uidK9);
  check('K9 : après rétablissement Firestore → compensation réussie normalement', k9b.ok && k9b.compensated && b1.resume - b0.resume === 1, { k: k9b, b: b1 });

  /* ══════════ C. VALIDATION STRICTE DES PREUVES DE REMBOURSEMENT ══════════ */
  console.log('C. Validation stricte des preuves — un document existant n\'est jamais une preuve suffisante');
  /* Scénarios V2/V6/V6b : l'état « compensated » hérité/altéré et le journal
     refund altéré SONT le scénario testé (détection d'incohérence) — ils sont
     construits explicitement car ils ne peuvent pas naître du code corrigé. */

  /* V1 — journal refund VALIDE : déjà remboursé, aucun deuxième crédit */
  const uidV1 = await freshUid('v1');
  await credits.consumeCredits(db, uidV1, 3, 'resume', { reqId: 'val-v1', reason: 'test' });
  const rv1a = await credits.refundCredits(db, uidV1, 3, 'resume', { reqId: 'val-v1' });
  const bv1a = await balances(uidV1); /* après le 1er remboursement */
  const rv1b = await credits.refundCredits(db, uidV1, 3, 'resume', { reqId: 'val-v1' });
  const bv1b = await balances(uidV1);
  check('V1 : journal refund VALIDE → alreadyRefunded après validation du contenu, AUCUN deuxième crédit', rv1a.refunded === 3 && rv1b.alreadyRefunded === true && rv1b.refused !== true && bv1b.resume === bv1a.resume && bv1b.global === bv1a.global, { rv1b: rv1b, avant: bv1a, apres: bv1b });

  /* V2 — journal refund ABSENT + état « compensated » + débit valide → reprise possible */
  const uidV2 = await freshUid('v2');
  const PV2 = NEWPID();
  await ocr.reserveWithDebit(db, uidV2, PV2, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidV2, PV2, 'done');
  await db.collection('ocr_pipelines').doc(PV2).set({ compensated: true, compensation: { state: 'compensated', reqId: 'ocr-comp:' + PV2, proof: 'ocr:' + PV2 } }, { merge: true }); /* état marqué SANS remboursement (scénario hérité) */
  const bv2a = await balances(uidV2);
  const rv2 = await ocr.compensateOcrPipeline(db, uidV2, PV2);
  const bv2b = await balances(uidV2);
  const pV2 = await pipeDoc(PV2);
  const jrV2 = await ledger(uidV2, 'refund:ocr-comp:' + PV2);
  check('V2 : état compensated + journal refund ABSENT + débit valide → REPRISE sécurisée (remboursement effectué une fois, jamais de alreadyCompensated sans preuve)', rv2.ok && rv2.compensated && rv2.alreadyCompensated !== true && bv2b.resume - bv2a.resume === 1 && pV2.compensation.state === 'compensated' && Boolean(jrV2) && jrV2.amount === 1, { rv2: rv2, avant: bv2a, apres: bv2b, j: Boolean(jrV2) });

  /* V3 — journal refund avec mauvais « proof » → refus */
  const uidV3 = await freshUid('v3');
  await credits.consumeCredits(db, uidV3, 3, 'resume', { reqId: 'val-v3', reason: 'test' });
  await credits.refundCredits(db, uidV3, 3, 'resume', { reqId: 'val-v3' });
  await db.collection('users').doc(uidV3).collection('credit_ledger').doc('refund:val-v3').update({ proof: 'consume:autre-ref' });
  const bv3a = await balances(uidV3);
  const rv3 = await credits.refundCredits(db, uidV3, 3, 'resume', { reqId: 'val-v3' });
  const bv3b = await balances(uidV3);
  check('V3 : journal refund avec PROOF incohérent → REFUS (REFUND_PROOF_MISMATCH), aucun crédit, soldes inchangés', rv3.refused === true && rv3.code === 'REFUND_PROOF_MISMATCH' && rv3.alreadyRefunded !== true && bv3b.resume === bv3a.resume && bv3b.global === bv3a.global, { rv3: rv3, avant: bv3a, apres: bv3b });

  /* V4 — journal refund avec montant incorrect → refus */
  const uidV4 = await freshUid('v4');
  await credits.consumeCredits(db, uidV4, 3, 'resume', { reqId: 'val-v4', reason: 'test' });
  await credits.refundCredits(db, uidV4, 3, 'resume', { reqId: 'val-v4' });
  await db.collection('users').doc(uidV4).collection('credit_ledger').doc('refund:val-v4').update({ amount: 2 });
  const bv4a = await balances(uidV4);
  const rv4 = await credits.refundCredits(db, uidV4, 3, 'resume', { reqId: 'val-v4' });
  const bv4b = await balances(uidV4);
  check('V4 : journal refund avec MONTANT incorrect → REFUS (REFUND_PROOF_AMOUNT), aucun crédit, soldes inchangés', rv4.refused === true && rv4.code === 'REFUND_PROOF_AMOUNT' && rv4.alreadyRefunded !== true && bv4b.resume === bv4a.resume && bv4b.global === bv4a.global, { rv4: rv4, avant: bv4a, apres: bv4b });

  /* V5 — journal refund avec mauvais « type » → refus */
  const uidV5 = await freshUid('v5');
  await credits.consumeCredits(db, uidV5, 3, 'resume', { reqId: 'val-v5', reason: 'test' });
  await credits.refundCredits(db, uidV5, 3, 'resume', { reqId: 'val-v5' });
  await db.collection('users').doc(uidV5).collection('credit_ledger').doc('refund:val-v5').update({ type: 'refund-bogus' });
  const bv5a = await balances(uidV5);
  const rv5 = await credits.refundCredits(db, uidV5, 3, 'resume', { reqId: 'val-v5' });
  const bv5b = await balances(uidV5);
  check('V5 : journal refund avec TYPE incorrect → REFUS (REFUND_PROOF_TYPE), aucun crédit, soldes inchangés', rv5.refused === true && rv5.code === 'REFUND_PROOF_TYPE' && rv5.alreadyRefunded !== true && bv5b.resume === bv5a.resume && bv5b.global === bv5a.global, { rv5: rv5, avant: bv5a, apres: bv5b });

  /* V6 — état « compensated » SANS journal refund ET sans débit valide → aucune fausse confirmation */
  const uidV6 = await freshUid('v6');
  await db.collection('users').doc(uidV6).set({ premium: true, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 } }, { merge: true });
  const PV6 = NEWPID();
  await ocr.reserveWithDebit(db, uidV6, PV6, { cost: 1, page: 'resume', partsExpected: 1 }); /* premium → aucun journal de débit */
  await ocr.finishOcrPipeline(db, uidV6, PV6, 'done');
  await db.collection('ocr_pipelines').doc(PV6).set({ compensated: true, compensation: { state: 'compensated', reqId: 'ocr-comp:' + PV6, proof: 'ocr:' + PV6 } }, { merge: true });
  const bv6a = await balances(uidV6);
  const rv6 = await ocr.compensateOcrPipeline(db, uidV6, PV6);
  const bv6b = await balances(uidV6);
  const anV6 = await ledger(uidV6, 'ocr-anomaly:' + PV6);
  check('V6 : état compensated SANS journal refund NI débit valide → NO_PROOF_OF_DEBIT (ok:false), AUCUN crédit créé, AUCUNE fausse confirmation, anomalie journalisée', rv6.ok === false && rv6.code === 'NO_PROOF_OF_DEBIT' && rv6.alreadyCompensated !== true && bv6b.resume === bv6a.resume && bv6b.global === bv6a.global && Boolean(anV6), { rv6: rv6, avant: bv6a, apres: bv6b, a: Boolean(anV6) });

  /* V6b — état « compensated » AVEC journal refund PRÉSENT mais incohérent → erreur explicite + anomalie */
  const uidV6b = await freshUid('v6b');
  const PV6B = NEWPID();
  await ocr.reserveWithDebit(db, uidV6b, PV6B, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidV6b, PV6B, 'done');
  await db.collection('ocr_pipelines').doc(PV6B).set({ compensated: true, compensation: { state: 'compensated', reqId: 'ocr-comp:' + PV6B, proof: 'ocr:' + PV6B } }, { merge: true });
  await db.collection('users').doc(uidV6b).collection('credit_ledger').doc('refund:ocr-comp:' + PV6B).set({ type: 'refund', page: 'resume', amount: 5, proof: 'consume:ocr:' + PV6B, fromPage: 1, fromGlobal: 0, reason: 'test', at: new Date() }); /* amount incohérent avec le débit (cost 1) */
  const bv6ba = await balances(uidV6b);
  const rv6b = await ocr.compensateOcrPipeline(db, uidV6b, PV6B);
  const bv6bb = await balances(uidV6b);
  const anV6b = await ledger(uidV6b, 'ocr-anomaly:' + PV6B);
  check('V6b : état compensated + journal refund PRÉSENT mais INCOHÉRENT → COMPENSATION_PROOF_INVALID (ok:false), aucun crédit, anomalie journalisée, aucun succès annoncé', rv6b.ok === false && rv6b.code === 'COMPENSATION_PROOF_INVALID' && rv6b.alreadyCompensated !== true && bv6bb.resume === bv6ba.resume && bv6bb.global === bv6ba.global && Boolean(anV6b), { rv6b: rv6b, avant: bv6ba, apres: bv6bb, a: Boolean(anV6b) });

  /* V7 — deux appels concurrents : une seule restitution */
  const uidV7 = await freshUid('v7');
  const PV7 = NEWPID();
  await ocr.reserveWithDebit(db, uidV7, PV7, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidV7, PV7, 'done');
  const bv7a = await balances(uidV7);
  const [cv7a, cv7b] = await Promise.all([
    ocr.compensateOcrPipeline(db, uidV7, PV7),
    ocr.compensateOcrPipeline(db, uidV7, PV7)
  ]);
  const bv7b = await balances(uidV7);
  const jrV7 = await ledger(uidV7, 'refund:ocr-comp:' + PV7);
  check('V7 : deux compensations CONCURRENTES → UNE SEULE restitution (total +1, journal refund unique et cohérent)', bv7b.resume - bv7a.resume === 1 && cv7a.ok && cv7b.ok && Boolean(jrV7) && jrV7.amount === 1, { avant: bv7a, apres: bv7b, w: [cv7a, cv7b], j: Boolean(jrV7) });

  /* V8 — reprise après interruption RÉELLE : une seule restitution, journal refund validé */
  const uidV8 = await freshUid('v8');
  const PV8 = NEWPID();
  await ocr.reserveWithDebit(db, uidV8, PV8, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidV8, PV8, 'done');
  const bv8a = await balances(uidV8);
  credits.refundCredits = async (...args) => { const rr = await origRefund(...args); throw new Error('SIMULATED_CRASH_AFTER_REFUND'); }; /* le remboursement RÉEL commite puis le processus meurt */
  let rv8a = null;
  try {
    rv8a = await ocr.compensateOcrPipeline(db, uidV8, PV8);
  } finally {
    credits.refundCredits = origRefund; /* le processus « redémarre » */
  }
  const bv8m = await balances(uidV8); /* remboursement effectif mais non confirmé */
  const rv8b = await ocr.compensateOcrPipeline(db, uidV8, PV8); /* reprise : journal refund VALIDÉ → pas de double */
  const bv8c = await balances(uidV8);
  check('V8 : reprise après interruption réelle → journal refund reconnu APRÈS validation (recoveredFromJournal), UNE SEULE restitution au total', rv8a && rv8a.ok === false && bv8m.resume - bv8a.resume === 1 && rv8b.ok && rv8b.compensated && rv8b.recoveredFromJournal === true && bv8c.resume === bv8m.resume, { rv8a: rv8a, avant: bv8a, mid: bv8m, rv8b: rv8b, apres: bv8c });

  /* ══════════ nettoyage ══════════ */
  for (const u of [uidA, uidB, uidC, uidD, uidK, uidK2, uidK3, uidK4, uidK5, uidK6, uidK7, uidK7b, uidK8, uidK9]) {
    const ref = db.collection('users').doc(u);
    for (const col of await ref.listCollections()) for (const doc of await col.listDocuments()) await doc.delete();
    await ref.delete();
  }
  console.log(`\n${passed} vérification(s) FINALE passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite finale :', e); process.exit(1); });
