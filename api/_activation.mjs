// api/_activation.mjs
// ═══════════════════════════════════════════════════════════════════
// ⚡ v8.59a — ACTIVATION PARTAGÉE DES PAIEMENTS SASPAY
// Utilisé par : api/saspay-webhook.mjs (canal webhook signé)
//               api/verifier-paiement.mjs (canal vérification serveur)
//
// 🔒 SÉCURITÉ : n'est JAMAIS appelée sans qu'un enregistrement serveur
// (saspayPendingCheckouts/{reference}) existe, créé par api/creer-checkout
// avec le montant calculé côté serveur. Le montant payé est toujours
// vérifié (>= montant attendu) avant toute activation.
// ═══════════════════════════════════════════════════════════════════

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { notifyTelegramBestEffort, escapeMarkdown } from './_telegram.mjs';

// ⚡ COMMISSION PARRAINAGE (modèle de la vidéo programme ambassadeur) :
// 10 % du montant payé sur le PREMIER abonnement du filleul,
// 20 % dès les RENOUVELLEMENTS (2ᵉ paiement et suivants).
const REFERRAL_COMMISSION_RATE = 0.10;
const REFERRAL_COMMISSION_RENEWAL = 0.20;

/* ✅ v10.19 — FIN D'ABONNEMENT = MINUIT PILE (demande du propriétaire :
   « mon abonnement devrait finir le 23 à minuit pile »). Avant : la fin
   était l'instant d'activation + 1 mois CalENDrier, HEURE PRÉSERVÉE et
   horloge serveur UTC → un abonnement pris le 23 à 18 h restait Premium
   tout le 23 (jusqu'à 18 h/19 h heure du Niger) voire jusqu'au 24.
   Norme implémentée : le jour D (heure du Niger, UTC+1 fixe, pas de
   changement d'heure) couvre D..D+N-1 ; l'abonnement expire à 00:00
   entrant dans le jour anniversaire D+N, c'est-à-dire à MINUIT PILE.
   Le champ Firestore reste un Timestamp UTC : les 18 vérifications
   existantes (serveur + pages) restent valides sans aucune modification. */
const NIAMEY_OFFSET_MS = 60 * 60 * 1000; /* UTC+1 (Africa/Niamey, sans DST) */
function niameyCalendarDay(d) {
  const shifted = new Date(d.getTime() + NIAMEY_OFFSET_MS);
  return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth(), d: shifted.getUTCDate() };
}
/* Minuit du Niger ENTRANT dans le jour {y,m,d} → instant UTC. */
function niameyMidnightOf(y, m, d) {
  return new Date(Date.UTC(y, m, d, 0, 0, 0) - NIAMEY_OFFSET_MS);
}
/* Dernier jour réel du mois cible (31 janv. + 1 mois → 28/29 févr.). */
function clampToMonthLength(y, m, d) {
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Math.min(d, last);
}
function subscriptionEndDateFrom(anchor, plan) {
  const { y, m, d } = niameyCalendarDay(anchor);
  if (plan === 'annual') {
    const ny = y + 1;
    return niameyMidnightOf(ny, m, clampToMonthLength(ny, m, d));
  }
  const nm = m + 1;
  const ny = y + Math.floor(nm / 12);
  const nmc = nm % 12;
  return niameyMidnightOf(ny, nmc, clampToMonthLength(ny, nmc, d));
}

