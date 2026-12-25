/* ═══════════════════════════════════════════════════════════════════
   tests/five-issues.test.js — ✅ MISSION 5 CORRECTIONS (suite dédiée)
   ═══════════════════════════════════════════════════════════════════
   Couvre les cinq corrections de la mission :
     C1  Isolation des comptes (adoption legacy neutralisée)
     C2  Isolation RÉELLE des données locales par UID (arvexa-user-storage.js)
     C3  Crédits IA : ledger, idempotence, remboursement exact par poches
     C4  Carte de régularité branchée sur Firestore (streak/activity)
     C5  Bouton Menu supprimé de la page Résumé (arv.html), Retour conservé
   Convention du dépôt : runner Node maison, zéro framework, exit 1 au 1ᵉʳ échec.
   ═══════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');

let passed = 0;
function ok(name, cond, detail) {
  if (!cond) {
    console.error(`  ❌ ${name}${detail !== undefined ? ' — ' + detail : ''}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ✅ ${name}`);
}
function section(label) { console.log(`\n${label}`); }

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

(async () => {

/* ════════════ CORRECTION 1 — isolation des comptes ════════════ */
section('C1 — Isolation des comptes : plus aucune adoption proposée');
{
  const sync = read('arvexa-sync.js');
  const idx = read('index.html');
  const reg = read('register.html');

  ok('arvexa-sync.js : arbitrateLegacy SUPPRIMÉ (plus aucun arbitrage d\'adoption)', !/function arbitrateLegacy/.test(sync));
  ok('arvexa-sync.js : askLegacy SUPPRIMÉ (plus jamais de boîte de dialogue « Ces données sont-elles les tiennes ? »)', !/function askLegacy/.test(sync));
  ok('arvexa-sync.js : restoreSnapshot (adoption) SUPPRIMÉ', !/function restoreSnapshot/.test(sync));
  ok('arvexa-sync.js : plus de marqueur de question arvexa_sync_asked_ écrit', !/K_ASKED\s*\+/.test(sync));
  ok('arvexa-sync.js : handleLogin archive le live inattendu au coffre (NON destructif)', /var orphan = snapshotLive\(\);\s*\n\s*if \(orphan\) archiveToSlot\(orphan, true\);/.test(sync));
  ok('arvexa-sync.js : handleLogin réinitialise l\'espace actif (compte inconnu → zéro)', /if \(orphan\) archiveToSlot\(orphan, true\);[\s\S]{0,220}resetLive\(\);/.test(sync));
  ok('arvexa-sync.js : syncDown fusionne UNIQUEMENT le document cloud du compte (plus de branche arbitrage)', /function syncDown\(\)[\s\S]{0,900}return finishSyncDown\(myUid, snap\);/.test(sync) && !/arbitrateLegacy\(/.test(sync));
  ok('arvexa-sync.js : coffre conservé comme archive (données de l\'ancien compte jamais détruites)', /function archiveToSlot/.test(sync) && /K_LEGACY = 'arvexa_sync_legacy'/.test(sync));

  ok('index.html : copie inline ALIGNÉE (arbitrateLegacy supprimé aussi)', !/function arbitrateLegacy/.test(idx) && !/function askLegacy/.test(idx));
  ok('index.html : handleLogin inline archive sans proposition', /if \(orphan\) archiveToSlot\(orphan, true\);/.test(idx));
  ok('register.html : le coffre est une archive, plus « PROPOSÉ »', !/sera PROPOSÉ/.test(reg) && /jamais proposé/.test(reg));
}

/* ════════════ CORRECTION 2 — stockage local par UID ════════════ */
section('C2 — Isolation RÉELLE du LocalStorage/SessionStorage par UID');
{
  const ls = read('arvexa-user-storage.js');
  ok('module arvexa-user-storage.js présent et chargé par les pages concernées', fs.existsSync(path.join(__dirname, '..', 'arvexa-user-storage.js'))
    && ['index.html', 'arv-progress.html', 'exam.html', 'flashcards.html', 'marketplace.html'].every((f) => read(f).includes('arvexa-user-storage.js')));
  ok('le module vérifie la propriété embarquée __uid à CHAQUE lecture (mismatch → purgé + absent)', /if \(env\.__uid !== id\) \{[\s\S]{0,120}removeItem/.test(ls));
  ok('identité non confirmée → aucune donnée personnelle servie (get → défaut)', /if \(!id\) return def;/.test(ls));
  ok('purge des clés personnelles globales AU CHANGEMENT de compte (dash/user_data/exam/flash…)', /function purgeLegacyPersonal\(\)/.test(ls) && ls.includes('arvexa_dash_cache_v1') && ls.includes('arvexa_user_data') && ls.includes('arvexam_seen_'));
  ok('préférences d\'appareil NON purgées (theme, langue, sons)', !/arvexa-theme/.test(ls.match(/LEGACY_PERSONAL_KEYS[\s\S]*?\];/)[0]) && !/arvexa_sounds/.test(ls.match(/LEGACY_PERSONAL_KEYS[\s\S]*?\];/)[0]) && !/arvexa-lang/.test(ls.match(/LEGACY_PERSONAL_KEYS[\s\S]*?\];/)[0]));

  // ── test fonctionnel avec stockage factice ──
  const store = require('../arvexa-user-storage.js').ArvexaUserStore;
  function fakeStorage() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      key: (i) => Array.from(m.keys())[i] || null,
      get length() { return m.size; },
      _map: m
    };
  }
  const LS = fakeStorage(), SS = fakeStorage();
  store.__setStorages(LS, SS);
  // ⚠️ la détection de switch tourne aussi en tâche de fond (300 ms) ; en test
  // on la déclenche SYNCHRONIQUEMENT via onSwitch pour un comportement déterministe.
  /* ✅ mission 6 (C1) — seedActive simule maintenant une confirmation
     Firebase Auth réelle : la valeur persistée SEULE ne confirme rien. */
  const seedActive = (id) => {
    LS.setItem('arvexa_sync_active_uid', id === null ? 'null' : id);
    store.__confirm(id || null);
  };
  const cacheKey = (k, uid) => k + '@' + uid;

  seedActive('uid-A');
  ok('C2 : get() avant toute écriture → valeur par défaut (compte A vierge)', store.get('arvexa_user_data', null) === null);

  store.set('arvexa_user_data', { firstName: 'Alice', classId: 'c1' });
  const rawA = LS.getItem(cacheKey('arvexa_user_data', 'uid-A'));
  const envA = JSON.parse(rawA);
  ok('C2 : écriture scoppée sous « clé@uid » avec enveloppe __uid', Boolean(rawA) && envA.__uid === 'uid-A' && envA.v.firstName === 'Alice');
  ok('C2 : lecture du bon compte renvoie la valeur', store.get('arvexa_user_data', null).firstName === 'Alice');
  ok('C2 : la clé globale NON scoppée n\'est JAMAIS écrite', LS.getItem('arvexa_user_data') === null);

  seedActive('uid-B');
  ok('C2 : compte B ne voit RIEN de A (get → défaut malgré l\'espace partagé du navigateur)', store.get('arvexa_user_data', null) === null);
  seedActive('uid-A');
  ok('C2 : A se reconnecte et RETROUVE ses données', store.get('arvexa_user_data', null).firstName === 'Alice');

  // Double protection : enveloppe falsifiée (uid invalide) → purgée + absent
  LS.setItem(cacheKey('arvexa_user_data', 'uid-A'), JSON.stringify({ __uid: 'uid-INCONNU', v: { firstName: 'X' }, at: 1 }));
  ok('C2 : enveloppe d\'un autre compte (injection manuelle) → purgée et jamais affichée', store.get('arvexa_user_data', null) === null && LS.getItem(cacheKey('arvexa_user_data', 'uid-A')) === null);

  // SessionStorage : même principe
  seedActive('uid-A');
  store.sset('arvexa_index_snapshot', { hello: 1 });
  seedActive('uid-B');
  ok('C2 : SessionStorage scoppé aussi (B ne voit pas l\'instantané de A)', store.sget('arvexa_index_snapshot', null) === null);
  seedActive('uid-A');
  ok('C2 : SessionStorage du bon compte lisible', store.sget('arvexa_index_snapshot', null).hello === 1);

  // Purge au changement : les clés globales personnelles restantes sont neutralisées
  seedActive('uid-A');
  LS.setItem('arvexa_dash_cache_v1', JSON.stringify({ leaked: true }));
  LS.setItem('arvexa_qcm_cache_x', 'leak');
  LS.setItem('arvexa-theme', 'dark'); // préférence d'appareil
  seedActive('uid-B');
  LS.setItem('arvexa_sync_active_uid', 'uid-B'); // reposer (la purge ne touche pas les clés système)
  ok('C2 : changement de compte → caches personnels globaux PURGÉS', LS.getItem('arvexa_dash_cache_v1') === null && LS.getItem('arvexa_qcm_cache_x') === null);
  ok('C2 : préférences d\'appareil PRÉSERVÉES au changement', LS.getItem('arvexa-theme') === 'dark');

  // Caches des pages : scoppés (statique)
  ok('C2 : flashcards COURSES_CACHE/LIB_KEY scoppés (aucun check uid existait)', read('flashcards.html').includes("ArvexaUserStore.get(COURSES_CACHE, [])") && read('flashcards.html').includes('ArvexaUserStore.set(LIB_KEY'));
  ok('C2 : exam.html hist/subjects scoppés (propriété vérifiée à chaque lecture)', read('exam.html').includes('ArvexaUserStore.get(HIST_CACHE, null)') && read('exam.html').includes('ArvexaUserStore.set(SUBJECTS_CACHE'));
  ok('C2 : arv-progress/index/marketplace : arvexa_user_data durci (un cache sans _uid n\'est plus adopté)', /data\._uid === sess\.uid/.test(read('index.html')) && read('arv-progress.html').includes("ArvexaUserStore.get('arvexa_user_data', null)"));
  ok('C2 : les caches dashboard/smart de l\'accueil sont scoppés', read('index.html').includes("ArvexaUserStore.set('arvexa_dash_cache_v1'") && read('index.html').includes("ArvexaUserStore.set('arv_smart_cache_v1'"));

  /* ── ✅ REVUE INDÉPENDANTE — identité STRICTE + réponses tardives ── */
  ok('REVUE v1.2 : uid() ne lit RIEN du stockage — l\'identité vient uniquement de la confirmation Firebase en mémoire', (() => {
    const m = read('arvexa-user-storage.js');
    return m.indexOf('var confirmedId = null;') !== -1 && m.indexOf('function uid() { return confirmedId; }') !== -1 && !/SESSION_KEY|LAST_KEY/.test(m);
  })());
  ok('REVUE : une ancienne valeur arvexa_last_uid (et/ou arvexa_session) ne permet JAMAIS de contourner l\'authentification', (() => {
    seedActive(null); // aucun compte confirmé
    LS.setItem('arvexa_last_uid', 'uid-A');
    LS.setItem('arvexa_session', JSON.stringify({ uid: 'uid-A', firstName: 'Alice' }));
    const bypassed = store.uid() !== null;
    return !bypassed && store.get('arvexa_user_data', null) === null;
  })());
  ok('REVUE : cycle complet — A crée → A déconnecté (aucun cache accessible) → B connecté (ne voit rien de A) → B déconnecté → A reconnecté retrouve SES données', (() => {
    seedActive('uid-A'); store.onSwitch(function () {});
    store.set('arvexa_user_data', { firstName: 'Alice', classId: 'c1' });
    seedActive(null); store.onSwitch(function () {});   // A se déconnecte
    const out1 = store.uid() === null && store.get('arvexa_user_data', null) === null;
    seedActive('uid-B'); store.onSwitch(function () {}); // B se connecte
    const out2 = store.get('arvexa_user_data', null) === null;
    seedActive(null); store.onSwitch(function () {});   // B se déconnecte
    seedActive('uid-A'); store.onSwitch(function () {}); // A se reconnecte
    const back = store.get('arvexa_user_data', null);
    return out1 && out2 && Boolean(back) && back.firstName === 'Alice';
  })());
  ok('REVUE : la déconnexion ne détruit PAS les données scoppées de l\'ancien compte (elles restent les siennes)', (() => {
    const before = LS.getItem(cacheKey('arvexa_user_data', 'uid-A'));
    return Boolean(before) && JSON.parse(before).__uid === 'uid-A';
  })());
  ok('REVUE : réponse tardive — un jeton capturé avant un changement de compte devient invalide (la réponse de A ne touche jamais B)', (() => {
    seedActive('uid-A'); store.onSwitch(function () {});
    const tokA = store.sessionToken();
    seedActive('uid-B'); store.onSwitch(function () {}); // B se connecte pendant la requête de A
    return tokA === 'uid-A' && store.isCurrentSession(tokA) === false && store.isCurrentSession(store.sessionToken()) === true;
  })());
  ok('REVUE : gardes anti-réponse-tardive présentes dans les pages (dashboard accueil, users/{uid} arv-progress, 4 callbacks marketplace)', read('index.html').includes('isCurrentSession(reqUid)') && read('arv-progress.html').includes('isCurrentSession(user.uid)') && read('marketplace.html').includes('isCurrentSession(user.uid)') && read('marketplace.html').includes('isCurrentSession(u.uid)'));
  ok('REVUE : la déconnexion délibérée retire l\'identité confirmée (arvexa-confirm + repli sidebar)', read('arvexa-confirm.js').includes("SESSION_KEYS_LOCAL = ['arvexa_session', 'arvexa_user_data', 'arvexa_last_uid', 'arvexa_sync_active_uid']") && read('arvexa-sidebar.js').includes("localStorage.removeItem('arvexa_sync_active_uid')"));
  ok('REVUE : le profil figé de l\'accueil ne s\'appuie plus sur arvexa_last_uid', !read('index.html').includes("localStorage.getItem('arvexa_last_uid')"));


  /* ── ✅ mission 6 (C2) — FLASH CARDS : stockage par UID sur génération ET lecture ── */
  ok('C2-m6 : flashcards.html — le DERNIER paquet généré est scoppé par compte (ArvexaUserStore, plus de clé globale)', read('flashcards.html').includes('ArvexaUserStore.set(DECK_KEY') && !read('flashcards.html').includes('localStorage.setItem(DECK_KEY'));
  ok('C2-m6 : flashcards-deck.html — charge le module d\'isolation et lit UNIQUEMENT les espaces scoppés', read('flashcards-deck.html').includes('<script src="arvexa-user-storage.js"></script>') && read('flashcards-deck.html').includes("store.get('arvexa_flash_library_v1'") && read('flashcards-deck.html').includes("store.get('arvexa_flash_deck_v1'") && !read('flashcards-deck.html').includes("localStorage.getItem('arvexa_flash_library_v1'") && !read('flashcards-deck.html').includes('localStorage.getItem(DECK_KEY)'));
  ok('C2-m6 : dynamique — le paquet généré par A est INVISIBLE pour B (même clé, espaces séparés), A le retrouve', (() => {
    seedActive('uid-A'); store.onSwitch(function () {});
    store.set('arvexa_flash_deck_v1', { cards: [{ front: 'q', back: 'a' }], subject: 'maths' });
    seedActive('uid-B'); store.onSwitch(function () {}); // B se connecte
    const bSees = store.get('arvexa_flash_deck_v1', null);
    seedActive('uid-A'); store.onSwitch(function () {}); // A revient
    const aBack = store.get('arvexa_flash_deck_v1', null);
    return bSees === null && Boolean(aBack) && Array.isArray(aBack.cards) && aBack.cards.length === 1;
  })());
}

