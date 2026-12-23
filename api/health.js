// api/health.js
// ✅ Diagnostic de configuration — ajouté le 2026-10-26
// ✅ v10.16 — SÉCURISATION COMPLÈTE (audit P0, demande du directeur technique) :
//
//   RÈGLE UNIQUE DÈS MAINTENANT :
//   L'endpoint PUBLIC « /api/health » ne fournit QUE des informations de
//   disponibilité NON SENSIBLES, strictement en lecture seule :
//     - présence booléenne des variables d'environnement critiques ;
//     - fonctionnement réel de l'initialisation Firebase admin.
//   AUCUNE donnée interne (message d'erreur brut, jeton, clé, release) n'est
//   renvoyée à un visiteur anonyme.
//
//   DIAGNOSTICS AVANCÉS — réservés aux ADMINISTRATEURS :
//   Chaque requête avancée doit porter « Authorization: Bearer <Firebase
//   ID token> » ; le jeton est vérifié côté serveur (verifyIdToken) ET le
//   rôle admin est relu dans Firestore (users/{uid}.role == 'admin' — même
//   définition que les règles Firestore). Sans cela → 401/403.
//     ?providers=1  — banc d'essai RÉEL des fournisseurs IA (consomme un
//                     ping minimal de QUOTA chez chaque fournisseur → réservé
//                     admin, avertissement inclus dans la réponse) ;
//     ?fsprobe=1    — sonde Firestore lecture + écriture sur une donnée de
//                     test IDENTIFIABLE (« admin-probe-<horodatage> ») puis
//                     SUPPRIMÉE immédiatement (donnée nettoyable, jamais
//                     une écriture de production) ;
//     ?rulesinfo=1  — inspection LECTURE SEULE de la release cloud.firestore
//                     et du ruleset actif (comparaison live ↔ dépôt) ;
//     ?oauthtest=1  — banc d'essai OAuth jwt-bearer (jamais la valeur des
//                     jetons : uniquement leur présence).
//
//   ❌ RETIRÉ DÉFINITIVEMENT : « ?deployrules=1 » (déploiement des règles
//   Firestore). Aucun visiteur — même administrateur via cette route — ne
//   peut plus modifier la release « cloud.firestore » depuis un endpoint
//   HTTP : le déploiement des règles redevient une opération administrative
//   MANUELLE séparée (CLI/API Firebase, par le propriétaire). La route
//   répond désormais 403 systématiquement.
//
//   ✅ Tous les appels HTTP vérifient leur statut (res.ok) avant exploitation.
//   ✅ Aucune clé API, aucun jeton, aucun secret n'est jamais renvoyé.

function resolveSiteUrl(req) {
  const envOrigin = (process.env.APP_ORIGIN || '').trim().replace(/\/+$/, '');
  if (envOrigin) return envOrigin.startsWith('http') ? envOrigin : `https://${envOrigin}`;
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : 'https://arvexa-academy.vercel.app';
}

// ─── Initialisation Firebase admin partagée (même logique que les API) ───
let _adminCache = null;
let _adminError = null;
async function getAdmin() {
  if (_adminCache) return _adminCache;
  if (_adminError) throw _adminError;
  const raw = (process.env.FIREBASE_ADMIN_CREDENTIALS
           || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) throw new Error('FIREBASE_ADMIN_CREDENTIALS absente');
  let sa;
  try { sa = JSON.parse(raw); }
  catch (e) { sa = JSON.parse(raw.replace(/\\n/g, '\n')); }
  if (!sa || !sa.project_id || !sa.private_key || !sa.client_email) {
    throw new Error('Service account incomplet');
  }
  const { initializeApp, cert, getApps } = await import('firebase-admin/app');
  if (!getApps().length) initializeApp({ credential: cert(sa) });
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  _adminCache = { db: getFirestore(), auth: getAuth() };
  return _adminCache;
}

// ─── Vérification ADMIN côté serveur (audit P0) ───
// Jeton Firebase (Bearer) vérifié par verifyIdToken + rôle relu dans
// users/{uid}.role — la MÊME définition d'admin que firestore.rules.
// Ne renvoie JAMAIS le contenu du jeton ni les données du profil.
async function verifyAdmin(req) {
  const authorization = String(req.headers.authorization || '');
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: false, code: 'auth_requise' };
  let decoded;
  try {
    const { auth } = await getAdmin();
    decoded = await auth.verifyIdToken(match[1]);
  } catch (e) {
    return { ok: false, code: 'jeton_invalide' };
  }
  try {
    const { db } = await getAdmin();
    const snap = await db.collection('users').doc(decoded.uid).get();
    const role = snap.exists ? String(snap.data()?.role || '') : '';
    if (role !== 'admin') return { ok: false, code: 'acces_reserve' };
  } catch (e) {
    return { ok: false, code: 'acces_reserve' };
  }
  return { ok: true, uid: decoded.uid };
}

