/* ═══════════════════════════════════════════════════════════════════
   tests/integration-production/run-production.js — orchestrateur MISSION 6
   ═══════════════════════════════════════════════════════════════════
   1. Génère des credentials FACTICES en mémoire (aucune clé réelle).
   2. Démarre le VRAI Firestore Emulator (ports dédiés 8084/4403, config
      dédiée — firebase.json de production intact).
   3. Exécute la suite des ROUTES DE PRODUCTION (handlers réels arv.js /
      exam.js / progress.js + fournisseurs IA mockés de façon contrôlée)
      contre l'émulateur.
   4. Arrête tout. Code de sortie = celui de la suite.
   ═══════════════════════════════════════════════════════════════════ */
'use strict';
const { spawn } = require('child_process');
const { generateKeyPairSync } = require('crypto');
const net = require('net');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = path.join(__dirname, 'firebase.emulator.json');
const SUITE = path.join(__dirname, 'routes.emulator.test.js');
const PORT = 8084, HUB = 4403;
const PROJECT_ID = 'arvexa-production-test';
const START_TIMEOUT_MS = 180000;

function findBin() {
  const c = [path.join(ROOT, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'),
             path.join(ROOT, 'node_modules', 'firebase-tools', 'bin', 'firebase.js')];
  for (const f of c) if (fs.existsSync(f)) return f;
  throw new Error('firebase-tools introuvable — npm install');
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
function creds() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  return JSON.stringify({ type: 'service_account', project_id: PROJECT_ID, client_email: `test-emulator@${PROJECT_ID}.iam.gserviceaccount.com`, private_key: privateKey });
}

(async () => {
  const suiteEnv = { FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PORT}`, FIREBASE_ADMIN_CREDENTIALS: creds() };
  let emu = null, code = 1;
  try {
    console.log('[orchestrateur-prod] 1/4 credentials factices en mémoire (aucune clé réelle).');
    console.log('[orchestrateur-prod] 2/4 démarrage du Firestore Emulator réel (ports 8084/4403)…');
    emu = spawn(process.execPath, [findBin(), 'emulators:start', '--only', 'firestore', '--config', CONFIG, '--project', PROJECT_ID], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    emu.stdout.on('data', (d) => { tail += d.toString(); if (tail.length > 6000) tail = tail.slice(-6000); });
    emu.stderr.on('data', (d) => { tail += d.toString(); if (tail.length > 6000) tail = tail.slice(-6000); });
    await waitPort(HUB, START_TIMEOUT_MS, 'hub 4403');
    await waitPort(PORT, 30000, `firestore ${PORT}`);
    console.log('[orchestrateur-prod] 2/4 émulateur prêt.');

    console.log('[orchestrateur-prod] 3/4 suite ROUTES DE PRODUCTION (handlers réels, IA mockée)…');
    code = await new Promise((resolve) => {
      const proc = spawn(process.execPath, [SUITE], { cwd: ROOT, env: { ...process.env, ...suiteEnv } });
      proc.stdout.on('data', (d) => process.stdout.write(d));
      proc.stderr.on('data', (d) => process.stderr.write(d));
      proc.on('close', (c) => resolve(c));
      proc.on('error', () => resolve(-1));
    });
    console.log(`[orchestrateur-prod] 3/4 suite : exit=${code}`);
  } catch (e) {
    console.error('[orchestrateur-prod] ÉCHEC :', e.message);
    code = 1;
  } finally {
    if (emu) {
      console.log('[orchestrateur-prod] 4/4 arrêt de l\'émulateur…');
      emu.kill('SIGTERM');
      setTimeout(() => { if (emu.exitCode === null) emu.kill('SIGKILL'); }, 6000).unref();
      await new Promise((res) => { if (emu.exitCode !== null) return res(); emu.once('close', res); });
      console.log('[orchestrateur-prod] 4/4 émulateur arrêté.');
    }
  }
  process.exit(code);
})();
