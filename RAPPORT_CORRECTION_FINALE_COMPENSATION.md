# RAPPORT_CORRECTION_FINALE_COMPENSATION.md — ARVEXA SCHOOL



> Dépôt : `gagneavecia-ui/arvexa.` · Branche : `fix/five-issues-isolation-credits` (base du travail : commit `80ef21e`)

> Périmètre strict : les DEUX défauts identifiés par la vérification indépendante — aucun refactoring, aucun changement d'architecture, aucune page/modification d'interface, aucune suppression de protection existante.



---



## 1. LES DEUX DÉFAUTS INITIAUX



### Défaut N°1 — `refundCredits()` (api/_credits.js) : restitution totale malgré un montant demandé inférieur



La fonction exigeait `n <= origCost` puis restituait QUAND MÊME la totalité du journal (`origFromPage`/`origFromGlobal`) : un débit de 3 avec un montant demandé de 1 restituait 3 crédits. Comportement ambigu — le montant demandé n'était qu'un plafond, pas un contrôle d'égalité.



### Défaut N°2 — `compensateOcrPipeline()` (api/_ocr_pipeline.js) : `compensated: true` posé AVANT le remboursement



La transaction d'éligibilité écrivait `compensated: true` AVANT l'opération financière. Si le processus s'interrompait après cette écriture, toute nouvelle tentative voyait « déjà compensée » et ne remboursait jamais — les crédits étaient définitivement perdus pour ce pipeline.



---



## 2. FICHIERS ET FONCTIONS MODIFIÉS



| Fichier | Fonction | Nature |

| --- | --- | --- |

| `api/_credits.js` | `refundCredits(db, uid, amount, page, opts)` | Contrôle du montant EXACT (égalité exigée avec le débit prouvé) — signature inchangée |

| `api/_ocr_pipeline.js` | `compensateOcrPipeline(db, uid, pipelineId)` | Machine à états récupérable `pending → compensating → compensated` (+ `failed` récupérable) — signature inchangée ; nouveau helper interne `markCompensationFailed()` |



**Appelants examinés AVANT modification (aucun changement de signature nécessaire) :**



- `refundCredits` (10 appelants) : `api/_ocr_pipeline.js` (finishOcrPipeline : montant = `proofCost` lu du journal ; compensateOcrPipeline : `dec.cost` lu du journal) ; `api/arv.js` kitRefund/flash/chat (`COSTS.chat|resume|flash` = cost du consume journalisé) ; `api/exam.js` (`COSTS.exam` = cost du consume) ; `api/planner.js` (`COSTS.planner` = cost du consume) ; `api/progress.js` ×2 (`COSTS.resume` = cost du consume). **Tous transmettent déjà le montant EXACT du débit journalisé → aucun appelant légitime n'est affecté par le contrôle d'égalité.**

- `compensateOcrPipeline` (2 appelants) : `api/progress.js` (`quickAddSection`, `completeSection`) — n'utilisent que `comp.ok`, `comp.compensated`, `comp.alreadyCompensated`, `comp.code`, tous conservés dans les nouveaux retours.



---



## 3. ANCIENS BLOCS ET NOUVEAUX BLOCS COMPLETS



### 3.1 `api/_credits.js` — `refundCredits()`



**Ancien bloc exact (intégral, version avant cette mission) :**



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
//   · le total restitué ne dépasse jamais le débit d'origine (restitution
//     INTÉGRALE du débit prouvé — tous les appels remboursent le coût
//     complet ; un remboursement partiel demanderait une règle de proration
//     explicite) ;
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
    /* ✅ jamais plus que le débit réel */
    if (n > origCost) return { refunded: 0, refused: true, code: 'AMOUNT_EXCEEDS_DEBIT', update: null };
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



**Explication :** le contrôle `if (n > origCost)` est remplacé par `if (n !== origCost)` → `AMOUNT_BELOW_DEBIT` (inférieur) ou `AMOUNT_EXCEEDS_DEBIT` (supérieur), REFUS sans aucune modification de solde, AVANT la lecture du profil et toute écriture. La vérification `consume:<reqId>` (preuve), le contrôle des poches (`WRONG_POCKET`), la cohérence du journal (`INCONSISTENT_PROOF`) et l'idempotence transactionnelle (`refund:<reqId>` lu dans la même transaction que la restitution) sont CONSERVÉS à l'identique. Le montant ne sert qu'au contrôle d'égalité : les poches restaurées viennent toujours du journal serveur (aucune confiance dans les montants du client). Aucun remboursement partiel : sans comptabilité du « déjà restitué », toute demande ≠ débit est refusée.



