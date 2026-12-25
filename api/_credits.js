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
// ═══════════════════════════════════════════════════════════════════

'use strict';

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
function isPremiumUser(data) {
  if (!data) return false;
  const hasPremium =
    data.premium === true ||
    data.isUnlocked === true ||
    data.hasDeposited === true;
  let end = null;
  if (data.subscriptionEndDate?.toDate) end = data.subscriptionEndDate.toDate();
  else if (data.subscriptionEndDate?.seconds)
    end = new Date(data.subscriptionEndDate.seconds * 1000);
  if (hasPremium && end) return end.getTime() > Date.now();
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

// ─── Consommation atomique ───
// consumeCredits(db, uid, cost, page, opts) →
//   { allowed: true,  mode: 'premium', remaining: null }            — premium
//   { allowed: true,  mode: 'page',    remaining: n, remainingPage: n, remainingGlobal: g }
//   { allowed: true,  mode: 'credits', remaining: n }               — global hérité
//   { allowed: false, mode: 'none',    remaining, code: 'NO_CREDITS' }
// `page` ∈ 'resume' | 'chat' | 'exam' | null (planner → global hérité).
// ✅ mission — TRAÇABILITÉ + REMBOURSEMENT EXACT : opts.reqId (identifiant de
// requête fourni par l'appelant) + opts.reason. Chaque débit réussi écrit une
// entrée dans users/{uid}/credit_ledger DANS la même transaction ; le résultat
// expose désormais fromPage/fromGlobal (montants RÉELLEMENT débités de chaque
// poche) pour qu'un remboursement restitue exactement ce qui a été pris.
// Ne lève JAMAIS pour une raison métier (quota) : renvoie allowed=false.
// Peut lever une exception technique (Firebase indisponible) — l'appelant
// doit la traiter en 503 « fail-closed », pas en autorisation gratuite.
async function consumeCredits(db, uid, cost, page, opts = {}) {
  const userRef = db.collection('users').doc(uid);
  const ledgerBase = (opts && opts.reqId) ? String(opts.reqId).slice(0, 200) : null;
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(userRef);
    if (!snap.exists) {
      return { allowed: false, mode: 'none', remaining: 0, code: 'NO_CREDITS' };
    }
    const data = snap.data();
    if (isPremiumUser(data)) {
      return { allowed: true, mode: 'premium', remaining: null };
    }

    // ✅ mission 6 (C5) — IDEMPOTENCE DU DÉBIT : un « reqId » n'est débité
    // qu'UNE seule fois. La transaction lit d'abord le journal du débit :
    // s'il existe déjà (retry client, reprise réseau, double branche), AUCUN
    // décrément n'a lieu — le résultat d'origine est rejoué (alreadyConsumed)
    // et les soldes ne bougent pas. Atomique : la création du journal et les
    // décréments sont dans la MÊME transaction Firestore (deux appels
    // concurrents avec le même reqId sont sérialisés par Firestore).
    if (ledgerBase) {
      const prevConsume = await transaction.get(userRef.collection('credit_ledger').doc('consume:' + ledgerBase));
      if (prevConsume && prevConsume.exists) {
        const pc = prevConsume.data() || {};
        const replFromPage = Math.max(0, Number(pc.fromPage) || 0);
        const replFromGlobal = Math.max(0, Number(pc.fromGlobal) || 0);
        const curGlobal = Math.max(0, Number(data?.aiCredits || 0));
        const pageFieldRepl = (pc.page && PAGE_FIELD[pc.page]) ? PAGE_FIELD[pc.page] : null;
        const curPage = pageFieldRepl ? Math.max(0, Number(data?.[pageFieldRepl] || 0)) : 0;
        return {
          allowed: true,
          alreadyConsumed: true,
          mode: replFromPage > 0 ? 'page' : 'credits',
          remaining: curPage + curGlobal,
          remainingPage: curPage,
          remainingGlobal: curGlobal,
          fromPage: replFromPage,
          fromGlobal: replFromGlobal,
          cost: Math.max(0, Number(pc.cost) || 0),
          reqId: ledgerBase,
          reason: String(pc.reason || '')
        };
      }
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
      // ✅ mission — traçabilité : journal du débit dans la MÊME transaction
      if (ledgerBase) {
        transaction.set(userRef.collection('credit_ledger').doc('consume:' + ledgerBase), {
          type: 'consume', page: page || 'global', cost, fromPage, fromGlobal,
          reason: (opts && opts.reason) || '', at: new Date()
        });
      }
      return {
        allowed: true, mode: fromPage > 0 ? 'page' : 'credits',
        remaining: remainingPage + remainingGlobal,
        remainingPage, remainingGlobal,
        fromPage, fromGlobal, reqId: ledgerBase || null
      };
    }
    // 2) Page absente (planner…) : réserve globale héritée seule
    if (!pageField && globalCredits >= cost) {
      const remainingGlobal = globalCredits - cost;
      transaction.update(userRef, { aiCredits: remainingGlobal, creditsUpdatedAt: new Date() });
      if (ledgerBase) {
        transaction.set(userRef.collection('credit_ledger').doc('consume:' + ledgerBase), {
          type: 'consume', page: 'global', cost, fromPage: 0, fromGlobal: cost,
          reason: (opts && opts.reason) || '', at: new Date()
        });
      }
      return { allowed: true, mode: 'credits', remaining: remainingGlobal, remainingPage: 0, remainingGlobal, fromPage: 0, fromGlobal: cost, reqId: ledgerBase || null };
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

// ✅ mission — TRAÇABILITÉ D'ÉCHEC : un remboursement impossible n'est jamais
// silencieux — l'appelant journalise l'échec dans le ledger (best-effort,
// hors transaction) pour récupération manuelle/exploitation.
async function traceRefundFailure(db, uid, info = {}) {
  try {
    const userRef = db.collection('users').doc(uid);
    const ref = userRef.collection('credit_ledger').doc(
      'refund_failed:' + ((info.reqId) ? String(info.reqId).slice(0, 180) : String(Date.now()) + Math.random().toString(36).slice(2, 8))
    );
    await ref.set({
      type: 'refund_failed',
      page: info.page || 'global',
      amount: Math.max(0, Math.floor(Number(info.amount) || 0)),
      fromPage: Number(info.fromPage) || 0,
      fromGlobal: Number(info.fromGlobal) || 0,
      reason: String(info.reason || '').slice(0, 300),
      error: String(info.error || '').slice(0, 400),
      at: new Date()
    });
  } catch (e) {
    try { console.error('[CREDITS] traceRefundFailure échoué aussi:', e.message); } catch (_) {}
  }
}

module.exports = { COSTS, PAGES, PAGE_FIELD, isPremiumUser, readCreditsBalance, consumeCredits, addCredits, refundCredits, traceRefundFailure };
