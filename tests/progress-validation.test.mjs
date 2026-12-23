// tests/progress-validation.test.mjs
// ✅ Audit §11 — validation des réponses IA et du contenu élève (api/progress.js) :
//    QCM / carte mentale exploitables uniquement, limites de longueur,
//    premium — la page ne reçoit jamais de JSON incomplet ou de mauvaise forme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hooks = require('../api/progress.js')._testHooks;

test('sanitizeQcm : garde 4-6 questions à 3 choix + answer 0..2', () => {
  const valid = {
    qcm: [
      { q: 'Question 1', choices: ['A', 'B', 'C'], answer: 0, why: 'parce que' },
      { q: 'Question 2', choices: ['A', 'B', 'C'], answer: 1, why: 'oui' },
      { q: 'Question 3', choices: ['A', 'B', 'C'], answer: 2, why: 'non' }
    ]
  };
  const out = hooks.sanitizeQcm(valid.qcm);
  assert.ok(Array.isArray(out));
  assert.equal(out.length, 3);

  // Choix en surnombre : tronqués à 3 (comportement réel — slice(0, 3))
  const four = hooks.sanitizeQcm([
    { q: 'x', choices: ['A', 'B', 'C', 'D'], answer: 0, why: '' },
    { q: 'y', choices: ['A', 'B', 'C'], answer: 0, why: '' },
    { q: 'z', choices: ['A', 'B', 'C'], answer: 0, why: '' }
  ]);
  assert.ok(Array.isArray(four));
  assert.equal(four[0].choices.length, 3);
  assert.deepEqual(four[0].choices, ['A', 'B', 'C']);

  // Choix insuffisants (2) → question rejetée → moins de 3 → null
  const bad = [{ q: 'x', choices: ['A', 'B'], answer: 0, why: '' },
               { q: 'y', choices: ['A', 'B'], answer: 0, why: '' },
               { q: 'z', choices: ['A', 'B'], answer: 0, why: '' }];
  assert.equal(hooks.sanitizeQcm(bad), null);

  // answer hors bornes → rejeté
  const badAnswer = [{ q: 'x', choices: ['A', 'B', 'C'], answer: 9, why: '' },
                     { q: 'y', choices: ['A', 'B', 'C'], answer: 0, why: '' },
                     { q: 'z', choices: ['A', 'B', 'C'], answer: 1, why: '' }];
  assert.equal(hooks.sanitizeQcm(badAnswer), null);
});

test('sanitizeQcm : plafonne à 6 questions', () => {
  const arr = Array.from({ length: 10 }, (_, i) => ({
    q: `Q${i}`, choices: ['A', 'B', 'C'], answer: 0, why: 'w'
  }));
  const out = hooks.sanitizeQcm(arr);
  assert.equal(out.length, 6);
});

test('sanitizeMindmap : les étapes REMPLIES sont bien assignées (fix v8.46d)', () => {
  const raw = {
    idea: 'La leçon',
    steps: [
      { title: 'Étape 1', detail: 'd1', signif: 's1', children: [{ title: 'Sous 1', detail: 'sd1', signif: 'ss1' }] },
      { title: 'Étape 2', detail: 'd2', signif: 's2', children: [] },
      { title: 'Étape 3', detail: 'd3', signif: 's3', children: [{ title: 'Sous 3', detail: '', signif: '' }] }
    ]
  };
  const out = hooks.sanitizeMindmap(raw);
  assert.ok(out, 'la carte doit être acceptée');
  assert.equal(out.idea, 'La leçon');
  assert.equal(out.steps.length, 3, 'steps doit contenir les étapes (jamais [] si des étapes valides existent)');
  assert.equal(out.steps[0].children.length, 1);
  assert.equal(out.steps[0].children[0].title, 'Sous 1');
});

test('sanitizeMindmap : moins de 2 étapes → refusé (relais fournisseur suivant)', () => {
  assert.equal(hooks.sanitizeMindmap({ idea: 'x', steps: [{ title: 'seule' }] }), null);
  assert.equal(hooks.sanitizeMindmap(null), null);
  assert.equal(hooks.sanitizeMindmap({}), null);
});

test('validateSectionContent : bornes de longueur et contenu exploitable', () => {
  // Les rejets sont des objets { status, message } (pas des Error) — on
  // valide donc via une fonction qui inspecte err.message.
  assert.throws(() => hooks.validateSectionContent(''), (e) => /Contenu manquant/.test(e.message));
  assert.throws(() => hooks.validateSectionContent('trop court'), (e) => /Contenu trop court/.test(e.message));
  const long = 'a'.repeat(40001);
  assert.throws(() => hooks.validateSectionContent(long), (e) => /Contenu trop long/.test(e.message));
  // 40+ caractères sans mots réels (≥5 mots de 2+ lettres requis)
  assert.throws(
    () => hooks.validateSectionContent('123456 123456 123456 123456 123456 123456'),
    (e) => /sans texte exploitable/.test(e.message)
  );
  const ok = 'La photosynthèse permet aux plantes de fabriquer leur énergie.';
  const trimmed = hooks.validateSectionContent(ok);
  assert.equal(trimmed, ok);
});

test('isPremiumUser : matrice complète (abonnement + expiration)', () => {
  const future = Date.now() + 30 * 24 * 3600 * 1000;
  assert.equal(hooks.isPremiumUser({ premium: true, subscriptionEndDate: { toDate: () => new Date(future) } }), true);
  assert.equal(hooks.isPremiumUser({ premium: true, subscriptionEndDate: { toDate: () => new Date(Date.now() - 1000) } }), false);
  assert.equal(hooks.isPremiumUser({ premium: true }), true);
  assert.equal(hooks.isPremiumUser({ premium: false }), false);
  assert.equal(hooks.isPremiumUser({}), false);
  assert.equal(hooks.isPremiumUser(null), false);
  assert.equal(hooks.isPremiumUser({ premium: true, subscriptionStatus: 'pending' }), false, 'pending = jamais premium');
  assert.equal(hooks.isPremiumUser({ premium: true, subscriptionStatus: 'expired' }), false);
});

test('isMeaningfulContent : au moins 5 mots réels requis', () => {
  assert.equal(hooks.isMeaningfulContent('aaaa bbbb cccc dddd eeee'), true);
  assert.equal(hooks.isMeaningfulContent('aaaa bbbb'), false);
  assert.equal(hooks.isMeaningfulContent(''), false);
  assert.equal(hooks.isMeaningfulContent(null), false);
});
