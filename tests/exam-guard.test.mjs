// tests/exam-guard.test.mjs
// ═══════════════════════════════════════════════════════════════════
// ✅ v10.17 (revue DT) — LA MATRICE EXIGÉE POUR LE GARDE-FOU 55 s :
//    1. déclenchement RÉEL du délai (ARVEXA_DEADLINE_MS réduit, variable de
//       test uniquement) pendant un pendage authentique du handler ;
//    2. le 503 est écrit UNE SEULE fois (compteurs d'écriture de la couche
//       HTTP, pas seulement « pas d'exception ») ;
//    3. les traitements tardifs (succès OU erreur, après le 503) ne peuvent
//       PAS modifier la réponse déjà envoyée ;
//    4. fin normale AVANT le délai → aucune interference (pas de 503 tardif) ;
//    5. le timer est correctement désarmé (disarm() avant/après échéance).
//    L'ancien test « pré-envoyait simplement un 503 » est remplacé par ces
//    tests qui EXÉCUTENT le vrai mécanisme via le handler réel.
//
// 🔒 Sans réseau : le module « firebase-admin » est remplacé par une version
//    factice injectée dans le cache require() (exam.js est en CommonJS), et
//    Firestore par un double en mémoire (tests/fakes/fake-firestore.mjs).
//    auth().verifyIdToken() est CONTROLLÉ PAR LE TEST : la promesse reste
//    pendante jusqu'à resolution volontaire — c'est le pendage réel que le
//    garde-fou existe pour traiter.
// ═══════════════════════════════════════════════════════════════════
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mockRes, sleep } from './helpers.mjs';
import { createFakeDb, createFakeAdmin } from './fakes/fake-firestore.mjs';

const require = createRequire(import.meta.url);
const exam = require('../api/exam.js');

// ─── Injection du firebase-admin factice (AVANT tout appel au handler) ───
const fakeDb = createFakeDb({
  'users/u_test': { fullName: 'Élève Test' },
  'users/u_late': { aiCreditsExam: 1, aiCredits: 0 }
});
const { fake: fakeAdmin, control } = createFakeAdmin({ db: fakeDb });
const adminPath = require.resolve('firebase-admin');
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: fakeAdmin
};

// ─── Variables d'environnement propres à chaque test ───
const PROVIDER_KEYS = ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY',
  'MISTRAL_API_KEY', 'KADO_API_KEY', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'];
