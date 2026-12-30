/* ═══════════════════════════════════════════════════════════════════
   tests/integration-mission/recovery.emulator.test.js
   ✅ MISSION RÉCUPÉRATION — checkouts bloqués en « processing »
   ═══════════════════════════════════════════════════════════════════
   Vérifie sur le VÉRITABLE Firestore Emulator, avec le code de production
   RÉEL (api/_activation.mjs — verrou lease claimPending + activateCheckout,
   et api/_credits.js — idempotence grantId), les 5 scénarios obligatoires :

   · T1  Crash après attribution : récupération → historique créé, checkout
         « processed », solde augmenté UNE SEULE fois (zéro double crédit) ;
   · T2  Verrou encore valide : toute nouvelle activation est refusée sans
         modifier le solde (aucun déverrouillage prématuré) ;
   · T3  Deux récupérations simultanées du même checkout expiré : UNE seule
         obtient le verrou, UNE seule attribution, UN seul historique ;
   · T4  Checkout « processed » : ne peut JAMAIS être réactivé ;
   · T5  Checkout « failed » : ne peut JAMAIS être réactivé automatiquement.

   Garde anti-production : refuse de tourner sans FIRESTORE_EMULATOR_HOST.
   Credentials factices uniquement (générés par l'orchestrateur).
   Lancer : npm run test:recovery:emulator
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : FIRESTORE_EMULATOR_HOST absent — cette suite ne tourne QUE sur l\'émulateur.');
  console.error('   Lancer : npm run test:recovery:emulator');
  process.exit(1);
}
const admin = require('firebase-admin');
const PROJECT_ID = 'arvexa-recovery-test';
admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_ADMIN_CREDENTIALS)),
  projectId: PROJECT_ID
});
const db = admin.firestore();
db.settings({ projectId: PROJECT_ID });
const Timestamp = admin.firestore.Timestamp;
const FieldValue = admin.firestore.FieldValue;

/* code de production RÉEL */
const credits = require('../../api/_credits.js');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); }
}

/* ── scénario d'achat commun : pack « Résumé · 2 requêtes », 700 XOF ── */
const CREDITS = 2, DAYS = 30, AMOUNT = 700;
const REF = (t) => 'ARV-REC-' + t + '-' + Math.random().toString(36).slice(2, 8);
function mkCheckout(uid) {
  return {
    uid,
    kind: 'credits',
    productId: 'pack:resume-2',
    productTitle: 'Résumé · 2 requêtes',
    credits: CREDITS,
    validityDays: DAYS,
    creditPage: 'resume',
    amount: AMOUNT,
    status: 'pending',
    createdAt: new Date()
  };
}
const refDoc = (ref) => db.collection('saspayPendingCheckouts').doc(ref);
async function checkoutData(ref) {
  const s = await refDoc(ref).get();
  return s.exists ? s.data() : null;
}
async function purchase(uid, ref) {
  const s = await db.collection('users').doc(uid).collection('purchases').doc(ref).get();
  return s.exists ? s.data() : null;
}
async function grantJournal(uid, ref) {
  const s = await db.collection('users').doc(uid).collection('credit_ledger').doc('grant:' + ref).get();
  return s.exists ? s.data() : null;
}
async function freshUid(tag) {
  const uid = 'rec-' + tag + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  await db.collection('users').doc(uid).set({ createdAt: new Date(), firstName: tag, aiCreditsResume: 5, aiCredits: 0 });
  return uid;
}
async function balances(uid) {
  const snap = await db.collection('users').doc(uid).get();
  const d = snap.data() || {};
  return { resume: d.aiCreditsResume || 0, global: d.aiCredits || 0 };
}
async function wipeDeep(ref) {
  if (typeof ref.listCollections === 'function') {
    for (const col of await ref.listCollections()) await wipeDeep(col);
    await ref.delete().catch(() => {});
  } else {
    for (const doc of await ref.listDocuments()) await wipeDeep(doc);
  }
}