### 3.2 `api/_ocr_pipeline.js` — `compensateOcrPipeline()`



**Ancien bloc exact (intégral, version avant cette mission) :**



```js

/* ── COMPENSATION DE COMPLÉTION (progress.js) ──
   Vérifie : propriétaire, statut « completed », absence de compensation
   précédente (verrou « compensated » posé en TRANSACTION avec re-lecture)
   et PREUVE du débit OCR (journal consume:ocr:<id>). Le remboursement réel
   est idempotent (reqId « ocr-comp:<id> » prouvé sur le journal du débit) :
   des appels concurrents ne peuvent jamais payer deux fois ; un crash entre
   le remboursement et le verrou est réparable (alreadyRefunded → verrou). */
async function compensateOcrPipeline(db, uid, pipelineId) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  const consumeReqId = 'ocr:' + String(pipelineId);
  /* 1) éligibilité + verrou (transaction : lectures avant écriture) */
  const dec = await db.runTransaction(async (tx) => {
    const pSnap = await tx.get(ref);
    if (!pSnap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
    const d = pSnap.data() || {};
    if (d.uid !== uidStr) return { ok: false, code: 'PIPELINE_OWNERSHIP' };
    if (d.compensated) return { ok: true, compensated: false, alreadyCompensated: true };
    if (d.status !== 'completed') return { ok: false, code: 'PIPELINE_NOT_COMPLETED' };
    /* preuve de débit exigée dans la MÊME transaction */
    const consumeSnap = await tx.get(consumeLedgerRef(db, uidStr, pipelineId));
    const cd = consumeSnap.exists ? (consumeSnap.data() || {}) : null;
    if (!cd || cd.type !== 'consume' || !(Math.floor(Number(cd.cost) || 0) > 0)) {
      return { ok: false, code: 'NO_PROOF_OF_DEBIT', anomaly: true };
    }
    tx.set(ref, { compensated: true, compensatedAt: new Date(), updatedAt: new Date() }, { merge: true });
    return { ok: true, compensated: true, cost: Math.floor(Number(cd.cost) || 0), page: String(cd.page || 'resume') };
  });
  if (!dec.ok || !dec.compensated) {
    if (dec.anomaly) await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_without_proof');
    return dec;
  }
  /* 2) remboursement idempotent, prouvé sur le journal du débit OCR
     (poches servies par le journal, jamais par des montants d'appelant) */
  const { refundCredits } = require('./_credits');
  const r = await refundCredits(db, uidStr, dec.cost, dec.page === 'global' ? null : dec.page, {
    reqId: 'ocr-comp:' + String(pipelineId),
    consumeRefId: consumeReqId,
    reason: 'ocr_pipeline_completion_compensation'
  });
  if (r && r.refused) {
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refused:' + (r.code || '?'));
    return { ok: false, code: r.code || 'COMPENSATION_REFUSED' };
  }
  return { ok: true, compensated: true, alreadyCompensated: Boolean(r && r.alreadyRefunded) };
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



**Nouveau helper interne (confirmation d'échec récupérable, jamais écrasé par un succès) :**



```js

/* Marque « failed » (état récupérable) sans jamais écraser un succès confirmé. */
async function markCompensationFailed(db, ref, reason) {
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const d = snap.data() || {};
      const comp = d.compensation || {};
      if (comp.state === 'compensated') return;
      tx.set(ref, { compensation: { state: 'failed', reason: String(reason || ''), reqId: comp.reqId || null, proof: comp.proof || null, attempts: Number(comp.attempts) || 1, updatedAt: new Date() } }, { merge: true });
    });
  } catch (e) { /* l'état reste « compensating » : la reprise reste sûre */ }
}

