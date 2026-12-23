// tests/firestore-rules.test.mjs
// ✅ Audit §5 + §11 — le dépôt porte les protections de la version ACTIVE :
//    exclusion de « streak » de la règle parente, règle sœur
//    /progression/streak, gardes anti-triche, champs sensibles verrouillés.
//    (Les règles ne sont JAMAIS déployées par ces tests — vérification du
//    fichier uniquement. Les tests d'exécution réelle des règles nécessitent
//    Firebase Emulator + Java : documenté comme non exécutable dans le
//    rapport, la comparaison active ↔ dépôt étant déjà vérifiée octet par
//    octet.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rules = readFileSync(join(root, 'firestore.rules'), 'utf8');

test('rules_version 2 déclarée', () => {
  assert.match(rules, /rules_version\s*=\s*'2'/);
});

test('P0 — la règle parente /progression EXCLUT « streak »', () => {
  // Sans exclusion, la règle parente (OU logique entre matches) autorisait
  // TOUTE écriture dans progression/streak — contournement total de l'anti-triche.
  assert.match(rules, /match \/progression\/\{docId\} \{[\s\S]*?allow create, update: if docId != 'streak'/);
});

test('P0 — match /progression/streak est une RÈGLE SŒUR (hors du match parent)', () => {
  const parentStart = rules.indexOf('match /progression/{docId} {');
  const sisterStart = rules.indexOf('match /progression/streak {');
  assert.ok(parentStart > 0, 'le wildcard /progression/{docId} est absent');
  assert.ok(sisterStart > parentStart, 'la règle sœur /progression/streak est absente');
  const between = rules.slice(parentStart, sisterStart);
  // Le wildcard parent doit être REFERMÉ (accolade d'indentation 6) avant la
  // règle sœur — sinon celle-ci serait encore imbriquée dedans.
  assert.match(between, /\n      \}\s*\n/, 'le match parent n’est pas refermé avant la règle sœur');
  // Et aucune version IMBRIQUÉE (indentation 8+) ne doit subsister.
  assert.doesNotMatch(between, /\n\s{8,}match \/progression\/streak/,
    'une version imbriquée du match streak subsiste dans le wildcard parent');
});

test('v10.4 — gardes anti-triche du compteur de série présentes', () => {
  assert.match(rules, /request\.resource\.data\.count <= 1/, 'création : une nouvelle série démarre à 0 ou 1 jour max');
  assert.match(rules, /request\.resource\.data\.last >= resource\.data\.last/, 'la date ne peut jamais reculer');
  assert.match(rules, /request\.resource\.data\.count == resource\.data\.count/, 'même jour → count figé');
  assert.match(rules, /request\.resource\.data\.count <= resource\.data\.count \+ 7/, 'nouveau jour → croissance plafonnée à +7');
  assert.match(rules, /request\.resource\.data\.best >= resource\.data\.best/, 'best ne peut jamais descendre');
  assert.match(rules, /request\.resource\.data\.count <= 730/, 'compteurs bornés ≤ 730');
});

test('verrouillage client des champs sensibles users/{uid}', () => {
  for (const field of ['premium', 'isUnlocked', 'hasDeposited', 'role', 'accountStatus',
    'subscriptionPlan', 'subscriptionStatus', 'subscriptionEndDate',
    'aiCredits', 'aiCreditsResume', 'aiCreditsChat', 'aiCreditsExam', 'aiCreditsFlash',
    'creditsExpiry', 'saspayTransactionId']) {
    const re = new RegExp(`'${field}'`);
    assert.match(rules, re, `le champ ${field} doit être dans la liste verrouillée de la règle update`);
  }
});

test('collections serveur fermées au client', () => {
  for (const coll of ['ai_cache', 'examPool', 'saspayPendingCheckouts', 'recharge_codes']) {
    const idx = rules.indexOf(`match /${coll}`);
    assert.ok(idx > 0, `match /${coll} absent`);
    const block = rules.slice(idx, rules.indexOf('}', idx) + 60);
    assert.match(block, /allow (read|write)[^:]*:\s*if false/, `/${coll} doit être fermé au client`);
  }
});

test('création de compte : profil étudiant gratuit imposé (jamais premium/admin)', () => {
  assert.match(rules, /request\.resource\.data\.role == 'student'/);
  assert.match(rules, /request\.resource\.data\.premium == false/);
  assert.match(rules, /request\.resource\.data\.aiCreditsResume == 5/, 'crédits initiaux : 5 résumés');
  assert.match(rules, /request\.resource\.data\.aiCreditsExam == 5/, 'crédits initiaux : 5 épreuves');
  assert.match(rules, /request\.resource\.data\.aiCreditsFlash == 5/, 'crédits initiaux : 5 flash cards');
});
