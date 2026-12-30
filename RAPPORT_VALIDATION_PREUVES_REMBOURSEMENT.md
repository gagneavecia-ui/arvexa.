# RAPPORT_VALIDATION_PREUVES_REMBOURSEMENT.md — ARVEXA SCHOOL



> Dépôt : `gagneavecia-ui/arvexa.` · Branche : `fix/five-issues-isolation-credits` (base : commit `faadc9d`)

> Suite du rapport `RAPPORT_CORRECTION_FINALE_COMPENSATION.md` (montant exact + machine à états OCR, confirmés par l'audit indépendant). Périmètre strict : la validation PAR LE CONTENU des preuves de remboursement — aucun autre module, aucune interface, aucune protection supprimée, signatures publiques inchangées.



---



## 1. FICHIERS MODIFIÉS ET APPELANTS EXAMINÉS



| Fichier | Fonction | Changement |

| --- | --- | --- |

| `api/_credits.js` | `refundCredits(db, uid, amount, page, opts)` | La garde `refund:<reqId>` ne fait PLUS confiance à la seule présence du document : son contenu (type, proof, amount, fromPage, fromGlobal) est validé contre le journal du débit original ; incohérence → refus explicite sans modification de solde ; toutes les lectures (garde + preuve + profil) précèdent toute écriture. Signature inchangée. |

| `api/_ocr_pipeline.js` | `compensateOcrPipeline(db, uid, pipelineId)` | Le retour anticipé sur `compensation.state === 'compensated'` vérifie DÉSORMAIS le journal `refund:ocr-comp:<pipelineId>` et sa cohérence avec le débit original (type/proof/amount/fromPage/fromGlobal) ; journal absent + débit valide → reprise sécurisée ; journal présent incohérent → `COMPENSATION_PROOF_INVALID` + anomalie. Signature inchangée. |

| `tests/integration-security/finale.emulator.test.js` | section C (V1…V8) | 9 nouvelles vérifications émulateur des preuves (soldes avant/après chaque scénario) |



**Appelants examinés AVANT modification (aucun changement de signature, aucun autre module touché) :**



- `refundCredits` (10 appelants, inchangés depuis `faadc9d`) : `_ocr_pipeline.js` ×2 (montants `proofCost`/`dec.cost` lus du journal), `arv.js` ×3, `exam.js`, `planner.js`, `progress.js` ×2 — tous transmettent le montant exact du débit journalisé et attendent `{refused, code}` / `{alreadyRefunded}` / `{refunded}`, formes conservées. Les documents refund écrits par cette fonction contiennent déjà tous les champs validés (`type`, `proof`, `amount`, `fromPage`, `fromGlobal`) → **aucun schéma à modifier**.

- `compensateOcrPipeline` (2 appelants dans `progress.js`) : n'utilisent que `comp.ok`/`comp.compensated`/`comp.alreadyCompensated`/`comp.code` — conservés ; le nouveau code d'erreur `COMPENSATION_PROOF_INVALID` passe par la branche `!comp.ok` existante (journalisée, jamais un succès).

- Impact sur les flux existants vérifié par les suites : le test de panne O11 (journal refund écrit manuellement pour simuler « remboursement effectué avant confirmation ») est DÉJÀ cohérent avec le journal (`amount` = coût du débit, `proof` = `consume:ocr:<id>`, `fromPage`/`fromGlobal` = scission) → reconnu `alreadyRefunded` après validation, sans double restitution (26 ✅ sécurité inchangés).



---



## 2. BLOCS EXACTS AVANT / APRÈS



### 2.1 `api/_credits.js` — `refundCredits()`



**Ancien bloc exact (intégral, version avant cette mission = commit `faadc9d`) :**



```js

// ─── Remboursement (mission sécurité financière) ───
// refundCredits(db, uid, amount, page, opts) → rembourse EXCLUSIVEMENT sur
// PREUVE DE DÉBIT journalisée :
//   · opts.reqId (OBLIGATOIRE) identifie le remboursement (anti-double) ;
//   · la preuve est le journal « consume:<consumeRefId> » (par défaut
//     consume:<reqId> ; opts.consumeRefId pour les remboursements prouvés sur
//     un débit d'un autre identifiant — ex. la compensation OCR
//     « ocr-comp:x » prouve sur « consume:ocr:x ») ;
//   · le journal doit exister, être de type « consume », correspondre à la
//     poche demandée (jamais de remboursement dans une mauvaise poche) et
//     porter un montant positif et COHÉRENT (fromPage + fromGlobal === cost) ;
//   · les poches restaurées viennent du JOURNAL SERVEUR (fromPage → poche
//     page du débit, fromGlobal → aiCredits) — les montants transmis par
//     l'appelant (opts.fromPage/opts.fromGlobal) ne sont plus utilisés ;
//   · montant EXIGÉ = débit prouvé (mission finale) : le montant demandé
//     doit être ÉGAL au cost du journal — inférieur → AMOUNT_BELOW_DEBIT,
//     supérieur → AMOUNT_EXCEEDS_DEBIT, REFUS sans modification de solde ;
//     aucun remboursement partiel sans comptabilité dédiée du
//     déjà-restitué ; les poches restaurées viennent toujours du journal
//   · garde anti-double (refund:<reqId>) + journal du remboursement écrits
//     dans la MÊME transaction que la restitution : aucun solde ne change si
//     une vérification échoue.
// Retour : { refunded, alreadyRefunded?, refused?, code?, update }.
async function refundCredits(db, uid, amount, page, opts = {}) {
  const reqId = (opts && opts.reqId) ? String(opts.reqId).slice(0, 200) : null;
  if (!reqId) {
    /* ✅ mission — aucun remboursement sans identifiant vérifiable : jamais
       de crédit créé sans preuve de débit. */
    return { refunded: 0, refused: true, code: 'REQID_REQUIRED', update: null };
  }
  const n = Math.max(0, Math.floor(Number(amount) || 0));
  if (!n) return { refunded: 0, refused: true, code: 'AMOUNT_REQUIRED', update: null };
  const userRef = db.collection('users').doc(uid);
  const wantField = (page && PAGE_FIELD[page]) ? PAGE_FIELD[page] : null;
  return db.runTransaction(async (transaction) => {
    /* ✅ anti double-remboursement : garde journalisée, lue dans la transaction */
    const refEntry = await transaction.get(userRef.collection('credit_ledger').doc('refund:' + reqId));
    if (refEntry.exists) return { refunded: 0, alreadyRefunded: true, update: null };
    /* ✅ PREUVE DE DÉBIT : le journal du débit d'origine doit exister */
    const consumeRefId = (opts && opts.consumeRefId) ? String(opts.consumeRefId).slice(0, 200) : reqId;
    const consumeSnap = await transaction.get(userRef.collection('credit_ledger').doc('consume:' + consumeRefId));
    if (!consumeSnap.exists) return { refunded: 0, refused: true, code: 'NO_PROOF_OF_DEBIT', update: null };
    const cd = consumeSnap.data() || {};
    if (cd.type !== 'consume') return { refunded: 0, refused: true, code: 'INVALID_PROOF', update: null };
    const origCost = Math.floor(Number(cd.cost) || 0);
    const origFromPage = Math.max(0, Math.floor(Number(cd.fromPage) || 0));
    const origFromGlobal = Math.max(0, Math.floor(Number(cd.fromGlobal) || 0));
    if (origCost <= 0) return { refunded: 0, refused: true, code: 'INVALID_PROOF', update: null };
    /* ✅ cohérence interne du journal : la scission doit résumer le débit */
    if (origFromPage + origFromGlobal !== origCost) {
      return { refunded: 0, refused: true, code: 'INCONSISTENT_PROOF', update: null };
    }
    /* ✅ jamais dans une mauvaise poche : la poche demandée doit être celle
       du débit prouvé (page dédiée vs réserve globale) */
    const proofField = (cd.page && PAGE_FIELD[cd.page]) ? PAGE_FIELD[cd.page] : null;
    if ((proofField || null) !== (wantField || null)) {
      return { refunded: 0, refused: true, code: 'WRONG_POCKET', update: null };
    }
    /* ✅ mission FINALE — montant EXACT exigé : le montant demandé doit être
       ÉGAL au débit prouvé (tous les parcours actuels remboursent le débit
       intégral). Inférieur OU supérieur → REFUS explicite, aucun solde
       modifié. Aucun remboursement partiel sans comptabilité dédiée du
       déjà-restitué. Le montant ne sert qu'au contrôle de cohérence : les
       poches restaurées viennent toujours du journal serveur. */
    if (n !== origCost) {
      return { refunded: 0, refused: true, code: (n < origCost ? 'AMOUNT_BELOW_DEBIT' : 'AMOUNT_EXCEEDS_DEBIT'), update: null };
    }
    const snap = await transaction.get(userRef);
    if (!snap.exists) return { refunded: 0, refused: true, code: 'NO_PROFILE', update: null };
    const data = snap.data() || {};
    const update = { creditsUpdatedAt: new Date() };
    if (proofField) update[proofField] = Math.max(0, Number(data?.[proofField] || 0)) + origFromPage;
    update.aiCredits = Math.max(0, Number(data?.aiCredits || 0)) + origFromGlobal;
    transaction.update(userRef, update);
    /* ✅ journal du remboursement dans la MÊME transaction (atomique) */
    transaction.set(userRef.collection('credit_ledger').doc('refund:' + reqId), {
      type: 'refund', page: cd.page || 'global', amount: origCost,
      proof: 'consume:' + consumeRefId,
      fromPage: origFromPage, fromGlobal: origFromGlobal,
      reason: (opts && opts.reason) || '', at: new Date()
    });
    return { refunded: origCost, alreadyRefunded: false, update };
  });
}

```



**Nouveau bloc complet :**



```js

// ─── Remboursement (mission sécurité financière) ───
// refundCredits(db, uid, amount, page, opts) → rembourse EXCLUSIVEMENT sur
// PREUVE DE DÉBIT journalisée :
//   · opts.reqId (OBLIGATOIRE) identifie le remboursement (anti-double) ;
//   · la preuve est le journal « consume:<consumeRefId> » (par défaut
//     consume:<reqId> ; opts.consumeRefId pour les remboursements prouvés sur
//     un débit d'un autre identifiant — ex. la compensation OCR
//     « ocr-comp:x » prouve sur « consume:ocr:x ») ;
//   · le journal doit exister, être de type « consume », correspondre à la
//     poche demandée (jamais de remboursement dans une mauvaise poche) et
//     porter un montant positif et COHÉRENT (fromPage + fromGlobal === cost) ;
//   · les poches restaurées viennent du JOURNAL SERVEUR (fromPage → poche
//     page du débit, fromGlobal → aiCredits) — les montants transmis par
//     l'appelant (opts.fromPage/opts.fromGlobal) ne sont plus utilisés ;
//   · montant EXIGÉ = débit prouvé (mission finale) : le montant demandé
//     doit être ÉGAL au cost du journal — inférieur → AMOUNT_BELOW_DEBIT,
//     supérieur → AMOUNT_EXCEEDS_DEBIT, REFUS sans modification de solde ;
//     aucun remboursement partiel sans comptabilité dédiée du
//     déjà-restitué ; les poches restaurées viennent toujours du journal
//   · garde anti-double (refund:<reqId>) VALIDÉE PAR SON CONTENU (mission
//     validation) : un document existant n'est une preuve que si type =
//     « refund », proof = « consume:<consumeRefId> », amount = coût du débit
//     original et fromPage/fromGlobal = scission exacte du journal — toute
//     incohérence → REFUS explicite (REFUND_PROOF_TYPE / _MISMATCH / _AMOUNT
//     / _POCKETS), aucun solde modifié ; toutes les lectures (garde + preuve
//     + profil) précèdent toute écriture ; le journal du remboursement est
//     écrit dans la MÊME transaction que la restitution.
// Retour : { refunded, alreadyRefunded?, refused?, code?, update }.
async function refundCredits(db, uid, amount, page, opts = {}) {
  const reqId = (opts && opts.reqId) ? String(opts.reqId).slice(0, 200) : null;
  if (!reqId) {
    /* ✅ mission — aucun remboursement sans identifiant vérifiable : jamais
       de crédit créé sans preuve de débit. */
    return { refunded: 0, refused: true, code: 'REQID_REQUIRED', update: null };
  }
  const n = Math.max(0, Math.floor(Number(amount) || 0));
  if (!n) return { refunded: 0, refused: true, code: 'AMOUNT_REQUIRED', update: null };
  const userRef = db.collection('users').doc(uid);
  const wantField = (page && PAGE_FIELD[page]) ? PAGE_FIELD[page] : null;
  return db.runTransaction(async (transaction) => {
    /* ✅ anti double-remboursement : garde journalisée, lue dans la transaction */
    const refEntry = await transaction.get(userRef.collection('credit_ledger').doc('refund:' + reqId));
    /* ✅ mission validation — la seule PRÉSENCE du document ne suffit pas :
       son contenu est validé plus bas contre le journal du débit original,
       lu immédiatement après (lectures AVANT écritures, jamais l'inverse). */
    /* ✅ PREUVE DE DÉBIT : le journal du débit d'origine doit exister */
    const consumeRefId = (opts && opts.consumeRefId) ? String(opts.consumeRefId).slice(0, 200) : reqId;
    const consumeSnap = await transaction.get(userRef.collection('credit_ledger').doc('consume:' + consumeRefId));
    if (!consumeSnap.exists) return { refunded: 0, refused: true, code: 'NO_PROOF_OF_DEBIT', update: null };
    const cd = consumeSnap.data() || {};
    if (cd.type !== 'consume') return { refunded: 0, refused: true, code: 'INVALID_PROOF', update: null };
    const origCost = Math.floor(Number(cd.cost) || 0);
    const origFromPage = Math.max(0, Math.floor(Number(cd.fromPage) || 0));
    const origFromGlobal = Math.max(0, Math.floor(Number(cd.fromGlobal) || 0));
    if (origCost <= 0) return { refunded: 0, refused: true, code: 'INVALID_PROOF', update: null };
    /* ✅ cohérence interne du journal : la scission doit résumer le débit */
    if (origFromPage + origFromGlobal !== origCost) {
      return { refunded: 0, refused: true, code: 'INCONSISTENT_PROOF', update: null };
    }
    /* ✅ mission VALIDATION — un document « refund:<reqId> » existant n'est
       JAMAIS une preuve suffisante par sa seule présence : son contenu est
       validé contre le journal du débit original :
       · « type » exactement « refund » ;
       · « proof » exactement « consume:<consumeRefId> » attendu ;
       · « amount » exactement égal au coût du débit original ;
       · « fromPage »/« fromGlobal » exactement égaux à la scission du journal.
       Toute incohérence → REFUS explicite, AUCUNE modification de solde,
       AUCUN crédit créé. Document cohérent → déjà remboursé (idempotence). */
    if (refEntry.exists) {
      const rd = refEntry.data() || {};
      const rdAmount = Math.max(0, Math.floor(Number(rd.amount) || 0));
      const rdFromPage = Math.max(0, Math.floor(Number(rd.fromPage) || 0));
      const rdFromGlobal = Math.max(0, Math.floor(Number(rd.fromGlobal) || 0));
      if (rd.type !== 'refund') return { refunded: 0, refused: true, code: 'REFUND_PROOF_TYPE', update: null };
      if (String(rd.proof || '') !== 'consume:' + consumeRefId) return { refunded: 0, refused: true, code: 'REFUND_PROOF_MISMATCH', update: null };
      if (rdAmount !== origCost) return { refunded: 0, refused: true, code: 'REFUND_PROOF_AMOUNT', update: null };
      if (rdFromPage !== origFromPage || rdFromGlobal !== origFromGlobal) return { refunded: 0, refused: true, code: 'REFUND_PROOF_POCKETS', update: null };
      return { refunded: 0, alreadyRefunded: true, update: null };
    }
    /* ✅ jamais dans une mauvaise poche : la poche demandée doit être celle
       du débit prouvé (page dédiée vs réserve globale) */
    const proofField = (cd.page && PAGE_FIELD[cd.page]) ? PAGE_FIELD[cd.page] : null;
    if ((proofField || null) !== (wantField || null)) {
      return { refunded: 0, refused: true, code: 'WRONG_POCKET', update: null };
    }
    /* ✅ mission FINALE — montant EXACT exigé : le montant demandé doit être
       ÉGAL au débit prouvé (tous les parcours actuels remboursent le débit
       intégral). Inférieur OU supérieur → REFUS explicite, aucun solde
       modifié. Aucun remboursement partiel sans comptabilité dédiée du
       déjà-restitué. Le montant ne sert qu'au contrôle de cohérence : les
       poches restaurées viennent toujours du journal serveur. */
    if (n !== origCost) {
      return { refunded: 0, refused: true, code: (n < origCost ? 'AMOUNT_BELOW_DEBIT' : 'AMOUNT_EXCEEDS_DEBIT'), update: null };
    }
    const snap = await transaction.get(userRef);
    if (!snap.exists) return { refunded: 0, refused: true, code: 'NO_PROFILE', update: null };
    const data = snap.data() || {};
    const update = { creditsUpdatedAt: new Date() };
    if (proofField) update[proofField] = Math.max(0, Number(data?.[proofField] || 0)) + origFromPage;
    update.aiCredits = Math.max(0, Number(data?.aiCredits || 0)) + origFromGlobal;
    transaction.update(userRef, update);
    /* ✅ journal du remboursement dans la MÊME transaction (atomique) */
    transaction.set(userRef.collection('credit_ledger').doc('refund:' + reqId), {
      type: 'refund', page: cd.page || 'global', amount: origCost,
      proof: 'consume:' + consumeRefId,
      fromPage: origFromPage, fromGlobal: origFromGlobal,
      reason: (opts && opts.reason) || '', at: new Date()
    });
    return { refunded: origCost, alreadyRefunded: false, update };
  });
}

```



**Explication :** la ligne `if (refEntry.exists) return { alreadyRefunded: true }` est remplacée par une validation du CONTENU du document, effectuée APRÈS la lecture du journal du débit (lectures avant écritures) : `type` exactement `refund` → sinon `REFUND_PROOF_TYPE` ; `proof` exactement `consume:<consumeRefId>` → sinon `REFUND_PROOF_MISMATCH` ; `amount` exactement égal au coût du débit original → sinon `REFUND_PROOF_AMOUNT` ; `fromPage`/`fromGlobal` exactement égaux à la scission du journal → sinon `REFUND_PROOF_POCKETS`. Tout refus se produit AVANT la lecture du profil et toute écriture : aucun solde modifié, aucun crédit créé. Un document cohérent retourne `alreadyRefunded: true` (idempotence conservée). Les vérifications préexistantes (preuve `consume:<consumeRefId>`, cohérence interne `INCONSISTENT_PROOF`, poche `WRONG_POCKET`, montant exact `AMOUNT_BELOW/EXCEEDS_DEBIT`, idempotence transactionnelle, journal écrit dans la même transaction) sont INTACTES.



### 2.2 `api/_ocr_pipeline.js` — `compensateOcrPipeline()`



**Ancien bloc exact (intégral, version avant cette mission = commit `faadc9d`) :**



```js

/* ── COMPENSATION DE COMPLÉTION (progress.js) — machine à états récupérable ──
   États du champ « compensation » du document pipeline :
     pending      → jamais tentée (champ absent du doc)
     compensating → verrou posé (tentative EN COURS ou INTERROMPUE : reprise)
     compensated  → remboursement CONFIRMÉ (posé UNIQUEMENT après confirmation)
     failed       → erreur récupérable (reprise autorisée)
   Règles (mission finale) :
   · éligibilité vérifiée en transaction : uid propriétaire, statut
     « completed », jamais « compensated » ;
   · verrou « compensating » posé ATOMIQUEMENT AVANT tout remboursement ;
   · remboursement EXCLUSIVEMENT sur le journal du débit original
     (consume:ocr:<id>) via la clé d'idempotence stable « ocr-comp:<id> » ;
   · « compensated » n'est jamais une PREUVE : la preuve est le journal
     « refund:ocr-comp:<id> » — un pipeline marqué par l'ancienne version
     sans remboursement effectif est réparé par la reprise ;
   · panne après verrou → reprise sûre (l'état « compensating »/« failed »
     repart) ; le journal refund existant est reconnu → JAMAIS de double
     restitution ;
   · une erreur n'est JAMAIS transformée silencieusement en succès. */
async function compensateOcrPipeline(db, uid, pipelineId) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  const consumeReqId = 'ocr:' + String(pipelineId);
  const refundReqId = 'ocr-comp:' + String(pipelineId);

  /* 1) éligibilité + VERROU atomique (transaction : lectures AVANT écritures) */
  let dec = null;
  try {
    dec = await db.runTransaction(async (tx) => {
      const pSnap = await tx.get(ref);
      if (!pSnap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
      const d = pSnap.data() || {};
      if (d.uid !== uidStr) return { ok: false, code: 'PIPELINE_OWNERSHIP' };
      const comp = d.compensation || {};
      if (comp.state === 'compensated') return { ok: true, action: 'none', alreadyCompensated: true };
      /* ⚠️ le simple champ « compensated: true » (ancienne version) n'est PAS
         traité comme une preuve de remboursement : le flux passe par le
         verrou puis par le journal — un pipeline marqué mais non remboursé
         sera réparé par cette reprise. */
      if (d.status !== 'completed') return { ok: false, code: 'PIPELINE_NOT_COMPLETED' };
      /* preuve de débit exigée dans la MÊME transaction */
      const consumeSnap = await tx.get(consumeLedgerRef(db, uidStr, pipelineId));
      const cd = consumeSnap.exists ? (consumeSnap.data() || {}) : null;
      if (!cd || cd.type !== 'consume' || !(Math.floor(Number(cd.cost) || 0) > 0)) {
        tx.set(ref, { compensation: { state: 'failed', reason: 'no_proof_of_debit', reqId: refundReqId, proof: consumeReqId, attempts: (Number(comp.attempts) || 0) + 1, updatedAt: new Date() } }, { merge: true });
        return { ok: false, code: 'NO_PROOF_OF_DEBIT', anomaly: true };
      }
      /* verrou atomique : « compensating » (nouvelle tentative OU reprise) */
      tx.set(ref, {
        compensation: {
          state: 'compensating',
          reqId: refundReqId,
          proof: consumeReqId,
          attempts: (Number(comp.attempts) || 0) + 1,
          lockedAt: new Date(),
          updatedAt: new Date()
        }
      }, { merge: true });
      return {
        ok: true, action: 'refund',
        cost: Math.floor(Number(cd.cost) || 0),
        page: String(cd.page || 'resume'),
        resuming: comp.state === 'compensating' || comp.state === 'failed'
      };
    });
  } catch (txErr) {
    /* panne Firestore sur le verrou : rien n'a été écrit ni remboursé —
       erreur EXPLICITE, jamais de faux succès */
    return { ok: false, code: 'COMPENSATION_LOCK_ERROR', error: txErr.message };
  }
  if (!dec.ok) {
    if (dec.anomaly) await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_without_proof');
    return dec;
  }
  if (dec.action === 'none') return { ok: true, compensated: false, alreadyCompensated: true };

  /* 2) remboursement idempotent EXCLUSIVEMENT sur le journal du débit
     original — le montant (exact) et les poches viennent de la preuve lue
     en transaction ; la clé stable « ocr-comp:<id> » fait reconnaître un
     remboursement déjà effectif (crash avant confirmation) sans le répéter. */
  const { refundCredits } = require('./_credits');
  let r = null;
  let recovered = false;
  try {
    r = await refundCredits(db, uidStr, dec.cost, dec.page === 'global' ? null : dec.page, {
      reqId: refundReqId,
      consumeRefId: consumeReqId,
      reason: 'ocr_pipeline_completion_compensation'
    });
  } catch (refundErr) {
    /* panne réelle pendant le remboursement → état « failed » récupérable ;
       JAMAIS de succès silencieux */
    await markCompensationFailed(db, ref, 'refund_error:' + refundErr.message);
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refund_error:' + refundErr.message);
    return { ok: false, code: 'COMPENSATION_REFUND_ERROR', error: refundErr.message };
  }
  if (r && r.refused && !r.alreadyRefunded) {
    await markCompensationFailed(db, ref, 'refund_refused:' + (r.code || '?'));
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refused:' + (r.code || '?'));
    return { ok: false, code: r.code || 'COMPENSATION_REFUSED' };
  }
  if (r && r.alreadyRefunded) {
    /* reprise : le journal « refund:ocr-comp:<id> » prouve un remboursement
       antérieur — reconnaissance SANS double restitution */
    recovered = true;
  }

  /* 3) confirmation « compensated » UNIQUEMENT après remboursement confirmé */
  let confirmed = true;
  try {
    await db.runTransaction(async (tx) => {
      const pSnap = await tx.get(ref);
      if (!pSnap.exists) return;
      const d = pSnap.data() || {};
      const comp = d.compensation || {};
      if (comp.state === 'compensated') return;
      tx.set(ref, {
        compensated: true, /* compatibilité — la PREUVE reste le journal refund */
        compensatedAt: new Date(),
        compensation: {
          state: 'compensated',
          reqId: refundReqId,
          proof: consumeReqId,
          attempts: Number(comp.attempts) || 1,
          refunded: true,
          updatedAt: new Date()
        }
      }, { merge: true });
    });
  } catch (confirmErr) {
    /* la confirmation n'est PAS l'opération financière : le remboursement est
       effectif et prouvé au journal ; l'état reste « compensating » → la
       reprise suivante reconnaîtra le journal et reconfirmera sans payer.
       Le retour reste transparent : confirmed:false n'est pas un succès
       silencieux. */
    confirmed = false;
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_confirm_error:' + confirmErr.message);
  }
  return { ok: true, compensated: true, confirmed: confirmed, recoveredFromJournal: recovered, resuming: Boolean(dec.resuming) };
}

```



**Nouveau bloc complet :**



```js

/* ── COMPENSATION DE COMPLÉTION (progress.js) — machine à états récupérable ──
   États du champ « compensation » du document pipeline :
     pending      → jamais tentée (champ absent du doc)
     compensating → verrou posé (tentative EN COURS ou INTERROMPUE : reprise)
     compensated  → remboursement CONFIRMÉ (posé UNIQUEMENT après confirmation)
     failed       → erreur récupérable (reprise autorisée)
   Règles (mission finale) :
   · éligibilité vérifiée en transaction : uid propriétaire, statut
     « completed », jamais « compensated » sans preuve validée ;
   · verrou « compensating » posé ATOMIQUEMENT AVANT tout remboursement ;
   · remboursement EXCLUSIVEMENT sur le journal du débit original
     (consume:ocr:<id>) via la clé d'idempotence stable « ocr-comp:<id> » ;
   · l'état « compensated » n'est jamais une PREUVE en soi (mission
     validation) : le raccourci alreadyCompensated exige le journal
     « refund:ocr-comp:<id> » cohérent avec le débit original (type, proof,
     amount, fromPage/fromGlobal) ; journal ABSENT + débit valide → reprise
     sécurisée du remboursement ; journal PRÉSENT incohérent →
     COMPENSATION_PROOF_INVALID + anomalie (aucun succès annoncé sans
     preuve valide) ; un pipeline marqué par l'ancienne version sans
     remboursement effectif est réparé par la reprise ;
   · panne après verrou → reprise sûre (l'état « compensating »/« failed »
     repart) ; le journal refund existant est reconnu → JAMAIS de double
     restitution ;
   · une erreur n'est JAMAIS transformée silencieusement en succès. */
async function compensateOcrPipeline(db, uid, pipelineId) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  const consumeReqId = 'ocr:' + String(pipelineId);
  const refundReqId = 'ocr-comp:' + String(pipelineId);

  /* 1) éligibilité + VERROU atomique (transaction : lectures AVANT écritures) */
  let dec = null;
  try {
    dec = await db.runTransaction(async (tx) => {
      const pSnap = await tx.get(ref);
      if (!pSnap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
      const d = pSnap.data() || {};
      if (d.uid !== uidStr) return { ok: false, code: 'PIPELINE_OWNERSHIP' };
      const comp = d.compensation || {};
      /* ✅ mission validation — toutes les lectures AVANT toute écriture :
         preuve de débit ET journal financier « refund:ocr-comp:<id> » lus
         dans la MÊME transaction. */
      const consumeSnap = await tx.get(consumeLedgerRef(db, uidStr, pipelineId));
      const cd = consumeSnap.exists ? (consumeSnap.data() || {}) : null;
      const debitValid = Boolean(cd && cd.type === 'consume' && Math.floor(Number(cd.cost) || 0) > 0);
      const refundSnap = await tx.get(db.collection('users').doc(uidStr).collection('credit_ledger').doc('refund:' + refundReqId));
      const rd = refundSnap.exists ? (refundSnap.data() || {}) : null;
      if (comp.state === 'compensated') {
        /* ⚠️ mission validation — l'état « compensated » seul n'est JAMAIS
           une preuve : le journal « refund:ocr-comp:<id> » doit exister et
           être cohérent avec le débit original. */
        if (!rd) {
          /* journal refund ABSENT : si le débit original est valide →
             reprise sécurisée du remboursement (flux normal ci-dessous) ;
             sinon → refus + anomalie, aucune fausse confirmation. */
          if (!debitValid) {
            tx.set(ref, { compensation: { state: 'failed', reason: 'compensated_state_without_any_proof', reqId: refundReqId, proof: consumeReqId, attempts: (Number(comp.attempts) || 0) + 1, updatedAt: new Date() } }, { merge: true });
            return { ok: false, code: 'NO_PROOF_OF_DEBIT', anomaly: true, anomalyReason: 'compensated_state_without_any_proof' };
          }
          /* débit original valide → on continue : verrou + remboursement */
        } else {
          /* journal refund PRÉSENT : cohérence stricte exigée avec le débit
             original (type, proof, amount, fromPage/fromGlobal) */
          const origCost0 = Math.floor(Number(cd && cd.cost) || 0);
          const fp0 = Math.max(0, Math.floor(Number(cd && cd.fromPage) || 0));
          const fg0 = Math.max(0, Math.floor(Number(cd && cd.fromGlobal) || 0));
          const coherent = rd.type === 'refund'
            && String(rd.proof || '') === 'consume:' + consumeReqId
            && origCost0 > 0 && Math.max(0, Math.floor(Number(rd.amount) || 0)) === origCost0
            && Math.max(0, Math.floor(Number(rd.fromPage) || 0)) === fp0
            && Math.max(0, Math.floor(Number(rd.fromGlobal) || 0)) === fg0;
          if (!coherent) {
            /* incohérence → erreur EXPLICITE + anomalie ; JAMAIS de succès
               annoncé sans preuve valide */
            return { ok: false, code: 'COMPENSATION_PROOF_INVALID', reason: 'refund_journal_inconsistent', anomaly: true, anomalyReason: 'compensation_proof_invalid' };
          }
          return { ok: true, action: 'none', alreadyCompensated: true };
        }
      }
      /* ⚠️ le simple champ « compensated: true » (ancienne version) n'est PAS
         traité comme une preuve de remboursement : le flux passe par le
         verrou puis par le journal — un pipeline marqué mais non remboursé
         sera réparé par cette reprise. */
      if (d.status !== 'completed') return { ok: false, code: 'PIPELINE_NOT_COMPLETED' };
      /* preuve de débit exigée dans la MÊME transaction */
      if (!debitValid) {
        tx.set(ref, { compensation: { state: 'failed', reason: 'no_proof_of_debit', reqId: refundReqId, proof: consumeReqId, attempts: (Number(comp.attempts) || 0) + 1, updatedAt: new Date() } }, { merge: true });
        return { ok: false, code: 'NO_PROOF_OF_DEBIT', anomaly: true, anomalyReason: 'compensation_without_proof' };
      }
      /* verrou atomique : « compensating » (nouvelle tentative OU reprise) */
      tx.set(ref, {
        compensation: {
          state: 'compensating',
          reqId: refundReqId,
          proof: consumeReqId,
          attempts: (Number(comp.attempts) || 0) + 1,
          lockedAt: new Date(),
          updatedAt: new Date()
        }
      }, { merge: true });
      return {
        ok: true, action: 'refund',
        cost: Math.floor(Number(cd.cost) || 0),
        page: String(cd.page || 'resume'),
        resuming: comp.state === 'compensating' || comp.state === 'failed' || (comp.state === 'compensated' && !rd)
      };
    });
  } catch (txErr) {
    /* panne Firestore sur le verrou : rien n'a été écrit ni remboursé —
       erreur EXPLICITE, jamais de faux succès */
    return { ok: false, code: 'COMPENSATION_LOCK_ERROR', error: txErr.message };
  }
  if (!dec.ok) {
    if (dec.anomaly) await logOcrAnomaly(db, uidStr, pipelineId, dec.anomalyReason || 'compensation_without_proof');
    return dec;
  }
  if (dec.action === 'none') return { ok: true, compensated: false, alreadyCompensated: true };

  /* 2) remboursement idempotent EXCLUSIVEMENT sur le journal du débit
     original — le montant (exact) et les poches viennent de la preuve lue
     en transaction ; la clé stable « ocr-comp:<id> » fait reconnaître un
     remboursement déjà effectif (crash avant confirmation) sans le répéter. */
  const { refundCredits } = require('./_credits');
  let r = null;
  let recovered = false;
  try {
    r = await refundCredits(db, uidStr, dec.cost, dec.page === 'global' ? null : dec.page, {
      reqId: refundReqId,
      consumeRefId: consumeReqId,
      reason: 'ocr_pipeline_completion_compensation'
    });
  } catch (refundErr) {
    /* panne réelle pendant le remboursement → état « failed » récupérable ;
       JAMAIS de succès silencieux */
    await markCompensationFailed(db, ref, 'refund_error:' + refundErr.message);
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refund_error:' + refundErr.message);
    return { ok: false, code: 'COMPENSATION_REFUND_ERROR', error: refundErr.message };
  }
  if (r && r.refused && !r.alreadyRefunded) {
    await markCompensationFailed(db, ref, 'refund_refused:' + (r.code || '?'));
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refused:' + (r.code || '?'));
    return { ok: false, code: r.code || 'COMPENSATION_REFUSED' };
  }
  if (r && r.alreadyRefunded) {
    /* reprise : le journal « refund:ocr-comp:<id> » prouve un remboursement
       antérieur — reconnaissance SANS double restitution */
    recovered = true;
  }

  /* 3) confirmation « compensated » UNIQUEMENT après remboursement confirmé */
  let confirmed = true;
  try {
    await db.runTransaction(async (tx) => {
      const pSnap = await tx.get(ref);
      if (!pSnap.exists) return;
      const d = pSnap.data() || {};
      const comp = d.compensation || {};
      if (comp.state === 'compensated') return;
      tx.set(ref, {
        compensated: true, /* compatibilité — la PREUVE reste le journal refund */
        compensatedAt: new Date(),
        compensation: {
          state: 'compensated',
          reqId: refundReqId,
          proof: consumeReqId,
          attempts: Number(comp.attempts) || 1,
          refunded: true,
          updatedAt: new Date()
        }
      }, { merge: true });
    });
  } catch (confirmErr) {
    /* la confirmation n'est PAS l'opération financière : le remboursement est
       effectif et prouvé au journal ; l'état reste « compensating » → la
       reprise suivante reconnaîtra le journal et reconfirmera sans payer.
       Le retour reste transparent : confirmed:false n'est pas un succès
       silencieux. */
    confirmed = false;
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_confirm_error:' + confirmErr.message);
  }
  return { ok: true, compensated: true, confirmed: confirmed, recoveredFromJournal: recovered, resuming: Boolean(dec.resuming) };
}

```



**Explication :** dans la transaction d'éligibilité, le journal financier `refund:ocr-comp:<pipelineId>` est désormais lu EN PLUS de la preuve de débit (les deux lectures précèdent toute écriture). Le cas `compensation.state === 'compensated'` : (a) journal refund ABSENT + débit original valide → PAS de `alreadyCompensated` sans preuve — le flux continue (verrou `compensating`, remboursement, confirmation) : reprise sécurisée qui répare un état marqué sans remboursement effectif ; (b) journal ABSENT + débit INVALIDE → `NO_PROOF_OF_DEBIT` + état `failed` + anomalie `compensated_state_without_any_proof` : aucune fausse confirmation, aucun crédit créé ; (c) journal PRÉSENT mais incohérent avec le débit (type/proof/amount/fromPage/fromGlobal) → `COMPENSATION_PROOF_INVALID` + anomalie `compensation_proof_invalid` : jamais de succès annoncé sans preuve valide ; (d) journal PRÉSENT et cohérent → `alreadyCompensated` (raccourci idempotent prouvé). Le drapeau `resuming` inclut le cas (a). La validation par `refundCredits` (Fix 1) protège en profondeur toutes les autres branches.



---



## 3. TESTS AJOUTÉS ET RÉSULTATS RÉELS



Section C de `tests/integration-security/finale.emulator.test.js` — VRAI Firestore Emulator (`npm run test:finale:emulator`, ports 8086/4405). Soldes vérifiés AVANT et APRÈS chaque scénario. Les scénarios V2/V6/V6b construisent explicitement l'état hérité/altéré : c'est LE scénario testé (détection d'incohérence), le code corrigé ne pouvant plus le produire lui-même.



| # | Scénario | Résultat réel |

| --- | --- | --- |

| V1 | Journal refund VALIDE : déjà remboursé, aucun deuxième crédit | ✅ `alreadyRefunded` après validation du contenu, soldes stables (resume 5, global 3) |

| V2 | Journal refund ABSENT (état `compensated` hérité) + débit valide : reprise possible | ✅ reprise sécurisée, remboursement effectué UNE fois (+1), journal refund cohérent écrit, jamais de `alreadyCompensated` sans preuve |

| V3 | Journal refund avec mauvais `proof` | ✅ REFUS `REFUND_PROOF_MISMATCH`, aucun crédit, soldes inchangés |

| V4 | Journal refund avec montant incorrect | ✅ REFUS `REFUND_PROOF_AMOUNT`, aucun crédit, soldes inchangés |

| V5 | Journal refund avec mauvais `type` | ✅ REFUS `REFUND_PROOF_TYPE`, aucun crédit, soldes inchangés |

| V6 | État `compensated` SANS journal refund NI débit valide | ✅ `NO_PROOF_OF_DEBIT` (ok:false), AUCUN crédit créé, AUCUNE fausse confirmation, anomalie journalisée |

| V6b | État `compensated` AVEC journal refund PRÉSENT mais incohérent | ✅ `COMPENSATION_PROOF_INVALID` (ok:false), aucun crédit, anomalie journalisée, aucun succès annoncé |

| V7 | Deux appels concurrents | ✅ UNE SEULE restitution (total +1, journal refund unique et cohérent) |

| V8 | Reprise après interruption RÉELLE (remboursement commité puis crash injecté) | ✅ journal refund reconnu APRÈS validation (`recoveredFromJournal`), UNE SEULE restitution au total |



**Régressions — aucune affaiblie, toutes vertes :**



| Suite | Commande réellement exécutée | Résultat |

| --- | --- | --- |

| Validation des preuves + financiers + OCR (A/K/V) | `npm run test:finale:emulator` | **exit 0 — 30 ✅ / 0 échec** (21 précédentes + 9 nouvelles) |

| Sécurité financière + OCR (26 checks, incl. O11 journal refund manuel) | `npm run test:security:emulator` | **exit 0 — 26 ✅ / 0 échec** |

| Émulateur mission (34 checks) | `npm run test:mission:emulator` | **exit 0 — 34 ✅ / 0 échec** |

| Routes de production (12 checks) | `npm run test:production:emulator` | **exit 0 — 12 ✅ / 0 échec** |

| Régression unitaire complète (5 suites) | `npm test` | **exit 0 — 316 ✅ / 0 échec** |



---



## 4. COMMANDES RÉELLEMENT EXÉCUTÉES



```bash

node --check api/_credits.js api/_ocr_pipeline.js tests/integration-security/finale.emulator.test.js

npm run test:finale:emulator      # exit 0 — 30 ✅ / 0 échec (dont V1-V8)

npm run test:security:emulator    # exit 0 — 26 ✅ / 0 échec

npm run test:mission:emulator     # exit 0 — 34 ✅ / 0 échec

npm run test:production:emulator  # exit 0 — 12 ✅ / 0 échec

npm test                          # exit 0 — 316 ✅ (74+27+37+74+104)

```



---



## 5. LIMITES RESTANTES



- **Documents refund d'avant la « mission sécurité financière »** : s'ils ont été écrits par une version antérieure sans les champs `proof`/`fromPage`/`fromGlobal`, une nouvelle tentative de remboursement sur ces anciens documents est désormais REFUSÉE explicitement (`REFUND_PROOF_*`) au lieu d'être déclarée `alreadyRefunded`. Direction financièrement sûre (jamais de double remboursement) ; tous les documents écrits depuis la mission contiennent le schéma complet et sont validés.

- Les scénarios V2/V6/V6b construisent l'état hérité/altéré (pipeline marqué sans remboursement, journal altéré) : c'est le scénario demandé par l'audit (détection d'incohérence) ; le code corrigé ne peut plus produire ces états lui-même, et les pannes réelles restent couvertes par injection aux points d'interruption (K4/K5/V8).

- La vérification de l'état `compensated` ajoute une lecture du journal refund dans la transaction d'éligibilité (coût négligeable, cohérence garantie).

- Test navigateur réel non exécutable dans cet environnement (déjà déclaré dans les rapports précédents).



---



## 6. ÉTAT GIT ET COMMIT FINAL



- Branche : `fix/five-issues-isolation-credits` — base `faadc9d`, `main` NON modifié (reste `078e041`), aucun merge, aucun déploiement.

- Fichiers modifiés : `api/_credits.js`, `api/_ocr_pipeline.js`, `tests/integration-security/finale.emulator.test.js`, `RAPPORT_VALIDATION_PREUVES_REMBOURSEMENT.md` (NOUVEAU).

- Aucun secret dans le dépôt (credentials de test générés en mémoire).

- Arrêt ici : en attente de l'audit indépendant de ChatGPT avant toute fusion ou mise en production.