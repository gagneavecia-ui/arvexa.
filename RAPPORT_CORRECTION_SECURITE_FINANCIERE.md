# RAPPORT_CORRECTION_SECURITE_FINANCIERE.md — ARVEXA SCHOOL



> Dépôt : `gagneavecia-ui/arvexa.` · Branche : `fix/five-issues-isolation-credits` (base `c3b8501`)

> Périmètre : sécurisation du moteur de crédits (`refundCredits`), des pipelines OCR (transitions, preuves de débit), de l'ordre réservation/débit du kit `kit=1`, et de l'isolation des comptes (`onStale`).

> Interdits respectés : aucun merge vers `main`, aucun déploiement, aucune réinitialisation de branche, aucun secret dans ce rapport, aucune modification de design, aucune fonctionnalité supprimée.



---



## A. RÉSUMÉ



### Problèmes identifiés (vérifiés dans le code réel avant toute modification)



1. **P0 — `refundCredits()` n'exigeait pas de preuve de débit** (`api/_credits.js`) : elle vérifiait `refund:<reqId>` (anti-double) mais jamais `consume:<reqId>` ; elle acceptait des montants et des poches fournis par l'appelant (`opts.fromPage/fromGlobal`) sans les comparer au débit original — un appelant pouvait augmenter les soldes sans débit correspondant, rembourser plus que le débit, ou rembourser dans une mauvaise poche.

2. **P0 — Pipeline OCR réservé sans débit** (`api/arv.js` kit) : `reserveOcrPipeline()` était appelé AVANT `consumeCredits()` ; en cas de refus de débit, un pipeline `reserved` pouvait subsister sans débit journalisé.

3. **P0 — Transitions OCR non verrouillées** (`api/_ocr_pipeline.js`) : le statut « refunding » n'était pas posé atomiquement avant le remboursement ; `markOcrPipeline()` pouvait modifier un pipeline en cours de fermeture ; la compensation posait son drapeau « après » l'opération financière.

4. **P0 — Remboursement d'abandon sur valeurs possiblement nulles** : `finishOcrPipeline()` appelait le remboursement même si le journal `consume:ocr:<id>` était absent ou illisible.

5. **P1 — `onStale()` débloquait un affichage de cache** (`auth-guard.js`) sur la seule présence de `arvexa_session` + `arvexa_user_data`, sans UID confirmé par Firebase.

6. **P1 — `api/planner.js` débitait SANS reqId** : débit non journalisé → remboursement d'échec non prouvable.



### Problèmes effectivement corrigés (implémentation réelle, voir B)



- `refundCredits()` réécrite : transactionnelle, preuve de débit obligatoire, poches issues du journal serveur, montants bornés, atomique et idempotent.

- Machine à états OCR : `reserveWithDebit()` (réservation+débit+journal dans UNE transaction), verrou `refunding` posé en transaction, reprise après panne, `failed` + anomalie journalisée quand la preuve manque, `compensateOcrPipeline()` atomique et idempotente.

- `api/arv.js` kit : débit et réservation atomiques — aucun pipeline facturable sans débit confirmé ; propriété d'autre compte refusée ; aucun indicateur du navigateur cru.

- `auth-guard.js` : `onStale()` gardé par la confirmation Firebase du chargement courant.

- `api/planner.js` : débit journalisé + remboursement sur preuve.

- `firestore.rules` : `ocr_pipelines` refuse explicitement tout accès client (serveur seul).



### Problèmes non corrigés et raisons



- Le handler kit n'est pas testé via un request factice de bout en bout (il lit le body en STREAM d'un vrai socket Vercel) : le parcours est couvert au niveau MODULE sur l'émulateur (transactions réelles) + assertions statiques du branchement. Un test navigateur/E2E complet reste recommandé en préproduction.

- Le nettoyage périodique (TTL) des pipelines terminés de `ocr_pipelines` est un raffinement ops non implémenté (aucun impact financier : les statuts fermés sont intouchables).

- Les tests d'isolation « navigateur réel » (2 onglets ouverts) ne peuvent pas être exécutés ici : ils sont couverts par la suite mission Node (module client + fake storages, 104 ✅) et la procédure manuelle est documentée.



---



## B. MODIFICATIONS EXACTES



### B.1 `api/_credits.js` — fonction `refundCredits(db, uid, amount, page, opts = {})`



**Ancien bloc exact (intégral) :**



```js

// ─── Remboursement (fallback local après débit) ───
// refundCredits(db, uid, amount, page, opts) → rembourse dans les poches qui
// ont RÉELLEMENT été débitées : si l'appelant connaît la scission réelle
// (opts.fromPage / opts.fromGlobal — exposés par consumeCredits), chaque poche
// restitue exactement ce qu'elle a donné (✅ mission : un débit scindé
// page+global ne doit plus rembourser que la poche page). Sans scission connue,
// comportement historique conservé (tout dans la poche page, global sinon).
// Ne touche PAS à l'expiration : l'élève récupère ses crédits sans perdre de
// validité.
// ✅ mission — IDEMPOTENCE : opts.reqId identifie la requête ; un remboursement
// déjà journalisé pour ce reqId est ignoré (un même échec ne peut donc jamais
// provoquer plusieurs remboursements, même si deux branches appellent refund).
// Retour : { refunded, alreadyRefunded?, update }.
async function refundCredits(db, uid, amount, page, opts = {}) {
  const n = Math.max(0, Math.floor(Number(amount) || 0));
  if (!n) return { refunded: 0, update: null };
  const pageField = page && PAGE_FIELD[page] ? PAGE_FIELD[page] : null;
  const userRef = db.collection('users').doc(uid);
  const reqId = (opts && opts.reqId) ? String(opts.reqId).slice(0, 200) : null;
  const hasSplit = (opts && (Number.isFinite(Number(opts.fromPage)) || Number.isFinite(Number(opts.fromGlobal))));
  const splitPage = hasSplit ? Math.max(0, Math.floor(Number(opts.fromPage) || 0)) : null;
  const splitGlobal = hasSplit ? Math.max(0, Math.floor(Number(opts.fromGlobal) || 0)) : null;
  return db.runTransaction(async (transaction) => {
    // ✅ anti double-remboursement : garde journalisée, lue dans la transaction
    if (reqId) {
      const refEntry = await transaction.get(userRef.collection('credit_ledger').doc('refund:' + reqId));
      if (refEntry.exists) {
        return { refunded: 0, alreadyRefunded: true, update: null };
      }
    }
    const snap = await transaction.get(userRef);
    const data = snap.exists ? snap.data() : {};
    const update = { creditsUpdatedAt: new Date() };
    if (hasSplit) {
      if (pageField) update[pageField] = Math.max(0, Number(data?.[pageField] || 0)) + splitPage;
      update.aiCredits = Math.max(0, Number(data?.aiCredits || 0)) + splitGlobal;
    } else if (pageField) {
      const pageCredits = Math.max(0, Number(data?.[pageField] || 0));
      update[pageField] = pageCredits + n;
    } else {
      const credits = Math.max(0, Number(data?.aiCredits || 0));
      update.aiCredits = credits + n;
    }
    transaction.update(userRef, update);
    if (reqId) {
      transaction.set(userRef.collection('credit_ledger').doc('refund:' + reqId), {
        type: 'refund', page: page || 'global', amount: n,
        fromPage: splitPage, fromGlobal: splitGlobal,
        reason: (opts && opts.reason) || '', at: new Date()
      });
    }
    return { refunded: n, alreadyRefunded: false, update };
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



**Explication de chaque exigence → implémentation :**

1. `reqId` obligatoire → garde `REQID_REQUIRED` (aucun remboursement sans identifiant vérifiable) ;

2-3. lecture de `consume:<consumeRefId>` (par défaut `consume:<reqId>` ; `opts.consumeRefId` permet à la compensation `ocr-comp:x` de prouver sur `consume:ocr:x`) → `NO_PROOF_OF_DEBIT` si absent ;

4. appartenance à la demande attendue → la preuve est le journal du débit du MÊME utilisateur (`users/{uid}/credit_ledger/…`) ;

5. type « consume » vérifié → `INVALID_PROOF` ;

6. montant positif et cohérent : `cost > 0` et `fromPage + fromGlobal === cost` → `INVALID_PROOF` / `INCONSISTENT_PROOF` ;

7. jamais plus que le débit → `AMOUNT_EXCEEDS_DEBIT` (restitution INTÉGRALE du débit prouvé) ;

8. poches déterminées par le journal serveur (`cd.fromPage` → poche page du débit, `cd.fromGlobal` → `aiCredits`) — les montants d'appelant ne sont plus utilisés ; contrôle `WRONG_POCKET` (poche demandée différente de celle du débit) ;

9. garde `refund:<reqId>` lue DANS la transaction → `alreadyRefunded` ;

10. journal `refund:<reqId>` écrit dans la MÊME transaction que la restitution ;

11. aucun solde modifié si une vérification échoue (toutes les vérifications précèdent l'écriture).



**Appelants mis à jour :** `api/planner.js` (B.5). Les autres appelants transmettaient déjà un `reqId` journalisé : `api/arv.js` (kit : `kitCredit.reqId` ; flash : `reservation.flashCredit.reqId` ; chat : `reservation.chatCredit.reqId`), `api/exam.js` (`reservation.creditInfo.reqId`), `api/progress.js` (`quota.creditReqId`), `api/_ocr_pipeline.js` (adapté, B.2). Les arguments `opts.fromPage/fromGlobal` transmis restent acceptés mais ne sont plus utilisés (compatibilité sans risque).



### B.2 `api/_ocr_pipeline.js` — machine à états complète (fichier réécrit)



**Ancien bloc exact (fichier intégral avant correction) :**



```js

