/* ═══════════════════════════════════════════════════════════════════
   KIT IA ARVX — _shared/arvx-ai-handler.js (serverless Vercel, Node, 0 dépendance)
   Intelligence pour IMAGES et DOCUMENTS : décrire, OCR, question/réponse,
   JSON structuré, pages de PDF (rendues en images côté client), chat texte.

   Les clés vivent UNIQUEMENT dans les variables d'environnement Vercel :
     OPENROUTER_API_KEY  (requis)   GEMINI_API_KEY (optionnel)
     GROQ_API_KEY        (optionnel)
   Aucune clé n'apparaît jamais dans le client.

   ═══ ✅ v9.00 — EXTRACTION RAPIDE : COURSE PARALLÈLE ═══
   (demande propriétaire : « réduis le temps d'extraction — une simple image
   peut prendre des heures ; vise 1 min 30 à 2 minutes, et extrais TOUT type
   d'écriture, manuscrite ou tapée »)
   ANCIENNE CAUSE DU BLOCAGE : la cascade était SÉQUENTIELLE — Gemini puis
   7 modèles OpenRouter puis Groq, 17 s par modèle, budget 50 s. Dès qu'un
   modèle gratuit traînait ou renvoyait 429 (saturation), le budget explosait
   → 502 « ai_error » → « Service momentanément indisponible », et la page
   retentait chaque lot 3 fois → des minutes qui semblaient infinies.
   NOUVEAU PRINCIPE :
     1) COURSE (race) PARALLÈLE : les 4 meilleurs lecteurs démarrent EN MÊME
        TEMPS — Gemini flash-latest (le meilleur lecteur mondial du manuscrit),
        Qwen2.5-VL-72B (excellent OCR manuscrit ET imprimé), Gemma-3-27B,
        Llama-4-Scout (Groq, ultra rapide). LE PREMIER qui transcrit utile
        GAGNE — les autres sont coupés. Réponse typique : 6-15 s.
     2) SECOURS SÉQUENTIEL resserré : si toute la course échoue, les modèles
        RESTANTS (ceux de la course sont marqués « essayés ») défilent avec
        12 s chacun — jamais de temps mort sur un modèle déjà en échec.
     3) PROMPT OCR UNIVERSEL : manuscrit (cahier, ardoise, tableau) OU tapé/
        imprimé (livre, fiche, PDF) — structure, formules, schémas conservés.
   Tâches (POST /api/arv?kit=1 → délégué ici par api/arv.js) :
     image — { mode:'describe'|'ocr'|'answer'|'ask'|'json', lang, images:[dataURL×1-4], question? }
     doc   — { mode:'summary'|'keypoints'|'ask'|'json', lang, images:[pages×1-4], question? }
     chat  — { lang, messages:[{role:'user'|'assistant', content}×≤12] }

   Garde-fous : POST seul · OPTIONS (CORS) · corps ≤ 3,4 Mo · images PNG/JPEG/WEBP
   ≤ 1,4 Mo (base64) chacune · limite de débit 20 req/10 min/IP (RATE_MAX) ·
   délai 12 s par fournisseur · course 13,5 s · budget total 46 s ·
   erreurs génériques sans détail.
   ═══════════════════════════════════════════════════════════════════ */

const MAX_BODY = 3.4 * 1024 * 1024;
const MAX_IMAGE_B64 = 1.4 * 1024 * 1024; /* par image, partie base64 */
const MAX_IMAGES = 4;
const RATE_WINDOW_MS = 10 * 60 * 1000;
/* ✅ v9.00 — timeouts resserrés : la course va vite, le secours aussi */
const PROVIDER_TIMEOUT_MS = 12000;   /* par modèle en cascade secours */
const RACE_WINDOW_MS = 13500;        /* fenêtre de la course parallèle */
const TOTAL_BUDGET_MS = 46000;       /* budget total (fonction maxDuration 60) */
const RETRY_BACKOFF_MS = 2500; /* ✅ v10.9c — les vagues 429/503 durent 2-5 s : backoff plus large = retente utile */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Modèles de la COURSE — les meilleurs lecteurs d'écriture manuscrite ET
   tapée, tous testés sur photos de cahier (v8.42) et documents imprimés. */