```



**Explication :** l'écriture `compensated: true` dans la transaction d'éligibilité est remplacée par un champ d'état `compensation: { state, reqId, proof, attempts, ... }`. Le verrou `compensating` est posé ATOMIQUEMENT en transaction (avec la preuve de débit exigée dans la même transaction), le remboursement s'exécute HORS transaction sur le journal original (clé d'idempotence stable `ocr-comp:<id>`), et `compensated` n'est posé que dans une transaction de confirmation APRÈS le remboursement effectif. Les champs de compatibilité (`comp.ok`, `comp.compensated`, `comp.alreadyCompensated`) et les codes d'erreur existants (`PIPELINE_UNKNOWN`, `PIPELINE_OWNERSHIP`, `PIPELINE_NOT_COMPLETED`, `NO_PROOF_OF_DEBIT`) sont conservés.



---



## 4. LOGIQUE DE RÉCUPÉRATION APRÈS PANNE



```

  pending ──(tx verrou + preuve)──► compensating ──(remboursement idempotent)──► compensating

     │                                   │        (confirmation tx)                    │

     │                                   ├──(erreur)──► failed ──(reprise)──► compensating

     │                                   │                                              │

     └──(preuve absente)──► failed       └──────────(tx confirmation)──────────► compensated

```



- **Panne après le verrou, avant remboursement** (processus mort ou erreur de remboursement) : l'état reste `compensating` (ou passe à `failed` si l'erreur est captée) — rien n'a été payé. La reprise relit le journal de débit, re-verrouille et rembourse : `resuming: true`, restitution UNE fois.

- **Panne après le remboursement, avant la confirmation** : les crédits SONT restitués et le journal `refund:ocr-comp:<id>` existe. La reprise re-verrouille, tente le remboursement → `alreadyRefunded` → le journal existant est RECONNU (`recoveredFromJournal: true`) → confirmation `compensated` SANS double restitution.

- **Panne pendant la confirmation** : le remboursement est prouvé au journal ; l'état reste `compensating`, l'anomalie est journalisée et le retour est transparent (`confirmed: false`) — la reprise suivante reconfirme sans payer.

- **Compatibilité ascendante** : un pipeline marqué `compensated: true` par l'ANCIENNE version n'est PAS traité comme une preuve (exigence explicite) : la reprise passe par le verrou puis le journal — si l'ancien code a marqué sans rembourser, la reprise rembourse réellement ; s'il avait remboursé, `alreadyRefunded` évite tout doublon.

- **Erreurs** : chaque point d'échec renvoie une erreur EXPLICITE (`COMPENSATION_LOCK_ERROR`, `COMPENSATION_REFUND_ERROR`, code de refus du remboursement) et journalise l'anomalie — jamais de succès silencieux ; un succès confirmé (`compensated`) n'est jamais écrasé par `failed`.



---



## 5. TESTS AJOUTÉS ET RÉSULTATS



Nouvelle suite `tests/integration-security/finale.emulator.test.js` (+ orchestrateur `run-finale.js`, `npm run test:finale:emulator`, ports dédiés 8086/4405, credentials factices en mémoire) — fonctions et transactions RÉELLES sur le VRAI Firestore Emulator. **Les pannes sont réellement injectées aux points d'interruption** : le module `_credits.refundCredits` est remplacé au moment de l'appel (throw après verrou / throw APRÈS commit du vrai remboursement) et la transaction du verrou est rejetée par un wrapper `runTransaction` — aucune modification manuelle de journaux ou de soldes pour faire passer les assertions. Soldes vérifiés AVANT et APRÈS chaque scénario.



**Financiers (6 scénarios, soldes avant/après) :**



| Scénario | Résultat |

| --- | --- |

| Débit 3, remboursement demandé 1 | ✅ REFUS `AMOUNT_BELOW_DEBIT`, soldes inchangés (resume 2, global 3) |

| Débit 3, remboursement demandé 4 | ✅ REFUS `AMOUNT_EXCEEDS_DEBIT`, soldes inchangés |

| Débit 3, remboursement demandé 3 | ✅ SUCCÈS, soldes restaurés à l'identique (resume 5, global 3), journal refund écrit |

| Deux remboursements simultanés | ✅ UNE seule restitution (resume 2 → 5, jamais 8) |

| Absence de journal de débit | ✅ REFUS `NO_PROOF_OF_DEBIT`, soldes inchangés |

| Mauvaise poche (débit exam, demande resume, montant exact) | ✅ REFUS `WRONG_POCKET`, exam ET resume inchangés |



**Compensation OCR (9 scénarios) :**



| Scénario | Résultat |

| --- | --- |

| Compensation normale | ✅ succès, +1 une fois, `state: compensated`, journal refund présent |

| Deux appels simultanés | ✅ UNE seule restitution (total +1) |

| Deux appels successifs | ✅ une seule restitution, second appel `alreadyCompensated` |

| Panne après verrou AVANT remboursement (throw réel injecté) | ✅ `COMPENSATION_REFUND_ERROR` (ok:false), AUCUN crédit restitué, état récupérable ; reprise → réussie, total +1 UNE fois |

| Panne après remboursement AVANT confirmation (throw réel injecté après commit) | ✅ pas de faux succès (ok:false) alors que les crédits SONT restitués ; reprise → `recoveredFromJournal`, total +1 UNE fois (pas 2) |

| Journal de débit absent (pipeline premium) | ✅ `NO_PROOF_OF_DEBIT`, AUCUN crédit créé, `failed` + anomalie journalisée |

| Mauvais UID | ✅ `PIPELINE_OWNERSHIP`, aucun état ni solde modifié |

| Pipeline non éligible (abandoned) | ✅ `PIPELINE_NOT_COMPLETED`, aucun remboursement |

| Erreur Firestore réelle (transaction du verrou rejetée) | ✅ `COMPENSATION_LOCK_ERROR` (ok:false), AUCUN état écrit, AUCUN crédit, AUCUNE fausse confirmation ; après rétablissement → succès normal |



**Bilan de la suite finale : 21 vérifications passées, 0 échec (exit 0).**



**Régressions — aucune affaiblie, toutes vertes :**



| Suite | Commande réellement exécutée | Résultat |

| --- | --- | --- |

| Sécurité financière + OCR (26 checks) | `npm run test:security:emulator` | **exit 0 — 26 ✅ / 0 échec** |

| Émulateur mission (34 checks) | `npm run test:mission:emulator` | **exit 0 — 34 ✅ / 0 échec** |

| Routes de production (12 checks) | `npm run test:production:emulator` | **exit 0 — 12 ✅ / 0 échec** |

| Régression unitaire complète (5 suites) | `npm test` | **exit 0 — 316 ✅ / 0 échec** |



---



## 6. COMMANDES RÉELLEMENT EXÉCUTÉES



```bash

