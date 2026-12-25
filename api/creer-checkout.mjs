// api/creer-checkout.mjs
// 🔒 Version sécurisée (v2) :
//  - Le montant est TOUJOURS calculé côté serveur (clientAmount ignoré/supprimé)
//  - Remises promo plafonnées (-90 % max) et code sanitisé
//  - Le checkout est enregistré côté serveur (saspayPendingCheckouts) :
//    le webhook vérifie montant + plan contre cette référence avant d'activer
// ✅ v8.77a — CATALOGUE SERVEUR DES PACKS (retapage Marketplace) : les offres
//  Résumé / Examens / Flash Cards sont définies ICI, prix et quantités
//  imposés par le serveur (jamais par le client). La boutique passe un
//  simple `packId` ; le montant, les crédits, la validité et la réserve
//  cible (creditPage) viennent exclusivement de ce catalogue.

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth'; /* ✅ v8.69a — auth du checkout */

// ⚡ v1.1 — prix mensuel porté de 2 000 à 3 000 FCFA (décision propriétaire),
// annuel inchangé (18 000 F = l'offre mise en avant).
const PRICES = { monthly: 3000, annual: 18000 };
const BASE = 'https://api.saspay.me/api/v1';

// ✅ v8.77a — GRILLE DES PACKS (demande du propriétaire) :
//   Résumé    : 300 F → 1 requête · 700 F → 5 requêtes · 1 500 F → 12 requêtes
//   Examens   : 350 F → 1 requête · 750 F → 5 requêtes · 1 500 F → 10 requêtes
//   Flash     : 200 F → 1 requête · 500 F → 5 requêtes · 1 000 F → 12 requêtes
// 1 requête = TOUT le processus (résumé complet / épreuve + correction /
// paquet de flash cards). Validité 30 jours, réserve dédiée par page.
const CREDIT_PACKS = {
  'resume-1':  { title: 'Résumé · 1 requête',     credits: 1,  validityDays: 30, price: 300,  creditPage: 'resume' },
  'resume-5':  { title: 'Résumé · 5 requêtes',    credits: 5,  validityDays: 30, price: 700,  creditPage: 'resume' },
  'resume-12': { title: 'Résumé · 12 requêtes',   credits: 12, validityDays: 30, price: 1500, creditPage: 'resume' },
  'exam-1':    { title: 'Examen · 1 requête',     credits: 1,  validityDays: 30, price: 350,  creditPage: 'exam' },
  'exam-5':    { title: 'Examen · 5 requêtes',    credits: 5,  validityDays: 30, price: 750,  creditPage: 'exam' },
  'exam-10':   { title: 'Examen · 10 requêtes',   credits: 10, validityDays: 30, price: 1500, creditPage: 'exam' },
  'flash-1':   { title: 'Flash Cards · 1 requête',  credits: 1,  validityDays: 30, price: 200,  creditPage: 'flash' },
  'flash-5':   { title: 'Flash Cards · 5 requêtes', credits: 5,  validityDays: 30, price: 500,  creditPage: 'flash' },
  'flash-12':  { title: 'Flash Cards · 12 requêtes', credits: 12, validityDays: 30, price: 1000, creditPage: 'flash' }
};

// ✅ FIX (2026-10-26) — SITE_URL n'est plus codée en dur : l'ancien domaine
// arvexaschool.vercel.app est mort (404), ce qui cassait success_url,
// cancel_url et surtout webhook_url (SasPay ne pouvait plus joindre le
// webhook → abonnement jamais activé). L'origine est maintenant déduite
// de la requête (x-forwarded-host), avec APP_ORIGIN en priorité.
function resolveSiteUrl(req) {
  const envOrigin = (process.env.APP_ORIGIN || '').trim().replace(/\/+$/, '');
  if (envOrigin) {
    return envOrigin.startsWith('http') ? envOrigin : `https://${envOrigin}`;
  }
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (host) return `${proto}://${host}`;
  // ✅ v8.55a — repli sur le domaine vivant (l'ancien arvexaschool.vercel.app est mort)
  return 'https://arvexa-academy.vercel.app';
}

// ✅ FIX CRITIQUE (2026-10-26) — même correction que le webhook : init
// paresseuse + FIREBASE_ADMIN_CREDENTIALS (la variable réellement présente
// dans Vercel, comme les autres API) au lieu de FIREBASE_SERVICE_ACCOUNT
// (inexistante). Sans ça, la fonction crashait au chargement du module.
let _db = null;
let _initError = null;

