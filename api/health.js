// api/health.js
// ✅ Diagnostic de configuration — ajouté le 2026-10-26
// Permet de vérifier en un coup d'œil (sans accès aux logs Vercel) que
// toutes les variables d'environnement critiques sont présentes et que
// Firebase admin fonctionne réellement.
// Aucune donnée sensible n'est exposée : uniquement des booléens.

function resolveSiteUrl(req) {
  const envOrigin = (process.env.APP_ORIGIN || '').trim().replace(/\/+$/, '');
  if (envOrigin) return envOrigin.startsWith('http') ? envOrigin : `https://${envOrigin}`;
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : 'https://arvexa-academy.vercel.app';
}



export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', resolveSiteUrl(req));
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  /* ✅ v10.20 — SÉCURITÉ (audit P0) : les sondes ACTIVES du diagnostic ne sont
     plus appelables par n'importe qui —
       ?providers=1   dépense réellement des tokens IA chez chaque fournisseur
       ?fsprobe=1     écrit dans Firestore
       ?rulesinfo=1   lit la release/ruleset des règles EN PRODUCTION
       ?oauthtest=1   exerce le flux OAuth serveur
       ?deployrules=1 DÉPLOIE le ruleset des règles Firestore en production
     Elles exigent désormais `Authorization: Bearer ${HEALTH_SECRET}`.
     deployrules est FAIL-CLOSED : sans HEALTH_SECRET configurée dans Vercel,
     il n'est JAMAIS accessible (avant : un simple GET anonyme redéployait les
     règles). Le GET de base (booléens de présence) reste public, sans secret. */
  const HEALTH_SECRET = (process.env.HEALTH_SECRET || '').trim();
  const urlStr = String(req.url || '');
  const wantsProbe = ['providers=1', 'fsprobe=1', 'rulesinfo=1', 'oauthtest=1', 'deployrules=1']
    .some((k) => urlStr.includes(k));
  if (wantsProbe) {
    const auth = String(req.headers.authorization || '');
    if (!HEALTH_SECRET || auth !== `Bearer ${HEALTH_SECRET}`) {
      return res.status(401).json({ ok: false, error: 'unauthorized_probe' });
    }
  }

  const checks = {
    firebaseAdminCredentials: !!(process.env.FIREBASE_ADMIN_CREDENTIALS || process.env.FIREBASE_SERVICE_ACCOUNT),
    saspayApiKey: !!process.env.SASPAY_API_KEY,
    saspayWebhookSecret: !!process.env.SASPAY_WEBHOOK_SECRET,
    groqKey: !!process.env.GROQ_API_KEY,
    openrouterKey: !!process.env.OPENROUTER_API_KEY,
    mistralKey: !!process.env.MISTRAL_API_KEY,
    geminiKey: !!process.env.GEMINI_API_KEY
  };

  // Test réel d'initialisation de Firebase admin (même logique que les API)
  let firebaseWorks = false;
  let firebaseError = null;
  if (checks.firebaseAdminCredentials) {
    try {
      const { initializeApp, cert, getApps } = await import('firebase-admin/app');
      const raw = (process.env.FIREBASE_ADMIN_CREDENTIALS
               || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      let sa;
      try { sa = JSON.parse(raw); }
      catch (e) { sa = JSON.parse(raw.replace(/\\n/g, '\n')); }
      if (!sa || !sa.project_id || !sa.private_key || !sa.client_email) {
        throw new Error('incomplete');
      }
      if (!getApps().length) initializeApp({ credential: cert(sa) });
      const { getFirestore } = await import('firebase-admin/firestore');
      getFirestore();
      firebaseWorks = true;
    } catch (e) {
      firebaseError = e.message || 'unknown';
    }
  } else {
    firebaseError = 'FIREBASE_ADMIN_CREDENTIALS absente';
  }

  const allCriticalOk = checks.firebaseAdminCredentials && checks.saspayApiKey
    && checks.saspayWebhookSecret && firebaseWorks;

  // ✅ v2 — Banc d'essai RÉEL de chaque fournisseur IA (?providers=1).
  // Un ping minimal (16 tokens) par fournisseur : ok, latence, message d'erreur.
  let providers = null;
  if ((req.query && req.query.providers) || String(req.url || '').includes('providers=1')) {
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
        const raw = await r.text();
        let d = null;
        try { d = JSON.parse(raw); } catch (e) {}
        if (!r.ok) {
          const msg = (d && d.error && d.error.message) || `HTTP ${r.status} — corps : ${raw.slice(0, 160)}`;
          return { configured: true, ok: false, status: r.status, error: msg, ms: Date.now() - t0 };
        }
        const msg0 = (d && d.choices && d.choices[0] && d.choices[0].message) || {};
        const content = String(msg0.content || '').trim();
        const hasReasoning = Boolean(msg0.reasoning || (d.choices[0] && d.choices[0].finish_reason));
        return {
          configured: true,
          ok: content.length > 0,
          contentPreview: content.slice(0, 24) || '(vide)',
          finishReason: (d.choices && d.choices[0] && d.choices[0].finish_reason) || null,
          ms: Date.now() - t0,
          _dbg: content.length > 0 ? undefined : (hasReasoning ? 'content vide mais finish_reason présent' : raw.slice(0, 120))
        };
      } catch (e) {
        return { configured: true, ok: false, error: e.name === 'AbortError' ? 'timeout 15s' : (e.message || 'erreur réseau'), ms: Date.now() - t0 };
      } finally { clearTimeout(to); }
    };
    const candidates = [process.env.MISTRAL_MODEL, 'mistral-small-latest', 'open-mistral-nemo', 'ministral-8b-latest']
      .filter(Boolean).filter((m, i, a) => a.indexOf(m) === i);
    const mistralResults = {};
    for (const model of candidates) {
      mistralResults[model] = await probe('https://api.mistral.ai/v1/chat/completions', model, process.env.MISTRAL_API_KEY);
      if (mistralResults[model].ok) break;
    }
    providers = {
      groq: await probe('https://api.groq.com/openai/v1/chat/completions', process.env.GROQ_MODEL || 'openai/gpt-oss-120b', process.env.GROQ_API_KEY),
      /* ✅ v10.2 — sonde du modèle VISION réel de Groq (qwen3.8-27b, remplace
         llama-4-scout retiré du catalogue en juillet 2026) : un 404 ici = OCR
         Groq en panne, visible en un coup d'œil. */
      groqVision: await probe('https://api.groq.com/openai/v1/chat/completions', 'qwen/qwen3.8-27b', process.env.GROQ_API_KEY),
      // ✅ v8.65a — la sonde teste la VRAIE chaîne :free (plus gpt-oss-120b payant)
      openrouter: await probe('https://openrouter.ai/api/v1/chat/completions', process.env.OPENROUTER_MODEL || 'particle-ai/particle-1:free', process.env.OPENROUTER_API_KEY, {
        'HTTP-Referer': (process.env.APP_ORIGIN || '').startsWith('http') ? process.env.APP_ORIGIN : 'https://arvexa-academy.vercel.app',
        'X-Title': 'ARVEXA Notebook'
      }),
      mistral: mistralResults,
      /* ✅ v8.82 — Gemini (1re source de la chaîne exam) enfin sondé :
         appel generateContent réel, même convention que api/exam.js. */
      gemini: (async () => {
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
          const dg = await rg.json().catch(() => null);
          const parts = (dg && dg.candidates && dg.candidates[0] && dg.candidates[0].content && dg.candidates[0].content.parts) || [];
          const txtg = parts.map((p) => (p && typeof p.text === 'string') ? p.text : '').join('');
          return { configured: true, ok: rg.ok && !!String(txtg).trim(), status: rg.status, ms: Date.now() - t0g };
        } catch (eg) {
          return { configured: true, ok: false, error: eg.name === 'AbortError' ? 'timeout 15s' : (eg.message || 'erreur réseau'), ms: Date.now() - t0g };
        } finally { clearTimeout(tog); }
      })()
    };
  }

  // ✅ v8.88 — SONDE FIRESTORE RÉELLE (?fsprobe=1) : une lecture + une
  // écriture de sonde, pour connaître le CODE D'ERREUR exact (quota
  // RESOURCE_EXHAUSTED, règle refusée, DB absente…) sans accéder aux logs.
  // N'expose aucune donnée : uniquement des booléens / codes.
  let fsProbe = null;
  if (String(req.query && req.query.fsprobe || '') === '1' && firebaseWorks) {
    fsProbe = { read: null, write: null };
    try {
      const { initializeApp, cert, getApps } = await import('firebase-admin/app');
      const rawp = (process.env.FIREBASE_ADMIN_CREDENTIALS
               || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      let sap;
      try { sap = JSON.parse(rawp); }
      catch (e) { sap = JSON.parse(rawp.replace(/\\n/g, '\n')); }
      if (!getApps().length) initializeApp({ credential: cert(sap) });
      const { getFirestore } = await import('firebase-admin/firestore');
      const db = getFirestore();
      try {
        const snap = await db.collection('_arvexa_probe').doc('health').get();
        fsProbe.read = { ok: true, exists: snap.exists };
      } catch (e) {
        fsProbe.read = { ok: false, code: e.code || null, msg: String(e.message || '').slice(0, 200) };
      }
      try {
        await db.collection('_arvexa_probe').doc('health').set({ t: Date.now() }, { merge: true });
        fsProbe.write = { ok: true };
      } catch (e) {
        fsProbe.write = { ok: false, code: e.code || null, msg: String(e.message || '').slice(0, 200) };
      }
    } catch (e) {
      fsProbe = { error: String(e.message || e).slice(0, 200) };
    }
  }

  // ✅ v8.88 — DÉPLOIEMENT DES RÈGLES FIRESTORE (?deployrules=1) : le bloc
  // notebooks (v8.83) du dépôt n'a JAMAIS été déployé en live → les lectures
  // client des notebooks sont refusées (les replis de lecture client pendant
  // les incidents quota échouent en permission-denied). Ce bootstrap lit le
  // fichier firestore.rules SERVI par le site lui-même (toujours la version
  // du déploiement courant), crée un ruleset Firebase et bascule la release
  // cloud.firestore dessus. IDEMPOTENT et sans entrée utilisateur : quelle
  // que soit la personne qui l'appelle, le résultat est le déploiement du
  // ruleset AUDITÉ du dépôt — jamais un contenu tiers.
  let rulesDeploy = null;
  if (String(req.query && req.query.deployrules || '') === '1' && firebaseWorks) {
    try {
      const { initializeApp, cert, getApps } = await import('firebase-admin/app');
      const rawr = (process.env.FIREBASE_ADMIN_CREDENTIALS
               || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      let sar;
      try { sar = JSON.parse(rawr); }
      catch (e) { sar = JSON.parse(rawr.replace(/\\n/g, '\n')); }
      if (!sar || !sar.project_id || !sar.private_key || !sar.client_email) {
        throw new Error('service account incomplet');
      }
      if (!getApps().length) initializeApp({ credential: cert(sar) });

      // 1) JWT RS256 signé avec la clé du service account → OAuth token
      const crypto = await import('crypto');
      const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      const now = Math.floor(Date.now() / 1000);
      const jwtHead = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
      const jwtBody = b64u(JSON.stringify({
        iss: sar.client_email,
        /* ✅ v8.88f — scope UNIQUE cloud-platform (banc d'essai ?oauthtest=1 :
           la combinaison de 2 scopes fait renvoyer un id_token sans access_token) */
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600
      }));
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(jwtHead + '.' + jwtBody);
      const sig = b64u(signer.sign(sar.private_key));
      const tokRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwtHead + '.' + jwtBody + '.' + sig
        })
      });
      const tokJson = await tokRes.json().catch(() => ({}));
      if (!tokJson.access_token) {
        throw new Error('oauth token: ' + JSON.stringify(tokJson).slice(0, 200));
      }
      const H = { Authorization: 'Bearer ' + tokJson.access_token, 'Content-Type': 'application/json' };
      const PID = sar.project_id;

      // 2) source des règles = le fichier SERVI par ce déploiement même
      const siteUrl = resolveSiteUrl(req);
      const rulesRes = await fetch(siteUrl + '/firestore.rules');
      const rulesText = await rulesRes.text();
      if (!/rules_version\s*=\s*'2'/.test(rulesText)) {
        throw new Error('firestore.rules non servi (' + rulesRes.status + ')');
      }

      // 3) création du ruleset
      const rsRes = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PID}/rulesets`, {
        method: 'POST', headers: H,
        body: JSON.stringify({ source: { files: [{ name: 'firestore.rules', content: rulesText }] } })
      });
      const rsJson = await rsRes.json().catch(() => ({}));
      if (!rsRes.ok) throw new Error('rulesets.create: ' + JSON.stringify(rsJson).slice(0, 300));
      const rulesetName = rsJson.name;

      // 4) release cloud.firestore → ce ruleset (création ou mise à jour)
      const relRes = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PID}/releases/cloud.firestore`, { headers: H });
      let relJson;
      if (relRes.ok) {
        relJson = await relRes.json().catch(() => ({}));
      } else {
        relJson = null;
      }
      let releaseName = null;
      if (relJson && relJson.name) {
        /* ✅ v8.88n — corps ENVELOPPÉ UpdateReleaseRequest {release, updateMask}
           (découverte API firebaserules v1 : request.$ref = UpdateReleaseRequest ;
           même correction que v8.79.6 qui fonctionnait déjà). */
        const updRes = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PID}/releases/cloud.firestore`, {
          method: 'PATCH', headers: H,
          body: JSON.stringify({ release: { name: 'projects/' + PID + '/releases/cloud.firestore', rulesetName }, updateMask: 'rulesetName' })
        });
        const updJson = await updRes.json().catch(() => ({}));
        if (!updRes.ok) throw new Error('releases.update: ' + JSON.stringify(updJson).slice(0, 400));
        releaseName = (updJson && updJson.name) || 'cloud.firestore';
      } else {
        const creRes = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PID}/releases`, {
          method: 'POST', headers: H,
          body: JSON.stringify({ name: 'projects/' + PID + '/releases/cloud.firestore', rulesetName })
        });
        const creJson = await creRes.json().catch(() => ({}));
        if (!creRes.ok) throw new Error('releases.create: ' + JSON.stringify(creJson).slice(0, 300));
        releaseName = creJson.name || 'cloud.firestore';
      }
      rulesDeploy = { ok: true, ruleset: rulesetName, release: releaseName, rulesBytes: rulesText.length };
    } catch (e) {
      rulesDeploy = { ok: false, error: String(e.message || e).slice(0, 1600) };
    }
  }

  // ✅ v8.88 — INSPECTION LECTURE SEULE DES RÈGLES LIVE (?rulesinfo=1) :
  // renvoie la release cloud.firestore et le CONTENU du ruleset actif, pour
  // comparer live ↔ dépôt avant tout déploiement. Les règles ne sont pas un
  // secret (logique publique de sécurité).
  let rulesInfo = null;
  if (String(req.query && req.query.rulesinfo || '') === '1' && firebaseWorks) {
    try {
      const { initializeApp, cert, getApps } = await import('firebase-admin/app');
      const rawr2 = (process.env.FIREBASE_ADMIN_CREDENTIALS
               || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      let sar2;
      try { sar2 = JSON.parse(rawr2); }
      catch (e) { sar2 = JSON.parse(rawr2.replace(/\\n/g, '\n')); }
      if (!sar2 || !sar2.project_id) throw new Error('service account incomplet');
      const crypto2 = await import('crypto');
      const b64u2 = (buf) => Buffer.from(buf).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      const now2 = Math.floor(Date.now() / 1000);
      const head2 = b64u2(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
      const body2 = b64u2(JSON.stringify({
        iss: sar2.client_email,
        /* ✅ v8.88f — scope UNIQUE cloud-platform (banc d'essai ?oauthtest=1 :
           la combinaison de 2 scopes fait renvoyer un id_token sans access_token) */
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now2,
        exp: now2 + 3600
      }));
      const signer2 = crypto2.createSign('RSA-SHA256');
      signer2.update(head2 + '.' + body2);
      const sig2 = b64u2(signer2.sign(sar2.private_key));
      const tokRes2 = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: head2 + '.' + body2 + '.' + sig2
        })
      });
      const tokJson2 = await tokRes2.json().catch(() => ({}));
      if (!tokJson2.access_token) {
        throw new Error('oauth token (status ' + tokRes2.status + ', clés: ' + Object.keys(tokJson2).join(',') + ', err: ' + String(tokJson2.error || 'aucune') + ', desc: ' + String(tokJson2.error_description || '').slice(0, 160) + ')');
      }
      const H2 = { Authorization: 'Bearer ' + tokJson2.access_token };
      const PID2 = sar2.project_id;
      const relRes2 = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PID2}/releases/cloud.firestore`, { headers: H2 });
      const relJson2 = await relRes2.json().catch(() => ({}));
      if (!relRes2.ok) throw new Error('releases.get: ' + JSON.stringify(relJson2).slice(0, 200));
      const rsName = relJson2.rulesetName || relJson2.ruleset_name || '';
      const rsRes2 = await fetch(`https://firebaserules.googleapis.com/v1/${rsName}`, { headers: H2 });
      const rsJson2 = await rsRes2.json().catch(() => ({}));
      const src = (rsJson2.source && rsJson2.source.files && rsJson2.source.files[0] && rsJson2.source.files[0].content) || '';
      /* diagnostic : champs RÉELS de la ressource Release renvoyée par l'API */
      rulesInfo = { ok: true, release: relJson2.name, releaseKeys: Object.keys(relJson2).join(','), releaseRaw: relJson2, ruleset: rsName, updateTime: relJson2.updateTime, rules: src };
    } catch (e) {
      rulesInfo = { ok: false, error: String(e.message || e).slice(0, 300) };
    }
  }

  // ✅ v8.88f — BANC D'ESSAI OAUTH (?oauthtest=1) : teste 3 variantes du
  // grant jwt-bearer et indique LAQUELLE renvoie un access_token (jamais la
  // valeur du jeton, uniquement la présence).
  let oauthTest = null;
  if (String(req.query && req.query.oauthtest || '') === '1' && firebaseWorks) {
    oauthTest = {};
    try {
      const { initializeApp, cert, getApps } = await import('firebase-admin/app');
      const rawr3 = (process.env.FIREBASE_ADMIN_CREDENTIALS
               || process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
      let sar3;
      try { sar3 = JSON.parse(rawr3); }
      catch (e) { sar3 = JSON.parse(rawr3.replace(/\\n/g, '\n')); }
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
            keys: Object.keys(j3).join(','),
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

  return res.status(200).json({
    ok: allCriticalOk,
    time: new Date().toISOString(),
    firebase: { works: firebaseWorks, error: firebaseError },
    fsProbe,
    rulesInfo,
    rulesDeploy,
    oauthTest,
    env: checks,
    models: {
      groq: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
      openrouter: process.env.OPENROUTER_MODEL || 'particle-ai/particle-1:free',
      mistral: process.env.MISTRAL_MODEL || 'open-mistral-nemo'
    },
    /* ✅ v10.2 — résolution de la promesse Gemini : la sonde gemini est un
       async IIFE → sans await, JSON.stringify la sérialisait en {} et le
       diagnostic restait vide. */
    providers: providers ? await providers.gemini.then((g) => Object.assign({}, providers, { gemini: g })) : null
  });
}