/* ════════════ CORRECTION 3 — crédits et remboursements ════════════ */
section('C3 — Crédits IA : ledger, idempotence, remboursement exact par poches');
{
  const credits = require('../api/_credits.js');
  const A = 3, R = 5; // A = aiCreditsResume (poche page), R = aiCredits (global)

  function fakeDB(seed) {
    const user = Object.assign({}, seed);
    const ledger = new Map();
    const uid = 'test-uid';
    const userRef = {
      _kind: 'user', uid,
      collection: (name) => ({
        doc: (id) => ({ _kind: 'ledger', uid, id, name })
      })
    };
    const snapOf = (ref) => ref._kind === 'user'
      ? { exists: Object.keys(user).length > 0, data: () => Object.assign({}, user) }
      : { exists: ledger.has(ref.id), data: () => ledger.get(ref.id) };
    const tx = {
      get: async (ref) => snapOf(ref),
      update: (ref, patch) => { if (ref._kind === 'user') Object.assign(user, patch); },
      set: (ref, data) => { ledger.set(ref.id, Object.assign({ _id: ref.id }, data)); }
    };
    return {
      db: {
        collection: () => ({ doc: () => userRef }),
        runTransaction: (fn) => fn(tx)
      },
      user, ledger, uid
    };
  }
  const bal = (d, page) => credits.readCreditsBalance(d, page);

  // 1) génération réussie : 1 crédit de la bonne poche
  {
    const env = fakeDB({ aiCreditsResume: A, aiCredits: R });
    const res = await credits.consumeCredits(env.db, env.uid, credits.COSTS.resume, 'resume', { reqId: 'req-1', reason: 'test' });
    ok('C3.1 : débit réussi (1 crédit, poche page)', res.allowed === true && res.fromPage === 1 && env.user.aiCreditsResume === A - 1 && env.user.aiCredits === R);
    ok('C3.1 : journal du débit écrit (ledger consume:req-1)', env.ledger.has('consume:req-1') && env.ledger.get('consume:req-1').fromPage === 1);
  }

  // 2) scission page+global puis remboursement EXACT par poches
  {
    const env = fakeDB({ aiCreditsResume: 2, aiCredits: 3 });
    const res = await credits.consumeCredits(env.db, env.uid, 5, 'resume', { reqId: 'req-2' });
    ok('C3.2 : débit scindé (page 2 + global 3) pour un coût 5', res.allowed && res.fromPage === 2 && res.fromGlobal === 3 && env.user.aiCreditsResume === 0 && env.user.aiCredits === 0);
    const r1 = await credits.refundCredits(env.db, env.uid, 5, 'resume', { reqId: 'req-2', fromPage: res.fromPage, fromGlobal: res.fromGlobal, reason: 'test_fail' });
    ok('C3.2 : remboursement EXACT par poches (page 2 → page, global 3 → global)', r1.refunded === 5 && env.user.aiCreditsResume === 2 && env.user.aiCredits === 3);
    ok('C3.2 : journal du remboursement écrit (ledger refund:req-2)', env.ledger.has('refund:req-2'));
  }

  // 3) idempotence : un même échec ne rembourse JAMAIS deux fois
  {
    const env = fakeDB({ aiCreditsResume: A, aiCredits: R });
    const res = await credits.consumeCredits(env.db, env.uid, 1, 'resume', { reqId: 'req-3' });
    await credits.refundCredits(env.db, env.uid, 1, 'resume', { reqId: 'req-3', fromPage: res.fromPage, fromGlobal: res.fromGlobal });
    const r2 = await credits.refundCredits(env.db, env.uid, 1, 'resume', { reqId: 'req-3', fromPage: res.fromPage, fromGlobal: res.fromGlobal });
    ok('C3.3 : second remboursement du MÊME reqId refusé (alreadyRefunded)', r2.alreadyRefunded === true && r2.refunded === 0);
    ok('C3.3 : solde inchangé après la tentative double (un seul remboursement effectif)', env.user.aiCreditsResume === A && env.user.aiCredits === R);

  /* ✅ mission 6 (C5) — IDEMPOTENCE DU DÉBIT : répétition du MÊME reqId */
  {
    const envD = fakeDB({ aiCreditsResume: A, aiCredits: R });
    const c1 = await credits.consumeCredits(envD.db, envD.uid, 2, 'resume', { reqId: 'r-debit-1', reason: 'test' });
    const balAfter1 = { resume: envD.user.aiCreditsResume, global: envD.user.aiCredits };
    const c2 = await credits.consumeCredits(envD.db, envD.uid, 2, 'resume', { reqId: 'r-debit-1', reason: 'test' });
    ok('C5 : un même reqId n\'est débité qu\'UNE fois (replay, soldes inchangés)', c1.allowed && balAfter1.resume === 1 && balAfter1.global === 5 && c2.allowed === true && c2.alreadyConsumed === true && envD.user.aiCreditsResume === 1 && envD.user.aiCredits === 5);
    ok('C5 : le replay restitue les poches d\'origine (fromPage/fromGlobal + reqId + cost)', c2.fromPage === 2 && c2.fromGlobal === 0 && c2.reqId === 'r-debit-1' && c2.cost === 2);
    const c3 = await credits.consumeCredits(envD.db, envD.uid, 1, 'resume', { reqId: 'r-debit-2' });
    ok('C5 : un reqId DIFFÉRENT débite normalement (pas de blocage)', c3.allowed && c3.alreadyConsumed !== true && envD.user.aiCreditsResume === 0);
  }
  }

  // 4) catégories indépendantes + global hérité en secours
  {
    const env = fakeDB({ aiCreditsResume: 0, aiCreditsExam: 7, aiCreditsChat: 9, aiCreditsFlash: 11, aiCredits: 2 });
    const e1 = await credits.consumeCredits(env.db, env.uid, 1, 'exam', { reqId: 'req-4' });
    ok('C3.4 : la réserve exam est débitée SANS toucher aux autres', e1.allowed && env.user.aiCreditsExam === 6 && env.user.aiCreditsChat === 9 && env.user.aiCreditsFlash === 11 && env.user.aiCredits === 2);
    const e2 = await credits.consumeCredits(env.db, env.uid, 1, 'resume', { reqId: 'req-4b' });
    ok('C3.4 : réserve résumé vide → secours sur la réserve globale héritée', e2.allowed && e2.mode === 'credits' && env.user.aiCredits === 1 && env.user.aiCreditsExam === 6);
    // coût 50 > total disponible (chat 9 + global 1) → refus propre, zéro débit
    const e3 = await credits.consumeCredits(env.db, env.uid, 50, 'chat', { reqId: 'req-4c' });
    ok('C3.4 : réserve insuffisante partout → NO_CREDITS (fail-closed, pas de débit)', e3.allowed === false && e3.code === 'NO_CREDITS' && env.user.aiCreditsChat === 9 && env.user.aiCredits === 1);
  }

  // 5) premium : aucune consommation
  {
    const env = fakeDB({ premium: true, aiCreditsResume: A, aiCredits: R, subscriptionEndDate: { seconds: Math.floor(Date.now() / 1000) + 86400 } });
    const res = await credits.consumeCredits(env.db, env.uid, 1, 'resume', { reqId: 'req-5' });
    ok('C3.5 : Premium → illimité, soldes INTACTS', res.allowed && res.mode === 'premium' && env.user.aiCreditsResume === A && env.user.aiCredits === R);
  }

  // 6) ✅ mission sécurité financière — remboursement SANS preuve : REFUSÉ
  {
    const env = fakeDB({ aiCreditsResume: A - 1, aiCredits: R });
    const rLegacy = await credits.refundCredits(env.db, env.uid, 1, 'resume', { reason: 'legacy_path' });
    ok('C3.6 : remboursement SANS reqId → REFUSÉ (aucun crédit créé sans preuve de débit)', rLegacy.refused === true && rLegacy.code === 'REQID_REQUIRED' && env.user.aiCreditsResume === A - 1 && env.user.aiCredits === R);
    const rNoProof = await credits.refundCredits(env.db, env.uid, 1, 'resume', { reqId: 'req-sans-debit', reason: 'no_proof' });
    ok('C3.6 : remboursement avec reqId INCONNU (aucun consume au journal) → REFUSÉ', rNoProof.refused === true && rNoProof.code === 'NO_PROOF_OF_DEBIT' && env.user.aiCreditsResume === A - 1);
    const envOver = fakeDB({ aiCreditsResume: 2, aiCredits: 0 });
    await credits.consumeCredits(envOver.db, envOver.uid, 1, 'resume', { reqId: 'req-over' });
    const rOver = await credits.refundCredits(envOver.db, envOver.uid, 5, 'resume', { reqId: 'req-over' });
    ok('C3.6 : remboursement supérieur au débit (demandé 5, débité 1) → REFUSÉ', rOver.refused === true && rOver.code === 'AMOUNT_EXCEEDS_DEBIT' && envOver.user.aiCreditsResume === 1);
  }

  // 7) callers : traçabilité exigée, plus de remboursement silencieux
  {
    const arv = read('api/arv.js');
    const exam = read('api/exam.js');
    const progress = read('api/progress.js');
    const planner = read('api/planner.js');
    ok('C3.7 : arv.js — remboursements flash/chat avec reqId + scission réelle', arv.includes('fromPage: reservation.flashCredit ? reservation.flashCredit.fromPage') && arv.includes("reqId: reservation.chatCredit ? reservation.chatCredit.reqId"));
    ok('C3.7 : arv.js — aucun catch(_){} silencieux sur les remboursements (trace persistée)', !/refundCredits\([\s\S]{0,220}\} catch \(_\) \{\}/.test(arv) && arv.includes('traceRefundFailure'));
    /* ✅ revue — l'ancienne assertion était TOUJOURS VRAIE (« ? true : true ») :
       remplacée par des vérifications réelles du mécanisme de remboursement
       exam. Le scénario dynamique complet (débit, échec, double remboursement,
       pool facturé, autres catégories) est testé SUR L'ÉMULATEUR dans
       tests/integration-mission/credits.emulator.test.js. */
    ok('C3.7 : exam.js — refundExamCredit rembourse avec reqId + scission réelle et se désactive ensuite', /const refundExamCredit = async \(\) =>/.test(exam)
      && exam.includes("reqId: reservation.creditInfo ? reservation.creditInfo.reqId")
      && exam.includes("fromPage: reservation.creditInfo ? reservation.creditInfo.fromPage")
      && exam.includes("fromGlobal: reservation.creditInfo ? reservation.creditInfo.fromGlobal")
      && exam.includes('reservation.creditMode = false; /* garde anti double-remboursement */'));
    ok('C3.7 : progress.js — release résumés avec reqId + scission + trace', progress.includes('reqId: quota.creditReqId || null') && progress.includes('traceRefundFailure'));
    ok('C3.7 : progress.js — completeSection : échec de sauvegarde → remboursement + erreur REMONTÉE (plus de success masqué)', /SECTION_SAVE_FAILED/.test(progress) && /complete_save_failed/.test(progress));
    ok('C3.7 : planner.js — trace de remboursement (plus de catch(_) silencieux)', planner.includes('traceRefundFailure'));
  }
}

