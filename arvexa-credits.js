/* ═══════════════════════════════════════════════════════════════════
   ARVEXA — ARVEXA-CREDITS.JS (✅ v8.89 — NOUVEAU)
   SOLDE DE REQUÊTES TEMPS RÉEL — fiable, instantané, sans rafraîchissement.
   ═══════════════════════════════════════════════════════════════════
   Demande du propriétaire (v8.89) : « depuis la réduction des
   consommations Firebase, les calculs du solde restant sont bizarres,
   pas fiables et surtout très en retard — quand je génère et que
   j'entre dans le Résumé, le quota reste le même, il faut rafraîchir
   la page. Règle ça en gardant notre sécurité côté Firebase. »

   PRINCIPE (sécurité Firebase INTACTE — le serveur reste la SEULE
   autorité qui débite ; ici ZÉRO lecture/écriture Firestore en plus) :
   1. Chaque réponse serveur qui consomme une requête porte déjà le
      solde à jour (creditRemaining / creditsRemaining / flashRemaining).
   2. Ce module PROPAGE ce solde : stock partagé localStorage
      'arvexa_credits_v1' + cache 'arvexa_user_data' + événements
      'arvexa:credits' (même onglet, toutes les pages SPA) et
      'storage' (les AUTRES onglets).
   3. Toutes les pastilles de solde du site (Résumé, Épreuves, Chat,
      Flash Cards) se repeignent INSTANTANÉMENT — même après une
      navigation SPA, même pendant un incident de quota Firestore
      (l'affichage ne dépend plus d'une relecture serveur réussie).
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.ARVEXA_CREDITS) return;

  var STORE_KEY = 'arvexa_credits_v1';
  var USER_DATA_KEY = 'arvexa_user_data';
  /* page → champ users/{uid} (mêmes noms que api/_credits.js) */
  var PAGE_FIELD = { resume: 'resume', chat: 'chat', exam: 'exam', flash: 'flash' };

  function readStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null') || {}; }
    catch (e) { return {}; }
  }
  function writeStore(s) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch (e) {}
  }
  function isExpired(s) {
    return !!(s && s.expiryMs && s.expiryMs <= Date.now());
  }

  /* ── SÈME le stock depuis users/{uid} (lecture Firestore existante) ── */
  function seed(userData) {
    if (!userData || typeof userData !== 'object') return null;
    var s = readStore();
    var expMs = 0;
    var ce = userData.creditsExpiry;
    if (ce && typeof ce.toDate === 'function') expMs = ce.toDate().getTime();
    else if (ce && ce.seconds) expMs = ce.seconds * 1000;
    else if (ce instanceof Date) expMs = ce.getTime();
    /* ✅ v10.19 — l'affichage Premium respecte la FIN d'abonnement (le
       serveur et toutes les pages la vérifient déjà ; ce magasin local
       l'ignorait → les jetons « ∞ » restaient affichés après l'expiration,
       donnant l'impression qu'un abonnement « ne finit jamais »). */
    var subMs = 0;
    var se = userData.subscriptionEndDate;
    if (se && typeof se.toDate === 'function') subMs = se.toDate().getTime();
    else if (se && se.seconds) subMs = se.seconds * 1000;
    else if (se instanceof Date) subMs = se.getTime();
    else if (typeof se === 'string') { var t = new Date(se).getTime(); if (!isNaN(t)) subMs = t; }
    if (userData.uid) s.uid = userData.uid;
    s.premium = (userData.premium === true || userData.isUnlocked === true || userData.hasDeposited === true)
      && !(userData.subscriptionStatus === 'expired')
      && (!expMs || expMs > Date.now())
      && (!subMs || subMs > Date.now());
    s.expiryMs = expMs || 0;
    s.resume = Math.max(0, Number(userData.aiCreditsResume || 0));
    s.exam = Math.max(0, Number(userData.aiCreditsExam || 0));
    s.flash = Math.max(0, Number(userData.aiCreditsFlash || 0));
    s.chat = Math.max(0, Number(userData.aiCreditsChat || 0));
    s.global = Math.max(0, Number(userData.aiCredits || 0));
    s.updatedAt = Date.now();
    writeStore(s);
    emit('*', null);
    return s;
  }

  /* ── SOLDE D'UNE PAGE (page + réserve globale héritée, comme le serveur) ── */
  function balance(page) {
    var s = readStore();
    if (!s || Object.keys(s).length === 0) return null;
    if (s.premium || isExpired(s)) return s.premium ? null : 0;
    var f = PAGE_FIELD[page];
    var pageC = f ? Math.max(0, Number(s[f] || 0)) : 0;
    return pageC + Math.max(0, Number(s.global || 0));
  }

  /* ── APPLIQUE un solde renvoyé par le SERVEUR après consommation ──
     apply(remaining, 'resume') — le serveur vient de débiter 1 requête
     de la page « resume » et renvoie le nouveau solde total de cette page
     (page + global hérité). On déduit intelligemment les deux poches. */
  function apply(remaining, page) {
    if (remaining === null || remaining === undefined || isNaN(Number(remaining))) return null;
    var s = readStore();
    var f = PAGE_FIELD[page];
    if (!f) return null;
    var total = Math.max(0, Math.round(Number(remaining)));
    var globalC = Math.max(0, Number(s.global || 0));
    var pageC = Math.max(0, Number(s[f] || 0));
    var both = pageC + globalC;
    if (both > 0) {
      /* répartition réelle : le serveur débite la page d'abord, puis le
         global — on reproduit exactement cette scission (api/_credits.js). */
      var consumed = Math.max(0, both - total);
      var fromPage = Math.min(pageC, consumed);
      var fromGlobal = Math.min(globalC, consumed - fromPage);
      s[f] = pageC - fromPage;
      s.global = globalC - fromGlobal;
    } else {
      /* stock inconnu (incident Firestore, nouveau navigateur) : le total
         serveur est la vérité — on le pose comme solde de page. */
      s[f] = total;
    }
    s.updatedAt = Date.now();
    writeStore(s);
    mirrorUserData(s);
    emit(page, total);
    return total;
  }

  /* ── DÉCRÉMENT OPTIMISTE (1 requête lancée, réponse pas encore arrivée) ── */
  function consume(page, amount) {
    var f = PAGE_FIELD[page];
    if (!f) return null;
    var s = readStore();
    if (s.premium || isExpired(s)) return balance(page);
    var cost = Math.max(1, Number(amount) || 1);
    var pageC = Math.max(0, Number(s[f] || 0));
    var globalC = Math.max(0, Number(s.global || 0));
    var both = pageC + globalC;
    if (both < cost) { s[f] = 0; s.global = 0; }
    else {
      var fromPage = Math.min(pageC, cost);
      var fromGlobal = Math.min(globalC, cost - fromPage);
      s[f] = pageC - fromPage;
      s.global = globalC - fromGlobal;
    }
    s.updatedAt = Date.now();
    writeStore(s);
    mirrorUserData(s);
    emit(page, pageC + globalC - cost < 0 ? 0 : pageC + globalC - cost);
    return balance(page);
  }

  /* ── miroir dans le cache utilisateur partagé (pages/onglets suivants) ── */
  function mirrorUserData(s) {
    try {
      var raw = localStorage.getItem(USER_DATA_KEY);
      if (!raw) return;
      var d = JSON.parse(raw) || {};
      if (!s.uid || (d._uid && d._uid !== s.uid)) return;
      d.aiCreditsResume = Math.max(0, Number(s.resume || 0));
      d.aiCreditsExam = Math.max(0, Number(s.exam || 0));
      d.aiCreditsFlash = Math.max(0, Number(s.flash || 0));
      d.aiCreditsChat = Math.max(0, Number(s.chat || 0));
      d.aiCredits = Math.max(0, Number(s.global || 0));
      d._cachedAt = Date.now();
      localStorage.setItem(USER_DATA_KEY, JSON.stringify(d));
    } catch (e) {}
  }

  /* ── ÉVÉNEMENTS : même onglet (CustomEvent) + autres onglets (storage) ── */
  function emit(page, remaining) {
    var s = readStore();
    try {
      window.dispatchEvent(new CustomEvent('arvexa:credits', {
        detail: { page: page || '*', remaining: remaining, premium: !!s.premium, updatedAt: s.updatedAt || Date.now() }
      }));
    } catch (e) {}
  }
  window.addEventListener('storage', function (e) {
    if (e.key === STORE_KEY || e.key === null) emit('*', null);
  });

  /* ── ✅ v9.7 — INSTANTANÉ DU STOCK LOCAL : toutes les poches + premium +
     expiration, pour que chaque page (Marketplace, accueil…) repeigne ses
     compteurs IMMÉDIATEMENT sur l'événement « arvexa:credits » — même
     quand la consommation a eu lieu sur une AUTRE page/onglet, sans
     attendre la moindre relecture Firestore. ── */
  function snapshot() {
    var s = readStore();
    if (!s || Object.keys(s).length === 0) return null;
    var expMs = Number(s.expiryMs || 0);
    var expired = !!(expMs && expMs <= Date.now());
    return {
      premium: !!s.premium,
      expired: expired,
      expiryMs: expMs,
      resume: expired ? 0 : Math.max(0, Number(s.resume || 0)),
      exam: expired ? 0 : Math.max(0, Number(s.exam || 0)),
      flash: expired ? 0 : Math.max(0, Number(s.flash || 0)),
      chat: expired ? 0 : Math.max(0, Number(s.chat || 0)),
      global: expired ? 0 : Math.max(0, Number(s.global || 0)),
      updatedAt: Number(s.updatedAt || 0)
    };
  }

  /* ── PASTILLES : repeint un chip et le tient à jour automatiquement ──
     bindChip({ valueEl, chipEl, page, isPremium }) — retourne paint(). */
  function bindChip(opts) {
    var valueEl = opts && opts.valueEl;
    var chipEl = opts && opts.chipEl;
    var page = (opts && opts.page) || '';
    var paint = function (forced) {
      if (!valueEl) return;
      var b = (typeof forced === 'number') ? forced : balance(page);
      if (b === null || b === undefined) return;
      valueEl.textContent = String(b);
      if (chipEl) chipEl.classList.toggle('zero', b <= 0);
    };
    window.addEventListener('arvexa:credits', function (e) {
      var d = e && e.detail;
      if (!d) { paint(); return; }
      if (d.page === page || d.page === '*') paint();
    });
    paint();
    return paint;
  }

  window.ARVEXA_CREDITS = {
    seed: seed,
    balance: balance,
    apply: apply,
    consume: consume,
    bindChip: bindChip,
    snapshot: snapshot,
    version: '9.7'
  };
  console.log('⚡ ARVEXA — credits temps réel v9.7 (solde propagé serveur → toutes pages, zéro appel Firebase en plus)');
})();