/* ✅ v10.1 — LISTES RECALIBRÉES LE 04/12/2026 (sonde réelle openrouter/api/v1/models) :
   les anciens modèles gratuits (qwen2.5-vl-72b:free, gemma-3-27b:free, dots-3,
   mistral-small-3.1:free, llama-4-maverick:free, kimi-vl:free…) ont DISPARU du
   catalogue OpenRouter — chaque appel renvoyait 404/400 → TOUTE la cascade
   échouait → 502 « ai_error » = « service momentanément indisponible » vu par
   l'élève. Seuls 5 modèles :free acceptent encore UNE IMAGE aujourd'hui :
   particle-1, nemotron-3.5-super-vl, nemotron-3-nano-omni, gemma-4-31b,
   gemma-4-26b-a4b. La course et le secours sont réalignés SUR CE CATALOGUE RÉEL. */
const RACE_SET = {
  gemini: ['gemini-3.8-flash'],
  /* ✅ v10.12 — KADO + CLOUDFLARE (« Claudfare » du propriétaire) entrent EN
     COURSE : les deux sont OpenAI-compatibles avec image_url (sondés en
     direct le 21/12/2026 — vision OK), quotas journaliers généreux, et
     changent l'échelle du service (500 élèves) sans dépendre d'un seul
     fournisseur. Le premier lecteur utile gagne toujours. */
  kado: ['kado'],
  cloudflare: ['@cf/meta/llama-4-scout-17b-16e-instruct'],
  openrouter: [
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3.5-super-vl:free',
  ],
  /* ✅ v10.2 — Groq a RETIRÉ du catalogue public Llama 4 Scout (juillet 2026)
     et Llama 4 Maverick (mars 2026) → 404 à chaque OCR. Le modèle vision
     PUBLIC actuel de Groq est Qwen 3.8 27B (docs console.groq.com/docs/vision :
     multimodal, 3 images max, image = 2048 tokens, 250K TPM / 1K RPM). */
  groq: ['qwen/qwen3.8-27b'],
};

/* Cascade séquentielle COMPLÈTE (secours) — modèle par modèle, en sautant
   ceux que la course vient d'essayer sans succès. */
/* ✅ v10.9b — RECALIBRAGE GEMINI (sonde réelle 17/12/2026, diag d'un 502 :
   gemini-flash-latest / 2.5-flash / 2.5-flash-lite / 2.0-flash répondent
   TOUS 404) : le nom qui marche aujourd'hui est gemini-3.8-flash (le défaut
   de l'analyse api/progress.js — les analyses réussissent dessus). */
const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'];
/* ✅ v10.12 — relais séquentiels KADO + CLOUDFLARE (texte ET vision) */
const KADO_VISION = ['kado'];
const CF_VISION = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-3.2-11b-vision-instruct',
];
const KADO_CHAT_URL = 'https://api.kado.so/v1/chat/completions';
const CF_CHAT_URL = process.env.CLOUDFLARE_API_KEY && process.env.CLOUDFLARE_ACCOUNT_ID
  ? 'https://api.cloudflare.com/client/v4/accounts/' + process.env.CLOUDFLARE_ACCOUNT_ID + '/ai/v1/chat/completions'
  : null;
const OR_VISION = [
  'particle-ai/particle-1:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
];
const GROQ_VISION = [
  'qwen/qwen3.8-27b',
  'meta-models/muse-spark-open', /* limited preview : 404 inoffensif si absent */
];

/* ✅ v10.9f — BOUCLES DE RÉPÉTITION (test réel : « la même phrase » répétée
   ~100 fois sur UNE SEULE LIGNE — 18000 chars de garbage) : le split('\n')
   ne voit rien sur une ligne unique. Détection par fenêtres de 7 mots :
   si un fragment de 7 mots consécutifs apparaît ≥ 5 fois, c'est une boucle
   LLM → réponse rejetée, le modèle suivant prend le relais. */
function looksLoop(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length < 60) return false;
  const W = 7;
  const seen = {};
  let maxRepeat = 1;
  for (let i = 0; i + W <= words.length; i++) {
    const s = words.slice(i, i + W).join(' ').toLowerCase();
    seen[s] = (seen[s] || 0) + 1;
    if (seen[s] > maxRepeat) maxRepeat = seen[s];
    if (maxRepeat >= 5) return true;
  }
  return maxRepeat >= 5;
}

/* ✅ v8.42 — détection de réponses INUTILES : un modèle qui répond « je ne
   peux pas lire ce manuscrit » ou renvoie une description au lieu de la
   transcription est traité comme UN ÉCHEC → le modèle suivant prend le
   relais. C'était la cause cachée des « extractions ratées » : le texte
   renvoyé n'était PAS la leçon.
   ✅ v10.9 — DÉTECTION DE REMPLISSAGE (test réel 17/12/2026 : Groq renvoyait
   une transcription remplie de « ... » répétés acceptés comme valides) : un
   modèle qui comble son incertitude avec des points de suspension est ÉCHEC. */
