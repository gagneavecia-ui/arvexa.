// ================================================================
// REGISTER-SW.JS — ARVEXA School — ✅ v9.7 SW RAPIDE + MISE À JOUR
// SILENCIEUSE AUTOMATIQUE
// ─────────────────────────────────────────────────────────────────
// Demande du propriétaire (v9.6) : « les pages étaient plus rapides avec
// le SW ; on le remet, mais dès qu'il y a une mise à jour elle s'adapte
// directement SANS que l'utilisateur ne le sache — actualisation en
// arrière-plan, sans erreurs ni répétitions. »
// ─────────────────────────────────────────────────────────────────
// CE QUE FAIT CE FICHIER :
//   1. ENREGISTRE le Service Worker v9.7 (rapide + toujours frais).
//   2. MISE À JOUR TRANSPARENTE :
//      · le SW se réveille à chaque retour sur le site (visibilitychange,
//        toutes les 10 min pendant l'usage, une fois par heure) ;
//      · dès qu'une nouvelle version est installée, elle prend le
//        contrôle IMMÉDIATEMENT (SKIP_WAITING, aucun bouton) ;
//      · la page courante se recharge UNE SEULE FOIS, silencieusement,
//        pour peindre la nouvelle version — protégé contre les boucles
//        (garde par version) et jamais pendant que l'élève tape du
//        texte ou remplit un champ.
//   3. Filet anti-anciennes versions : les marqueurs de l'ancienne
//      génération (toast « nouvelle version ») sont supprimés.
// CE QUI RESTE (qualité conservée) :
//   • Barrière d'installation PWA (beforeinstallprompt) + bannière
//   • analytics.js
//   • PRÉCHARGEMENT FLUIDE des liens (pointerdown/survol)
//   • arvexaClearSW() (console) pour tout nettoyer à la main.
// ================================================================

