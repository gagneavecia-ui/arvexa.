// tests/sound-system.test.mjs
// ═══════════════════════════════════════════════════════════════════
// ✅ v10.18 — MISSION « ARVEXA SILENT LUXURY SOUND SYSTEM » — TESTS.
//
// Ce que ces tests vérifient RÉELLEMENT (sans navigateur) :
//   1. les 9 fichiers audio originaux existent, ne sont PAS vides ni
//      muets (niveau max décodé), et leurs DURÉES RÉELLES (décodage
//      PCM complet) respectent les fourchettes du catalogue validé ;
//      le poids total reste minuscule (pagination mobile) ;
//   2. le moteur arvexa-sound.js implémente l'architecture hybride
//      OBLIGATOIRE (fichiers prioritaires, repli Web Audio, volume
//      centralisé 60 %, activation globale via la clé HISTORIQUE
//      « arvexa_sounds », désactivation TOTALE y compris le repli,
//      priorités, anti-double, anti-chevauchement, erreurs absorbées,
//      déverrouillage mobile au geste, préchargement APRÈS le geste
//      — jamais au chargement de page) ;
//   3. le câblage par page respecte les règles de la mission
//      (identifiants uniquement dans le catalogue, aucun résidu des
//      anciens moteurs, étapes intermédiaires silencieuses, chrono
//      silencieux, annulation silencieuse) ;
//   4. le réglage utilisateur existe dans profil.html (section Sons :
//      switch, volume, navigation) et préserve l'ancienne clé ;
//   5. absence de régression : TOUS les scripts inline des pages
//      modifiées compilent (node --check réels).
//
// Les tests 1 (durées/niveaux) utilisent ffmpeg : ils se mettent en
// SKIP automatiquement si ffmpeg n'est pas installé — jamais de faux
// « réussi ». AUCUN test ne simule un succès non exécuté.
// ═══════════════════════════════════════════════════════════════════
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import os from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOUNDS_DIR = join(root, 'assets', 'sounds');
const engine = readFileSync(join(root, 'arvexa-sound.js'), 'utf8');

const CATALOGUE = {
  // id: [min_ms, max_ms] — fourchettes VALIDÉES par la direction artistique
  softClick: [40, 80],
  glassConfirm: [150, 250],
  processingPulse: [180, 300],
  successSignature: [350, 500],
  softAlert: [180, 300],
  timeAlert: [200, 350],
  timeAlertEnd: [200, 350], // variante « fin du temps » de timeAlert (distincte, non agressive)
  achievement: [500, 700],
  navigationWhisper: [30, 60]
};

function hasFfmpeg() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'pipe' }); return true; }
  catch (e) { return false; }
}
const ffmpeg = hasFfmpeg();

function realDurationAndPeak(file) {
  // décodage PCM complet → durée du CONTENU réel (hors padding MP3) + niveau max
  const out = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '8000', 'pipe:1'],
    { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' });
  const samples = new Int16Array(out.buffer, out.byteOffset, Math.floor(out.byteLength / 2));
  let peak = 0, lastNonZero = 0, firstNonZero = -1;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > 40) { // seuil de bruit numérique résiduel
      if (firstNonZero < 0) firstNonZero = i;
      lastNonZero = i;
    }
    if (a > peak) peak = a;
  }
  const durMs = ((lastNonZero + 1) / 8000) * 1000;
  return { durMs, peakDb: peak ? 20 * Math.log10(peak / 32767) : -120 };
}

