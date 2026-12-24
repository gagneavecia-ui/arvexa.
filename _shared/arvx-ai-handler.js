/* ═══════════════════════════════════════════════════════════════════
   KIT IA ARVX — api/ai.js (fonction serverless Vercel, Node, 0 dépendance)
   Intelligence pour IMAGES et DOCUMENTS : décrire, OCR, question/réponse,
   JSON structuré, pages de PDF (rendues en images côté client), chat texte.

   Les clés vivent UNIQUEMENT dans les variables d'environnement Vercel :
     OPENROUTER_API_KEY  (requis)   GEMINI_API_KEY (optionnel)
     GROQ_API_KEY        (optionnel)
   Aucune clé n'apparaît jamais dans le client.

   Chaîne ROBUSTE v8.39 (si l'un échoue ou traîne → le suivant prend le
   relais, modèle par modèle, avec retentes automatiques sur 429/5xx) :
     OpenRouter : 7 modèles vision GRATUITS en cascade
                  nvidia/nemotron-3.5-super-vl:free (rapide, testé)
                  → dots-studio/dots-3-note-preview:free (testé)
                  → google/gemma-3-27b-it:free
                  → qwen/qwen2.5-vl-72b-instruct:free
                  → mistralai/mistral-small-3.1-24b-instruct:free
                  → meta-llama/llama-4-maverick:free
                  → moonshotai/kimi-vl-a3b-thinking:free
     Gemini     : gemini-flash-latest → gemini-2.0-flash (si clé valide —
                  inline_data image ; deux styles d'auth essayés :
                  x-goog-api-key PUIS Authorization Bearer — couvre les
                  anciennes clés AIza… ET les nouvelles clés AQ.…)
     Groq       : llama-4-scout → llama-4-maverick (si clé valide)
   Un fournisseur qui répond 401/403 (clé invalide) est mis de côté
   automatiquement jusqu'au prochain démarrage de la fonction.
   Un 429/5xx/réseau sur un modèle est RETENTÉ (1×) avant de passer au
   modèle suivant — l'élève doit voir 0 erreur.

   Tâches (POST /api/ai) :
     image — { mode:'describe'|'ocr'|'ask'|'json', lang, images:[dataURL×1-4], question? }
     doc   — { mode:'summary'|'keypoints'|'ask'|'json', lang, images:[pages×1-4], question? }
     chat  — { lang, messages:[{role:'user'|'assistant', content}×≤12] }

   Garde-fous : POST seul · OPTIONS (CORS) · corps ≤ 3,4 Mo · images PNG/JPEG/WEBP
   ≤ 1,4 Mo (base64) chacune · limite de débit 20 req/10 min/IP (RATE_MAX) ·
   délai 25 s par fournisseur · budget total 32 s · erreurs génériques sans détail.
   ═══════════════════════════════════════════════════════════════════ */