(function () {
  'use strict';

  // ═══ 0. BARRIÈRE D'INSTALLATION PWA (v5.6) — capture TÔT du prompt natif ═══
  try {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      window.__arvexaBIP = e;
      try { document.dispatchEvent(new CustomEvent('arvexa-bip')); } catch (err) {}
    });
  } catch (e) {}

  // ═══ 1. ENREGISTREMENT SW + MISE À JOUR SILENCIEUSE ═══
  if ('serviceWorker' in navigator) {

    /* Marqueurs de l'ancienne génération (toast) : purgés une bonne fois */
    try {
      localStorage.removeItem('arvexa-sw-version-toast');
      localStorage.removeItem('arvexa-sw-version');
    } catch (e) {}

    /* ── Recharge silencieux (une fois par version, jamais en boucle) ── */
    let pendingUpdate = false;
    let reloading = false;

    function lswVersionApplied() {
      try { return localStorage.getItem('arvexa-sw-applied'); } catch (e) { return null; }
    }
    function markVersionApplied(v) {
      try { localStorage.setItem('arvexa-sw-applied', String(v || '')); } catch (e) {}
    }

    /* L'élève est-il en train de taper / concentré sur un champ ?
       → on repousse le rechargede quelques secondes plutôt que de le
       casser au milieu d'une frappe. */
    function userIsTyping() {
      try {
        const el = document.activeElement;
        if (!el) return false;
        const tag = String(el.tagName || '').toLowerCase();
        return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
      } catch (e) { return false; }
    }

    function silentReload(version) {
      if (reloading) return;
      /* Garde anti-boucle : ce rechargement n'a déjà été fait pour CETTE version ? */
      const applied = lswVersionApplied();
      try {
        if (applied && version && applied === version) return;
      } catch (e) {}
      if (document.visibilityState !== 'visible') return; /* page en fond : la prochaine visite sera déjà à jour */
      if (userIsTyping()) {
        setTimeout(() => silentReload(version), 4000); /* on laisse finir la frappe */
        return;
      }
      reloading = true;
      markVersionApplied(version || lswVersionApplied());
      try {
        /* Rechargement propre : bfcache neutralisé par pageshow de arvexa-spa.js */
        window.location.reload();
      } catch (e) { reloading = false; }
    }

    /* Filet 1 : le nouveau SW prend le contrôle PENDANT la session */
    try {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!pendingUpdate) return;
        pendingUpdate = false;
        setTimeout(() => silentReload(lswVersionApplied() || 'arvexa-fast-v9.7'), 500);
      });
    } catch (e) {}

    /* Filet 2 : le SW notifie son activation (post-claim) — on note la
       version APPLIQUÉE pour l'anti-boucle. AUCUN toast : la mise à jour
       doit être invisible. */
    try {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data || {};
        if (data.type !== 'SW_ACTIVATED' || !data.version) return;
        const known = lswVersionApplied();
        markVersionApplied(data.version);
        if (known && known !== data.version && pendingUpdate) {
          pendingUpdate = false;
          setTimeout(() => silentReload(data.version), 500);
        }
      });
    } catch (e) {}

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('service-worker.js', {
          scope: './',
          updateViaCache: 'none'
        })
        .then((registration) => {
          console.log('[SW] Enregistré. Scope:', registration.scope);

          // Un nouveau SW attend déjà au chargement → il prend le contrôle tout de suite
          if (registration.waiting && navigator.serviceWorker.controller) {
            pendingUpdate = true;
            registration.waiting.postMessage({ type: 'SKIP_WAITING' });
          }

          registration.addEventListener('updatefound', () => {
            const newWorker = registration.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                // ⚡ Nouvelle version détectée → application IMMÉDIATE et silencieuse
                pendingUpdate = true;
                newWorker.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });

          // Le SW v9.7 fait déjà skipWaiting à l'install ; ce second filet
          // ne sert qu'aux navigateurs qui ne l'ont pas encore appliqué.
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!pendingUpdate) return;
            pendingUpdate = false;
            setTimeout(() => silentReload('arvexa-fast-v9.7'), 500);
          });

          // Réveil régulier : le SW est vérifié à chaque retour sur le site
          // et toutes les 10 minutes pendant l'usage → l'élève voit les
          // modifications dès sa navigation suivante, sans jamais rien faire.
          setInterval(() => {
            if (document.visibilityState === 'visible') {
              registration.update().catch(() => {});
            }
          }, 10 * 60 * 1000);

          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              registration.update().catch(() => {});
            }
          });
        })
        .catch((error) => {
          console.warn('[SW] Erreur:', error.message);
        });
    });
  }

  // ═══ 2b. BANNIÈRE D'INSTALLATION PWA — ✅ v10.5 : le code d'install-banner.js
  //    est fusionné en fin de CE fichier (fichier séparé supprimé, demande du
    //    propriétaire « tu modifies les HTML/JS pour l'injecter directement »).
    //    Plus aucune injection dynamique : la bannière démarre seule ci-dessous.

  // ═══ 3. INJECTION analytics.js ═══
  function injectAnalytics() {
    if (document.getElementById('arvexaAnalyticsScript')) return;
    if (window.location.pathname.includes('admin')) return;

    const script = document.createElement('script');
    script.id = 'arvexaAnalyticsScript';
    script.src = 'analytics.js';
    script.async = true;
    script.type = 'module';
    script.onerror = () => console.warn('[Analytics] non chargé');
    document.head.appendChild(script);
  }

  // ═══ 2c. PRÉCHARGEMENT FLUIDE (v1.4) ═══
  // Dès que l'élève presse un lien (pointerdown ≈ 100 ms AVANT la navigation),
  // la page suivante commence à se charger en tâche de fond → la transition
  // entre les pages reste quasi instantanée, même en 2G. Desktop : survol.
  function injectPrefetch() {
    if (window.__arvexaPrefetchInit) return;
    window.__arvexaPrefetchInit = true;

    let saveData = false;
    try {
      const c = navigator.connection;
      if (c && (c.saveData || c.effectiveType === 'slow-2g')) saveData = true;
    } catch (e) {}
    if (saveData) return;

    const seen = new Set();
    const isPrefetchable = (a) => {
      try {
        if (!a || a.target === '_blank' || a.hasAttribute('download')) return false;
        if (a.hasAttribute('data-no-prefetch')) return false;
        const href = a.getAttribute('href') || '';
        if (!href || href.startsWith('#') || href.startsWith('javascript:')) return false;
        const u = new URL(a.href, location.href);
        if (u.origin !== location.origin) return false;
        if (!/\.html?$/i.test(u.pathname) && u.pathname !== '/') return false;
        if (/admin|logout|conditions|confidentialite/i.test(u.pathname)) return false;
        return true;
      } catch (e) { return false; }
    };

    const prefetch = (a) => {
      try {
        const href = a.href;
        if (seen.has(href)) return;
        seen.add(href);
        const link = document.createElement('link');
        link.rel = 'prefetch';
        link.href = href;
        link.as = 'document';
        document.head.appendChild(link);
      } catch (e) {}
    };

    // Mobile : pointerdown (le doigt touche ≈ 80-120 ms avant le tap)
    document.addEventListener('pointerdown', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (isPrefetchable(a)) prefetch(a);
    }, { capture: true, passive: true });

    // Desktop : survol (120 ms de délai anti-fausse-manœuvre)
    document.addEventListener('mouseover', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (isPrefetchable(a)) {
        setTimeout(() => { if (a.isConnected && isPrefetchable(a)) prefetch(a); }, 120);
      }
    }, { capture: true, passive: true });
  }

  // ═══ 4. LANCEMENT ═══
  function boot() {
    injectAnalytics();
    injectPrefetch();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // ═══ 5. LOGS ═══
  window.addEventListener('online', () => console.log('[SW] En ligne'));
  window.addEventListener('offline', () => console.log('[SW] Hors ligne'));

  // ═══ 6. NETTOYAGE MANUEL (console) ═══
  window.arvexaClearSW = async () => {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) {
        if (reg.scope && reg.scope.includes('firebase-cloud-messaging-push-scope')) continue;
        await reg.unregister();
      }
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
      console.log('[SW] Tout nettoyé. Recharge la page.');
    } catch (e) {
      console.error(e);
    }
  };
})();

