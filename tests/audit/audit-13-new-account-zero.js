#!/usr/bin/env node
/* AUDIT 13 — Émulateur : NOUVEAU compte sur le MÊME téléphone = TOUT À ZÉRO
   Technique : modules clients RÉELS (arvexa-user-storage.js) sur un storage
   partagé qui simule un téléphone + getDashboard RÉEL du serveur sur
   l'émulateur Firestore. */
'use strict';
if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : cette vérification ne tourne QUE sur l\'émulateur (FIRESTORE_EMULATOR_HOST).');
  process.exit(1);
}
const admin = require('firebase-admin');
const PROJECT_ID = 'arvexa-recovery-test';
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_ADMIN_CREDENTIALS)), projectId: PROJECT_ID });
const db = admin.firestore();
let passed = 0, failed = 0;
const check = (n, c, d) => { if (c) { passed++; console.log('  ✅ ' + n); } else { failed++; console.log('  ❌ ' + n + (d !== undefined ? ' — ' + JSON.stringify(d) : '')); } };

function makePhoneStorage() {
  const mem = new Map();
  return {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() { return mem.size; },
    clear: () => mem.clear()
  };
}
async function wipe(ref) {
  if (typeof ref.listCollections === 'function') {
    for (const c of await ref.listCollections()) await wipe(c);
    await ref.delete().catch(() => {});
  } else { for (const d of await ref.listDocuments()) await wipe(d); }
}

(async () => {
  console.log('AUDIT 13 — téléphone partagé : un NOUVEAU compte doit être TOTALEMENT à zéro');
  const ls = makePhoneStorage(), ss = makePhoneStorage();
  /* sous Node, le module s'attache à module.exports (pas à global) */
  delete require.cache[require.resolve('../../arvexa-user-storage.js')];
  const store = require('../../arvexa-user-storage.js').ArvexaUserStore;
  store.__setStorages(ls, ss);

  /* 1. compte A : confirmation Firebase (cycle réel) + données personnelles */
  store.__confirm('uid-A');
  store.set('arvexa_user_data', { _uid: 'uid-A', classId: 'terminale_d', firstName: 'Aminata' });
  store.set('arv_exam_hist_v1', [{ q: 'histoire de A' }]);
  store.set('arvexa_flash_library_v1', [{ subject: 'maths' }]);
  ls.setItem('arvexa_session', JSON.stringify({ uid: 'uid-A', classId: 'terminale_d', firstName: 'Aminata' }));
  ls.setItem('arv_parcours_paint_v1', JSON.stringify({ uid: 'uid-A', phrase: 'phrase de A' }));
  ls.setItem('arvexa_index_snapshot_persist', JSON.stringify({ uid: 'uid-A', userData: { firstName: 'Aminata' }, savedAt: Date.now() }));
  check('13-1 : compte A confirme et lit SES données', (store.get('arvexa_user_data') || {}).firstName === 'Aminata');

  /* 2. A se déconnecte (cycle réel : revoke — ce que fait handleLogout) */
  store.__revoke();
  check('13-2 : déconnecté → AUCUNE lecture personnelle (get → défaut)', store.get('arvexa_user_data', 'RIEN') === 'RIEN');
  check('13-3 : déconnecté → caches globaux purgés (arv_parcours_paint_v1 absent)', ls.getItem('arv_parcours_paint_v1') === null);
  check('13-4 : déconnecté → snapshot persist purgée', ls.getItem('arvexa_index_snapshot_persist') === null);

  /* 3. B = NOUVEAU compte créé sur le MÊME téléphone (mem partagée) */
  ls.setItem('arvexa_session', JSON.stringify({ uid: 'uid-B', lastActive: Date.now() })); /* ce que fait login.html saveSession */
  store.__confirm('uid-B');
  check('13-5 : NOUVEAU compte → arvexa_user_data = ZÉRO (rien hérité)', store.get('arvexa_user_data', 'RIEN') === 'RIEN');
  check('13-6 : NOUVEAU compte → historique épreuves = ZÉRO', store.get('arv_exam_hist_v1', 'RIEN') === 'RIEN');
  check('13-7 : NOUVEAU compte → bibliothèque flashcards = ZÉRO', store.get('arvexa_flash_library_v1', 'RIEN') === 'RIEN');
  check('13-8 : les données scoppées de A restent intactes sur l\'appareil (rien détruit)', (() => {
    store.__confirm('uid-A');
    const back = (store.get('arvexa_user_data') || {}).firstName === 'Aminata';
    store.__confirm('uid-B');
    return back;
  })());

  /* 4. côté SERVEUR (Firestore émulateur) : le dashboard de B ne contient RIEN de A */
  const prog = require('../../api/progress.js');
  const { getDashboard } = prog.__m1Testables;
  const uidA = 'iso13-A-' + Math.random().toString(36).slice(2, 8);
  const uidB = 'iso13-B-' + Math.random().toString(36).slice(2, 8);
  await db.collection('users').doc(uidA).set({ aiCreditsResume: 9, firstName: 'A', createdAt: new Date() });
  await db.collection('users').doc(uidA).collection('notebooks').doc('maths').collection('chapters').doc('ch1').collection('sections').doc('s1').set({ title: 'SECTION DE A', createdAt: new Date() });
  await db.collection('users').doc(uidB).set({ createdAt: new Date(), firstName: 'B' });
  const dashB = await getDashboard(uidB, { noCache: true });
  check('13-9 : dashboard SERVEUR du compte B → 0 section (rien de A)', Number(dashB?.summary?.totalSections ?? 0) === 0, dashB?.summary);
  const nbB = await db.collection('users').doc(uidB).collection('notebooks').get();
  check('13-10 : notebooks Firestore du compte B = vides', nbB.empty);

  await wipe(db.collection('users').doc(uidA));
  await wipe(db.collection('users').doc(uidB));
  console.log(`\nAUDIT 13 : ${passed} passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('AUDIT 13 erreur :', e); process.exit(1); });