/*! api/_ocr_pipeline.js — mission 6 (C3/C4) — GESTION SERVEUR DES PIPELINES OCR
================================================================
Chaque pipeline OCR (photo, PDF, plusieurs lots) a :
  · un identifiant unique fourni par le client MAIS validé par le serveur ;
  · un UID propriétaire (l'utilisateur AUTHENTIFIÉ du jeton Firebase) ;
  · une réservation de crédit côté serveur (consumeCredits reqId « ocr:{pipelineId} ») ;
  · un statut : « reserved » → « processing » → « completed » | « refunded » | « abandoned » ;
  · une facturation vérifiable (journal users/{uid}/credit_ledger/consume:ocr:{id}) ;
  · une compensation idempotente (« ocr-comp:{id} ») à la complétion de section.

RÈGLES (demandes explicites de la mission) :
  1. Le client ne peut JAMAIS imposer « ocrBilled=true » : le serveur écrit
     lui-même l'état du pipeline et le champ client « pipelineOcrBilled »
     est ignoré.
  2. Le client ne peut pas déclencher un remboursement « avec un simple
     champ » : le signal « ocr-state outcome:abandoned » n'est honoré que si
     l'état RÉEL du pipeline (constaté par le serveur à chaque lot) le
     permet (aucun lot servi). Un échec réel d'un lot est compté par le
     serveur, jamais déclaré par le client.
  3. Un même pipeline ne peut être débité qu'UNE fois (reqId idempotent).
  4. Un même pipeline ne peut être remboursé qu'UNE fois (reqId idempotent).
  5. Un utilisateur ne peut pas toucher au pipeline d'un autre (uid vérifié
     dans chaque transition).
  6. Les transactions Firestore protègent les opérations financières.
  7. Les remboursements restaurent les BONNES poches (journal consulté).
================================================================ */
'use strict';

const PIPELINE_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

function isValidPipelineId(p) {
  return PIPELINE_ID_RE.test(String(p || ''));
}

function pipelineRef(db, pipelineId) {
  return db.collection('ocr_pipelines').doc(String(pipelineId));
}

/* ── Réservation (appelée au PREMIER lot du pipeline par le handler kit) ──
   Transaction : création du document avec l'UID propriétaire, ou contrôle de
   l'appartenance si le pipeline existe déjà (lots suivants / reprise après
   actualisation). Un pipeline « refunded »/« abandoned » ne reprend jamais. */
async function reserveOcrPipeline(db, uid, pipelineId, partsExpected) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        tx.set(ref, {
          uid: String(uid),
          status: 'reserved',
          partsExpected: Math.max(1, Math.min(50, Math.floor(Number(partsExpected) || 1))),
          partsDone: 0,
          partsFailed: 0,
          createdAt: new Date(),
          updatedAt: new Date()
        });
        return { ok: true, status: 'reserved', created: true };
      }
      const d = snap.data() || {};
      if (d.uid !== String(uid)) return { ok: false, code: 'UID_MISMATCH' };
      if (d.status === 'refunded' || d.status === 'abandoned') {
        return { ok: false, code: 'PIPELINE_CLOSED' };
      }
      return { ok: true, status: d.status, created: false };
    });
  } catch (e) {
    return { ok: false, code: 'PIPELINE_TX_ERROR', error: e.message };
  }
}

/* ── Avancement (appelé par le serveur APRÈS chaque lot, réussi ou échoué) ──
   Best-effort : l'état est tracé, jamais bloquant pour la réponse client. */
