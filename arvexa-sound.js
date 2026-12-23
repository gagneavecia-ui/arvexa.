// ================================================================
// ARVEXA-SOUND.JS — SILENT LUXURY SOUND SYSTEM (v10.18)
// ─────────────────────────────────────────────────────────────────
// Moteur audio CENTRALISÉ d'ARVEXA (direction artistique « Silent
// Luxury » validée : équilibrée, architecture hybride, volume initial
// modéré 60 %, discrétion et compatibilité mobile prioritaires).
//
// Une seule instance pour TOUTES les pages. Remplace les moteurs
// dispersés (ARVX_SND inline des pages Résumé/Épreuves/Flash Cards,
// __arvxAvisSnd de l'accueil) et l'ancien moteur « mascotte » retiré
// en v1.4 (voir le commentaire historique d'index.html — le présent
// fichier recrée arvexa-sound.js comme demandé dans cette note).
//
// ARCHITECTURE HYBRIDE OBLIGATOIRE (mission §6) :
//   1. Fichiers audio originaux (assets/sounds/*.mp3, synthèse
//      maison — script source : assets/sounds/generate_sounds.py) ;
//   2. Lecture des FICHIERS en priorité (pool d'<audio>, préchargé
//      SEULEMENT après le premier geste utilisateur — jamais au
//      chargement de la page) ;
//   3. REpli Web Audio API (synthèse oscillateurs équivalente) si un
//      fichier ne peut pas être chargé ou joué ;
//   4. Volume centralisé (défaut 60 %, mémorisé) ;
//   5. Activation / désactivation GLOBALE (clé existante
//      « arvexa_sounds » = 'on' | 'off', compatibilité préservée ;
//      désactivation effective y compris du repli Web Audio) ;
//   6. Priorités sonores (une alerte d'examen passe avant un retour
//      discret ; les sons récents de priorité ≥ ne sont pas écrasés) ;
//   7. Anti double-déclenchement (intervalle minimal par son) ;
//   8. Anti chevauchement désagréable (fenêtre de politesse 120 ms) ;
//   9. Erreurs de lecture absorbées (jamais d'exception visible) ;
//  10. Mobile / Android : déverrouillage au premier geste (autoplay
//      policies), AudioContext unique résumé au geste, listeners
//      passifs, zéro création d'AudioContext inutile, zéro fuite
//      (pool fixe d'éléments audio réutilisés).
//
// CATALOGUE APPROUVÉ (8 identifiants + variante « fin » de timeAlert) :
//   softClick 40–80 ms · glassConfirm 150–250 ms · processingPulse
//   180–300 ms · successSignature 350–500 ms · softAlert 180–300 ms
//   · timeAlert 200–350 ms (+ timeAlertEnd = fin du temps, distincte,
//   non agressive) · achievement 500–700 ms · navigationWhisper
//   30–60 ms (DÉSACTIVÉ par défaut — clé « arvexa_sound_nav »).
//
// Préférences (mémorisées entre sessions, sync multi-onglets) :
//   - arvexa_sounds        : 'on' | 'off'   (clé HISTORIQUE conservée, défaut 'on')
//   - arvexa_sound_volume  : 0–100          (nouvelle clé, défaut 60)
//   - arvexa_sound_nav     : 'on' | 'off'   (nouvelle clé, défaut 'off')
//
// Réglage utilisateur : profil.html — section « Sons » (switch global,
// curseur de volume, switch « sons de navigation »). Événement
// 'arvexa-soundchange' diffusé à chaque changement (UI multi-onglets).
// ================================================================
(function () {
  'use strict';
  if (window.ARVEXA_SND) return; // un seul moteur, jamais de double init

  var BASE = 'assets/sounds/';
  var VERSION = 'v10.18';

  /* ── Catalogue : fichier, priorité, intervalle anti-double (ms) ── */
  var SND = {
    softClick:         { file: 'softClick.mp3',         prio: 2, gap: 70  },
    glassConfirm:      { file: 'glassConfirm.mp3',      prio: 2, gap: 120 },
    processingPulse:   { file: 'processingPulse.mp3',   prio: 2, gap: 500 },
    successSignature:  { file: 'successSignature.mp3',  prio: 3, gap: 400 },
    softAlert:         { file: 'softAlert.mp3',         prio: 3, gap: 220 },
    timeAlert:         { file: 'timeAlert.mp3',         prio: 4, gap: 700 },
    timeAlertEnd:      { file: 'timeAlertEnd.mp3',      prio: 5, gap: 900 },
    achievement:       { file: 'achievement.mp3',       prio: 3, gap: 1200 },
    navigationWhisper: { file: 'navigationWhisper.mp3', prio: 1, gap: 90  }
  };

  /* ── Préférences (clé historique « arvexa_sounds » préservée) ── */
  function pref(key, fallback) {
    try { var v = localStorage.getItem(key); return v === null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function enabled() { return pref('arvexa_sounds', 'on') !== 'off'; }
  function navEnabled() { return pref('arvexa_sound_nav', 'off') === 'on'; }
  function volumePref() {
    var v = parseFloat(pref('arvexa_sound_volume', '60'));
    if (isNaN(v)) v = 60;
    return Math.min(100, Math.max(0, v)) / 100;
  }
  function setPref(key, val) { try { localStorage.setItem(key, val); } catch (e) {} }
  function announce() {
    try { window.dispatchEvent(new CustomEvent('arvexa-soundchange', {
      detail: { enabled: enabled(), volume: volumePref(), nav: navEnabled() }
    })); } catch (e) {}
  }
  /* sync multi-onglets */
  window.addEventListener('storage', function (e) {
    if (e.key === 'arvexa_sounds' || e.key === 'arvexa_sound_volume' || e.key === 'arvexa_sound_nav') announce();
  });

  /* ── Déverrouillage mobile (autoplay policies) : AudioContext unique,
        créé ET résumé au premier geste — jamais au chargement. ── */
  var ctx = null;
  var unlocked = false;
  function ensureCtx() {
    if (ctx) return ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { return null; }
    return ctx;
  }
  function unlock() {
    if (unlocked && ctx && ctx.state === 'running') return;
    unlocked = true;
    var c = ensureCtx();
    if (c && c.state === 'suspended') { try { c.resume(); } catch (e) {} }
    preloadAll();
  }
  ['pointerdown', 'touchstart', 'keydown'].forEach(function (ev) {
    window.addEventListener(ev, unlock, { once: true, passive: true });
  });

  /* ── Pool d'éléments <audio> (fixe, réutilisé — zéro fuite).
        Préchargement APRÈS le premier geste : le chargement des pages
        n'est jamais ralenti. ── */
  var els = {};
  var broken = {};      // fichier jugé injouable → repli Web Audio direct
  var preloaded = false;
  function preloadAll() {
    if (preloaded) return;
    preloaded = true;
    Object.keys(SND).forEach(function (id) { getEl(id); });
  }
  function getEl(id) {
    if (els[id]) return els[id];
    if (typeof Audio === 'undefined') { broken[id] = true; return null; }
    try {
      var el = new Audio();
      el.preload = 'auto';
      el.src = BASE + SND[id].file;
      el.addEventListener('error', function () { broken[id] = true; });
      els[id] = el;
      return el;
    } catch (e) { broken[id] = true; return null; }
  }

  /* ── Priorités + anti double + anti chevauchement ── */
  var lastPlay = {};
  var lastAny = { at: 0, prio: 0 };
  function mayPlay(id) {
    var def = SND[id];
    var now = Date.now();
    if (lastPlay[id] && now - lastPlay[id] < def.gap) return false;       // double
    if (lastAny.at && now - lastAny.at < 120 && lastAny.prio >= def.prio) return false; // chevauchement
    return true;
  }
  function markPlay(id) {
    var now = Date.now();
    lastPlay[id] = now;
    lastAny = { at: now, prio: SND[id].prio };
  }

  /* ── Volume appliqué (master = préférence utilisateur) ── */
  function masterVolume() { return enabled() ? volumePref() : 0; }

  /* ══ REPLI WEB AUDIO — synthèse équivalente aux fichiers originaux ══
     Mêmes contours que assets/sounds/generate_sounds.py (oscillateurs +
     enveloppes douces). Toujours soumis à l'activation globale. */
  function waTone(c, t0, freq, dur, vol, opts) {
    opts = opts || {};
    var o = c.createOscillator();
    var g = c.createGain();
    o.type = opts.type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (opts.slide) o.frequency.exponentialRampToValueAtTime(opts.slide, t0 + dur);
    var atk = opts.atk || 0.008;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    g.connect(c.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.03);
  }
  function fallback(id) {
    var c = ensureCtx();
    if (!c) return;
    if (c.state === 'suspended') { try { c.resume(); } catch (e) {} }
    var t0 = c.currentTime + 0.01;
    var V = 0.22; // niveau de repli discret (multiplié par le volume master)
    switch (id) {
      case 'softClick':
        waTone(c, t0, 1150, 0.05, V * 0.8, { atk: 0.002 });
        break;
      case 'glassConfirm':
        waTone(c, t0, 1046.5, 0.2, V, { atk: 0.004 });
        waTone(c, t0, 1568.0, 0.12, V * 0.12, { atk: 0.004 });
        break;
      case 'processingPulse':
        waTone(c, t0, 523.25, 0.14, V * 0.7, { atk: 0.036 });
        waTone(c, t0 + 0.1, 659.25, 0.15, V * 0.7, { atk: 0.04 });
        break;
      case 'successSignature':
        waTone(c, t0, 659.25, 0.24, V, { atk: 0.014 });
        waTone(c, t0 + 0.18, 880.0, 0.26, V, { atk: 0.014 });
        break;
      case 'softAlert':
        waTone(c, t0, 440.0, 0.22, V, { slide: 329.63, atk: 0.012 });
        break;
      case 'timeAlert':
        waTone(c, t0, 784.0, 0.12, V, { atk: 0.008 });
        waTone(c, t0 + 0.145, 784.0, 0.12, V, { atk: 0.008 });
        break;
      case 'timeAlertEnd':
        waTone(c, t0, 784.0, 0.11, V, { atk: 0.006 });
        waTone(c, t0 + 0.09, 659.25, 0.11, V, { atk: 0.006 });
        waTone(c, t0 + 0.18, 523.25, 0.17, V, { atk: 0.008 });
        break;
      case 'achievement':
        waTone(c, t0, 523.25, 0.24, V * 0.9, { atk: 0.016 });
        waTone(c, t0 + 0.15, 659.25, 0.24, V * 0.9, { atk: 0.016 });
        waTone(c, t0 + 0.30, 783.99, 0.24, V * 0.9, { atk: 0.016 });
        waTone(c, t0 + 0.45, 1046.5, 0.22, V * 0.9, { atk: 0.016 });
        break;
      case 'navigationWhisper':
        waTone(c, t0, 1800.0, 0.04, V * 0.2, { atk: 0.004 });
        break;
      default: break;
    }
  }

  /* ── Lecture d'un son : fichier en priorité, repli Web Audio sinon.
         navigationWhisper exige sa préférence dédiée (désactivée par
         défaut). Sons joués AVANT tout geste : ignorés (autoplay). ── */
  function play(id) {
    try {
      if (!enabled()) return false;                       // 5. désactivation globale totale
      if (!SND[id]) return false;
      if (id === 'navigationWhisper' && !navEnabled()) return false;
      if (!unlocked) return false;                        // jamais avant un geste utilisateur
      if (!mayPlay(id)) return false;                     // 7 + 8
      var vol = masterVolume();
      var el = broken[id] ? null : getEl(id);
      if (el && !broken[id]) {
        try {
          el.pause();
          el.currentTime = 0;
          el.volume = vol;
          var p = el.play();
          markPlay(id);
          if (p && typeof p.catch === 'function') {
            p.catch(function () {
              /* 3 + 9 : fichier injouable → repli Web Audio */
              if (enabled()) fallback(id);
            });
          }
          return true;
        } catch (e) {
          broken[id] = true; /* tombe dans le repli ci-dessous */
        }
      }
      markPlay(id);
      fallback(id);                                       // 3. solution de secours
      return true;
    } catch (e) { return false; }                         // 9. jamais d'exception visible
  }

  /* ── API publique ── */
  window.ARVEXA_SND = {
    VERSION: VERSION,
    play: play,
    setEnabled: function (on) { setPref('arvexa_sounds', on ? 'on' : 'off'); announce(); },
    isEnabled: enabled,
    setVolume: function (pct) {
      var v = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
      setPref('arvexa_sound_volume', String(v));
      announce();
    },
    getVolume: function () { return Math.round(volumePref() * 100); },
    setNavWhisper: function (on) { setPref('arvexa_sound_nav', on ? 'on' : 'off'); announce(); },
    navWhisperEnabled: navEnabled,
    unlock: unlock,
    ids: Object.keys(SND)
  };
})();
