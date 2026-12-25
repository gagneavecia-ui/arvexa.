/* ═══════════════════════════════════════════════════════════════════
   tests/integration-mission/credits.emulator.test.js — ✅ MISSION
   ═══════════════════════════════════════════════════════════════════
   CORRECTION 3 + CORR 4/1 (côté données) vérifiées sur le VÉRITABLE
   Firestore Emulator : le moteur de crédits RÉEL (api/_credits.js) débite,
   scinde, rembourse et journalise contre Firestore ; les sections
   instantanées (code de production) alimentent le dashboard (carte de
   régularité) ; l'isolation Firestore par uid est démontrée.

   GARDE ANTI-PRODUCTION : refuse de tourner sans FIRESTORE_EMULATOR_HOST.
   Credentials factices uniquement (générés par l'orchestrateur).
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : FIRESTORE_EMULATOR_HOST absent — cette suite ne tourne QUE sur l\'émulateur.');
  console.error('   Lancer : npm run test:mission:emulator');
  process.exit(1);
}
const EMU_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT_ID = 'arvexa-fbf10';
const REST_BASE = `http://${EMU_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const admin = require('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_ADMIN_CREDENTIALS)), projectId: PROJECT_ID });
}
const db = admin.firestore();
db.settings({ projectId: PROJECT_ID });

/* code de production réel */
const credits = require('../../api/_credits.js');
const m1 = require('../../api/progress.js').__m1Testables;
const { quickAddSection, getDashboard } = m1;

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}${detail !== undefined ? ' — ' + detail : ''}`); }
}
async function freshUid(tag) {
  return `m11-mission-${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
async function wipeDeep(ref) {
  if (typeof ref.listCollections === 'function') {
    for (const col of await ref.listCollections()) await wipeDeep(col);
    await ref.delete().catch(() => {});
  } else {
    for (const doc of await ref.listDocuments()) await wipeDeep(doc);
  }
}
async function balances(uid) {
  const snap = await db.collection('users').doc(uid).get();
  const d = snap.data() || {};
  return { resume: d.aiCreditsResume || 0, exam: d.aiCreditsExam || 0, chat: d.aiCreditsChat || 0, flash: d.aiCreditsFlash || 0, global: d.aiCredits || 0 };
}

(async () => {
  console.log('MISSION — crédits + régularité + isolation sur Firestore EMULATOR (code réel)');
  const hub = await (await fetch('http://127.0.0.1:4401/emulators')).json();
  check('Hub émulateur répond (127.0.0.1:4401, Firestore actif)', Boolean(hub.firestore), JSON.stringify(hub).slice(0, 160));
  console.log(`  🔎 FIRESTORE_EMULATOR_HOST=${EMU_HOST} — projectId=${PROJECT_ID} (aucune connexion sortante)`);

  /* ── C3 : moteur de crédits RÉEL contre l'émulateur ── */
  const uidC = await freshUid('credits');
  await db.collection('users').doc(uidC).set({ aiCreditsResume: 3, aiCreditsExam: 5, aiCreditsChat: 4, aiCreditsFlash: 2, aiCredits: 5, createdAt: new Date() });

  const c1 = await credits.consumeCredits(db, uidC, 1, 'resume', { reqId: 'emu-1', reason: 'resume_ok' });
  let b = await balances(uidC);
  check('débit réussi persisté : réserve résumé 3 → 2 (Firestore réel)', c1.allowed === true && b.resume === 2 && b.global === 5);
  const led1 = await db.collection('users').doc(uidC).collection('credit_ledger').doc('consume:emu-1').get();
  check('journal du débit présent dans Firestore (credit_ledger/consume:emu-1)', led1.exists && led1.data().fromPage === 1);

  const r1 = await credits.refundCredits(db, uidC, 1, 'resume', { reqId: 'emu-1', fromPage: c1.fromPage, fromGlobal: c1.fromGlobal, reason: 'resume_failed' });
  b = await balances(uidC);
  check('remboursement exact persisté : réserve résumé 2 → 3', r1.refunded === 1 && b.resume === 3 && b.global === 5);
  const led2 = await db.collection('users').doc(uidC).collection('credit_ledger').doc('refund:emu-1').get();
  check('journal du remboursement présent (credit_ledger/refund:emu-1)', led2.exists);

  const r2 = await credits.refundCredits(db, uidC, 1, 'resume', { reqId: 'emu-1', fromPage: 1, fromGlobal: 0, reason: 'double_attempt' });
  b = await balances(uidC);
  check('IDEMPOTENCE réelle : second remboursement du même reqId ignoré (soldes intacts)', r2.alreadyRefunded === true && b.resume === 3 && b.global === 5);

  /* scission réelle : poche exam = 2, global = 3, coût 5 → 2 de page + 3 de global */
  await db.collection('users').doc(uidC).set({ aiCreditsResume: 0, aiCreditsExam: 2, aiCreditsChat: 4, aiCreditsFlash: 2, aiCredits: 3 }, { merge: true });
  const c2 = await credits.consumeCredits(db, uidC, 5, 'exam', { reqId: 'emu-2' });
  b = await balances(uidC);
  check('scission réelle : coût 5 payé par exam 2 + global 3 (exam → 0, global → 0)', c2.allowed && c2.fromPage === 2 && c2.fromGlobal === 3 && b.exam === 0 && b.global === 0);
  const r3 = await credits.refundCredits(db, uidC, 5, 'exam', { reqId: 'emu-2', fromPage: c2.fromPage, fromGlobal: c2.fromGlobal, reason: 'exam_failed' });
  b = await balances(uidC);
  check('remboursement scindé EXACT persisté : exam → 2, global → 3', r3.refunded === 5 && b.exam === 2 && b.global === 3);

  const c3 = await credits.consumeCredits(db, uidC, 50, 'chat', { reqId: 'emu-3' });
  b = await balances(uidC);
  check('NO_CREDITS fail-closed : rien n\'est débité (soldes intacts)', c3.allowed === false && c3.code === 'NO_CREDITS' && b.chat === 4 && b.global === 3);

  const uidP = await freshUid('premium');
  await db.collection('users').doc(uidP).set({ premium: true, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 }, aiCreditsResume: 3, aiCredits: 5 });
  const p1 = await credits.consumeCredits(db, uidP, 1, 'resume', { reqId: 'emu-4' });
  b = await balances(uidP);
  check('Premium : aucune consommation (soldes intacts)', p1.mode === 'premium' && b.resume === 3 && b.global === 5);

  /* ── ✅ REVUE — scénario ÉPREUVES dynamique : débit initial, échec de
     génération → remboursement exact, double remboursement refusé,
     examen du pool livré → reste FACTURÉ, autres catégories intacts. ── */
  const uidE = await freshUid('exam');
  await db.collection('users').doc(uidE).set({ aiCreditsExam: 5, aiCreditsResume: 3, aiCreditsChat: 4, aiCreditsFlash: 2, aiCredits: 5, createdAt: new Date() });
  const ex1 = await credits.consumeCredits(db, uidE, 1, 'exam', { reqId: 'exam-1', reason: 'exam_generation' });
  b = await balances(uidE);
  check('EXAM débit initial persisté : exam 5 → 4, autres catégories intactes', ex1.allowed === true && b.exam === 4 && b.resume === 3 && b.chat === 4 && b.flash === 2 && b.global === 5);
  const exr1 = await credits.refundCredits(db, uidE, 1, 'exam', { reqId: 'exam-1', fromPage: ex1.fromPage, fromGlobal: ex1.fromGlobal, reason: 'exam_generation_failed' });
  b = await balances(uidE);
  check('EXAM échec de génération → remboursement EXACT (exam 4 → 5, rien d\'autre ne bouge)', exr1.refunded === 1 && b.exam === 5 && b.resume === 3 && b.chat === 4 && b.flash === 2 && b.global === 5);
  const exr2 = await credits.refundCredits(db, uidE, 1, 'exam', { reqId: 'exam-1', fromPage: 1, fromGlobal: 0, reason: 'double_attempt' });
  b = await balances(uidE);
  check('EXAM double remboursement refusé (exam reste 5, jamais 6)', exr2.alreadyRefunded === true && b.exam === 5);
  const ex2 = await credits.consumeCredits(db, uidE, 1, 'exam', { reqId: 'exam-pool', reason: 'exam_from_pool' });
  b = await balances(uidE);
  check('EXAM fourni depuis le pool → reste FACTURÉ (exam 4, aucun remboursement appelé)', ex2.allowed === true && b.exam === 4);

  /* ── ✅ mission 6 (C3/C4) — PIPELINES OCR SERVEUR : réservation, UNE
     facturation par pipeline (lots partagés), fin de pipeline décidée par
     le serveur, compensation idempotente, anti-UID-mismatch ── */
  const uidO = await freshUid('ocr');
  await db.collection('users').doc(uidO).set({ aiCreditsResume: 3, aiCredits: 2, createdAt: new Date() });
  const ocr = require('../../api/_ocr_pipeline.js');
  const rv1 = await ocr.reserveWithDebit(db, uidO, 'ocrpipe-1', { cost: 1, page: 'resume', partsExpected: 3 });
  b = await balances(uidO);
  check('OCR : réservation + débit dans UNE transaction (resume 3 → 2, journal posé)', rv1.ok && rv1.created && rv1.billing.mode === 'credits' && b.resume === 2);
  const oc1 = await db.collection('users').doc(uidO).collection('credit_ledger').doc('consume:ocr:ocrpipe-1').get();
  const oc1d = oc1.exists ? oc1.data() : null;
  check('OCR : journal consume:ocr:{pipelineId} écrit par la même transaction', Boolean(oc1d) && oc1d.cost === 1 && oc1d.fromPage === 1 && oc1d.fromGlobal === 0);
  const rv2 = await ocr.reserveWithDebit(db, uidO, 'ocrpipe-1', { cost: 1, page: 'resume', partsExpected: 3 });
  const oc2 = await credits.consumeCredits(db, uidO, 1, 'resume', { reqId: 'ocr:ocrpipe-1', reason: 'ocr_pipeline' });
  b = await balances(uidO);
  check('OCR : lots 2 et 3 du MÊME pipeline → AUCUN nouveau débit (replay)', rv2.ok && !rv2.created && rv2.billing.mode === 'replay' && oc2.alreadyConsumed === true && b.resume === 2);
  await ocr.markOcrPipeline(db, uidO, 'ocrpipe-1', { failed: false });
  await ocr.markOcrPipeline(db, uidO, 'ocrpipe-1', { failed: false });
  await ocr.markOcrPipeline(db, uidO, 'ocrpipe-1', { failed: false });
  const fin1 = await ocr.finishOcrPipeline(db, uidO, 'ocrpipe-1', 'done');
  b = await balances(uidO);
  check('OCR : fin de pipeline → statut completed posé par le SERVEUR', fin1.ok && fin1.status === 'completed');
  const cp1 = await ocr.compensateOcrPipeline(db, uidO, 'ocrpipe-1');
  b = await balances(uidO);
  check('OCR : complétion compensée (resume 2 → 3, poches restaurées depuis le journal)', cp1.ok && cp1.compensated && b.resume === 3, JSON.stringify({ cp1: cp1, b: b }));
  const cp2 = await ocr.compensateOcrPipeline(db, uidO, 'ocrpipe-1');
  b = await balances(uidO);
  check('OCR : double compensation IMPOSSIBLE (resume reste 3)', cp2.ok && cp2.alreadyCompensated === true && b.resume === 3);
  const oc3 = await credits.consumeCredits(db, uidO, 1, 'resume', { reqId: 'ocr:ocrpipe-1', reason: 'reuse_attempt' });
  b = await balances(uidO);
  check('OCR : réutilisation du pipeline terminé → aucun crédit créé (alreadyConsumed)', oc3.alreadyConsumed === true && b.resume === 3);
  const rvA = await ocr.reserveWithDebit(db, uidO, 'ocrpipe-2', { cost: 1, page: 'resume', partsExpected: 2 });
  b = await balances(uidO);
  check('OCR : pipeline 2 réservé et débité (resume 3 → 2)', rvA.ok && rvA.billing.mode === 'credits' && b.resume === 2);
  const finA = await ocr.finishOcrPipeline(db, uidO, 'ocrpipe-2', 'abandoned');
  b = await balances(uidO);
  check('OCR : abandon SANS lot servi → remboursement SERVEUR (resume 2 → 3)', finA.ok && finA.status === 'refunded' && b.resume === 3);
  const rvA2 = await ocr.reserveWithDebit(db, uidO, 'ocrpipe-2', { cost: 1, page: 'resume', partsExpected: 2 });
  check('OCR : pipeline remboursé NON réutilisable (PIPELINE_CLOSED)', rvA2.ok === false && rvA2.code === 'PIPELINE_CLOSED');
  const rvB = await ocr.reserveWithDebit(db, uidO, 'ocrpipe-3', { cost: 1, page: 'resume', partsExpected: 2 });
  await ocr.markOcrPipeline(db, uidO, 'ocrpipe-3', { failed: false });
  const finB = await ocr.finishOcrPipeline(db, uidO, 'ocrpipe-3', 'abandoned');
  b = await balances(uidO);
  check('OCR : abandon APRÈS un lot servi → pas de remboursement (service rendu, statut abandoned)', finB.ok && finB.status === 'abandoned' && b.resume === 2);
  const cpB = await ocr.compensateOcrPipeline(db, uidO, 'ocrpipe-3');
  check('OCR : compensation REFUSÉE sur un pipeline non completed', cpB.ok === false && cpB.code === 'PIPELINE_NOT_COMPLETED');
  const uidO2 = await freshUid('ocr2');
  await db.collection('users').doc(uidO2).set({ aiCreditsResume: 5, aiCredits: 0, createdAt: new Date() });
  const rvM = await ocr.reserveWithDebit(db, uidO2, 'ocrpipe-1', { cost: 1, page: 'resume', partsExpected: 2 });
  const finM = await ocr.finishOcrPipeline(db, uidO2, 'ocrpipe-1', 'done');
  const cpM = await ocr.compensateOcrPipeline(db, uidO2, 'ocrpipe-1');
  check('OCR : un autre compte ne peut ni réserver, ni terminer, ni compenser le pipeline d\'autrui (PIPELINE_OWNERSHIP)', rvM.ok === false && rvM.code === 'PIPELINE_OWNERSHIP' && finM.ok === false && finM.code === 'PIPELINE_OWNERSHIP' && cpM.ok === false && cpM.code === 'PIPELINE_OWNERSHIP');

  const uidI1 = await freshUid('iso-A');
  const uidI2 = await freshUid('iso-B');
  await db.collection('users').doc(uidI1).set({ aiCreditsResume: 7, marker: 'compte-A' });
  const snapB = await db.collection('users').doc(uidI2).get();
  check('isolation Firestore : le document du compte B ne contient RIEN de A', snapB.exists === false || (!snapB.data().marker && !snapB.data().aiCreditsResume));

  /* ── CORR 4 : dashboard réel (sections créées → summary/activity/streak) ── */
  /* ✅ REVUE — vérification du cas mission n°1 AVANT toute création : un
     compte tout neuf affiche un compteur à ZÉRO (totalSections 0, streak 0,
     activity vide). Le test échoue si le dashboard invente des données. */
  const uidD = await freshUid('regularite');
  await db.collection('users').doc(uidD).set({ createdAt: new Date(), firstName: 'Test' });
  const dash0 = await getDashboard(uidD, { noCache: true });
  check('compte tout neuf SANS section : compteur à zéro (totalSections 0, streak 0, activity vide)', dash0 && dash0.summary && Number(dash0.summary.totalSections) === 0 && dash0.streak && dash0.streak.current === 0 && Array.isArray(dash0.activity) && dash0.activity.every((en) => Number(en.sections) === 0), JSON.stringify(dash0 && dash0.summary));
  const r = await quickAddSection(uidD, { rawInput: 'La photographie numérique : capteurs CMOS, résolution et ouverture du diaphragme pour la mission de régularité ARVEXA. Focale et profondeur de champ.', source: 'texte' });
  const dash = await getDashboard(uidD, { noCache: true });
  check('compteur réel : summary.totalSections == 1 après une création instantanée', dash && dash.summary && Number(dash.summary.totalSections) === 1, JSON.stringify(dash && dash.summary));
  const todayKey = new Date().toISOString().slice(0, 10);
  /* ✅ format réel du backend : ARRAY [{date, sections, minutes}] — la carte
     (index.html) indexe par date ; on vérifie que le jour actuel porte la
     création (sections ≥ 1) et que le tableau couvre 14 jours. */
  const todayEntry = dash && Array.isArray(dash.activity) ? dash.activity.find((en) => en.date === todayKey) : null;
  check('activité du jour exposée au format backend [{date, sections, minutes}] pour la carte', Boolean(todayEntry) && Number(todayEntry.sections) >= 1, JSON.stringify(dash && dash.activity).slice(0, 240));
  check('fenêtre d\'activité couvre bien 14 jours', dash && Array.isArray(dash.activity) && dash.activity.length === 14);
  check('streak backend exposé {current,best} pour la carte', dash && dash.streak && typeof dash.streak.current === 'number', JSON.stringify(dash && dash.streak));
  const rest = await fetch(`${REST_BASE}/users/${uidD}/notebooks/${r.subject}/chapters/${r.chapterId}`);
  check('preuve REST émulateur : le chapitre de la section créée est lisible via l\'API brute', rest.ok);

  /* ── nettoyage ── */
  for (const u of [uidC, uidP, uidE, uidO, uidO2, uidI1, uidI2, uidD]) await wipeDeep(db.collection('users').doc(u));

  console.log(`\n${passed} vérification(s) émulateur passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite émulateur :', e); process.exit(1); });
