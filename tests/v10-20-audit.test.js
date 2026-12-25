// Validation locale des correctifs v10.20 (harnais req/res mocké)
// 1) health.js : sondes actives verrouillées par HEALTH_SECRET
// 2) verifier-paiement.mjs : limiteur dédié du rescan (6/min/IP)
'use strict';
const path = require('path');

let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log('  ✅', label);
  else { failures++; console.log('  ❌', label, extra !== undefined ? JSON.stringify(extra) : ''); }
}

function makeRes() {
  return {
    statusCode: 200,
    headersSent: false,
    headers: {},
    _body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(b) { this._body = b; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; },
    send() { this.headersSent = true; return this; },
    writeHead(c, h) { this.statusCode = c; Object.assign(this.headers, h || {}); return this; },
  };
}
function makeReq({ method = 'GET', url = '/api/health', headers = {} } = {}) {
  return { method, url, headers, query: Object.fromEntries(new URL(url, 'http://x').searchParams) };
}

(async () => {
  console.log('1) api/health.js — verrou des sondes actives');
  const health = (await import(path.join(__dirname, '..', 'api', 'health.js'))).default;

  // GET de base : public, 200 (ok:false si Firebase absent, mais réponse quand même)
  let res = makeRes();
  await health(makeReq(), res);
  check('GET de base → 200 public', res.statusCode === 200, res.statusCode);
  check('GET de base → pas de fuite de secret', JSON.stringify(res._body).indexOf('HEALTH_SECRET=') === -1);

  for (const probe of ['providers=1', 'fsprobe=1', 'rulesinfo=1', 'oauthtest=1', 'deployrules=1']) {
    res = makeRes();
    await health(makeReq({ url: '/api/health?' + probe }), res);
    check(`?${probe} sans secret → 401`, res.statusCode === 401, { st: res.statusCode });
  }

  res = makeRes();
  await health(makeReq({ url: '/api/health?deployrules=1', headers: { authorization: 'Bearer mauvaissecret' } }), res);
  check('deployrules avec MAUVAIS secret → 401', res.statusCode === 401, res.statusCode);

  // avec le BON secret : la sonde s'exécute (Firebase non configuré → erreur propre, PAS 401)
  process.env.HEALTH_SECRET = 'test-secret';
  res = makeRes();
  await health(makeReq({ url: '/api/health?deployrules=1', headers: { authorization: 'Bearer test-secret' } }), res);
  check('deployrules avec BON secret → passe le verrou (≠401)', res.statusCode !== 401, res.statusCode);
  /* Localement firebaseWorks=false → le bloc deployrules ne s'exécute pas
     (rulesDeploy:null) : le verrou est bien franchi, le fail-closed applicatif
     (Firebase requis) n'est atteint qu'en production. C'est le comportement
     attendu — aucun 401 après présentation du bon secret. */
  check('deployrules → réponse JSON propre (pas de crash)', res._body && typeof res._body.ok === 'boolean', res.statusCode);
  delete process.env.HEALTH_SECRET;

  console.log('2) api/verifier-paiement.mjs — limiteur dédié du rescan (6/min/IP)');
  const vp = (await import(path.join(__dirname, '..', 'api', 'verifier-paiement.mjs'))).default;
  let codes = [];
  for (let i = 0; i < 8; i++) {
    const r = makeRes();
    await vp(makeReq({ method: 'GET', url: '/api/verifier-paiement', headers: { 'x-forwarded-for': '203.0.113.9' } }), r);
    codes.push(r.statusCode);
  }
  check('6 premiers rescans acceptés (≠429)', codes.slice(0, 6).every((c) => c !== 429), codes);
  check('7ᵉ et 8ᵉ rescans limités (429)', codes[6] === 429 && codes[7] === 429, codes);
  const r2 = makeRes();
  await vp(makeReq({ method: 'GET', url: '/api/verifier-paiement', headers: { 'x-forwarded-for': '198.51.100.7' } }), r2);
  check('autre IP non affectée', r2.statusCode !== 429, r2.statusCode);

  console.log('3) api/arv.js — chaîne chat : code de remboursement présent et câblé');
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'api', 'arv.js'), 'utf8');
  check('kit : refund câblé après handler', src.includes('kitHandler(request, response)') && src.includes('statusCode !== 200'));
  check('kit : exception → refund puis 502 "non débitée"', src.includes('IA indisponible — requête non débitée.'));
  check('chat : remboursement creditMode sur échec', /creditMode && !reservation\?\.premium[\s\S]{0,200}refundCredits\([\s\S]{0,120}COSTS\.chat/.test(src));

  console.log('4) api/exam.js — remboursement sur échec génération');
  const srcEx = require('fs').readFileSync(path.join(__dirname, '..', 'api', 'exam.js'), 'utf8');
  check('refundExamCredit défini', srcEx.includes('refundExamCredit'));
  check('remboursé sur 502 entraînement', /refundExamCredit\(\);[\s\S]{0,120}status\(502\)/.test(srcEx));
  check('remboursé sur épreuve indisponible', /refundExamCredit\(\);[\s\S]{0,160}unavailable: true/.test(srcEx));
  check('garde anti double-remboursement', srcEx.includes('creditMode = false'));

  console.log('5) arv-progress.html — source de facturation (évolué en v10.21)');
  const srcP = require('fs').readFileSync(path.join(__dirname, '..', 'arv-progress.html'), 'utf8');
  /* ✅ mis à jour v10.21 : le drapeau pipelineOcrBilled a été remplacé par la
     source riche (acSourceKind → quickAddSection), qui porte la MÊME garantie
     (photos/pdf-scan = OCR déjà débité → compensation serveur). */
  check('source de facturation posée (acSourceKind → quickAddSection)',
    srcP.includes('source: acSourceKind') && srcP.includes("callApi('quickAddSection'"));

  console.log('6) progress.js — compensation serveur');
  const srcPr = require('fs').readFileSync(path.join(__dirname, '..', 'api', 'progress.js'), 'utf8');
  /* ✅ mission 6 (C3) — le mécanisme de compensation a été SÉCURISÉ : plus
     aucun drapeau client (pipelineOcrBilled / source) — la compensation
     exige un pipeline OCR VÉRIFIÉ par le serveur (uid propriétaire, statut
     completed, jamais compensée) via api/_ocr_pipeline.js, et le
     remboursement réserve « resume » est effectué par le module (journal
     consulté pour les poches d'origine). */
  check('compensation conditionnée à creditMode ET à un pipeline OCR vérifié (plus aucun USAGE des drapeaux client)', /quota && quota\.creditMode && !quota\.premium/.test(srcPr) && srcPr.includes('compensateOcrPipeline') && srcPr.includes('ocrPipelineId') && !/Number\(body\.pipelineOcrBilled\)/.test(srcPr) && !/s\.ocrBilled === true/.test(srcPr) && !/src === 'photos' \|\| src === 'pdf-scan'/.test(srcPr));
  const srcOcr = require('fs').readFileSync(path.join(__dirname, '..', 'api', '_ocr_pipeline.js'), 'utf8');
  check('remboursement réserve resume (module pipeline serveur : preuve de débit exigée au journal)', srcOcr.includes('consumeRefId:') && srcOcr.includes("'ocr-comp:' + String(pipelineId)") && srcOcr.includes("consumeLedgerRef(db, uidStr, pipelineId)") && srcOcr.includes('NO_PROOF_OF_DEBIT') && srcOcr.includes('logOcrAnomaly'));

  console.log('7) arvexa-extract-tracker.js — seed temps réel');
  const srcT = require('fs').readFileSync(path.join(__dirname, '..', 'arvexa-extract-tracker.js'), 'utf8');
  check('onSnapshot → ARVEXA_CREDITS.seed', /onSnapshot[\s\S]{0,600}ARVEXA_CREDITS\.seed/.test(srcT));

  console.log('8) firestore.rules = version live v10.4');
  const rules = require('fs').readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  check('match /progression/streak en frère', rules.includes('match /progression/streak'));
  check('croissance plafonnée à +7', rules.includes('count <= resource.data.count + 7'));
  check('date last monotone', rules.includes('last >= resource.data.last'));

  console.log(failures === 0 ? '\n🎉 VALIDATION LOCALE COMPLÈTE — tout passe' : `\n💥 ${failures} ÉCHEC(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('CRASH:', e); process.exit(2); });