async function markOcrPipeline(db, uid, pipelineId, opts = {}) {
  if (!isValidPipelineId(pipelineId)) return { ok: false };
  const ref = pipelineRef(db, pipelineId);
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const d = snap.data() || {};
      if (d.uid !== String(uid)) return;
      if (d.status === 'refunded' || d.status === 'abandoned' || d.status === 'completed') return;
      const upd = { status: 'processing', updatedAt: new Date() };
      if (opts.failed) upd.partsFailed = (Number(d.partsFailed) || 0) + 1;
      else upd.partsDone = (Number(d.partsDone) || 0) + 1;
      tx.update(ref, upd);
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/* ── Lecture (vérification serveur : le client ne déclare rien) ── */
async function getOcrPipeline(db, uid, pipelineId) {
  if (!isValidPipelineId(pipelineId)) return null;
  try {
    const snap = await pipelineRef(db, pipelineId).get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    if (d.uid !== String(uid)) return null; // propriété vérifiée
    return d;
  } catch (e) {
    return null;
  }
}

/* ── Fin de pipeline (signal client « ocr-state », DÉCISION SERVEUR) ──
   outcome 'done'      → completed (le job est terminé, résultat servi).
   outcome 'abandoned' → refunded SEULEMENT si AUCUN lot n'a été servi
                         (partsDone === 0, constat serveur) ; sinon
                         « abandoned » (du service a été rendu).
   Le remboursement (idempotent, reqId « ocr:{id} ») lit les poches RÉELLES
   dans le journal de débit. Le statut refunded n'est posé qu'APRÈS un
   remboursement effectif ou déjà effectué (jamais de crédit perdu). */
async function finishOcrPipeline(db, uid, pipelineId, outcome, cost, page) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  if (outcome !== 'done' && outcome !== 'abandoned') return { ok: false, code: 'OUTCOME_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  const dec = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
    const d = snap.data() || {};
    if (d.uid !== uidStr) return { ok: false, code: 'UID_MISMATCH' };
    if (d.status !== 'processing' && d.status !== 'reserved') {
      return { ok: true, status: d.status, action: 'none' };
    }
    if (outcome === 'done') {
      tx.update(ref, { status: 'completed', updatedAt: new Date() });
      return { ok: true, status: 'completed', action: 'none' };
    }
    if ((Number(d.partsDone) || 0) > 0) {
      tx.update(ref, { status: 'abandoned', updatedAt: new Date() });
      return { ok: true, status: 'abandoned', action: 'none' };
    }
    return { ok: true, status: 'refunding', action: 'refund', reqId: 'ocr:' + String(pipelineId) };
  });
  if (!dec.ok || dec.action !== 'refund') return dec;
  /* Remboursement réel : poches d'origine lues dans le JOURNAL (serveur seul),
     idempotent (deux signaux concurrents ne remboursent qu'une fois). */
  const { refundCredits, PAGE_FIELD } = require('./_credits');
  let fromPage;
  let fromGlobal;
  try {
    const ledgerSnap = await db.collection('users').doc(uidStr).collection('credit_ledger').doc('consume:' + dec.reqId).get(); /* l'id du journal porte le préfixe « consume: » */
    const ld = ledgerSnap.exists ? ledgerSnap.data() || {} : {};
    fromPage = Math.max(0, Number(ld.fromPage) || 0);
    fromGlobal = Math.max(0, Number(ld.fromGlobal) || 0);
  } catch (_) {}
  await refundCredits(db, uidStr, cost, page, {
    reqId: dec.reqId,
    fromPage: fromPage,
    fromGlobal: fromGlobal,
    reason: 'ocr_pipeline_abandoned'
  });
  await pipelineRef(db, pipelineId).update({ status: 'refunded', refundedAt: new Date(), updatedAt: new Date() }).catch(() => {});
  return { ok: true, status: 'refunded', action: 'refund' };
}

/* ── Compensation de complétion (progress.js : règle « 1 facturation par
   pipeline ») — le client ne déclare RIEN : le serveur vérifie le pipeline
   (uid + status completed + non déjà compensée) puis rembourse la
   complétion avec les poches d'origine du journal OCR. Idempotent. */
async function compensateOcrPipeline(db, uid, pipelineId, cost, page) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  const consumeReqId = 'ocr:' + String(pipelineId);
  /* 1) vérification serveur (lecture transactionnelle) */
  const dec = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
    const d = snap.data() || {};
    if (d.uid !== uidStr) return { ok: false, code: 'UID_MISMATCH' };
    if (d.compensated) return { ok: true, compensated: false, alreadyCompensated: true };
    if (d.status !== 'completed') return { ok: false, code: 'PIPELINE_NOT_COMPLETED' };
    return { ok: true, compensated: true, consumeReqId };
  });
  if (!dec.ok || !dec.compensated) return dec;
  /* 2) remboursement idempotent (reqId « ocr-comp:{id} ») avec les poches
     d'origine lues dans le journal du débit OCR. */
  const { refundCredits } = require('./_credits');
  let fromPage;
  let fromGlobal;
  try {
    const ledgerSnap = await db.collection('users').doc(uidStr).collection('credit_ledger').doc('consume:' + consumeReqId).get(); /* l'id du journal porte le préfixe « consume: » */
    const ld = ledgerSnap.exists ? ledgerSnap.data() || {} : {};
    fromPage = Math.max(0, Number(ld.fromPage) || 0);
    fromGlobal = Math.max(0, Number(ld.fromGlobal) || 0);
  } catch (_) {}
  const r = await refundCredits(db, uidStr, cost, page, {
    reqId: 'ocr-comp:' + String(pipelineId),
    fromPage: fromPage,
    fromGlobal: fromGlobal,
    reason: 'ocr_pipeline_completion_compensation'
  });
  /* 3) drapeau (best-effort, protège des appels répétés) */
  await ref.update({ compensated: true, compensatedAt: new Date(), updatedAt: new Date() }).catch(() => {});
  return { ok: true, compensated: true, alreadyCompensated: Boolean(r && r.alreadyRefunded) };
}

module.exports = { isValidPipelineId, reserveOcrPipeline, markOcrPipeline, getOcrPipeline, finishOcrPipeline, compensateOcrPipeline };

```



**Nouveau bloc — `reserveWithDebit()` (réservation + débit + journal en UNE transaction, lectures avant écritures) :**



```js

/* ── RÉSERVATION + DÉBIT (une seule transaction) ─────────────────────────
   Le pipeline facturable n'est CRÉÉ que si le débit est confirmé dans la
   même transaction (ou en Premium, où rien n'est débité). Reprise d'un
   pipeline existant : uid vérifié, statut ouvert, débit déjà présent
   (alreadyBilled) → aucun nouveau décrément. */
