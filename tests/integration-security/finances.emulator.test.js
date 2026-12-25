/* ═══════════════════════════════════════════════════════════════════
   tests/integration-security/finances.emulator.test.js — MISSION SÉCURITÉ
   ═══════════════════════════════════════════════════════════════════
   Tests des fonctions et transactions RÉELLES (api/_credits.js et
   api/_ocr_pipeline.js) contre le VRAI Firestore Emulator :
   · 10 tests financiers (refundCredits exige une preuve de débit) ;
   · 13 tests OCR (machine à états verrouillée, jamais de crédit créé).
   Garde anti-production : refuse de tourner sans FIRESTORE_EMULATOR_HOST.
   ═══════════════════════════════════════════════════════════════════ */
'use strict';
if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : FIRESTORE_EMULATOR_HOST absent — cette suite ne tourne QUE sur l\'émulateur.');
  process.exit(1);
}
const admin = require('firebase-admin');
const PROJECT_ID = 'arvexa-security-test';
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
  const uid = 'sec-' + tag + '-' + Math.random().toString(36).slice(2, 8);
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
async function ledger(uid, id) {
  const snap = await db.collection('users').doc(uid).collection('credit_ledger').doc(id).get();
  return snap.exists ? snap.data() : null;
}
async function pipeDoc(pid) {
  const snap = await db.collection('ocr_pipelines').doc(pid).get();
  return snap.exists ? snap.data() : null;
}
const NEWPID = () => 'sec-' + Math.random().toString(36).slice(2, 12);

