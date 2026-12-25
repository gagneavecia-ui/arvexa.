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
================================================================ */
'use strict';

const PIPELINE_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const CLOSED_STATUSES = ['refunding', 'refunded', 'completed', 'abandoned', 'failed'];

function isValidPipelineId(p) {
  return PIPELINE_ID_RE.test(String(p || ''));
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

module.exports = { isValidPipelineId, reserveWithDebit, markOcrPipeline, finishOcrPipeline, compensateOcrPipeline, getOcrPipeline };