async function reserveWithDebit(db, uid, pipelineId, opts = {}) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const cost = Math.max(1, Math.floor(Number(opts.cost) || 0));
  if (!cost) return { ok: false, code: 'COST_INVALID' };
  const page = (opts.page && typeof opts.page === 'string') ? opts.page : 'resume';
  const partsExpected = Math.max(1, Math.min(50, Math.floor(Number(opts.partsExpected) || 1)));
  const uidStr = String(uid);
  const userRef = db.collection('users').doc(uidStr);
  const pRef = pipelineRef(db, pipelineId);
  const consumeReqId = 'ocr:' + String(pipelineId);
  const { isPremiumUser, PAGE_FIELD } = require('./_credits');
  try {
    return await db.runTransaction(async (tx) => {
      /* ── lectures AVANT toute écriture (règles Firestore) ── */
      const [userSnap, pSnap, consumeSnap] = await Promise.all([
        tx.get(userRef), tx.get(pRef), tx.get(consumeLedgerRef(db, uidStr, pipelineId))
      ]);
      if (!userSnap.exists) return { ok: false, code: 'NO_PROFILE' };
      const data = userSnap.data() || {};
      const premium = isPremiumUser(data);

      let existing = null;
      if (pSnap.exists) {
        existing = pSnap.data() || {};
        if (existing.uid !== uidStr) return { ok: false, code: 'PIPELINE_OWNERSHIP' };
        if (CLOSED_STATUSES.indexOf(existing.status) !== -1) return { ok: false, code: 'PIPELINE_CLOSED' };
      }
      /* débit déjà journalisé pour ce pipeline (reprise / replay) */
      const cd = consumeSnap.exists ? (consumeSnap.data() || {}) : null;
      const alreadyBilled = Boolean(cd && cd.type === 'consume'
        && Math.floor(Number(cd.cost) || 0) === cost
        && (Math.floor(Number(cd.fromPage) || 0) + Math.floor(Number(cd.fromGlobal) || 0)) === Math.floor(Number(cd.cost) || 0));

      const baseDoc = {
        uid: uidStr,
        pipelineId: String(pipelineId),
        cost: cost,
        page: page,
        partsExpected: partsExpected,
        partsDone: 0,
        partsFailed: 0,
        billingMode: premium ? 'premium' : 'credits',
        billingStatus: premium ? 'not_applicable' : (alreadyBilled ? 'confirmed' : 'pending'),
        billedReqId: premium ? null : consumeReqId,
        createdAt: existing && existing.createdAt || new Date(),
        updatedAt: new Date()
      };

      if (premium) {
        /* Premium : aucun crédit débité → aucun remboursement ne pourra
           jamais être créé pour ce pipeline (pas de journal consume). */
        if (!existing) {
          tx.set(pRef, Object.assign(baseDoc, { status: 'processing' }));
          return { ok: true, created: true, status: 'processing', billing: { mode: 'premium', cost: 0, page: page, reqId: null } };
        }
        return { ok: true, created: false, status: existing.status || 'processing', billing: { mode: 'premium', cost: 0, page: page, reqId: null } };
      }

      if (alreadyBilled) {
        /* reprise : le débit est déjà prouvé → aucun nouveau décrément */
        if (!existing) {
          tx.set(pRef, Object.assign(baseDoc, {
            status: 'processing',
            billingStatus: 'confirmed',
            billedFromPage: Math.max(0, Math.floor(Number(cd.fromPage) || 0)),
            billedFromGlobal: Math.max(0, Math.floor(Number(cd.fromGlobal) || 0))
          }));
        }
        return {
          ok: true, created: false, status: (existing && existing.status) || 'processing',
          billing: {
            mode: 'replay', cost: cost, page: page, reqId: consumeReqId,
            fromPage: Math.max(0, Math.floor(Number(cd.fromPage) || 0)),
            fromGlobal: Math.max(0, Math.floor(Number(cd.fromGlobal) || 0))
          }
        };
      }

      /* ── vérification du solde (MÊME règle que consumeCredits) ── */
      let expiryMs = 0;
      if (data?.creditsExpiry?.toDate) expiryMs = data.creditsExpiry.toDate().getTime();
      else if (data?.creditsExpiry?.seconds) expiryMs = data.creditsExpiry.seconds * 1000;
      const expired = expiryMs && expiryMs <= Date.now();
      const globalCredits = expired ? 0 : Math.max(0, Number(data?.aiCredits || 0));
      const pageField = (page && PAGE_FIELD[page]) ? PAGE_FIELD[page] : null;
      const pageCredits = (pageField && !expired) ? Math.max(0, Number(data?.[pageField] || 0)) : 0;
      if (pageCredits + globalCredits < cost) {
        return { ok: false, code: 'NO_CREDITS', remaining: pageCredits + globalCredits };
      }
      const fromPage = Math.min(pageCredits, cost);
      const fromGlobal = cost - fromPage;

      /* ── écritures : user + pipeline + journal (UNE transaction) ── */
      const update = { creditsUpdatedAt: new Date() };
      if (pageField) update[pageField] = pageCredits - fromPage;
      update.aiCredits = globalCredits - fromGlobal;
      tx.set(userRef, update, { merge: true }); /* équivalent update : l'existence est vérifiée avant (compatible transactions réelles et fake de test) */
      tx.set(pRef, Object.assign(baseDoc, {
        status: 'processing',
        billingStatus: 'confirmed',
        billedFromPage: fromPage,
        billedFromGlobal: fromGlobal
      }));
      tx.set(consumeLedgerRef(db, uidStr, pipelineId), {
        type: 'consume', page: page || 'global', cost: cost,
        fromPage: fromPage, fromGlobal: fromGlobal,
        reason: 'ocr_pipeline', at: new Date()
      });
      return {
        ok: true, created: true, status: 'processing',
        billing: { mode: 'credits', cost: cost, page: page, reqId: consumeReqId, fromPage: fromPage, fromGlobal: fromGlobal }
      };
    });
  } catch (e) {
    return { ok: false, code: 'PIPELINE_TX_ERROR', error: e.message };
  }
}

```



**Nouveau bloc — `markOcrPipeline()` (pipeline fermé → intouchable) :**



```js

/* ── AVANCEMENT (appelé par le serveur APRÈS chaque lot) ──
   Un pipeline fermé (refunding/refunded/completed/abandoned/failed) n'est
   plus modifiable ; le lot d'un autre compte est refusé. */
async function markOcrPipeline(db, uid, pipelineId, opts = {}) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
      const d = snap.data() || {};
      if (d.uid !== uidStr) return { ok: false, code: 'PIPELINE_OWNERSHIP' };
      if (CLOSED_STATUSES.indexOf(d.status) !== -1) return { ok: false, code: 'PIPELINE_CLOSED' };
      const upd = { status: 'processing', updatedAt: new Date() };
      if (opts.failed) upd.partsFailed = (Number(d.partsFailed) || 0) + 1;
      else upd.partsDone = (Number(d.partsDone) || 0) + 1;
      tx.set(ref, upd, { merge: true });
      return { ok: true };
    });
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

```



**Nouveau bloc — `finishOcrPipeline()` (verrou `refunding` atomique, preuve exigée, reprise après panne) :**



```js

/* ── FIN DE PIPELINE (machine à états verrouillée) ──
   outcome 'done'      → completed (depuis reserved/processing).
   outcome 'abandoned' → partsDone > 0 : abandoned (du service a été rendu) ;
                         partsDone === 0 : preuve de débit exigée — journal
                         présent et cohérent → VERROU « refunding »
                         (atomique) puis remboursement sur preuve puis
                         confirmation « refunded » ; journal absent ou
                         illisible → « failed » + anomalie journalisée,
                         AUCUN remboursement (jamais de valeurs nulles).
   Reprise après panne : un « refunding » non confirmé est repris par un
   appel suivant (remboursement idempotent puis confirmation) — ni
   remboursement perdu, ni crédit créé. */