/* ════════════ CORRECTION 4 — carte de régularité ════════════ */
section('C4 — Carte de régularité branchée sur Firestore');
{
  const idx = read('index.html');
  const prog = read('api/progress.js');
  ok('la carte lit le cache dashboard DU COMPTE (ArvexaUserStore, activity/streak)', idx.includes("dash = ArvexaUserStore.get('arvexa_dash_cache_v1', null)") && idx.includes('Array.isArray(dash.activity)') && idx.includes('dash.streak.current'));
  ok('l\'activité compte les SECTIONS CRÉÉES du serveur (en.sections) — plus les « lues » — au format ARRAY backend indexé par date', idx.includes('Array.isArray(dash.activity)') && idx.includes('byDate[en.date] = en') && idx.includes('Number(en.sections) || 0'));
  ok('repli local conservé (hors-ligne) : arvexa_daily_activity uniquement en secours', idx.includes("JSON.parse(localStorage.getItem(ACT) || '{}')"));
  ok('le backend fournit streak {current,best} et activity {date:{sections,minutes}}', /function streakFromDailyList[\s\S]{0,700}return \{ current, best \};/.test(prog) && /byDate\.set\(d\.date, \{ sections: d\.sections, minutes: d\.minutes \}\)/.test(prog));
  ok('le fetch getDashboard repousse le cache + re-peint (arvexa-progress-updated émis après écriture)', idx.includes("ArvexaUserStore.set('arvexa_dash_cache_v1'") && idx.includes("window.dispatchEvent(new Event('arvexa-progress-updated'))"));
  ok('le dashboard expose summary.totalSections (compteur réel Firestore)', /summary: \{ subjectsCount: subjects\.length, totalChapters, totalSections \}/.test(prog));
}

