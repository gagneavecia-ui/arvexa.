// api/_credits.js
// ═══════════════════════════════════════════════════════════════════
// ⚡ v8.64a — MOTEUR DE CRÉDITS IA PAR PAGE (demande du propriétaire :
// « au lieu de vendre des requêtes globales, on divise par différentes
// pages — tout ce qui utilise l'IA aura sa réserve à part, l'abonnement
// global qui reste le même »).
//
// TROIS RÉSERVES distinctes dans users/{uid} :
//  - aiCreditsResume : résumés/sections analysés par la page Résumé
//  - aiCreditsChat   : messages/questionnaires de la discussion (Chat ARV)
//  - aiCreditsExam   : examens générés par la page Épreuves
//  + aiCredits (héritage v1.1) : réserve globale des anciens packs —
//    consommée EN DERNIER RECOURS, après épuisement de la réserve de page,
//    pour que personne ne perde un seul crédit acheté avant la division.
//
// Ordre de consommation (page « p », coût c) :
//   1. Premium  → illimité (abonnement global inchangé)
//   2. Réserve de page (aiCreditsResume/Chat/Exam) ≥ c → débitée
//   3. Réserve globale héritée (aiCredits) ≥ c → débitée
//   4. Sinon → NO_CREDITS
//
// ⚡ v1.1 (historique) — packs Marketplace : au-delà des quotas gratuits
//    journaliers, chaque action IA coûte des crédits, débités en
//    TRANSACTION serveur. Le rechargement se fait UNIQUEMENT par le
//    webhook SasPay (api/saspay-webhook.mjs) / verifier-paiement.mjs,
//    après vérification du montant réellement payé.
//
// ⚡ v10.18 (mission « fix/credits-refund-allocation ») — REÇU DE
//    CONSOMMATION (consumption receipt) : quand un débit est RÉPARTI entre
//    deux poches (page d'abord, puis réserve globale héritée), le
//    remboursement doit restaurer CHAQUE montant dans SA poche d'origine.
//    L'ancien refundCredits(amount, page) déversait le TOTAL dans la poche
//    de page : après un débit 3 (page) + 2 (global), un échec rendait
//    page=5 / global=2 au lieu de page=3 / global=4 (défaut démontré par
//    audit — scénario de la mission, reproduit avant correction).
//    Correctif :
//      1. consumeCredits persiste un reçu users/{uid}/creditReceipts/{id}
//         DANS LA MÊME TRANSACTION que le débit : { cost, page, pageField,
//         allocationPage, allocationGlobal, status, refundedPage,
//         refundedGlobal, createdAt } — la provenance exacte de chaque
//         unité débitée, jamais reconstruite à partir des soldes actuels ;
//      2. refundCredits(db, uid, amount, page, { receipt }) exploite ce
//         reçu : chaque montant retourne dans SA poche d'origine, de façon
//         IDEMPOTENTE (un reçu déjà remboursé ne crédite plus rien, même
//         en cas d'appel double ou concurrent), plafonnée au reste dû
//         (remboursements partiels exacts), en une seule transaction
//         Firestore qui écrit soldes + état du reçu ensemble ;
//      3. compatibilité : les anciens appels SANS reçu gardent le
//         comportement historique exact (une seule poche) — aucun parcours
//         existant ne casse. La grille des coûts, les quotas et les
//         avantages restent STRICTEMENT inchangés.
// ═══════════════════════════════════════════════════════════════════

'use strict';

const crypto = require('crypto');

// ─── Coût en crédits de chaque action IA (grille validée par le propriétaire) ───
// ⚡ v8.73a — NOUVEAU BARÈME (demande du propriétaire : « un seul requête de
// la page épreuve fait l'épreuve et la correction complète ») : 1 épreuve
// (génération + correction complète incluse) = 1 requête. La correction
// n'appelle consumeCredits nulle part : elle est TOUJOURS incluse.
// ⚡ v8.77a — demande du propriétaire (retapage Marketplace) : les offres
// deviennent RÉSUMÉ · EXAMENS · FLASH CARDS. 1 requête = TOUT le processus :
//  - résumé : extraction + cours résumé + questionnaires + carte mentale
//  - examen : épreuve complète + correction détaillée
//  - flash  : le paquet de flash cards demandé au Réviseur (Chat ARV)
// L'ancienne réserve globale héritée (aiCredits) reste consommable en
// secours pour que personne ne perde un seul crédit acheté avant.
const COSTS = {
  chat: 1,     // 1 message Chat ARV (réserve « chat »)
  exam: 1,     // 1 épreuve complète : génération + correction (réserve « exam »)
  correct: 0,  // ✅ v8.73a — correction INCLUSE dans la requête de l'épreuve (0 crédit)
  planner: 5,  // 1 plan d'études IA (réserve globale héritée / Premium)
  resume: 1,   // 1 résumé complet : analyse + extraction + questionnaires +
               // carte mentale = 1 requête — réserve « resume »
  flash: 1     // ✅ v8.77a — 1 paquet de flash cards = 1 requête — réserve « flash »
};