/* ═══════════════════════════════════════════════════════════════════
   ✅ mission RÉCUPÉRATION — VERROU « processing » AVEC EXPIRATION (lease)

   DÉFAUT CORRIGÉ : avant cette mission, claimPending() refusait
   SYSTÉMATIQUEMENT tout checkout « processing ». Un crash du serveur après
   la réservation (statut passé à « processing ») mais avant la finalisation
   (historique + statut « processed ») laissait donc le checkout bloqué
   DÉFINITIVEMENT — ni le webhook, ni le POST verifier-paiement, ni le
   rescan quotidien ne pouvaient le reprendre.

   NORME IMPLÉMENTÉE :
   · Durée du verrou : PROCESSING_LOCK_MS = 5 minutes. Une activation
     complète (transactions Firestore + historique + miroirs non bloquants)
     prend quelques secondes et les fonctions serverless Vercel sont limitées
     à 60 s : 5 minutes couvrent donc très largement une exécution légitime
     (aucun déverrouillage prématuré d'un checkout ACTIF) tout en garantissant
     qu'un crash rend le checkout récupérable dès que le verrou expire.
   · Référence temporelle : le champ « claimedAt » (horodatage SERVEUR posé
     à chaque réservation/reprise).
   · Un checkout « processing » à verrou ENCORE VALIDE n'est JAMAIS réclamé
     (protection anti double-activation inchangée : le webhook SasPay et le
     canal vérification serveur peuvent arriver EN MÊME TEMPS, un seul obtient
     la main).
   · Un checkout « processing » à verrou EXPIRÉ peut être repris de manière
     ATOMIQUE : la vérification du statut ET la reprise du verrou se font
     dans UNE transaction Firestore — deux récupérations simultanées du même
     checkout ne peuvent pas toutes deux obtenir le verrou (la transaction
     perdante est rejouée par Firestore, voit le « claimedAt » FRAIS du
     gagnant et se retire).
   · « processed » (déjà activé) et « failed » (paiement échoué / fermé) sont
     DÉFINITIFS : jamais repris par aucun mécanisme.
   · L'idempotence « grantId = pendingRef.id » de addCredits (mission
     FINALE, préservée) garantit qu'une attribution déjà effectuée avant le
     crash n'est PAS rejouée lors de la reprise : zéro double crédit.
   ═══════════════════════════════════════════════════════════════════ */
export const PROCESSING_LOCK_MS = 5 * 60 * 1000;

/* Convertit un champ horodatage Firestore (Timestamp admin, Date, objet
   {seconds, nanoseconds}, nombre) en millisecondes — null si absent ou
   illisible. */
export function claimedAtMillis(v) {
  if (!v) return null;
  if (typeof v.toMillis === 'function') {
    try { return v.toMillis(); } catch (e) { return null; }
  }
  if (v instanceof Date) return v.getTime();
  if (typeof v.seconds === 'number') {
    return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  }
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null;
}

/* ✅ mission RÉCUPÉRATION — le verrou « processing » est-il encore VALIDE ?
   « claimedAt » absent ou illisible → verrou considéré ABANDONNÉ : un
   checkout « processing » sans horodatage est un orphelin (écriture
   interrompue ou version antérieure) — il DOIT rester récupérable, sinon
   il serait bloqué pour toujours, exactement le défaut corrigé ici. */
export function isProcessingLockValid(claimedAt, nowMs = Date.now()) {
  const ms = claimedAtMillis(claimedAt);
  return ms !== null && (nowMs - ms) < PROCESSING_LOCK_MS;
}

/**
 * ✅ v9.6 — RÉSERVATION ATOMIQUE du checkout (anti double-crédit) :
 * le webhook SasPay et le canal vérification serveur peuvent arriver en
 * MÊME TEMPS sur la même référence. Auparavant, chacun relisait le status
 * PUIS activait hors transaction → un pack pouvait être crédité DEUX fois.
 * Cette transaction lit le status ET pose « processing » EN UN SEUL BLOC
 * atomique Firestore : un seul des deux canaux obtient la main.
 * ✅ mission RÉCUPÉRATION — le statut « processing » n'est plus un refus
 * systématique : refus SEULEMENT si le verrou (lease) est encore valide ;
 * un verrou expiré (crash après réservation) est repris ATOMIQUEMENT dans
 * cette même transaction. « processed » et « failed » restent DÉFINITIFS.
 * @returns { claimed: true } | { claimed: false, reason }
 */
