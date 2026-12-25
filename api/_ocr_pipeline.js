/*! api/_ocr_pipeline.js — MISSION SÉCURITÉ FINANCIÈRE — GESTION SERVEUR DES PIPELINES OCR
================================================================
Machine à états (toutes les transitions validées dans des transactions
Firestore) :

    reserved ──(mark lot)──► processing ──(finish done)──► completed
       │                          │
       │                          ├──(abandon, partsDone>0)──► abandoned
       │                          │
       └──(abandon, partsDone=0)──┴──(verrou)──► refunding ──► refunded
                            │
                            └──(journal de débit absent)──► failed

RÈGLES :
  · La réservation et le DÉBIT sont UNE seule transaction
    (reserveWithDebit) : un pipeline facturable n'existe que si le débit a
    été confirmé (ou en mode Premium, sans débit ni remboursement).
  · Toutes les lectures Firestore sont faites AVANT les écritures.
  · Un pipeline fermé (refunding/refunded/completed/abandoned/failed) n'est
    plus modifiable par markOcrPipeline() et n'accepte plus de lot.
  · Le remboursement passe TOUJOURS par refundCredits() sur preuve du
    journal « consume:ocr:<id> » — jamais de valeurs nulles ou arbitraires.
  · Reprise après panne : un verrou « refunding » posé mais non confirmé est
    repris par un appel suivant (refund idempotent) — ni remboursement
    perdu, ni crédit créé.
  · La compensation (complétion de section) est atomique et idempotente :
    verrou « compensated » posé en transaction avec re-lecture, remboursement
    réel protégé par le reqId idempotent « ocr-comp:<id> » prouvé sur
    « consume:ocr:<id> ».
  · ✅ mission audit — toute preuve financière (journal consume/refund, coût,
    montant, poches, page) est validée STRICTEMENT via validDebitJournal /
    entiers finis conformes au schéma : jamais de conversion silencieuse
    (décimal/négatif/non fini), jamais de page inconnue traitée comme globale
    à la réservation, jamais de journal financier écrasé.
================================================================ */
'use strict';

const { PAGES, MAX_COST } = require('./_credits');

const PIPELINE_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const CLOSED_STATUSES = ['refunding', 'refunded', 'completed', 'abandoned', 'failed'];

function isValidPipelineId(p) {
  return PIPELINE_ID_RE.test(String(p || ''));
}

/* ✅ mission audit — NOMBRE STRICT : entier fini ≥ 0 exigé pour toute donnée
   financière (décimal, négatif, non numérique, non fini ou manquant →
   invalide ; jamais de troncature ou de conversion silencieuse). */
function isStrictNonNegInt(v) {
  return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= 0;
}

/* ✅ mission audit — PREUVE DE DÉBIT VALIDE : journal « consume » STRICTEMENT
   conforme au schéma — coût entier fini > 0 ≤ MAX_COST, poches entières
   finies ≥ 0, somme EXACTE = coût, page cohérente avec la répartition
   (réserve globale ou page héritée inconnue → poche page nécessairement
   nulle, compatibilité données anciennes ; page dédiée → reliquat global
   autorisé). Une donnée malformée ne passe JAMAIS pour une preuve valide. */
function validDebitJournal(cd) {
  if (!cd || cd.type !== 'consume') return false;
  if (!isStrictNonNegInt(cd.cost) || cd.cost <= 0 || cd.cost > MAX_COST) return false;
  if (!isStrictNonNegInt(cd.fromPage) || !isStrictNonNegInt(cd.fromGlobal)) return false;
  if (cd.fromPage + cd.fromGlobal !== cd.cost) return false;
  const page = String(cd.page || 'global');
  if (page === 'global' || !PAGES.has(page)) return cd.fromPage === 0;
  return true;
}

