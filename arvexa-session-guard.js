/* ═══════════════════════════════════════════════════════════════════
   ARVEXA — ARVEXA-SESSION-GUARD.JS (✅ v10.21 — NOUVEAU)
   SYSTÈME ANTI-DÉCONNEXION INVOLONTAIRE — « un système robuste que le site
   n'a jamais reçu, pour bloquer tout type de déconnexion involontaire »
   (demande propriétaire ; déconnexions remarquées surtout sur Marketplace).
   ═══════════════════════════════════════════════════════════════════
   POURQUOI ÇA SE DÉCONNECTAIT : les pages Marketplace, Abonnement,
   Accueil, Flash Cards et Profil n'embarquent PAS auth-guard.js — elles
   écoutent Firebase directement. Un null PASSAGER du jeton (raté de
   rafraîchissement, micro-coupure réseau, IndexedDB lent) y était traité
   comme une vraie déconnexion : soldes peints « — », puis le moindre
   clic (Acheter, Manuel, J'ai un code…) renvoyait à login.html.

   CE QUE FAIT CE MODULE (partagé par toutes les pages) :
   1. STABILISATEUR : après un null passager, l'état passe à « loose »
      pendant 60 s — les pages ne déconnectent PAS pendant une fenêtre
      loose ; dans la quasi-totalité des cas la session se réinstalle
      seule (événement 'arvexa-session-restored') et l'élève ne voit RIEN.
   2. MARQUEUR DE SESSION : localStorage 'arvexa_session' écrit à CHAQUE
      connexion (uid + horodatage) — auth-guard C2 et toutes les pages
      savent qu'une session EXISTE, même en cas de latence Firebase.
   3. KEEPALIVE DU JETON : rafraîchissement silencieux toutes les 45 min
      (et au retour d'onglet caché) — les appels API ne tombent plus en
      401 « jeton expiré » qui provoquaient des redirections login.
   4. DÉCONNEXION DÉLIBÉRÉE RESPECTÉE : window.__ARVEXA_LOGGING_OUT
      (arvexa-confirm.js) → aucun maintien, l'élève part proprement.
   API : window.ARVEXA_SESSION = { state: 'stable'|'loose'|'out'|'init',
        uid, maybeTransient() } — cf. usages marketplace/abonnement.
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.ARVEXA_SESSION) return;

  const APP_JS = 'https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js';
  const AUTH_JS = 'https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js';
  const LOOSE_MS = 60000;        // fenêtre de grâce anti-déconnexion
  const KEEPALIVE_MS = 45 * 60 * 1000;
  const SESSION_KEY = 'arvexa_session';

  const api = {
    state: 'init',
    uid: null,
    _lastUserTs: 0,
    maybeTransient() {
      /* true pendant une fenêtre « loose » : la page ne doit PAS traiter
         cela comme une déconnexion réelle. */
      return api.state === 'loose';
    }
  };
  window.ARVEXA_SESSION = api;

  function markSession(uid) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify({ uid, ts: Date.now() })); } catch (e) {}
  }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  function hasMarker() {
    try { return Boolean(JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')); } catch (e) { return false; }
  }

  let authRef = null;
  let looseUntil = 0;

  function setState(s) {
    if (api.state === s) return;
    api.state = s;
    try { window.dispatchEvent(new CustomEvent('arvexa-session-state', { detail: { state: s, uid: api.uid } })); } catch (e) {}
  }

  function beginLoose() {
    /* ✅ déconnexion DÉLIBÉRÉE : on ne retient JAMAIS l'élève. */
    try { if (window.__ARVEXA_LOGGING_OUT) { setState('out'); clearSession(); return; } } catch (e) {}
    setState('loose');
    looseUntil = Date.now() + LOOSE_MS;
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (authRef && authRef.currentUser) { clearInterval(iv); return; } // restauré → l'écouteur repasse 'stable'
      try { if (window.__ARVEXA_LOGGING_OUT) { clearInterval(iv); setState('out'); clearSession(); return; } } catch (e) {}
      if (Date.now() - t0 >= LOOSE_MS) {
        clearInterval(iv);
        setState('out');
        clearSession();
      }
    }, 1000);
    if (iv && iv.unref) iv.unref();
  }

  async function start() {
    try {
      const [appM, authM] = await Promise.all([import(APP_JS), import(AUTH_JS)]);
      const app = (appM.getApps && appM.getApps().length)
        ? (appM.getApps().find((a) => a.name === '[DEFAULT]') || appM.getApps()[0])
        : appM.initializeApp({
          apiKey: "AIzaSyDHscOXw3rLuhV6z1Cny-bdYCumqpnG7QE",
          authDomain: "arvexa-fbf10.firebaseapp.com",
          projectId: "arvexa-fbf10",
          storageBucket: "arvexa-fbf10.firebasestorage.app",
          messagingSenderId: "920108330053",
          appId: "1:920108330053:web:f532d71cbc2c824bc7472c"
        });
      authRef = authM.getAuth(app);

      authM.onAuthStateChanged(authRef, (user) => {
        if (user) {
          api.uid = user.uid;
          api._lastUserTs = Date.now();
          markSession(user.uid);
          const wasLoose = api.state === 'loose';
          setState('stable');
          if (wasLoose) {
            try { window.dispatchEvent(new CustomEvent('arvexa-session-restored', { detail: { uid: user.uid } })); } catch (e) {}
          }
          /* keepalive immédiat après restauration (jeton tout frais) */
          try { user.getIdToken(false).catch(() => {}); } catch (e) {}
        } else if (api.uid || hasMarker()) {
          api.uid = null;
          beginLoose();
        } else {
          setState('out'); // jamais connecté sur cet appareil
        }
      });

      /* ✅ KEEPALIVE — toutes les 45 min + au retour d'onglet : le jeton ne
         meurt plus en cours d'utilisation (401 → redirections login). */
      setInterval(() => {
        try {
          const u = authRef.currentUser;
          if (u && document.visibilityState === 'visible') u.getIdToken(false).catch(() => {});
        } catch (e) {}
      }, KEEPALIVE_MS);
      document.addEventListener('visibilitychange', () => {
        try {
          const u = authRef.currentUser;
          if (u && document.visibilityState === 'visible' && Date.now() - api._lastUserTs > 25 * 60 * 1000) {
            u.getIdToken(false).catch(() => {});
          }
        } catch (e) {}
      });

      console.log('🛡️ ARVEXA — session-guard v10.21 : anti-déconnexion involontaire actif');
    } catch (e) {
      /* CDN indisponible : la page garde son comportement d'origine */
      console.warn('[session-guard] indisponible :', (e && e.message) || e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(start, 300));
  } else {
    setTimeout(start, 300);
  }
})();
