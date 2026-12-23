// tests/fakes/fake-firestore.mjs
// ═══════════════════════════════════════════════════════════════════
// ✅ v10.17 (revue DT) — FIRESTORE SIMULÉ POUR LES TESTS, SANS RÉSEAU.
//
// Pourquoi : la revue exige de tester les handlers RÉELS (api/exam.js,
// api/verifier-paiement.mjs) sans jamais toucher Firestore, SasPay ni
// Telegram. Ce module fournit :
//   1. createFakeDb(seed) — un « db » qui implémente JUSTE la surface
//      utilisée par le code (collection/doc/where/orderBy/limit/get,
//      runTransaction, batch) avec les documents en mémoire ;
//   2. createFakeAdmin({ db, verifyIdToken }) — un module « firebase-admin »
//      factice dont auth().verifyIdToken() est CONTRÔLÉ PAR LE TEST
//      (résolu tout de suite, tard, ou jamais — pour déclencher le pendage
//      réel que le garde-fou 55 s existe pour traiter).
//
// Garanties :
//   - les transactions s'exécutent en SÉRIE (file de promesses) — même
//     sémantique observable que Firestore (une transaction par document à la
//     fois, la seconde lit l'état laissé par la première) : c'est ce qui
//     permet de tester l'anti double-crédit (claim atomique) de façon fidèle ;
//   - aucune requête réseau ne part de ces fakes.
//
// Sémantique des valeurs : les objets stockés/lus sont passés par RÉFÉRENCE
// (pas de clone JSON) afin de préserver les valeurs « réelles » Firestore
// que le code consomme : Timestamp simulé { toDate() }, Date, sentinelles
// FieldValue… Les tests traitent les documents lus comme immuables.
// ═══════════════════════════════════════════════════════════════════

export function createFakeDb(seed = {}) {
  const store = new Map(Object.entries(seed));
  let txQueue = Promise.resolve(); // sérialisation des transactions

  function snap(path) {
    const rec = store.get(path);
    return {
      exists: rec !== undefined,
      id: path.split('/').pop(),
      ref: makeRef(path),
      data: () => rec
    };
  }

  function makeRef(path) {
    return {
      _path: path,
      id: path.split('/').pop(),
      collection(sub) { return makeCollection(`${path}/${sub}`); },
      async get() { return snap(path); },
      async set(data, opts) {
        const rec = store.get(path) || {};
        store.set(path, (opts && opts.merge) ? { ...rec, ...data } : { ...data });
      },
      async update(data) {
        const rec = store.get(path) || {};
        store.set(path, { ...rec, ...data });
      },
      async delete() { store.delete(path); }
    };
  }

  function makeQuery(path) {
    const q = {
      _path: path,
      where() { return q; },
      orderBy() { return q; },
      limit() { return q; },
      async get() {
        const docs = [...store.keys()]
          .filter((k) => k.startsWith(`${path}/`))
          .sort()
          .map((k) => {
            const r = makeRef(k);
            return {
              id: r.id,
              ref: r,
              exists: true,
              data: () => store.get(k)
            };
          });
        return { docs, size: docs.length, empty: docs.length === 0, forEach(fn) { docs.forEach(fn); } };
      }
    };
    return q;
  }

  function makeCollection(path) {
    return {
      doc(id) { return makeRef(`${path}/${id}`); },
      where() { return makeQuery(path); },
      orderBy() { return makeQuery(path); },
      limit() { return makeQuery(path); },
      async add(data) {
        const id = `auto_${store.size}_${Math.random().toString(36).slice(2, 8)}`;
        const r = makeRef(`${path}/${id}`);
        await r.set(data);
        return r;
      }
    };
  }

  const db = {
    collection: (name) => makeCollection(name),

    /* Sentinelles consommées par le code (exam.js : getAdminServices()
       expose FieldValue = admin.firestore.FieldValue). Valeurs factices
       inoffensives : stockées telles quelles, jamais interprétées. */
    FieldValue: {
      serverTimestamp: () => ({ __sentinel: 'serverTimestamp' }),
      increment: (n) => ({ __sentinel: 'increment', by: Number(n) || 0 }),
      arrayUnion: (...v) => ({ __sentinel: 'arrayUnion', values: v }),
      arrayRemove: (...v) => ({ __sentinel: 'arrayRemove', values: v })
    },

    /* Transactions sérialisées (sémantique Firestore observable) :
       chaque transaction voit l'état laissé par la précédente. */
    runTransaction(fn) {
      const run = txQueue.then(() => fn({
        get: async (r) => snap(r._path),
        set: (r, data, opts) => r.set(data, opts),
        update: (r, data) => r.update(data),
        delete: (r) => r.delete()
      }));
      txQueue = run.catch(() => { /* la file continue même si une tx échoue */ });
      return run;
    },

    batch() {
      const ops = [];
      return {
        update(r, data) { ops.push(() => r.update(data)); return this; },
        set(r, data, opts) { ops.push(() => r.set(data, opts)); return this; },
        delete(r) { ops.push(() => r.delete()); return this; },
        async commit() { for (const op of ops) await op(); }
      };
    },

    /* Accès de debug pour les assertions */
    _store: store,
    _get(path) { return store.get(path); },
    _set(path, data) { store.set(path, data); }
  };
  return db;
}

/**
 * Module « firebase-admin » factice : auth().verifyIdToken() est contrôlé
 * par le test — soit une fonction fournie (résolue immédiatement), soit
 * une promesse PENDANTE jusqu'à control.resolveVerify()/rejectVerify()
 * (pendage réel : la requête est bloquée côté auth, exactement le scénario
 * que le garde-fou 55 s doit traiter sans jamais doubler la réponse).
 */
export function createFakeAdmin({ db, verifyIdToken } = {}) {
  const control = {
    /* Mode « instant » : si instantUser est posé, verifyIdToken résout tout de
       suite (fin normale avant le délai). Sinon, la promesse reste PENDANTE
       jusqu'à resolveVerify()/rejectVerify() — pendage réel contrôlé par le test. */
    instantUser: null,
    resolveVerify(user) { if (control._resolve) control._resolve(user); },
    rejectVerify(err) { if (control._reject) control._reject(err || new Error('token invalide')); },
    _resolve: null,
    _reject: null,
    verifyCalls: 0
  };

  const authImpl = {
    verifyIdToken(token) {
      control.verifyCalls += 1;
      if (typeof verifyIdToken === 'function') return Promise.resolve(verifyIdToken(token));
      if (control.instantUser) return Promise.resolve(control.instantUser);
      return new Promise((resolve, reject) => {
        control._resolve = resolve;
        control._reject = reject;
      });
    }
  };

  const fake = {
    apps: [],
    initializeApp() { this.apps.push({ name: `fake-${this.apps.length}` }); },
    credential: { cert: () => ({ projectId: 'fake-project' }) },
    auth: () => authImpl,
    firestore: () => db
  };

  return { fake, control };
}