/* ✅ mission FINALE — PREUVE DE REMBOURSEMENT VALIDE : journal « refund »
   STRICTEMENT conforme au débit prouvé (cd) — type exactement « refund »,
   preuve liée au journal « consume:<id » attendu, montant ÉGAL au coût du
   débit, répartition des poches IDENTIQUE (entiers finis stricts). Un objet
   non vide ne prouve JAMAIS qu'un remboursement a eu lieu ; un journal
   absent, malformé ou incohérent n'est pas une confirmation financière. */
function validRefundJournalAgainstProof(rd, cd, consumeReqId) {
  if (!rd || !cd || !validDebitJournal(cd)) return false;
  if (rd.type !== 'refund') return false;
  if (String(rd.proof || '') !== 'consume:' + consumeReqId) return false;
  if (!isStrictNonNegInt(rd.amount) || rd.amount !== cd.cost) return false;
  if (!isStrictNonNegInt(rd.fromPage) || !isStrictNonNegInt(rd.fromGlobal)) return false;
  if (rd.fromPage !== cd.fromPage || rd.fromGlobal !== cd.fromGlobal) return false;
  return true;
}

function pipelineRef(db, pipelineId) {
  return db.collection('ocr_pipelines').doc(String(pipelineId));
}

function consumeLedgerRef(db, uid, pipelineId) {
  return db.collection('users').doc(String(uid)).collection('credit_ledger').doc('consume:ocr:' + String(pipelineId));
}

/* Journalise une anomalie financière (jamais silencieuse). */
async function logOcrAnomaly(db, uid, pipelineId, reason) {
  try {
    await db.collection('users').doc(String(uid)).collection('credit_ledger')
      .doc('ocr-anomaly:' + String(pipelineId)).set({
        type: 'ocr_anomaly', pipeline: String(pipelineId), reason: String(reason || ''), at: new Date()
      });
  } catch (e) { /* traçabilité best-effort : l'exception ne doit pas masquer la décision financière */ }
}

/* ── RÉSERVATION + DÉBIT (une seule transaction) ─────────────────────────
   Le pipeline facturable n'est CRÉÉ que si le débit est confirmé dans la
   même transaction (ou en Premium, où rien n'est débité). Reprise d'un
   pipeline existant : uid vérifié, statut ouvert, débit déjà présent
   (alreadyBilled) → aucun nouveau décrément. */