(async () => {
  console.log('MISSION RÉCUPÉRATION — checkouts « processing » sur Firestore EMULATOR (code réel)');
  const hub = await (await fetch('http://127.0.0.1:4405/emulators')).json();
  check('Hub émulateur répond (127.0.0.1:4405, Firestore actif)', Boolean(hub && hub.firestore), JSON.stringify(hub).slice(0, 160));
  console.log('  🔎 FIRESTORE_EMULATOR_HOST=' + process.env.FIRESTORE_EMULATOR_HOST + ' — projectId=' + PROJECT_ID + ' (aucune connexion sortante)');

  const { activateCheckout, PROCESSING_LOCK_MS, isProcessingLockValid } = await import('../../api/_activation.mjs');
  check('code de production importé : PROCESSING_LOCK_MS = 300000 ms (durée du verrou clairement définie : 5 minutes)', PROCESSING_LOCK_MS === 5 * 60 * 1000, PROCESSING_LOCK_MS);
  check('helper verrou (source unique rescan/claimPending) : frais → valide, expiré → invalide, absent → invalide (orphelin récupérable)',
    isProcessingLockValid(Timestamp.fromMillis(Date.now())) === true
    && isProcessingLockValid(Timestamp.fromMillis(Date.now() - PROCESSING_LOCK_MS - 1000)) === false
    && isProcessingLockValid(undefined) === false
    && isProcessingLockValid(null) === false);

  /* ═══════════ T1 — CRASH APRÈS ATTRIBUTION ═══════════ */
  console.log('T1 — Crash après attribution : récupération sans double crédit');
  const uid1 = await freshUid('t1');
  const ref1 = REF('T1');
  await refDoc(ref1).set(mkCheckout(uid1));
  /* 1. réservation du serveur (exactement ce que pose claimPending) */
  await refDoc(ref1).update({ status: 'processing', claimedAt: FieldValue.serverTimestamp(), claimedVia: 'webhook' });
  /* 2. attribution RÉELLE des crédits + journal « grant:<référence> » créé
     dans la MÊME transaction (addCredits réelle, grantId = référence) —
     puis PANNE BRUTALE SIMULÉE : on s'arrête NET, sans historique ni
     finalisation — le checkout reste « processing », verrou valide. */
  const g1 = await credits.addCredits(db, uid1, { credits: CREDITS, validityDays: DAYS, page: 'resume', grantId: ref1 });
  let b1 = await balances(uid1);
  check('T1-a : attribution effectuée puis crash simulé (resume 5 → 7, journal grant:<ref> posé, checkout « processing »)',
    !g1.refused && !g1.alreadyGranted && b1.resume === 5 + CREDITS && Boolean(await grantJournal(uid1, ref1)) && (await checkoutData(ref1)).status === 'processing', { g1, b1 });
  check('T1-b : état après crash — AUCUN historique, checkout NON finalisé', (await purchase(uid1, ref1)) === null && (await checkoutData(ref1)).status !== 'processed');
  /* 3. expiration du verrou : claimedAt ramené de 6 minutes en arrière */
  await refDoc(ref1).update({ claimedAt: Timestamp.fromMillis(Date.now() - PROCESSING_LOCK_MS - 60000) });
  check('T1-c : verrou EXPIRÉ (claimedAt = maintenant − 6 min) — le helper le déclare récupérable',
    isProcessingLockValid((await checkoutData(ref1)).claimedAt) === false);
  /* 4. relance du mécanisme de récupération (activateCheckout — le même
     appel que webhook / POST verifier-paiement / rescan) */
  const r1 = await activateCheckout(db, refDoc(ref1), await checkoutData(ref1), AMOUNT, { processedVia: 'rescan' });
  b1 = await balances(uid1);
  const ck1 = await checkoutData(ref1);
  const pur1 = await purchase(uid1, ref1);
  const gj1 = await grantJournal(uid1, ref1);
  check('T1-d : récupération → activation réussie (verrou expiré repris atomiquement)', r1.activated === true, r1);
  check('T1-e : solde augmenté UNE SEULE fois — resume = 7 (jamais 9, zéro double crédit)', b1.resume === 5 + CREDITS, b1);
  check('T1-f : historique créé (purchases/{ref} status granted, credits 2)', Boolean(pur1) && pur1.status === 'granted' && pur1.credits === CREDITS, pur1);
  check('T1-g : checkout devenu « processed » + traces de reprise du verrou (reclaimedAt, lockReclaims = 1)',
    ck1.status === 'processed' && Boolean(ck1.reclaimedAt) && ck1.lockReclaims === 1, ck1);
  check('T1-h : journal grant UNIQUE et inchangé (credits 2, page resume, grantId = référence)', Boolean(gj1) && gj1.credits === CREDITS && gj1.page === 'resume' && gj1.grantId === ref1, gj1);

  /* ═══════════ T2 — VERROU ENCORE VALIDE ═══════════ */
  console.log('T2 — Verrou encore valide : aucun déverrouillage prématuré');
  const uid2 = await freshUid('t2');
  const ref2 = REF('T2');
  await refDoc(ref2).set(mkCheckout(uid2));
  await refDoc(ref2).update({ status: 'processing', claimedAt: FieldValue.serverTimestamp(), claimedVia: 'webhook' });
  const b2before = await balances(uid2);
  const r2 = await activateCheckout(db, refDoc(ref2), await checkoutData(ref2), AMOUNT, { processedVia: 'rescan' });
  const b2 = await balances(uid2);
  const ck2 = await checkoutData(ref2);
  check('T2-a : activation REFUSÉE (reason « lock_valid ») — un canal actif possède le checkout', r2.activated === false && r2.reason === 'lock_valid', r2);
  check('T2-b : solde INCHANGÉ (resume = 5) — aucun crédit créé', b2.resume === b2before.resume && b2.resume === 5, { b2before, b2 });
  check('T2-c : checkout toujours « processing », verrou INTACT (ni reclaimedAt ni lockReclaims)', ck2.status === 'processing' && !ck2.reclaimedAt && !ck2.lockReclaims, ck2);
  check('T2-d : aucun historique créé', (await purchase(uid2, ref2)) === null);
  check('T2-e : aucun journal grant créé', (await grantJournal(uid2, ref2)) === null);

  /* ═══════════ T3 — DEUX RÉCUPÉRATIONS SIMULTANÉES ═══════════ */
  console.log('T3 — Deux récupérations SIMULTANÉES du même checkout expiré');
  const uid3 = await freshUid('t3');
  const ref3 = REF('T3');
  await refDoc(ref3).set(mkCheckout(uid3));
  await refDoc(ref3).update({ status: 'processing', claimedAt: FieldValue.serverTimestamp(), claimedVia: 'webhook' });
  /* crash après attribution : attribution réelle + journal, puis rien */
  await credits.addCredits(db, uid3, { credits: CREDITS, validityDays: DAYS, page: 'resume', grantId: ref3 });
  /* verrou expiré */
  await refDoc(ref3).update({ claimedAt: Timestamp.fromMillis(Date.now() - PROCESSING_LOCK_MS - 60000) });
  /* deux tentatives de récupération LANCÉES EN MÊME TEMPS */
  const [r3a, r3b] = await Promise.all([
    activateCheckout(db, refDoc(ref3), await checkoutData(ref3), AMOUNT, { processedVia: 'rec-a' }),
    activateCheckout(db, refDoc(ref3), await checkoutData(ref3), AMOUNT, { processedVia: 'rec-b' })
  ]);
  const b3 = await balances(uid3);
  const nbActivated3 = [r3a, r3b].filter((x) => x.activated === true).length;
  const loser3 = r3a.activated ? r3b : r3a;
  check('T3-a : UNE SEULE récupération obtient le verrou (une activée, une refusée)', nbActivated3 === 1, [r3a, r3b]);
  check('T3-b : la perdante est refusée EXPLICITEMENT sans rien modifier', loser3.activated === false && (loser3.reason === 'lock_valid' || loser3.reason === 'claim_error'), loser3);
  check('T3-c : UNE SEULE attribution de crédits (resume = 7, jamais 9)', b3.resume === 5 + CREDITS, b3);
  const pur3 = await purchase(uid3, ref3);
  check('T3-d : UN SEUL historique (purchases/{ref} status granted)', Boolean(pur3) && pur3.status === 'granted', pur3);
  check('T3-e : checkout finalisé « processed »', (await checkoutData(ref3)).status === 'processed');
  check('T3-f : journal grant conforme et unique par construction (credits 2, grantId = référence)', (await grantJournal(uid3, ref3)).credits === CREDITS);

  /* ═══════════ T4 — CHECKOUT DÉJÀ « processed » ═══════════ */
  console.log('T4 — Checkout déjà « processed » : ne peut JAMAIS être réactivé');
  const uid4 = await freshUid('t4');
  const ref4 = REF('T4');
  await refDoc(ref4).set({ ...mkCheckout(uid4), status: 'processed', processedAt: FieldValue.serverTimestamp(), paidAmount: AMOUNT, processedVia: 'webhook' });
  const b4before = await balances(uid4);
  const r4 = await activateCheckout(db, refDoc(ref4), await checkoutData(ref4), AMOUNT, { processedVia: 'rescan' });
  const b4 = await balances(uid4);
  check('T4-a : réactivation REFUSÉE (reason « already_processed »)', r4.activated === false && r4.reason === 'already_processed', r4);
  check('T4-b : solde INCHANGÉ (resume = 5, jamais 7)', b4.resume === b4before.resume && b4.resume === 5, { b4before, b4 });
  check('T4-c : aucun historique ni journal créés', (await purchase(uid4, ref4)) === null && (await grantJournal(uid4, ref4)) === null);
  check('T4-d : statut reste « processed »', (await checkoutData(ref4)).status === 'processed');

  /* ═══════════ T5 — CHECKOUT « failed » ═══════════ */
  console.log('T5 — Checkout « failed » : ne peut JAMAIS être réactivé automatiquement');
  const uid5 = await freshUid('t5');
  const ref5 = REF('T5');
  await refDoc(ref5).set({ ...mkCheckout(uid5), status: 'failed', processedAt: FieldValue.serverTimestamp(), closeReason: 'no_session_stale' });
  const b5before = await balances(uid5);
  const r5 = await activateCheckout(db, refDoc(ref5), await checkoutData(ref5), AMOUNT, { processedVia: 'rescan' });
  const b5 = await balances(uid5);
  check('T5-a : réactivation REFUSÉE (reason « already_failed »)', r5.activated === false && r5.reason === 'already_failed', r5);
  check('T5-b : solde INCHANGÉ (resume = 5)', b5.resume === b5before.resume && b5.resume === 5, { b5before, b5 });
  check('T5-c : statut reste « failed » — aucun historique ni journal créés',
    (await checkoutData(ref5)).status === 'failed' && (await purchase(uid5, ref5)) === null && (await grantJournal(uid5, ref5)) === null);

  /* ── nettoyage ── */
  for (const u of [uid1, uid2, uid3, uid4, uid5]) await wipeDeep(db.collection('users').doc(u));
  for (const r of [ref1, ref2, ref3, ref4, ref5]) {
    await refDoc(r).delete().catch(() => {});
    await db.collection('criticalLog').doc('credits').collection('events').doc(r).delete().catch(() => {});
  }

  console.log('\n' + passed + ' vérification(s) émulateur passée(s), ' + failed + ' échec(s)');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite récupération :', e); process.exit(1); });