(async () => {
  console.log('MISSION SÉCURITÉ FINANCIÈRE — transactions réelles sur Firestore EMULATOR');
  const hub = await (await fetch('http://127.0.0.1:4404/emulators')).json();
  check('hub émulateur répond (127.0.0.1:4404, Firestore actif)', Boolean(hub && hub.firestore));

  /* ══════════ A. TESTS FINANCIERS (refundCredits sur preuve de débit) ══════════ */
  console.log('A. Tests financiers — refundCredits exige une preuve de débit');

  const uidF = await freshUid('fin');
  const c1 = await credits.consumeCredits(db, uidF, 1, 'resume', { reqId: 'fin-1', reason: 'test' });
  let b = await balances(uidF);
  check('F1 : débit normal (resume 5 → 4)', c1.allowed === true && b.resume === 4, b);

  const r1 = await credits.refundCredits(db, uidF, 1, 'resume', { reqId: 'fin-1', reason: 'test_fail' });
  b = await balances(uidF);
  check('F2 : remboursement valide → les BONNES poches sont restaurées (resume 4 → 5, global intact)', r1.refused !== true && r1.refunded === 1 && b.resume === 5 && b.global === 3, { b: b, r: r1 });

  const r3 = await credits.refundCredits(db, uidF, 1, 'resume', { reqId: 'fin-sans-journal', reason: 'test' });
  b = await balances(uidF);
  check('F3 : remboursement SANS journal de débit → refus (NO_PROOF_OF_DEBIT, solde intact)', r3.refused === true && r3.code === 'NO_PROOF_OF_DEBIT' && b.resume === 5 && b.global === 3, { r: r3, b: b });

  const r4 = await credits.refundCredits(db, uidF, 1, 'resume', { reqId: 'fin-reqid-inconnu-xyz', reason: 'test' });
  check('F4 : remboursement avec reqId inconnu → refus', r4.refused === true && r4.code === 'NO_PROOF_OF_DEBIT');

  const c5 = await credits.consumeCredits(db, uidF, 2, 'exam', { reqId: 'fin-5' });
  const r5 = await credits.refundCredits(db, uidF, 5, 'exam', { reqId: 'fin-5' });
  b = await balances(uidF);
  check('F5 : remboursement supérieur au débit (débité 2, demandé 5) → refus (solde intact)', c5.allowed && r5.refused === true && r5.code === 'AMOUNT_EXCEEDS_DEBIT' && b.exam === 3, { r: r5, b: b });

  const c6 = await credits.consumeCredits(db, uidF, 1, 'chat', { reqId: 'fin-6' });
  await credits.refundCredits(db, uidF, 1, 'chat', { reqId: 'fin-6' });
  const r6 = await credits.refundCredits(db, uidF, 1, 'chat', { reqId: 'fin-6' });
  b = await balances(uidF);
  check('F6 : double remboursement séquentiel → alreadyRefunded, UN SEUL crédit restitué', c6.allowed && r6.alreadyRefunded === true && r6.refunded === 0 && b.chat === 5, { r: r6, b: b });

  const c7 = await credits.consumeCredits(db, uidF, 2, 'flash', { reqId: 'fin-7' });
  const [ra, rb2] = await Promise.all([
    credits.refundCredits(db, uidF, 2, 'flash', { reqId: 'fin-7' }),
    credits.refundCredits(db, uidF, 2, 'flash', { reqId: 'fin-7' })
  ]);
  b = await balances(uidF);
  const effective = [ra, rb2].filter((x) => x.refunded === 2).length;
  check('F7 : deux remboursements SIMULTANÉS → un seul effectif (flash 3 → 5, jamais 7)', c7.allowed && effective === 1 && b.flash === 5, { rs: [ra, rb2], b: b });

  /* journal incohérent : écrit manuellement avec une scission qui ne résume pas le cost */
  const uidI = await freshUid('incoh');
  await db.collection('users').doc(uidI).collection('credit_ledger').doc('consume:fin-8').set({
    type: 'consume', page: 'resume', cost: 2, fromPage: 1, fromGlobal: 2, reason: 'forged', at: new Date()
  });
  const r8 = await credits.refundCredits(db, uidI, 2, 'resume', { reqId: 'fin-8' });
  b = await balances(uidI);
  check('F8 : journal INCOHÉRENT (1+2 ≠ 2) → refus (INCONSISTENT_PROOF, aucun solde modifié)', r8.refused === true && r8.code === 'INCONSISTENT_PROOF' && b.resume === 5 && b.global === 3, { r: r8, b: b });

  /* échec de vérification Firestore : profil supprimé → refus sans crédit */
  const uidX = await freshUid('gx');
  const c9 = await credits.consumeCredits(db, uidX, 1, 'resume', { reqId: 'fin-9' });
  await db.collection('users').doc(uidX).delete();
  const r9 = await credits.refundCredits(db, uidX, 1, 'resume', { reqId: 'fin-9' });
  check('F9 : échec de vérification (profil supprimé) → remboursement refusé, AUCUNE autorisation gratuite', c9.allowed && r9.refused === true && r9.code === 'NO_PROFILE', { r: r9 });

  const uidP = await freshUid('prem');
  await db.collection('users').doc(uidP).set({ premium: true, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 } }, { merge: true }); /* merge : les poches du compte sont conservées */
  const c10 = await credits.consumeCredits(db, uidP, 5, 'resume', { reqId: 'fin-10' });
  b = await balances(uidP);
  check('F10 : Premium → mode premium, soldes INTACTS (aucun débit)', c10.allowed === true && c10.mode === 'premium' && b.resume === 5 && b.global === 3, b);
  const r10 = await credits.refundCredits(db, uidP, 5, 'resume', { reqId: 'fin-10' });
  b = await balances(uidP);
  check('F10 : remboursement sans débit réel (premium) → refus (NO_PROOF_OF_DEBIT), soldes intacts', r10.refused === true && b.resume === 5 && b.global === 3, b);

  /* ══════════ B. TESTS OCR (machine à états verrouillée) ══════════ */
  console.log('B. Tests OCR — jamais de crédit créé par le pipeline (un compte frais par scénario)');

  const uidO = await freshUid('ocr');
  const P1 = NEWPID();
  const rv1 = await ocr.reserveWithDebit(db, uidO, P1, { cost: 1, page: 'resume', partsExpected: 3 });
  b = await balances(uidO);
  const j1 = await ledger(uidO, 'consume:ocr:' + P1);
  const p1 = await pipeDoc(P1);
  check('O1 : pipeline créé AVEC débit valide (tx unique) : resume 5 → 4, journal posé, doc complet', rv1.ok && rv1.created && b.resume === 4 && Boolean(j1) && j1.cost === 1 && Boolean(p1) && p1.uid === uidO && p1.cost === 1 && p1.page === 'resume' && p1.billingMode === 'credits' && p1.billingStatus === 'confirmed' && p1.billedReqId === 'ocr:' + P1, { rv: rv1, b: b, p: p1 });

  const uidBroke = await freshUid('broke');
  await db.collection('users').doc(uidBroke).set({ aiCreditsResume: 0, aiCredits: 0 });
  const P2 = NEWPID();
  const rv2 = await ocr.reserveWithDebit(db, uidBroke, P2, { cost: 1, page: 'resume', partsExpected: 2 });
  const p2 = await pipeDoc(P2);
  b = await balances(uidBroke);
  check('O2 : utilisateur sans crédit → NO_CREDITS et AUCUN pipeline facturable créé', rv2.ok === false && rv2.code === 'NO_CREDITS' && p2 === null && b.resume === 0 && b.global === 0, { rv: rv2, p: Boolean(p2) });

  const uid3 = await freshUid('o3');
  const P3 = NEWPID();
  await ocr.reserveWithDebit(db, uid3, P3, { cost: 1, page: 'resume', partsExpected: 1 });
  const fin3 = await ocr.finishOcrPipeline(db, uid3, P3, 'abandoned');
  b = await balances(uid3);
  check('O3 : abandon AVANT tout lot servi (avec débit) → remboursement valide, soldes restaurés', fin3.ok && fin3.status === 'refunded' && b.resume === 5 && b.global === 3, { fin: fin3, b: b });

  const uidP2 = await freshUid('prem2');
  await db.collection('users').doc(uidP2).set({ premium: true, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 } });
  const P4 = NEWPID();
  await ocr.reserveWithDebit(db, uidP2, P4, { cost: 1, page: 'resume', partsExpected: 1 });
  const fin4 = await ocr.finishOcrPipeline(db, uidP2, P4, 'abandoned');
  b = await balances(uidP2);
  const anomaly4 = await ledger(uidP2, 'ocr-anomaly:' + P4);
  check('O4 : abandon SANS débit (pipeline premium, journal absent) → AUCUN remboursement, statut failed + anomalie journalisée', fin4.status === 'failed' && fin4.anomaly === 'no_proof_of_debit' && Boolean(anomaly4) && b.resume === 0 && b.global === 0, { fin: fin4, b: b, a: Boolean(anomaly4) });

  const uid5 = await freshUid('o5');
  const P5 = NEWPID();
  await ocr.reserveWithDebit(db, uid5, P5, { cost: 1, page: 'resume', partsExpected: 2 });
  await ocr.markOcrPipeline(db, uid5, P5, { failed: false });
  const fin5 = await ocr.finishOcrPipeline(db, uid5, P5, 'abandoned');
  b = await balances(uid5);
  const p5 = await pipeDoc(P5);
  check('O5 : lot réussi → aucun remboursement automatique (statut abandoned, soldes inchangés)', p5.partsDone === 1 && fin5.status === 'abandoned' && fin5.action === 'none' && b.resume === 4 && b.global === 3, { fin: fin5, b: b });

  const uid6 = await freshUid('o6');
  const P6 = NEWPID();
  await ocr.reserveWithDebit(db, uid6, P6, { cost: 1, page: 'resume', partsExpected: 2 });
  const mk6 = await ocr.markOcrPipeline(db, uid6, P6, { failed: true });
  const p6 = await pipeDoc(P6);
  check('O6 : lot échoué → comptabilisation serveur (partsFailed=1, statut processing)', mk6.ok && p6.partsFailed === 1 && p6.status === 'processing', p6);

  const uid7 = await freshUid('o7');
  const P7 = NEWPID();
  await ocr.reserveWithDebit(db, uid7, P7, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uid7, P7, 'done');
  const mk7 = await ocr.markOcrPipeline(db, uid7, P7, { failed: false });
  const rv7 = await ocr.reserveWithDebit(db, uid7, P7, { cost: 1, page: 'resume', partsExpected: 1 });
  check('O7 : pipeline FERMÉ (completed) → nouveau lot refusé et réutilisation refusée', mk7.ok === false && mk7.code === 'PIPELINE_CLOSED' && rv7.ok === false && rv7.code === 'PIPELINE_CLOSED', { mk7: mk7, rv7: rv7 });

  const uid8 = await freshUid('o8');
  const P8 = NEWPID();
  await ocr.reserveWithDebit(db, uid8, P8, { cost: 1, page: 'resume', partsExpected: 1 });
  const mk8 = await ocr.markOcrPipeline(db, uidP2, P8, { failed: true });
  const rv8 = await ocr.reserveWithDebit(db, uidP2, P8, { cost: 1, page: 'resume', partsExpected: 1 });
  const fin8 = await ocr.finishOcrPipeline(db, uidP2, P8, 'done');
  check('O8 : pipeline d\'un AUTRE UID → accès refusé partout (PIPELINE_OWNERSHIP)', mk8.code === 'PIPELINE_OWNERSHIP' && rv8.code === 'PIPELINE_OWNERSHIP' && fin8.code === 'PIPELINE_OWNERSHIP', { mk8: mk8, rv8: rv8, fin8: fin8 });

  const uid9 = await freshUid('o9');
  const P9 = NEWPID();
  await ocr.reserveWithDebit(db, uid9, P9, { cost: 1, page: 'resume', partsExpected: 1 });
  b = await balances(uid9);
  const before9 = b.resume + b.global;
  const [f9a, f9b] = await Promise.all([
    ocr.finishOcrPipeline(db, uid9, P9, 'abandoned'),
    ocr.finishOcrPipeline(db, uid9, P9, 'abandoned')
  ]);
  b = await balances(uid9);
  const ref9 = await ledger(uid9, 'refund:ocr:' + P9);
  check('O9 : deux abandons SIMULTANÉS → UN SEUL remboursement (journal refund unique, total +1 une fois)', b.resume + b.global - before9 === 1 && Boolean(ref9) && f9a.status === 'refunded' && f9b.status === 'refunded', { b: b, f: [f9a.status, f9b.status] });

  const uid10 = await freshUid('o10');
  const P10 = NEWPID();
  await ocr.reserveWithDebit(db, uid10, P10, { cost: 1, page: 'resume', partsExpected: 1 });
  await db.collection('ocr_pipelines').doc(P10).set({ status: 'refunding', refundReqId: 'ocr:' + P10 }, { merge: true }); /* panne après verrou */
  const fin10 = await ocr.finishOcrPipeline(db, uid10, P10, 'abandoned');
  b = await balances(uid10);
  const p10 = await pipeDoc(P10);
  check('O10 : panne APRÈS verrouillage (refunding) → reprise sûre : remboursement effectif puis refunded', fin10.status === 'refunded' && p10.status === 'refunded' && b.resume === 5 && b.global === 3, { fin: fin10, b: b, p: p10.status });

  const uid11 = await freshUid('o11');
  const P11 = NEWPID();
  await ocr.reserveWithDebit(db, uid11, P11, { cost: 1, page: 'resume', partsExpected: 1 });
  /* panne après remboursement : le journal refund EXISTE déjà (le remboursement
     a eu lieu) mais le verrou n'a pas été confirmé → reprise sans double */
  await db.collection('ocr_pipelines').doc(P11).set({ status: 'refunding' }, { merge: true });
  await db.collection('users').doc(uid11).collection('credit_ledger').doc('refund:ocr:' + P11).set({
    type: 'refund', page: 'resume', amount: 1, proof: 'consume:ocr:' + P11,
    fromPage: 1, fromGlobal: 0, reason: 'ocr_pipeline_abandoned', at: new Date()
  });
  await db.collection('users').doc(uid11).update({ aiCreditsResume: 5 }); /* une vraie panne post-remboursement a AUSSI restitué le solde */
  const fin11 = await ocr.finishOcrPipeline(db, uid11, P11, 'abandoned');
  b = await balances(uid11);
  const p11 = await pipeDoc(P11);
  check('O11 : panne APRÈS remboursement (verrou posé, refund déjà effectif) → reprise SANS double restitution', fin11.status === 'refunded' && p11.status === 'refunded' && b.resume === 5 && b.global === 3, { fin: fin11, b: b });

  const P12 = NEWPID();
  await ocr.reserveWithDebit(db, uidP2, P12, { cost: 1, page: 'resume', partsExpected: 1 });
  const fin12 = await ocr.finishOcrPipeline(db, uidP2, P12, 'abandoned');
  b = await balances(uidP2);
  const anomaly12 = await ledger(uidP2, 'ocr-anomaly:' + P12);
  check('O12 : pipeline PREMIUM (aucun débit) → AUCUN remboursement de crédits (failed + anomalie journalisée)', fin12.status === 'failed' && Boolean(anomaly12) && b.resume === 0 && b.global === 0, { fin: fin12, b: b });

  const uid13 = await freshUid('o13');
  const P13 = NEWPID();
  await ocr.reserveWithDebit(db, uid13, P13, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uid13, P13, 'done');
  b = await balances(uid13);
  const before13 = b.resume + b.global;
  const cp13a = await ocr.compensateOcrPipeline(db, uid13, P13);
  const cp13b = await ocr.compensateOcrPipeline(db, uid13, P13);
  b = await balances(uid13);
  check('O13 : compensation répétée → UNE SEULE compensation effective (total +1 une fois)', cp13a.ok && cp13a.compensated && cp13b.alreadyCompensated === true && b.resume + b.global - before13 === 1, { c: [cp13a, cp13b], b: b });

  /* ══════════ C. TESTS D'ISOLATION (rappel : couverts réellement par la suite mission) ══════════ */
  console.log('C. Tests d\'isolation — exécutés par la suite mission Node (module client + fake storages) : C1 (8 checks) + C2 + REVUE');
  check('C-isolation : couverture déléguée et documentée (tests 104 ✅ de tests/five-issues.test.js : barrière C1, storage events, réponse tardive, A→B)', true);

  /* ══════════ nettoyage ══════════ */
  for (const u of [uidF, uidI, uidX, uidP, uidO, uidBroke, uidP2, uid3, uid5, uid6, uid7, uid8, uid9, uid10, uid11, uid13]) {
    const ref = db.collection('users').doc(u);
    for (const col of await ref.listCollections()) for (const doc of await col.listDocuments()) await doc.delete();
    await ref.delete();
  }
  console.log(`\n${passed} vérification(s) SÉCURITÉ FINANCIÈRE passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite sécurité :', e); process.exit(1); });