const MAX_BODY = 3.4 * 1024 * 1024;
const MAX_IMAGE_B64 = 1.4 * 1024 * 1024; /* par image, partie base64 */
const MAX_IMAGES = 4;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 17000;   /* ✅ v8.39 — plus court : la cascade essaie plus de modèles */
const TOTAL_BUDGET_MS = 50000;       /* ✅ v8.39 — budget élargi (fonction arv.js maxDuration 60) */
const RETRY_BACKOFF_MS = 1500;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ✅ v10.19 — CASCADE OCR RECALIBRÉE (cause de la panne « résumé par image » :
   la v10.14 avait remplacé ce fichier par la copie draft v8.42 dont les noms
   de modèles sont MORTS — qwen2.5-vl-72b:free, gemma-3-27b:free, dots-3,
   mistral-small-3.1:free, kimi-vl retirés d'OpenRouter (404/400) ; gemini-
   flash-latest / 2.0-flash → 404 chez Gemini ; llama-4-scout / maverick
   retirés du catalogue Groq (404). Chaque appel OCR échouait → 502 ai_error
   → l'écran « lecture des images » tournait sans fin.
   Liste réalignée sur le SONDAGE RÉEL v10.9f (17/12/2026) : seuls ces
   modèles :free acceptent encore UNE image. Ordre = meilleurs lecteurs de
   manuscrit d'abord. */
const OR_VISION = [
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'particle-ai/particle-1:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
];

/* ✅ v8.42 — détection de réponses INUTILES : un modèle qui répond « je ne
   peux pas lire ce manuscrit » ou renvoie une description au lieu de la
   transcription est traité comme UN ÉCHEC → le modèle suivant prend le
   relais. C'était la cause cachée des « extractions ratées » : le texte
   renvoyé n'était PAS la leçon. */
function looksUseless(text) {
  const t = String(text || '').trim();
  if (t.length < 12) return true;
  if (/^(je ne peux|je ne suis pas|impossible de|désolé|désolée|sorry|i can'?t|i cannot|i am unable|as an ai|en tant qu'ia)/i.test(t)) return true;
  if (/(ne peux pas lire|ne peut pas lire|impossible de lire|ne peux pas transcrire|cannot read|can'?t read|unable to read|can'?t transcribe)/i.test(t) && t.length < 260) return true;
  return false;
}

/* ✅ v10.19 — recalibrage Gemini (sonde v10.9b du 17/12/2026 :
   gemini-flash-latest / 2.5 / 2.0 répondaient TOUS 404 ; le nom vivant est
   gemini-3.8-flash). Les anciens noms restent en secours, inoffensifs.
   ✅ v10.21 — flash-lite-latest ajouté en 2ᵉ position : VIVANT et le plus
   rapide (sonde 23/12/2026 : 200 OK · 867 ms) — sur un OCR de cahier, la
   cascade gagne une chance réelle de succès dès le 2ᵉ essai au lieu de
   brûler le budget sur des noms morts. */
const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'];

/* ✅ v10.19 — Groq vision recalibré (v10.2 : Llama 4 Scout retiré du
catalogue public en juillet 2026, Maverick en mars 2026 → 404 à chaque OCR).
Le modèle vision PUBLIC actuel de Groq est Qwen 3.8 27B (docs vision : 3
images max, image = 2048 tokens). */
const GROQ_VISION = [
  'qwen/qwen3.8-27b',
  'meta-models/muse-spark-open', /* aperçu limité : 404 inoffensif si absent */
];

/* ── utilitaires de réponse (CORS partout) ────────────────────────── */
const CORS_HEADERS = () => ({
  'Access-Control-Allow-Origin': process.env.ALLOW_ORIGIN || '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
});

function json(res, status, body) {
  const h = Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS_HEADERS());
  res.writeHead(status, h);
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('too_large'), { code: 'too_large' })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* ── limite de débit glissante (best-effort, mémoire de l'instance) ─ */
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const max = parseInt(process.env.RATE_MAX || '20', 10) || 20;
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= max) { hits.set(ip, arr); return true; }
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return false;
}

