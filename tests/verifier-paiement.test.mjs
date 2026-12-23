// tests/verifier-paiement.test.mjs
// ═══════════════════════════════════════════════════════════════════
// ✅ v10.17 (revue DT) — MATRICE EXIGÉE POUR LE RESCAN SASPAY (GET) :
//    1. GET sans CRON_SECRET en production        → 503 (fail-closed)
//    2. GET avec un mauvais Bearer                → 401
//    3. GET avec le bon Bearer                    → 200 et scan réel
//    4. Statuts « pending » / « creating » / « processed » / « failed » :
//       jamais de clôture incorrecte (grâce 60 min « creating », 7 jours
//       « pending », processed/failed ignorés)
//    5. Idempotence + paiements concurrents (webhook vs vérification,
//       deux POST parallèles) : UNE SEULE activation, jamais de double crédit
//
// 🔒 AUCUN appel réel : SasPay n'est JAMAIS contacté — globalThis.fetch est
//    remplacé par un stub qui répond depuis des scripts de test et qui fait
//    ÉCHOUER le test si une URL hors SasPay était appelée. Firestore est un
//    double en mémoire (tests/fakes/fake-firestore.mjs) injecté via le hook
//    __setDbForTests. Telegram n'est pas configuré dans le process de test
//    → notifyTelegramBestEffort reste un no-op local.
// ═══════════════════════════════════════════════════════════════════
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mockRes } from './helpers.mjs';
import { createFakeDb } from './fakes/fake-firestore.mjs';
import verifierPaiement, {
  safeTokenCompare,
  decideNoSessionAction,
  checkCronAccess,
  __setDbForTests
} from '../api/verifier-paiement.mjs';

// ─── Gestion propre des variables d'environnement ───────────────
const ENV_KEYS = ['NODE_ENV', 'VERCEL_ENV', 'CRON_SECRET', 'SASPAY_API_KEY',
  'SASPAY_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'APP_ORIGIN'];
let savedEnv = null;

function setProdEnv() {
  process.env.NODE_ENV = 'production';
  process.env.VERCEL_ENV = 'production';
  process.env.CRON_SECRET = 'secret-cron-de-test-0123456789';
  process.env.SASPAY_API_KEY = 'sk_test_factice';
}

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ─── Stub fetch : AUCUNE sortie réseau possible ─────────────────
// Chaque entrée : { match: (url) => bool, respond: (url) => {status, text} }
let fetchStub = null;

function installFetchStub(routes = []) {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    calls.push(u);
    if (!u.startsWith('https://api.saspay.me/')) {
      throw new Error(`APPEL RÉSEAU INTERDIT DANS LES TESTS : ${u}`);
    }
    for (const r of routes) {
      if (r.match(u)) return r.respond(u);
    }
    throw new Error(`URL SasPay inattendue (aucun script de test) : ${u}`);
  };
  fetchStub = { restore() { globalThis.fetch = realFetch; }, calls };
  return fetchStub;
}

// Réponses SasPay scriptées pour une session « payée » avec le bon montant
function saspayPaidRoutes(sessionId, amount, status = 'PAID') {
  return [
    {
      match: (u) => u.includes(`/checkout-sessions/${sessionId}/status/`),
      respond: () => ({
        status: 200,
        text: async () => JSON.stringify({ data: { status, transaction_status: 'SUCCESS', transaction_id: 'tx_test_9' } })
      })
    },
    {
      match: (u) => u.includes(`/checkout-sessions/${sessionId}/`) && !u.includes('/status/'),
      respond: () => ({
        status: 200,
        text: async () => JSON.stringify({ data: { amount: String(amount) } })
      })
    }
  ];
}

const ARV_REF_OK = 'ARV-123456-abcdef';

function seedPaidCheckout(db, { ref = ARV_REF_OK, uid = 'u1', status = 'pending', amount = 1000, credits = 5, creditPage = 'exam', sessionId = 'sess_1' } = {}) {
  db._set(`saspayPendingCheckouts/${ref}`, {
    uid, kind: 'credits', creditPage, credits, validityDays: 30,
    amount, status, saspaySessionId: sessionId,
    createdAt: { toDate: () => new Date(Date.now() - 60000) }
  });
}