// ═════════════════════════════════════════════════════════════════════════
// ✅ v10.5 — INSTALL BANNER (v5.6) fusionné ici : ancien install-banner.js
// injecté dynamiquement par injectInstallBanner() → désormais exécuté
// directement sur toutes les pages qui chargent register-sw.js (zéro fetch,
// zéro 404). IIFE auto-protégée DOMContentLoaded, même comportement.
// ═════════════════════════════════════════════════════════════════════════
// ================================================================
// INSTALL BANNER — ARVEXA School (v5.6)
// Barrière d'installation demandée par le propriétaire :
// « dès l'ouverture dans Chrome, l'utilisateur reçoit une barrière
//   d'installation ; elle disparaît uniquement s'il a installé sur
//   son écran d'accueil ; elle reste active s'il revient dans Chrome »
//
// RÈGLES APPLIQUÉES :
//   1. App ouverte dans Chrome (navigateur)  → bannière AFFICHÉE.
//   2. App installée (mode standalone / iOS standalone) → JAMAIS.
//   3. Pas de bouton « fermer » : seule l'installation la fait partir.
//   4. Android/Chrome : bouton = prompt natif beforeinstallprompt.
//      iOS/Safari ou critères non remplis : modal « comment installer ».
// ================================================================
(function () {
  'use strict';

  var BANNER_ID = 'arvexaInstallBanner';
  var FLAG = 'arvexa_pwa_installed';

  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: minimal-ui)').matches) return true;
    } catch (e) {}
    if (window.navigator && window.navigator.standalone === true) return true; // iOS installé
    try {
      if (document.referrer && document.referrer.indexOf('android-app://') === 0) return true;
    } catch (e) {}
    return false;
  }

  function isIOS() {
    try {
      var ua = navigator.userAgent || '';
      if (/iphone|ipad|ipod/i.test(ua)) return true;
      // iPadOS 13+ se présente comme macOS avec écran tactile
      return /macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
    } catch (e) { return false; }
  }

  function markInstalled() {
    try { localStorage.setItem(FLAG, String(Date.now())); } catch (e) {}
  }

  function removeBanner() {
    try {
      var b = document.getElementById(BANNER_ID);
      if (b) b.remove();
      var s = document.getElementById(BANNER_ID + 'Style');
      if (s) s.remove();
      /* ✅ v8.79 — libérer l'espace bas réservé */
      document.documentElement.classList.remove('arvexa-ib-active');
    } catch (e) {}
  }

  /* ── Styles ──────────────────────────────────────────────────── */
  function injectStyles() {
    if (document.getElementById(BANNER_ID + 'Style')) return;
    var st = document.createElement('style');
    st.id = BANNER_ID + 'Style';
    st.textContent = [
      '#' + BANNER_ID + '{position:fixed;left:50%;transform:translateX(-50%);',
      'bottom:calc(14px + env(safe-area-inset-bottom,0px));z-index:9400;',
      '/* ✅ v8.89 — la bannière ne doit JAMAIS intercepter un clic destiné à',
      '   un bouton de la page (« Suivant »/« Créer mon compte ») : le',
      '   conteneur laisse passer les clics, seuls SES propres éléments',
      '   cliquables les reçoivent. */',
      'pointer-events:none;',
      'display:flex;align-items:center;gap:12px;padding:12px 14px;',
      'width:calc(100% - 28px);max-width:430px;border-radius:18px;',
      'background:#10100E;border:1px solid rgba(224,184,74,.42);',
      'box-shadow:0 12px 34px rgba(0,0,0,.45);color:#F5F0E8;',
      'font-family:Inter,system-ui,-apple-system,sans-serif;',
      'opacity:0;transition:opacity .4s ease;}',
      'html[data-theme="light"] #' + BANNER_ID + '{background:#FFFFFF;color:#22302A;',
      'border-color:rgba(184,134,11,.5);box-shadow:0 12px 30px rgba(26,58,42,.20);}',
      '#' + BANNER_ID + '.show{opacity:1;}',
      '#' + BANNER_ID + ' img{width:44px;height:44px;border-radius:12px;flex:0 0 auto;',
      'box-shadow:0 2px 8px rgba(0,0,0,.35);}',
      /* ✅ Correction prod — l'image et le texte n'ont AUCUN handler de clic :
         pointer-events:none (hérité) → un clic qui tombe sur eux atteint
         l'élément de formulaire EN DESSOUS (ex. checkbox « conditions » de
         register.html étape 5, couverte quand la bannière est affichée).
         Seul le bouton « Installer » reste interactif. */
      '#' + BANNER_ID + ' .ib-txt{flex:1 1 auto;min-width:0;pointer-events:none;}',
      '#' + BANNER_ID + ' .ib-title{font-size:13.5px;font-weight:700;letter-spacing:.2px;}',
      '#' + BANNER_ID + ' .ib-sub{font-size:11.5px;opacity:.78;margin-top:2px;line-height:1.45;}',
      '#' + BANNER_ID + ' img{pointer-events:none;}',
      '#' + BANNER_ID + ' .ib-btn{flex:0 0 auto;border:none;cursor:pointer;pointer-events:auto;',
      'background:linear-gradient(135deg,#E0B84A,#B8860B);color:#14120A;',
      'font-family:inherit;font-size:12.5px;font-weight:700;letter-spacing:.3px;',
      'padding:9px 16px;border-radius:999px;white-space:nowrap;}',
      '#' + BANNER_ID + ' .ib-btn:active{transform:scale(.97);}',
      '#arvexaInstallHow{position:fixed;inset:0;z-index:9600;display:flex;',
      'align-items:flex-end;justify-content:center;background:rgba(0,0,0,.55);',
      'font-family:Inter,system-ui,sans-serif;opacity:0;transition:opacity .3s ease;}',
      '#arvexaInstallHow.show{opacity:1;}',
      '#arvexaInstallHow .ih-card{background:#141412;color:#F5F0E8;width:100%;',
      'max-width:430px;border-radius:20px 20px 0 0;padding:22px 20px 26px;',
      'border-top:1px solid rgba(224,184,74,.4);}',
      'html[data-theme="light"] #arvexaInstallHow .ih-card{background:#FFFFFF;color:#22302A;}',
      '#arvexaInstallHow .ih-title{font-size:15px;font-weight:700;margin-bottom:14px;',
      'color:#E0B84A;}',
      '#arvexaInstallHow .ih-step{display:flex;gap:10px;margin-bottom:10px;',
      'font-size:13px;line-height:1.55;}',
      '#arvexaInstallHow .ih-num{flex:0 0 22px;height:22px;border-radius:50%;',
      'background:rgba(224,184,74,.15);color:#E0B84A;font-weight:700;font-size:12px;',
      'display:flex;align-items:center;justify-content:center;}',
      '#arvexaInstallHow .ih-close{margin-top:14px;width:100%;border:none;cursor:pointer;',
      'background:linear-gradient(135deg,#E0B84A,#B8860B);color:#14120A;',
      'font-family:inherit;font-size:13px;font-weight:700;padding:11px;border-radius:999px;}',
      '/* ✅ v8.79 — la bannière ne doit JAMAIS recouvrir les boutons de la page',
      '   (boutons « Suivant »/« Créer mon compte » du bas du formulaire)',
      ' : on réserve son espace en bas de page tant qu\u2019elle est affichée. */',
      'html.arvexa-ib-active body{padding-bottom:calc(104px + env(safe-area-inset-bottom,0px));}',
      'html.arvexa-ib-active body > .arvexa-ib-safe{padding-bottom:0;}'
    ].join('');
    document.head.appendChild(st);
  }

  /* ── Modal « comment installer » (iOS / prompt natif absent) ─── */
  function showHowTo() {
    if (document.getElementById('arvexaInstallHow')) return;
    var ios = isIOS();
    var steps = ios ? [
          'Touche le bouton <b>Partager</b> (le carré avec la flèche vers le haut, en bas de l\u2019écran).',
          'Dans la liste, touche <b>\u00ab\u00A0Sur l\u2019écran d\u2019accueil\u00A0\u00bb</b>.',
          'Puis touche <b>\u00ab\u00A0Ajouter\u00A0\u00bb</b> en haut à droite.'
        ] : [
          'Touche le menu <b>\u22ee</b> (les trois points, en haut à droite de Chrome).',
          'Touche <b>\u00ab\u00A0Installer l\u2019application\u00A0\u00bb</b> ou <b>\u00ab\u00A0Ajouter à l\u2019écran d\u2019accueil\u00A0\u00bb</b>.',
          'Confirme avec <b>\u00ab\u00A0Installer\u00A0\u00bb</b>.'
        ];
    var ov = document.createElement('div');
    ov.id = 'arvexaInstallHow';
    var card = document.createElement('div');
    card.className = 'ih-card';
    var title = document.createElement('div');
    title.className = 'ih-title';
    title.textContent = 'Installer ARVEXA sur ton téléphone';
    card.appendChild(title);
    steps.forEach(function (txt, i) {
      var row = document.createElement('div');
      row.className = 'ih-step';
      var n = document.createElement('span');
      n.className = 'ih-num';
      n.textContent = String(i + 1);
      var t = document.createElement('span');
      t.innerHTML = txt; // chaîne interne statique (pas d'entrée utilisateur)
      row.appendChild(n);
      row.appendChild(t);
      card.appendChild(row);
    });
    var close = document.createElement('button');
    close.className = 'ih-close';
    close.textContent = 'J\u2019ai compris';
    close.addEventListener('click', function () { ov.remove(); });
    card.appendChild(close);
    ov.appendChild(card);
    ov.addEventListener('click', function (e) { if (e.target === ov) ov.remove(); });
    document.body.appendChild(ov);
    requestAnimationFrame(function () { ov.classList.add('show'); });
  }

  /* ── Bannière ────────────────────────────────────────────────── */
  function showBanner() {
    if (isStandalone()) { markInstalled(); return; } // installé → jamais
    if (document.getElementById(BANNER_ID)) return;
    injectStyles();

    var bar = document.createElement('div');
    bar.id = BANNER_ID;
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'Installer l\u2019application ARVEXA');

    var img = document.createElement('img');
    img.src = 'icon.png';
    img.alt = 'ARVEXA';

    var txt = document.createElement('div');
    txt.className = 'ib-txt';
    var t1 = document.createElement('div');
    t1.className = 'ib-title';
    t1.textContent = 'Installe ARVEXA sur ton \u00e9cran d\u2019accueil';
    var t2 = document.createElement('div');
    t2.className = 'ib-sub';
    t2.textContent = 'Ouverture directe, plein \u00e9cran et tes r\u00e9visions toujours \u00e0 port\u00e9e de main.'; /* ✅ v8.91 — plus de promesse hors ligne (SW retiré) */
    txt.appendChild(t1);
    txt.appendChild(t2);

    var btn = document.createElement('button');
    btn.className = 'ib-btn';
    btn.type = 'button';
    btn.textContent = 'Installer';
    btn.addEventListener('click', function () {
      var p = window.__arvexaBIP || null;
      if (p && typeof p.prompt === 'function') {
        try {
          p.prompt();
          if (p.userChoice && typeof p.userChoice.then === 'function') {
            p.userChoice.then(function (res) {
              if (res && res.outcome === 'accepted') {
                markInstalled();
                removeBanner();
              }
              /* dismissed → la bannière reste (consigne propriétaire) */
              try { window.__arvexaBIP = null; } catch (e) {}
            }).catch(function () {});
          }
        } catch (e) { showHowTo(); }
      } else {
        showHowTo();
      }
    });

    bar.appendChild(img);
    bar.appendChild(txt);
    bar.appendChild(btn);
    document.body.appendChild(bar);
    /* ✅ v8.79 — réserver l'espace bas pour ne pas recouvrir les boutons */
    try { document.documentElement.classList.add('arvexa-ib-active'); } catch (e) {}
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { bar.classList.add('show'); });
    });
  }

  /* ── Capture du prompt natif (si register-sw.js ne l'a pas eu) ── */
  try {
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      window.__arvexaBIP = e;
    });
  } catch (e) {}

  try {
    window.addEventListener('appinstalled', function () {
      markInstalled();
      removeBanner();
    });
  } catch (e) {}

  function init() {
    if (isStandalone()) { markInstalled(); return; }
    /* légère attente : laisser l'écran de chargement ARVEXA jouer son rôle */
    setTimeout(showBanner, 1800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