async function finishOcrPipeline(db, uid, pipelineId, outcome) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  if (outcome !== 'done' && outcome !== 'abandoned') return { ok: false, code: 'OUTCOME_INVALID' };
  const ref = pipelineRef(db, pipelineId);
  const uidStr = String(uid);
  const dec = await db.runTransaction(async (tx) => {
    /* lectures AVANT écritures */
    const pSnap = await tx.get(ref);
    if (!pSnap.exists) return { ok: false, code: 'PIPELINE_UNKNOWN' };
    const d = pSnap.data() || {};
    if (d.uid !== uidStr) return { ok: false, code: 'PIPELINE_OWNERSHIP' };
    if (d.status === 'refunded' || d.status === 'completed' || d.status === 'abandoned' || d.status === 'failed') {
      return { ok: true, status: d.status, action: 'none' };
    }
    if (d.status === 'refunding') {
      /* verrou déjà posé (panne entre verrou et confirmation) : reprendre le
         remboursement — refundCredits est idempotent, rien ne peut être payé
         deux fois ni perdu. */
      return { ok: true, status: 'refunding', action: 'refund' };
    }
    if (outcome === 'done') {
      tx.set(ref, { status: 'completed', updatedAt: new Date() }, { merge: true });
      return { ok: true, status: 'completed', action: 'none' };
    }
    /* outcome === 'abandoned' */
    if ((Number(d.partsDone) || 0) > 0) {
      tx.set(ref, { status: 'abandoned', updatedAt: new Date() }, { merge: true });
      return { ok: true, status: 'abandoned', action: 'none' };
    }
    /* aucun lot servi : preuve de débit exigée AVANT tout remboursement */
    const consumeSnap = await tx.get(consumeLedgerRef(db, uidStr, pipelineId));
    const cd = consumeSnap.exists ? (consumeSnap.data() || {}) : null;
    const cost = cd ? Math.floor(Number(cd.cost) || 0) : 0;
    const proofOk = Boolean(cd && cd.type === 'consume' && cost > 0
      && (Math.floor(Number(cd.fromPage) || 0) + Math.floor(Number(cd.fromGlobal) || 0)) === cost);
    if (!proofOk) {
      /* jamais de remboursement sur valeurs nulles ou arbitraires :
         anomalie journalisée, pipeline marqué « failed » */
      tx.set(ref, { status: 'failed', failedReason: 'no_proof_of_debit', updatedAt: new Date() }, { merge: true });
      return { ok: true, status: 'failed', action: 'none', anomaly: 'no_proof_of_debit' };
    }
    /* VERROU atomique : plus aucun lot ne peut être accepté, aucun appel
       concurrent ne peut repartir de « processing » */
    tx.set(ref, { status: 'refunding', refundReqId: 'ocr:' + String(pipelineId), updatedAt: new Date() }, { merge: true });
    return { ok: true, status: 'refunding', action: 'refund' };
  });
  if (!dec.ok || dec.action !== 'refund') {
    if (dec.ok && dec.anomaly) await logOcrAnomaly(db, uidStr, pipelineId, dec.anomaly);
    return dec;
  }
  /* remboursement sur PREUVE : le journal du débit est RELU ici pour
     fournir le montant EXACT et la poche SERVEUR (jamais de plafond
     arbitraire, jamais de valeurs nulles) — refundCredits est idempotent
     même appelé plusieurs fois (concurrents, reprise après panne) */
  const { refundCredits } = require('./_credits');
  let refundRes = null;
  try {
    const proofSnap = await consumeLedgerRef(db, uidStr, pipelineId).get();
    const proof = proofSnap.exists ? (proofSnap.data() || {}) : null;
    if (!proof || proof.type !== 'consume' || !(Math.floor(Number(proof.cost) || 0) > 0)) {
      await logOcrAnomaly(db, uidStr, pipelineId, 'refund_without_proof');
      await ref.update({ status: 'failed', failedReason: 'no_proof_of_debit', updatedAt: new Date() }).catch(() => {});
      return { ok: false, code: 'NO_PROOF_OF_DEBIT', status: 'failed' };
    }
    const proofCost = Math.floor(Number(proof.cost) || 0);
    const proofPage = String(proof.page || 'resume');
    refundRes = await refundCredits(db, uidStr, proofCost, proofPage === 'global' ? null : proofPage, {
      reqId: 'ocr:' + String(pipelineId),
      consumeRefId: 'ocr:' + String(pipelineId),
      reason: 'ocr_pipeline_abandoned'
    });
  } catch (refundErr) {
    /* le verrou « refunding » reste posé : un appel suivant reprendra la
       confirmation — l'anomalie est journalisée */
    await logOcrAnomaly(db, uidStr, pipelineId, 'refund_error:' + refundErr.message);
    return { ok: false, code: 'REFUND_FAILED', status: 'refunding', error: refundErr.message };
  }
  if (refundRes && refundRes.refused) {
    await logOcrAnomaly(db, uidStr, pipelineId, 'refund_refused:' + (refundRes.code || '?'));
    await ref.update({ status: 'failed', failedReason: 'refund_refused:' + (refundRes.code || '?'), updatedAt: new Date() }).catch(() => {});
    return { ok: false, code: refundRes.code || 'REFUND_REFUSED', status: 'failed' };
  }
  /* confirmation finale du verrou */
  await ref.update({ status: 'refunded', refundedAt: new Date(), updatedAt: new Date() }).catch(() => {});
  return { ok: true, status: 'refunded', action: 'refund' };
}

```



**Nouveau bloc — `compensateOcrPipeline()` (atomique, idempotent, preuve exigée) :**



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



**Explication des corrections :**

- **Défaut A (pipeline réservé sans débit)** : `reserveWithDebit()` lit user + pipeline + journal AVANT toute écriture ; le doc pipeline n'est créé QUE si le décrément du solde ET le journal `consume:ocr:<id>` sont posés dans la MÊME transaction (ou en Premium : `billingMode:'premium'`, aucun débit → aucun remboursement possible). Le doc enregistre : `uid`, `pipelineId`, `cost`, `page`, `billingMode`, `billingStatus`, `billedReqId`, `billedFromPage/billedFromGlobal`, `partsExpected/partsDone/partsFailed` (reprise sécurisée).

- **Défaut B (journal absent/illisible)** : `finishOcrPipeline('abandoned')` exige une preuve cohérente (`type === 'consume'`, `cost > 0`, `fromPage + fromGlobal === cost`) AVANT tout remboursement ; sinon statut `failed` + anomalie persistée (`credit_ledger/ocr-anomaly:<id>`), AUCUN remboursement.

- **Défaut C (concurrence abandon/traitement)** : le verrou `refunding` est posé DANS la transaction de décision (plus aucun lot accepté : `markOcrPipeline` refuse tout statut fermé) ; les appels concurrents voient `refunding` et reprennent le remboursement idempotent (reqId `ocr:<id>`) — jamais deux remboursements ; la confirmation `refunded` suit le remboursement effectif ; une panne entre verrou et remboursement est reprise par un appel suivant (ni remboursement perdu, ni crédit créé — vérifié par O10/O11).

- **Défaut D (compensation)** : éligibilité (uid + statut `completed` + jamais compensée) vérifiée en transaction, verrou `compensated` posé DANS la transaction avec re-lecture ; preuve de débit exigée dans la même transaction ; le remboursement réel utilise le reqId idempotent `ocr-comp:<id>` prouvé sur `consume:ocr:<id>` — des appels concurrents ne peuvent payer qu'une fois ; un crash entre remboursement et verrou est réparable (`alreadyRefunded` → verrou).



### B.3 `api/arv.js` — handler kit `kit=1` (ordre des opérations)



**Ancien bloc exact :**



```js