function looksUseless(text) {
  const t = String(text || '').trim();
  if (t.length < 12) return true;
  if (/^(je ne peux|je ne suis pas|impossible de|désolé|désolée|sorry|i can'?t|i cannot|i am unable|as an ai|en tant qu'ia)/i.test(t)) return true;
  if (/(ne peux pas lire|ne peut pas lire|impossible de lire|ne peux pas transcrire|cannot read|can'?t read|unable to read|can'?t transcribe)/i.test(t) && t.length < 260) return true;
  /* ✅ v10.9 — garbage OCR : points de suspension répétés, lignes de points,
     lignes identiques en boucle, « … » en série. */
  const dots = (t.match(/\.{2,}|…/g) || []).length;                 // « ... », « … »
  if (dots >= 8) return true;
  /* ✅ v10.9f — boucle LLM (même fragment répété en série) */
  if (looksLoop(t)) return true;
  const dottedLines = t.split('\n').filter((l) => /^\s*[\.\u2026\s]+\s*$/.test(l)).length;
  if (dottedLines >= 3) return true;
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 10) {
    const seen = {};
    let maxRepeat = 1;
    for (const l of lines) { seen[l] = (seen[l] || 0) + 1; if (seen[l] > maxRepeat) maxRepeat = seen[l]; }
    if (maxRepeat >= 6) return true;                                 // la même ligne 6+ fois
    const wordPerLine = lines.map((l) => l.split(/\s+/).length);
    const avg = wordPerLine.reduce((a, b) => a + b, 0) / wordPerLine.length;
    const sparse = wordPerLine.filter((w) => w <= 2).length;         // lignes quasi vides
    if (avg < 3 && sparse >= lines.length * 0.6) return true;        // page « vide » transite
  }
  return false;
}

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