const ENV_KEYS = [...PROVIDER_KEYS, 'ARVEXA_DEADLINE_MS', 'FIREBASE_ADMIN_CREDENTIALS',
  'SASPAY_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'APP_ORIGIN'];
let savedEnv = null;

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  process.env.FIREBASE_ADMIN_CREDENTIALS = '{}'; // getAdminServices exige la présence
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ═══════════ 0. config + robustesse (conservés v10.16) ═══════════

test('exam : maxDuration = 60 s (plafond réel du plan Vercel)', () => {
  assert.deepEqual(exam.config, { maxDuration: 60 });
});

test('exam : GET sans origine connue → méthode/405 ou 401/403 (jamais de crash)', async () => {
  const res = mockRes();
  await assert.doesNotReject(
    () => exam({ method: 'GET', headers: {}, body: null }, res)
  );
  assert.ok([400, 401, 403, 404, 405].includes(res.statusCode),
    `statut inattendu : ${res.statusCode}`);
});

test('exam : réponse déjà envoyée (client répondu) → le handler ne lève pas', async () => {
  const res = mockRes();
  res.status(503).json({ code: 'DEADLINE_EXCEEDED' });
  await assert.doesNotReject(
    () => exam({ method: 'POST', headers: {}, body: { action: 'generate' } }, res)
  );
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
  assert.equal(res._statusCalls, 1, 'aucune seconde écriture au client');
});

test('exam : POST sans jeton → 401 AUTH_REQUIRED, une seule écriture', async () => {
  const res = mockRes();
  await exam({ method: 'POST', headers: {}, body: { action: 'generate' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'AUTH_REQUIRED');
  assert.equal(res._statusCalls, 1);
});

// ═══════════ 1-2-5. MÉCANISME RÉEL armExamDeadline ═══════════

test('armExamDeadline : échéance réelle → 503 DEADLINE_EXCEEDED écrit UNE seule fois', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60'; // délai réduit — variable de test uniquement
  const res = mockRes();
  const disarm = exam._internal.armExamDeadline(res);
  await sleep(220); // > 60 ms : le timer RÉEL tire
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
  assert.equal(res.body.retryAfter, 30);
  assert.equal(res._statusCalls, 1, 'UNE seule écriture status()');
  assert.equal(res._jsonCalls, 1, 'UNE seule écriture json()');
  // Désarmement APRÈS échéance : no-op — ne réécrit jamais
  disarm();
  await sleep(60);
  assert.equal(res._statusCalls, 1);
  assert.equal(res.statusCode, 503);
});

test('armExamDeadline : disarm() AVANT échéance → timer neutralisé, aucune écriture', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60';
  const res = mockRes();
  const disarm = exam._internal.armExamDeadline(res);
  disarm(); // le traitement a fini normalement → désarmement
  await sleep(220); // bien au-delà de l'échéance
  assert.equal(res.statusCode, null, 'aucun 503 ne part après désarmement');
  assert.equal(res.body, null);
  assert.equal(res._statusCalls, 0);
});

test('armExamDeadline : réponse déjà envoyée à l\u2019échéance → le garde n\u2019écrit PAS', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60';
  const res = mockRes();
  res.status(200).json({ success: true }); // le traitement a répondu avant l'échéance
  const disarm = exam._internal.armExamDeadline(res);
  await sleep(220); // le timer tire, voit la réponse déjà partie, n'écrit pas
  assert.equal(res.statusCode, 200, 'la réponse normale est préservée');
  assert.deepEqual(res.body, { success: true });
  assert.equal(res._statusCalls, 1, 'le garde n\u2019a rien ajouté');
  disarm();
});

// ═══════════ 3. TRAITEMENTS TARDIFS — succès après le 503 ═══════════

test('cycle réel : pendage auth → 503 du garde → traitement tardif absorbé (réponse intacte)', async () => {
  process.env.ARVEXA_DEADLINE_MS = '150';
  const res = mockRes();
  const req = {
    method: 'POST',
    headers: { authorization: 'Bearer jeton-de-test', 'x-forwarded-for': '10.7.0.1' },
    body: { action: 'listExams' }
  };
  // PAS d'await : le handler réel est bloqué dans verifyIdToken (pendage auth)
  const p = exam(req, res);
  await sleep(380); // > 150 ms : le garde tire PENDANT le pendage réel
  assert.equal(res.statusCode, 503, 'le 503 du délai est parti vers le client');
  assert.equal(res.body.code, 'DEADLINE_EXCEEDED');
  assert.equal(res._statusCalls, 1);

  // Le traitement tardif se termine : le test résout le jeton pendu.
  // listExams ira jusqu'au 200 → l'enveloppe doit l'ABSORBER sans lever.
  control.resolveVerify({ uid: 'u_test' });
  await assert.doesNotReject(() => p); // JAMAIS de ERR_HTTP_HEADERS_SENT
  assert.equal(res.statusCode, 503, 'le traitement tardif n\u2019a PAS modifié le statut');
  assert.equal(res.body.code, 'DEADLINE_EXCEEDED', 'le corps du 503 reste intact');
  assert.equal(res._statusCalls, 1, 'le 200 tardif n\u2019est jamais arrivé au client');
});

// ═══════════ 3bis. TRAITEMENT TARDIF EN ÉCHEC + COHÉRENCE CRÉDITS ═══════════