// ─── Pages à réserve dédiée ───
const PAGES = new Set(['resume', 'chat', 'exam', 'flash']);
// Le champ users/{uid} correspondant à chaque page :
const PAGE_FIELD = { resume: 'aiCreditsResume', chat: 'aiCreditsChat', exam: 'aiCreditsExam', flash: 'aiCreditsFlash' };

// ─── Premium : même sémantique que arv.js / exam.js / planner.js ───
// ✅ v10.16 — ALIGNEMENT sur api/progress.js (audit §9 — cohérence) :
// l'ancienne version traitait premium:true sans date de fin comme premium
// MÊME quand subscriptionStatus valait 'pending' ou 'expired' — la page
// Résumé (progress.js) disait NON là où exam/chat/flash disaient OUI.
// Or l'activation SasPay écrit TOUJOURS premium:true + subscriptionEndDate
// ensemble (api/_activation.mjs) : un premium légitime a une date de fin,
// et les états 'pending'/'expired' sans date ne sont que des reliquats.
// Le check devient STRICTEMENT identique aux autres pages — il ne peut
// qu'empêcher une consommation gratuite injustifiée, jamais retirer un
// abonnement légitime (date future ou statut actif sans date → premium).
function isPremiumUser(data) {
  if (!data) return false;
  const status = data.subscriptionStatus || 'none';
  if (status === 'pending') return false;

  const hasPremium =
    data.premium === true ||
    data.isUnlocked === true ||
    data.hasDeposited === true;

  let end = null;
  if (data.subscriptionEndDate?.toDate) end = data.subscriptionEndDate.toDate();
  else if (data.subscriptionEndDate?.seconds)
    end = new Date(data.subscriptionEndDate.seconds * 1000);
  if (hasPremium && end) return end.getTime() > Date.now();
  if (status === 'expired') return false;
  if (hasPremium && !end) return true;
  return false;
}

// ─── Lecture d'un solde (sans décrémenter) ───
// page = 'resume' | 'chat' | 'exam' | null (global hérité)
// Retourne { credits, expiryMs, active } — pour les pages, `credits` est le
// total page + global hérité (le global reste consommable en secours) et
// `pageCredits`/`globalCredits` détaillent les deux poches.
function readCreditsBalance(data, page) {
  let expiryMs = 0;
  if (data?.creditsExpiry?.toDate) expiryMs = data.creditsExpiry.toDate().getTime();
  else if (data?.creditsExpiry?.seconds) expiryMs = data.creditsExpiry.seconds * 1000;
  else if (data?.creditsExpiry instanceof Date) expiryMs = data.creditsExpiry.getTime();
  const expired = expiryMs && expiryMs <= Date.now();
  const globalCredits = expired ? 0 : Math.max(0, Number(data?.aiCredits || 0));
  const pageField = page && PAGE_FIELD[page] ? PAGE_FIELD[page] : null;
  // ✅ v8.64a — l'expiration touche TOUTES les poches (date de validité unique).
  const pageCredits = (pageField && !expired) ? Math.max(0, Number(data?.[pageField] || 0)) : 0;
  return {
    credits: pageField ? pageCredits + globalCredits : globalCredits,
    pageCredits,
    globalCredits,
    expiryMs,
    active: (pageField ? pageCredits + globalCredits : globalCredits) > 0 && !expired
  };
}

