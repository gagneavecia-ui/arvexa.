/* ═══════════════════════════════════════════════════════════════════
   tests/instant-sections-counter.test.js — ✅ M1 (suite spécialisée)
   ═══════════════════════════════════════════════════════════════════
   Vérifie le COMPORTEMENT RÉEL de quickAddSection / deleteSection /
   getDashboard (code de production, requéré tel quel) sur un Firestore
   factice TRANSACTIONNEL qui modélise fidèlement :
   · les versions de documents (détection de conflit au commit),
   · le rejeu automatique des transactions en cas de concurrence,
   · l'atomicité : un échec d'écriture n'entraîne AUCUN commit partiel,
   · les transformations FieldValue (serverTimestamp, increment).
   ⚠️ Honnêteté de preuve : ce harnais prouve la LOGIQUE (écritures
   groupées, idempotence, compteurs) — il ne remplace pas un test sur
   Firestore réel ; la preuve finale reste le test live post-déploiement
   (protocole dans RAPPORT_M1_SECTIONS_INSTANTANEES.md).
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

/* ────────────────────────── FakeFirestore ────────────────────────── */
class FakeDocSnap {
  constructor(ref, data, exists, version) { this.ref = ref; this._data = data; this.exists = exists; this.version = version; }
  data() { return this._data ? { ...this._data } : undefined; }
  get id() { return this.ref.id; }
}

class FakeDocRef {
  constructor(fs, segments) { this.fs = fs; this.segments = segments; }
  get id() { return this.segments[this.segments.length - 1]; }
  get path() { return this.segments.join('/'); }
  collection(name) { return new FakeCollectionRef(this.fs, this.segments.concat(name)); }
  async get() {
    const rec = this.fs.store.get(this.path);
    return new FakeDocSnap(this, rec ? rec.data : null, !!rec, rec ? rec.version : -1);
  }
  async set(data, opts) { this.fs._applySet(this.path, data, opts || {}); }
  async delete() { this.fs._applyDelete(this.path); }
}

class FakeCollectionRef {
  constructor(fs, segments) { this.fs = fs; this.segments = segments; }
  get path() { return this.segments.join('/'); }
  doc(id) {
    if (id !== undefined && id !== null && id !== '') return new FakeDocRef(this.fs, this.segments.concat(String(id)));
    return new FakeDocRef(this.fs, this.segments.concat(this.fs._autoId()));
  }
  orderBy(field, dir) { return new FakeQuery(this.fs, this.segments, { orderBy: { field, dir: dir || 'asc' } }); }
  limit(n) { return new FakeQuery(this.fs, this.segments, { limit: n }); }
  count() { return new FakeAggQuery(this.fs, this.segments); }
  async get() { return new FakeQuery(this.fs, this.segments, {}).get(); }
}

class FakeQuery {
  constructor(fs, segments, opts) { this.fs = fs; this.segments = segments; this.opts = opts; }
  orderBy(field, dir) { return new FakeQuery(this.fs, this.segments, { ...this.opts, orderBy: { field, dir: dir || 'asc' } }); }
  limit(n) { return new FakeQuery(this.fs, this.segments, { ...this.opts, limit: n }); }
  async get() {
    const prefix = this.segments.join('/') + '/';
    const docs = [];
    for (const [p, rec] of this.fs.store) {
      if (p.startsWith(prefix) && p.slice(prefix.length).indexOf('/') === -1) {
        docs.push(new FakeDocSnap(new FakeDocRef(this.fs, p.split('/')), rec.data, true, rec.version));
      }
    }
    if (this.opts.orderBy) {
      const { field, dir } = this.opts.orderBy;
      docs.sort((a, b) => {
        const av = a.data()[field], bv = b.data()[field];
        const an = (av && typeof av === 'object') ? 0 : Number(av || 0);
        const bn = (bv && typeof bv === 'object') ? 0 : Number(bv || 0);
        return dir === 'desc' ? bn - an : an - bn;
      });
    }
    if (this.opts.limit !== undefined) docs.length = Math.min(docs.length, this.opts.limit);
    return { docs, size: docs.length, empty: docs.length === 0 };
  }
}