// ─── Sonde générique compatible OpenAI (un ping minimal par fournisseur) ───
const probe = async (endpoint, model, key, extraHeaders) => {
  if (!key) return { configured: false };
  const t0 = Date.now();
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`,
        'User-Agent': 'ARVEXA-School/1.0 (health probe)',
        ...(extraHeaders || {})
      },
      body: JSON.stringify({
        model,
        max_tokens: 220,
        messages: [{ role: 'user', content: 'Réponds uniquement : OK' }]
      }),
      signal: ctrl.signal
    });
    if (!r.ok) {
      // ✅ v10.16 — statut HTTP vérifié AVANT toute exploitation du corps
      const raw = await r.text();
      let d = null;
      try { d = JSON.parse(raw); } catch (e) {}
      const msg = (d && d.error && d.error.message) || `HTTP ${r.status}`;
      // ⚠️ le corps d'erreur est tronqué et NE contient jamais de clé :
      // on ne renvoie que le message d'erreur du fournisseur.
      return { configured: true, ok: false, status: r.status, error: String(msg).slice(0, 160), ms: Date.now() - t0 };
    }
    const raw = await r.text();
    let d = null;
    try { d = JSON.parse(raw); } catch (e) {}
    const msg0 = (d && d.choices && d.choices[0] && d.choices[0].message) || {};
    const content = String(msg0.content || '').trim();
    const hasReasoning = Boolean(msg0.reasoning || (d.choices && d.choices[0] && d.choices[0].finish_reason));
    return {
      configured: true,
      ok: content.length > 0,
      contentPreview: content.slice(0, 24) || '(vide)',
      finishReason: (d.choices && d.choices[0] && d.choices[0].finish_reason) || null,
      ms: Date.now() - t0,
      _dbg: content.length > 0 ? undefined : (hasReasoning ? 'content vide mais finish_reason présent' : String(raw || '').slice(0, 120))
    };
  } catch (e) {
    return { configured: true, ok: false, error: e.name === 'AbortError' ? 'timeout 15s' : (e.message || 'erreur réseau'), ms: Date.now() - t0 };
  } finally { clearTimeout(to); }
};

// ─── Sonde Gemini (convention generateContent, même que api/exam.js) ───
const probeGemini = async () => {
  if (!process.env.GEMINI_API_KEY) return { configured: false };
  const t0g = Date.now();
  const ctrlg = new AbortController();
  const tog = setTimeout(() => ctrlg.abort(), 15000);
  try {
    const rg = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-lite-latest:generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Réponds OK.' }] }], generationConfig: { maxOutputTokens: 16, temperature: 0 } }),
      signal: ctrlg.signal
    });
    if (!rg.ok) {
      // ✅ v10.16 — statut vérifié avant lecture du corps
      await rg.json().catch(() => null);
      return { configured: true, ok: false, status: rg.status, ms: Date.now() - t0g };
    }
    const dg = await rg.json().catch(() => null);
    const parts = (dg && dg.candidates && dg.candidates[0] && dg.candidates[0].content && dg.candidates[0].content.parts) || [];
    const txtg = parts.map((p) => (p && typeof p.text === 'string') ? p.text : '').join('');
    return { configured: true, ok: !!String(txtg).trim(), status: rg.status, ms: Date.now() - t0g };
  } catch (eg) {
    return { configured: true, ok: false, error: eg.name === 'AbortError' ? 'timeout 15s' : (eg.message || 'erreur réseau'), ms: Date.now() - t0g };
  } finally { clearTimeout(tog); }
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', resolveSiteUrl(req));
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const q = (name) => String((req.query && req.query[name]) || '') === '1'
    || String(req.url || '').includes(`${name}=1`);

  /* ❌ v10.16 — P0 SÉCURITÉ : « deployrules » est RETIRÉ de l'endpoint public.
     Aucune requête HTTP ne peut plus créer un ruleset Firebase ni modifier la
     release « cloud.firestore ». Réponse systématique, AVANT tout diagnostic :
     le déploiement des règles redevient une opération administrative MANUELLE. */
  if (q('deployrules')) {
    return res.status(403).json({
      error: 'route_retiree',
      message: 'Le déploiement des règles Firestore n\'est plus disponible depuis /api/health. Cette opération est désormais manuelle et réservée au propriétaire (CLI Firebase / console).'
    });
  }

  const advanced = q('providers') || q('fsprobe') || q('rulesinfo') || q('oauthtest');

  // ─── 1) Vérifications booléennes (public, non sensible) ───
  const checks = {
    firebaseAdminCredentials: !!(process.env.FIREBASE_ADMIN_CREDENTIALS || process.env.FIREBASE_SERVICE_ACCOUNT),
    saspayApiKey: !!process.env.SASPAY_API_KEY,
    saspayWebhookSecret: !!process.env.SASPAY_WEBHOOK_SECRET,
    groqKey: !!process.env.GROQ_API_KEY,
    kadoKey: !!process.env.KADO_API_KEY,
    cloudflareKey: !!(process.env.CLOUDFLARE_API_KEY && process.env.CLOUDFLARE_ACCOUNT_ID),
    openrouterKey: !!process.env.OPENROUTER_API_KEY,
    mistralKey: !!process.env.MISTRAL_API_KEY,
    geminiKey: !!process.env.GEMINI_API_KEY,
    cronSecret: !!process.env.CRON_SECRET,
    telegramBot: !!(process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_CHAT_ID)
  };

  // ─── 2) Test réel d'initialisation de Firebase admin (lecture seule) ───
  let firebaseWorks = false;
  let firebasePublicError = null;
  let firebaseDetail = null; // réservé ADMIN
  if (checks.firebaseAdminCredentials) {
    try {
      await getAdmin();
      firebaseWorks = true;
    } catch (e) {
      firebaseDetail = String(e.message || 'unknown').slice(0, 200);
      firebasePublicError = 'initialisation impossible';
    }
  } else {
    firebasePublicError = 'FIREBASE_ADMIN_CREDENTIALS absente';
    firebaseDetail = firebasePublicError;
  }

  const allCriticalOk = checks.firebaseAdminCredentials && checks.saspayApiKey
    && checks.saspayWebhookSecret && firebaseWorks;

  // ─── 3) Diagnostics avancés → ADMIN OBLIGATOIRE (audit P0) ───
  let admin = null;
  let providers = null;
  let fsProbe = null;
  let rulesInfo = null;
  let oauthTest = null;

  if (advanced) {
    const verdict = await verifyAdmin(req);
    if (!verdict.ok) {
      const status = verdict.code === 'auth_requise' || verdict.code === 'jeton_invalide' ? 401 : 403;
      return res.status(status).json({
        error: verdict.code,
        message: 'Les diagnostics avancés (/api/health?providers|fsprobe|rulesinfo|oauthtest=1) sont réservés aux administrateurs : fournir « Authorization: Bearer <jeton Firebase> » d\'un compte dont users/{uid}.role == "admin".'
      });
    }

    // ✅ ?providers=1 — banc d'essai RÉEL de chaque fournisseur IA.
    // ⚠️ Chaque sonde envoie UN ping minimal au fournisseur → consomme un
    // peu de QUOTA. Réservé admin ; l'avertissement est rappelé en réponse.
    if (q('providers')) {
      const candidates = [process.env.MISTRAL_MODEL, 'mistral-small-latest', 'open-mistral-nemo', 'ministral-8b-latest']
        .filter(Boolean).filter((m, i, a) => a.indexOf(m) === i);
      const mistralResults = {};
      for (const model of candidates) {
        mistralResults[model] = await probe('https://api.mistral.ai/v1/chat/completions', model, process.env.MISTRAL_API_KEY);
        if (mistralResults[model].ok) break;
      }
      providers = {
        /* ✅ v10.16 — KADO + CLOUDFLARE enfin couverts par le diagnostic :
           ce sont les DEUX PREMIERS fournisseurs de la chaîne réelle
           (api/progress.js getProviders) mais l'ancien banc d'essai ne les
           testait pas. Aucun identifiant de modèle inventé : ce sont
           exactement ceux de getProviders(). */
        kado: await probe('https://api.kado.so/v1/chat/completions', process.env.KADO_MODEL || 'kado', process.env.KADO_API_KEY, { safety_identifier: 'arvexa-school' }),
        cloudflare: (process.env.CLOUDFLARE_API_KEY && process.env.CLOUDFLARE_ACCOUNT_ID)
          ? await probe('https://api.cloudflare.com/client/v4/accounts/' + process.env.CLOUDFLARE_ACCOUNT_ID + '/ai/v1/chat/completions',
              process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
              process.env.CLOUDFLARE_API_KEY)
          : { configured: false },
        groq: await probe('https://api.groq.com/openai/v1/chat/completions', process.env.GROQ_MODEL || 'openai/gpt-oss-120b', process.env.GROQ_API_KEY),
        /* ✅ v10.2 — sonde du modèle VISION réel de Groq (qwen3.8-27b) : un
           404 ici = OCR Groq en panne, visible en un coup d'œil. */
        groqVision: await probe('https://api.groq.com/openai/v1/chat/completions', 'qwen/qwen3.8-27b', process.env.GROQ_API_KEY),
        // ✅ v8.65a — la sonde teste la VRAIE chaîne :free
        openrouter: await probe('https://openrouter.ai/api/v1/chat/completions', process.env.OPENROUTER_MODEL || 'particle-ai/particle-1:free', process.env.OPENROUTER_API_KEY, {
          'HTTP-Referer': (process.env.APP_ORIGIN || '').startsWith('http') ? process.env.APP_ORIGIN : 'https://arvexa-academy.vercel.app',
          'X-Title': 'ARVEXA Notebook'
        }),
        mistral: mistralResults,
        /* ✅ v8.82 — résolution de la promesse Gemini (async IIFE → await) */
        gemini: await probeGemini()
      };
    }

    // ✅ ?fsprobe=1 — sonde Firestore RÉELLE, réservée admin.
    // Lecture du doc technique + écriture sur une donnée de test
    // IDENTIFIABLE puis SUPPRESSION immédiate (donnée nettoyable : aucune
    // donnée de production n'est touchée).
    if (q('fsprobe') && firebaseWorks) {
      fsProbe = { read: null, write: null };
      try {
        const { db } = await getAdmin();
        try {
          const snap = await db.collection('_arvexa_probe').doc('health').get();
          fsProbe.read = { ok: true, exists: snap.exists };
        } catch (e) {
          fsProbe.read = { ok: false, code: e.code || null };
        }
        const probeDocId = `admin-probe-${Date.now()}`;
        try {
          await db.collection('_arvexa_probe').doc(probeDocId).set({
            note: 'sonde admin /api/health?fsprobe=1 — doc jetable',
            at: new Date().toISOString()
          });
          try { await db.collection('_arvexa_probe').doc(probeDocId).delete(); } catch (delErr) {
            fsProbe.write = { ok: true, cleaned: false, docId: probeDocId };
          }
          if (!fsProbe.write) fsProbe.write = { ok: true, cleaned: true, docId: probeDocId };
        } catch (e) {
          fsProbe.write = { ok: false, code: e.code || null };
        }
      } catch (e) {
        fsProbe = { error: 'sonde indisponible' };
      }
    }

    // ✅ ?rulesinfo=1 — inspection LECTURE SEULE des règles live (admin).
    // Tous les statuts HTTP sont vérifiés ; le jeton OAuth n'est jamais
    // renvoyé ; le raw de la ressource Release n'est plus exposé.
    if (q('rulesinfo') && firebaseWorks) {
      try {
        const sa = (process.env.FIREBASE_ADMIN_CREDENTIALS || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
        let sar;
        try { sar = JSON.parse(sa); } catch (e) { sar = JSON.parse(sa.replace(/\\n/g, '\n')); }
        if (!sar || !sar.project_id || !sar.private_key || !sar.client_email) {
          throw new Error('service account incomplet');
        }
        const crypto = await import('crypto');
        const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        const now = Math.floor(Date.now() / 1000);
        const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
        const body = b64u(JSON.stringify({
          iss: sar.client_email,
          scope: 'https://www.googleapis.com/auth/cloud-platform',
          aud: 'https://oauth2.googleapis.com/token',
          iat: now,
          exp: now + 3600
        }));
        const signer = crypto.createSign('RSA-SHA256');
        signer.update(head + '.' + body);
        const sig = b64u(signer.sign(sar.private_key));
        const tokRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: head + '.' + body + '.' + sig
          })
        });
        const tokJson = await tokRes.json().catch(() => ({}));
        // ✅ v10.16 — statut vérifié ; message d'erreur SANS jeton ni secret
        if (!tokRes.ok || !tokJson.access_token) {
          throw new Error(`oauth indisponible (HTTP ${tokRes.status}${tokJson.error ? ', ' + tokJson.error : ''})`);
        }
        const H = { Authorization: 'Bearer ' + tokJson.access_token };
        const PID = sar.project_id;
        const relRes = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PID}/releases/cloud.firestore`, { headers: H });
        const relJson = await relRes.json().catch(() => ({}));
        if (!relRes.ok) throw new Error(`releases.get: HTTP ${relRes.status}`);
        const rsName = relJson.rulesetName || relJson.ruleset_name || '';
        const rsRes = await fetch(`https://firebaserules.googleapis.com/v1/${rsName}`, { headers: H });
        const rsJson = await rsRes.json().catch(() => ({}));
        // ✅ v10.16 — statut du ruleset vérifié avant exploitation du contenu
        if (!rsRes.ok) throw new Error(`rulesets.get: HTTP ${rsRes.status}`);
        const src = (rsJson.source && rsJson.source.files && rsJson.source.files[0] && rsJson.source.files[0].content) || '';
        rulesInfo = {
          ok: true,
          release: relJson.name || 'projects/' + PID + '/releases/cloud.firestore',
          ruleset: rsName,
          updateTime: relJson.updateTime || null,
          rules: src
        };
      } catch (e) {
        rulesInfo = { ok: false, error: String(e.message || e).slice(0, 200) };
      }
    }

    // ✅ ?oauthtest=1 — banc d'essai OAuth (admin) : uniquement la PRÉSENCE
    // d'un access_token, jamais sa valeur ni celle d'un quelconque secret.
    if (q('oauthtest') && firebaseWorks) {
      oauthTest = {};
      try {
        const sa3 = (process.env.FIREBASE_ADMIN_CREDENTIALS || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
        let sar3;
        try { sar3 = JSON.parse(sa3); } catch (e) { sar3 = JSON.parse(sa3.replace(/\\n/g, '\n')); }
        const crypto3 = await import('crypto');
        const b64u3 = (buf) => Buffer.from(buf).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        const now3 = Math.floor(Date.now() / 1000);
        const makeJwt = (claims) => {
          const h = b64u3(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
          const b = b64u3(JSON.stringify(claims));
          const s3 = crypto3.createSign('RSA-SHA256');
          s3.update(h + '.' + b);
          return h + '.' + b + '.' + b64u3(s3.sign(sar3.private_key));
        };
        const tryVariant = async (label, claims, extraBody) => {
          try {
            const res3 = await fetch('https://oauth2.googleapis.com/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams(Object.assign({
                grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                assertion: makeJwt(claims)
              }, extraBody || {}))
            });
            const j3 = await res3.json().catch(() => ({}));
            oauthTest[label] = {
              status: res3.status,
              hasAccessToken: !!j3.access_token,
              err: String(j3.error || '') || undefined,
              desc: String(j3.error_description || '').slice(0, 140) || undefined
            };
          } catch (e3) {
            oauthTest[label] = { error: String(e3.message || e3).slice(0, 160) };
          }
        };
        const CP = 'https://www.googleapis.com/auth/cloud-platform';
        const FB = 'https://www.googleapis.com/auth/firebase.platform';
        await tryVariant('v1_jwt_scope_2', { iss: sar3.client_email, scope: CP + ' ' + FB, aud: 'https://oauth2.googleapis.com/token', iat: now3, exp: now3 + 3600 });
        await tryVariant('v2_jwt_scope_cp', { iss: sar3.client_email, scope: CP, aud: 'https://oauth2.googleapis.com/token', iat: now3, exp: now3 + 3600 });
        await tryVariant('v3_body_scope', { iss: sar3.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now3, exp: now3 + 3600 }, { scope: CP });
      } catch (e) {
        oauthTest = { fatal: String(e.message || e).slice(0, 200) };
      }
    }

    // Réponse ADMIN : les blocs avancés ne sont JAMAIS mélangés à la réponse
    // publique — un visiteur anonyme ne verra jamais ces champs.
    admin = {
      uidPrefix: String(verdict.uid || '').slice(0, 8) + '…',
      firebase: { works: firebaseWorks, detail: firebaseDetail },
      models: {
        kado: process.env.KADO_MODEL || 'kado',
        cloudflare: process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        groq: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        openrouter: process.env.OPENROUTER_MODEL || 'particle-ai/particle-1:free',
        mistral: process.env.MISTRAL_MODEL || 'mistral-large-latest'
      },
      quotaWarning: providers
        ? 'Chaque sonde a envoyé un ping réel au fournisseur correspondant (consommation de quota minimale mais réelle).'
        : undefined
    };
  }

  return res.status(200).json({
    ok: allCriticalOk,
    time: new Date().toISOString(),
    firebase: { works: firebaseWorks, error: firebasePublicError },
    env: checks
    ,/* ✅ v10.16 — blocs avancés : présents UNIQUEMENT si le porteur est un
         administrateur vérifié côté serveur (sinon la requête a déjà été
         close en 401/403 ci-dessus). */
    ...(admin ? {
      admin,
      providers,
      fsProbe,
      rulesInfo,
      oauthTest
    } : {})
  });
}
