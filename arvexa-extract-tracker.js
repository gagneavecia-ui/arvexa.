/* ═══════════════════════════════════════════════════════════════════
   ARVEXA — ARVEXA-EXTRACT-TRACKER.JS (✅ v8.82 — NOUVEAU)
   POP-UP GLOBALE D'EXTRACTION / D'ANALYSE — sur TOUTES les pages.
   ═══════════════════════════════════════════════════════════════════
   Demande du propriétaire : « tu peux être dans n'importe quelle page —
   marketplace, la page épreuve, la page flashcard, peu importe — mais
   lorsque tu lances une extraction et un résumé de ton cours, dès que
   c'est prêt tu reçois un pop-up pour te dire que c'est prêt ; le pop-up
   est appuyable et te dirige directement vers la section du cours » +
   « un compteur fiable du pourcentage restant, connecté à
   l'intelligence artificielle ».

   DEUX SOURCES DE VÉRITÉ, COMPLÉMENTAIRES :
   1. LOCALE (miroir) — arv-progress.html écrit chaque état de l'EXTRACTION
      (OCR photos/PDF : pourcentage par lots réellement terminés) dans
      localStorage 'arvexa_extract_jobs_v1' + événement 'arvexa:extract'.
      → vu sur cette page, les autres pages SPA et les AUTRES onglets
      (événement storage). Fonctionne même hors-ligne.
   2. SERVEUR (aiJob) — api/progress.js écrit le VRAI état de l'ANALYSE IA
      dans users/{uid}.aiJob au fil de l'eau (détection matière → blocs
      générés un à un → section créée / échec). Lu ici par snapshot
      Firestore → fiable même après rechargement, sur toutes les pages.

   COMPORTEMENTS :
   · analyse/extraction en cours → carte discrète avec % RÉEL + barre ;
     tap → ouvre la page Résumé (où tout continue en arrière-plan).
   · « done » (section créée) → pop-up « Ton cours est prêt » APPUYABLE
     → ouvre DIRECTEMENT la section : arv-progress.html#/section/{matière}/
     {chapitre}/{section} (routage par hash déjà supporté par la page).
   · « failed » → pop-up honnête « à relancer depuis le Résumé » (tappable).
   · zéro doublon (ids déjà affichés), purge automatique après 24 h,
     aucune UI sur la page Résumé elle-même (elle a ses propres écrans).
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__ARV_EXTRACT_TRACKER__) return;
  window.__ARV_EXTRACT_TRACKER__ = true;

  var MIRROR_KEY = 'arvexa_extract_jobs_v1';
  var SEEN_KEY = 'arvexa_extract_seen_v1';
  var IS_RESUME_PAGE = /(^|\/)arv-progress\.html?($|\?|#)/i.test(location.pathname + location.search);

  /* ── déjà affichés (anti-doublon) ─────────────────────────────── */
  var seen = {};
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch (e) { seen = {}; }
  function markSeen(key) {
    seen[key] = Date.now();
    try {
      for (var k in seen) { if (seen[k] && Date.now() - seen[k] > 24 * 3600 * 1000) delete seen[k]; }
      localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    } catch (e) {}
  }
  function wasSeen(key) { return !!seen[key]; }

  /* ── UI (recréée si l'échange SPA a remplacé le body) ─────────── */
  var el = null, elTitle = null, elSub = null, elPct = null, elBar = null, currentTap = null;
  function ensureUI() {
    if (el && document.contains(el)) return el;
    el = document.getElementById('arvExtractToast');
    if (el && document.contains(el)) return el;
    el = document.createElement('div');
    el.id = 'arvExtractToast';
    el.setAttribute('role', 'status');
    el.innerHTML =
      '<button type="button" class="aet-card" id="aetCard">' +
      '  <span class="aet-ico" id="aetIco"><span class="aet-spin"></span></span>' +
      '  <span class="aet-body">' +
      '    <span class="aet-title" id="aetTitle"></span>' +
      '    <span class="aet-sub" id="aetSub"></span>' +
      '    <span class="aet-barwrap"><span class="aet-bar" id="aetBar"></span></span>' +
      '  </span>' +
      '  <span class="aet-pct" id="aetPct"></span>' +
      '</button>';
    document.body.appendChild(el);
    elTitle = el.querySelector('#aetTitle');
    elSub = el.querySelector('#aetSub');
    elPct = el.querySelector('#aetPct');
    elBar = el.querySelector('#aetBar');
    var card = el.querySelector('#aetCard');
    card.addEventListener('click', function () {
      if (typeof currentTap === 'function') currentTap();
    });
    injectCss();
    return el;
  }
  function injectCss() {
    if (document.getElementById('arv-extract-style')) return;
    var st = document.createElement('style');
    st.id = 'arv-extract-style';
    st.textContent =
      '#arvExtractToast{position:fixed;top:calc(10px + env(safe-area-inset-top,0px));left:50%;transform:translate(-50%,-140%);z-index:99990;width:min(430px,calc(100vw - 20px));transition:transform .38s cubic-bezier(.22,1,.36,1);pointer-events:none;}' +
      '#arvExtractToast.show{transform:translate(-50%,0);pointer-events:auto;}' +
      '#arvExtractToast .aet-card{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:12px 14px;border-radius:18px;border:1px solid rgba(224,184,74,.34);background:rgba(16,14,10,.96);box-shadow:0 10px 34px rgba(0,0,0,.5);cursor:pointer;color:#F5F1E8;font-family:inherit;}' +
      '#arvExtractToast .aet-ico{flex:0 0 40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;background:rgba(224,184,74,.14);font-size:17px;}' +
      '#arvExtractToast .aet-body{flex:1;min-width:0;}' +
      '#arvExtractToast .aet-title{display:block;font-size:13.5px;font-weight:700;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '#arvExtractToast .aet-sub{display:block;font-size:11.5px;color:#B9AE93;line-height:1.3;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '#arvExtractToast .aet-barwrap{display:block;height:4px;border-radius:6px;background:rgba(255,255,255,.10);margin-top:7px;overflow:hidden;}' +
      '#arvExtractToast .aet-bar{display:block;height:100%;width:0%;border-radius:6px;background:linear-gradient(90deg,#E0B84A,#F0D07A);transition:width .5s ease;}' +
      '#arvExtractToast .aet-pct{flex:0 0 auto;font-size:12px;font-weight:800;color:#E0B84A;min-width:44px;text-align:right;}' +
      '#arvExtractToast .aet-spin{width:16px;height:16px;border-radius:50%;border:2px solid rgba(224,184,74,.25);border-top-color:#E0B84A;display:block;animation:aetSpin .8s linear infinite;}' +
      '@keyframes aetSpin{to{transform:rotate(360deg)}}' +
      '#arvExtractToast.done .aet-spin{animation:none;border:none;width:auto;height:auto;}' +
      '#arvExtractToast.done .aet-card{border-color:rgba(74,222,128,.4);}' +
      '#arvExtractToast.done .aet-ico{background:rgba(74,222,128,.14);}' +
      '#arvExtractToast.fail .aet-card{border-color:rgba(248,113,113,.4);}' +
      '#arvExtractToast.fail .aet-ico{background:rgba(248,113,113,.14);}' +
      'html[data-theme="light"] #arvExtractToast .aet-card{background:rgba(250,247,238,.98);color:#1C1917;}' +
      'html[data-theme="light"] #arvExtractToast .aet-sub{color:#6B6353;}' +
      '@media (prefers-reduced-motion: reduce){#arvExtractToast{transition:none;}}';
    (document.head || document.documentElement).appendChild(st);
  }
  function hideUI() {
    if (!el) return;
    el.classList.remove('show');
  }
  function showUI(opts) {
    if (IS_RESUME_PAGE) return; /* la page Résumé a ses écrans propres */
    ensureUI();
    elTitle.textContent = opts.title || '';
    elSub.textContent = opts.sub || '';
    elPct.textContent = (typeof opts.pct === 'number') ? (opts.pct + ' %') : (opts.pctText || '');
    elBar.style.width = (typeof opts.pct === 'number' ? Math.max(0, Math.min(100, opts.pct)) : 0) + '%';
    el.classList.toggle('done', opts.state === 'done');
    el.classList.toggle('fail', opts.state === 'failed');
    el.querySelector('#aetIco').innerHTML = opts.state === 'done'
      ? '<i class="fas fa-circle-check" style="color:#4ADE80"></i>'
      : (opts.state === 'failed' ? '<i class="fas fa-circle-exclamation" style="color:#F87171"></i>'
        : (opts.state === 'extrait' ? '<i class="fas fa-file-lines" style="color:#E0B84A"></i>' : '<span class="aet-spin"></span>'));
    currentTap = opts.tap || null;
    el.classList.add('show');
  }

  function goResume() {
    var url = 'arv-progress.html';
    try {
      if (window.__ARV_SPA__ && window.__ARV_SPA__.navigate) { window.__ARV_SPA__.navigate(url); return; }
    } catch (e) {}
    window.location.href = url;
  }
  function goSection(subject, chapterId, sectionId) {
    if (!subject || !chapterId || !sectionId) { goResume(); return; }
    var url = 'arv-progress.html#/section/' + encodeURIComponent(subject) + '/' + encodeURIComponent(chapterId) + '/' + encodeURIComponent(sectionId);
    try {
      if (window.__ARV_SPA__ && window.__ARV_SPA__.navigate) { window.__ARV_SPA__.navigate(url); return; }
    } catch (e) {}
    window.location.href = url;
  }

  /* ── état courant : priorité au SERVEUR (aiJob), sinon miroir local ── */
  var serverJob = null;   /* users/{uid}.aiJob (Firestore) */
  var localJobs = {};     /* miroir localStorage */

  function latestLocal() {
    var best = null;
    for (var k in localJobs) {
      var j = localJobs[k];
      if (!j) continue;
      if (!best || (j.updatedAt || 0) > (best.updatedAt || 0)) best = j;
    }
    return best;
  }
  function jobFresh(j) { return j && j.updatedAt && (Date.now() - j.updatedAt < 2 * 3600 * 1000); }

  function paint() {
    /* 1) SERVEUR : la vérité de l'ANALYSE IA */
    if (serverJob && jobFresh(serverJob)) {
      var s = serverJob.status;
      if (s === 'running') {
        var label = serverJob.phase === 'matiere' ? 'Détection de la matière…'
          : (serverJob.total ? 'Rédaction de ton résumé… bloc ' + (serverJob.done || 0) + '/' + serverJob.total : 'Rédaction de ton résumé…');
        showUI({
          title: 'Analyse de ton cours en cours',
          sub: label + ' — tu peux naviguer, tout continue',
          pct: serverJob.pct, state: 'running', tap: goResume
        });
        return;
      }
      if (s === 'done') {
        var key = 'srv-done:' + (serverJob.sectionId || serverJob.updatedAt || '');
        if (!wasSeen(key)) {
          markSeen(key);
          showUI({
            title: '✅ Ton cours est prêt : « ' + (serverJob.sectionTitle || 'Section') + ' »',
            sub: 'Touche pour l\u2019ouvrir dans ton Résumé',
            pct: 100, state: 'done',
            tap: function () { goSection(serverJob.subject, serverJob.chapterId, serverJob.sectionId); }
          });
          /* auto-masque après 14 s */
          setTimeout(function () { if (el && el.classList.contains('done')) hideUI(); }, 14000);
        }
        return;
      }
      if (s === 'failed') {
        var keyF = 'srv-fail:' + (serverJob.finishedAt || serverJob.updatedAt || '');
        if (!wasSeen(keyF)) {
          markSeen(keyF);
          showUI({
            title: 'Analyse interrompue',
            sub: 'Ton texte est conservé — relance depuis ton Résumé',
            pct: null, pctText: '↻', state: 'failed', tap: goResume
          });
          setTimeout(function () { if (el && el.classList.contains('fail')) hideUI(); }, 12000);
        }
        return;
      }
    }
    /* 2) MIROIR LOCAL : extraction OCR (photos/PDF) et analyses vues de côté */
    var j = latestLocal();
    if (j && jobFresh(j)) {
      if (j.status === 'running' || j.status === 'analyse') {
        /* ✅ v8.87 — JOB FIGÉ : un job local « en cours » qui n'a plus bougé
           depuis plus de 4 minutes est considéré perdu (le serveur n'a pas
           répondu — panne réseau, quota, onglet tué). Au lieu d'un spinner
           éternel, on l'affiche comme interrompu puis on l'efface du miroir :
           l'élève garde son texte (brouillon) et peut relancer. */
        var STALE_MS = 4 * 60 * 1000;
        var lastTouch = j.updatedAt || j.startedAt || 0;
        if (lastTouch && (Date.now() - lastTouch) > STALE_MS) {
          var keyS = 'loc-stale:' + (j.id || '') + ':' + lastTouch;
          if (!wasSeen(keyS)) {
            markSeen(keyS);
            showUI({
              title: 'Analyse interrompue',
              sub: 'Ton cours est conservé — relance depuis ton Résumé',
              pct: null, pctText: '↻', state: 'failed', tap: goResume
            });
            setTimeout(function () { if (el && el.classList.contains('fail')) hideUI(); }, 12000);
            /* nettoie le miroir pour ne pas reparler d'un job mort */
            try {
              var mj = JSON.parse(localStorage.getItem(MIRROR_KEY) || '{}') || {};
              delete mj[j.id];
              localStorage.setItem(MIRROR_KEY, JSON.stringify(mj));
              localJobs = mj;
            } catch (e2) {}
          }
          return;
        }
        showUI({
          title: j.status === 'analyse' ? 'Analyse de ton cours en cours' : (j.label || 'Extraction de ton cours…'),
          sub: (j.status === 'analyse' ? 'Analyse en cours — tu peux naviguer' : 'Extraction en arrière-plan — touche pour suivre'),
          pct: (typeof j.pct === 'number') ? j.pct : 0, state: 'running', tap: goResume
        });
        return;
      }
      if (j.status === 'extrait') {
        var keyE = 'loc-extrait:' + j.id + ':' + (j.updatedAt || 0);
        if (!wasSeen(keyE)) {
          markSeen(keyE);
          showUI({
            title: 'Texte extrait — vérifie-le dans ton Résumé',
            sub: 'Touche pour vérifier puis lancer l\u2019analyse',
            pct: 100, state: 'extrait', tap: goResume
          });
          setTimeout(function () { hideUI(); }, 12000);
        }
        return;
      }
    }
    /* rien en cours → UI cachée (elle reste recréable au prochain état) */
    hideUI();
  }

  /* ── source 1 : miroir localStorage ───────────────────────────── */
  function readMirror() {
    try { localJobs = JSON.parse(localStorage.getItem(MIRROR_KEY) || '{}') || {}; } catch (e) { localJobs = {}; }
    paint();
  }
  window.addEventListener('storage', function (e) {
    if (e.key === null || e.key === MIRROR_KEY || e.key === 'arvexa_extract_seen_v1') readMirror();
  });
  window.addEventListener('arvexa:extract', function (e) {
    try {
      var d = e && e.detail;
      if (d && d.id && d.status !== 'removed') { localJobs[d.id] = Object.assign({}, localJobs[d.id] || {}, d); paint(); }
      else readMirror();
    } catch (err) {}
  });
  /* même document (SPA) : la page Résumé écrit localStorage sans event
     storage visible pour SOI — léger polling de sécurité */
  setInterval(readMirror, 2000);
  document.addEventListener('arvexa:spa:navigated', function () {
    /* l'échange SPA détruit l'UI → recréation au prochain paint */
    el = null; ensureUI(); readMirror();
  });
  window.addEventListener('pageshow', function (ev) { if (ev && ev.persisted) { el = null; ensureUI(); readMirror(); } });

  /* ── source 2 : SERVEUR users/{uid}.aiJob (Firestore) ─────────── */
  (function startServerListener() {
    var CFG = {
      apiKey: 'AIzaSyDHscOXw3rLuhV6z1Cny-bdYCumqpnG7QE',
      authDomain: 'arvexa-fbf10.firebaseapp.com',
      projectId: 'arvexa-fbf10',
      storageBucket: 'arvexa-fbf10.firebasestorage.app',
      messagingSenderId: '920108330053',
      appId: '1:920108330053:web:f532d71cbc2c824bc7472c'
    };
    var BASE = 'https://www.gstatic.com/firebasejs/12.12.1/';
    function imp(name) {
      return import(BASE + name + '.js').catch(function () { return null; });
    }
    /* démarrage tardif et paresseux : n'alourdit jamais l'ouverture */
    setTimeout(function () {
      Promise.all([imp('firebase-app'), imp('firebase-auth'), imp('firebase-firestore')]).then(function (mods) {
        var appM = mods[0], authM = mods[1], fsM = mods[2];
        if (!appM || !authM || !fsM) return;
        var app;
        try { app = appM.getApps ? (appM.getApps().length ? appM.getApps()[0] : appM.initializeApp(CFG)) : appM.initializeApp(CFG); }
        catch (e) { return; }
        var auth = authM.getAuth(app);
        var db = fsM.getFirestore(app);
        authM.onAuthStateChanged(auth, function (user) {
          if (!user || !fsM.onSnapshot) return;
          try {
            fsM.onSnapshot(fsM.doc(db, 'users', user.uid), function (snap) {
              var d = snap && snap.data ? snap.data() : null;
              serverJob = (d && d.aiJob) ? d.aiJob : null;
              if (serverJob && serverJob.updatedAt && serverJob.updatedAt.toMillis) {
                serverJob.updatedAt = serverJob.updatedAt.toMillis();
              }
              /* ✅ v10.20 — le doc users/{uid} lu EN DIRECT re-seed le solde de
                 crédits (ARVEXA_CREDITS.seed) : les pastilles suivent le débit
                 serveur sur toutes les pages SANS recharger (ex : résumé par
                 photo, épreuve async, remboursement). Le serveur reste la
                 seule autorité : on ne fait que propager sa vérité. */
              try {
                if (d && window.ARVEXA_CREDITS && window.ARVEXA_CREDITS.seed) {
                  window.ARVEXA_CREDITS.seed(d);
                }
              } catch (e0) {}
              paint();
            }, function () { /* permissions/ offline : silencieux */ });
          } catch (e) {}
        });
      });
    }, 2500);
  })();

  readMirror();
  console.log('📡 ARVEXA — extract-tracker v8.82 : pop-up globale extraction/analyse (toutes pages)');
})();
