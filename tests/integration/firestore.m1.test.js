/* ═══════════════════════════════════════════════════════════════════
   tests/integration/firestore.m1.test.js — ✅ M1.1 (Firestore EMULATOR)
   ═══════════════════════════════════════════════════════════════════
   Suite d'intégration RÉELLE : le code de production (api/progress.js,
   scripts/recount-sections.js) est exécuté contre le VÉRITABLE
   Firestore Emulator (API gRPC/REST réelles, transactions réelles,
   rejeux réels du SDK admin) — plus aucune imitation mémoire.

   GARDE ANTI-PRODUCTION :
   · la suite REFUSE de démarrer sans FIRESTORE_EMULATOR_HOST (exit 1) ;
   · les credentials fournis sont FACTICES (générés par l'orchestrateur) :
     aucune clé réelle n'est lue, copiée ni transmise ;
   · toutes les données de test vivent sous users/m11-test-* et
     creationOps/m11-* et sont supprimées après chaque scénario ;
   · aucune règle Firestore de production n'est modifiée (l'accès admin
     BYPASS les règles : la suite valide la LOGIQUE applicative M1, pas
     les règles — documenté dans le rapport).

   Lancement : npm run test:integration:firestore (orchestrateur complet)
   ou node tests/integration/firestore.m1.test.js avec un émulateur
   déjà démarré (npm run test:integration).
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

/* ────────────── GARDE : jamais hors émulateur, jamais en prod ────────────── */
if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ REFUS : FIRESTORE_EMULATOR_HOST est absent.');
  console.error('   Cette suite n\'exécute le code de production QUE contre Firestore Emulator (jamais contre une base réelle).');
  console.error('   Lancer : npm run test:integration:firestore');
  process.exit(1);
}
const EMU_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT_ID = 'arvexa-fbf10'; // identifiant local du projet (l'émulateur n'a AUCUNE connexion sortante)
const HUB_URL = 'http://127.0.0.1:4400/emulators';
const REST_BASE = `http://${EMU_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const admin = require('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_ADMIN_CREDENTIALS)) });
}
const db = admin.firestore();
db.settings({ projectId: PROJECT_ID });

/* ────────────── code de PRODUCTION requis tel quel ────────────── */
const m1 = require('../../api/progress.js').__m1Testables;
const { quickAddSection, deleteSection, getDashboard } = m1;

/* ────────────── harnais d'assertions (convention des suites ARVEXA) ────────────── */
let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}${detail !== undefined ? ` — ${detail}` : ''}`); }
}
function finish() {
  console.log(`\n${passed} vérification(s) intégration passée(s), ${failed} échec(s)`);
  process.exit(failed ? 1 : 0);
}
async function scenario(label, fn) {
  console.log(`\n${label}`);
  try { await fn(); }
  catch (e) { failed++; console.log(`  ❌ EXCEPTION du scénario : ${e && e.message ? e.message : e}`); }
}