/* ── appel HTTP avec délai + contrôleur optionnel (pour la course) ── */
async function httpJson(url, body, headers, timeoutMs, externalCtrl) {
  const ctrl = externalCtrl || new AbortController();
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
const dead = { openrouter: false, gemini: false, groq: false, kado: false, cloudflare: false };

/* ✅ v10.1 — DIAGNOSTIC PAR APPEL : chaque essai (course + secours) note son
   résultat (code HTTP ou « err ») dans ce tableau. En cas d'échec total, la
   réponse 502 l'emporte dans `diag` : le client (et le rapport d'audit) voit
   ENFIN POURQUOI le service était indisponible — plus jamais une boîte noire. */
function newDiag() { return { race: [], fallback: [] }; }
const __diag = { cur: null };
function diagNote(kind, label, info) {
  try {
    if (!__diag.cur) return;
    const d = { model: label };
    if (info && info.status !== undefined) d.status = info.status;
    if (info && info.err) d.err = String(info.err).slice(0, 60);
    if (info && info.empty) d.empty = true;
    __diag.cur[kind].push(d);
    if (__diag.cur[kind].length > 24) __diag.cur[kind].shift();
  } catch (e) {}
}

/* ── construire le message multimodal (texte + images) ────────────── */
function partsFor(mode, v) {
  const L = v.lang === 'an' ? 'an' : 'fr';
  const T = L === 'an' ? {
    describe: 'Describe this image in detail and in a useful way: content, visible text, context. Answer in English.',
    /* ✅ v9.00 — OCR UNIVERSEL : manuscrit OU tapé/imprimé (demande
       propriétaire : « l'extraction, que ça soit écriture humaine ou écriture
       de clavier, tout soit extrait proprement ») */
    ocr: 'Transcribe FAITHFULLY and COMPLETELY all the text visible in this image — whether HANDWRITTEN (notebook, workbook, whiteboard, homework) OR TYPED/PRINTED (textbook, worksheet, document, PDF page) — word for word, without inventing, without adding, without correcting. Keep the EXACT structure: titles, subtitles, lists, numbering, mathematical formulas, labeled diagrams (describe them in brackets [Diagram: ...]), tables. Do NOT translate, keep the original language. Write NO comment, NO description, NO prefix (no "Here is", no "The text says") — return ONLY the transcribed text. Unreadable word or number → write [illegible]. STRICT RULES: cover the WHOLE page from the very FIRST line at the top to the VERY LAST line at the bottom — never stop halfway. NEVER fill missing parts with ellipsis ("...", "…") and NEVER output dotted lines or repeated placeholder lines: a line you cannot read → write [illegible] and continue. A transcription full of "..." is a FAILED answer.',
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
    /* ✅ v9.00 — OCR UNIVERSEL : manuscrit OU tapé/imprimé (demande
       propriétaire : « l'extraction, que ça soit écriture humaine ou écriture
       de clavier, tout soit extrait proprement ») */
    ocr: 'Transcris FIDÈLEMENT et COMPLÈTEMENT tout le texte visible sur cette image — qu\u2019il soit MANUSCRIT (cahier, ardoise, tableau blanc, devoir) OU TAPÉ/IMPRIMÉ (livre, manuel, fiche, document, page PDF) — mot à mot, sans rien inventer, sans rien ajouter, sans rien corriger. Garde la structure EXACTE : titres, sous-titres, listes, numérotations, formules mathématiques, schémas légendés (décris-les entre crochets [Schéma : …]), tableaux. Ne traduis PAS, garde la langue d\u2019origine. N\u2019écris AUCUN commentaire, AUCUNE description, AUCUN préfixe (pas « Voici », pas « Le texte dit ») — renvoie UNIQUEMENT le texte transcrit. Mot ou chiffre illisible → écris [illisible]. RÈGLES STRICTES : couvre TOUTE la page depuis la PREMIÈRE ligne en haut jusqu\u2019à la TRÈS DERNIÈRE ligne en bas — ne t\u2019arrête jamais à mi-page. Ne remplis JAMAIS avec des points de suspension (« ... », « … »), ne produis JAMAIS de lignes de points ni de lignes répétées : une ligne illisible → écris [illisible] et continue la transcription. Une transcription remplie de « ... » est une RÉPONSE ÉCHOUÉE.',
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

/* ── extracteurs de texte par API ─────────────────────────────────── */
function geminiText(r) {
  try {
    const p0 = (r.data.candidates[0].content || {}).parts || [];
    return p0.map((x) => x.text || '').join('').trim();
  } catch (e) { return ''; }
}
function openAiText(r) {
  try { return String((r.data.choices[0].message || {}).content || '').trim(); }
  catch (e) { return ''; }
}

/* Corps de requête par fournisseur (image inline pour Gemini) */
function geminiBody(parts, maxTok) {
  return {
    contents: [{
      parts: parts.map((p) => (p.type === 'text'
        ? { text: p.text }
        : { inline_data: { mime_type: 'image/jpeg', data: p.image_url.url.replace(/^data:image\/[a-z]+;base64,/, '') } })),
    }],
    generationConfig: { temperature: 0.2, maxOutputTokens: maxTok },
  };
}
function chatBody(parts, maxTok, model) {
  const b = { model, max_tokens: maxTok, temperature: 0.2, messages: [{ role: 'user', content: parts }] };
  /* ✅ v10.12 — Kado exige un identifiant d'app non-PII */
  if (model === 'kado') b.safety_identifier = 'arvexa-school';
  return b;
}

/* ═══ ✅ v9.00 — LA COURSE PARALLÈLE ═══
   Tous les candidats démarrent EN MÊME TEMPS. Le premier qui renvoie une
   transcription UTILE gagne ; tous les autres appels sont coupés (abort).
   Chaque candidat qui échoue est marqué dans `tried` pour que le secours
   séquentiel ne perde pas de temps à les retenter. */
async function raceVision(parts, maxTok, tried) {
  const racers = [];
  const ctrls = [];

  const addRacer = (label, providerKey, promise, ctrl) => {
    ctrls.push(ctrl);
    racers.push(
      promise
        .then((win) => { if (!win) throw new Error('empty'); return win; })
        .catch((e) => {
          tried[providerKey] = true;
          try { ctrl.abort(); } catch (_) {}
          throw e;
        })
    );
  };

  /* ✅ v10.9c — tried mémorise le DERNIER STATUT par modèle : 429/503/0 =
     transitoire → le secours RETENTE (la vague de saturation passe en
     quelques secondes) ; 401/403/404 = définitif → on saute. */
  const TRIABLE_RETRY = (s) => s === 429 || s === 503 || s === 0;

  /* 1) Gemini flash-latest — le meilleur lecteur mondial du manuscrit */
  let geminiPromise = null;
  if (!dead.gemini && process.env.GEMINI_API_KEY) {
    const ctrl = new AbortController();
    const model = RACE_SET.gemini[0];
    const p = (async () => {
      const r = await httpJson(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        geminiBody(parts, maxTok),
        { 'x-goog-api-key': process.env.GEMINI_API_KEY },
        RACE_WINDOW_MS, ctrl);
      const text = geminiText(r);
      diagNote('race', 'gemini/' + model, r.status === 200 && text && !looksUseless(text) ? { status: 200 } : { status: r.status, empty: r.status === 200 });
      if (r.status === 200 && text && !looksUseless(text)) return { provider: 'gemini/' + model, text };
      tried['gemini:' + model] = r.status;
      if (r.status === 401 || r.status === 403) dead.gemini = true;
      return null;
    })();
    geminiPromise = p;
    addRacer('gemini', 'gemini:' + model, p, ctrl);
  }

  /* ✅ v10.12 — 2) KADO — grand tampon gratuit (vision image_url, JSON ok) */
  if (!dead.kado && process.env.KADO_API_KEY) {
    const ctrl = new AbortController();
    const model = RACE_SET.kado[0];
    const p = (async () => {
      const r = await httpJson(
        KADO_CHAT_URL,
        chatBody(parts, maxTok, model),
        { Authorization: 'Bearer ' + process.env.KADO_API_KEY },
        RACE_WINDOW_MS, ctrl);
      const text = openAiText(r);
      if (r.status === 200 && text && !looksUseless(text)) return { provider: 'kado', text };
      diagNote('race', 'kado', { status: r.status, empty: r.status === 200 });
      tried['kado:' + model] = r.status;
      if (r.status === 401 || r.status === 403) dead.kado = true;
      return null;
    })();
    addRacer('kado', 'kado:' + model, p, ctrl);
  }

  /* ✅ v10.12 — 3) CLOUDFLARE WORKERS AI — llama-4-scout (vision rapide) */
  if (!dead.cloudflare && CF_CHAT_URL && process.env.CLOUDFLARE_API_KEY) {
    const ctrl = new AbortController();
    const model = RACE_SET.cloudflare[0];
    const p = (async () => {
      const r = await httpJson(
        CF_CHAT_URL,
        chatBody(parts, maxTok, model),
        { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_KEY },
        RACE_WINDOW_MS, ctrl);
      const text = openAiText(r);
      if (r.status === 200 && text && !looksUseless(text)) return { provider: 'cloudflare/' + model.split('/').pop(), text };
      diagNote('race', 'cloudflare/' + model, { status: r.status, empty: r.status === 200 });
      tried['cloudflare:' + model] = r.status;
      if (r.status === 401 || r.status === 403) dead.cloudflare = true;
      return null;
    })();
    addRacer('cloudflare', 'cloudflare:' + model, p, ctrl);
  }

  /* 4) OpenRouter — Qwen2.5-VL-72B et Gemma-3-27B (manuscrit ET imprimé) */
  if (!dead.openrouter && process.env.OPENROUTER_API_KEY) {
    for (const model of RACE_SET.openrouter) {
      const ctrl = new AbortController();
      const p = (async () => {
        const r = await httpJson(
          'https://openrouter.ai/api/v1/chat/completions',
          chatBody(parts, maxTok, model),
          { Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY },
          RACE_WINDOW_MS, ctrl);
        const text = openAiText(r);
        if (r.status === 200 && text && !looksUseless(text)) return { provider: 'openrouter/' + model.split('/')[1], text };
        diagNote('race', 'openrouter/' + model, { status: r.status, empty: r.status === 200 });
        tried['openrouter:' + model] = r.status;
        if (r.status === 401 || r.status === 403) dead.openrouter = true;
        return null;
      })();
      addRacer('openrouter', 'openrouter:' + model, p, ctrl);
    }
  }

  /* 5) Groq — Llama-4-Scout (ultra rapide, bon sur l'imprimé et manuscrit net) */
  if (!dead.groq && process.env.GROQ_API_KEY) {
    const ctrl = new AbortController();
    const model = RACE_SET.groq[0];
    const p = (async () => {
      const r = await httpJson(
        'https://api.groq.com/openai/v1/chat/completions',
        chatBody(parts, maxTok, model),
        { Authorization: 'Bearer ' + process.env.GROQ_API_KEY },
        RACE_WINDOW_MS, ctrl);
      const text = openAiText(r);
      if (r.status === 200 && text && !looksUseless(text)) return { provider: 'groq/' + model, text };
      diagNote('race', 'groq/' + model, { status: r.status, empty: r.status === 200 });
      tried['groq:' + model] = r.status;
      if (r.status === 401 || r.status === 403) dead.groq = true;
      return null;
    })();
    addRacer('groq', 'groq:' + model, p, ctrl);
  }

  if (!racers.length) return null;

  /* ✅ v10.9b — GRÂCE GEMINI : la course garde « le premier utile gagne »
     (vitesse sur l'imprimé), MAIS si le gagnant n'est PAS Gemini et que
     Gemini est encore en course, on lui laisse 6 s de grâce : si sa
     transcription est plus DENSE (≥ 15 % de caractères de plus), elle
     remplace — Gemini lit le manuscrit penché là où les modèles rapides
     s'égarent (test réel : Groq livrait un texte approximatif en 5 s).
     Si Gemini échoue ou reste lent → on garde le résultat rapide, zéro
     régression de temps. */
  const tryWinner = async () => {
    const winner = await Promise.any(racers);
    if (!winner || winner.provider.indexOf('gemini/') === 0 || !geminiPromise || dead.gemini) {
      return winner;
    }
    try {
      const grace = await Promise.race([
        geminiPromise.catch(() => null),
        sleep(6000).then(() => null)
      ]);
      if (grace && grace.text && grace.provider && grace.provider.indexOf('gemini/') === 0
          && !looksUseless(grace.text)
          && grace.text.trim().length >= winner.text.trim().length * 1.15) {
        diagNote('race', 'gemini-grace', { adopted: true, geminiLen: grace.text.length, fastLen: winner.text.length });
        return grace;
      }
      diagNote('race', 'gemini-grace', { adopted: false });
    } catch (e) { /* grâce sans effet → winner rapide */ }
    return winner;
  };

  /* Course ! Le premier utile gagne (avec grâce Gemini), les autres sont coupés net. */
  try {
    const winner = await tryWinner();
    for (const ctrl of ctrls) { try { ctrl.abort(); } catch (_) {} }
    return winner;
  } catch (e) {
    return null; /* toute la course a échoué → secours séquentiel */
  }
}

/* ── chaîne de fournisseurs (image / doc) — v9.00 COURSE + SECOURS ──
   1) Course parallèle (≤ 13,5 s) : le premier modèle utile gagne.
   2) Secours séquentiel resserré : uniquement les modèles PAS encore
      essayés par la course, 12 s chacun, 1 retente sur 429/5xx si le
      budget le permet. Élève doit voir 0 erreur. */
async function generate(mode, v) {
  const started = Date.now();
  /* ✅ v10.9b — dead est RÉINITIALISÉ à CHAQUE requête : l'ancien flag
     module-scope ne repartait jamais (un 401/403 ponctuel mettait un
     fournisseur à la terre pour toute la vie de l'instance chaude). */
  dead.openrouter = false; dead.gemini = false; dead.groq = false; dead.kado = false; dead.cloudflare = false;
  const parts = partsFor(mode, v);
  /* ✅ v10.9 — 4500 pour l'OCR : une page manuscrite dense va jusqu'à ~500
     mots + instruction anti-« ... » (les [illisible] comptent) — 3000 tronquait
     parfois les pages pleines à mi-hauteur (finish_reason length = OCR coupé). */
  const maxTok = (mode === 'ocr' || mode === 'answer') ? 4500 : 1600;
  const left = () => TOTAL_BUDGET_MS - (Date.now() - started);
  const attempt = async (fn) => {
    try { return await fn(); } catch (e) { return { status: 0, data: null }; }
  };

  /* ── 1) LA COURSE ── */
  const tried = {};
  __diag.cur = newDiag();
  const win = await raceVision(parts, maxTok, tried);
  if (win && left() > 0) { __diag.cur = null; return win; }

  /* ── 2) SECOURS SÉQUENTIEL (modèles restants uniquement) ── */
  /* ✅ v10.9c — un modèle « essayé » par la course n'est sauté que si son
     échec était DÉFINITIF ; 429/503/0 (saturation) → RETENTE en secours :
     gemini-3.8-flash surchargé au moment de la course redevient jouable. */
  const triedModel = (prov, model) => {
    const v = tried[prov + ':' + model];
    if (v === undefined) return false;                 // pas essayé → jouable
    if (TRIABLE_RETRY(v)) return false;                // transitoire → jouable
    return true;                                       // échec définitif → sauté
  };

  /* Gemini — gemini-2.0-flash (flash-latest a déjà couru) */
  if (!dead.gemini && process.env.GEMINI_API_KEY && left() > 5000) {
    for (const model of GEMINI_MODELS) {
      if (triedModel('gemini', model)) continue;
      if (left() < 4000) break;
      for (const auth of [
        { 'x-goog-api-key': process.env.GEMINI_API_KEY },
        { Authorization: 'Bearer ' + process.env.GEMINI_API_KEY },
      ]) {
        const r = await attempt(() => httpJson(
          'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
          geminiBody(parts, maxTok), auth, Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.candidates && r.data.candidates[0]) {
          const text = geminiText(r);
          if (text && !looksUseless(text)) { __diag.cur = null; return { provider: 'gemini/' + model, text }; }
          diagNote('fallback', 'gemini/' + model, { status: r.status, empty: true });
          break; /* réponse inutile → modèle suivant */
        }
        diagNote('fallback', 'gemini/' + model, { status: r.status });
        if (r.status === 401 || r.status === 403) continue; /* autre style d'auth */
        if (r.status === 429 || r.status >= 500) { await sleep(RETRY_BACKOFF_MS); continue; }
        break; /* modèle indisponible → modèle suivant */
      }
    }
  }

  /* ✅ v10.12 — KADO (secours séquentiel) — le grand tampon gratuit */
  if (!dead.kado && process.env.KADO_API_KEY && left() > 5000) {
    for (const model of KADO_VISION) {
      if (triedModel('kado', model)) continue;
      if (left() < 4000) break;
      for (let tries = 0; tries < 2; tries++) {
        const r = await attempt(() => httpJson(
          KADO_CHAT_URL,
          chatBody(parts, maxTok, model),
          { Authorization: 'Bearer ' + process.env.KADO_API_KEY },
          Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
          const text = openAiText(r);
          if (text && !looksUseless(text)) { __diag.cur = null; return { provider: 'kado/' + model, text }; }
          diagNote('fallback', 'kado/' + model, { status: r.status, empty: true });
          break;
        }
        diagNote('fallback', 'kado/' + model, { status: r.status });
        if (r.status === 401 || r.status === 403) { dead.kado = true; break; }
        if (r.status === 429 || r.status >= 500 || r.status === 0) {
          if (left() < 4000) break;
          await sleep(RETRY_BACKOFF_MS);
          continue;
        }
        break;
      }
      if (dead.kado) break;
    }
  }

  /* ✅ v10.12 — CLOUDFLARE WORKERS AI (secours séquentiel, vision) */
  if (!dead.cloudflare && CF_CHAT_URL && process.env.CLOUDFLARE_API_KEY && left() > 5000) {
    for (const model of CF_VISION) {
      if (triedModel('cloudflare', model)) continue;
      if (left() < 4000) break;
      for (let tries = 0; tries < 2; tries++) {
        const r = await attempt(() => httpJson(
          CF_CHAT_URL,
          chatBody(parts, maxTok, model),
          { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_KEY },
          Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
          const text = openAiText(r);
          if (text && !looksUseless(text)) { __diag.cur = null; return { provider: 'cloudflare/' + model.split('/').pop(), text }; }
          diagNote('fallback', 'cloudflare/' + model, { status: r.status, empty: true });
          break;
        }
        diagNote('fallback', 'cloudflare/' + model, { status: r.status });
        if (r.status === 401 || r.status === 403) { dead.cloudflare = true; break; }
        if (r.status === 429 || r.status >= 500 || r.status === 0) {
          if (left() < 4000) break;
          await sleep(RETRY_BACKOFF_MS);
          continue;
        }
        break;
      }
      if (dead.cloudflare) break;
    }
  }

  /* OpenRouter — modèles gratuits restants */
  if (!dead.openrouter && process.env.OPENROUTER_API_KEY && left() > 5000) {
    for (const model of OR_VISION) {
      if (triedModel('openrouter', model)) continue;
      if (left() < 4000) break;
      for (let tries = 0; tries < 2; tries++) {
        const r = await attempt(() => httpJson(
          'https://openrouter.ai/api/v1/chat/completions',
          chatBody(parts, maxTok, model),
          { Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY },
          Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
          const text = openAiText(r);
          if (text && !looksUseless(text)) { __diag.cur = null; return { provider: 'openrouter/' + model.split('/')[1], text }; }
          diagNote('fallback', 'openrouter/' + model, { status: r.status, empty: true });
          break; /* réponse vide ou inutile → modèle suivant */
        }
        diagNote('fallback', 'openrouter/' + model, { status: r.status });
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

  /* Groq — maverick (scout a déjà couru) */
  if (!dead.groq && process.env.GROQ_API_KEY && left() > 5000) {
    for (const model of GROQ_VISION) {
      if (triedModel('groq', model)) continue;
      if (left() < 4000) break;
      for (let tries = 0; tries < 2; tries++) {
        const r = await attempt(() => httpJson(
          'https://api.groq.com/openai/v1/chat/completions',
          chatBody(parts, maxTok, model),
          { Authorization: 'Bearer ' + process.env.GROQ_API_KEY },
          Math.min(PROVIDER_TIMEOUT_MS, left())));
        if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
          const text = openAiText(r);
          if (text && !looksUseless(text)) { __diag.cur = null; return { provider: 'groq/' + model, text }; }
          diagNote('fallback', 'groq/' + model, { status: r.status, empty: true });
          break;
        }
        diagNote('fallback', 'groq/' + model, { status: r.status });
        if (r.status === 401 || r.status === 403) { dead.groq = true; break; }
        if (r.status === 429 || r.status >= 500 || r.status === 0) { await sleep(RETRY_BACKOFF_MS); continue; }
        break;
      }
      if (dead.groq) break;
    }
  }

  /* ✅ v10.1 — plus JAMAIS de boîte noire : l'échec total embarque le
     diagnostic (modèles essayés + codes HTTP). L'élève garde le même
     message simple ; les pages peuvent loguer `body.diag` en console. */
  const diagOut = __diag.cur; __diag.cur = null;
  throw Object.assign(new Error('ai_error'), { code: 'ai_error', diag: diagOut });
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

/* ✅ v9.5 — FIABILISATION « RÉPONDRE PAR PHOTO » (page Épreuves) :
   le mode 'answer' demande au modèle un verdict JSON
   {"readable": true, "text": "…"} ou {"readable": false, "reason": "…"}.
   Certains modèles répondent en texte brut, d'autres enveloppent le JSON
   de commentary ou de balises de code — le client recevait un texte non
   exploitable (cause « l'envoi d'image et l'extraction ne marchent pas »).
   Le serveur NORMALISE ici : la page reçoit TOUJOURS
   { readable, text, reason } — verdict tranché côté serveur, un seul
   format, aucune page ne re-devine. */
function extractAnswerVerdict(text) {
  const raw = String(text || '').trim();
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let obj = null;
  try { obj = JSON.parse(cleaned); } catch (e) { obj = null; }
  if (!obj || typeof obj !== 'object' || typeof obj.readable !== 'boolean') {
    const ext = extractJson(cleaned);
    obj = (ext && typeof ext === 'object' && typeof ext.readable === 'boolean') ? ext : null;
  }
  if (obj) {
    const t = String(obj.text || '').trim();
    const reason = String(obj.reason || '').trim();
    if (obj.readable === true && t) return { readable: true, text: t, reason: '' };
    if (obj.readable === false) {
      /* le modèle refuse : raison transmise telle quelle (FR/AN) */
      return { readable: false, text: '', reason: (reason || 'photo illisible').slice(0, 160) };
    }
  }
  /* Repli : le modèle a ignoré la consigne JSON et répondu le texte seul —
     ce texte EST la transcription (c'est le comportement voulu en fin de
     cascade). Vide ou refus phrase par phrase → illisible. */
  if (cleaned && !looksUseless(cleaned)) return { readable: true, text: cleaned, reason: '' };
  return { readable: false, text: '', reason: 'réponse illisible' };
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

  /* ✅ v10.12 — Relais KADO (texte, chat kit) — grand tampon gratuit */
  if (!dead.kado && process.env.KADO_API_KEY && left() > 3000) {
    const r = await attempt(() => httpJson(
      KADO_CHAT_URL,
      { model: 'kado', max_tokens: 900, temperature: 0.6, messages, safety_identifier: 'arvexa-school' },
      { Authorization: 'Bearer ' + process.env.KADO_API_KEY },
      Math.min(PROVIDER_TIMEOUT_MS, left())));
    if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
      const text = ((r.data.choices[0].message || {}).content || '').trim();
      if (text) return { provider: 'kado', text };
    }
    if (r.status === 401 || r.status === 403) dead.kado = true;
  }

  /* ✅ v10.12 — Relais CLOUDFLARE (texte, chat kit) */
  if (!dead.cloudflare && CF_CHAT_URL && process.env.CLOUDFLARE_API_KEY && left() > 3000) {
    for (const model of ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/openai/gpt-oss-120b', '@cf/qwen/qwen3.8-27b']) {
      if (left() < 3000) break;
      const r = await attempt(() => httpJson(
        CF_CHAT_URL,
        { model, max_tokens: 900, temperature: 0.6, messages },
        { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_KEY },
        Math.min(PROVIDER_TIMEOUT_MS, left())));
      if (r.status === 200 && r.data && r.data.choices && r.data.choices[0]) {
        const text = ((r.data.choices[0].message || {}).content || '').trim();
        if (text) return { provider: 'cloudflare', text };
      }
      if (r.status === 401 || r.status === 403) { dead.cloudflare = true; break; }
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
    } else if (v.mode === 'answer') {
      /* ✅ v9.5 — verdict normalisé { readable, text, reason } (voir extractAnswerVerdict) */
      json(res, 200, { ok: true, provider, data: extractAnswerVerdict(text) });
    } else {
      json(res, 200, { ok: true, provider, data: { text } });
    }
  } catch (e) {
    json(res, 502, { ok: false, error: (e && e.code) || 'ai_error', diag: (e && e.diag) || undefined });
  }
}

module.exports = handler;
module.exports.maxDuration = 60;