/* ── appel HTTP avec délai ────────────────────────────────────────── */
async function httpJson(url, body, headers, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/* Fournisseurs morts (clé invalide) — évite de retenter à chaque appel */
const dead = { openrouter: false, gemini: false, groq: false };

/* ── construire le message multimodal (texte + images) ────────────── */
function partsFor(mode, v) {
  const L = v.lang === 'an' ? 'an' : 'fr';
  const T = L === 'an' ? {
    describe: 'Describe this image in detail: content, visible text, context. Answer in English.',
    ocr: 'Transcribe FAITHFULLY all the text in this photo (handwritten notebook page, textbook or document), word for word, without inventing anything, without adding anything. Keep the structure: titles, headings, lists, numbering, formulas, captions. Write NO comment, NO description, NO prefix — return ONLY the transcribed text. Unreadable word → write [illegible].',
    answer: 'Transcribe FAITHFULLY the answer the student wrote on this photo (exercise, calculation, essay, annotated diagram), word for word, without inventing anything. Keep the structure: calculation lines, sentences, steps. A diagram → describe it briefly in brackets [Diagram: ...]. If you CANNOT read the answer, transcribe NOTHING and reply ONLY with this JSON: {"readable": false, "reason": "precise explanation"} where reason says exactly why, chosen among: blurry photo, low light, bad angle, finger covering the text, text too small, page cut off, glare. Otherwise reply ONLY with {"readable": true, "text": "the transcription"}.',
    ask: v.question || 'What does this image show?',
    json: (v.question || 'Extract the key information from this image.') +
      ' Answer ONLY with a valid JSON object, no surrounding text, no code fences.' +
      (v.schema ? ' Expected structure: ' + v.schema : ''),
    summary: 'These are the pages of one document. Write a clear, structured summary of it. Answer in English.',
    keypoints: 'These are the pages of one document. List the key takeaways as bullet points. Answer in English.',
    docNote: ' (The images are the pages of one single document.)',
  } : {
    describe: 'Décris cette image en détail et de façon utile : contenu, textes visibles, contexte. Réponds en français.',
    ocr: 'Transcris FIDÈLEMENT tout le texte de cette photo (page de cahier manuscrite, manuel ou document), mot à mot, sans rien inventer, sans rien ajouter. Garde la structure : titres, sous-titres, listes, numérotations, formules, légendes. N\'écris AUCUN commentaire, AUCUNE description, AUCUN préfixe (pas « Voici », pas « Voilà le texte ») — renvoie UNIQUEMENT le texte transcrit. Mot illisible → écris [illisible]. Ne traduis pas.',
    answer: 'Transcris FIDÈLEMENT la réponse écrite par l\'élève sur cette photo (exercice, calcul, rédaction, schéma annoté), mot à mot, sans rien inventer. Garde la structure : lignes de calcul, phrases, étapes. Un schéma → décris-le brièvement entre crochets [Schéma : ...]. SI tu ne peux PAS lire la réponse, ne transcris RIEN et réponds UNIQUEMENT avec ce JSON : {"readable": false, "reason": "explication précise"} où reason dit exactement POURQUOI, choisi parmi : photo floue, luminosité trop faible, mauvais angle, doigt qui cache le texte, texte trop petit, page coupée, reflet. Sinon réponds UNIQUEMENT avec {"readable": true, "text": "la transcription"}. Ne traduis pas.',
    ask: v.question || 'Que montre cette image ?',
    json: (v.question || 'Extrais les informations importantes de cette image.') +
      ' Réponds UNIQUEMENT par un objet JSON valide, sans texte autour, sans balises de code.' +
      (v.schema ? ' Structure attendue : ' + v.schema : ''),
    summary: 'Voici les pages d\'un même document. Fais un résumé clair et structuré de ce document. Réponds en français.',
    keypoints: 'Voici les pages d\'un même document. Liste les points clés à retenir, sous forme de liste à puces. Réponds en français.',
    docNote: ' (Les images sont les pages d\'un même document.)',
  };
  const text = (T[mode] || T.ask) + (v.isDoc ? T.docNote : '');
  const parts = [{ type: 'text', text }];
  for (const img of v.images) parts.push({ type: 'image_url', image_url: { url: img } });
  return parts;
}

/* ── chaîne de fournisseurs (image / doc) — CASCADE ROBUSTE v8.42 ──
   Principe demandé par le propriétaire : si un modèle commence et tombe
   en panne, le suivant prend le relais immédiatement — 0 erreur vue.
   ✅ v8.42 : GEMINI EN PREMIER pour les images (meilleur lecteur mondial
   de l'écriture manuscrite — photos de cahier), puis OpenRouter (modèles
   gratuits manuscrit-first), puis Groq. Réponses « je ne peux pas lire »
   ou vides = ÉCHEC → modèle suivant (looksUseless). OCR = max_tokens 3000
   (une page de cahier est longue — tronquer c'est perdre la leçon). */
async function generate(mode, v) {
  const started = Date.now();
  const parts = partsFor(mode, v);
  const maxTok = (mode === 'ocr' || mode === 'answer') ? 3000 : 1600;
  const attempt = async (fn) => {
    try { return await fn(); } catch (e) { return { status: 0, data: null }; }
  };
  const left = () => TOTAL_BUDGET_MS - (Date.now() - started);

  /* 1) Gemini — 2 modèles × 2 styles d'auth (inline_data images) */
  if (!dead.gemini && process.env.GEMINI_API_KEY && left() > 6000) {
    const contents = [{
      parts: parts.map((p) => (p.type === 'text'
        ? { text: p.text }
        : { inline_data: { mime_type: 'image/jpeg', data: p.image_url.url.replace(/^data:image\/[a-z]+;base64,/, '') } })),
    }];
    const body = { contents, generationConfig: { temperature: 0.3, maxOutputTokens: maxTok } };
    let unauthorized = 0;
    for (const model of GEMINI_MODELS) {
      if (left() < 4000) break;
      for (const auth of [
        { 'x-goog-api-key': process.env.GEMINI_API_KEY },
        { Authorization: 'Bearer ' + process.env.GEMINI_API_KEY },
      ]) {
        const r = await attempt(() => httpJson(
          'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
          body, auth, Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.candidates && r.data.candidates[0]) {
          const p0 = (r.data.candidates[0].content || {}).parts || [];
          const text = p0.map((x) => x.text || '').join('').trim();
          if (text && !looksUseless(text)) return { provider: 'gemini', text };
          if (text) break; /* réponse inutile → modèle suivant */
          break;
        }
        if (r.status === 401 || r.status === 403) { unauthorized++; continue; } /* autre style d'auth */
        if (r.status === 429 || r.status >= 500) { await sleep(RETRY_BACKOFF_MS); continue; }
        break; /* modèle indisponible → modèle suivant */
      }
    }
    if (unauthorized >= GEMINI_MODELS.length * 2) dead.gemini = true;
  }

  /* 2) OpenRouter — 7 modèles vision gratuits en cascade (manuscrit-first) */
  if (!dead.openrouter && process.env.OPENROUTER_API_KEY) {
    for (const model of OR_VISION) {
      if (left() < 4000) break;
      for (let tries = 0; tries < 2; tries++) {
        const r = await attempt(() => httpJson(
          'https://openrouter.ai/api/v1/chat/completions',
          { model, max_tokens: maxTok, temperature: 0.3, messages: [{ role: 'user', content: parts }] },
          { Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY },
          Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
          const msg = r.data.choices[0].message || {};
          const text = (msg.content || '').trim();
          if (text && !looksUseless(text)) return { provider: 'openrouter/' + model.split('/')[1], text };
          break; /* réponse vide ou inutile → modèle suivant */
        }
        if (r.status === 401 || r.status === 403) { dead.openrouter = true; break; }
        if (r.status === 429 || r.status >= 500 || r.status === 0) {
          if (left() < 4000) break;
          await sleep(RETRY_BACKOFF_MS);
          continue; /* retente le même modèle puis passe au suivant */
        }
        break; /* autre erreur (modèle indisponible…) → modèle suivant */
      }
      if (dead.openrouter) break;
    }
  }

  /* 3) Groq — 2 modèles vision en cascade, 1 retente chacun */
  if (!dead.groq && process.env.GROQ_API_KEY && left() > 6000) {
    for (const model of GROQ_VISION) {
      if (left() < 4000) break;
      for (let tries = 0; tries < 2; tries++) {
        const r = await attempt(() => httpJson(
          'https://api.groq.com/openai/v1/chat/completions',
          { model, max_tokens: maxTok, temperature: 0.3, messages: [{ role: 'user', content: parts }] },
          { Authorization: 'Bearer ' + process.env.GROQ_API_KEY },
          Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
          const text = ((r.data.choices[0].message || {}).content || '').trim();
          if (text && !looksUseless(text)) return { provider: 'groq', text };
          break;
        }
        if (r.status === 401 || r.status === 403) { dead.groq = true; break; }
        if (r.status === 429 || r.status >= 500 || r.status === 0) { await sleep(RETRY_BACKOFF_MS); continue; }
        break;
      }
      if (dead.groq) break;
    }
  }

  throw Object.assign(new Error('ai_error'), { code: 'ai_error' });
}

/* ── extraction JSON stricte pour le mode 'json' ──────────────────── */
function extractJson(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const firstObj = t.indexOf('{');
  const firstArr = t.indexOf('[');
  let start = -1, open = '{', close = '}';
  if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) { start = firstArr; open = '['; close = ']'; }
  else if (firstObj !== -1) { start = firstObj; }
  if (start === -1) return null;
  const end = t.lastIndexOf(close);
  if (end <= start) return null;
  try { return JSON.parse(t.slice(start, end + 1)); } catch (e) { return null; }
}

/* ── validation des demandes ──────────────────────────────────────── */
function sanitize(task, p) {
  const out = { lang: p.lang === 'an' ? 'an' : 'fr', isDoc: task === 'doc' };
  if (task === 'image' || task === 'doc') {
    const modes = task === 'image'
      ? ['describe', 'ocr', 'answer', 'ask', 'json']
      : ['summary', 'keypoints', 'ask', 'json'];
    out.mode = modes.indexOf(p.mode) !== -1 ? p.mode : (task === 'image' ? 'ask' : 'summary');
    const imgs = Array.isArray(p.images) ? p.images : [];
    if (!imgs.length || imgs.length > MAX_IMAGES) return null;
    const clean = [];
    for (const im of imgs) {
      if (typeof im !== 'string' || im.slice(0, 11) !== 'data:image/') return null;
      const b64 = im.split(',')[1] || '';
      if (!b64 || b64.length > MAX_IMAGE_B64) return null;
      clean.push(im);
    }
    out.images = clean;
    out.question = String(p.question || '').slice(0, 600).trim();
    out.schema = String(p.schema || '').slice(0, 400).trim();
    if ((out.mode === 'ask' || out.mode === 'json') && out.mode === 'ask' && !out.question) return null;
    return out;
  }
  if (task === 'chat') {
    const hist = Array.isArray(p.messages) ? p.messages.slice(-12) : [];
    out.messages = hist
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
    if (!out.messages.length || out.messages[out.messages.length - 1].role !== 'user') return null;
    return out;
  }
  return null;
}

/* ── chat texte (sans images) — cascade robuste v8.39 ─────────────── */
async function generateChat(v) {
  const started = Date.now();
  const sys = v.lang === 'an'
    ? 'You are a helpful assistant. Answer concisely in English.'
    : 'Tu es un assistant utile. Réponds de façon claire et concise en français.';
  const messages = [{ role: 'system', content: sys }].concat(v.messages);
  const attempt = async (fn) => {
    try { return await fn(); } catch (e) { return { status: 0, data: null }; }
  };
  const left = () => TOTAL_BUDGET_MS - (Date.now() - started);

  if (!dead.openrouter && process.env.OPENROUTER_API_KEY) {
    for (const model of OR_VISION) {
      if (left() < 3000) break;
      const r = await attempt(() => httpJson(
        'https://openrouter.ai/api/v1/chat/completions',
        { model, max_tokens: 900, temperature: 0.6, messages },
        { Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY },
        Math.min(PROVIDER_TIMEOUT_MS, left())));
      if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
        const text = ((r.data.choices[0].message || {}).content || '').trim();
        if (text) return { provider: 'openrouter/' + model.split('/')[1], text };
      }
      if (r.status === 401 || r.status === 403) { dead.openrouter = true; break; }
    }
  }

  /* Relais Gemini (texte) */
  if (!dead.gemini && process.env.GEMINI_API_KEY && left() > 6000) {
    for (const model of GEMINI_MODELS) {
      if (left() < 3000) break;
      const r = await attempt(() => httpJson(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        { system_instruction: { parts: [{ text: sys }] }, contents: v.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), generationConfig: { temperature: 0.6, maxOutputTokens: 900 } },
        { 'x-goog-api-key': process.env.GEMINI_API_KEY },
        Math.min(PROVIDER_TIMEOUT_MS, left())));
      if (r.status === 200 && r.data && r.data.candidates && r.data.candidates[0]) {
        const p0 = (r.data.candidates[0].content || {}).parts || [];
        const text = p0.map((x) => x.text || '').join('').trim();
        if (text) return { provider: 'gemini', text };
      }
      if (r.status === 401 || r.status === 403) { dead.gemini = true; break; }
    }
  }

  /* Relais Groq (texte) */
  if (!dead.groq && process.env.GROQ_API_KEY && left() > 3000) {
    for (const model of ['openai/gpt-oss-120b', 'llama-3.1-8b-instant']) {
      if (left() < 3000) break;
      const r = await attempt(() => httpJson(
        'https://api.groq.com/openai/v1/chat/completions',
        { model, max_tokens: 900, temperature: 0.6, messages },
        { Authorization: 'Bearer ' + process.env.GROQ_API_KEY },
        Math.min(PROVIDER_TIMEOUT_MS, left())));
      if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
        const text = ((r.data.choices[0].message || {}).content || '').trim();
        if (text) return { provider: 'groq', text };
      }
      if (r.status === 401 || r.status === 403) { dead.groq = true; break; }
    }
  }

  /* ✅ v10.14 — Relais KADO + CLAUDFARE (fournisseurs du propriétaire) :
     deux relais texte de plus avant l'échec, en fin de cascade — la chaîne
     du draft éprouvée passe d'abord, les nouveaux absorbent le débordement. */
  if (process.env.KADO_API_KEY && left() > 3000) {
    const r = await attempt(() => httpJson(
      'https://api.kado.so/v1/chat/completions',
      { model: process.env.KADO_MODEL || 'kado', max_tokens: 900, temperature: 0.6, messages, safety_identifier: 'arvexa-school' },
      { Authorization: 'Bearer ' + process.env.KADO_API_KEY },
      Math.min(PROVIDER_TIMEOUT_MS, left())));
    if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
      const text = ((r.data.choices[0].message || {}).content || '').trim();
      if (text) return { provider: 'kado', text };
    }
  }

  if (process.env.CLOUDFLARE_API_KEY && process.env.CLOUDFLARE_ACCOUNT_ID && left() > 3000) {
    const cfModels = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/qwen/qwen3.8-27b'];
    for (const model of cfModels) {
      if (left() < 3000) break;
      const r = await attempt(() => httpJson(
        'https://api.cloudflare.com/client/v4/accounts/' + process.env.CLOUDFLARE_ACCOUNT_ID + '/ai/v1/chat/completions',
        { model, max_tokens: 900, temperature: 0.6, messages },
        { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_KEY },
        Math.min(PROVIDER_TIMEOUT_MS, left())));
      if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
        const text = ((r.data.choices[0].message || {}).content || '').trim();
        if (text) return { provider: 'cloudflare', text };
      }
      if (r.status === 401 || r.status === 403) break;
    }
  }

  throw Object.assign(new Error('ai_error'), { code: 'ai_error' });
}

