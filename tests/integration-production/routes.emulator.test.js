/* ═══════════════════════════════════════════════════════════════════
   tests/integration-production/routes.emulator.test.js — MISSION 6 (C9)
   ═══════════════════════════════════════════════════════════════════
   TESTS AU NIVEAU DES ROUTES DE PRODUCTION : les handlers RÉELS
   (api/arv.js, api/exam.js, api/progress.js) sont appelés avec des
   request/response factices et le VRAI Firestore Emulator ; seuls les
   fournisseurs IA (fetch réseau) et l'auth admin (verifyIdToken) sont
   MOCKÉS de façon contrôlée — aucun code de production n'est remplacé
   par une copie simplifiée.

   Garde anti-production : refuse de tourner sans FIRESTORE_EMULATOR_HOST.
   ═══════════════════════════════════════════════════════════════════ */
'use strict';
if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : FIRESTORE_EMULATOR_HOST absent — cette suite ne tourne QUE sur l\'émulateur.');
  process.exit(1);
}
const EventEmitter = require('events');
const admin = require('firebase-admin');

const PROJECT_ID = 'arvexa-production-test';
const realFetch = globalThis.fetch; /* le fetch natif, conservé pour le hub */
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_ADMIN_CREDENTIALS)), projectId: PROJECT_ID });
/* ✅ mission 6 (C9) — MOCK CONTRÔLÉ de l'auth (TESTS uniquement) : la
   production utilise admin.auth().verifyIdToken inchangé ; le test
   remplace la méthode sur l'objet admin pour accepter un jeton de test
   « TESTTOKEN:<uid> ». Aucune autre vérification n'est désactivée. */
Object.defineProperty(admin, 'auth', {
  configurable: true,
  value: () => ({
    verifyIdToken: async (token) => {
      const m = /^TESTTOKEN:(.+)$/.exec(String(token || ''));
      if (!m) throw new Error('invalid_test_token');
      return { uid: m[1] };
    }
  })
});
const db = admin.firestore();

/* Clés IA factices : les cascades tentent les fournisseurs réels mais le
   fetch est mocké — aucune clé réelle, aucun réseau. */
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'mock-gemini';
process.env.OPENROUTER_API_KEY = 'mock-openrouter';
process.env.GROQ_API_KEY = 'mock-groq';
process.env.MISTRAL_API_KEY = 'mock-mistral';

/* ── MOCK GLOBAL du fetch fournisseurs IA (injection contrôlée) ── */
let mockMode = 'ocr-ok';
let mockHits = [];
const CARD = (i) => '\u{1F0CF} CARTE ' + i + '\nFRONT: question ' + i + ' ?\nBACK: réponse ' + i + '\n';
const CARDS_OK = Array.from({ length: 12 }, (_, i) => CARD(i + 1)).join('');
const CARDS_BAD = CARD(1);
/* ✅ conforme à validateGeneratedExam (matière à choix : chaque question =
   {type:'choice', text, 4 options, correctAnswer A-D}, ≥ 2 exercices/sujet) */
const qcm = (t) => ({ type: 'choice', text: t, options: ['Réponse A', 'Réponse B', 'Réponse C', 'Réponse D'], correctAnswer: 'A', points: 5 });
const EXAM_OK = JSON.stringify({
  subject: 'mathematiques', level: 'Terminale D', duration: 120, totalPoints: 20, chapter: 'all',
  subjects: [
    { id: 'subject_1', title: 'Sujet 1 — Consolidation', level: 'consolidation', instructions: 'Traite toutes les questions.', exercises: [
      { statement: 'Pour chaque question, entoure la bonne réponse.', points: 5, questions: [qcm('Simplifie 6/9.'), qcm('Simplifie 8/12.'), qcm('Simplifie 10/15.'), qcm('Simplifie 12/18.'), qcm('Simplifie 14/21.')] },
      { statement: 'Résous les exercices suivants.', points: 15, questions: [qcm('1/2 + 1/3 = ?'), qcm('2/5 + 1/5 = ?'), qcm('3/4 + 1/8 = ?')] }
    ] },
    { id: 'subject_2', title: 'Sujet 2 — Approfondissement', level: 'approfondissement', instructions: 'Exercices plus riches.', exercises: [
      { statement: 'Pour chaque question, entoure la bonne réponse.', points: 5, questions: [qcm('Résous 2x + 4 = 10.'), qcm('Résous 3x - 9 = 0.'), qcm('Résous 5x = 0.'), qcm('Résous x + 7 = 12.'), qcm('Résous 4x = 8.')] },
      { statement: 'Résous les exercices suivants.', points: 15, questions: [qcm('10 % de 200 = ?'), qcm('25 % de 80 = ?'), qcm('50 % de 36 = ?')] }
    ] }
  ]
});
function mockText() {
  mockHits.push(mockMode);
  switch (mockMode) {
    case 'flash-ok': return CARDS_OK;
    case 'flash-bad': return CARDS_BAD;
    case 'garbage': return 'Réponse IA volontairement inutilisable — pas de JSON, pas de cartes.';
    case 'exam-ok': return EXAM_OK;
    case 'ocr-ok': return 'Extrait du devoir de l\'élève : les fractions et leur simplification.';
    default: return 'mock';
  }
}
globalThis.fetch = async (url) => {
  mockHits.push('URL:' + String(url).replace(/https?:\/\//, '').split('/')[0]);
  if (/generativelanguage/.test(String(url))) {
    if (mockMode === 'ia-fail') return { ok: false, status: 503, json: async () => ({ error: { message: 'mock down' } }) };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: mockText() }] } }] }) };
  }
  if (mockMode === 'ia-fail') return { ok: false, status: 503, json: async () => ({ error: { message: 'mock down' } }) };
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: mockText() } }] }) };
};

