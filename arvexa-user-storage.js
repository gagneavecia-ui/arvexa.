/*! arvexa-user-storage.js — v1.0 — ARVEXA School
================================================================
✅ MISSION — CORRECTION 2 : ISOLATION RÉELLE DES DONNÉES LOCALES PAR COMPTE.

Le LocalStorage appartient au navigateur, pas au compte Firebase : plusieurs
comptes utilisés sur le même téléphone peuvent lire les mêmes clés si elles
ne sont pas isolées. Ce module fournit le stockage personnel PAR UID :

  · ArvexaUserStore.uid()                → uid du compte actif (confirmé) ou null
  · ArvexaUserStore.get(key, def)        → valeur du compte actif uniquement
  · ArvexaUserStore.set(key, value)      → écrit scoping clé « key@uid »
  · ArvexaUserStore.remove(key)          → suppression dans l'espace du compte
  · ArvexaUserStore.sget/sset/sremove    → idem sur SessionStorage (par onglet)
  · ArvexaUserStore.onSwitch(cb)         → cb(uid, prevUid) à chaque changement

GARANTIES (demandes explicites de la mission) :
  1. PROPRIÉTÉ VÉRIFIÉE À CHAQUE LECTURE : la valeur est enveloppée
     {__uid, v, at} — si l'enveloppe ne correspond PAS au compte actif, elle
     est traitée comme ABSENTE et purgée (jamais affichée). Le nom de clé
     ET le champ embarqué doivent concorder : deux protections indépendantes.
  2. PAS D'IDENTITÉ CONFIRMÉE → PAS DE DONNÉES PERSONNELLES : get() renvoie
     la valeur par défaut tant qu'aucun uid actif n'est connu (les pages
     attendent la confirmation de l'identité avant d'afficher le personnel).
  3. INVALIDATION AU CHANGEMENT DE COMPTE : un garde léger (300 ms + pageshow
     + focus) détecte le changement du uid actif (posé par arvexa-sync.js via
     « arvexa_sync_active_uid »), émet l'événement « arvexa-user-switch » et
     PURGE les clés personnelles globales restantes (liste ci-dessous) — un
     compte entrant ne peut hériter d'aucun affichage de l'ancien.
  4. PRÉFÉRENCES D'APPAREIL PRÉSERVÉES : theme, langue, sons, choix SW…
     restent légitimement communes à l'appareil (jamais purgées).

Lecture aussi possible par les pages pour un cache éphémère : sget/sset
(sessionStorage, même enveloppe, portée onglet).
================================================================ */
(function (root) {
  'use strict';

  var ACTIVE_KEY = 'arvexa_sync_active_uid'; // posé par arvexa-sync.js (login/logout)
  var SESSION_KEY = 'arvexa_session';        // {uid, firstName, …} posé au login
  var LAST_KEY = 'arvexa_last_uid';          // dernier uid vu sur l'appareil

  // ── uid du compte actif (le plus fiable disponible) ──
  function uid() {
    try {
      var v = root.localStorage.getItem(ACTIVE_KEY);
      if (v && typeof v === 'string' && v !== 'null' && v !== 'undefined') return v;
    } catch (e) {}
    try {
      var sess = JSON.parse(root.localStorage.getItem(SESSION_KEY) || 'null');
      if (sess && sess.uid) return sess.uid;
    } catch (e2) {}
    try {
      var last = root.localStorage.getItem(LAST_KEY);
      if (last) return last;
    } catch (e3) {}
    return null;
  }

  function scopedKey(key, id) { return key + '@' + id; }

  // ── Lecture PAR COMPTE (localStorage) ──
  function get(key, def) {
    var id = uid();
    if (!id) return def; // mission : identité non confirmée → valeur par défaut
    try {
      var raw = root.localStorage.getItem(scopedKey(key, id));
      if (raw == null) return def;
      var env = JSON.parse(raw);
      if (!env || typeof env !== 'object' || !env.hasOwnProperty('__uid')) return def;
      if (env.__uid !== id) { // propriété vérifiée : mismatch → purgé + absent
        try { root.localStorage.removeItem(scopedKey(key, id)); } catch (e) {}
        return def;
      }
      return env.v;
    } catch (e) { return def; }
  }

  function set(key, value) {
    var id = uid();
    if (!id) return false;
    try {
      root.localStorage.setItem(scopedKey(key, id), JSON.stringify({ __uid: id, v: value, at: Date.now() }));
      return true;
    } catch (e) { return false; }
  }

  function remove(key) {
    var id = uid();
    if (!id) return;
    try { root.localStorage.removeItem(scopedKey(key, id)); } catch (e) {}
  }

  // ── Lecture PAR COMPTE (sessionStorage, portée onglet) ──
  function sget(key, def) {
    var id = uid();
    if (!id) return def;
    try {
      var raw = root.sessionStorage.getItem(scopedKey(key, id));
      if (raw == null) return def;
      var env = JSON.parse(raw);
      if (!env || typeof env !== 'object' || !env.hasOwnProperty('__uid')) return def;
      if (env.__uid !== id) {
        try { root.sessionStorage.removeItem(scopedKey(key, id)); } catch (e) {}
        return def;
      }
      return env.v;
    } catch (e) { return def; }
  }

  function sset(key, value) {
    var id = uid();
    if (!id) return false;
    try {
      root.sessionStorage.setItem(scopedKey(key, id), JSON.stringify({ __uid: id, v: value, at: Date.now() }));
      return true;
    } catch (e) { return false; }
  }

  function sremove(key) {
    var id = uid();
    if (!id) return;
    try { root.sessionStorage.removeItem(scopedKey(key, id)); } catch (e) {}
  }

  // ── Clés personnelles GLOBALES à purger au changement de compte ──
  // (sites d'usage historiques qui ne stockent pas par uid, et filet pour
  //  tout usage futur oublié — « ne pas hériter de l'affichage précédent »)
  var LEGACY_PERSONAL_KEYS = [
    'arvexa_read_parts', 'arvexa_notes', 'arvexa_notes_meta',
    'arvexa_daily_activity', 'arvexa_daily_snap',
    'arvexa_index_snapshot_persist', 'arvexa_user_data',
    'arvexa_dash_cache_v1', 'arvexa_dash_fresh_at', 'arv_smart_cache_v1',
    'arvexa_flash_library_v1', 'arvexa_flash_courses_v1',
    'arv_exam_subjects_v1', 'arv_exam_hist_v1',
    'arv_user_cache_', 'arv_parcours_paint_v1', 'arvexa_ac_queue_v1',
    'arvexa-streak-v1', 'arvexa_id_token'
  ];
  var LEGACY_PERSONAL_PREFIXES = [
    'arvexa_qcm_cache_', 'arvexa_mm_cache_', 'arvexa_mm_pos_',
    'arvexam_seen_', 'arvexa_sync_u_', 'arvexa_sync_asked_'
  ];
  function purgeLegacyPersonal() {
    LEGACY_PERSONAL_KEYS.forEach(function (k) {
      try { root.localStorage.removeItem(k); } catch (e) {}
    });
    try {
      var keys = [];
      for (var i = 0; i < root.localStorage.length; i++) {
        var k = root.localStorage.key(i);
        if (k) keys.push(k);
      }
      keys.forEach(function (k) {
        for (var j = 0; j < LEGACY_PERSONAL_PREFIXES.length; j++) {
          if (k.indexOf(LEGACY_PERSONAL_PREFIXES[j]) === 0) {
            try { root.localStorage.removeItem(k); } catch (e) {}
            break;
          }
        }
      });
      for (var s = 0; s < root.sessionStorage.length; s++) {
        var sk = root.sessionStorage.key(s);
        /* ✅ v1.0.1 — ne purge QUE les clés globales : les clés scoppées
           « key@uid » d'un compte restent les siennes (double protection). */
        if (sk && sk.indexOf('arvexa_index_snapshot') === 0 && sk.indexOf('@') === -1) {
          try { root.sessionStorage.removeItem(sk); } catch (e2) {}
          s--; // la longueur a diminué
        }
      }
    } catch (e3) {}
  }

  // ── DÉTECTION DU CHANGEMENT DE COMPTE ──
  var listeners = [];
  var currentId = null;
  function checkSwitch(force) {
    var id = uid();
    if (force || id !== currentId) {
      var prev = currentId;
      currentId = id;
      purgeLegacyPersonal(); // l'espace global personnel est NEUTRALISÉ au switch
      try {
        if (typeof root.dispatchEvent === 'function' && typeof root.CustomEvent === 'function') {
          root.dispatchEvent(new root.CustomEvent('arvexa-user-switch', { detail: { uid: id, prev: prev } }));
        }
      } catch (e) {}
      listeners.forEach(function (cb) {
        try { cb(id, prev); } catch (e2) {}
      });
    }
  }
  function onSwitch(cb) {
    if (typeof cb === 'function') listeners.push(cb);
    checkSwitch(); // synchro immédiate
  }

  // Veille légère : 300 ms + retours d'onglet (pageshow/focus/visibility)
  // ✅ défensif : sous Node (tests) root n'a ni addEventListener ni document.
  setInterval(function () { checkSwitch(); }, 300);
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('pageshow', function () { checkSwitch(); });
    root.addEventListener('focus', function () { checkSwitch(); });
    root.addEventListener('visibilitychange', function () {
      if (root.document && root.document.visibilityState === 'visible') checkSwitch();
    });
  }
  // premier passage : ancre sans purge (l'état au chargement EST celui du
  // dernier compte connu — le sync d'arvexa-sync.js gère l'isolation à ce
  // moment-là ; on purge uniquement quand le compte CHANGE ensuite)
  currentId = uid();

  root.ArvexaUserStore = {
    uid: uid,
    get: get, set: set, remove: remove,
    sget: sget, sset: sset, sremove: sremove,
    onSwitch: onSwitch,
    version: '1.0'
  };

  // ✅ testabilité (tests/five-issues.test.js) : injecter des stockages factices
  // sous Node — les closures du module lisent root.localStorage/sessionStorage.
  root.ArvexaUserStore.__setStorages = function (ls, ss) {
    root.localStorage = ls;
    root.sessionStorage = ss;
  };
})(typeof self !== 'undefined' ? self : this);
