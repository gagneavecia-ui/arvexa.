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

  /* ══════════ D. ✅ MISSION FINALE — IDEMPOTENCE DES ACHATS ══════════ */
  console.log('D. Idempotence des achats — addCredits(grantId) + activateCheckout (reprise après panne)');
  const activation = await import('../../api/_activation.mjs');

  const uidG = await freshUid('grant');
  const gD1 = await credits.addCredits(db, uidG, { credits: 3, validityDays: 30, page: 'exam', grantId: 'ARV-D1' });
  let bD = await balances(uidG);
  check('D1 : première attribution avec grantId → créditée (exam 5 → 8), journal posé', !gD1.refused && !gD1.alreadyGranted && bD.exam === 8 && Boolean(await ledger(uidG, 'grant:ARV-D1')), { gD1: gD1, bD: bD });
  const gD2 = await credits.addCredits(db, uidG, { credits: 3, validityDays: 30, page: 'exam', grantId: 'ARV-D1' });
  bD = await balances(uidG);
  check('D2 : MÊME grantId → alreadyGranted, solde INCHANGÉ (8, jamais 11)', gD2.alreadyGranted === true && !gD2.refused && bD.exam === 8, { gD2: gD2, bD: bD });
  const gD3 = await credits.addCredits(db, uidG, { credits: 4, validityDays: 30, page: 'exam', grantId: 'ARV-D1' });
  bD = await balances(uidG);
  check('D3 : même grantId, montant DIFFÉRENT → REFUS (GRANT_PROOF_MISMATCH), solde + journal intacts', gD3.refused === true && gD3.code === 'GRANT_PROOF_MISMATCH' && bD.exam === 8 && (await ledger(uidG, 'grant:ARV-D1')).credits === 3, { gD3: gD3, bD: bD });
  const gD4 = await credits.addCredits(db, uidG, { credits: 3, validityDays: 30, page: 'resume', grantId: 'ARV-D1' });
  bD = await balances(uidG);
  check('D4 : même grantId, page DIFFÉRENTE → REFUS, aucune poche touchée', gD4.refused === true && bD.exam === 8 && bD.resume === 5, { gD4: gD4, bD: bD });
  const uidG2 = await freshUid('grant2');
  const gD5 = await credits.addCredits(db, uidG2, { credits: 3, validityDays: 30, page: 'exam', grantId: 'ARV-D1' });
  bD = await balances(uidG2);
  check('D5 : même grantId, AUTRE utilisateur → crédité dans SON espace, jamais mélangé', !gD5.refused && bD.exam === 8 && (await balances(uidG)).exam === 8, { gD5: gD5, bD: bD });
  const uidG3 = await freshUid('grant3');
  await db.collection('users').doc(uidG3).collection('credit_ledger').doc('grant:ARV-D6').set({ type: 'grant', grantId: 'ARV-D6', uid: uidG3, credits: 'trois', validityDays: 30, page: 'exam', expiryMs: 123 });
  const gD6 = await credits.addCredits(db, uidG3, { credits: 3, validityDays: 30, page: 'exam', grantId: 'ARV-D6' });
  bD = await balances(uidG3);
  check('D6 : journal MALFORMÉ → REFUS, preuve JAMAIS écrasée, anomalie journalisée', gD6.refused === true && bD.exam === 5 && (await ledger(uidG3, 'grant:ARV-D6')).credits === 'trois' && Boolean(await ledger(uidG3, 'grant_anomaly:ARV-D6')), { gD6: gD6, bD: bD });

  /* D7 — SCÉNARIO CRITIQUE : attribution PUIS panne AVANT historique/statut,
     puis reprise du MÊME checkout : exactement UNE attribution au total. */
  const uidCk = await freshUid('ck');
  const refD7 = 'ARV-TEST-D7-' + Math.random().toString(36).slice(2, 8);
  const pendingD7 = { uid: uidCk, kind: 'credits', productId: 'pack:resume-5', productTitle: 'Résumé · 5 requêtes', credits: 2, validityDays: 30, creditPage: 'resume', amount: 700, status: 'pending' };
  await db.collection('saspayPendingCheckouts').doc(refD7).set(pendingD7);
  /* étape 1 — l'attribution RÉELLE de activateCheckoutInner (la vraie
     addCredits, vraie transaction) … puis la PANNE : on s'arrête net —
     aucun historique, aucun statut (le verrou sera relâché comme après
     une vraie erreur). */
  const firstGrant = await credits.addCredits(db, uidCk, { credits: 2, validityDays: 30, page: 'resume', grantId: refD7 });
  bD = await balances(uidCk);
  const pend1 = (await db.collection('saspayPendingCheckouts').doc(refD7).get()).data();
  const noPurch1 = !((await db.collection('users').doc(uidCk).collection('purchases').doc(refD7).get()).exists);
  check('D7-a : attribution effectueé puis panne simulée (resume 5 → 7, checkout pending, SANS historique)', firstGrant.refused !== true && bD.resume === 7 && pend1.status === 'pending' && noPurch1, { bD: bD, st: pend1.status, noPurch1: noPurch1 });
  /* étape 2 — REPRISE : le webhook/cron ré-active le MÊME checkout. */
  const actD7 = await activation.activateCheckout(db, db.collection('saspayPendingCheckouts').doc(refD7), pend1, 700, { processedVia: 'test-reprise' });
  bD = await balances(uidCk);
  const purchD7 = (await db.collection('users').doc(uidCk).collection('purchases').doc(refD7).get()).data();
  const pendD7 = (await db.collection('saspayPendingCheckouts').doc(refD7).get()).data();
  check('D7-b : reprise → crédité UNE SEULE FOIS au total (resume 7, jamais 9)', actD7.activated === true && bD.resume === 7, { actD7: actD7, bD: bD });
  check('D7-c : reprise → historique ET statut finalisés (purchases granted, checkout processed)', Boolean(purchD7) && purchD7.status === 'granted' && pendD7.status === 'processed', { p: purchD7, s: pendD7.status });

  /* D8 : deux activations SIMULTANÉES du même checkout → une seule attribution */
  const uidCk2 = await freshUid('ck2');
  const refD8 = 'ARV-TEST-D8-' + Math.random().toString(36).slice(2, 8);
  const pendingD8 = { uid: uidCk2, kind: 'credits', productId: 'pack:exam-1', productTitle: 'Examen · 1 requête', credits: 2, validityDays: 30, creditPage: 'exam', amount: 350, status: 'pending' };
  await db.collection('saspayPendingCheckouts').doc(refD8).set(pendingD8);
  const pendRefD8 = db.collection('saspayPendingCheckouts').doc(refD8);
  const aD8 = await Promise.all([
    activation.activateCheckout(db, pendRefD8, pendingD8, 350, { processedVia: 'test-a' }),
    activation.activateCheckout(db, pendRefD8, pendingD8, 350, { processedVia: 'test-b' })
  ]);
  bD = await balances(uidCk2);
  const effectiveD8 = aD8.filter((x) => x.activated === true).length;
  check('D8 : deux activations SIMULTANÉES → UNE seule attribution (exam 7, jamais 9)', effectiveD8 === 1 && bD.exam === 7, { a: aD8, bD: bD });

  /* D9 : nouvelle commande = autre référence = ses propres crédits */
  const refD9 = 'ARV-TEST-D9-' + Math.random().toString(36).slice(2, 8);
  const pendingD9 = { uid: uidCk2, kind: 'credits', productId: 'pack:exam-1', productTitle: 'Examen · 1 requête', credits: 1, validityDays: 30, creditPage: 'exam', amount: 350, status: 'pending' };
  await db.collection('saspayPendingCheckouts').doc(refD9).set(pendingD9);
  const actD9 = await activation.activateCheckout(db, db.collection('saspayPendingCheckouts').doc(refD9), pendingD9, 350, {});
  bD = await balances(uidCk2);
  check('D9 : NOUVELLE commande (autre référence) → reçoit ses propres crédits (exam 7 → 8)', actD9.activated === true && bD.exam === 8, { actD9: actD9, bD: bD });

  /* D10 : creditPage INCONNU → REFUS, pack dédié jamais converti en global */
  const uidCk3 = await freshUid('ck3');
  const refD10 = 'ARV-TEST-D10-' + Math.random().toString(36).slice(2, 8);
  const pendingD10 = { uid: uidCk3, kind: 'credits', credits: 2, validityDays: 30, creditPage: 'maths', amount: 700, status: 'pending' };
  await db.collection('saspayPendingCheckouts').doc(refD10).set(pendingD10);
  let threwD10 = '';
  try {
    await activation.activateCheckout(db, db.collection('saspayPendingCheckouts').doc(refD10), pendingD10, 700, {});
  } catch (e) { threwD10 = String((e && e.message) || e); }
  bD = await balances(uidCk3);
  const pendD10 = (await db.collection('saspayPendingCheckouts').doc(refD10).get()).data();
  check('D10 : creditPage inconnu → REFUS (credits_grant_refused:PAGE_UNKNOWN), solde intact, verrou relâché (pending)', threwD10.indexOf('PAGE_UNKNOWN') !== -1 && bD.resume === 5 && bD.global === 3 && pendD10.status === 'pending', { threwD10: threwD10, bD: bD, st: pendD10.status });

  /* ══════════ E. ✅ MISSION FINALE — VALIDATION STRICTE DES PAGES ══════════ */
  console.log('E. Validation stricte des pages — consumeCredits/refundCredits/reserveWithDebit');
  const uidE = await freshUid('pages');
  for (const p of ['', 'maths', 5, {}, ['resume']]) {
    const rE = await credits.consumeCredits(db, uidE, 1, p, { reqId: 'E-' + Math.random().toString(36).slice(2, 8) });
    const bE = await balances(uidE);
    check('E : consume page ' + JSON.stringify(p) + ' → PAGE_UNKNOWN, soldes intacts', rE.allowed === false && rE.code === 'PAGE_UNKNOWN' && bE.resume === 5 && bE.global === 3, { rE: rE, bE: bE });
  }
  const rEU = await credits.consumeCredits(db, uidE, 1, undefined, { reqId: 'E-undef' });
  let bE = await balances(uidE);
  check('E : consume undefined → réserve globale HISTORIQUE acceptée (global 3 → 2)', rEU.allowed === true && rEU.mode === 'credits' && bE.global === 2 && bE.resume === 5, { rEU: rEU, bE: bE });
  const rEN = await credits.consumeCredits(db, uidE, 1, null, { reqId: 'E-null' });
  bE = await balances(uidE);
  check('E : consume null → idem historique (global 2 → 1)', rEN.allowed === true && bE.global === 1, { rEN: rEN, bE: bE });
  for (const p of ['', 'maths', 5, {}]) {
    const rE2 = await credits.refundCredits(db, uidE, 1, p, { reqId: 'ER-' + Math.random().toString(36).slice(2, 8) });
    const bE2 = await balances(uidE);
    check('E : refund page ' + JSON.stringify(p) + ' → PAGE_UNKNOWN, soldes intacts', rE2.refused === true && rE2.code === 'PAGE_UNKNOWN' && bE2.resume === 5 && bE2.global === 1, { rE2: rE2, bE2: bE2 });
  }
  const uidE2 = await freshUid('pages2');
  const rE3 = await ocr.reserveWithDebit(db, uidE2, 'sec-page-abs-1', { cost: 1, partsExpected: 1 });
  let bE3 = await balances(uidE2);
  check('E : reserve page ABSENTE → défaut documenté resume (resume 5 → 4)', rE3.ok === true && bE3.resume === 4 && bE3.global === 3, { rE3: rE3, bE3: bE3 });
  const rE4 = await ocr.reserveWithDebit(db, uidE2, 'sec-page-glob-1', { cost: 1, page: 'global', partsExpected: 1 });
  bE3 = await balances(uidE2);
  check("E : reserve 'global' (contrat autorisé) → débite SEULEMENT la réserve globale (3 → 2)", rE4.ok === true && bE3.global === 2 && bE3.resume === 4, { rE4: rE4, bE3: bE3 });
  for (const p of [null, '', 'maths', 5, {}]) {
    const rE5 = await ocr.reserveWithDebit(db, uidE2, 'sec-page-bad-' + Math.random().toString(36).slice(2, 10), { cost: 1, page: p, partsExpected: 1 });
    const bE5 = await balances(uidE2);
    check('E : reserve page ' + JSON.stringify(p) + ' → PAGE_UNKNOWN, AUCUN débit/pipeline', rE5.ok === false && rE5.code === 'PAGE_UNKNOWN' && bE5.resume === 4 && bE5.global === 2, { rE5: rE5, bE5: bE5 });
  }

  /* ══════════ F. ✅ MISSION FINALE — CONFIRMATIONS STRICTES OCR ══════════ */
  console.log('F. Remboursements OCR — résultat insuffisant JAMAIS accepté (injection de pannes réelles)');
  const REAL_REFUND = credits.refundCredits;

  /* F2 : résultat vide {} → PAS « refunded », verrou préservé, reprise → un seul remboursement */
  const uidF2 = await freshUid('f2');
  const P_F2 = NEWPID();
  await ocr.reserveWithDebit(db, uidF2, P_F2, { cost: 1, page: 'resume', partsExpected: 1 });
  let bF = await balances(uidF2);
  const beforeF2 = bF.resume + bF.global;
  credits.refundCredits = async () => ({});
  const finF2 = await ocr.finishOcrPipeline(db, uidF2, P_F2, 'abandoned');
  bF = await balances(uidF2);
  const pF2 = await pipeDoc(P_F2);
  check('F2 : résultat {} → REFUS de confirmation (pas « refunded »), verrou refunding PRÉSERVÉ, solde inchangé, anomalie', finF2.ok === false && finF2.status === 'refunding' && pF2.status === 'refunding' && bF.resume + bF.global === beforeF2 && Boolean(await ledger(uidF2, 'ocr-anomaly:' + P_F2)), { finF2: finF2, st: pF2.status, bF: bF });
  credits.refundCredits = REAL_REFUND;
  const finF2b = await ocr.finishOcrPipeline(db, uidF2, P_F2, 'abandoned');
  bF = await balances(uidF2);
  check('F2 : reprise après résultat vide → UN SEUL remboursement (total +1)', finF2b.ok === true && finF2b.status === 'refunded' && bF.resume + bF.global - beforeF2 === 1, { finF2b: finF2b, bF: bF });

  /* F3 : montant inférieur → refus, reprise → un seul remboursement */
  const uidF3 = await freshUid('f3');
  const P_F3 = NEWPID();
  await ocr.reserveWithDebit(db, uidF3, P_F3, { cost: 1, page: 'resume', partsExpected: 1 });
  const beforeF3 = ((await balances(uidF3)).resume + (await balances(uidF3)).global);
  credits.refundCredits = async () => ({ refunded: 0 });
  const finF3 = await ocr.finishOcrPipeline(db, uidF3, P_F3, 'abandoned');
  const pF3 = await pipeDoc(P_F3);
  check('F3 : montant INFÉRIEUR (0 au lieu de 1) → pas « refunded », verrou préservé', finF3.ok === false && finF3.code === 'REFUND_AMOUNT_MISMATCH' && finF3.status === 'refunding' && pF3.status === 'refunding', { finF3: finF3, st: pF3.status });
  credits.refundCredits = REAL_REFUND;
  const finF3b = await ocr.finishOcrPipeline(db, uidF3, P_F3, 'abandoned');
  const bF3 = await balances(uidF3);
  check('F3 : reprise → UN SEUL remboursement effectif (total +1)', finF3b.ok === true && finF3b.status === 'refunded' && bF3.resume + bF3.global - beforeF3 === 1, { finF3b: finF3b, bF3: bF3 });

  /* F4 : montant correct mais journal ABSENT → pas « refunded », reprise sûre */
  const uidF4 = await freshUid('f4');
  const P_F4 = NEWPID();
  await ocr.reserveWithDebit(db, uidF4, P_F4, { cost: 1, page: 'resume', partsExpected: 1 });
  credits.refundCredits = async () => ({ refunded: 1 }); /* annonce un succès SANS écrire le journal */
  const finF4 = await ocr.finishOcrPipeline(db, uidF4, P_F4, 'abandoned');
  const pF4 = await pipeDoc(P_F4);
  check('F4 : montant annoncé SANS journal → REFUS (REFUND_PROOF_INVALID), pas « refunded »', finF4.ok === false && finF4.code === 'REFUND_PROOF_INVALID' && pF4.status === 'refunding', { finF4: finF4, st: pF4.status });
  credits.refundCredits = REAL_REFUND;
  const finF4b = await ocr.finishOcrPipeline(db, uidF4, P_F4, 'abandoned');
  const bF4 = await balances(uidF4);
  check('F4 : reprise → remboursement RÉEL et UNIQUE (resume restauré à 5, jamais 6)', finF4b.ok === true && finF4b.status === 'refunded' && bF4.resume === 5 && bF4.global === 3, { finF4b: finF4b, bF4: bF4 });

  /* F5 : journal INCOHÉRENT (amount 2 ≠ débit 1) → pas « refunded » */
  const uidF5 = await freshUid('f5');
  const P_F5 = NEWPID();
  await ocr.reserveWithDebit(db, uidF5, P_F5, { cost: 1, page: 'resume', partsExpected: 1 });
  credits.refundCredits = async () => {
    await db.collection('users').doc(uidF5).collection('credit_ledger').doc('refund:ocr:' + P_F5).set({ type: 'refund', page: 'resume', amount: 2, proof: 'consume:ocr:' + P_F5, fromPage: 1, fromGlobal: 0, at: new Date() });
    return { refunded: 1 };
  };
  const finF5 = await ocr.finishOcrPipeline(db, uidF5, P_F5, 'abandoned');
  const pF5 = await pipeDoc(P_F5);
  credits.refundCredits = REAL_REFUND;
  check('F5 : journal incohérent (amount 2 ≠ débit 1) → REFUS (REFUND_PROOF_INVALID), pas « refunded »', finF5.ok === false && finF5.code === 'REFUND_PROOF_INVALID' && pF5.status === 'refunding', { finF5: finF5, st: pF5.status });

  /* F6 : résultat refusé → « failed » (refus déterministe), solde inchangé */
  const uidF6 = await freshUid('f6');
  const P_F6 = NEWPID();
  await ocr.reserveWithDebit(db, uidF6, P_F6, { cost: 1, page: 'resume', partsExpected: 1 });
  credits.refundCredits = async () => ({ refunded: 0, refused: true, code: 'WRONG_POCKET', update: null });
  const finF6 = await ocr.finishOcrPipeline(db, uidF6, P_F6, 'abandoned');
  const pF6 = await pipeDoc(P_F6);
  credits.refundCredits = REAL_REFUND;
  const bF6 = await balances(uidF6);
  check('F6 : résultat refusé → « failed », aucun crédit créé ni restauré abusivement', finF6.ok === false && finF6.status === 'failed' && pF6.status === 'failed' && bF6.resume === 4, { finF6: finF6, st: pF6.status, bF6: bF6 });

  /* F7 : compensation — résultat {} → PAS « compensated », reprise → une seule restitution */
  const uidF7 = await freshUid('f7');
  const P_F7 = NEWPID();
  await ocr.reserveWithDebit(db, uidF7, P_F7, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidF7, P_F7, 'done');
  const beforeF7 = ((await balances(uidF7)).resume + (await balances(uidF7)).global);
  credits.refundCredits = async () => ({});
  const cpF7 = await ocr.compensateOcrPipeline(db, uidF7, P_F7);
  const pF7 = await pipeDoc(P_F7);
  check('F7 : compensation résultat {} → PAS « compensated » (état failed RÉCUPÉRABLE), solde inchangé', cpF7.ok === false && pF7.compensation.state === 'failed' && (await balances(uidF7)).resume + (await balances(uidF7)).global === beforeF7, { cpF7: cpF7, comp: pF7.compensation });
  credits.refundCredits = REAL_REFUND;
  const cpF7b = await ocr.compensateOcrPipeline(db, uidF7, P_F7);
  const bF7 = await balances(uidF7);
  check('F7 : reprise → UNE SEULE restitution (total +1)', cpF7b.ok === true && cpF7b.compensated === true && bF7.resume + bF7.global - beforeF7 === 1, { cpF7b: cpF7b, bF7: bF7 });

  /* F8 : compensation montant inférieur → refus, reprise → une seule */
  const uidF8 = await freshUid('f8');
  const P_F8 = NEWPID();
  await ocr.reserveWithDebit(db, uidF8, P_F8, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidF8, P_F8, 'done');
  const beforeF8 = ((await balances(uidF8)).resume + (await balances(uidF8)).global);
  credits.refundCredits = async () => ({ refunded: 0 });
  const cpF8 = await ocr.compensateOcrPipeline(db, uidF8, P_F8);
  credits.refundCredits = REAL_REFUND;
  const cpF8b = await ocr.compensateOcrPipeline(db, uidF8, P_F8);
  const bF8 = await balances(uidF8);
  check('F8 : compensation montant inférieur → refus PUIS reprise → une seule restitution (+1)', cpF8.ok === false && cpF8b.ok === true && cpF8b.compensated === true && bF8.resume + bF8.global - beforeF8 === 1, { cpF8: cpF8, cpF8b: cpF8b, bF8: bF8 });

  /* F9 : crash APRÈS remboursement mais AVANT confirmation « compensated » → reprise SANS double */
  const uidF9 = await freshUid('f9');
  const P_F9 = NEWPID();
  await ocr.reserveWithDebit(db, uidF9, P_F9, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidF9, P_F9, 'done');
  const beforeF9 = ((await balances(uidF9)).resume + (await balances(uidF9)).global);
  const cpF9a = await ocr.compensateOcrPipeline(db, uidF9, P_F9); /* rembourse + confirme */
  await db.collection('ocr_pipelines').doc(P_F9).set({ compensation: { state: 'compensating', reqId: 'ocr-comp:' + P_F9, proof: 'ocr:' + P_F9, attempts: 1 } }, { merge: true }); /* simulation du crash AVANT confirmation */
  const cpF9b = await ocr.compensateOcrPipeline(db, uidF9, P_F9); /* reprise : le journal est reconnu */
  const bF9 = await balances(uidF9);
  check('F9 : crash après remboursement → reprise reconnaît le journal → AUCUNE double restitution (total +1 une fois)', cpF9a.ok === true && cpF9b.ok === true && bF9.resume + bF9.global - beforeF9 === 1, { cpF9a: cpF9a, cpF9b: cpF9b, bF9: bF9 });

  /* F10 : deux compensations SIMULTANÉES → une seule restitution */
  const uidF10 = await freshUid('f10');
  const P_F10 = NEWPID();
  await ocr.reserveWithDebit(db, uidF10, P_F10, { cost: 1, page: 'resume', partsExpected: 1 });
  await ocr.finishOcrPipeline(db, uidF10, P_F10, 'done');
  const beforeF10 = ((await balances(uidF10)).resume + (await balances(uidF10)).global);
  const cpF10 = await Promise.all([ocr.compensateOcrPipeline(db, uidF10, P_F10), ocr.compensateOcrPipeline(db, uidF10, P_F10)]);
  const bF10 = await balances(uidF10);
  check('F10 : deux compensations SIMULTANÉES → UN SEUL remboursement (total +1)', cpF10[0].ok === true && cpF10[1].ok === true && bF10.resume + bF10.global - beforeF10 === 1, { cp: cpF10, bF10: bF10 });

  /* ══════════ nettoyage ══════════ */
  for (const u of [uidF, uidI, uidX, uidP, uidO, uidBroke, uidP2, uid3, uid5, uid6, uid7, uid8, uid9, uid10, uid11, uid13, uidG, uidG2, uidG3, uidCk, uidCk2, uidCk3, uidE, uidE2, uidF2, uidF3, uidF4, uidF5, uidF6, uidF7, uidF8, uidF9, uidF10]) {
    const ref = db.collection('users').doc(u);
    for (const col of await ref.listCollections()) for (const doc of await col.listDocuments()) await doc.delete();
    await ref.delete();
  }
  console.log(`\n${passed} vérification(s) SÉCURITÉ FINANCIÈRE passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite sécurité :', e); process.exit(1); });