async function claimPending(db, pendingRef, meta = {}) {
  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(pendingRef);
      if (!snap.exists) return { claimed: false, reason: 'pending_missing' };
      const data = snap.data() || {};
      const status = String(data.status || '');
      /* ✅ mission RÉCUPÉRATION — JAMAIS de reprise d'un checkout terminé :
         « processed » = déjà activé (idempotence) ; « failed » = paiement
         échoué ou fermé par le rescan — aucun mécanisme automatique ne
         peut les réactiver. */
      if (status === 'processed' || status === 'failed') {
        return { claimed: false, reason: 'already_' + status };
      }
      if (status === 'processing') {
        /* Verrou ENCORE VALIDE → un autre canal (webhook, vérification
           serveur ou rescan) est peut-être en train d'activer CE checkout :
           refus sans aucune écriture. */
        if (isProcessingLockValid(data.claimedAt)) {
          return { claimed: false, reason: 'lock_valid' };
        }
        /* Verrou EXPIRÉ (crash après réservation) → reprise atomique : la
           transaction qui écrit le NOUVEAU claimedAt est la seule qui
           obtient la main (les transactions concurrentes sur le même
           document sont rejouées et voient le claimedAt frais). */
        tx.update(pendingRef, {
          status: 'processing',
          claimedAt: FieldValue.serverTimestamp(),
          claimedVia: meta.processedVia || 'webhook',
          reclaimedAt: FieldValue.serverTimestamp(),
          lockReclaims: FieldValue.increment(1)
        });
        return { claimed: true, reclaimed: true };
      }
      tx.update(pendingRef, {
        status: 'processing',
        claimedAt: FieldValue.serverTimestamp(),
        claimedVia: meta.processedVia || 'webhook'
      });
      return { claimed: true };
    });
    return result;
  } catch (e) {
    /* erreur transaction (race perdue inclus) : on ne crédite pas par défaut */
    console.warn('🔒 Réservation pending échouée (anti double-crédit) :', e.message);
    return { claimed: false, reason: 'claim_error' };
  }
}

/**
 * Active un paiement confirmé :
 *  - kind 'credits'     → crédite aiCredits (transaction) + purchases/{ref}
 *  - kind 'subscription' → active premium + purchases/{ref} + clôt la
 *                          demande manuelle éventuelle
 *  - commission ambassadeur 10 % (non bloquante)
 *
 * @param db        Firestore admin
 * @param pendingRef DocumentReference de saspayPendingCheckouts/{reference}
 * @param pending   Données du checkout enregistré (uid, kind, plan, credits…)
 * @param paidAmount Montant réellement payé (vérifié >= pending.amount)
 * @param meta      { transactionId } — id SasPay éventuel
 * @returns { activated: true, kind } | { activated: false, reason }
 */
export async function activateCheckout(db, pendingRef, pending, paidAmount, meta = {}) {
  /* ✅ v9.6 — VERROU ATOMIQUE : un seul canal peut activer un paiement */
  const claim = await claimPending(db, pendingRef, meta);
  if (!claim.claimed) {
    console.log('🔒 Checkout', pendingRef.id, 'déjà pris en charge (', claim.reason, ') — aucune double activation.');
    return { activated: false, reason: claim.reason };
  }

  /* ✅ v9.6 — si l'activation ÉCHOUE après réservation (panne Firestore,
     utilisateur introuvable…), le verrou est RELÂCHÉ (retour à « pending »)
     pour que le webhook SasPay / le cron puissent réessayer proprement. */
  try {
    return await activateCheckoutInner(db, pendingRef, pending, paidAmount, meta);
  } catch (err) {
    try {
      await pendingRef.update({ status: 'pending', releaseReason: String(err && err.message || err).slice(0, 200) });
    } catch (e2) { /* best-effort */ }
    throw err;
  }
}