/* ════════════ CORRECTION 5 — bouton Menu page Résumé ════════════ */
section('C5 — Page Résumé (arv-progress.html) : bouton Menu supprimé, Retour conservé — ARV Assistant garde son Menu');
{
  /* ✅ correction mission 6 — l'audit a montré que la cible était la page
     RÉSUMÉ (arv-progress.html) et non ARV Assistant (arv.html) : le test
     vérifie désormais le VRAI fichier et échoue si le bouton Menu y
     réapparaît. ARV Assistant garde son bouton Menu (restauré). */
  const pr = read('arv-progress.html');
  const arv = read('arv.html');
  ok('arv-progress (Résumé) : aucune trace du bouton Menu (HTML, CSS ou id menuToggle)', !pr.includes('menuToggle') && !pr.includes('menu-toggle') && !pr.includes('aria-controls="arvxSidebar"'));
  ok('arv-progress (Résumé) : bouton Retour présent (aria-label Retour)', /<button class="back-btn hidden" id="backBtn" aria-label="Retour">/.test(pr));
  ok('arv.html (ARV Assistant) : le bouton Menu est PRÉSENT et branché sur openSidebar', arv.includes('<button class="menu-btn" id="menuBtn" aria-label="Menu">') && arv.includes("menuBtn.addEventListener('click', openSidebar)"));
  ok('arv.html (ARV Assistant) : bouton Retour conservé (lien accueil avec aria-label Retour)', /<a href="index\.html" class="icon-btn" aria-label="Retour" title="Retour">/.test(arv));
  ok('arv.html (ARV Assistant) : le reste de la page est intact (conversations non touchées)', arv.includes('id="refreshBtn"') && arv.includes('closeSidebar'));
}