// ─────────────────────────────────────────────────────────────────
// 1. Fichiers audio ORIGINAUX : présence, durée réelle, niveau, poids
// ─────────────────────────────────────────────────────────────────
test('catalogue : les 9 fichiers audio originaux existent et le script de régénération est conservé', () => {
  for (const id of Object.keys(CATALOGUE)) {
    assert.ok(existsSync(join(SOUNDS_DIR, id + '.mp3')), `${id}.mp3 manquant`);
  }
  assert.ok(existsSync(join(SOUNDS_DIR, 'generate_sounds.py')),
    'script source de régénération manquant (exigence mission §6)');
  // aucune fausse donnée : les fichiers doivent être de vrais MP3
  for (const id of Object.keys(CATALOGUE)) {
    const head = readFileSync(join(SOUNDS_DIR, id + '.mp3')).subarray(0, 3);
    assert.ok(
      (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || head.toString('latin1') === 'ID3',
      `${id}.mp3 n'est pas un fichier MP3 valide`);
  }
});

test('durées RÉELLES décodées : chaque son respecte sa fourchette du catalogue', { skip: !ffmpeg ? 'ffmpeg indisponible' : false }, () => {
  for (const [id, [min, max]] of Object.entries(CATALOGUE)) {
    const { durMs } = realDurationAndPeak(join(SOUNDS_DIR, id + '.mp3'));
    assert.ok(durMs >= min && durMs <= max,
      `${id}: ${durMs.toFixed(0)} ms hors fourchette [${min}, ${max}] ms`);
  }
});

test('aucun son muet : niveau décodé ≈ crête cible (−5 dBFS), cohérence sonore', { skip: !ffmpeg ? 'ffmpeg indisponible' : false }, () => {
  for (const id of Object.keys(CATALOGUE)) {
    const { peakDb } = realDurationAndPeak(join(SOUNDS_DIR, id + '.mp3'));
    assert.ok(peakDb > -20, `${id}: quasi muet (${peakDb.toFixed(1)} dBFS) — fichier vide ou mal généré`);
    assert.ok(peakDb <= -3, `${id}: trop fort (${peakDb.toFixed(1)} dBFS) — crête commune dépassée`);
  }
});

test('poids total des sons : pagination mobile préservée (< 60 Ko au total)', () => {
  const files = readdirSync(SOUNDS_DIR).filter((f) => f.endsWith('.mp3'));
  const total = files.reduce((n, f) => n + readFileSync(join(SOUNDS_DIR, f)).length, 0);
  assert.ok(files.length === 9, `${files.length} fichiers mp3 au lieu de 9`);
  assert.ok(total < 60 * 1024, `${total} octets — trop lourd pour la pagination mobile`);
});

// ─────────────────────────────────────────────────────────────────
// 2. Moteur : architecture hybride obligatoire (mission §6)
// ─────────────────────────────────────────────────────────────────
test('moteur : les 10 exigences de l\u2019architecture hybride sont implémentées', () => {
  // 1+2 : fichiers originaux chargés et lus EN PRIORITÉ (pool <audio>)
  assert.match(engine, /assets\/sounds\//, 'chemin des fichiers originaux');
  assert.match(engine, /new Audio\(\)/, 'pool d\u2019éléments audio');
  assert.match(engine, /el\.play\(\)/, 'lecture des fichiers en priorité');
  // 3 : repli Web Audio
  assert.match(engine, /function fallback\(/, 'repli Web Audio');
  assert.match(engine, /createOscillator/, 'synthèse oscillateurs du repli');
  assert.match(engine, /p\.catch\(function \(\) \{[\s\S]*?fallback\(id\)/, 'fichier injouable → repli');
  // 4 : volume centralisé, défaut 60 %
  assert.match(engine, /arvexa_sound_volume/, 'clé de volume');
  assert.match(engine, /pref\('arvexa_sound_volume', '60'\)/, 'volume initial = 60 %');
  // 5 : activation globale via la clé HISTORIQUE (compatibilité préservée)
  assert.match(engine, /pref\('arvexa_sounds', 'on'\)/, 'clé historique arvexa_sounds conservée');
  // 5b : désactivation effective AVANT tout chemin (y compris repli)
  const playBody = engine.match(/function play\(id\) \{[\s\S]*?\n  \}/)[0];
  assert.match(playBody, /if \(!enabled\(\)\) return false/, 'désactivation globale vérifiée en tête de play()');
  assert.ok(playBody.indexOf('if (!enabled())') < playBody.indexOf('fallback('),
    'la désactivation court-circuite le repli Web Audio');
  // 6 : priorités
  assert.match(engine, /prio:/, 'priorités sonores');
  // 7 : anti double-déclenchement
  assert.match(engine, /gap:/, 'intervalle anti-double par son');
  assert.match(engine, /now - lastPlay\[id\] < def\.gap/, 'garde anti-double effective');
  // 8 : anti chevauchement désagréable
  assert.match(engine, /now - lastAny\.at < 120/, 'fenêtre de politesse anti-chevauchement');
  // 9 : erreurs de lecture absorbées
  assert.match(engine, /catch \(e\) \{ return false; \}/, 'aucune exception visible');
  // 10 : compatibilité mobile — déverrouillage au geste (autoplay)
  assert.match(engine, /'pointerdown', 'touchstart', 'keydown'/, 'déverrouillage au premier geste');
  assert.match(engine, /\{ once: true, passive: true \}/, 'listeners passifs (mobile)');
  assert.match(engine, /c\.resume\(\)/, 'AudioContext résumé au geste');
  // navigationWhisper DÉSACTIVÉ par défaut (mission §5-H)
  assert.match(engine, /pref\('arvexa_sound_nav', 'off'\)/, 'navigationWhisper off par défaut');
  assert.match(playBody, /id === 'navigationWhisper' && !navEnabled\(\)/, 'whisper soumis à sa préférence');
});

test('moteur : aucun son ne ralentit le chargement des pages (préchargement APRÈS le geste)', () => {
  // le préchargement ne peut être appelé que depuis unlock()
  assert.match(engine, /function preloadAll\(\)[\s\S]*?preloaded = true/, 'préchargement unique');
  const unlockBody = engine.match(/function unlock\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(unlockBody, /preloadAll\(\)/, 'préchargement déclenché par unlock()');
  // aucun chargement au niveau module (aucun new Audio exécuté hors getEl/preloadAll)
  assert.ok(!/^(?!\s)(?:.*new Audio\(\))/m.test(engine.replace(/function getEl[\s\S]*?\n  \}/, '')
    .replace(/function preloadAll[\s\S]*?\n  \}/, '')), 'aucun Audio créé au chargement du module');
  // AudioContext jamais créé au chargement du module
  assert.ok(!engine.split('function ensureCtx')[0].includes('new AC()'),
    'AudioContext créé uniquement via ensureCtx (geste)');
});

test('moteur : catalogue complet — les 8 identifiants approuvés + variante fin', () => {
  for (const id of Object.keys(CATALOGUE)) {
    assert.match(engine, new RegExp(`${id}:\\s*\\{ file: '${id}\\.mp3'`), `son ${id} absent du moteur`);
  }
  const ids = engine.match(/ids: Object\.keys\(SND\)/);
  assert.ok(ids, 'API ids exposée');
  assert.match(engine, /var VERSION = 'v10\.18'/, 'version du moteur');
});

// ─────────────────────────────────────────────────────────────────
// 3. Câblage par page — règles de la mission §8
// ─────────────────────────────────────────────────────────────────
const ALLOWED = new Set(Object.keys(CATALOGUE));
const pages = {};
for (const f of ['exam.html', 'flashcards.html', 'flashcards-deck.html', 'index.html', 'arv-progress.html', 'profil.html']) {
  pages[f] = readFileSync(join(root, f), 'utf8');
}

test('câblage : le moteur centralisé est inclus une seule fois dans chaque page', () => {
  for (const [f, s] of Object.entries(pages)) {
    const n = (s.match(/<script src="arvexa-sound\.js" defer><\/script>/g) || []).length;
    assert.equal(n, 1, `${f}: ${n} inclusion(s) du moteur au lieu de 1`);
  }
});

test('câblage : seuls les identifiants du catalogue APPROUVÉ sont utilisés', () => {
  for (const [f, s] of Object.entries(pages)) {
    const used = [...s.matchAll(/(?:ARVEXA_SND|acSnd)(?:\.play)?\('([A-Za-z]+)'\)/g)].map((m) => m[1]);
    const bad = used.filter((id) => !ALLOWED.has(id));
    assert.deepEqual(bad, [], `${f}: identifiants hors catalogue: ${bad.join(', ')}`);
  }
});

test('câblage : AUCUN résidu des anciens moteurs dispersés', () => {
  for (const [f, s] of Object.entries(pages)) {
    assert.ok(!s.includes('window.ARVX_SND'), `${f}: ancien moteur ARVX_SND résiduel`);
    assert.ok(!s.includes('window.__arvxAvisSnd'), `${f}: ancien moteur d'avis résiduel`);
    for (const old of ["play('start')", "play('chime')", "play('ding')", "play('err')",
      "play('warn')", "play('timeup')", "play('tick')", "play('pop')", "play('good')",
      "play('click')", "play('flipA')", "play('flipB')", "play('navFwd')", "play('navBack')",
      "play('success')"]) {
      assert.ok(!s.includes(old), `${f}: ancien identifiant résiduel ${old}`);
    }
  }
});

test('Résumé (arv-progress) : étapes intermédiaires / OCR / progression PDF → SILENCE', () => {
  const s = pages['arv-progress.html'];
  // seuls trois identifiants sont autorisés sur cette page
  const used = [...s.matchAll(/acSnd\('([A-Za-z]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), ['processingPulse', 'softAlert', 'successSignature'],
    'la page Résumé ne doit sonoriser QUE début / erreur / fin');
  // un seul pulse par opération : le 2ᵉ démarrage (analyse après extraction) est conditionné
  assert.match(s, /if \(!acJob\.active\) acSnd\('processingPulse'\)/,
    'double pulse extraction→analyse non protégé');
  // annulation : AUCUN son (ni réussite tardive, ni alerte)
  assert.match(s, /if \(e\.code !== 'AC_CANCELLED'\) acSnd\('softAlert'\)/,
    'annulation AC_CANCELLED doit rester silencieuse');
});

test('Épreuves (exam) : génération → pulse, succès → signature, échéances → timeAlert, chrono → silence', () => {
  const s = pages['exam.html'];
  const used = [...s.matchAll(/ARVEXA_SND\.play\('([A-Za-z]+)'\)/g)].map((m) => m[1]);
  const counts = used.reduce((m, id) => { m[id] = (m[id] || 0) + 1; return m; }, {});
  assert.equal(counts.processingPulse, 1, 'un seul processingPulse (début de génération)');
  assert.equal(counts.successSignature, 2, 'examen généré + correction disponible');
  assert.equal(counts.softAlert, 3, 'erreurs → softAlert');
  assert.equal(counts.glassConfirm, 2, 'transcriptions photo → glassConfirm');
  assert.equal(counts.timeAlert, 1, 'jalons → timeAlert');
  assert.equal(counts.timeAlertEnd, 1, 'fin du temps → variante distincte');
  assert.equal(counts.navigationWhisper, undefined, 'aucun son de navigation sur Épreuves');
  // le chrono démarre SILENCIEUX (l'ancien play('start') du startTimer est supprimé)
  const startTimer = s.match(/function startTimer\(\) \{[\s\S]*?\n\}/)[0];
  assert.ok(!/play\(/.test(startTimer.split('setInterval')[0]), 'chronomètre démarré → SILENCE');
  // jalons conservés : 10 min / 5 min / 1 min / 30 s / 10 s (v10.10, demande propriétaire)
  assert.match(startTimer, /remaining === 600 \|\| state\.remaining === 300 \|\| state\.remaining === 60 \|\| state\.remaining === 30 \|\| state\.remaining === 10/,
    'échéances pédagogiques existantes conservées (nécessité déjà validée)');
});

test('Flash Cards : génération → pulse, cartes prêtes → signature, erreur → softAlert', () => {
  const s = pages['flashcards.html'];
  const used = [...s.matchAll(/ARVEXA_SND\.play\('([A-Za-z]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(used, ['processingPulse', 'successSignature', 'softAlert']);
});

test('Révision (deck) : navigation SILENCIEUSE par défaut, série terminée → achievement', () => {
  const s = pages['flashcards-deck.html'];
  const used = [...s.matchAll(/ARVEXA_SND\.play\('([A-Za-z]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), ['achievement', 'navigationWhisper'],
    'deck : uniquement achievement (fin de série) + whisper facultatif');
  // les anciens sons distincts flipA/flipB/navFwd/navBack ne sont plus déclenchés
  // (migrés vers navigationWhisper — désactivé par défaut, règle mission §8)
  assert.match(s, /play\('navigationWhisper'\)/, 'whisper branché (facultatif)');
});

test('Accueil (index) : ancien moteur __arvxAvisSnd migré, retours utiles conservés', () => {
  const s = pages['index.html'];
  assert.match(s, /ARVEXA_SND\.play\('successSignature'\)/, 'avis envoyé → successSignature');
  assert.match(s, /ARVEXA_SND\.play\('softAlert'\)/, 'échec d\u2019envoi → softAlert');
});

// ─────────────────────────────────────────────────────────────────
// 4. Réglage utilisateur (profil.html) — mission §7
// ─────────────────────────────────────────────────────────────────
test('Profil : section Sons complète (activation + volume + navigation), design préservé', () => {
  const s = pages['profil.html'];
  assert.match(s, /id="soundToggleRow"/, 'switch global');
  assert.match(s, /id="soundVolume"/, 'curseur de volume');
  assert.match(s, /id="soundNavRow"/, 'switch sons de navigation');
  // réutilise le composant visuel EXISTANT (aucune refonte graphique)
  assert.match(s, /class="theme-row" id="soundToggleRow"/, 'design thème-row réutilisé');
  assert.match(s, /class="theme-switch"><div class="theme-knob"><\/div>/, 'switch identique à Apparence');
  // les 3 préférences via le moteur (clé historique + volume + navigation)
  assert.match(s, /ARVEXA_SND\.setEnabled\(/, 'activation persistée');
  assert.match(s, /ARVEXA_SND\.setVolume\(/, 'volume persisté');
  assert.match(s, /ARVEXA_SND\.setNavWhisper\(/, 'navigation persistée');
  // pas de nouvelle page de paramètres (section intégrée à l'existant)
  assert.ok(!existsSync(join(root, 'parametres.html')), 'aucune nouvelle page de réglages');
  assert.ok(!existsSync(join(root, 'settings.html')), 'aucune nouvelle page de réglages');
});

// ─────────────────────────────────────────────────────────────────
// 5. Absence de régression — tous les scripts inline compilent RÉELLEMENT
// ─────────────────────────────────────────────────────────────────
test('aucune régression JS : tous les scripts inline des pages modifiées compilent', () => {
  const tmpdir = os.tmpdir();
  let checked = 0;
  for (const [f, s] of Object.entries(pages)) {
    const blocks = [...s.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)];
    for (let i = 0; i < blocks.length; i++) {
      const attrs = blocks[i][1];
      if (/importmap|application\/json|application\/ld\+json/.test(attrs)) continue;
      const isModule = /type="module"/.test(attrs);
      const code = blocks[i][2];
      if (isModule) {
        // modules ESM (top-level await, imports) : compilation réelle par node --check
        const file = join(tmpdir, `arvexa_test_${f.replace(/[^a-z]/g, '')}_${i}.mjs`);
        writeFileSync(file, code, 'utf8');
        try {
          execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
        } catch (e) {
          assert.fail(`${f} bloc module #${i}: ${String(e.stderr || e.message).slice(0, 200)}`);
        } finally {
          try { rmSync(file); } catch (_) {}
        }
      } else {
        // scripts classiques : compilation vm.Script (aucune exécution)
        try {
          new vm.Script(code, { filename: `${f}#inline-${i}` });
        } catch (e) {
          assert.fail(`${f} bloc inline #${i}: ${e.message}`);
        }
      }
      checked++;
    }
  }
  assert.ok(checked >= 20, `${checked} blocs vérifiés (attendu ≥ 20)`);
});