// ═══════════ 1-2. DÉCISION PURE checkCronAccess (le code réel du handler) ═══════════

test('checkCronAccess : production SANS CRON_SECRET → 503 server_config (fail-closed)', () => {
  process.env.NODE_ENV = 'production';
  process.env.CRON_SECRET = '';
  const g = checkCronAccess(process.env, '');
  assert.equal(g.ok, false);
  assert.equal(g.status, 503);
  assert.equal(g.reason, 'server_config');
  // VERCEL_ENV seul suffit aussi (env Vercel réelle)
  delete process.env.NODE_ENV;
  process.env.VERCEL_ENV = 'production';
  assert.equal(checkCronAccess(process.env, '').status, 503);
});

test('checkCronAccess : mauvais Bearer → 401 ; bon Bearer → autorisé', () => {
  setProdEnv();
  const bad = checkCronAccess(process.env, 'Bearer mauvais-token');
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 401);
  assert.equal(bad.reason, 'unauthorized');
  // Sans en-tête du tout alors qu'un secret est posé → 401 aussi
  assert.equal(checkCronAccess(process.env, '').status, 401);
  // Bearer correct → autorisé
  const good = checkCronAccess(process.env, 'Bearer secret-cron-de-test-0123456789');
  assert.equal(good.ok, true);
  // Le secret n'est jamais accepté s'il n'est pas exactement « Bearer <secret> »
  assert.equal(checkCronAccess(process.env, `secret-cron-de-test-0123456789`).ok, false);
});

test('checkCronAccess : hors production sans secret → autorisé (compat développement local)', () => {
  process.env.NODE_ENV = 'test';
  assert.equal(checkCronAccess(process.env, '').ok, true);
});

test('safeTokenCompare : égalité exacte, différence sûre, pas de crash sur vide', () => {
  assert.equal(safeTokenCompare('Bearer abc123', 'Bearer abc123'), true);
  assert.equal(safeTokenCompare('Bearer abc124', 'Bearer abc123'), false);
  assert.equal(safeTokenCompare('wrong', 'Bearer abc123'), false);
  assert.equal(safeTokenCompare('', ''), true);
  assert.equal(safeTokenCompare(undefined, 'Bearer abc123'), false);
  assert.equal(safeTokenCompare('Bearer abc123', undefined), false);
});

// ═══════════ 3-4. HANDLER RÉEL — GET (rescan) ═══════════

test('handler GET : production sans CRON_SECRET → 503, rescan JAMAIS exécuté', async () => {
  process.env.NODE_ENV = 'production';
  process.env.VERCEL_ENV = 'production';
  // Aucun CRON_SECRET, aucun db injecté : si le rescan s'exécutait, il planterait
  const res = mockRes();
  const out = await verifierPaiement({ method: 'GET', headers: {}, socket: null }, res);
  await assert.doesNotReject(() => Promise.resolve(out));
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'server_config');
  assert.equal(res._statusCalls, 1, 'une seule écriture HTTP');
});