/* ═══════════════════════════════════════════════════════════════════
   HANDLER
   ═══════════════════════════════════════════════════════════════════ */
async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS());
    res.end();
    return;
  }
  if (req.method !== 'POST') { json(res, 405, { ok: false, error: 'method' }); return; }

  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    (req.socket && req.socket.remoteAddress) || 'ip';
  if (rateLimited(ip)) { json(res, 429, { ok: false, error: 'rate' }); return; }

  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    const too = e && e.code === 'too_large';
    json(res, too ? 413 : 400, { ok: false, error: too ? 'too_large' : 'bad_request' });
    return;
  }

  const task = payload && typeof payload.task === 'string' ? payload.task : '';
  if (['image', 'doc', 'chat'].indexOf(task) === -1) { json(res, 400, { ok: false, error: 'bad_task' }); return; }

  const v = sanitize(task, payload || {});
  if (!v) { json(res, 400, { ok: false, error: 'bad_request' }); return; }

  try {
    if (task === 'chat') {
      const { provider, text } = await generateChat(v);
      json(res, 200, { ok: true, provider, data: { text } });
      return;
    }
    const { provider, text } = await generate(v.mode, v);
    if (v.mode === 'json') {
      json(res, 200, { ok: true, provider, data: { json: extractJson(text), text } });
    } else {
      json(res, 200, { ok: true, provider, data: { text } });
    }
  } catch (e) {
    json(res, 502, { ok: false, error: (e && e.code) || 'ai_error' });
  }
}

module.exports = handler;
module.exports.maxDuration = 60;