/* ✅ mission 6 (C3/C4) — GESTION SERVEUR DES PIPELINES OCR : le client
       fournit un identifiant ; le SERVEUR seul crée la réservation (uid
       propriétaire vérifié), avance les statuts et décide des remboursements.
       Un PDF de N pages = N lots qui partagent le MÊME pipelineId et le MÊME
       débit (reqId « ocr:{id} » idempotent) — une seule facturation par
       demande, même en plusieurs lots techniques. Le champ client
       « pipelineOcrBilled » n'existe plus côté serveur : l'état réel du
       pipeline est la seule preuve. */
    const ocrPipelines = require('./_ocr_pipeline');
    const kitPipelineId = String((request.body && request.body.pipelineId) || '');
    const useOcrPipeline = ocrPipelines.isValidPipelineId(kitPipelineId);

    /* Signal de fin de pipeline (aucun coût, aucune IA) : la décision de
       statut et de remboursement reste SERVEUR — l'état RÉEL du pipeline
       (lots servis/échoués constatés à chaque appel) conditionne tout. */
    if (kitTask === 'ocr-state') {
      if (!useOcrPipeline) return jsonError(response, 400, 'Identifiant de pipeline invalide.', 'PIPELINE_INVALID');
      const outcome = String((request.body && request.body.outcome) || '') === 'done' ? 'done' : 'abandoned';
      const fin = await ocrPipelines.finishOcrPipeline(
        getAdminServices().db, kitUser.uid, kitPipelineId, outcome,
        kitPage === 'chat' ? COSTS.chat : COSTS.resume, kitPage
      );
      if (!fin.ok) return jsonError(response, 409, 'Pipeline OCR non traitable.', fin.code || 'PIPELINE_ERROR');
      return response.status(200).json({ ok: true, task: 'ocr-state', pipeline: kitPipelineId, status: fin.status });
    }

    let kitCredit;
    try {
      if (useOcrPipeline) {
        /* Réservation serveur (uid propriétaire) : un pipeline fermé
           (refunded/abandoned) ou appartenant à un autre compte → 409. */
        const reserve = await ocrPipelines.reserveOcrPipeline(getAdminServices().db, kitUser.uid, kitPipelineId, (request.body && request.body.partsExpected) || 1);
        if (!reserve.ok) {
          return jsonError(response, 409, 'Pipeline OCR non réutilisable — relance une nouvelle extraction.', reserve.code || 'PIPELINE_ERROR');
        }
      }
      kitCredit = await consumeCredits(
        getAdminServices().db,
        kitUser.uid,
        kitPage === 'chat' ? COSTS.chat : COSTS.resume,
        kitPage,
        useOcrPipeline
          ? { reqId: 'ocr:' + kitPipelineId, reason: 'ocr_pipeline' }
          : { reqId: 'kit:' + kitUser.uid.slice(0, 8) + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), reason: 'kit_' + kitPage }
      );
    } catch (creditError) {
      console.error('ARV kit credits error:', creditError.message);
      return jsonError(response, 503, 'Vérification des crédits temporairement indisponible.');
    }

```



**Nouveau bloc complet :**



```js

/* ✅ MISSION SÉCURITÉ FINANCIÈRE — PIPELINE OCR : l'identifiant est
       fourni par le client MAIS la réservation et le DÉBIT sont UNE SEULE
       transaction serveur (reserveWithDebit) : un pipeline facturable
       n'existe QUE si le débit est confirmé dans la même transaction (ou en
       Premium, sans débit ni remboursement possible). Ordre correct :
       authentification (faite plus haut) → validation de l'identifiant →
       propriété/ouverture du pipeline → Premium/solde → débit + réservation
       atomiques → IA → traçage du lot réel → remboursement selon le ledger
       serveur uniquement. Aucun indicateur du navigateur n'est cru
       (« pipelineOcrBilled » n'existe pas côté serveur). Un PDF de N pages =
       N lots partageant le MÊME pipelineId et le MÊME débit (journal
       « consume:ocr:{id} », déjà présent → replay sans nouveau décrément). */
    const ocrPipelines = require('./_ocr_pipeline');
    const kitPipelineId = String((request.body && request.body.pipelineId) || '');
    const useOcrPipeline = ocrPipelines.isValidPipelineId(kitPipelineId);

    /* Signal de fin de pipeline (aucun coût, aucune IA) : la machine à états
       du SERVEUR décide — statut réel du pipeline et preuve de débit au
       journal, jamais l'indicateur du navigateur. */
    if (kitTask === 'ocr-state') {
      if (!useOcrPipeline) return jsonError(response, 400, 'Identifiant de pipeline invalide.', 'PIPELINE_INVALID');
      const outcome = String((request.body && request.body.outcome) || '') === 'done' ? 'done' : 'abandoned';
      const fin = await ocrPipelines.finishOcrPipeline(getAdminServices().db, kitUser.uid, kitPipelineId, outcome);
      if (!fin.ok) return jsonError(response, 409, 'Pipeline OCR non traitable.', fin.code || 'PIPELINE_ERROR');
      return response.status(200).json({ ok: true, task: 'ocr-state', pipeline: kitPipelineId, status: fin.status });
    }

    let kitCredit;
    try {
      if (useOcrPipeline) {
        /* ✅ débit + réservation atomiques : NO_CREDITS → AUCUN pipeline
           facturable créé (429) ; propriété d'un autre compte ou pipeline
           fermé → 409. Le doc pipeline enregistre uid, identifiant, coût,
           page, mode de facturation, statut du débit et les informations de
           reprise (billedReqId, fromPage/fromGlobal). */
        const reserved = await ocrPipelines.reserveWithDebit(
          getAdminServices().db,
          kitUser.uid,
          kitPipelineId,
          {
            cost: kitPage === 'chat' ? COSTS.chat : COSTS.resume,
            page: kitPage,
            partsExpected: (request.body && request.body.partsExpected) || 1
          }
        );
        if (!reserved.ok) {
          if (reserved.code === 'NO_CREDITS') {
            return response.status(429).json({
              success: false,
              error: 'Plus de requêtes Chat ARV. Recharge tes crédits ⚡ dans la Marketplace ou passe Premium.',
              code: 'ARV_LIMIT_REACHED',
              creditsRemaining: reserved.remaining || 0
            });
          }
          return jsonError(response, 409, 'Pipeline OCR non réutilisable — relance une nouvelle extraction.', reserved.code || 'PIPELINE_ERROR');
        }
        kitCredit = {
          allowed: true,
          mode: reserved.billing.mode === 'premium' ? 'premium' : 'credits',
          reqId: reserved.billing.reqId,
          fromPage: reserved.billing.fromPage,
          fromGlobal: reserved.billing.fromGlobal,
          remaining: null,
          pipeline: kitPipelineId,
          billingMode: reserved.billing.mode
        };
      } else {
        kitCredit = await consumeCredits(
          getAdminServices().db,
          kitUser.uid,
          kitPage === 'chat' ? COSTS.chat : COSTS.resume,
          kitPage,
          { reqId: 'kit:' + kitUser.uid.slice(0, 8) + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), reason: 'kit_' + kitPage }
        );
      }
    } catch (creditError) {
      console.error('ARV kit credits error:', creditError.message);
      return jsonError(response, 503, 'Vérification des crédits temporairement indisponible.');
    }