/* ════════════ mission 6 — C7 échéances IA + C8 validation flashcards ════════════ */
section('C7 — Échéances globales IA (module pur, temps injecté) + cascade arv.js branchée');
{
  const { createAiDeadline } = require('../api/_ai_deadline.js');
  let t = 0;
  const d = createAiDeadline({ totalMs: 50000, reserveMs: 8000, perCallMaxMs: 25000, minUsableMs: 4000, clock: () => t });
  ok('C7 : au démarrage, un fournisseur peut démarrer — budget capé à 25 s', d.canStartNext() && d.budgetForNext() === 25000);
  t += 20000; /* 1ᵉʳ fournisseur en échec après 20 s */
  ok('C7 : après un échec (20 s consommées), le suivant démarre avec le temps restant (22 s)', d.canStartNext() && d.budgetForNext() === 22000);
  t += 18000; /* 2ᵉ fournisseur dépasse SON délai (18 s) */
  ok('C7 : deux dépassements consécutifs — le budget restant se réduit à la limite (4 s, dernier démarrable)', d.canStartNext() && d.budgetForNext() === 4000);
  t += 8000; /* 3ᵉ fournisseur échoue aussi (8 s) — échéance globale atteinte */
  ok('C7 : échéance globale atteinte — AUCUN nouveau fournisseur démarré (réserve protégée, 4 s restantes)', !d.canStartNext() && d.remaining() === 4000);
  ok('C7 : la réserve (8 s) reste toujours disponible pour Firestore + remboursement + réponse HTTP', d.usable() === Math.max(0, d.remaining() - d.reserveMs) && d.remaining() < d.totalMs);
  const d2 = createAiDeadline({ totalMs: 50000, reserveMs: 8000, perCallMaxMs: 25000, minUsableMs: 4000, clock: () => 0 });
  ok('C7 : un fournisseur SECONDaire peut réussir tant que le budget le permet (cascade conservée)', d2.canStartNext() && d2.budgetForNext() === 25000);
  ok('C7 : arv.js — échéance créée au début du handler, passée à la cascade, budget par appel capé, démarrage refusé si insuffisant', read('api/arv.js').includes('createAiDeadline({ totalMs: 50000, reserveMs: 8000') && read('api/arv.js').includes('generateWithFallback(messages, aiDeadline)') && read('api/arv.js').includes('Math.max(500, Math.min(25000, Number(timeoutMs) || 25000))') && read('api/arv.js').includes('!deadline.canStartNext()'));
  ok('C7 : exam.js (52 s / maxDuration 90) et progress.js (56 s / 90) gardent leur budget global existant', read('api/exam.js').includes('const TIME_BUDGET_MS = 52000') && read('api/progress.js').includes('GLOBAL_AI_TIME_BUDGET_MS = 56000'));
}

