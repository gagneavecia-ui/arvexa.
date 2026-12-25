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