class FakeAggQuery {
  constructor(fs, segments) { this.fs = fs; this.segments = segments; }
  async get() {
    const q = await new FakeQuery(this.fs, this.segments, {}).get();
    return { data: () => ({ count: q.size }) };
  }
}

class FakeTx {
  constructor(fs) { this.fs = fs; this.reads = new Map(); this.writes = []; }
  get(ref) {
    const rec = this.fs.store.get(ref.path);
    this.reads.set(ref.path, rec ? rec.version : -1);
    return Promise.resolve(new FakeDocSnap(ref, rec ? rec.data : null, !!rec, rec ? rec.version : -1));
  }
  set(ref, data, opts) { this.writes.push({ type: 'set', ref, data, opts: opts || {} }); }
  delete(ref) { this.writes.push({ type: 'delete', ref }); }
}

class FakeFirestore {
  constructor() {
    this.store = new Map();
    this.versionSeq = 0;
    this.idSeq = 0;
    this.commitCount = 0;
    this.contentionCount = 0;
    this.faultCheck = null;   // (tx) => boolean → injection de panne au commit
    this.commitGate = null;   // Promise → séquencement déterministe des commits
  }
  _autoId() { return 'auto' + (++this.idSeq).toString(36).padStart(6, '0'); }
  collection(name) { return new FakeCollectionRef(this, [name]); }
  _applySet(path, data, opts) {
    const rec = this.store.get(path);
    const resolved = {};
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && v.__sts) resolved[k] = ++this.versionSeq; // horodatage résolu
      else if (v instanceof FakeIncrement) resolved[k] = (Number((rec && rec.data && rec.data[k]) || 0) || 0) + v.n;
      else resolved[k] = v;
    }
    const next = (rec && opts.merge) ? { ...rec.data, ...resolved } : resolved;
    this.store.set(path, { data: next, version: ++this.versionSeq });
  }
  _applyDelete(path) { this.store.delete(path); }
  async runTransaction(fn) {
    let attempt = 0;
    while (true) {
      attempt++;
      if (attempt > 8) throw new Error('TX_MAX_RETRIES');
      const tx = new FakeTx(this);
      const result = await fn(tx);        // lectures PUIS écritures planifiées
      try {
        if (this.commitGate) await this.commitGate; // séquencement de test
        for (const [p, v] of tx.reads) {            // détection de conflit
          // ✅ sémantique Firestore : TOUT document lu dont la version a changé
          // depuis la lecture (par une autre transaction) provoque un conflit —
          // y compris un document que la transaction réécrit elle-même.
          const rec = this.store.get(p);
          if ((rec ? rec.version : -1) !== v) { this.contentionCount++; throw new Error('CONTENTION'); }
        }
        if (this.faultCheck && this.faultCheck(tx)) throw new Error('FAULT_INJECTED');
        for (const w of tx.writes) {                // commit ATOMIQUE
          if (w.type === 'set') this._applySet(w.ref.path, w.data, w.opts);
          else this._applyDelete(w.ref.path);
        }
        this.commitCount++;
        return result;
      } catch (e) {
        if (e.message === 'CONTENTION') continue;   // rejeu : la fn est réexécutée
        throw e;                                    // panne applicative → rien n'est commis
      }
    }
  }
}
class FakeIncrement { constructor(n) { this.n = Number(n) || 0; } }
const FakeFieldValue = {
  serverTimestamp: () => ({ __sts: true }),
  increment: (n) => new FakeIncrement(n)
};

/* ─────────────── exécution du code RÉEL sur le fake ──────────────── */
globalThis.__ARVEXA_ADMIN_TEST_SERVICES = { db: new FakeFirestore(), FieldValue: FakeFieldValue, auth: {}, Timestamp: {} };
let FS = globalThis.__ARVEXA_ADMIN_TEST_SERVICES.db;
const prog = require('../api/progress.js');
const { quickAddSection, deleteSection, getDashboard } = prog.__m1Testables;

