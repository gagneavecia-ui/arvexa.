// ═══════════════════════════════════════════════════════════════
// tests/v10-21.test.js — suite de régression v10.21 (Résumé instantané,
// pipeline photo fluide, PDF 3 pages / 8 000 mots, carte mentale 12 cartes,
// anti-déconnexion). Chaque vérification porte sur du code réellement présent.
'use strict';
const path = require('path');
const fs = require('fs');

let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log('  ✅', label);
  else { failures++; console.log('  ❌', label, extra !== undefined ? String(extra).slice(0, 120) : ''); }
}
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const prog = read('api/progress.js');
const page = read('arv-progress.html');
const handler = read('_shared/arvx-ai-handler.js');
const guard = read('arvexa-session-guard.js');

(async () => {
  console.log('1) PDF — 3 pages maximum et plafond 8 000 mots (texte/vocal inchangés)');
  check('AC_MAX_PAGES = 3', /AC_MAX_PAGES = 3;/.test(page));
  check('AC_PDF_MAX_WORDS = 8000', /AC_PDF_MAX_WORDS = 8000;/.test(page));
  check('plafond appliqué au texte PDF (acClampWords)', /w > AC_PDF_MAX_WORDS/.test(page) && page.includes('acClampWords(String(text), AC_PDF_MAX_WORDS)'));
  check('modes TEXTE/VOCAL inchangés (4000 mots)', /AC_MAX_WORDS = 4000;/.test(page) && /AC_TEXT_MAX_CHARS = 32000/.test(page));
  check('serveur : filet 60 000 caractères', /MAX_CONTENT_LENGTH = 60000;/.test(prog));
  check('caption interface à jour (max 3 · 8 000 mots)', /max \$\{AC_MAX_PAGES\} · 8 000 mots/.test(page));

  console.log('2) Pipeline photo — plus de blocage ni de message mensonger');
  check('retentes réduites (plus de 3 essais par lot)', !/tries < 3 && !t/.test(page));
  check('indicateur de vie pendant la cascade (compteur de secondes)', page.includes('batchTicker') && page.includes('analyse en cours ('));
  check('message honnête affiché tel quel (pas de masquage)', /const msg = \(e && e\.code\)/.test(page) && page.includes('PLUS DE MESSAGE MASQUÉ'));
  check('kit : gemini-flash-lite-latest vivant dans la cascade', handler.includes("'gemini-flash-lite-latest'"));

  console.log('3) Résumé instantané — quickAddSection (création sans IA, facturation à la complétion)');
  check('action quickAddSection définie et câblée', prog.includes('async function quickAddSection') && prog.includes("case 'quickAddSection'"));
  check('création sans IA : aucun débit dans quickAddSection', /async function quickAddSection[\s\S]{0,4000}?creditsCharged: 0/.test(prog) && !/consumeCredits[\s\S]{0,600}quickAddSection/.test(prog));
  check('marqueur brouillon (analysisStatus draft + ocrBilled)', prog.includes("analysisStatus: 'draft'") && prog.includes('ocrBilled,'));
  check('complétion facturée UNIQUEMENT pour les brouillons', /const isDraft = s\.analysisStatus === 'draft'[\s\S]{0,220}reserveSectionQuota\(uid\)/.test(prog));
  check('échec IA sur brouillon → requête relâchée (remboursement)', /catch \(e\) \{[\s\S]{0,220}releaseSectionEntitlements\(uid, quota\)[\s\S]{0,60}throw e;/.test(prog));
  /* ✅ mission 6 (C3) — la complétion d'un brouillon OCR est compensée SEULEMENT
     via un pipeline OCR vérifié par le serveur (s.ocrPipelineId → compensateOcrPipeline) :
     la source déclarée par le client ne prouve plus rien. */
  check('compensation OCR à la complétion (pipeline OCR vérifié par le serveur)', /isDraft && s\.ocrPipelineId && quota && quota\.creditMode/.test(prog) && prog.includes('compensateOcrPipeline'));
  check('brouillon → analysisStatus done + titre IA', prog.includes("update.analysisStatus = 'done';") && prog.includes('update.title = clampStr(fresh.sectionTitle, 100)'));
  check('client : bouton « Terminer le résumé » + solde appliqué', page.includes('Terminer le résumé') && /completeSection[\s\S]{0,400}creditRemaining/.test(page));
  check('client : encart « Ajout instantané » dans la section', page.includes('Ajout instantané — ton cours est là'));

  console.log('4) Classifieur local — test fonctionnel réel (extraction + exécution)');
  const mKw = prog.match(/const SUBJECT_KEYWORDS = \{[\s\S]*?\};/);
  const mRe = prog.match(/const SUBJECT_KEYWORD_RE = \{\};[\s\S]*?const SUBJECT_KEYWORD_RE = \{\};[\s\S]*?\n\}/) || prog.match(/const SUBJECT_KEYWORD_RE = \{\};[\s\S]*?\}\)\(\);/) || prog.match(/const SUBJECT_KEYWORD_RE = \{\};[\s\S]{0,400}/);
  const mCls = prog.match(/function localClassifySubject\(text\) \{[\s\S]*?\n\}/);
  check('table de mots-clés + classifieur présents', Boolean(mKw && mCls));
  if (mKw && mCls) {
    // reconstitue le bloc RE (deux fragments séparés dans le fichier)
    const kwBlock = mKw[0];
    const reBlock = prog.match(/const SUBJECT_KEYWORD_RE = \{\};[\s\S]*?for \(const \[k, words\] of Object\.entries\(SUBJECT_KEYWORDS\)\) \{[\s\S]*?\n\}/);
    const clsBlock = mCls[0];
    const sandbox = { console };
    try {
      const fn = new Function('console', kwBlock + '\n' + (reBlock ? reBlock[0] : '') + '\n' + clsBlock + '\nreturn localClassifySubject;')(console);
      const r1 = fn("LECON : LA PHOTOSYNTHESE\nLa chlorophylle capte la lumière, la plante transforme l'eau et le CO2 en glucose. Les stomates, les feuilles, la sève brute et élaborée, l'enzyme.");
      const r2 = fn("DERIVATION ET FONCTIONS : dérivée d'une fonction, tableau de variation, limite, tangente, exponentielle, intégrale et primitives.");
      const r3 = fn("LA GUERRE FROIDE : la tension entre les deux blocs après 1945, la colonisation, la décolonisation et l'indépendance, les traités et les empires.");
      check('leçon biologie → svt', r1.subject === 'svt', r1.subject);
      check('leçon maths → mathematiques', r2.subject === 'mathematiques', r2.subject);
      check('leçon histoire → histoire', r3.subject === 'histoire', r3.subject);
      check('score nul → non incertain (mot-clé présent)', r1.score > 0 && r2.score > 0 && r3.score > 0);
    } catch (e) {
      check('exécution du classifieur', false, e.message);
    }
  }

  console.log('5) Carte mentale — 12 cartes maximum, ligne horizontale reliée');
  check('prompt : 8 à 11 filles, jamais plus, sans sous-niveaux', prog.includes('8 à 11 CARTES FILLES MAXIMUM') && prog.includes('ne mets PAS de "children"'));
  check('sanitize : plafond 11 filles (12 avec la mère)', /rawSteps\.slice\(0, 11\)/.test(prog));
  check('sanitize : sous-niveaux supprimés du nouveau format', /const steps = \[\];[\s\S]{0,600}steps\.push\(\{ title, detail, signif \}\);/.test(prog) && !/for \(const st of rawSteps\.slice\(0, 11\)\) \{[\s\S]{0,400}children\.push/.test(prog));
  check('rendu : toutes les filles reliées à n0 (aplatissement)', page.includes('parentId: \'n0\', color: col') && page.includes('PLATIES'));
  check('rendu : disposition en ligne horizontale sous la mère', page.includes('const ROW_Y = MM_CH + 150;') && page.includes('ligne horizontale'));

  console.log('6) Anti-déconnexion — session-guard câblé partout');
  check('module syntaxiquement chargé + API publique', guard.includes("window.ARVEXA_SESSION = api") && guard.includes('maybeTransient'));
  check('fenêtre loose 60 s + respect de la déconnexion volontaire', guard.includes('LOOSE_MS = 60000') && guard.includes('__ARVEXA_LOGGING_OUT'));
  check('marqueur de session écrit à chaque connexion', guard.includes("localStorage.setItem(SESSION_KEY") && guard.includes("arvexa_session"));
  check('keepalive du jeton (45 min + retour d\'onglet)', guard.includes('KEEPALIVE_MS = 45 * 60 * 1000') && guard.includes('visibilitychange'));
  for (const [p, n] of [['marketplace.html', 3], ['abonnement.html', 3], ['flashcards.html', 1]]) {
    const s = read(p);
    const loose = (s.match(/ARVEXA_SESSION\.state === 'loose'/g) || []).length;
    check(`${p} : ${n} porte(s) protégée(s) contre l'éjection`, loose >= n, loose);
  }
  check('includes session-guard sur 6 pages sans auth-guard', ['marketplace.html', 'abonnement.html', 'flashcards.html', 'profil.html', 'onboarding.html', 'index.html'].every((p) => read(p).includes('arvexa-session-guard.js')));

  console.log(failures === 0 ? '\n🎉 SUITE v10.21 COMPLÈTE — tout passe' : `\n💥 ${failures} ÉCHEC(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('CRASH:', e); process.exit(2); });