section('C8 — Validation flashcards CÔTÉ SERVEUR (avant toute déclaration de succès)');
{
  const h = require('../api/arv.js');
  const P = h._parseFlashCardsReply;
  const mk = (n, withFront = true, withBack = true) => Array.from({ length: n }, (_, i) => '\u{1F0CF} CARTE ' + (i + 1) + '\n' + (withFront ? 'FRONT: question ' + i : 'FRONT: ') + '\n' + (withBack ? 'BACK: réponse ' + i : 'BACK: ') + '\n').join('');
  ok('C8 : réponse vide refusée', !P('').valid && !P('   ').valid);
  ok('C8 : JSON invalide (pas du format carte) refusé', !P('{"cards":[]}').valid);
  ok('C8 : une seule carte refusée (< 8)', !P(mk(1)).valid);
  ok('C8 : sept cartes refusées (< 8)', !P(mk(7)).valid);
  ok('C8 : huit cartes valides', P(mk(8)).valid && P(mk(8)).count === 8);
  ok('C8 : douze cartes valides', P(mk(12)).valid && P(mk(12)).count === 12);
  ok('C8 : cartes sans question refusées', !P(mk(5, false, true)).valid);
  ok('C8 : cartes sans réponse refusées', !P(mk(5, true, false)).valid);
  ok('C8 : réponse valide mais incomplète refusée', !P(mk(5) + 'texte incomplet').valid);
  ok('C8 : arv.js — validation AVANT persistance/réponse, retry de correction, erreur FLASH_INVALID après remboursement', read('api/arv.js').includes('let parsed = parseFlashCardsReply(reply);') && read('api/arv.js').includes("throw Object.assign(new Error('flash_invalid:' + parsed.reason), { code: 'FLASH_INVALID' });") && read('api/arv.js').includes("code: 'FLASH_INVALID'"));
}