function ensureFirebase() {
  if (_db) return _db;
  if (_initError) throw _initError;
  try {
    const raw = (process.env.FIREBASE_ADMIN_CREDENTIALS
             || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    if (!raw) throw new Error('FIREBASE_ADMIN_CREDENTIALS manquante dans Vercel');

    let sa;
    try { sa = JSON.parse(raw); }
    catch (e) {
      // Piège classique Vercel : clé privée collée avec \n littéraux
      sa = JSON.parse(raw.replace(/\\n/g, '\n'));
    }
    if (!sa || !sa.project_id || !sa.private_key || !sa.client_email) {
      throw new Error('Service account incomplet (project_id / private_key / client_email)');
    }

    if (!getApps().length) initializeApp({ credential: cert(sa) });
    _db = getFirestore();
    return _db;
  } catch (e) {
    _initError = e;
    throw e;
  }
}

export default async function handler(req, res) {
  const SITE_URL = resolveSiteUrl(req);
  res.setHeader('Access-Control-Allow-Origin', SITE_URL);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    // ✅ FIX — vérification de la config Firebase AVANT de contacter SasPay :
    // si elle est cassée, on refuse d'encaisser un paiement qui ne pourrait
    // jamais être activé par le webhook (fail-closed).
    let db;
    try {
      db = ensureFirebase();
    } catch (cfgErr) {
      console.error('🔴 Config Firebase admin invalide :', cfgErr.message);
      return res.status(500).json({
        error: 'server_config',
        detail: 'Paiement temporairement indisponible — contacte le support'
      });
    }

    // 🔒 clientAmount volontairement ignoré : seul le serveur décide du prix
    // ⚡ v1.1 — kind : 'subscription' (défaut) | 'credits' (packs Marketplace)
    // ✅ v8.77a — la boutique envoie `packId` (catalogue serveur) ; `productId`
    // (Firestore products) reste accepté pour la compatibilité des anciens packs.
    const { uid, plan, kind, productId, packId, promoCode, customerEmail, customerName } = req.body || {};
    const checkoutKind = kind === 'credits' ? 'credits' : 'subscription';

    // ✅ v8.69a — CHECKOUT AUTHENTIFIÉ (audit paiements P3) : l'uid vient du
    // JETON Firebase (Authorization: Bearer), plus jamais du body — un
    // malveillant ne peut plus créer de checkout pour autrui ni se créditiser.
    let authUid = null;
    try {
      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!bearer) {
        return res.status(401).json({ error: 'Connexion requise.' });
      }
      const decoded = await getAuth().verifyIdToken(bearer);
      authUid = decoded.uid;
    } catch (authErr) {
      console.error('🔴 creer-checkout : jeton invalide :', authErr.message);
      return res.status(401).json({ error: 'Session invalide — reconnecte-toi.' });
    }
    if (!authUid || authUid !== String(uid || '')) {
      return res.status(403).json({ error: 'Session et compte ne correspondent pas.' });
    }

    if (!uid) return res.status(400).json({ error: 'Champs manquants' });
    if (typeof uid !== 'string' || uid.length > 128) return res.status(400).json({ error: 'UID invalide' });

    let amount = 0;
    let planValue = null;
    let productInfo = null;

    if (checkoutKind === 'credits') {
      // ─── Pack de crédits : le prix vient TOUJOURS du serveur ───
      // ✅ v8.77a — priorité au catalogue serveur (packId) : la grille des
      // offres est imposée ICI ; Firestore products ne sert qu'aux anciens packs.
      const packKey = String(packId || '');
      if (packKey && Object.prototype.hasOwnProperty.call(CREDIT_PACKS, packKey)) {
        const pack = CREDIT_PACKS[packKey];
        amount = Math.round(Number(pack.price) || 0);
        productInfo = {
          productId: 'pack:' + packKey,
          title: String(pack.title).substring(0, 80),
          credits: Math.max(1, Math.floor(Number(pack.credits) || 0)),
          validityDays: Math.max(1, Math.floor(Number(pack.validityDays) || 30)),
          creditPage: pack.creditPage
        };
      } else {
        if (!productId || typeof productId !== 'string' || productId.length > 64) {
          return res.status(400).json({ error: 'Produit invalide' });
        }
        const productSnap = await db.collection('products').doc(productId).get();
        const product = productSnap.exists ? productSnap.data() : null;
        if (!product || product.status !== 'approved' || product.type !== 'credits') {
          return res.status(400).json({ error: 'Produit indisponible' });
        }
        amount = Math.round(Number(product.price) || 0);
        if (!amount || amount <= 0 || amount > 1000000) {
          return res.status(400).json({ error: 'Produit mal configuré' });
        }
        // ⚡ v8.64a — CRÉDITS PAR PAGE : la page cible du pack ('resume' | 'chat'
        // | 'exam' | 'flash') vient du produit Firestore, jamais du client.
        // null = réserve globale héritée (anciens packs Marketplace).
        // ✅ mission FINALE — VALIDATION STRICTE alignée sur activateCheckout :
        // absent ou explicitement null → réserve globale héritée (contrat
        // historique conservé) ; toute valeur fournie INCONNUE (chaîne vide,
        // page inconnue, nombre, objet) → REFUS « Produit mal configuré »
        // (fail-closed AVANT encaissement) — jamais de conversion silencieuse
        // en null. Pages identiques au catalogue serveur ci-dessus
        // (CREDIT_PACKS) et aux réserves acceptées par l'activation.
        const CHECKOUT_PAGES = ['resume', 'chat', 'exam', 'flash'];
        if (product.creditPage !== undefined && product.creditPage !== null
            && !CHECKOUT_PAGES.includes(product.creditPage)) {
          console.error('🔴 Produit', productId, ': creditPage inconnu (', JSON.stringify(product.creditPage), ') — checkout refusé, pack dédié jamais converti en global.');
          return res.status(400).json({ error: 'Produit mal configuré' });
        }
        productInfo = {
          productId,
          title: String(product.title || 'Pack').substring(0, 80),
          credits: Math.max(1, Math.floor(Number(product.credits) || 0)),
          validityDays: Math.max(1, Math.floor(Number(product.validityDays) || 30)),
          creditPage: (product.creditPage === undefined || product.creditPage === null)
            ? null
            : String(product.creditPage)
        };
      }
    } else {
      if (!plan) return res.status(400).json({ error: 'Champs manquants' });
      if (!PRICES[plan]) return res.status(400).json({ error: 'Plan invalide' });
      planValue = plan;
      amount = PRICES[plan];
    }

    let promoApplied = null;

    // 1. Vérification du code promo (lecture directe via SDK admin)
    if (promoCode && checkoutKind === 'subscription' && plan === 'annual') {
      try {
        const codeUpper = String(promoCode).toUpperCase().trim().replace(/[^A-Z0-9_-]/g, '');
        if (codeUpper && codeUpper.length <= 40) {
          const promoSnap = await db.collection('promoCodes').doc(codeUpper).get();
          if (promoSnap.exists) {
            const discount = Number(promoSnap.data()?.discount || 0);
            // 🔒 Plafond de sécurité : jamais plus de 90 % de remise
            if (discount > 0 && discount <= 90) {
              amount = Math.round(amount * (1 - discount / 100));
              promoApplied = { code: codeUpper, discount };
            }
          }
        }
      } catch (e) {
        console.warn('Erreur promo :', e.message);
      }
    }

    // 2. Référence générée côté serveur
    const reference = `ARV-${Date.now()}-${String(uid).slice(0, 6)}`;

    // ✅ v9.6 — 2bis. L'ENREGISTREMENT SERVEUR EST ÉCRIT AVANT L'APPEL SASPAY :
    //    si l'écriture Firestore échouait APRÈS création de session, l'élève
    //    pouvait payer sans aucun enregistrement → activation refusée pour
    //    toujours (fail-closed). Désormais le doc existe AVANT (status
    //    « creating ») : quel que soit ce qui arrive ensuite, la référence est
    //    traçable et le webhook / le cron la retrouvent.
    try {
      const batch = db.batch();
      batch.set(db.collection('saspayPendingCheckouts').doc(reference), {
        uid,
        kind: checkoutKind,
        plan: planValue,
        productId: productInfo ? productInfo.productId : null,
        productTitle: productInfo ? productInfo.title : null,
        credits: productInfo ? productInfo.credits : null,
        validityDays: productInfo ? productInfo.validityDays : null,
        creditPage: productInfo ? (productInfo.creditPage || null) : null,
        amount,
        saspaySessionId: null,
        promo: promoApplied ? promoApplied.code : null,
        status: 'creating',
        createdAt: FieldValue.serverTimestamp()
      });
      batch.set(db.collection('users').doc(uid), {
        saspayCheckoutReference: reference,
        saspayCheckoutStartedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      await batch.commit();
    } catch (e) {
      console.error('🔴 Écriture préalable Firestore impossible pour', reference, ':', e.message);
      return res.status(503).json({ error: 'Service momentanément indisponible — réessaie dans un instant.' });
    }

    // 3. Appel SasPay
    const API_KEY = process.env.SASPAY_API_KEY;
    if (!API_KEY) return res.status(500).json({ error: 'SASPAY_API_KEY manquante' });

    const payload = {
      amount,
      currency: 'XOF',
      country: 'NE', // Force le Niger
      reference,
      description: checkoutKind === 'credits'
        ? `Pack ARVEXA ${productInfo.title}${promoApplied ? ` (promo ${promoApplied.code})` : ''}`
        : `Abonnement ARVEXA ${planValue}${promoApplied ? ` (promo ${promoApplied.code})` : ''}`,
      customer_name: String(customerName || 'Élève ARVEXA').substring(0, 80),
      customer_email: String(customerEmail || 'eleve@arvexaschool.com').substring(0, 120),
      success_url: checkoutKind === 'credits'
        ? `${SITE_URL}/marketplace.html?statut=succes&ref=${reference}`
        : `${SITE_URL}/abonnement.html?statut=succes&ref=${reference}`,
      cancel_url: checkoutKind === 'credits'
        ? `${SITE_URL}/marketplace.html?statut=annule`
        : `${SITE_URL}/abonnement.html?statut=annule`,
      webhook_url: `${SITE_URL}/api/saspay-webhook`
    };

    const saspayRes = await fetch(`${BASE}/checkout-sessions/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${API_KEY}` },
      body: JSON.stringify(payload)
    });

    const responseText = await saspayRes.text();
    let data;
    try { data = JSON.parse(responseText); } catch (e) {
      /* ✅ v9.6 — session non créée : le doc pré-écrit est marqué « failed »
         (le cron le clôtura proprement) au lieu de rester « creating ». */
      try { await db.collection('saspayPendingCheckouts').doc(reference).update({ status: 'failed', failReason: 'saspay_non_json' }); } catch (e2) {}
      return res.status(500).json({ error: 'SasPay non-JSON', raw: responseText.substring(0, 300) });
    }

    if (!data.success) {
      try { await db.collection('saspayPendingCheckouts').doc(reference).update({ status: 'failed', failReason: 'saspay_error' }); } catch (e2) {}
      return res.status(500).json({ error: 'Erreur SasPay', sasPayRaw: data });
    }

    const checkoutUrl = data.data?.checkout_url || data.data?.payment_url || data.data?.url;
    if (!checkoutUrl) {
      try { await db.collection('saspayPendingCheckouts').doc(reference).update({ status: 'failed', failReason: 'url_absente' }); } catch (e2) {}
      return res.status(500).json({ error: 'URL absente', raw: data.data });
    }

    // 4. 🔒 MISE À JOUR de l'enregistrement serveur (créé AVANT l'appel) :
    //    session SasPay + passage à « pending ». Le webhook comparera le
    //    montant réellement payé à `amount`.
    try {
      const batch = db.batch();
      batch.update(db.collection('saspayPendingCheckouts').doc(reference), {
        saspaySessionId: data.data?.id || null,
        status: 'pending',
        updatedAt: FieldValue.serverTimestamp()
      });
      batch.set(db.collection('users').doc(uid), {
        saspayCheckoutReference: reference,
        saspayCheckoutSessionId: data.data?.id || null,
        saspayCheckoutStartedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      await batch.commit();
    } catch (e) {
      // Le doc pré-écrit reste en « creating » avec la référence : le cron
      // verifier-paiement le reprendra (il relit SasPay par référence) au
      // lieu d'un paiement orphelin.
      console.error('🔴 Mise à jour Firestore impossible pour', reference, ':', e.message);
    }

    return res.status(200).json({ ok: true, reference, checkoutUrl, amount, promoApplied });

  } catch (err) {
    console.error('Erreur:', err);
    return res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
}