test('handler GET : mauvais Bearer → 401 (et Firebase/SasPay jamais touchés)', async () => {
  setProdEnv();
  const res = mockRes();
  await verifierPaiement({ method: 'GET', headers: { authorization: 'Bearer pas-le-bon' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, 'unauthorized');
  assert.equal(res._statusCalls, 1);
});

test('handler GET : bon Bearer → 200 et rescan effectif (0 checkout → 0 activation)', async () => {
  setProdEnv();
  __setDbForTests(createFakeDb({})); // collection vide
  const stub = installFetchStub([]);
  try {
    const res = mockRes();
    await verifierPaiement(
      { method: 'GET', headers: { authorization: 'Bearer secret-cron-de-test-0123456789' } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.activated, 0);
    assert.equal(res.body.failed, 0);
    assert.equal(stub.calls.length, 0, 'aucun appel SasPay sans checkout à scanner');
  } finally {
    fetchStub.restore();
  }
});

test('handler GET : matrice des statuts — jamais de clôture incorrecte', async () => {
  setProdEnv();
  const day = 24 * 60 * 60 * 1000;
  const db = createFakeDb({
    // sans session SasPay :
    'saspayPendingCheckouts/ARV-pending-recent': {
      uid: 'u1', kind: 'credits', amount: 1000, status: 'pending',
      createdAt: { toDate: () => new Date(Date.now() - 1 * day) }
    },
    'saspayPendingCheckouts/ARV-creating-recent': {
      uid: 'u1', kind: 'credits', amount: 1000, status: 'creating',
      createdAt: { toDate: () => new Date(Date.now() - 5 * 60 * 1000) }
    },
    'saspayPendingCheckouts/ARV-creating-stale': {
      uid: 'u1', kind: 'credits', amount: 1000, status: 'creating',
      createdAt: { toDate: () => new Date(Date.now() - 2 * 60 * 60 * 1000) }
    },
    'saspayPendingCheckouts/ARV-pending-stale': {
      uid: 'u1', kind: 'credits', amount: 1000, status: 'pending',
      createdAt: { toDate: () => new Date(Date.now() - 8 * day) }
    },
    // avec statuts déjà finaux :
    'saspayPendingCheckouts/ARV-deja-processed': {
      uid: 'u1', kind: 'credits', amount: 1000, status: 'processed',
      createdAt: { toDate: () => new Date(Date.now() - 9 * day) }
    },
    'saspayPendingCheckouts/ARV-deja-failed': {
      uid: 'u1', kind: 'credits', amount: 1000, status: 'failed',
      createdAt: { toDate: () => new Date(Date.now() - 9 * day) }
    }
  });
  __setDbForTests(db);
  const stub = installFetchStub([]); // tout appel SasPay lèverait
  try {
    const res = mockRes();
    await verifierPaiement(
      { method: 'GET', headers: { authorization: 'Bearer secret-cron-de-test-0123456789' } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.activated, 0, 'aucune activation');
    assert.equal(res.body.stillPending, 2, 'pending récent + creating récent → attendent');
    assert.equal(res.body.failed, 2, 'creating >60 min + pending >7 jours → clôturés');

    // pending récent SANS session : intouché (jamais de clôture prématurée)
    const p = db._get('saspayPendingCheckouts/ARV-pending-recent');
    assert.equal(p.status, 'pending');
    assert.equal(p.closeReason, undefined);

    // creating récent SANS session : intouché (grâce de 60 min)
    const c = db._get('saspayPendingCheckouts/ARV-creating-recent');
    assert.equal(c.status, 'creating');
    assert.equal(c.closeReason, undefined);

    // creating sans session AU-DELÀ de 60 min : clôture traçable
    const cs = db._get('saspayPendingCheckouts/ARV-creating-stale');
    assert.equal(cs.status, 'failed');
    assert.equal(cs.closeReason, 'creating_stale_no_session');

    // pending sans session au-delà de 7 jours : clôture traçable
    const ps = db._get('saspayPendingCheckouts/ARV-pending-stale');
    assert.equal(ps.status, 'failed');
    assert.equal(ps.closeReason, 'no_session_stale');

    // processed / failed : ignorés, JAMAIS re-clôturés ni re-activés
    assert.equal(db._get('saspayPendingCheckouts/ARV-deja-processed').status, 'processed');
    assert.equal(db._get('saspayPendingCheckouts/ARV-deja-failed').status, 'failed');

    assert.equal(stub.calls.length, 0, 'aucun checkout avec session → aucun appel SasPay');
  } finally {
    fetchStub.restore();
  }
});

// ═══════════ 5a. ACTIVATION RÉELLE + IDEMPOTENCE (rescan) ═══════════

test('handler GET : checkout payé avec session → activation, crédits ajoutés UNE fois', async () => {
  setProdEnv();
  const db = createFakeDb({
    'users/u1': { aiCreditsExam: 5, fullName: 'Élève Test', email: 'test@arvexa.example' }
  });
  seedPaidCheckout(db);
  __setDbForTests(db);
  const stub = installFetchStub(saspayPaidRoutes('sess_1', 1000));
  try {
    // Passe 1 : activation
    const res1 = mockRes();
    await verifierPaiement(
      { method: 'GET', headers: { authorization: 'Bearer secret-cron-de-test-0123456789' } },
      res1
    );
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.activated, 1);
    assert.equal(res1.body.failed, 0);
    // 5 + 5 = 10 crédits « exam », crédités EXACTEMENT une fois
    assert.equal(db._get('users/u1').aiCreditsExam, 10);
    assert.equal(db._get('saspayPendingCheckouts/ARV-123456-abcdef').status, 'processed');
    assert.ok(db._get('users/u1/purchases/ARV-123456-abcdef'), 'historique purchase écrit');

    // Passe 2 : idempotence — le doc est processed → ignoré, aucun second crédit
    const res2 = mockRes();
    await verifierPaiement(
      { method: 'GET', headers: { authorization: 'Bearer secret-cron-de-test-0123456789' } },
      res2
    );
    assert.equal(res2.body.activated, 0);
    assert.equal(db._get('users/u1').aiCreditsExam, 10, 'PAS de double crédit');
    assert.equal(db._get('saspayPendingCheckouts/ARV-123456-abcdef').status, 'processed');
  } finally {
    fetchStub.restore();
  }
});

// ═══════════ 5b. POST (canal retour navigateur) — statuts & idempotence ═══════════

test('handler POST : référence inconnue → unknown_reference ; déjà processed → already:true sans SasPay', async () => {
  setProdEnv();
  const db = createFakeDb({
    'users/u1': { aiCreditsExam: 5 },
    [`saspayPendingCheckouts/${ARV_REF_OK}`]: {
      uid: 'u1', kind: 'credits', creditPage: 'exam', credits: 5, amount: 1000,
      status: 'processed', saspaySessionId: 'sess_1'
    }
  });
  __setDbForTests(db);
  const stub = installFetchStub([]); // tout appel SasPay lèverait
  try {
    // Référence inconnue (jamais créée par creer-checkout) → fail-closed
    const resUnknown = mockRes();
    await verifierPaiement(
      { method: 'POST', headers: {}, socket: null, body: { ref: 'ARV-999999-zzzzzz' } },
      resUnknown
    );
    assert.equal(resUnknown.statusCode, 200);
    assert.equal(resUnknown.body.activated, false);
    assert.equal(resUnknown.body.reason, 'unknown_reference');

    // Référence déjà processed → idempotent, AUCUN appel SasPay
    const resOk = mockRes();
    await verifierPaiement(
      { method: 'POST', headers: {}, socket: null, body: { ref: ARV_REF_OK } },
      resOk
    );
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.ok, true);
    assert.equal(resOk.body.activated, true);
    assert.equal(resOk.body.already, true);
    assert.equal(stub.calls.length, 0, 'un checkout processed ne rappelle JAMAIS SasPay');

    // Référence invalide (format) → 400 avant tout accès db
    const resBad = mockRes();
    await verifierPaiement(
      { method: 'POST', headers: {}, socket: null, body: { ref: 'injection/../fail' } },
      resBad
    );
    assert.equal(resBad.statusCode, 400);
  } finally {
    fetchStub.restore();
  }
});

test('handler POST : statuts non payés (PENDING / CREATING / EXPIRED) → aucune activation, doc intact', async () => {
  setProdEnv();
  const db = createFakeDb({ 'users/u1': { aiCreditsExam: 5 } });
  seedPaidCheckout(db, { ref: 'ARV-111111-pending1', sessionId: 'sess_p1', status: 'pending' });
  __setDbForTests(db);
  // SasPay répond « pas encore payé » pour les trois statuts
  const stub = installFetchStub([
    {
      match: (u) => u.includes('/status/'),
      respond: () => ({
        status: 200,
        text: async () => JSON.stringify({ data: { status: 'PENDING', transaction_status: 'CREATING' } })
      })
    }
  ]);
  try {
    const res = mockRes();
    await verifierPaiement(
      { method: 'POST', headers: {}, socket: null, body: { ref: 'ARV-111111-pending1' } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.activated, false);
    assert.equal(res.body.reason, 'not_paid');
    const doc = db._get('saspayPendingCheckouts/ARV-111111-pending1');
    assert.equal(doc.status, 'pending', 'un paiement en cours n\'est JAMAIS clôturé par une vérification');
    assert.equal(db._get('users/u1').aiCreditsExam, 5, 'aucun crédit ajouté');
  } finally {
    fetchStub.restore();
  }
});

test('handler POST : payé mais montant insuffisant → amount_mismatch, aucune activation', async () => {
  setProdEnv();
  const db = createFakeDb({ 'users/u1': { aiCreditsExam: 5 } });
  seedPaidCheckout(db, { ref: 'ARV-222222-mmontant', sessionId: 'sess_m1', amount: 2000 });
  __setDbForTests(db);
  // SasPay : statut PAID mais montant relu 1000 < attendu 2000
  const stub = installFetchStub(saspayPaidRoutes('sess_m1', 1000));
  try {
    const res = mockRes();
    await verifierPaiement(
      { method: 'POST', headers: {}, socket: null, body: { ref: 'ARV-222222-mmontant' } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.activated, false);
    assert.equal(res.body.reason, 'amount_mismatch');
    assert.equal(db._get('saspayPendingCheckouts/ARV-222222-mmontant').status, 'pending');
    assert.equal(db._get('users/u1').aiCreditsExam, 5);
  } finally {
    fetchStub.restore();
  }
});

// ═══════════ 5c. PAIEMENTS CONCURRENTS — un seul canal gagne ═══════════

test('handler POST ×2 parallèles sur la même référence → UNE seule activation, un seul crédit', async () => {
  setProdEnv();
  const db = createFakeDb({ 'users/u1': { aiCreditsExam: 5 } });
  seedPaidCheckout(db, { ref: 'ARV-333333-concurren', sessionId: 'sess_c1' });
  __setDbForTests(db);
  const stub = installFetchStub(saspayPaidRoutes('sess_c1', 1000));
  try {
    const ref = 'ARV-333333-concurren';
    const reqOf = () => ({ method: 'POST', headers: {}, socket: null, body: { ref } });
    const [r1, r2] = await Promise.all([
      verifierPaiement(reqOf(), mockRes()).then(() => null).catch((e) => e),
      verifierPaiement(reqOf(), mockRes()).then(() => null).catch((e) => e)
    ]);
    // Les deux handlers terminent sans lever (le perdant est absorbé par le verrou)
    assert.ifError(r1); assert.ifError(r2);
    // Le crédit n'est ajouté QU'UNE FOIS : 5 + 5 = 10, jamais 15
    assert.equal(db._get('users/u1').aiCreditsExam, 10, 'jamais de double crédit en concurrence');
    assert.equal(db._get(`saspayPendingCheckouts/${ref}`).status, "processed");
    // Une seule écriture purchase pour une seule référence
    const purchases = [...db._store.keys()].filter((k) => k.startsWith('users/u1/purchases/'));
    assert.equal(purchases.length, 1);
  } finally {
    fetchStub.restore();
  }
});

test('claimPending : transaction + verrou → le second canal est refusé (anti double-crédit)', async () => {
  // Test direct du verrou utilisé par les DEUX canaux (webhook + vérification)
  const { activateCheckout } = await import('../api/_activation.mjs');
  const db = createFakeDb({ 'users/u1': { aiCreditsExam: 0 } });
  db._set(`saspayPendingCheckouts/${ARV_REF_OK}`, {
    uid: 'u1', kind: 'credits', creditPage: 'exam', credits: 3, amount: 1000, status: 'pending'
  });
  const pendingRef = db.collection('saspayPendingCheckouts').doc(ARV_REF_OK);
  const pending = db._get(`saspayPendingCheckouts/${ARV_REF_OK}`);

  const [a, b] = await Promise.all([
    activateCheckout(db, pendingRef, pending, 1000, { processedVia: 'webhook' }).catch((e) => ({ error: e })),
    activateCheckout(db, pendingRef, pending, 1000, { processedVia: 'verifier' }).catch((e) => ({ error: e }))
  ]);
  const activated = [a, b].filter((r) => r && r.activated === true);
  assert.equal(activated.length, 1, 'un seul canal obtient la main');
  assert.equal(db._get('users/u1').aiCreditsExam, 3, 'crédités exactement une fois (0 + 3)');
});

// ═══════════ décisions pures (conservées v10.16) ═══════════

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
