#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════
   TEST — Correction production « pages sans confirmUid » (2026-12-25)
   ─────────────────────────────────────────────────────────────────
   Défaut reproduit en production (compte réel, navigateur réel) :
   - marketplace.html : ArvexaUserStore.uid() = null pour TOUJOURS
     (aucun arvexa-sync.js, aucun auth-guard.js, aucun confirmUid) →
     get() = null (peinture cache impossible) ET isCurrentSession() =
     false → le onSnapshot users/{uid} ET la lecture serveur getDoc
     sont rejetés → compteurs figés sur « — » alors que le solde
     existe (localStorage : resume/exam/flash = 4).
   - index.html : le sync inline est une v1.2 ANCIENNE sans confirmUid
     → même blocage → tableau de bord à 0 alors que le compte a des
     données (vérifié en live : confirmedUid=null, cacheUser=null,
     isCur=false, dashboard « 0 SECTIONS » avec 1 section réelle).

   Ce test verrouille :
   T1. marketplace.html confirme l'identité Firebase (confirmUid) et
       révoque sur déconnexion réelle (pas pendant la fenêtre loose).
   T2. index.html confirme l'identité dans onAuthStateChanged principal,
       confirme l'uid local hors-ligne (chemin session locale), et
       révoque à l'éjection réelle.
   T3. Comportement du store : sans confirmUid → get()=null,
       isCurrentSession()=false ; après confirmUid → get() lit le
       cache scoppé du bon compte, isCurrentSession()=true.
   T4. Anti-régression : les autres pages user du store ont bien un
       confirmateur (sync externe, auth-guard, ou confirmUid direct).
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log('  ✅ ' + label); }
  else { failed++; console.log('  ❌ ' + label); }
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

console.log('\n═══ T1 — marketplace.html : confirmation d\'identité ═══');
const mkt = read('marketplace.html');
ok(mkt.includes('window.ArvexaUserStore.confirmUid(user.uid)'),
  'marketplace appelle confirmUid(user.uid) dans onAuthStateChanged');
const mktHandler = mkt.slice(mkt.indexOf('onAuthStateChanged(auth, async (user)'));
ok(mktHandler.includes('window.ArvexaUserStore.revoke()'),
  'marketplace révoque sur déconnexion réelle (après la fenêtre loose)');
const looseIdx = mktHandler.indexOf("ARVEXA_SESSION.state === 'loose'");
const revokeIdx = mktHandler.indexOf('window.ArvexaUserStore.revoke()');
ok(looseIdx !== -1 && revokeIdx > looseIdx,
  'la révocation est APRÈS le garde « loose » (null passager toléré)');
ok(mktHandler.indexOf('window.ArvexaUserStore.confirmUid(user.uid)') < mktHandler.indexOf('refreshManualLinks();'),
  'la confirmation précède la peinture des données (dans le handler auth)');

console.log('\n═══ T2 — index.html : confirmation d\'identité ═══');
const idx = read('index.html');
ok(idx.includes('window.ArvexaUserStore.confirmUid(user.uid)'),
  'index confirme l\'uid dans onAuthStateChanged principal');
ok(idx.includes('window.ArvexaUserStore.confirmUid(offUid)'),
  'index confirme l\'uid local sur le chemin HORS-LIGNE (session locale)');
ok(idx.includes('window.ArvexaUserStore.revoke()'),
  'index révoque à l\'éjection réelle (ejectNow)');
const ejectIdx = idx.indexOf('function ejectNow()');
ok(ejectIdx !== -1 && idx.slice(ejectIdx, ejectIdx + 700).includes('ArvexaUserStore.revoke()'),
  'la révocation est dans ejectNow (déconnexion confirmée)');

console.log('\n═══ T3 — comportement réel du store (sans / avec confirmUid) ═══');
{
  const LS = new Map(), SS = new Map();
  const storage = (map) => ({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size; }
  });
  const sandbox = {
    localStorage: storage(LS),
    sessionStorage: storage(SS),
    addEventListener: () => {},
    setInterval: () => 0,
    dispatchEvent: () => {},
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }
  };
  vm.createContext(sandbox);
  vm.runInContext(read('arvexa-user-storage.js'), sandbox, { filename: 'arvexa-user-storage.js' });
  const store = sandbox.ArvexaUserStore;

  const U = 'uidTestProd123';
  // pré-remplir un cache scoppé (comme le fait ArvexaUserStore.set d'une autre page)
  LS.set('arvexa_user_data@' + U,
    JSON.stringify({ __uid: U, at: Date.now(), v: { aiCreditsResume: 4, aiCreditsExam: 4, aiCreditsFlash: 4 } }));
  LS.set('arvexa_sync_active_uid', U);      // le sync a persisté l'uid actif
  LS.set('arvexa_session', JSON.stringify({ uid: U, ts: Date.now() }));

  ok(store.uid() === null,
    'T3.1 identité NON confirmée au démarrage → uid() = null (état C1 voulu)');
  ok(store.get('arvexa_user_data', null) === null,
    'T3.2 sans confirmUid : get() renvoie null malgré le cache présent (bug reproduit)');
  ok(store.isCurrentSession(U) === false,
    'T3.3 sans confirmUid : isCurrentSession() rejette une réponse Firestore valide (bug reproduit)');

  store.confirmUid(U);
  ok(store.uid() === U, 'T3.4 confirmUid(uid) → uid() = uid');
  const data = store.get('arvexa_user_data', null);
  ok(data && data.aiCreditsResume === 4,
    'T3.5 après confirmUid : get() lit le cache scoppé du bon compte (résumé=4)');
  ok(store.isCurrentSession(U) === true,
    'T3.6 après confirmUid : isCurrentSession() accepte la réponse Firestore');

  store.revoke();
  ok(store.uid() === null && store.get('arvexa_user_data', null) === null,
    'T3.7 revoke() : identité nulle + caches scoppés de nouveau illisibles (isolation)');
  // isolation : un AUTRE compte ne lit jamais le cache du premier
  LS.set('arvexa_user_data@autre', JSON.stringify({ __uid: 'autre', at: Date.now(), v: { aiCreditsResume: 99 } }));
  store.confirmUid(U);
  const d2 = store.get('arvexa_user_data', null);
  ok(d2 && d2.aiCreditsResume === 4 && d2.aiCreditsResume !== 99,
    'T3.8 isolation : le compte U ne voit jamais le cache du compte « autre »');
}

console.log('\n═══ T4 — anti-régression : chaque page store a un confirmateur ═══');
{
  const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'));
  const risky = [];
  for (const p of pages) {
    const src = read(p);
    const usesStore = /ArvexaUserStore\./.test(src);
    if (!usesStore) continue;
    const hasConfirm = src.includes('confirmUid');
    const hasSyncExt = src.includes('src="arvexa-sync.js"');
    const hasGuard = src.includes('src="auth-guard.js"') || /from\s+'\.\.?\/auth-guard\.js'/.test(src);
    const hasInlineSyncWithConfirm = /arvexa-sync\.js — v/.test(src) && src.slice(src.indexOf('arvexa-sync.js — v')).includes('confirmUid');
    if (!hasConfirm && !hasSyncExt && !hasGuard && !hasInlineSyncWithConfirm) risky.push(p);
  }
  ok(risky.length === 0,
    'toutes les pages qui lisent le store scoppé ont un confirmateur d\'identité'
    + (risky.length ? ' — manquants : ' + risky.join(', ') : ''));
}

console.log('\n════════════════════════════════════════════════');
console.log(`RÉSULTAT : ${passed} ✅ / ${failed} ❌`);
process.exit(failed ? 1 : 0);
