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
function makeDb(users) {
  // users: { [uid]: { data } }
  return {
    _users: users,
    collection(name) {
      const self = this;
      return {
        doc(id) {
          const key = id;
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

  console.log(failures === 0 ? '\n🎉 TOUS LES TESTS PASSENT' : `\n💥 ${failures} ÉCHEC(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('CRASH:', e); process.exit(2); });