test('cycle réel : génération échouée APRÈS le 503 → réponse intacte ET crédit « exam » remboursé', async () => {
  process.env.ARVEXA_DEADLINE_MS = '150';
  fakeDb._set('users/u_late', { aiCreditsExam: 1, aiCredits: 0 });
  const res = mockRes();
  const req = {
    method: 'POST',
    headers: { authorization: 'Bearer jeton-de-test', 'x-forwarded-for': '10.7.0.2' },
    body: { action: 'generate', subject: 'mathematiques', level: 'Terminale D', chapter: 'Nombres complexes', duration: 60 }
  };
  const p = exam(req, res);
  await sleep(380); // le 503 part pendant que la génération pend au jeton
  assert.equal(res.statusCode, 503);
  assert.equal(res._statusCalls, 1);

  // Débit attendu pendant la fenêtre : aiCreditsExam 1 → 0 (mode crédits)
  control.resolveVerify({ uid: 'u_late' });
  await assert.doesNotReject(() => p);
  assert.equal(res.statusCode, 503, 'l\u2019échec tardif n\u2019a PAS modifié la réponse');
  assert.equal(res._statusCalls, 1);

  // ✅ cohérence crédits (revue DT) : l'épreuve n'a pas été servie (503 parti,
  // erreur interne ensuite) → le crédit débité est REMBOURSÉ, exactement une fois.
  const u = fakeDb._get('users/u_late');
  assert.equal(u.aiCreditsExam, 1, 'crédit « exam » restitué (aucune épreuve livrée)');
  assert.equal(u.aiCredits, 0, 'réserve globale héritée intacte');
  // Le quota gratuit du jour n'a jamais été touché (mode crédits, pas de réservation)
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(fakeDb._get(`users/u_late/examUsage/${today}`), undefined,
    'aucun compteur gratuit consommé en mode crédits');
});

// ═══════════ 4. FIN NORMALE AVANT LE DÉLAI + désarmement ═══════════

test('cycle réel : fin normale avant le délai → 200, et le timer désarmé ne tire jamais', async () => {
  process.env.ARVEXA_DEADLINE_MS = '120';
  control.instantUser = { uid: 'u_test' }; // jeton résolu immédiatement (pas de pendage)
  try {
    const res = mockRes();
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer jeton-de-test', 'x-forwarded-for': '10.7.0.3' },
      body: { action: 'listExams' }
    };
    await exam(req, res); // finit AVANT l'échéance
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res._statusCalls, 1);

    await sleep(320); // bien au-delà du délai : disarm() (finally) a neutralisé le timer
    assert.equal(res.statusCode, 200, 'AUCUN 503 tardif après une fin normale');
    assert.equal(res._statusCalls, 1);
  } finally {
    control.instantUser = null; // retour au mode pendage contrôlé
  }
});

test('cycle réel : 401 rapide (sans jeton) → disarm dans finally, aucun 503 tardif', async () => {
  process.env.ARVEXA_DEADLINE_MS = '60';
  const res = mockRes();
  await exam({ method: 'POST', headers: {}, body: { action: 'generate' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'AUTH_REQUIRED');
  await sleep(220);
  assert.equal(res.statusCode, 401, 'le timer désarmé n\u2019écrase pas le 401');
  assert.equal(res._statusCalls, 1);
});

// ═══════════ 5bis. IDEMPOTENCE DU REMBOURSEMENT (pas de double crédit) ═══════════

test('cohérence crédits : remboursement unique — les chemins d\u2019échec ne cumulent pas', async () => {
  process.env.ARVEXA_DEADLINE_MS = '150';
  fakeDb._set('users/u_refund_once', { aiCreditsExam: 1, aiCredits: 0 });
  const res = mockRes();
  // Mode entraînement (notebookContext) → échec → 502 + remboursement.
  // Les DEUX chemins de remboursement (502 et unavailable) ne doivent pas cumuler.
  const req = {
    method: 'POST',
    headers: { authorization: 'Bearer jeton-de-test', 'x-forwarded-for': '10.7.0.4' },
    body: { action: 'generate', subject: 'mathematiques', level: 'Terminale D', chapter: 'Nombres complexes', duration: 60, notebookContext: { chapterId: 'chap1', chapterTitle: 'Nombres complexes' } }
  };
  const p = exam(req, res);
  await sleep(380);
  assert.equal(res.statusCode, 503);
  control.resolveVerify({ uid: 'u_refund_once' });
  await assert.doesNotReject(() => p);
  const u = fakeDb._get('users/u_refund_once');
  assert.equal(u.aiCreditsExam, 1, 'remboursé UNE fois (jamais 2)');
});