// ─── Consommation atomique (avec reçu de provenance — v10.18) ───
// consumeCredits(db, uid, cost, page) →
//   { allowed: true,  mode: 'premium', remaining: null }            — premium
//   { allowed: true,  mode: 'page',    remaining: n, remainingPage: n, remainingGlobal: g,
//     receipt: { id, cost, page, pageField, allocationPage, allocationGlobal } }
//   { allowed: true,  mode: 'credits', remaining: n, receipt: {...} }  — global hérité
//   { allowed: false, mode: 'none',    remaining, code: 'NO_CREDITS' }  — sans reçu
// `page` ∈ 'resume' | 'chat' | 'exam' | null (planner → global hérité).
// Le reçu est écrit DANS LA MÊME TRANSACTION que le débit : soit les deux,
// soit rien. Le chemin premium et le refus NO_CREDITS ne créent PAS de reçu
// (aucune poche débitée → rien à rembourser).
// Ne lève JAMAIS pour une raison métier (quota) : renvoie allowed=false.
// Peut lever une exception technique (Firebase indisponible) — l'appelant
// doit la traiter en 503 « fail-closed », pas en autorisation gratuite.
function newReceiptId() {
  try { return crypto.randomUUID(); } catch (e) { return 'rcpt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10); }
}

async function consumeCredits(db, uid, cost, page) {
  const userRef = db.collection('users').doc(uid);
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(userRef);
    if (!snap.exists) {
      return { allowed: false, mode: 'none', remaining: 0, code: 'NO_CREDITS' };
    }
    const data = snap.data();
    if (isPremiumUser(data)) {
      return { allowed: true, mode: 'premium', remaining: null };
    }
    let expiryMs = 0;
    if (data?.creditsExpiry?.toDate) expiryMs = data.creditsExpiry.toDate().getTime();
    else if (data?.creditsExpiry?.seconds) expiryMs = data.creditsExpiry.seconds * 1000;
    const expired = expiryMs && expiryMs <= Date.now();
    const globalCredits = expired ? 0 : Math.max(0, Number(data?.aiCredits || 0));
    const pageField = page && PAGE_FIELD[page] ? PAGE_FIELD[page] : null;
    // ✅ v8.64a — l'expiration touche TOUTES les poches (une seule date de
    // validité par utilisateur : packs page et global expirent ensemble).
    const pageCredits = (pageField && !expired) ? Math.max(0, Number(data?.[pageField] || 0)) : 0;

    // 1) Réserve de page D'ABORD, puis reliquat sur la réserve globale héritée
    //    (scission : page 3 + global 4 couvrent un coût 5 → 3 de page + 2 de
    //    global — personne ne perd d'argent).
    if (pageField && pageCredits + globalCredits >= cost) {
      const fromPage = Math.min(pageCredits, cost);
      const fromGlobal = Math.min(globalCredits, cost - fromPage);
      const remainingPage = pageCredits - fromPage;
      const remainingGlobal = globalCredits - fromGlobal;
      const update = { creditsUpdatedAt: new Date() };
      update[pageField] = remainingPage;
      update.aiCredits = remainingGlobal;
      transaction.update(userRef, update);
      // ✅ v10.18 — reçu de provenance écrit dans la MÊME transaction :
      // la répartition réelle (page/global) est figée au moment du débit.
      const receiptId = newReceiptId();
      transaction.set(userRef.collection('creditReceipts').doc(receiptId), {
        cost,
        page: pageField ? page : null,
        pageField,
        allocationPage: fromPage,
        allocationGlobal: fromGlobal,
        status: 'consumed',
        refundedPage: 0,
        refundedGlobal: 0,
        createdAt: new Date()
      });
      return {
        allowed: true, mode: fromPage > 0 ? 'page' : 'credits',
        remaining: remainingPage + remainingGlobal,
        remainingPage, remainingGlobal,
        receipt: {
          id: receiptId, cost,
          page: pageField ? page : null, pageField,
          allocationPage: fromPage, allocationGlobal: fromGlobal
        }
      };
    }
    // 2) Page absente (planner…) : réserve globale héritée seule
    if (!pageField && globalCredits >= cost) {
      const remainingGlobal = globalCredits - cost;
      transaction.update(userRef, { aiCredits: remainingGlobal, creditsUpdatedAt: new Date() });
      // ✅ v10.18 — même mécanisme de reçu pour un débit mono-poches :
      // le remboursement sait toujours où rendre chaque unité.
      const receiptId = newReceiptId();
      transaction.set(userRef.collection('creditReceipts').doc(receiptId), {
        cost,
        page: null,
        pageField: null,
        allocationPage: 0,
        allocationGlobal: cost,
        status: 'consumed',
        refundedPage: 0,
        refundedGlobal: 0,
        createdAt: new Date()
      });
      return {
        allowed: true, mode: 'credits', remaining: remainingGlobal,
        remainingPage: 0, remainingGlobal,
        receipt: { id: receiptId, cost, page: null, pageField: null, allocationPage: 0, allocationGlobal: cost }
      };
    }
    // 3) Aucune poche suffisante
    return {
      allowed: false, mode: 'none',
      remaining: pageCredits + globalCredits,
      remainingPage: pageCredits, remainingGlobal: globalCredits,
      code: 'NO_CREDITS'
    };
  });
}