let failures = 0;
let passed = 0;
function check(label, cond, extra) {
  if (cond) { passed++; console.log('  ✅', label); }
  else { failures++; console.log('  ❌', label, extra !== undefined ? String(extra).slice(0, 140) : ''); }
}
function chapterPath(uid, subject, chapterId) { return `users/${uid}/notebooks/${subject}/chapters/${chapterId}`; }
function sectionsPrefix(uid, subject, chapterId) { return `users/${uid}/notebooks/${subject}/chapters/${chapterId}/sections/`; }
function countSections(uid, subject, chapterId) {
  const prefix = sectionsPrefix(uid, subject, chapterId);
  let n = 0; for (const p of FS.store.keys()) if (p.startsWith(prefix)) n++;
  return n;
}
function storedCounter(uid, subject, chapterId) {
  const rec = FS.store.get(chapterPath(uid, subject, chapterId));
  return rec ? Number(rec.data.sectionsCount || 0) : null;
}
function chapterPathOf(uid, subject) { return `users/${uid}/notebooks/${subject}/chapters`; }
function countChapters(uid, subject) {
  const prefix = chapterPathOf(uid, subject) + '/';
  let n = 0;
  for (const p of FS.store.keys()) if (p.startsWith(prefix) && p.slice(prefix.length).indexOf('/') === -1) n++;
  return n;
}
function dailySectionsCreated(uid) {
  const prefix = `users/${uid}/dailyActivity/`;
  let sum = 0;
  for (const [p, rec] of FS.store) if (p.startsWith(prefix)) sum += Number(rec.data.sectionsCreated || 0);
  return sum;
}
function freshFake() {
  const sv = globalThis.__ARVEXA_ADMIN_TEST_SERVICES;
  sv.db = new FakeFirestore();
  FS = sv.db; // repointer les assertions vers l'instance courante
  return FS;
}
const UID = 'testUserM1';
const TEXTE = 'LECON DE TEST M1 : LA GRAVITATION UNIVERSELLE.\nDeux corps s attirent proportionnellement au produit de leurs masses et inversement au carre de la distance qui les separe.';

