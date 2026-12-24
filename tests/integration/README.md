# Tests d'intégration Firestore — M1.1 (Firebase Emulator)

Suite d'intégration **réelle** pour M1 (cohérence sections instantanées ↔ compteurs) : le code de
production (`api/progress.js`, `scripts/recount-sections.js`) est exécuté contre le **véritable
Firebase Firestore Emulator** — API gRPC/REST réelles, transactions réelles, rejeux réels du SDK admin.

## Contenu

| Fichier | Rôle |
| --- | --- |
| `firebase.emulator.json` | Configuration **dédiée** de l'émulateur (Firestore : 127.0.0.1:8081, hub : 4400, UI désactivée). Le `firebase.json` de production n'est **pas** modifié. |
| `run-firestore.js` | Orchestrateur : génère des **credentials factices** en mémoire (clé RSA locale — aucune clé réelle), démarre l'émulateur, prouve le harnais (refus sans émulateur + échec réel sur assertion fausse), exécute la suite, arrête tout. |
| `firestore.m1.test.js` | La suite : TESTS A à E (voir ci-dessous). Garde anti-production : refuse de démarrer sans `FIRESTORE_EMULATOR_HOST`. |

## Prérequis

- Node ≥ 18 (testé : v24), Java ≥ 11 **sur le PATH** (l'émulateur Firestore est un process Java ; testé : OpenJDK 21).
- `npm install` à la racine (installe `firebase-admin` et la devDependency `firebase-tools`).
- Au premier lancement, `firebase-tools` télécharge le jar de l'émulateur (~40 Mo) : le démarrage peut prendre 1–3 minutes ; ensuite il est mis en cache.

## Commandes

```bash
# Commande principale : démarre l'émulateur, prouve le harnais, exécute TESTS A–E, arrête tout.
npm run test:integration:firestore

# Variante dev : exécute la suite contre un émulateur DÉJÀ démarré (sans le relancer).
# (utile en itération : firebase-tools emulators:start --only firestore \
#   --config tests/integration/firebase.emulator.json --project arvexa-fbf10 --headless)
npm run test:integration

# Régression complète (suites existantes, harnais mémoire) — inchangée :
npm test
```

Code de sortie : `0` = tout est passé ; `1` = au moins une vérification a échoué (ou une preuve de
harnais manquée). La suite **échoue réellement** quand une assertion est fausse — c'est démontré à
chaque exécution par l'autotest négatif de l'orchestrateur.

## Scénarios exécutés (tous sur l'émulateur, code de production réel)

| Test | Contenu |
| --- | --- |
| **A** | Création d'une section : chapitre + section créés réellement, `sectionsCount` initialisé, données intactes (`rawInput` mot pour mot, brouillon), absence de doublon, **preuve REST brute** (lecture via l'API HTTP du vrai émulateur). |
| **B / B2** | Deux créations **simultanées** avec le même `opId` : chapitre **nouveau** puis chapitre **déjà existant** — même `chapterId`/`sectionId` des deux côtés, exactement une réponse `replayed:true`, un seul document, un seul incrément, aucun double `markDailyActivity`, journal `creationOps` correct. |
| **C** | Deux **suppressions** simultanées du même document : une seule effective, une réponse `alreadyDeleted:true`, un seul décrément, `sectionsCount` == réel, l'autre section intacte. |
| **D** | Cohérence compteur ↔ documents réels : 0, 1, plusieurs sections ; création→suppression ; cinq opérations successives — comparaison à **chaque étape** + cohérence de la vue dashboard (`getDashboard` réel). |
| **E** | `scripts/recount-sections.js` **exclusivement sur l'émulateur** : simulation par défaut sans écriture ; refus sans `--apply --yes` ; correction d'un compteur volontairement erroné **sans toucher aux autres champs** ; section **ajoutée pendant la fenêtre** simulation→application (valeur ACTUELLE écrite, jamais celle de la simulation — grâce au flag de testabilité `--apply-delay-ms`) ; écart résolu entre-temps (« déjà cohérent ») ; garde sans credentials (exit 2). |

## Isolation et sécurité

- **Jamais la production** : la suite et le script de recalcul ne s'exécutent qu'avec
  `FIRESTORE_EMULATOR_HOST` défini ; la suite **refuse** de démarrer sans (exit 1, vérifié à chaque
  exécution par l'orchestrateur). Les credentials fournis à l'émulateur sont **factices** (générés
  en mémoire par l'orchestrateur) : même une exécution accidentelle hors émulateur serait impossible
  sans clé valide.
- **Aucune clé réelle** : ni lue, ni copiée, ni committée. Ne JAMAIS placer de service account réel
  dans ce dossier.
- **Données de test isolées** : UIDs `m11-test-*`, opIds `m11-*`, contenus artificiels ; chaque
  scénario nettoie ses données (suppression récursive manuelle, sans dépendance supplémentaire).
- **Règles de production intactes** : l'accès admin SDK bypass les règles de sécurité — cette suite
  valide la **logique applicative M1** (transactions, compteurs, idempotence), pas les règles
  Firestore (hors périmètre).
- Ports locaux uniquement : 8081 (Firestore), 4400 (hub). Aucune connexion sortante.

## Dépendances ajoutées (justification)

- `firebase-tools` (devDependency) : **seul outil officiel** pour exécuter le Firestore Emulator.
- `--apply-delay-ms` dans `scripts/recount-sections.js` : flag de testabilité (défaut 0,
  comportement de production inchangé) permettant d'injecter une création concurrente **entre** la
  simulation et l'application pour prouver le recompte réel à l'écriture (TEST E4).