async function activateCheckoutInner(db, pendingRef, pending, paidAmount, meta = {}) {
  const userRef = db.collection('users').doc(pending.uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    /* ✅ v9.6 — on LÈVE : le filet de activateCheckout relâche le verrou
       (retour « pending ») et le canal appelant peut réessayer plus tard. */
    console.error('🚫 Utilisateur introuvable pour le checkout :', pending.uid, pendingRef.id);
    throw new Error('user_not_found:' + pending.uid);
  }

  const now = new Date();
  // ⚡ v8.64a — réserve cible du pack (hoistée : utilisée aussi par l'avis Telegram)
  let creditPage = null;

  if (pending.kind === 'credits') {
    // ═══ PACK DE CRÉDITS : créditer + purchase ═══
    /* ✅ mission audit — AUCUNE conversion silencieuse : les valeurs BRUTES du
       produit sont transmises à addCredits, qui les valide STRICTEMENT
       (entier fini > 0, bornes, page autorisée) et refuse explicitement toute
       donnée invalide — jamais de crédit minimum ni de durée par défaut
       créés à partir d'une donnée malformée. */
    const creditsAmount = pending.credits;
    const validityDays = pending.validityDays;
    // ⚡ v8.64a — CRÉDITS PAR PAGE : pending.creditPage ('resume'|'chat'|'exam'
    // |'flash') désigne la réserve DÉDIÉE à créditer ; absent/null = réserve
    // globale héritée (compatibilité anciens packs). La valeur vient du
    // produit Firestore relu par creer-checkout — jamais du client.
    // ✅ v8.77a — 'flash' ajouté (packs Flash Cards du retapage Marketplace ;
    // productId « pack:flash-N » du catalogue serveur).
    // ✅ mission FINALE — VALIDATION STRICTE : absent ou explicitement null →
    // réserve globale héritée (contrat historique conservé) ; valeur valide →
    // acceptée ; toute valeur fournie INCONNUE (chaîne vide, page inconnue,
    // nombre, objet) → REFUS explicite (credits_grant_refused:PAGE_UNKNOWN,
    // verrou relâché par le filet de activateCheckout) — JAMAIS de conversion
    // silencieuse en null : un pack dédié ne doit jamais atterrir dans la
    // réserve globale à cause d'une erreur de configuration. Les pages
    // acceptées correspondent EXACTEMENT au catalogue serveur de
    // api/creer-checkout.mjs et aux réserves de api/_credits.js (PAGES).
    const ACTIVATION_PAGES = ['resume', 'chat', 'exam', 'flash'];
    if (pending.creditPage !== undefined && pending.creditPage !== null
        && !ACTIVATION_PAGES.includes(pending.creditPage)) {
      console.error('🚫 creditPage inconnu pour le checkout', pendingRef.id, ':', JSON.stringify(pending.creditPage), '— activation refusée (pack dédié jamais converti en global).');
      throw new Error('credits_grant_refused:PAGE_UNKNOWN:' + pendingRef.id);
    }
    creditPage = (pending.creditPage === undefined || pending.creditPage === null)
      ? null
      : String(pending.creditPage);
    const { addCredits } = await import('./_credits.js');
    /* ✅ mission FINALE — IDEMPOTENCE TRANSACTIONNELLE DES ACHATS :
       grantId = pendingRef.id — le journal d'attribution est créé dans la
       MÊME transaction Firestore que la modification du solde. Si une panne
       interrompt le checkout APRÈS l'attribution (avant l'historique et le
       statut), le verrou est relâché (retour « pending ») et la reprise du
       MÊME checkout retrouve le journal → déjà accordé, AUCUN crédit
       supplémentaire, mais l'historique et le statut sont finalisés
       normalement. Une nouvelle commande (autre référence) reçoit ses
       propres crédits. */
    const creditResult = await addCredits(db, pending.uid, { credits: creditsAmount, validityDays, page: creditPage, grantId: pendingRef.id });
    if (!creditResult || creditResult.refused) {
      /* ✅ mission audit — données produit invalides → AUCUN crédit, AUCUN
         statut « granted » : le verrou est relâché (retour « pending » par le
         filet de activateCheckout) et l'anomalie est explicite pour reprise
         manuelle par l'exploitation. */
      throw new Error('credits_grant_refused:' + ((creditResult && creditResult.code) || 'no_result') + ':' + pendingRef.id);
    }

    await userRef.collection('purchases').doc(pendingRef.id).set({
      kind: 'credits',
      productId: pending.productId || null,
      title: pending.productTitle || null,
      credits: creditsAmount,
      creditPage: creditPage || 'global',
      validityDays,
      amount: paidAmount,
      status: 'granted',
      grantedAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(creditResult.expiryMs)
    });
    await pendingRef.update({
      status: 'processed',
      processedAt: FieldValue.serverTimestamp(),
      paidAmount,
      processedVia: meta.processedVia || 'webhook'
    });
    console.log('✅ Crédits ajoutés pour', pending.uid, `(+${creditsAmount}, réserve ${creditPage || 'globale'}, solde ${creditResult.credits}, ${paidAmount} XOF)`);
  } else {
    // ═══ ABONNEMENT (flux historique) + purchase ═══
    /* ✅ v10.19 — fin = MINUIT PILE (heure du Niger) du jour anniversaire :
       pris le 23 → couvre jusqu'au 22 inclus, expiré dès 00:00 du 23.
       (L'ancienne formule conservait l'heure d'activation et utilisait
       l'horloge UTC du serveur → fin en pleine journée du 23.) */
    const endDate = subscriptionEndDateFrom(now, pending.plan);

    const batch = db.batch();
    batch.update(userRef, {
      subscriptionStatus: 'active',
      premium: true,
      isUnlocked: true,
      subscriptionPlan: pending.plan,
      subscriptionStartDate: Timestamp.fromDate(now),
      subscriptionEndDate: Timestamp.fromDate(endDate),
      saspayTransactionId: meta.transactionId || null,
      saspayReference: pendingRef.id,
      saspayAmountPaid: paidAmount,
      subscriptionPaidAt: FieldValue.serverTimestamp(),
      // ✅ v8.55a — clôt la demande manuelle éventuelle : l'écran
      // « en attente » d'abonnement.html ne doit plus s'afficher.
      manualPaymentRequest: {
        status: 'processed',
        processedVia: 'saspay_webhook',
        processedAt: now.toISOString(),
        reference: pendingRef.id
      }
    });
    batch.update(pendingRef, {
      status: 'processed',
      processedAt: FieldValue.serverTimestamp(),
      paidAmount,
      processedVia: meta.processedVia || 'webhook'
    });
    // ⚡ historique « Ma bibliothèque » (Marketplace)
    batch.set(userRef.collection('purchases').doc(pendingRef.id), {
      kind: 'subscription',
      plan: pending.plan || null,
      amount: paidAmount,
      status: 'granted',
      grantedAt: FieldValue.serverTimestamp(),
      endsAt: Timestamp.fromDate(endDate)
    });
    await batch.commit();

    console.log('✅ Abonnement activé pour', pending.uid, `(${pending.plan}, ${paidAmount} XOF)`);
  }

  // ⚡ CONVERSION PARRAINAGE : créditer la commission de l'ambassadeur
  // ✅ v9.5 — modèle de la vidéo : 10 % sur le PREMIER abonnement du
  // filleul, 20 % sur les RENOUVELLEMENTS (le doc referrals/{uid} garde
  // l'historique — status « converted » = déjà converti une fois).
  try {
    const freshSnap = await userRef.get();
    const referredBy = freshSnap.data()?.referredBy;
    if (referredBy && typeof referredBy === 'string') {
      const ambSnap = await db.collection('ambassadors')
        .where('code', '==', referredBy).limit(1).get();
      if (!ambSnap.empty) {
        const ambDoc = ambSnap.docs[0];
        const referralRef = db.collection('referrals').doc(pending.uid);
        const referralSnap = await referralRef.get();
        const alreadyConverted = referralSnap.exists && referralSnap.data()?.status === 'converted';
        const rate = alreadyConverted ? REFERRAL_COMMISSION_RENEWAL : REFERRAL_COMMISSION_RATE;
        const commission = Math.round(paidAmount * rate);
        const batchRef = db.batch();
        if (referralSnap.exists) {
          batchRef.update(referralRef, {
            status: 'converted',
            convertedAt: FieldValue.serverTimestamp(),
            amountPaid: paidAmount,
            amountPaidTotal: FieldValue.increment(paidAmount),
            commissionEarned: FieldValue.increment(commission),
            payments: FieldValue.increment(1),
            commissionRate: rate
          });
        }
        batchRef.update(ambDoc.ref, {
          'stats.converted': alreadyConverted ? FieldValue.increment(0) : FieldValue.increment(1),
          earnings: FieldValue.increment(commission),
          totalEarned: FieldValue.increment(commission),
          updatedAt: FieldValue.serverTimestamp()
        });
        await batchRef.commit();
        console.log('👑 Conversion parrainage :', pending.uid, '→', referredBy,
          `(${alreadyConverted ? 'renouvellement 20 %' : 'premier 10 %'}) +${commission} F`);
      }
    }
  } catch (refError) {
    console.warn('👑 Parrainage (non bloquant) :', refError.message);
  }

  // ⚡ v8.60a — AVIS PROPRIÉTAIRE : alerte Telegram instantanée à chaque
  // paiement confirmé (canal webhook OU vérification serveur). Strictement
  // non bloquant : une panne Telegram n'affecte jamais l'activation.
  try {
    const u = userSnap.data() || {};
    const nom = escapeMarkdown(u.fullName || u.firstName || 'Élève ARVEXA');
    const email = u.email ? escapeMarkdown(u.email) : '';
    const PAGE_LABELS = { resume: 'Résumés', chat: 'Questionnaires / Discussion', exam: 'Examens', flash: 'Flash Cards' }; /* ✅ mission FINALE — « flash » ajouté (notifications) */
    const detail = pending.kind === 'credits'
      ? `Pack ${creditPage ? PAGE_LABELS[creditPage] : 'de requêtes'} \(+${Math.max(1, Math.floor(Number(pending.credits) || 0))} requêtes\)`
      : `Abonnement ${pending.plan === 'annual' ? 'annuel' : 'mensuel'}`;
    const texte = [
      '💰 *NOUVEAU PAIEMENT ARVEXA*',
      '',
      `📦 *Article :* ${detail}`,
      `💵 *Montant :* ${Math.round(paidAmount).toLocaleString('fr\-FR')} FCFA`,
      `🧾 *Référence :* \`${pendingRef.id}\``,
      `👤 *Utilisateur :* ${nom}${email ? ` \(${email}\)` : ''}`,
      `📡 *Canal :* ${escapeMarkdown(meta.processedVia || 'webhook')}`
    ].join('\n');
    await notifyTelegramBestEffort(texte);
  } catch (tgError) {
    console.warn('📢 Alerte paiement (non bloquant) :', tgError.message);
  }

  // ⚡ v8.61a — SAUVEGARDE CRITIQUE (demande du propriétaire : « créer une
  // autre base de données qui va nous permettre de stocker les données
  // strictement importantes en cas de panne ») : chaque paiement confirmé
  // est dupliqué dans la collection racine `criticalLog` (à l'écart des
  // documents utilisateurs) AVEC des horodatages ISO lisibles même hors
  // Firestore. Redondances en place :
  //   1. users/{uid}/purchases/{ref}   (historique élève)
  //   2. criticalLog/{kind}/{ref}      (miroir opérationnel)
  //   3. saspayPendingCheckouts/{ref}  (état du canal de paiement)
  //   4. Telegram (canal EXTERNE — survit à une panne Firebase totale)
  try {
    const u0 = userSnap.data() || {};
    await db.collection('criticalLog').doc(pending.kind === 'credits' ? 'credits' : 'subscriptions')
      .collection('events').doc(pendingRef.id).set({
        reference: pendingRef.id,
        kind: pending.kind || 'subscription',
        uid: pending.uid,
        userLabel: u0.fullName || u0.firstName || null,
        email: u0.email || null,
        plan: pending.plan || null,
        productId: pending.productId || null,
        productTitle: pending.productTitle || null,
        credits: pending.credits || null,
        creditPage: pending.creditPage || null,
        amount: paidAmount,
        isoDate: now.toISOString(),
        processedVia: meta.processedVia || 'webhook',
        transactionId: meta.transactionId || null,
        backupWrittenAt: now.toISOString()
      });
  } catch (mirrorError) {
    console.warn('💾 Miroir criticalLog (non bloquant) :', mirrorError.message);
  }

  return { activated: true, kind: pending.kind };
}