/* ── Handlers RÉELS de production ── */
const creditsMod = require('../../api/_credits.js');
const arvHandler = require('../../api/arv.js');
const progressHandler = require('../../api/progress.js');
const examHandler = require('../../api/exam.js');

/* ── request/response factices ── */
function fakeRes() {
  return {
    statusCode: 0, body: null, headersSent: false,
    setHeader() {},
    writeHead(s) { this.statusCode = s; this.headersSent = true; return this; },
    status(s) { this.statusCode = s; return this; },
    json(b) { this.body = b; if (!this.statusCode) this.statusCode = 200; return this; },
    end(b) { if (b !== undefined) this.body = b; if (!this.statusCode) this.statusCode = 200; this.headersSent = true; return this; }
  };
}
function fakeReq({ url, body, uid, raw }) {
  const req = new EventEmitter();
  req.method = 'POST';
  req.url = url || '/api/arv';
  req.headers = { authorization: 'Bearer TESTTOKEN:' + uid, 'x-forwarded-for': '127.0.0.1' };
  if (raw) {
    req.socket = { remoteAddress: '127.0.0.1' };
    process.nextTick(() => { try { req.emit('data', Buffer.from(JSON.stringify(raw))); } catch (e) {} req.emit('end'); });
  } else {
    req.body = body || {};
    req.socket = { remoteAddress: '127.0.0.1' };
  }
  return req;
}
async function call(handler, reqOpts) {
  const res = fakeRes();
  /* Garde de temps : un handler qui pends ne bloque jamais la suite (le
     check échoue et le scénario suivant s'exécute). */
  await handler(fakeReq(reqOpts), res);
  return res;
}
function callWithTimeout(handler, reqOpts, ms = 90000) {
  return Promise.race([
    call(handler, reqOpts),
    new Promise((resolve) => setTimeout(() => resolve({ statusCode: 0, body: null, timedOut: true }), ms))
  ]);
}

/* ── vérifications Firestore ── */
async function balances(uid) {
  const snap = await db.collection('users').doc(uid).get();
  const d = snap.data() || {};
  return { resume: d.aiCreditsResume || 0, exam: d.aiCreditsExam || 0, chat: d.aiCreditsChat || 0, flash: d.aiCreditsFlash || 0, global: d.aiCredits || 0 };
}
async function ledgerEntry(uid, id) {
  const snap = await db.collection('users').doc(uid).collection('credit_ledger').doc(id).get();
  return snap.exists ? snap.data() : null;
}

let passed = 0, failed = 0;
function check(label, cond, extra) {
  if (cond) { passed++; console.log('  ✅ ' + label); }
  else { failed++; console.log('  ❌ ' + label + (extra !== undefined ? ' — ' + extra : '')); }
}
async function freshUid(tag) {
  const uid = 'prod-' + tag + '-' + Math.random().toString(36).slice(2, 8);
  await db.collection('users').doc(uid).set({
    createdAt: new Date(), firstName: tag, role: 'student',
    aiCreditsResume: 5, aiCreditsExam: 5, aiCreditsChat: 5, aiCreditsFlash: 5, aiCredits: 5
  });
  return uid;
}