// ─── Crédit d'un achat (utilisé par le webhook SasPay / verifier-paiement) ───
// addCredits(db, uid, { credits, validityDays, page }) → { credits, expiryMs }
// page ∈ 'resume' | 'chat' | 'exam' → crédite la réserve DÉDIÉE (aiCreditsResume/
// Chat/Exam). Sans page → réserve globale héritée (compatibilité anciens packs).
// Expiration cumulée : si un pack actif existe déjà, la nouvelle validité
// s'ajoute à la fin du pack courant (jamais de perte d'argent pour l'élève).
async function addCredits(db, uid, { credits, validityDays, page } = {}) {
  const amount = Math.max(1, Math.floor(Number(credits) || 0));
  const days = Math.max(1, Math.floor(Number(validityDays) || 30));
  const pageField = page && PAGE_FIELD[page] ? PAGE_FIELD[page] : null;
  const userRef = db.collection('users').doc(uid);
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(userRef);
    const data = snap.exists ? snap.data() : {};
    let expiryMs = 0;
    if (data?.creditsExpiry?.toDate) expiryMs = data.creditsExpiry.toDate().getTime();
    else if (data?.creditsExpiry?.seconds) expiryMs = data.creditsExpiry.seconds * 1000;
    const now = Date.now();
    const base = expiryMs > now ? expiryMs : now;
    const newExpiry = new Date(base + days * 24 * 60 * 60 * 1000);
    if (pageField) {
      const current = Math.max(0, Number(data?.[pageField] || 0));
      transaction.update(userRef, {
        [pageField]: current + amount,
        creditsExpiry: newExpiry,
        creditsUpdatedAt: new Date()
      });
      return { credits: current + amount, pageCredits: current + amount, expiryMs: newExpiry.getTime() };
    }
    const current = Math.max(0, Number(data?.aiCredits || 0));
    transaction.update(userRef, {
      aiCredits: current + amount,
      creditsExpiry: newExpiry,
      creditsUpdatedAt: new Date()
    });
    return { credits: current + amount, expiryMs: newExpiry.getTime() };
  });
}