/* ────────────── helpers données de test (artificielles, préfixées) ────────────── */
function freshUid(tag) {
  return `m11-test-${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
async function wipeDeep(ref) {
  // Suppression récursive manuelle (sans dépendance supplémentaire) :
  // sous-collections d'abord, document ensuite.
  if (typeof ref.listCollections === 'function') {
    for (const col of await ref.listCollections()) await wipeDeep(col);
    await ref.delete().catch(() => {});
  } else {
    for (const doc of await ref.listDocuments()) await wipeDeep(doc);
  }
}
async function wipeTestUser(uid, opIds) {
  await wipeDeep(db.collection('users').doc(uid));
  for (const opId of (opIds || [])) {
    await db.collection('creationOps').doc(opId).delete().catch(() => {});
  }
}
async function ensureUserDoc(uid) {
  // ✅ M1.1 — fixture réaliste : un utilisateur réel a toujours un document
  // racine (créé à l'inscription). Note : quickAddSection ne crée PAS de
  // document matière (notebooks/{subject} est un chemin de sous-collection) —
  // c'est le comportement de production, le script de recalcul couvre désormais
  // toutes les matières autorisées sans dépendre de ce document (M1.1).
  await userRef(uid).set({ m11Test: true, createdAt: new Date() }, { merge: true });
}
function userRef(uid) { return db.collection('users').doc(uid); }
function notebooksCol(uid) { return userRef(uid).collection('notebooks'); }
async function realSectionsCount(uid, subject, chapterId) {
  const snap = await notebooksCol(uid).doc(subject).collection('chapters').doc(chapterId).collection('sections').get();
  return snap.size;
}
async function storedCount(uid, subject, chapterId) {
  const ch = await notebooksCol(uid).doc(subject).collection('chapters').doc(chapterId).get();
  return ch.exists ? Number(ch.data().sectionsCount || 0) : null;
}
async function dailyCreatedSum(uid) {
  const snap = await userRef(uid).collection('dailyActivity').get();
  let sum = 0;
  snap.forEach((d) => { sum += Number(d.data().sectionsCreated || 0); });
  return sum;
}
async function restDoc(path) {
  // Preuve brute : lecture via l'API REST du VRAI émulateur (indépendante du SDK).
  const res = await fetch(`${REST_BASE}/${path}`);
  if (!res.ok) return { ok: false, status: res.status };
  const json = await res.json();
  return { ok: true, fields: json.fields || {} };
}
async function assertCounterInSync(uid, subject, chapterId, label) {
  const [stored, real] = await Promise.all([storedCount(uid, subject, chapterId), realSectionsCount(uid, subject, chapterId)]);
  check(`compteur == réel à ${label} (stocké=${stored} réel=${real})`, stored === real);
  return { stored, real };
}
async function runRecountScript(args, extraEnv) {
  const { spawn } = require('child_process');
  const path = require('path');
  const ROOT = path.join(__dirname, '..', '..');
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(ROOT, 'scripts', 'recount-sections.js'), ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        FIRESTORE_EMULATOR_HOST: EMU_HOST,
        FIREBASE_ADMIN_CREDENTIALS: process.env.FIREBASE_ADMIN_CREDENTIALS,
        ...(extraEnv || {})
      }
    });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { out += d; });
    proc.on('close', (code) => resolve({ code, out }));
  });
}

/* ────────────── preuves de connexion au VRAI émulateur ────────────── */
async function verifyEmulatorEvidence() {
  const hubRes = await fetch(HUB_URL);
  const hub = await hubRes.json();
  check('Hub émulateur répond sur 127.0.0.1:4400 (API Firebase Emulator Hub réelle, Firestore actif)', hubRes.ok && !!hub.firestore, JSON.stringify(hub).slice(0, 220));
  console.log(`  🔎 FIRESTORE_EMULATOR_HOST=${EMU_HOST} — projectId=${PROJECT_ID} (émulateur local, aucune connexion sortante)`);
}

/* ════════════════════════ MODE AUTOTEST NÉGATIF ════════════════════════
   L'orchestrateur exécute d'abord la suite avec M11_EXPECT_FAILURE=1 pour
   PROUVER que le harnais échoue réellement quand une assertion est fausse. */
if (process.env.M11_EXPECT_FAILURE === '1') {
  console.log('AUTOTEST NÉGATIF : assertion volontairement fausse — la suite DOIT échouer.');
  check('assertion volontairement fausse (autotest)', false, 'échec attendu');
  finish();
}

/* ════════════════════════════════ SUITE ════════════════════════════════ */
(async () => {
  console.log('M1.1 — tests d\'intégration Firestore EMULATOR (code de production réel)');
  await verifyEmulatorEvidence();

  /* ────────── TEST A — Création d'une section ────────── */
  let uidA;
  await scenario('TEST A — Création d\'une section (création chapitre + section + compteur, données réelles émulateur)', async () => {
    uidA = freshUid('A');
    await ensureUserDoc(uidA);
    const TEXTE_A = 'Le mouvement et les forces : première leçon d\'intégration M1.1 sur l\'émulateur Firestore. Vitesse moyenne, trajectoire et référentiels galiléens.';
    const r = await quickAddSection(uidA, { rawInput: TEXTE_A, source: 'texte' });
    check('réponse success + instant + createdChapter', r.success === true && r.instant === true && r.createdChapter === true);
    check('chapterId et sectionId retournés', Boolean(r.chapterId) && Boolean(r.sectionId));

    const chRef = notebooksCol(uidA).doc(r.subject).collection('chapters').doc(r.chapterId);
    const chSnap = await chRef.get();
    check('chapitre CRÉÉ réellement dans Firestore (émulateur)', chSnap.exists);
    check('sectionsCount initialisé à 1', Number(chSnap.data().sectionsCount) === 1, chSnap.data().sectionsCount);
    check('titre du chapitre = première ligne du contenu', String(chSnap.data().title || '').startsWith('Le mouvement et les forces'), chSnap.data().title);

    const secSnap = await chRef.collection('sections').doc(r.sectionId).get();
    check('section CRÉÉE réellement dans Firestore (émulateur)', secSnap.exists);
    check('rawInput conservé mot pour mot', secSnap.data().rawInput === TEXTE_A);
    check('brouillon : analysisStatus=draft, 0 crédit', secSnap.data().analysisStatus === 'draft' && r.creditsCharged === 0);
    check('profile/subjectLabel remplis', Boolean(secSnap.data().profile) && Boolean(secSnap.data().subjectLabel));

    check('ABSENCE DE DOUBLON : exactement 1 document section', await realSectionsCount(uidA, r.subject, r.chapterId) === 1);
    const chaptersSnap = await notebooksCol(uidA).doc(r.subject).collection('chapters').get();
    check('exactement 1 chapitre dans la matière', chaptersSnap.size === 1, chaptersSnap.size);

    const rest = await restDoc(`users/${uidA}/notebooks/${r.subject}/chapters/${r.chapterId}`);
    check('PREUVE REST émulateur : le chapitre est lisible via l\'API REST brute du vrai émulateur', rest.ok);
    const restCount = rest.fields.sectionsCount && (rest.fields.sectionsCount.integerValue || rest.fields.sectionsCount.stringValue);
    check('PREUVE REST émulateur : sectionsCount=1 visible via REST', String(restCount) === '1', JSON.stringify(rest.fields.sectionsCount || null));
    await wipeTestUser(uidA);
  });

  /* ────────── TEST B — Créations concurrentes (même opId) ────────── */
  let uidB, uidB2;
  await scenario('TEST B — Création CONCURRENTE même opId sur chapitre NOUVEAU (double-fire réel sur l\'émulateur)', async () => {
    uidB = freshUid('B');
    await ensureUserDoc(uidB);
    const opId = `m11-op-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const TEXTE_B = 'Les tensions dans les fils inextensibles : leçon d\'intégration M1.1 pour la concurrence réelle sur l\'émulateur Firestore.';
    const [ra, rb] = await Promise.all([
      quickAddSection(uidB, { rawInput: TEXTE_B, source: 'texte', opId }),
      quickAddSection(uidB, { rawInput: TEXTE_B, source: 'texte', opId })
    ]);
    const ids = (r) => [r.subject, r.chapterId, r.sectionId].join('|');
    check('même sectionId + chapterId + matière dans les DEUX réponses', Boolean(ra.sectionId) && ids(ra) === ids(rb), `A=[${ids(ra)}] B=[${ids(rb)}]`);
    check('exactement UNE réponse de reprise (replayed:true)', [ra, rb].filter((r) => r.replayed === true).length === 1, `[${ra.replayed},${rb.replayed}]`);

    const [real, stored, chaptersSnap, dailySum] = await Promise.all([
      realSectionsCount(uidB, ra.subject, ra.chapterId),
      storedCount(uidB, ra.subject, ra.chapterId),
      notebooksCol(uidB).doc(ra.subject).collection('chapters').get(),
      dailyCreatedSum(uidB)
    ]);
    check('UNE SEULE section réellement créée ( Firestore réel)', real === 1, real);
    check('UN SEUL chapitre créé', chaptersSnap.size === 1, chaptersSnap.size);
    check('UN SEUL incrément : sectionsCount = 1', stored === 1, stored);
    const secSnap = await notebooksCol(uidB).doc(ra.subject).collection('chapters').doc(ra.chapterId).collection('sections').doc(ra.sectionId).get();
    check('les deux réponses pointent vers un document section EXISTANT', secSnap.exists);
    check('AUCUN double incrément de markDailyActivity (sectionsCreated total = 1)', dailySum === 1, dailySum);
    // ✅ M1.1 — le journal vit sous users/{uid}/creationOps (portée utilisateur)
    const opSnap = await userRef(uidB).collection('creationOps').doc(opId).get();
    check('journal creationOps enregistré avec les vraies identités', opSnap.exists && opSnap.data().sectionId === ra.sectionId && opSnap.data().chapterId === ra.chapterId, opSnap.exists ? `section=${opSnap.data().sectionId}` : 'journal absent');
    await wipeTestUser(uidB, [opId]);
  });

  await scenario('TEST B2 — Créations CONCURRENTES même opId sur chapitre DÉJÀ EXISTANT', async () => {
    uidB2 = freshUid('B2');
    await ensureUserDoc(uidB2);
    const r1 = await quickAddSection(uidB2, { rawInput: 'Section initiale du chapitre existant pour la concurrence M1.1 : étude du mouvement de chute libre et des forces de frottement dans l\'air.', source: 'texte' });
    const opId2 = `m11-op2-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const TEXTE_B2 = 'Section concurrente ajoutée au chapitre existant : les moments de forces et l\'équilibre des corps solides en M1.1.';
    const [ra, rb] = await Promise.all([
      quickAddSection(uidB2, { rawInput: TEXTE_B2, source: 'texte', subject: r1.subject, chapterId: r1.chapterId, opId: opId2 }),
      quickAddSection(uidB2, { rawInput: TEXTE_B2, source: 'texte', subject: r1.subject, chapterId: r1.chapterId, opId: opId2 })
    ]);
    const ids = (r) => [r.subject, r.chapterId, r.sectionId].join('|');
    check('chapitre existant : mêmes identités des deux côtés', Boolean(ra.sectionId) && ids(ra) === ids(rb));
    check('chapitre existant : exactement UNE réponse replayed:true', [ra, rb].filter((r) => r.replayed === true).length === 1);
    const [real, stored] = await Promise.all([
      realSectionsCount(uidB2, r1.subject, r1.chapterId),
      storedCount(uidB2, r1.subject, r1.chapterId)
    ]);
    check('chapitre existant : UN SEUL incrément (compteur 1 → 2)', stored === 2 && real === 2, `stocké=${stored} réel=${real}`);
    await wipeTestUser(uidB2, [opId2]);
  });

  /* ────────── TEST C — Suppression concurrente ────────── */
  let uidC;
  await scenario('TEST C — Deux SUPPRESSIONS simultanées du même document (décrément unique réel)', async () => {
    uidC = freshUid('C');
    await ensureUserDoc(uidC);
    const r1 = await quickAddSection(uidC, { rawInput: 'Section conservée pour la suppression concurrente M1.1 : la conservation de la quantité de mouvement et les interactions fondamentales.', source: 'texte' });
    const r2 = await quickAddSection(uidC, { rawInput: 'Section ciblée par la double suppression simultanée M1.1 : le théorème de l\'énergie cinétique appliqué aux chocs inélastiques.', source: 'texte', subject: r1.subject, chapterId: r1.chapterId });
    const [da, dbb] = await Promise.all([
      deleteSection(uidC, { subject: r1.subject, chapterId: r1.chapterId, sectionId: r2.sectionId }),
      deleteSection(uidC, { subject: r1.subject, chapterId: r1.chapterId, sectionId: r2.sectionId })
    ]);
    check('aucune erreur : les deux demandes reçoivent une réponse cohérente', !da.err && !dbb.err && da.success === true && dbb.success === true);
    check('exactement UNE réponse alreadyDeleted:true (la section n\'existe plus)', [da, dbb].filter((r) => r.alreadyDeleted === true).length === 1, `[${da.alreadyDeleted},${dbb.alreadyDeleted}]`);
    const [real, stored] = await Promise.all([
      realSectionsCount(uidC, r1.subject, r1.chapterId),
      storedCount(uidC, r1.subject, r1.chapterId)
    ]);
    check('UNE SEULE suppression effective (1 section restante)', real === 1, real);
    check('AUCUN double décrément : sectionsCount = 1', stored === 1, stored);
    check('sectionsCount == nombre réel de sections restantes', stored === real, `stocké=${stored} réel=${real}`);
    const otherSnap = await notebooksCol(uidC).doc(r1.subject).collection('chapters').doc(r1.chapterId).collection('sections').doc(r1.sectionId).get();
    check('l\'autre section est intacte', otherSnap.exists);
    await wipeTestUser(uidC);
  });

  /* ────────── TEST D — Cohérence des compteurs à chaque état ────────── */
  let uidD;
  await scenario('TEST D — Cohérence compteur/réel : 0, 1, plusieurs sections, création→suppression, opérations successives', async () => {
    uidD = freshUid('D');
    await ensureUserDoc(uidD);
    const subject = 'physique';
    // D1 — chapitre avec ZÉRO section (état hérité possible après suppressions)
    const chRefD = notebooksCol(uidD).doc(subject).collection('chapters').doc('m11-empty-chapter');
    await chRefD.set({ title: 'Chapitre vide (fixture M1.1)', sectionsCount: 0, createdAt: new Date(), m11Fixture: true });
    const [stored0, real0] = [await storedCount(uidD, subject, 'm11-empty-chapter'), await realSectionsCount(uidD, subject, 'm11-empty-chapter')];
    check('D1 chapitre ZÉRO section : compteur == réel == 0', stored0 === 0 && real0 === 0, `stocké=${stored0} réel=${real0}`);

    // D2 — une section
    const s1 = await quickAddSection(uidD, { rawInput: 'D2 : première section réelle du scénario de cohérence M1.1 — les ondes mécaniques périodiques et leur propagation dans les milieux élastiques.', source: 'texte', subject, chapterId: 'm11-empty-chapter' });
    await assertCounterInSync(uidD, subject, 'm11-empty-chapter', 'D2 (1 section)');

    // D3 — plusieurs sections (3), vérification à CHAQUE étape
    let last;
    for (let i = 2; i <= 4; i++) {
      last = await quickAddSection(uidD, { rawInput: `D3 étape ${i} : contenu distinct de la section ${i} pour la cohérence M1.1 — les réactions acide-base et les titrages colorimétriques avec indicateurs adaptés au programme.`, source: 'texte', subject, chapterId: 'm11-empty-chapter' });
      await assertCounterInSync(uidD, subject, 'm11-empty-chapter', `D3 étape ${i}`);
    }

    // D4 — création suivie d'une suppression
    const del1 = await deleteSection(uidD, { subject, chapterId: 'm11-empty-chapter', sectionId: last.sectionId });
    check('D4 suppression effective (success, sans alreadyDeleted)', del1.success === true && del1.alreadyDeleted !== true);
    const d4 = await assertCounterInSync(uidD, subject, 'm11-empty-chapter', 'D4 (après suppression)');

    // D5 — plusieurs opérations successives (add, add, del, add, del)
    const plan = ['add', 'add', 'del', 'add', 'del'];
    const keptIds = [];
    let step = 0;
    for (const op of plan) {
      step++;
      if (op === 'add') {
        const s = await quickAddSection(uidD, { rawInput: `D5 étape ${step} : opération successives M1.1 — l'induction électromagnétique et la loi de Lenz appliquées aux circuits en mouvement dans un champ magnétique uniforme.`, source: 'texte', subject, chapterId: 'm11-empty-chapter' });
        keptIds.push(s.sectionId);
      } else {
        const victim = keptIds.shift();
        await deleteSection(uidD, { subject, chapterId: 'm11-empty-chapter', sectionId: victim });
      }
      await assertCounterInSync(uidD, subject, 'm11-empty-chapter', `D5 étape ${step} (${op})`);
    }

    // Cohérence vue dashboard (code de production réel sur l'émulateur)
    // ✅ état FINAL après D5 : recapturé (D5 finit à 4 sections)
    const [finalStored, finalReal] = await Promise.all([storedCount(uidD, subject, 'm11-empty-chapter'), realSectionsCount(uidD, subject, 'm11-empty-chapter')]);
    const dash = await getDashboard(uidD, { noCache: true });
    const card = (dash.subjects || []).find((s) => s.key === subject);
    check('D6 dashboard : la carte matière affiche le compteur réel', Boolean(card) && Number(card.sectionsCount) === finalStored, JSON.stringify(card || null).slice(0, 140));
    check('D6 dashboard : totalSections == sections réelles', Number(dash.summary && dash.summary.totalSections) === finalReal, `summary=${JSON.stringify(dash.summary || null)} réel=${finalReal}`);
    check('D6 dashboard : chaptersCount de la carte == 1 chapitre', Boolean(card) && Number(card.chaptersCount) === 1, JSON.stringify(card || null).slice(0, 140));
    await wipeTestUser(uidD);
  });

  /* ────────── TEST E — Script de recalcul EXCLUSIVEMENT sur l'émulateur ────────── */
  let uidE1, uidE2, uidE3, uidE4;
  await scenario('TEST E1 — Simulation par défaut : journal des écarts, AUCUNE écriture', async () => {
    uidE1 = freshUid('E1');
    await ensureUserDoc(uidE1);
    const r = await quickAddSection(uidE1, { rawInput: 'E1 : section réelle dont le compteur sera volontairement faussé pour tester la simulation M1.1 du script de recalcul en toute sécurité.', source: 'texte' });
    await notebooksCol(uidE1).doc(r.subject).collection('chapters').doc(r.chapterId).set({ sectionsCount: 9 }, { merge: true });
    const { code, out } = await runRecountScript([`--uid=${uidE1}`]);
    check('sortie en mode SIMULATION (dry-run, zéro écriture)', out.includes('SIMULATION (dry-run') && !out.includes('APPLICATION RÉELLE'), out.split('\n')[1] || '');
    check('écart détecté et journalisé (Δ 9 → 1)', out.includes('Δ') && out.includes('chapitre=' + r.chapterId));
    check('code de sortie 0', code === 0, code);
    const stored = await storedCount(uidE1, r.subject, r.chapterId);
    check('AUCUNE écriture : compteur toujours 9 après la simulation', stored === 9, stored);
    check('aucune donnée personnelle dans le journal (titre de test absent)', !out.includes('MARQUEUR-PII') && !out.includes('recalcul en toute sécurité'));
    await wipeTestUser(uidE1);
  });

  await scenario('TEST E2 — Refus d\'application sans la double autorisation (--apply sans --yes)', async () => {
    uidE2 = freshUid('E2');
    await ensureUserDoc(uidE2);
    const r = await quickAddSection(uidE2, { rawInput: 'E2 : compteur volontairement faux (7) pour vérifier le refus d\'application sans --yes dans le scénario M1.1 de l\'émulateur Firestore.', source: 'texte' });
    await notebooksCol(uidE2).doc(r.subject).collection('chapters').doc(r.chapterId).set({ sectionsCount: 7 }, { merge: true });
    const { code, out } = await runRecountScript(['--apply', `--uid=${uidE2}`]);
    check('sans --yes : PAS d\'application — garde « --apply exige aussi --yes » déclenchée', out.includes('exige aussi --yes') && !out.includes('Application TRANSACTIONNELLE'), out.split('\n')[0] || '');
    const stored = await storedCount(uidE2, r.subject, r.chapterId);
    check('compteur inchangé (toujours 7)', stored === 7, stored);
    check('code de sortie 2 (refus explicite, double autorisation)', code === 2, code);
    await wipeTestUser(uidE2);
  });

  await scenario('TEST E3 — Application transactionnelle : compteur erroné corrigé, AUTRES champs intacts', async () => {
    uidE3 = freshUid('E3');
    await ensureUserDoc(uidE3);
    const r = await quickAddSection(uidE3, { rawInput: 'E3 : compteur volontairement faux (9) pour une correction contrôlée par le script M1.1 exclusivement sur l\'émulateur Firestore local.', source: 'texte' });
    const chRef = notebooksCol(uidE3).doc(r.subject).collection('chapters').doc(r.chapterId);
    await chRef.set({ sectionsCount: 9, m11Fixture: 'intact-sentinel', title: 'Titre fixture M1.1 à préserver' }, { merge: true });
    const before = (await chRef.get()).data();
    const { code, out } = await runRecountScript(['--apply', '--yes', `--uid=${uidE3}`]);
    check('mode APPLICATION RÉELLE annoncé', out.includes('APPLICATION RÉELLE'), out.split('\n')[1] || '');
    check('script corrigé : le chapitre figure dans la liste', out.includes(`corrigé`) && out.includes(r.chapterId));
    const after = (await chRef.get()).data();
    check('compteur corrigé vers le RÉEL (1)', Number(after.sectionsCount) === 1, after.sectionsCount);
    check('AUTRES champs intacts (title, m11Fixture, createdAt)', after.title === before.title && after.m11Fixture === before.m11Fixture && !!after.createdAt);
    check('code de sortie 0', code === 0, code);
    await wipeTestUser(uidE3);
  });

  await scenario('TEST E4 — Section AJOUTÉE entre simulation et application : la valeur ACTUELLE est écrite (jamais la simulation)', async () => {
    uidE4 = freshUid('E4');
    await ensureUserDoc(uidE4);
    const r1 = await quickAddSection(uidE4, { rawInput: 'E4 : première section du scénario d\'écart mouvant M1.1 — le compteur stocké sera faux puis bougera pendant l\'application du script.', source: 'texte' });
    const r2 = await quickAddSection(uidE4, { rawInput: 'E4 : seconde section présente au moment de la simulation mais pas au moment où le compteur a été faussé (écart initial M1.1).', source: 'texte', subject: r1.subject, chapterId: r1.chapterId });
    await notebooksCol(uidE4).doc(r1.subject).collection('chapters').doc(r1.chapterId).set({ sectionsCount: 5 }, { merge: true });
    // Le script démarre en simulation, attend --apply-delay-ms, PUIS applique.
    // Pendant la fenêtre, le test injecte une 3e section (création concurrente réelle).
    const injection = (async () => {
      await new Promise((res) => setTimeout(res, 700));
      const injectRes = await quickAddSection(uidE4, { rawInput: 'E4 : TROISIÈME section injectée PENDANT la fenêtre entre simulation et application — preuve du recompte réel à l\'écriture (M1.1).', source: 'texte', subject: r1.subject, chapterId: r1.chapterId });
      return injectRes;
    })();
    const { code, out } = await runRecountScript(['--apply', '--yes', '--apply-delay-ms=1600', `--uid=${uidE4}`]);
    const injected = await injection;
    check('injection concurrente bien effectuée pendant la fenêtre', Boolean(injected.sectionId));
    check('script signale que l\'écart A BOUGÉ depuis la simulation', out.includes('avait bougé depuis la simulation'), out.includes('corrigé') ? '(corrigé présent)' : out.slice(-300));
    check('Valeur ACTUELLE écrite : compteur = 3 (≠ 5 stocké, ≠ 2 simulé)', await storedCount(uidE4, r1.subject, r1.chapterId) === 3, await storedCount(uidE4, r1.subject, r1.chapterId));
    const sync = await assertCounterInSync(uidE4, r1.subject, r1.chapterId, 'E4 (post-application)');
    check('code de sortie 0', code === 0, code);
    await wipeTestUser(uidE4);
  });

  await scenario('TEST E5 — Écart résolu PENDANT la fenêtre (même run) : « déjà cohérent », aucune écriture parasite', async () => {
    const uidE5 = freshUid('E5');
    await ensureUserDoc(uidE5);
    const r = await quickAddSection(uidE5, { rawInput: 'E5 : section dont l\'écart sera résolu pendant la fenêtre pour vérifier le cas déjà cohérent du script M1.1 sur l\'émulateur.', source: 'texte' });
    const chRef = notebooksCol(uidE5).doc(r.subject).collection('chapters').doc(r.chapterId);
    await chRef.set({ sectionsCount: 4, m11Fixture: 'sentinel-E5' }, { merge: true });
    // Le script SIMULE (voit l'écart 4≠1), attend le délai, PUIS applique.
    // Pendant la fenêtre, le test RÉSOUT l'écart manuellement (compteur → 1).
    const repair = (async () => {
      await new Promise((res) => setTimeout(res, 700));
      await chRef.set({ sectionsCount: 1 }, { merge: true });
      return true;
    })();
    const { code, out } = await runRecountScript(['--apply', '--yes', '--apply-delay-ms=1500', `--uid=${uidE5}`]);
    await repair;
    check('script détecte « déjà cohérent » sans réécrire', out.includes('déjà cohérent'), out.slice(-300));
    const after = (await chRef.get()).data();
    check('compteur inchangé (1) et champs intacts (AUCUNE écriture parasite)', Number(after.sectionsCount) === 1 && after.m11Fixture === 'sentinel-E5');
    check('code de sortie 0', code === 0, code);
    await wipeTestUser(uidE5);
  });

  await scenario('TEST E6 — Barrière anti-production : refus propre sans FIREBASE_ADMIN_CREDENTIALS (exécution réelle de la garde)', async () => {
    const { code, out } = await runRecountScript([], { FIREBASE_ADMIN_CREDENTIALS: '' });
    check('sans credentials : exit 2 + message garde, rien à faire', code === 2 && out.includes('FIREBASE_ADMIN_CREDENTIALS absent'), `code=${code} ${out.split('\n')[0] || ''}`);
  });

  /* ────────── bilan ────────── */
  finish();
})().catch((e) => { console.error('ERREUR suite M1.1 :', e); process.exit(1); });