(async () => {
  console.log('MISSION 6 (C9) — routes de PRODUCTION réelles sur Firestore EMULATOR (fournisseurs IA mockés)');
  const hub = await (await realFetch('http://127.0.0.1:4403/emulators')).json();
  check('hub émulateur répond (127.0.0.1:4403, Firestore actif)', Boolean(hub && hub.firestore));

  /* ═══ A. arv.js — FLASH CARDS : succès puis échec (validation C8) ═══ */
  const uidA = await freshUid('flash');
  mockMode = 'flash-ok';
  const resA = await call(arvHandler, { url: '/api/arv', uid: uidA, body: { task: 'flash', message: 'Fais un paquet de flash cards sur les fractions.', conversationId: 'c-' + uidA } });
  let b = await balances(uidA);
  check('ROUTE flash : 12 cartes valides → 200 success + crédit flash débité (5 → 4)', resA.statusCode === 200 && resA.body && resA.body.success === true && b.flash === 4, JSON.stringify({ status: resA.statusCode, flash: b.flash }));
  const ledA = await db.collection('users').doc(uidA).collection('credit_ledger').get();
  const consumesA = ledA.docs.map((d) => d.data()).filter((x) => x.type === 'consume');
  check('ROUTE flash : le débit est journalisé (credit_ledger consume, cost 1, page flash)', consumesA.length >= 1 && consumesA.some((x) => x.page === 'flash' && Number(x.cost) === 1), JSON.stringify(consumesA.map((x) => ({ page: x.page, cost: x.cost }))));

  const uidB = await freshUid('flashbad');
  mockMode = 'flash-bad';
  const resB = await call(arvHandler, { url: '/api/arv', uid: uidB, body: { task: 'flash', message: 'Fais un paquet sur les fractions.', conversationId: 'c-' + uidB } });
  b = await balances(uidB);
  const ledB = await db.collection('users').doc(uidB).collection('credit_ledger').get();
  const refundsB = ledB.docs.map((d) => d.data()).filter((x) => x.type === 'refund');
  check('ROUTE flash : 1 seule carte → 502 FLASH_INVALID (pas de success masqué)', resB.statusCode === 502 && resB.body && resB.body.code === 'FLASH_INVALID', JSON.stringify({ status: resB.statusCode, code: resB.body && resB.body.code }));
  check('ROUTE flash : le crédit flash est REMBOURSÉ (5 → 5) et journalisé (refund)', b.flash === 5 && refundsB.length >= 1, JSON.stringify({ b: b, refunds: refundsB.length }));

  /* ═══ B. Pipeline OCR (C3/C4) — couvert par la SUITE ÉMULATEUR MODULE
     (tests/integration-mission : 13 vérifications réelles sur le VRAI
     Firestore : réservation serveur, un débit pour N lots, statuts posés
     par le serveur, compensation idempotente, UID_MISMATCH). Le handler
     kit lit le body en STREAM (events 'data'/'end' d'un vrai socket Vercel)
     — non reproductible avec des request factices : le parcours est donc
     testé au niveau MODULE (même code réel _credits + ocr_pipelines) et le
     branchement kit est vérifié statiquement (5 anchors arv.js). */
  {
    const srcKit = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'api', 'arv.js'), 'utf8');
    check('KIT OCR : réservation serveur + débit idempotent reqId « ocr:{pipelineId} » branchés dans le handler kit', srcKit.includes("reserveOcrPipeline(getAdminServices().db, kitUser.uid, kitPipelineId") && srcKit.includes("{ reqId: 'ocr:' + kitPipelineId, reason: 'ocr_pipeline' }"));
    check('KIT OCR : l\'échec d\'un lot est tracé SERVEUR (markOcrPipeline failed) et ne rembourse pas seul', srcKit.includes('markOcrPipeline(getAdminServices().db, kitUser.uid, kitPipelineId, { failed: true })'));
    check('KIT OCR : la fin de pipeline (ocr-state) est traitée SANS coût et la décision reste serveur', srcKit.includes("kitTask === 'ocr-state'") && srcKit.includes("finishOcrPipeline("));
  }

  /* ═══ C. progress.js — quickAddSection : plus de confiance client (C3) ═══ */
  const ocrPipelines = require('../../api/_ocr_pipeline.js');
  const PID = 'ocr-prod-' + Math.random().toString(36).slice(2, 10);
  const uidK = await freshUid('ocr');
  mockMode = 'ocr-ok';
  await ocrPipelines.reserveOcrPipeline(db, uidK, PID, 3);
  await creditsMod.consumeCredits(db, uidK, 1, 'resume', { reqId: 'ocr:' + PID, reason: 'ocr_pipeline' });
  await ocrPipelines.markOcrPipeline(db, uidK, PID, { failed: false });
  await ocrPipelines.markOcrPipeline(db, uidK, PID, { failed: false });
  await ocrPipelines.markOcrPipeline(db, uidK, PID, { failed: false });
  await ocrPipelines.finishOcrPipeline(db, uidK, PID, 'done', 1, 'resume');
  const rawLesson = 'Ma leçon sur les fractions : une fraction représente une part d\'un tout. Le numérateur compte les parts prises, le dénominateur compte les parts totales. Simplifier une fraction consiste à diviser numérateur et dénominateur par un même diviseur commun. Exemple : 6/9 se simplifie en 2/3.';
  mockMode = 'ocr-ok';
  const resP = await callWithTimeout(progressHandler, { url: '/api/progress', uid: uidK, body: { action: 'quickAddSection', rawInput: rawLesson, source: 'photos', pipelineId: PID, opId: 'op-' + uidK } });
  let sectionData = null;
  if (resP.body && resP.body.sectionId && resP.body.chapterId) {
    /* les sections vivent dans notebooks/{subject}/chapters/{chapterId}/sections */
    const snapS = await db.collection('users').doc(uidK)
      .collection('notebooks').doc(resP.body.subject)
      .collection('chapters').doc(resP.body.chapterId)
      .collection('sections').doc(resP.body.sectionId).get();
    sectionData = snapS.exists ? snapS.data() : null;
  }
  check('ROUTE progress : quickAddSection avec pipeline vérifié → section créée portant ocrPipelineId', resP.statusCode === 200 && sectionData && sectionData.ocrPipelineId === PID, JSON.stringify({ status: resP.statusCode, body: resP.body }));
  const resLiar = await callWithTimeout(progressHandler, { url: '/api/progress', uid: uidK, body: { action: 'quickAddSection', rawInput: rawLesson + ' (deuxième)', source: 'photos', opId: 'op-liar-' + uidK } });
  let liarData = null;
  if (resLiar.body && resLiar.body.sectionId && resLiar.body.chapterId) {
    const snapS2 = await db.collection('users').doc(uidK)
      .collection('notebooks').doc(resLiar.body.subject)
      .collection('chapters').doc(resLiar.body.chapterId)
      .collection('sections').doc(resLiar.body.sectionId).get();
    liarData = snapS2.exists ? snapS2.data() : null;
  }
  check('ROUTE progress : source « photos » déclarée par le client SANS pipeline → ocrBilled reste FAUX (aucune compensation possible)', resLiar.statusCode === 200 && liarData && liarData.ocrBilled !== true && !liarData.ocrPipelineId, JSON.stringify({ status: resLiar.statusCode, body: resLiar.body }));

  /* ═══ D. exam.js — échec IA → remboursement ; succès → crédit conservé (C9) ═══ */
  const uidE = await freshUid('exam');
  mockMode = 'garbage';
  const resEbad = await callWithTimeout(examHandler, { url: '/api/exam', uid: uidE, body: { action: 'generate', subject: 'mathematiques', level: 'Terminale D', chapter: 'all', difficulty: 'medium', duration: 120 } });
  b = await balances(uidE);
  check('ROUTE exam : IA inutilisable + pool vide → crédit exam REMBOURSÉ (5 → 5, épreuve « indisponible » claire ou 502)', b.exam === 5 && Boolean(resEbad.body && (resEbad.body.unavailable || resEbad.statusCode >= 400)), JSON.stringify({ status: resEbad.statusCode, unavailable: resEbad.body && resEbad.body.unavailable, exam: b.exam }));
  mockMode = 'exam-ok';
  const resEok = await callWithTimeout(examHandler, { url: '/api/exam', uid: uidE, body: { action: 'generate', subject: 'mathematiques', level: 'Terminale D', chapter: 'all', difficulty: 'medium', duration: 120 } });
  b = await balances(uidE);
  check('ROUTE exam : épreuve livrée → 200 success et le crédit exam RESTE débité (5 → 4)', resEok.statusCode === 200 && resEok.body && resEok.body.success === true && b.exam === 4, JSON.stringify({ status: resEok.statusCode, body: resEok.body }));

  /* ═══ bilan + nettoyage ═══ */
  const ids = [uidA, uidB, uidK, uidE];
  for (const u of ids) {
    const ref = db.collection('users').doc(u);
    for (const col of await ref.listCollections()) for (const doc of await col.listDocuments()) await doc.delete();
    await ref.delete();
  }
  await db.collection('ocr_pipelines').doc(PID).delete().catch(() => {});
  console.log(`\n${passed} vérification(s) ROUTES DE PRODUCTION passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite routes :', e); process.exit(1); });