// ─── Remboursement (fallback local après débit — v10.18) ───
// refundCredits(db, uid, amount, page, { receipt }) →
//   AVEC reçu (recommandé — les appelants internes le passent désormais) :
//     chaque unité retourne dans SA poche d'origine (allocationPage →
//     poche page, allocationGlobal → réserve historique),
//     IDEMPOTENT : un reçu déjà remboursé (status 'refunded') ne crédite
//     plus rien — un second appel, même concurrent, est un no-op ;
//     PLAFONNÉ : jamais plus que ce qui a été débité sur ce reçu ;
//     PARTIEL possible : un montant < coût restitue d'abord la poche page
//       (ordre exact de la consommation), puis la réserve historique —
//       le reçu suit l'état ('partially_refunded' / 'refunded') ;
//     reçu introuvable en base (purge/ancienneté) → repli historique
//       documenté (une seule poche), signalé via receiptMissing:true.
//   SANS reçu (compatibilité : anciens appelants / données anciennes) :
//     comportement HISTORIQUE exact — le montant part dans la poche de la
//     page fournie, ou dans la réserve globale si page est absente. Ce
//     chemin ne peut PAS restaurer une répartition inconnue : les appelants
//     internes ont tous été migrés vers le reçu.
// Ne touche JAMAIS à l'expiration : l'élève récupère ses crédits sans
// perdre de validité.
async function refundCredits(db, uid, amount, page, opts = {}) {
  const n = Math.max(0, Math.floor(Number(amount) || 0));
  if (!n) return { refunded: false, reason: 'zero_amount' };
  const pageField = page && PAGE_FIELD[page] ? PAGE_FIELD[page] : null;
  const userRef = db.collection('users').doc(uid);
  const receipt = opts && opts.receipt;

  /* ── Chemin reçu : remboursement guidé par la provenance (v10.18) ── */
  if (receipt && receipt.id) {
    return db.runTransaction(async (transaction) => {
      const receiptRef = userRef.collection('creditReceipts').doc(String(receipt.id));
      const receiptSnap = await transaction.get(receiptRef);
      if (!receiptSnap.exists) {
        // Reçu perdu (purge, données antérieures au mécanisme) : repli
        // historique UNE poche — jamais de reconstruction approximative
        // répartie à partir des soldes actuels.
        const snap = await transaction.get(userRef);
        const data = snap.exists ? snap.data() : {};
        const update = { creditsUpdatedAt: new Date() };
        if (pageField) {
          update[pageField] = Math.max(0, Number(data?.[pageField] || 0)) + n;
        } else {
          update.aiCredits = Math.max(0, Number(data?.aiCredits || 0)) + n;
        }
        transaction.update(userRef, update);
        return { refunded: true, receiptMissing: true, refundedPage: pageField ? n : 0, refundedGlobal: pageField ? 0 : n, totalRefunded: n, partial: false };
      }
      const rec = receiptSnap.data() || {};
      if (rec.status === 'refunded') {
        // ✅ IDEMPOTENCE — ce remboursement a déjà été intégralement appliqué.
        return {
          refunded: false, idempotent: true, reason: 'already_refunded',
          receiptId: receiptRef.id,
          allocationPage: Math.max(0, Number(rec.allocationPage || 0)),
          allocationGlobal: Math.max(0, Number(rec.allocationGlobal || 0))
        };
      }
      const allocP = Math.max(0, Number(rec.allocationPage || 0));
      const allocG = Math.max(0, Number(rec.allocationGlobal || 0));
      const alreadyP = Math.max(0, Number(rec.refundedPage || 0));
      const alreadyG = Math.max(0, Number(rec.refundedGlobal || 0));
      const remainP = Math.max(0, allocP - alreadyP);
      const remainG = Math.max(0, allocG - alreadyG);
      const remainTotal = remainP + remainG;
      if (!remainTotal) {
        transaction.set(receiptRef, { status: 'refunded', refundedAt: new Date() }, { merge: true });
        return { refunded: false, idempotent: true, reason: 'already_refunded' };
      }
      // Montant demandé plafonné au RESTE dû (jamais plus que le débit réel).
      const cap = Math.min(n, remainTotal);
      // Répartition dans l'ORDRE DE LA CONSOMMATION : poche page d'abord,
      // puis réserve historique — les montants suivent la provenance exacte.
      const backP = Math.min(remainP, cap);
      const backG = Math.min(remainG, cap - backP);
      const snap = await transaction.get(userRef);
      const data = snap.exists ? snap.data() : {};
      const update = { creditsUpdatedAt: new Date() };
      const recPageField = rec.pageField || null;
      if (backP > 0 && recPageField) {
        update[recPageField] = Math.max(0, Number(data?.[recPageField] || 0)) + backP;
      }
      if (backG > 0) {
        update.aiCredits = Math.max(0, Number(data?.aiCredits || 0)) + backG;
      }
      if (backP > 0 && !recPageField) {
        // Invariant théorique impossible (allocationPage > 0 sans poche page) :
        // sécurité défensive — l'unité retourne dans la réserve historique
        // plutôt que de disparaître.
        update.aiCredits = Math.max(0, Number(data?.aiCredits || 0)) + backP;
        update.creditsUpdatedAt = new Date();
      }
      transaction.update(userRef, update);
      // Traçabilité : newP/newG = total remboursé par poche après CET appel.
      // (Cas défensif « allocationPage > 0 sans poche page » : l'unité partie
      // en réserve historique est suivie dans refundedGlobal.)
      const newP = alreadyP + backP;
      const newG = alreadyG + backG + (backP > 0 && !recPageField ? backP : 0);
      const fully = (newP + newG) >= (allocP + allocG);
      transaction.set(receiptRef, {
        status: fully ? 'refunded' : 'partially_refunded',
        refundedPage: newP,
        refundedGlobal: newG,
        refundedAt: new Date()
      }, { merge: true });
      return {
        refunded: true,
        receiptId: receiptRef.id,
        refundedPage: recPageField ? backP : 0,
        refundedGlobal: backG + (recPageField ? 0 : backP),
        totalRefunded: newP + newG - alreadyP - alreadyG,
        partial: !fully
      };
    });
  }

  /* ── Chemin historique (compatibilité — aucun reçu disponible) ──
     Comportement conservé à l'identique : une seule poche (page fournie,
     sinon réserve globale). Aucun appelant interne ne l'utilise plus pour
     un débit réparti ; conservé pour d'éventuels intégrateurs externes et
     pour les données antérieures au mécanisme de reçu. */
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(userRef);
    const data = snap.exists ? snap.data() : {};
    const update = { creditsUpdatedAt: new Date() };
    if (pageField) {
      const pageCredits = Math.max(0, Number(data?.[pageField] || 0));
      update[pageField] = pageCredits + n;
    } else {
      const credits = Math.max(0, Number(data?.aiCredits || 0));
      update.aiCredits = credits + n;
    }
    transaction.update(userRef, update);
    return { refunded: true, legacy: true, ...update };
  });
}

module.exports = { COSTS, PAGES, PAGE_FIELD, isPremiumUser, readCreditsBalance, consumeCredits, addCredits, refundCredits };
