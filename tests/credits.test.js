// Test unitaire du moteur de crédits ARVEXA (api/_credits.js) avec Firestore mocké
// Valide : premium, répartition page+global, expiration, refund, addCredits cumulatif.
'use strict';
const path = require('path');
const C = require(path.join(__dirname, '..', 'api', '_credits.js'));

let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log('  ✅', label);
  else { failures++; console.log('  ❌', label, extra !== undefined ? JSON.stringify(extra) : ''); }
}

// ── Mock Firestore : transaction runTransaction(get → update) ──
// ✅ mission FINALE — le mock reflète la HIÉRARCHIE réelle de Firestore :
// une sous-collection (chemin contenant « / ») est préfixée par son chemin
// (users/{uid}/credit_ledger/…) — deux utilisateurs ne peuvent donc JAMAIS
// partager un journal d'attribution, exactement comme en production.
function makeDb(users) {
  // users: { [uid]: { data } }
  return {
    _users: users,
    collection(name) {
      const self = this;
      const isSub = String(name).indexOf('/') !== -1;
      return {
        doc(id) {
          const key = isSub ? (name + '/' + id) : id;
          const ref = {
            collection(sub) { return self.collection(name + '/' + key + '/' + sub); },
          };
          ref._get = async () => ({
            exists: !!self._users[key],
            data: () => self._users[key] || null,
          });
          ref._update = async (patch) => {
            self._users[key] = Object.assign({}, self._users[key] || {}, patch);
          };
          return ref;
        },
      };
    },
    runTransaction(fn) {
      const tx = {
        get: async (ref) => ref._get(),
        update: async (ref, patch) => ref._update(patch),
        set: async (ref, patch) => ref._update(patch),
      };
      return fn(tx);
    },
  };
}

function userWith(fields) { return Object.assign({ aiCredits: 0 }, fields); }