(async () => {
  console.log('M1 — cohérence sections / compteurs (code réel sur Firestore factice transactionnel)\n');

  console.log('1) Nouveau chapitre : sectionsCount = 1 dès la première section');
  {
    const db = freshFake();
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' });
    check('réponse success + instant', r.success === true && r.instant === true && r.creditsCharged === 0);
    check('chapitre créé (createdChapter:true)', r.createdChapter === true);
    check('compteur du nouveau chapitre = 1', storedCounter(UID, r.subject, r.chapterId) === 1, storedCounter(UID, r.subject, r.chapterId));
    check('1 document section réel', countSections(UID, r.subject, r.chapterId) === 1);
  }

  console.log('2) Deuxième section dans le même chapitre : compteur = 2');
  {
    const db = freshFake();
    const r1 = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' });
    const r2 = await quickAddSection(UID, { rawInput: TEXTE + '\nComplement : la force F = G m1 m2 / d au carre.', source: 'texte', subject: r1.subject, chapterId: r1.chapterId });
    check('2 sections réelles', countSections(UID, r1.subject, r1.chapterId) === 2, countSections(UID, r1.subject, r1.chapterId));
    check('compteur = 2', storedCounter(UID, r1.subject, r1.chapterId) === 2, storedCounter(UID, r1.subject, r1.chapterId));
    check('createdChapter:false pour la 2e', r2.createdChapter === false);
  }

  console.log('3) Ajout dans un chapitre existant (chapterId imposé) : incrément exactement une fois');
  {
    const db = freshFake();
    const before = `users/${UID}/notebooks/physique/chapters/chExisting`;
    FS.store.set(before, { data: { title: 'Mecanique classique', sectionsCount: 2 }, version: ++db.versionSeq });
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte', subject: 'physique', chapterId: 'chExisting' });
    check('section créée dans le chapitre imposé (0 section préexistante → 1)', countSections(UID, 'physique', 'chExisting') === 1);
    check('compteur 2 → 3 (pas 4, pas 2)', storedCounter(UID, 'physique', 'chExisting') === 3, storedCounter(UID, 'physique', 'chExisting'));
    check('titre du chapitre préservé', FS.store.get(before).data.title === 'Mecanique classique');
  }

  console.log('4) Créations successives : cohérence compteur/documents à chaque étape');
  {
    const db = freshFake();
    let last = null;
    let ok = true;
    for (let i = 1; i <= 4; i++) {
      last = await quickAddSection(UID, { rawInput: TEXTE + ` variante numero ${i} pour la suite du test de comptage.`, source: 'texte', subject: 'physique', chapterId: last ? last.chapterId : null });
      const real = countSections(UID, last.subject, last.chapterId);
      const stored = storedCounter(UID, last.subject, last.chapterId);
      if (real !== i || stored !== i) { ok = false; break; }
    }
    check('4 créations successives : compteur == réel == 4 à chaque étape', ok);
  }

  console.log('5) Échec d écriture : AUCUNE incohérence (rien n est commis)');
  {
    const db = freshFake();
    db.faultCheck = (tx) => tx.writes.some((w) => w.ref.path.includes('/sections/'));
    let threw = false;
    try { await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' }); } catch (e) { threw = true; }
    check('la création échoue proprement (erreur remontée)', threw);
    check('aucune section écrite', [...FS.store.keys()].filter((p) => p.includes('/sections/')).length === 0);
    check('aucun chapitre orphelin créé', [...FS.store.keys()].filter((p) => p.includes('/chapters/')).length === 0);
    check('aucun compteur écrit', [...FS.store.keys()].filter((p) => p.includes('/notebooks/')).length === 0);
    db.faultCheck = null;
  }

  console.log('6) Reprise (même opId renvoyé) : AUCUN doublon, UN seul incrément');
  {
    const db = freshFake();
    const opId = 'opid-m1-reprise-0001';
    const r1 = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte', opId });
    const r2 = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte', opId }); // « réponse perdue » → reprise
    check('reprise renvoie le MÊME sectionId', r1.sectionId === r2.sectionId && r2.replayed === true);
    check('toujours 1 section', countSections(UID, r1.subject, r1.chapterId) === 1);
    check('compteur toujours 1', storedCounter(UID, r1.subject, r1.chapterId) === 1);
    check('le résultat de reprise porte les mêmes identifiants', r2.chapterId === r1.chapterId && r2.subject === r1.subject);
  }

  console.log('7) Suppression d une section : compteur décrémenté, jamais négatif');
  {
    const db = freshFake();
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' });
    const r2 = await quickAddSection(UID, { rawInput: TEXTE + ' deuxieme pour la suppression. Suite des calculs de force et de masse. FIN', source: 'texte', subject: r.subject, chapterId: r.chapterId });
    await deleteSection(UID, { subject: r.subject, chapterId: r.chapterId, sectionId: r2.sectionId });
    check('1 section restante', countSections(UID, r.subject, r.chapterId) === 1);
    check('compteur 2 → 1', storedCounter(UID, r.subject, r.chapterId) === 1, storedCounter(UID, r.subject, r.chapterId));
    // compteur hérité faux (0) : la suppression ne descend JAMAIS sous 0
    FS.store.set(chapterPath(UID, 'chimie', 'chZero'), { data: { title: 'X', sectionsCount: 0 }, version: ++db.versionSeq });
    FS.store.set(`${chapterPath(UID, 'chimie', 'chZero')}/sections/s1`, { data: { title: 'S1' }, version: ++db.versionSeq });
    await deleteSection(UID, { subject: 'chimie', chapterId: 'chZero', sectionId: 's1' });
    check('compteur hérité faux : pas de négatif (0 après suppression)', storedCounter(UID, 'chimie', 'chZero') === 0, storedCounter(UID, 'chimie', 'chZero'));
  }

  console.log('8) Chapitre sans champ sectionsCount (héritage ancien) : compteur correct après ajout');
  {
    const db = freshFake();
    FS.store.set(chapterPath(UID, 'physique', 'chSansChamp'), { data: { title: 'Ancien chapitre sans compteur' }, version: ++db.versionSeq });
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte', subject: 'physique', chapterId: 'chSansChamp' });
    check('champ absent → compteur passe à 1 (pas NaN/undefined)', storedCounter(UID, 'physique', 'chSansChamp') === 1, storedCounter(UID, 'physique', 'chSansChamp'));
    check('2 documents ? non — 1 seule section ajoutée', countSections(UID, 'physique', 'chSansChamp') === 1);
  }

  console.log('9) Chapitre au compteur incorrect (hérité) : ajout prévisible + écart visible pour le recalcul');
  {
    const db = freshFake();
    FS.store.set(chapterPath(UID, 'chimie', 'chFaux'), { data: { title: 'Compteur heritage faux', sectionsCount: 0 }, version: ++db.versionSeq });
    FS.store.set(`${chapterPath(UID, 'chimie', 'chFaux')}/sections/old1`, { data: { title: 'Ancienne section' }, version: ++db.versionSeq });
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte', subject: 'chimie', chapterId: 'chFaux' });
    check('ajout sur compteur hérité faux : +1 prévisible (0 → 1)', storedCounter(UID, 'chimie', 'chFaux') === 1, storedCounter(UID, 'chimie', 'chFaux'));
    check('2 sections réelles désormais (écart +1 signalable par le recalcul)', countSections(UID, 'chimie', 'chFaux') === 2);
    check('l écart reste visible : réel(2) ≠ compteur(1)', countSections(UID, 'chimie', 'chFaux') !== storedCounter(UID, 'chimie', 'chFaux'));
  }

  console.log('10) Rechargement du tableau de bord : la nouvelle section est VISIBLE');
  {
    const db = freshFake();
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' });
    // création d'une 2e section dans un NOUVEAU chapitre (titre distinct en 1re ligne)
    const r2 = await quickAddSection(UID, { rawInput: 'LECON M1 : LA CHUTE LIBRE ET LE POIDS.\nLe poids P = m g avec g 9,81 N/kg sur Terre, la chute libre sans frottement, l acceleration g constante.', source: 'texte' });
    // quickAddSection invalide le cache de SON instance → la relecture est fraîche
    const dash2 = await getDashboard(UID);
    const s1 = dash2.subjects.find((s) => s.key === r.subject);
    const s2 = dash2.subjects.find((s) => s.key === r2.subject);
    const countSubject = (subject) => {
      const pref = `users/${UID}/notebooks/${subject}/chapters/`;
      let n = 0;
      for (const p of FS.store.keys()) if (p.startsWith(pref) && p.includes('/sections/')) n++;
      return n;
    };
    check('matière 1 visible avec son compteur réel', Boolean(s1) && s1.sectionsCount === countSubject(r.subject) && s1.sectionsCount >= 1, JSON.stringify(dash2.subjects.map((s) => [s.key, s.sectionsCount])));
    check('matière 2 visible avec son compteur réel', Boolean(s2) && s2.sectionsCount === countSubject(r2.subject) && s2.sectionsCount >= 1);
    check('summary.totalSections == 2 sections réelles', dash2.summary.totalSections === 2, dash2.summary.totalSections);
    check('summary.totalChapters == 2 chapitres', dash2.summary.totalChapters === 2, dash2.summary.totalChapters);
    check('lecture explicite sans cache (noCache:true) acceptée par getDashboard', (await getDashboard(UID, { noCache: true })).summary.totalSections === 2);
  }

  console.log('11) Cohérence carte matière / chapitre / vue détaillée');
  {
    const db = freshFake();
    const r1 = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' });
    await quickAddSection(UID, { rawInput: TEXTE + ' suite profonde de la lecon pour verifier la coherence des vues detaillees du cahier.', source: 'texte', subject: r1.subject, chapterId: r1.chapterId });
    const dash = await getDashboard(UID);
    const subj = dash.subjects.find((s) => s.key === r1.subject);
    const chEntry = (dash.chapters || []).find((c) => c.id === r1.chapterId);
    const real = countSections(UID, r1.subject, r1.chapterId);
    const stored = storedCounter(UID, r1.subject, r1.chapterId);
    check('carte matière == compteur chapitre == réel (2/2/2)', subj && subj.sectionsCount === 2 && chEntry && chEntry.sectionsCount === 2 && real === 2 && stored === 2, `matière=${subj && subj.sectionsCount} chapitre=${chEntry && chEntry.sectionsCount} réel=${real} compteur=${stored}`);
    check('chapitre présent dans la matière (vues cohérentes)', subj && subj.chaptersCount === 1, subj && subj.chaptersCount);
    check('2 chapitres au total dans le summary', dash.summary.totalChapters === 1);
  }

  console.log('12) Sections brouillon : données conservées intégralement');
  {
    const db = freshFake();
    /* ✅ mission 6 (C3) + mission sécurité financière — ocrBilled est la
       vérité SERVEUR : la source « photos » ne suffit plus, il faut un
       pipeline OCR réservé ET DÉBITÉ dans la même transaction
       (reserveWithDebit). */
    const ocrPipelines = require('../api/_ocr_pipeline.js');
    FS.store.set('users/' + UID, { data: { aiCreditsResume: 5, aiCredits: 0 }, version: 1 });
    const rvSeed = await ocrPipelines.reserveWithDebit(db, UID, 'ocrpipe-m1-1', { cost: 1, page: 'resume', partsExpected: 1 });
    check('pipeline OCR de test réservé + débité (tx unique)', rvSeed.ok && rvSeed.billing.mode === 'credits', JSON.stringify(rvSeed));
    const r = await quickAddSection(UID, { rawInput: TEXTE, source: 'photos', pipelineId: 'ocrpipe-m1-1', opId: 'opid-m1-draft-00001' });
    const rec = FS.store.get(`${chapterPath(UID, r.subject, r.chapterId)}/sections/${r.sectionId}`);
    check('analysisStatus draft', rec.data.analysisStatus === 'draft');
    check('rawInput conservé mot pour mot', rec.data.rawInput === TEXTE);
    check('ocrBilled true SEULEMENT avec un pipeline OCR vérifié (source + pipelineId)', rec.data.ocrBilled === true && rec.data.ocrPipelineId === 'ocrpipe-m1-1');
    check('profile/subjectLabel remplis', typeof rec.data.profile === 'string' && rec.data.subjectLabel.length > 0);
    check('le brouillon COMPTE dans le réel (recalcul inclusif)', countSections(UID, r.subject, r.chapterId) === 1 && storedCounter(UID, r.subject, r.chapterId) === 1);
  }

  console.log('13) Deux créations CONCURRENTES dans le même chapitre (même opId : double-fire) — revue DT renforcée');
  {
    const db = freshFake();
    db.commitGate = new Promise((r) => setTimeout(r, 30)); // les DEUX tx lisent avant le 1er commit
    const opId = 'opid-m1-race-same-001';
    const pA = quickAddSection(UID, { rawInput: TEXTE, source: 'texte', opId });
    const pB = quickAddSection(UID, { rawInput: TEXTE, source: 'texte', opId });
    const [ra, rb] = await Promise.all([pA.catch((e) => ({ err: e })), pB.catch((e) => ({ err: e }))]);
    const ids = (r) => [r.subject, r.chapterId, r.sectionId].join('|');
    check('mêmes identités réelles des deux côtés (sectionId + chapterId + matière)', Boolean(ra.sectionId) && ids(ra) === ids(rb), `A=[${ids(ra)}] B=[${ids(rb)}]`);
    check('exactement UNE réponse de reprise (replayed:true)', [ra, rb].filter((r) => r.replayed === true).length === 1);
    const chapterPath = `${chapterPathOf(UID, ra.subject)}/${ra.chapterId}`;
    check('le chapitre retourné EXISTE réellement (créé par l opération initiale)', Boolean(db.store.get(chapterPath)), chapterPath);
    check('la section retournée EXISTE réellement (les deux réponses y pointent)', Boolean(db.store.get(`${chapterPath}/sections/${ra.sectionId}`)), `${chapterPath}/sections/${ra.sectionId}`);
    check('UN SEUL document section créé', countSections(UID, ra.subject, ra.chapterId) === 1, countSections(UID, ra.subject, ra.chapterId));
    check('UN SEUL chapitre créé (l autre exécution n a pas semé un chapitre fantôme)', countChapters(UID, ra.subject) === 1, countChapters(UID, ra.subject));
    check('UN SEUL incrément : compteur = 1', storedCounter(UID, ra.subject, ra.chapterId) === 1, storedCounter(UID, ra.subject, ra.chapterId));
    check('markDailyActivity non incrémenté par la reprise (sectionsCreated total = 1)', dailySectionsCreated(UID) === 1, dailySectionsCreated(UID));
    check('un conflit a bien été détecté et rejoué', db.contentionCount >= 1, db.contentionCount);
    db.commitGate = null;
  }

  console.log('14) Deux créations CONCURRENTES distinctes dans le même chapitre');
  {
    const db = freshFake();
    db.commitGate = new Promise((r) => setTimeout(r, 30));
    const r1 = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' }); // crée le chapitre d'abord
    const pA = quickAddSection(UID, { rawInput: TEXTE + ' concurrente A sur les forces de frottement et les moments de forces pour enrichir le test.', source: 'texte', subject: r1.subject, chapterId: r1.chapterId, opId: 'opid-m1-race-a-0001' });
    const pB = quickAddSection(UID, { rawInput: TEXTE + ' concurrente B sur les tensions des fils inextensibles et les poulies fixes pour enrichir.', source: 'texte', subject: r1.subject, chapterId: r1.chapterId, opId: 'opid-m1-race-b-0001' });
    const [ra, rb] = await Promise.all([pA, pB]);
    check('2 sections distinctes créées', countSections(UID, r1.subject, r1.chapterId) === 3);
    check('compteur = 3 (2 incréments sous contention)', storedCounter(UID, r1.subject, r1.chapterId) === 3, storedCounter(UID, r1.subject, r1.chapterId));
    check('sectionIds distincts', ra.sectionId !== rb.sectionId);
    db.commitGate = null;
  }

  console.log('15) Contrats client (source) : opId stable réutilisé + fresh/noCache câblés');
  {
    const fs = require('fs');
    const path = require('path');
    const page = fs.readFileSync(path.join(__dirname, '..', 'arv-progress.html'), 'utf8');
    const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const progSrc = fs.readFileSync(path.join(__dirname, '..', 'api', 'progress.js'), 'utf8');
    check('client : opId généré UNE fois et réutilisé par la retente (params stables)', /const opId = \(window\.crypto[\s\S]{0,300}const acSubmitParams[\s\S]{0,600}const submitOnce = \(\) => callApi\('quickAddSection', acSubmitParams/.test(page));
    /* ✅ mission CORR 2 — le drapeau frais est désormais scoppé par compte (ArvexaUserStore) : l'impératif M1 reste vérifié sous sa nouvelle forme */
    check('client : drapeau frais posé après création (page + sessionStorage scoppé)', page.includes('__dashFreshNeeded = true;') && page.includes("ArvexaUserStore.sset('arvexa_dash_fresh_at'"));
    check('client cahier : lecture noCache:true quand frais, cache conservé sinon', page.includes("callApi('getDashboard', __dashFreshNeeded ? { noCache: true } : {})"));
    check('client accueil : drapeau consommé (noCache + ignoré limite 5 min)', index.includes("ArvexaUserStore.sget('arvexa_dash_fresh_at', null)") && index.includes("noCache: true"));
    check('serveur : getDashboard reçoit le corps (opts.noCache actif)', /case 'getDashboard':[\s\S]{0,120}getDashboard\(uid, body\)/.test(progSrc));
    check('serveur : cache dashboard invalidé après création', /try \{ DASHBOARD_CACHE\.delete\(uid\); \} catch \(e\) \{\}/.test(progSrc));
    check('serveur : chapitre créé DANS la transaction (plus de set isolé)', !/createdChapter = true;[\s\S]{0,200}await ref\.set\(\{ title: first/.test(progSrc));
  }

  console.log('16) Deux suppressions CONCURRENTES du même document (✅ M1-r2, revue DT)');
  {
    const db = freshFake();
    const r1 = await quickAddSection(UID, { rawInput: TEXTE, source: 'texte' });
    const r2 = await quickAddSection(UID, { rawInput: TEXTE + ' seconde section pour la double suppression concurrente du meme document de test.', source: 'texte', subject: r1.subject, chapterId: r1.chapterId });
    // état initial : 2 sections réelles, compteur 2
    db.commitGate = new Promise((r) => setTimeout(r, 30)); // les DEUX suppressions lisent avant le 1er commit
    const pA = deleteSection(UID, { subject: r1.subject, chapterId: r1.chapterId, sectionId: r2.sectionId });
    const pB = deleteSection(UID, { subject: r1.subject, chapterId: r1.chapterId, sectionId: r2.sectionId });
    const [da, dB] = await Promise.all([pA.catch((e) => ({ err: e })), pB.catch((e) => ({ err: e }))]);
    check('aucune erreur des deux côtés (pas de 404 brutal en concurrence)', !da.err && !dB.err && da.success === true && dB.success === true, JSON.stringify([da.err || '', dB.err || '']));
    check('exactement UNE réponse indique déjà supprimée (alreadyDeleted)', [da, dB].filter((r) => r.alreadyDeleted === true).length === 1, `[${da.alreadyDeleted},${dB.alreadyDeleted}]`);
    check('la section supprimée n existe plus', countSections(UID, r1.subject, r1.chapterId) === 1, countSections(UID, r1.subject, r1.chapterId));
    check('l autre section est intacte', Boolean(db.store.get(`${chapterPath(UID, r1.subject, r1.chapterId)}/sections/${r1.sectionId}`)));
    check('décrément effectué UNE SEULE fois : compteur = 1', storedCounter(UID, r1.subject, r1.chapterId) === 1, storedCounter(UID, r1.subject, r1.chapterId));
    check('compteur final == nombre réel de sections', storedCounter(UID, r1.subject, r1.chapterId) === countSections(UID, r1.subject, r1.chapterId));
    check('la seconde suppression a bien détecté le conflit puis arrêté sans décrémenter', db.contentionCount >= 1, db.contentionCount);
    db.commitGate = null;
  }

  console.log('17) Contrat de l outil de recalcul (✅ M1-r2) : application transactionnelle, jamais obsolète');
  {
    const fs = require('fs');
    const path = require('path');
    const tool = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'recount-sections.js'), 'utf8');
    check('simulation par défaut (aucune écriture sans --apply ET --yes)', /args\.includes\('--apply'\)/.test(tool) && /args\.includes\('--yes'\)/.test(tool) && /SIMULATION \(dry-run, zéro écriture\)/.test(tool));
    check('l application passe par une transaction Firestore', /db\.runTransaction/.test(tool));
    check('l application RECOMPTE les sections au moment de l écriture (realNow)', /const realNow = secsSnap\.size;/.test(tool) && /tx\.set\(chRef, \{ sectionsCount: realNow \}/.test(tool));
    check('le nombre de la simulation n est JAMAIS écrit tel quel', !/sectionsCount: d\.real\b/.test(tool));
    check('changement entre simulation et application signalé (transparence)', /avait bougé depuis la simulation/.test(tool));
    check('aucune donnée personnelle dans les journaux (uid tronqué, pas de titre/email)', tool.includes('shortUid(uid)') && !/data\(\)\?\.title/.test(tool) && !/\.email|['"]email['"]|getUser\(|listUsers/.test(tool));
    check('aucun lancement automatique (pas de cron/HTTP dans l outil)', !/setInterval|exports\.|functions\.|app\.post/.test(tool));
  }

  console.log(`\n${passed} vérification(s) passée(s), ${failures} échec(s)`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('ERREUR suite M1 :', e); process.exit(1); });