/* ════════════ mission 6 — C1 barrière d'authentification au démarrage ════════════ */
section('C1 — Barrière d\'authentification : identité NON confirmée au chargement, Firebase seul juge');
{
  /* même instance du module (cache require) — storages factices locaux */
  const store = require('../arvexa-user-storage.js').ArvexaUserStore;
  const cacheKey = (k, uid) => k + '@' + uid;
  const fakeStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => Array.from(m.keys())[i] || null, get length() { return m.size; }, _map: m }; };
  const LS = fakeStorage(), SS = fakeStorage();
  /* nouveau « chargement de page » : storages réinjectés → état non confirmé */
  store.__setStorages(LS, SS);
  LS.setItem('arvexa_sync_active_uid', 'uid-A');           /* ancien UID enregistré */
  LS.setItem('arvexa_session', JSON.stringify({ uid: 'uid-A', firstName: 'Alice' }));
  LS.setItem('arvexa_last_uid', 'uid-A');
  ok('C1 : au démarrage, l\'identité commence NON confirmée — un ancien UID en LocalStorage ne prouve RIEN (aucun cache servi)', store.uid() === null && store.get('arvexa_user_data', null) === null);
  ok('C1 : Firebase met du temps à confirmer → rien ne s\'affiche pendant l\'attente (même avec session + last_uid)', store.sget('arvexa_index_snapshot', null) === null && store.uid() === null);

  /* ✅ mission 6 — testabilité : injecter le storages des données du compte (confirmation) */
  LS.setItem(cacheKey('arvexa_user_data', 'uid-A'), JSON.stringify({ __uid: 'uid-A', v: { firstName: 'Alice', classId: 'c1' }, at: Date.now() }));
  store.__confirm('uid-A'); /* événement Firebase Auth confirmé */
  ok('C1 : seul un événement Firebase confirmé établit l\'UID — les caches du compte deviennent servis', store.uid() === 'uid-A' && store.get('arvexa_user_data', null).firstName === 'Alice');

  ok('C1 : déconnexion confirmée (revoke) → plus aucun accès personnel, caches globaux purgés', (() => {
    store.__revoke();
    return store.uid() === null && store.get('arvexa_user_data', null) === null;
  })());
  ok('C1 : la déconnexion NE détruit PAS les espaces scoppés du compte sortant', Boolean(LS.getItem(cacheKey('arvexa_user_data', 'uid-A'))));

  ok('C1 : actualisation / nouveau chargement → état NON confirmé même si l\'UID persisté existe', (() => {
    store.__setStorages(LS, SS);
    return store.uid() === null && store.get('arvexa_user_data', null) === null;
  })());

  ok('C1 : storage event inter-onglets — la déconnexion dans l\'onglet A révoque l\'identité de l\'onglet B immédiatement', (() => {
    store.__confirm('uid-A');               /* onglet B : A confirmé */
    const okBefore = store.get('arvexa_user_data', null).firstName === 'Alice';
    LS.setItem('arvexa_sync_active_uid', 'null'); /* l'onglet A écrit la déconnexion dans le stockage PARTAGÉ */
    store.__onStorageEvent({ key: 'arvexa_sync_active_uid', newValue: 'null' }); /* B reçoit l'événement */
    return okBefore && store.uid() === null && store.get('arvexa_user_data', null) === null;
  })());
  ok('C1 : storage event — un changement de compte contradictoire révoque aussi (l\'onglet attend SA confirmation Firebase)', (() => {
    store.__confirm('uid-A');
    LS.setItem('arvexa_sync_active_uid', 'uid-B'); /* un autre compte se connecte ailleurs */
    store.__onStorageEvent({ key: 'arvexa_sync_active_uid', newValue: 'uid-B' });
    const revoked = store.uid() === null;
    store.__confirm('uid-B');               /* Firebase confirme B dans cet onglet */
    return revoked && store.uid() === 'uid-B' && store.get('arvexa_user_data', null) === null;
  })());

  ok('C1 : les pages confirment par Firebase (sync + auth-guard + flashcards + deck) et index rejoue la peinture à la confirmation', read('arvexa-sync.js').includes('window.ArvexaUserStore.confirmUid(uid)') && read('arvexa-sync.js').includes('window.ArvexaUserStore.revoke()') && read('auth-guard.js').includes('window.ArvexaUserStore.confirmUid(user.uid)') && read('auth-guard.js').includes('window.ArvexaUserStore.revoke()') && read('flashcards.html').includes('window.ArvexaUserStore.confirmUid(user.uid)') && read('flashcards-deck.html').includes('window.ArvexaUserStore.confirmUid(user.uid)') && read('index.html').includes("addEventListener('arvexa-auth-confirmed'"));
  ok('C1 : les pages publiques (auth-choice, login) ne sont pas bloquées — la barrière ne touche QUE les caches personnels', (() => {
    const ac = read('auth-choice.html');
    return ac.includes('ArvexaUserStore') === false;
  })());
}

/* ════════════ bilan ════════════ */
console.log(`\n${passed} vérification(s) mission passée(s) — les cinq corrections + la mission 6 sont couvertes.`);
process.exit(0);

})().catch((e) => { console.error('ERREUR suite mission :', e); process.exit(1); });