npm run test:finale:emulator      # 21 ✅ / 0 échec (nouvelle suite, Firestore Emulator réel)

npm run test:security:emulator    # 26 ✅ / 0 échec

npm run test:mission:emulator     # 34 ✅ / 0 échec

npm run test:production:emulator  # 12 ✅ / 0 échec

npm test                          # exit 0 — 74+27+37+74+104 = 316 ✅

node --check api/_credits.js api/_ocr_pipeline.js tests/integration-security/finale.emulator.test.js

```



---



## 7. LIMITES RESTANTES



- **Pas de remboursement partiel** : hors périmètre exigé — toute demande ≠ débit prouvé est refusée. Si un jour un remboursement partiel devient nécessaire, il faudra une comptabilité dédiée du « déjà restitué » (par exemple `refundedSoFar` dans le journal de débit, lu en transaction) : elle n'a PAS été introduite, conformément à la consigne.

- La reprise d'un état `compensating` hérité d'un vrai crash prend effet au PROCHAIN appel de `compensateOcrPipeline` (déclenché par une nouvelle complétion de section de l'élève) — il n'existe pas encore de balayeur périodique des pipelines `compensating` orphelins (raffinement ops sans risque financier : la reprise est idempotente).

- Les tests de panne simulent le crash du processus en remplaçant `refundCredits` au moment de l'appel et en rejetant une transaction : ils reproduisent les points d'interruption réels (entre verrou et remboursement ; entre commit du remboursement et confirmation) mais pas un `SIGKILL` OS — le comportement d'un `SIGKILL` est néanmoins couvert par le même chemin de reprise (état `compensating` persisté).

- Test navigateur réel non exécutable dans cet environnement (déjà déclaré dans le rapport précédent).



---



## 8. ÉTAT GIT ET COMMIT FINAL



- Branche : `fix/five-issues-isolation-credits` (aucune réinitialisation, aucun merge, `main` NON modifié — reste sur `078e041`).

- Fichiers modifiés par cette mission : `api/_credits.js`, `api/_ocr_pipeline.js`, `tests/integration-security/finale.emulator.test.js` (NOUVEAU), `tests/integration-security/run-finale.js` (NOUVEAU), `tests/integration-security/firebase.finale.json` (NOUVEAU), `package.json` (script `test:finale:emulator`), `RAPPORT_CORRECTION_FINALE_COMPENSATION.md` (NOUVEAU).

- Aucun déploiement. Aucun secret dans le dépôt (credentials de test générés en mémoire).

- Arrêt ici : en attente de la vérification indépendante avant toute fusion ou mise en production.