async function reserveWithDebit(db, uid, pipelineId, opts = {}) {
  if (!isValidPipelineId(pipelineId)) return { ok: false, code: 'PIPELINE_INVALID' };
  /* ✅ mission audit — VALIDATION STRICTE avant toute opération financière :
     coût = entier fini strictement positif ≤ MAX_COST (nul, négatif, décimal,
     non numérique, non fini → COST_INVALID, aucune conversion silencieuse) ;
     page = réserve dédiée (PAGES) ou réserve globale héritée — toute page
     inconnue est REFUSÉE (PAGE_UNKNOWN) au lieu d'être traitée
     silencieusement comme une réserve globale. */
  const cost = opts.cost;
  if (!isStrictNonNegInt(cost) || cost <= 0 || cost > MAX_COST) return { ok: false, code: 'COST_INVALID' };
  /* ✅ mission FINALE — VALIDATION STRICTE DE LA PAGE :
     · propriété « page » ABSENTE → défaut documenté « resume » ;
     · présente et valide ('resume'|'chat'|'exam'|'flash', ou 'global' —
       réserve globale héritée, autorisée par le contrat documenté de cette
       fonction) → acceptée ;
     · null explicite, chaîne vide, nombre, objet ou page inconnue →
       PAGE_UNKNOWN : REFUS avant toute transaction — aucun débit, aucun
       pipeline, aucun journal créé ; JAMAIS de conversion silencieuse en
       « resume » ni en global. Appelant réel vérifié (api/arv.js) : passe
       toujours 'chat' ou 'resume' → non affecté. */
  let page;
  if (opts.page === undefined) {
    page = 'resume';
  } else if (typeof opts.page === 'string' && (opts.page === 'global' || PAGES.has(opts.page))) {
    page = opts.page;
  } else {
    return { ok: false, code: 'PAGE_UNKNOWN' };
  }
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
      /* ✅ mission audit — lien pipeline↔débit : le doc pipeline doit pointer
         sur le journal « consume:ocr:<id> » de CE pipeline (billedReqId
         présent et différent → refus ; absent = pipeline ancien →
         compatibilité conservée). */
      if (existing && existing.billedReqId && existing.billedReqId !== consumeReqId) {
        return { ok: false, code: 'DEBIT_LINK_MISMATCH' };
      }
      /* débit déjà journalisé pour ce pipeline (reprise / replay) */
      const cd = consumeSnap.exists ? (consumeSnap.data() || {}) : null;
      /* ✅ mission audit — cohérence STRICTE du journal lors d'une reprise :
         preuve valide (validDebitJournal : entiers finis, somme exacte, page
         cohérente) ET identique à la demande (même coût, même page). */
      const alreadyBilled = Boolean(validDebitJournal(cd)
        && cd.cost === cost
        && String(cd.page || 'global') === page);
      if (cd && !alreadyBilled) {
        /* un journal de débit EXISTE pour ce pipeline mais ne correspond pas
           à la demande (coût ou page différents) ou est malformé → REFUS : un
           journal financier n'est JAMAIS écrasé (le premier débit resterait
           sans preuve → argent perdu sans remboursement possible). */
        return { ok: false, code: 'DEBIT_PROOF_MISMATCH' };
      }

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
    /* ✅ mission audit — preuve STRICTE avant le verrou : validDebitJournal
       (entiers finis, coût > 0, somme exacte des poches, page cohérente) ;
       journal malformé → « failed » + anomalie, jamais de remboursement sur
       une preuve incomplète. */
    const proofOk = validDebitJournal(cd);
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
  let proof = null;      /* preuve de débit relue — utilisée aussi par la confirmation stricte */
  let proofCost = 0;     /* coût prouvé — portée étendue (mission FINALE : comparé au montant remboursé) */
  try {
    const proofSnap = await consumeLedgerRef(db, uidStr, pipelineId).get();
    proof = proofSnap.exists ? (proofSnap.data() || {}) : null;
    /* ✅ mission audit — preuve RELUE et STRICTE avant tout remboursement
       (validDebitJournal : coût, poches, somme exacte, page) — jamais sur
       une preuve incomplète. */
    if (!proof || !validDebitJournal(proof)) {
      await logOcrAnomaly(db, uidStr, pipelineId, 'refund_without_proof');
      await ref.update({ status: 'failed', failedReason: 'no_proof_of_debit', updatedAt: new Date() }).catch(() => {});
      return { ok: false, code: 'NO_PROOF_OF_DEBIT', status: 'failed' };
    }
    proofCost = proof.cost;
    const proofPage = String(proof.page || 'global');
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
  /* ✅ mission FINALE — CONFIRMATION FINANCIÈRE STRICTE avant l'état
     « refunded » (un objet non vide ne prouve PAS un remboursement) :
     · Cas 1 (nouveau remboursement) : résultat non refusé ET montant
       effectivement remboursé ÉGAL à proofCost ET journal
       « refund:ocr:<id » relu puis validé contre la preuve de débit
       (type, proof, amount, poches identiques) ;
     · Cas 2 (remboursement déjà effectué) : alreadyRefunded === true ET
       journal refund EXISTANT et cohérent avec le débit initial.
     Refusés : null, undefined, {}, montant absent/incorrect, résultat
     refusé, journal absent ou incohérent → l'état « refunded » n'est JAMAIS
     posé : anomalie journalisée et verrou « refunding » PRÉSERVÉ (reprise
     sûre par un appel suivant) ; seul un refus explicite et déterministe de
     refundCredits (code stable) conduit à « failed » comme auparavant. Les
     états récupérables, les verrous et la reprise après panne sont
     préservés. */
  const consumeReqIdFin = 'ocr:' + String(pipelineId);
  const refundReqIdFin = 'refund:' + consumeReqIdFin;
  let refundProofOk = false;
  try {
    const rjSnap = await db.collection('users').doc(uidStr).collection('credit_ledger').doc(refundReqIdFin).get();
    const rd = (rjSnap && rjSnap.exists) ? (rjSnap.data() || {}) : null;
    refundProofOk = Boolean(rd && validRefundJournalAgainstProof(rd, proof, consumeReqIdFin));
  } catch (rjErr) { refundProofOk = false; }
  if (!refundRes) {
    /* résultat MANQUANT : jamais de confirmation « refunded » sans preuve ;
       verrou conservé → reprise possible. */
    await logOcrAnomaly(db, uidStr, pipelineId, 'refund_result_missing');
    return { ok: false, code: 'REFUND_RESULT_MISSING', status: 'refunding' };
  }
  if (refundRes.refused && !refundRes.alreadyRefunded) {
    /* refus DÉTERMINISTE de refundCredits (même preuve → même refus) :
       « failed » + anomalie, aucun solde modifié. */
    await logOcrAnomaly(db, uidStr, pipelineId, 'refund_refused:' + ((refundRes && refundRes.code) || 'no_result'));
    await ref.update({ status: 'failed', failedReason: 'refund_refused:' + ((refundRes && refundRes.code) || 'no_result'), updatedAt: new Date() }).catch(() => {});
    return { ok: false, code: (refundRes && refundRes.code) || 'REFUND_FAILED', status: 'failed' };
  }
  const amountOk = refundRes.alreadyRefunded
    ? true /* Cas 2 : le montant est prouvé par le JOURNAL, validé ci-dessous */
    : (isStrictNonNegInt(refundRes.refunded) && refundRes.refunded === proofCost);
  if (amountOk && refundProofOk) {
    /* confirmation finale du verrou — preuve financière complète */
    await ref.update({ status: 'refunded', refundedAt: new Date(), updatedAt: new Date() }).catch(() => {});
    return { ok: true, status: 'refunded', action: 'refund' };
  }
  /* résultat insuffisant (montant absent/incorrect, journal absent ou
     incohérent) : JAMAIS d'état « refunded » — anomalie + verrou « refunding »
     préservé pour reprise. */
  const codeIns = refundRes.alreadyRefunded || amountOk ? 'REFUND_PROOF_INVALID' : 'REFUND_AMOUNT_MISMATCH';
  await logOcrAnomaly(db, uidStr, pipelineId, 'refund_confirmation_insufficient:' + codeIns);
  return { ok: false, code: codeIns, status: 'refunding' };
}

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
      /* ✅ mission audit — debitValid INTÉGRAL : journal « consume »
         strictement conforme (validDebitJournal : entiers finis, coût > 0,
         somme EXACTE des poches, page cohérente avec la répartition) —
         aucune donnée malformée ne devient une preuve financière. */
      const debitValid = validDebitJournal(cd);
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
             original (type, proof, amount, fromPage/fromGlobal — entiers
             finis STRICTS : décimal, négatif, non fini ou manquant →
             incohérent ; somme exacte ; preuve liée au débit original). */
          const origCost0 = (cd && isStrictNonNegInt(cd.cost)) ? cd.cost : -1;
          const fp0 = (cd && isStrictNonNegInt(cd.fromPage)) ? cd.fromPage : -1;
          const fg0 = (cd && isStrictNonNegInt(cd.fromGlobal)) ? cd.fromGlobal : -1;
          const coherent = rd.type === 'refund'
            && String(rd.proof || '') === 'consume:' + consumeReqId
            && origCost0 > 0
            && isStrictNonNegInt(rd.amount) && rd.amount === origCost0
            && isStrictNonNegInt(rd.fromPage) && rd.fromPage === fp0
            && isStrictNonNegInt(rd.fromGlobal) && rd.fromGlobal === fg0;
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
        cost: cd.cost, /* ✅ mission audit — entier strict validé par debitValid */
        page: String(cd.page || 'global'),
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
  if (!r) {
    /* ✅ mission audit — résultat de remboursement MANQUANT : jamais de
       confirmation « compensated » sans preuve ; état « failed »
       récupérable, anomalie journalisée. */
    await markCompensationFailed(db, ref, 'refund_result_missing');
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refund_error:refund_result_missing');
    return { ok: false, code: 'COMPENSATION_REFUND_ERROR', error: 'refund_result_missing' };
  }
  if (r.refused && !r.alreadyRefunded) {
    await markCompensationFailed(db, ref, 'refund_refused:' + (r.code || '?'));
    await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refused:' + (r.code || '?'));
    return { ok: false, code: r.code || 'COMPENSATION_REFUSED' };
  }
  /* ✅ mission FINALE — CONFIRMATION FINANCIÈRE STRICTE avant l'état
     « compensated » (un objet non vide ne prouve PAS un remboursement) :
     · Cas 1 (nouveau remboursement) : montant effectivement remboursé ÉGAL
       au coût prouvé (dec.cost) ET journal « refund:ocr-comp:<id> » relu puis
       validé contre le débit initial (type, proof, amount, poches) ;
     · Cas 2 (remboursement déjà effectué) : alreadyRefunded === true ET
       journal existant et cohérent.
     Refusés : {}, montant absent/incorrect, résultat refusé, journal absent
     ou incohérent → PAS d'état « compensated » : état « failed » RÉCUPÉRABLE
     + anomalie (la reprise reconnaîtra le journal si le remboursement est
     réellement effectif) — jamais de faux succès. */
  let journalOkComp = false;
  try {
    const cdSnap2 = await consumeLedgerRef(db, uidStr, pipelineId).get();
    const cdNow = cdSnap2.exists ? (cdSnap2.data() || {}) : null;
    const rjSnap2 = await db.collection('users').doc(uidStr).collection('credit_ledger').doc('refund:' + refundReqId).get();
    const rdNow = (rjSnap2 && rjSnap2.exists) ? (rjSnap2.data() || {}) : null;
    journalOkComp = Boolean(rdNow && validRefundJournalAgainstProof(rdNow, cdNow, consumeReqId));
  } catch (jErr) { journalOkComp = false; }
  if (r.alreadyRefunded) {
    if (!journalOkComp) {
      await markCompensationFailed(db, ref, 'compensation_proof_invalid');
      await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_proof_invalid:journal');
      return { ok: false, code: 'COMPENSATION_PROOF_INVALID' };
    }
    /* reprise : le journal « refund:ocr-comp:<id> » prouve un remboursement
       antérieur — reconnaissance SANS double restitution */
    recovered = true;
  } else {
    if (!isStrictNonNegInt(r.refunded) || r.refunded !== dec.cost) {
      await markCompensationFailed(db, ref, 'refund_amount_mismatch');
      await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_refund_amount_mismatch:' + String(r.refunded));
      return { ok: false, code: 'REFUND_AMOUNT_MISMATCH' };
    }
    if (!journalOkComp) {
      await markCompensationFailed(db, ref, 'compensation_proof_invalid');
      await logOcrAnomaly(db, uidStr, pipelineId, 'compensation_proof_invalid:journal');
      return { ok: false, code: 'COMPENSATION_PROOF_INVALID' };
    }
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

module.exports = { isValidPipelineId, validDebitJournal, validRefundJournalAgainstProof, reserveWithDebit, markOcrPipeline, finishOcrPipeline, compensateOcrPipeline, getOcrPipeline };