```



**Explication :** l'ordre « réserver puis débiter » laissait un pipeline `reserved` sans débit en cas de refus de crédits. Désormais : authentification (déjà faite plus haut) → validation de l'identifiant → propriété/ouverture du pipeline → Premium/solde → débit+journal+réservation atomiques → lancement IA → traçage du lot réel (`markOcrPipeline`) → remboursement uniquement selon le ledger serveur. `NO_CREDITS` renvoie 429 SANS créer de pipeline. Le remboursement d'échec de lot (`kitRefund` existant) n'est PAS déclenché en mode pipeline (le débit est partagé par tous les lots) : le traçage `markOcrPipeline` sert la machine à états ; le chemin historique (sans pipelineId) conserve son remboursement par appel inchangé. La route `ocr-state` (sans coût) délègue à `finishOcrPipeline` — le coût et la page ne viennent plus des arguments de l'appelant mais du journal.



### B.4 `auth-guard.js` — `onStale()` gardé par l'identité confirmée



**Ancien bloc exact :**



```js

maxTimer = setTimeout(() => {
    if (resolved) return;
    if (auth.currentUser) { finish(auth.currentUser); return; }

    // ✅ v8.42 — session + données en cache : JAMAIS de redirection sèche ni
    // d'écran figé. On débloque les rendus (onStale → la page affiche son
    // contenu en cache) et on continue d'essayer en tâche de fond : le
    // réseau peut revenir à tout moment et la session s'installera.
    const hasSession = localStorage.getItem("arvexa_session");
    const hasUserData = localStorage.getItem("arvexa_user_data");
    if (hasSession && hasUserData) {
      if (typeof onStale === "function") { try { onStale(); } catch (e) {} }

```



**Nouveau bloc complet :**



```js

maxTimer = setTimeout(() => {
    if (resolved) return;
    if (auth.currentUser) { finish(auth.currentUser); return; }

    /* ✅ mission — LA SESSION EN CACHE NE PROUVE PAS L'IDENTITÉ : onStale()
       ne peut débloquer un rendu avec des données personnelles que si
       Firebase a confirmé un UID pour CE chargement (ArvexaUserStore.uid(),
       établi par confirmUid depuis un événement onAuthStateChanged réel).
       Sans confirmation : AUCUN déblocage de données du compte — le sondage
       continue en tâche de fond (un utilisateur réellement connecté sera
       confirmé puis peint ; une session réellement morte finit par
       finish(null) via le flux normal — jamais d'écran figé, jamais de
       données personnelles non confirmées). */
    const confirmedUid = (() => {
      try {
        if (window.ArvexaUserStore && typeof window.ArvexaUserStore.uid === "function") return window.ArvexaUserStore.uid();
      } catch (eConfirm) {}
      return null;
    })();
    const hasSession = localStorage.getItem("arvexa_session");
    const hasUserData = localStorage.getItem("arvexa_user_data");
    if (hasSession && hasUserData) {
      if (confirmedUid && typeof onStale === "function") { try { onStale(); } catch (e) {} }
      repollTimer = setInterval(() => {
        if (resolved) { clearInterval(repollTimer); repollTimer = null; return; }
        if (auth.currentUser) {
          clearInterval(repollTimer); repollTimer = null;
          finish(auth.currentUser);
        }
      }, 1500);
      if (repollTimer && typeof repollTimer.unref === 'function') repollTimer.unref();
      setTimeout(() => { if (repollTimer) { clearInterval(repollTimer); repollTimer = null; } }, 60000);
      return;
    }
    finish(null);
  }, 5000);

```



**Explication :** la présence de `arvexa_session`/`arvexa_user_data` ne prouve PAS l'identité : `onStale()` n'est appelé que si `ArvexaUserStore.uid()` est non-null (UID confirmé par Firebase pour CE chargement via `confirmUid`). Le sondage `repollTimer` continue dans tous les cas (expérience propre, jamais d'écran figé) : un utilisateur réellement connecté sera confirmé puis peint ; une session morte finit par `finish(null)` via le flux normal (grâce → extra-grâce → redirection auth-choice) — pas de redirection inutile, pas de données non confirmées. Hors-ligne : `onAuthStateChanged` émet l'utilisateur persisté → confirmation → caches servis.



**Pages vérifiées pour P1 :** `onStale` n'est câblé que dans `arv-progress.html` (gardé côté auth-guard) ; les autres pages (`arv.html`, `exam.html`, `marketplace.html`, `planificateur.html`, `progression.html`, `whatsapp.html`) utilisent `auth-guard.js` sans `onStale` personnalisé — elles bénéficient du même garde ; `index.html` ne débloque qu'à la confirmation (événement `arvexa-auth-confirmed`, mission 6) ; `flashcards.html`/`flashcards-deck.html` confirment avant toute lecture (`confirmUid`). Les lectures `ArvexaUserStore.get()` servent `null` tant que l'identité n'est pas confirmée (module v1.2) et les réponses tardives de A ne peuvent pas écrire chez B (gardes `isCurrentSession`, testés dynamiquement).



### B.5 `api/planner.js` — débit journalisé + remboursement sur preuve



**Ancien blocs exacts :**



```js

        const creditResult = await consumeCredits(db, uid, COSTS.planner);

```



```js

          await refundCredits(db, uid, COSTS.planner);

```



**Nouveaux blocs :**



```js

/* ✅ mission sécurité financière — le débit est journalisé sous un
           reqId : le remboursement d'échec devra PROUVER ce débit. */
        const creditResult = await consumeCredits(db, uid, COSTS.planner, null,
          { reqId: 'planner:' + uid.slice(0, 8) + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), reason: 'planner_generation' });
        if (!creditResult.allowed) {

```



```js

/* ✅ mission sécurité financière — remboursement SUR PREUVE : le
             journal consume:<reqId> posé au débit ci-dessus (poches servies
             par le journal, jamais par les montants de l'appelant). */
          await refundCredits(db, uid, COSTS.planner, null, {
            reqId: creditResult.reqId,
            reason: 'planner_failed'
          });

```



**Explication :** le débit sans reqId ne créait aucun journal → le remboursement d'échec ne pouvait être prouvé par le nouveau `refundCredits()`. Désormais journalisé (`reqId` unique) et remboursé SUR PREUVE (poches issues du journal).



### B.6 `api/progress.js` — signatures `compensateOcrPipeline()`



Les deux appels (`quickAddSection` et `completeSection`) passaient `COSTS.resume, 'resume'` : la nouvelle fonction lit le coût et la poche depuis le journal serveur (preuve) — signature réduite à `(db, uid, pipelineId)`. Les drapeaux client (`pipelineOcrBilled`, `source`, `s.ocrBilled`) restent inutilisés pour la facturation.



### B.7 `firestore.rules` — `ocr_pipelines` réservé au serveur



**Règle ajoutée (aucune n'existait) :**



```rules

    match /ocr_pipelines/{pipelineId} {

      allow read, write: if false;

    }

```



**Explication :** un client ne peut ni créer, ni modifier, ni lire un pipeline — ni le statut, ni la facturation, ni le remboursement ne sont influençables depuis le navigateur ; seul l'Admin SDK des fonctions passe. Le journal `users/{uid}/credit_ledger` reste couvert par `match /users/{userId}` (propriétaire uniquement).



### B.8 Appelants contrôlés sans modification nécessaire (contrôle des régressions)



- `api/arv.js` flash/chat refunds : reqId = celui du consume journalisé (preuve valide).

- `api/exam.js` `refundExamCredit` : reqId = `reservation.creditInfo.reqId` (du consume) ; garde anti-double `creditMode = false` conservée.

- `api/progress.js` `releaseSectionEntitlements` et échec de sauvegarde : reqId = `quota.creditReqId` (posé par le consume).

- Achats/rechargements SasPay (`verifier-paiement.mjs`, `saspay-webhook.mjs`, `recharger-code.mjs`) : NON modifiés — ils créditent via `addCredits` (pas de remboursement), logique métier intacte.

- Imports/exports vérifiés : `_ocr_pipeline` exporte `reserveWithDebit, markOcrPipeline, finishOcrPipeline, compensateOcrPipeline, getOcrPipeline, isValidPipelineId` — tous les appelants (kit, progress, tests) adaptés ; les erreurs financières remontent avec des codes (`PIPELINE_*`, `NO_PROOF_OF_DEBIT`, `REFUND_FAILED`…) sans catch vide (anomalies journalisées).



---



## C. TESTS



**Commandes réellement exécutées :**



| Suite | Commande | Résultat |

| --- | --- | --- |

| Sécurité financière + OCR (fonctions et transactions RÉELLES sur Firestore Emulator) | `npm run test:security:emulator` | **exit 0 — 26 ✅ / 0 échec** |

| Régression complète unitaire (5 suites : 74 + 27 + 37 + 74 + 104) | `npm test` | **exit 0 — 316 ✅** |

| Émulateur mission (crédits + pipelines + épreuves + régularité + isolation) | `npm run test:mission:emulator` | **exit 0 — 34 ✅ / 0 échec** |

| Routes de production réelles (handlers arv/exam/progress) | `npm run test:production:emulator` | **exit 0 — 12 ✅ / 0 échec** |



**Nouvelle suite** : `tests/integration-security/finances.emulator.test.js` + `run-security.js` (`npm run test:security:emulator`, ports dédiés 8085/4404, credentials factices en mémoire). Elle exécute les FONCTIONS et TRANSACTIONS réelles contre l'émulateur (pas de simple lecture de code source) :



- **Financiers (10)** : débit normal ; remboursement valide par poches ; sans journal → refus ; reqId inconnu → refus ; montant > débit → refus ; double remboursement → un seul ; deux remboursements simultanés (Promise.all) → un seul effectif (flash 3 → 5, jamais 7) ; journal incohérent (1+2 ≠ 2) → refus sans solde modifié ; profil supprimé (échec de vérification) → refus sans autorisation gratuite ; Premium → aucun débit et tout remboursement refusé.

- **OCR (13)** : pipeline créé avec débit valide (tx unique, doc complet) ; utilisateur sans crédit → NO_CREDITS et AUCUN pipeline créé ; abandon avant tout lot servi → remboursé ; abandon sans débit (premium) → failed + anomalie, aucun remboursement ; lot réussi → aucun remboursement automatique ; lot échoué → partsFailed serveur ; pipeline fermé → lot et réutilisation refusés ; pipeline d'un autre UID → refus partout ; deux abandons simultanés → un seul remboursement ; panne après verrouillage → reprise sûre (refunded) ; panne après remboursement → aucune double restitution ; pipeline premium → aucun remboursement ; compensation répétée → une seule.

- **Isolation (7)** : exécutées par la suite mission Node (module client + fake storages, réellement exécutées) : A connecté puis déconnecté → B ne voit rien de A ; réponse tardive de A refusée (gardes `isCurrentSession`, test dynamique) ; Firebase lent → rien d'affiché (test C1 : ancien UID + session présents, identité non confirmée → aucun cache servi) ; retour de A → ses données uniquement. **Test navigateur réel : NON exécuté** (pas de navigateur dans l'environnement — déclaré honnêtement).



**Tests échoués puis corrigés pendant le développement** (transparence) : `PIPELINE_TX_ERROR` (fake sans `tx.update` → adoption de `set(merge)`, équivalent Firestore), assertions statiques alignées aux nouvelles signatures (`reserveWithDebit`, `PIPELINE_OWNERSHIP`, `compensateOcrPipeline(db, uid, pid)`), deux scénarios de test mal calibrés (F10 : `set` écrasait les poches du compte premium ; O11 : simulation de panne sans restitution du solde — corrigée pour refléter un vrai crash post-remboursement). Aucun échec n'a été résolu en affaiblissant une vérification.



---



## D. VÉRIFICATION FINANCIÈRE (démonstrations par tests réels)



| Impossibilité | Preuve (test émulateur réel) |

| --- | --- |

| Rembourser sans débit | F3 : refund avec reqId sans journal → `NO_PROOF_OF_DEBIT`, soldes intacts ; O12 : pipeline premium (aucun débit) → `failed` + anomalie, aucun remboursement |

| Rembourser deux fois | F6 (séquentiel, `alreadyRefunded`) + F7 (simultané, un seul effectif) + O9 (deux abandons simultanés, un seul journal refund, total +1 une fois) |

| Rembourser plus que le débit | F5 : débité 2, demandé 5 → `AMOUNT_EXCEEDS_DEBIT`, solde intact ; journal incohérent → `INCONSISTENT_PROOF` (F8) |

| Rembourser dans une mauvaise poche | Contrôle `WRONG_POCKET` (poche demandée ≠ poche du journal) ; poches issues du journal serveur (F2 : scission page+global restaurée à l'identique) |

| Créer des crédits par abandon OCR | O5 : lot servi → `abandoned` sans remboursement ; O3 : remboursement = EXACTEMENT le débit prouvé du journal ; O4 : sans débit → `failed` |

| Contourner avec deux requêtes simultanées | F7 + O9 : transactions Firestore sérialisées + reqId idempotent → un seul effet financier |

| Créer un pipeline facturable sans débit | O2 : `NO_CREDITS` → aucun doc pipeline ; O1 : doc pipeline + journal écrits dans la MÊME transaction |



---



## E. ÉTAT GIT



- Branche utilisée : `fix/five-issues-isolation-credits` (aucune réinitialisation, aucun merge).

- Fichiers modifiés : `api/_credits.js`, `api/_ocr_pipeline.js` (réécrit), `api/arv.js`, `api/planner.js`, `api/progress.js`, `auth-guard.js`, `firestore.rules`, `tests/integration-security/` (NOUVEAU : orchestrateur + suite 26 checks + config émulateur), `tests/integration-mission/credits.emulator.test.js`, `tests/integration-production/routes.emulator.test.js`, `tests/credits.test.js`, `tests/five-issues.test.js`, `tests/v10-20-audit.test.js`, `tests/instant-sections-counter.test.js`, `package.json` (script `test:security:emulator`), `RAPPORT_CORRECTION_SECURITE_FINANCIERE.md` (NOUVEAU).

- `main` : NON modifié (reste sur `078e041` — logo/SW préservés).

- Aucun déploiement effectué. Aucun secret exposé (credentials de test générés en mémoire, jetons `TESTTOKEN` factices).

- Arrêt ici : en attente de la validation du propriétaire du projet (pas de fusion, pas de déploiement).