(async () => {
  console.log('1) Premium → illimité, sans débit');
  {
    const db = makeDb({ u1: userWith({ premium: true, subscriptionEndDate: { seconds: 2000000000 } }) });
    const r = await C.consumeCredits(db, 'u1', 1, 'resume');
    check('mode premium', r.mode === 'premium' && r.allowed, r);
    check('solde intact', db._users.u1.aiCreditsResume === undefined);
  }

  console.log('2) Réserve page suffisante → débit page seulement');
  {
    const db = makeDb({ u2: userWith({ aiCreditsResume: 5, aiCredits: 2 }) });
    const r = await C.consumeCredits(db, 'u2', 1, 'resume');
    check('allowed', r.allowed && r.mode === 'page', r);
    check('page 5→4', db._users.u2.aiCreditsResume === 4, db._users.u2);
    check('global intact', db._users.u2.aiCredits === 2);
  }

  console.log('3) Répartition page 3 + global 4 pour un coût 5');
  {
    const db = makeDb({ u3: userWith({ aiCreditsResume: 3, aiCredits: 4 }) });
    const r = await C.consumeCredits(db, 'u3', 5, 'resume');
    check('allowed', r.allowed, r);
    check('page 3→0', db._users.u3.aiCreditsResume === 0, db._users.u3);
    check('global 4→2', db._users.u3.aiCredits === 2, db._users.u3);
    check('remaining 2', r.remaining === 2, r);
  }

  console.log('4) Solde insuffisant → NO_CREDITS, aucun débit');
  {
    const db = makeDb({ u4: userWith({ aiCreditsResume: 1, aiCredits: 0 }) });
    const r = await C.consumeCredits(db, 'u4', 5, 'resume');
    check('refusé', !r.allowed && r.code === 'NO_CREDITS', r);
    check('solde intact', db._users.u4.aiCreditsResume === 1);
  }

  console.log('5) Expiration → toutes les poches à zéro');
  {
    const past = { seconds: Math.floor(Date.now() / 1000) - 3600 };
    const db = makeDb({ u5: userWith({ aiCreditsResume: 5, aiCredits: 9, creditsExpiry: past }) });
    const r = await C.consumeCredits(db, 'u5', 1, 'resume');
    check('refusé (expiré)', !r.allowed && r.code === 'NO_CREDITS', r);
    check('aucun débit', db._users.u5.aiCreditsResume === 5);
  }

  console.log('6) refundCredits exige une PREUVE de débit (mission sécurité financière)');
  {
    const db = makeDb({ u6: userWith({ aiCreditsResume: 2, aiCredits: 0 }) });
    const c = await C.consumeCredits(db, 'u6', 1, 'resume', { reqId: 'u6-proof-1' });
    check('débit journalisé sous reqId', c.allowed && db._users.u6.aiCreditsResume === 1);
    const rNoReq = await C.refundCredits(db, 'u6', 1, 'resume');
    check('refund SANS reqId → refusé (solde intact)', rNoReq.refused === true && rNoReq.code === 'REQID_REQUIRED' && db._users.u6.aiCreditsResume === 1, db._users.u6);
    const r = await C.refundCredits(db, 'u6', 1, 'resume', { reqId: 'u6-proof-1' });
    check('page reconstituée SUR PREUVE du journal (1 → 2)', db._users.u6.aiCreditsResume === 2 && r.refunded === 1, db._users.u6);
  }

  console.log('7) addCredits cumule la validité (pack + pack)');
  {
    const db = makeDb({ u7: userWith({ aiCreditsExam: 2, creditsExpiry: { seconds: Math.floor(Date.now() / 1000) + 10 * 86400 } }) });
    const r = await C.addCredits(db, 'u7', { credits: 3, validityDays: 30, page: 'exam' });
    check('exam 2→5', db._users.u7.aiCreditsExam === 5, db._users.u7);
    const days = (db._users.u7.creditsExpiry.getTime() - Date.now()) / 86400000;
    check('validité cumulée ≈ 40 j', days > 38 && days < 41, days.toFixed(1));
  }

  console.log('8) isPremiumUser : premium sans date = premium ; premium expiré = non');
  {
    check('sans fin → true', C.isPremiumUser({ premium: true }) === true);
    const past = { toDate: () => new Date(Date.now() - 1000) };
    check('fin passée → false', C.isPremiumUser({ premium: true, subscriptionEndDate: past }) === false);
    check('hasDeposited compte', C.isPremiumUser({ hasDeposited: true }) === true);
  }

  console.log('9) ✅ mission FINALE — VALIDATION STRICTE DE LA PAGE (consume/refund)');
  {
    const db = makeDb({ u9: userWith({ aiCreditsResume: 5, aiCredits: 3 }) });
    for (const p of ['', 'maths', 5, {}, ['resume'], true]) {
      const rc = await C.consumeCredits(db, 'u9', 1, p, { reqId: 'nope-c-' + String(p) });
      check('consume page ' + JSON.stringify(p) + ' → PAGE_UNKNOWN, AUCUN débit', rc.allowed === false && rc.code === 'PAGE_UNKNOWN' && db._users.u9.aiCreditsResume === 5 && db._users.u9.aiCredits === 3, rc);
      check('  aucun journal écrit pour ' + JSON.stringify(p), db._users['users/u9/credit_ledger/consume:nope-c-' + String(p)] === undefined);
      const rr = await C.refundCredits(db, 'u9', 1, p, { reqId: 'nope-r-' + String(p) });
      check('refund page ' + JSON.stringify(p) + ' → PAGE_UNKNOWN, aucun solde touché', rr.refused === true && rr.code === 'PAGE_UNKNOWN' && db._users.u9.aiCreditsResume === 5 && db._users.u9.aiCredits === 3, rr);
    }
    const rNull = await C.refundCredits(db, 'u9', 1, null, { reqId: 'nope-null' });
    check('refund page null → refus MÉTIER (NO_PROOF_OF_DEBIT), pas PAGE_UNKNOWN (historique global conservé)', rNull.refused === true && rNull.code === 'NO_PROOF_OF_DEBIT', rNull);
    const cU = await C.consumeCredits(db, 'u9', 1, undefined, { reqId: 'u9-g1' });
    check('consume undefined → réserve globale HISTORIQUE acceptée (3 → 2)', cU.allowed === true && cU.mode === 'credits' && db._users.u9.aiCredits === 2, cU);
    const cN = await C.consumeCredits(db, 'u9', 1, null, { reqId: 'u9-g2' });
    check('consume null → idem (2 → 1)', cN.allowed === true && db._users.u9.aiCredits === 1, cN);
    // rejeu reqId avec page invalide → même refus strict, aucun changement
    const rReplay = await C.consumeCredits(db, 'u9', 1, 'maths', { reqId: 'u9-g1' });
    check('rejeu reqId avec page invalide → PAGE_UNKNOWN (contrôle identique au premier appel)', rReplay.allowed === false && rReplay.code === 'PAGE_UNKNOWN' && db._users.u9.aiCredits === 1, rReplay);
  }

  console.log('10) ✅ mission FINALE — reserveWithDebit : page absente/valide/invalide');
  {
    const ocr = require(path.join(__dirname, '..', 'api', '_ocr_pipeline.js'));
    const dbA = makeDb({ u10a: userWith({ aiCreditsResume: 5, aiCredits: 3 }) });
    const ra = await ocr.reserveWithDebit(dbA, 'u10a', 'p-absente-1234', { cost: 1, partsExpected: 1 });
    check('page ABSENTE → défaut documenté « resume » (resume 5 → 4, global intact)', ra.ok && dbA._users.u10a.aiCreditsResume === 4 && dbA._users.u10a.aiCredits === 3, { ra: ra, u: dbA._users.u10a });
    const dbG = makeDb({ u10g: userWith({ aiCreditsResume: 5, aiCredits: 3 }) });
    const rg = await ocr.reserveWithDebit(dbG, 'u10g', 'p-global-12345', { cost: 1, page: 'global' });
    check("page 'global' (contrat autorisé) → débite SEULEMENT la réserve globale (3 → 2)", rg.ok && dbG._users.u10g.aiCredits === 2 && dbG._users.u10g.aiCreditsResume === 5, { rg: rg, u: dbG._users.u10g });
    for (const p of [null, '', 'maths', 5, {}, ['resume']]) {
      const dbX = makeDb({ u10x: userWith({ aiCreditsResume: 5, aiCredits: 3 }) });
      const rx = await ocr.reserveWithDebit(dbX, 'u10x', 'p-bad-12345678', { cost: 1, page: p });
      check('reserve page ' + JSON.stringify(p) + ' → PAGE_UNKNOWN, AUCUN débit ni pipeline', rx.ok === false && rx.code === 'PAGE_UNKNOWN' && dbX._users.u10x.aiCreditsResume === 5 && dbX._users.u10x.aiCredits === 3 && dbX._users['p-bad-12345678'] === undefined, rx);
    }
  }

  console.log('11) ✅ mission FINALE — addCredits : IDEMPOTENCE TRANSACTIONNELLE grantId');
  {
    const db = makeDb({ u11: userWith({ aiCreditsExam: 2, aiCredits: 0 }) });
    const g1 = await C.addCredits(db, 'u11', { credits: 3, validityDays: 30, page: 'exam', grantId: 'ARV-1' });
    check('première attribution → créditée (exam 2 → 5)', !g1.refused && !g1.alreadyGranted && db._users.u11.aiCreditsExam === 5, g1);
    check('journal d\u2019attribution créé (grant:ARV-1 : type/credits/uid/page)', db._users['users/u11/credit_ledger/grant:ARV-1'] && db._users['users/u11/credit_ledger/grant:ARV-1'].type === 'grant' && db._users['users/u11/credit_ledger/grant:ARV-1'].credits === 3 && db._users['users/u11/credit_ledger/grant:ARV-1'].uid === 'u11' && db._users['users/u11/credit_ledger/grant:ARV-1'].page === 'exam', db._users['users/u11/credit_ledger/grant:ARV-1']);
    const g2 = await C.addCredits(db, 'u11', { credits: 3, validityDays: 30, page: 'exam', grantId: 'ARV-1' });
    check('MÊME grantId → alreadyGranted, solde INCHANGÉ (5, jamais 8)', g2.alreadyGranted === true && !g2.refused && db._users.u11.aiCreditsExam === 5, g2);
    const g3 = await C.addCredits(db, 'u11', { credits: 4, validityDays: 30, page: 'exam', grantId: 'ARV-1' });
    check('même grantId, montant DIFFÉRENT → REFUS (GRANT_PROOF_MISMATCH), solde inchangé', g3.refused === true && g3.code === 'GRANT_PROOF_MISMATCH' && db._users.u11.aiCreditsExam === 5, g3);
    const g4 = await C.addCredits(db, 'u11', { credits: 3, validityDays: 30, page: 'resume', grantId: 'ARV-1' });
    check('même grantId, page DIFFÉRENTE → REFUS, aucune poche créditée', g4.refused === true && db._users.u11.aiCreditsExam === 5 && db._users.u11.aiCreditsResume === undefined, g4);
    const g5 = await C.addCredits(db, 'u11', { credits: 3, validityDays: 45, page: 'exam', grantId: 'ARV-1' });
    check('même grantId, durée DIFFÉRENTE → REFUS', g5.refused === true && db._users.u11.aiCreditsExam === 5, g5);
    const db2 = makeDb({ u11b: userWith({ aiCreditsExam: 2 }) });
    db2._users['users/u11b/credit_ledger/grant:X1'] = { type: 'grant', grantId: 'X1', uid: 'u11b', credits: 'trois', validityDays: 30, page: 'exam', expiryMs: 123 };
    const g6 = await C.addCredits(db2, 'u11b', { credits: 3, validityDays: 30, page: 'exam', grantId: 'X1' });
    check('journal MALFORMÉ → REFUS, solde intact, preuve existante NON écrasée + anomalie', g6.refused === true && db2._users.u11b.aiCreditsExam === 2 && db2._users['users/u11b/credit_ledger/grant:X1'].credits === 'trois' && db2._users['users/u11b/credit_ledger/grant_anomaly:X1'] !== undefined, { g6: g6, j: db2._users['users/u11b/credit_ledger/grant:X1'] });
    const db3 = makeDb({ uA: userWith({ aiCreditsExam: 1 }), uB: userWith({ aiCreditsExam: 1 }) });
    await C.addCredits(db3, 'uA', { credits: 2, validityDays: 30, page: 'exam', grantId: 'S1' });
    const gB = await C.addCredits(db3, 'uB', { credits: 2, validityDays: 30, page: 'exam', grantId: 'S1' });
    check('même grantId, AUTRE utilisateur → espaces séparés, jamais mélangés (uA=3, uB=3)', !gB.refused && db3._users.uA.aiCreditsExam === 3 && db3._users.uB.aiCreditsExam === 3, { uA: db3._users.uA, uB: db3._users.uB });
    const g7 = await C.addCredits(db, 'u11', { credits: 1, validityDays: 30, page: 'exam', grantId: '' });
    check('grantId VIDE → REFUS (GRANT_ID_INVALID)', g7.refused === true && g7.code === 'GRANT_ID_INVALID', g7);
    const g8 = await C.addCredits(db, 'u11', { credits: 1, validityDays: 30, page: 'exam' });
    check('SANS grantId (appelants historiques) → comportement inchangé (5 → 6)', !g8.refused && !g8.alreadyGranted && db._users.u11.aiCreditsExam === 6, g8);
    const g9 = await C.addCredits(db, 'u11', { credits: 1, validityDays: 30, page: 'maths', grantId: 'ARV-2' });
    check('page inconnue → REFUS (PAGE_UNKNOWN), jamais convertie en global', g9.refused === true && g9.code === 'PAGE_UNKNOWN' && db._users.u11.aiCredits === 0 && db._users.u11.aiCreditsExam === 6, g9);
  }

  console.log(failures === 0 ? '\n🎉 TOUS LES TESTS PASSENT' : `\n💥 ${failures} ÉCHEC(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('CRASH:', e); process.exit(2); });
