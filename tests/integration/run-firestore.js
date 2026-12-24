/* ═══════════════════════════════════════════════════════════════════
   tests/integration/run-firestore.js — orchestrateur M1.1
   ═══════════════════════════════════════════════════════════════════
   1. Génère des credentials FACTICES en mémoire (clé RSA locale) —
      jamais de clé réelle : l'émulateur n'en exige aucune.
   2. Démarre le VRAI Firestore Emulator (firebase-tools, config dédiée
      tests/integration/firebase.emulator.json — firebase.json de
      production INTACT).
   3. Prouve le harnais :
      a. refus de la suite SANS émulateur (exit 1 attendu) ;
      b. échec réel du harnais sur assertion fausse (exit 1 attendu).
   4. Exécute la suite d'intégration M1.1 (TESTS A–E) contre l'émulateur.
   5. Arrête l'émulateur et renvoie le code de sortie de la suite.
   Aucune connexion sortante : tout est 127.0.0.1.
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

const { spawn } = require('child_process');
const { generateKeyPairSync } = require('crypto');
const net = require('net');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = path.join(__dirname, 'firebase.emulator.json');
const SUITE = path.join(__dirname, 'firestore.m1.test.js');
const PORT = 8081;
const HUB_PORT = 4400;
const PROJECT_ID = 'arvexa-fbf10';
const START_TIMEOUT_MS = 180000; // premier lancement : téléchargement du jar de l'émulateur

function log(step, msg) { console.log(`[orchestrateur] ${step} ${msg}`); }

/* ── 1. credentials factices (identité locale uniquement) ── */
function fakeCredentials() {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  return JSON.stringify({
    type: 'service_account',
    project_id: PROJECT_ID,
    client_email: `test-emulator@${PROJECT_ID}.iam.gserviceaccount.com`,
    private_key: privateKey
  });
}

/* ── 2. émulateur ── */
function findFirebaseToolsBin() {
  const candidates = [
    path.join(ROOT, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'),
    path.join(ROOT, 'node_modules', 'firebase-tools', 'bin', 'firebase.js')
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('firebase-tools introuvable — lancer npm install');
}
function waitPort(port, timeoutMs, what) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function tryOnce() {
      const sock = net.connect({ host: '127.0.0.1', port, timeout: 1500 });
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() - started > timeoutMs) reject(new Error(`Timeout : ${what} indisponible sur 127.0.0.1:${port}`));
        else setTimeout(tryOnce, 600);
      });
      sock.once('timeout', () => { sock.destroy(); setTimeout(tryOnce, 600); });
    })();
  });
}
function startEmulator() {
  const bin = findFirebaseToolsBin();
  const child = spawn(process.execPath, [
    bin, 'emulators:start', '--only', 'firestore',
    '--config', CONFIG, '--project', PROJECT_ID
    // ✅ firebase-tools v16 : plus de flag --headless — l'UI est désactivée
    // par la config dédiée (emulators.ui.enabled: false).
  ], { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  const capture = (d) => {
    tail += d.toString();
    if (tail.length > 8000) tail = tail.slice(-8000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  child.stopped = false;
  child.stopEmulator = () => new Promise((res) => {
    if (child.stopped || child.exitCode !== null) return res();
    child.stopped = true;
    child.once('close', res);
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 6000).unref();
  });
  child.tail = () => tail;
  return child;
}

/* ── 3/4. exécutions de la suite ── */
function runSuite(env, label) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [SUITE], { cwd: ROOT, env: { ...process.env, ...env } });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
    proc.stderr.on('data', (d) => { out += d; process.stderr.write(d); });
    proc.on('close', (code) => resolve({ code, out }));
    proc.on('error', (e) => resolve({ code: -1, out: String(e) }));
    proc.label = label;
  });
}

(async () => {
  const creds = fakeCredentials();
  const suiteEnv = { FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PORT}`, FIREBASE_ADMIN_CREDENTIALS: creds };
  let emulator = null;
  let finalCode = 1;

  try {
    log('1/5', `Credentials factices générés en mémoire (aucune clé réelle, aucun fichier écrit). ProjectId local : ${PROJECT_ID}`);
    log('2/5', 'Démarrage du Firestore Emulator réel (firebase-tools, config dédiée, firebase.json de production intact)…');
    emulator = startEmulator();
    await waitPort(HUB_PORT, START_TIMEOUT_MS, 'l\'Emulator Hub (4400)');
    await waitPort(PORT, 30000, `Firestore Emulator (${PORT})`);
    log('2/5', `Émulateur prêt : Firestore sur 127.0.0.1:${PORT}, hub sur 127.0.0.1:${HUB_PORT}.`);

    log('3a/5', 'PREUVE DE HARNAIS : exécution de la suite SANS émulateur → refus attendu (exit 1).');
    const refusal = await runSuite({}, 'refus-sans-emulateur');
    log('3a/5', `→ exit=${refusal.code} (attendu ≠ 0) ${refusal.code !== 0 && refusal.out.includes('REFUS') ? '✅ garde anti-production vérifiée' : '❌ la suite aurait dû refuser'}`);

    log('3b/5', 'PREUVE DE HARNAIS : assertion volontairement fausse → échec réel attendu (exit 1).');
    const negative = await runSuite({ ...suiteEnv, M11_EXPECT_FAILURE: '1' }, 'autotest-negatif');
    log('3b/5', `→ exit=${negative.code} (attendu ≠ 0) ${negative.code !== 0 && negative.out.includes('échec attendu') ? '✅ le harnais échoue réellement' : '❌ le harnais n\'a pas échoué'}`);

    log('4/5', 'Exécution de la suite d\'intégration M1.1 (TESTS A–E) contre l\'émulateur…');
    const main = await runSuite(suiteEnv, 'suite-principale');
    finalCode = main.code;
    log('4/5', `→ suite principale : exit=${finalCode}`);

    const refOk = refusal.code !== 0 && refusal.out.includes('REFUS');
    const negOk = negative.code !== 0 && negative.out.includes('échec attendu');
    log('5/5', `Bilan preuves : garde anti-prod ${refOk ? '✅' : '❌'} · harnais échoue sur assertion fausse ${negOk ? '✅' : '❌'} · suite principale exit=${finalCode}`);
    if (!refOk || !negOk) finalCode = Math.max(finalCode, 1);
  } catch (e) {
    console.error('[orchestrateur] ÉCHEC :', e.message || e);
    if (emulator && emulator.tail) console.error('── dernières lignes de l\'émulateur ──\n' + emulator.tail().slice(-1500));
    finalCode = 1;
  } finally {
    if (emulator) { log('5/5', 'Arrêt de l\'émulateur…'); await emulator.stopEmulator(); log('5/5', 'Émulateur arrêté.'); }
  }
  process.exit(finalCode);
})();
