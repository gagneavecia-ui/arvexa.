# RAPPORT M1.1 — CONFIGURATION FIREBASE EMULATOR ET TESTS D'INTÉGRATION FIRESTORE

> Rapport destiné à la direction technique (ChatGPT) et au fondateur. Rôle : ingénieur QA/tests d'intégration.
> Périmètre : **exclusivement** M1 (cohérence sections instantanées ↔ compteurs Firestore). Aucune fusion, aucun déploiement, aucune écriture sur des données réelles, aucun changement de `main`.

---

## 1. Date et heure de l'audit

| Événement | Horodatage |
| --- | --- |
| Audit initial avant modification (branche, versions, Java, configs) | **2026-12-24 ≈ 19:10–19:20 UTC** |
| Installation des dépendances + firebase-tools, diagnostic émulateur (16 itérations) | 2026-12-24 19:20–19:55 UTC |
| Exécution finale réussie de la suite d'intégration (68 ✅) | **2026-12-24 20:01–20:03 UTC** |
| Régression `npm test` (156 ✅) | 2026-12-24 20:02 UTC |
| Rédaction et publication du présent rapport | 2026-12-24 ≈ 20:10 UTC |

## 2. Branche et SHA exacts de départ

| Élément | Valeur |
| --- | --- |
| Dépôt | `gagneavecia-ui/arvexa.` |
| Branche de travail (obligatoire, respectée) | `fix/instant-sections-counter` |
| **Commit applicatif M1 (référence mission)** | **`af1c3d9a430f10df625701f36ae064f2c6d3378e`** — vérifié ancêtre du HEAD au démarrage (`git merge-base --is-ancestor`) |
| HEAD de départ de la mission | `d48080ac908ab69b8d0852bc1168d636b69281d1` (commit du rapport de validation finale M1 — ne contient que ce rapport) |
| `main` (référence comparaison) | `8eb7c6cfbc606b16f40dbb5cd81fb32e7da95ca1` — **non modifié** |
| État de l'arbre au démarrage | Propre, synchronisé avec le remote |

## 3. Configuration Firebase initiale (audit avant modification)

| Élément | Constat |
| --- | --- |
| `firebase.json` | Présent — `hosting` + `firestore.rules` + `storage.rules` uniquement. **Aucune section `emulators`.** Non modifié par cette mission. |
| `.firebaserc` | **Absent.** Aucun projet aliasé (contourné par `--project` explicite au lancement de l'émulateur). |
| `firebase-admin` | `^13.0.0` **déclarée** dans `package.json` mais **non installée** dans `node_modules` (le harnais mémoire de M1 l'évite par la couche de test `__ARVEXA_ADMIN_TEST_SERVICES`). |
| SDK client Firebase (web) / `firebase-functions` | Absents du projet. |
| `scripts/test` | 4 suites Node maison (`credits`, `v10-20-audit`, `v10-21`, `instant-sections-counter`) — convention **runner maison sans framework** de test. |
| Firebase Emulator | **Non configuré** avant cette mission (aucune section `emulators`, aucun `firebase-tools`, aucune suite d'intégration). |
| Java | OpenJDK 21.0.13 présent dans l'environnement. |
| Règles Firestore | `firestore.rules` v6 (2026-11-09), 896 lignes — **lues, non modifiées** (interdit par la mission). |

**Versions installées par cette mission** : `firebase-admin@13.10.0` (l'installation de la dépendance déjà déclarée), `firebase-tools` ajouté en devDependency — **v16 → exigence Java 25 non satisfaite (Java 21 disponible) → dégradé en `firebase-tools@15.40.0`, compatible Java 21** (l'émulateur fonctionne ; un avertissement « will drop support for Java < 25 in v16 » est affiché, bénin).

## 4. Fichiers ajoutés et modifiés

**Ajoutés :**

1. `tests/integration/firebase.emulator.json` — configuration **dédiée** de l'émulateur (Firestore 127.0.0.1:8081, hub 4400, UI désactivée). `firebase.json` de production **non touché**.
2. `tests/integration/run-firestore.js` — orchestrateur : génération de **credentials factices en mémoire** (clé RSA locale, jamais de clé réelle), démarrage/arrêt de l'émulateur, **preuves de harnais** (refus sans émulateur + échec réel sur assertion fausse), exécution de la suite, code de sortie consolidé.
3. `tests/integration/firestore.m1.test.js` — la suite d'intégration (TESTS A–E, 68 vérifications), garde anti-production (refus sans `FIRESTORE_EMULATOR_HOST`), données `m11-*` nettoyées après chaque scénario, preuves par **API REST brute du vrai émulateur**.
4. `tests/integration/README.md` — procédure complète d'installation et d'exécution, isolation, justifications.
5. `RAPPORT_M1_1_FIREBASE_EMULATOR.md` — le présent rapport.

**Modifiés (minimaux, justifiés) :**

6. `package.json` — `"test:integration"` et `"test:integration:firestore"` ajoutés ; `firebase-tools@^15.40.0` en devDependency (outil officiel de l'émulateur). Suites existantes inchangées.
7. `package-lock.json` — conséquence automatique des installations.
8. `scripts/recount-sections.js` — **trois modifications minimales, décrites au §12-d** : (a) `projectId: serviceAccount.project_id` explicite dans `initializeApp` (méthode officielle de connexion de l'admin SDK à l'émulateur ; comportement de production identique — le SDK résolvait déjà ce même project_id) ; (b) couverture complète des matières dans `inspectUser` (docs matières existants **+ les 16 matières autorisées**, même sans document matière — défaut détecté par l'émulateur, §12-a) ; (c) flag de testabilité `--apply-delay-ms` (défaut 0 — permet d'injecter un changement concurrent **entre** simulation et application, TEST E4).

**Non touchés** (interdictions respectées) : `api/progress.js` (aucune ligne modifiée), pages HTML, moteur/fournisseurs/prompts IA, crédits, quotas, paiements, `firestore.rules`, `firebase.json`, `main`.

## 5. Architecture des tests

- **Cible réelle** : le **véritable Firestore Emulator** (process Java lancé par `firebase-tools`), API gRPC/REST réelles, transactions et rejeux **réels du SDK admin 13.10.0**. Plus aucune imitation mémoire dans cette suite (le harnais mémoire M1 reste en place pour `npm test`).
- **Code de production requis tel quel** : `require('../../api/progress.js').__m1Testables` (convention déjà établie par M1) → `quickAddSection`, `deleteSection`, `getDashboard`. Le script de recalcul est exécuté en **process séparé** (comme en exploitation) avec les variables d'environnement de l'émulateur.
- **Garde anti-production** : la suite **refuse** de démarrer sans `FIRESTORE_EMULATOR_HOST` (exit 1) ; l'orchestrateur fournit des **credentials factices** (aucune clé réelle lue/copiée — la clé uploadée par le fondateur n'a **pas** été utilisée).
- **Nettoyage** : suppression récursive manuelle (sans dépendance supplémentaire) de `users/{uid}` et des journaux `creationOps` après **chaque** scénario ; UIDs `m11-test-*`, opIds `m11-*`, contenus artificiels.
- **Indépendance** : UIDs distincts par scénario ; l'émulateur est démarré/arrêté par run.
- **Preuves de harnais intégrées à chaque exécution** : (a) la suite **refuse** de tourner hors émulateur ; (b) une assertion volontairement fausse **échoue réellement** (exit 1) — la suite ne peut pas « mentir ».

## 6. Commandes réellement exécutées (sélection justifiée)

| Commande | Objet | Résultat |
| --- | --- | --- |
| `npm install` puis `npm install -D firebase-tools@15` | Installer `firebase-admin` (déjà déclarée) et l'outil officiel de l'émulateur (v16 rejetée : exigence Java 25) | exit 0 |
| `node --check` sur les 3 fichiers de test/modifiés | Syntaxe | OK |
| `npm run test:integration:firestore` (runs 1→7, itératifs de mise au point) | Suite complète contre l'émulateur | **Run 7 final : exit 0, 68 ✅** |
| `npm test` | Régression des 4 suites existantes après ajout des scripts | **exit 0, 156 ✅** |
| 16 diagnostics ciblés (`node -e`, `curl` REST, exécutions du script) | Isoler les causes des échecs intermédiaires (voir §11/§12) | conclusions au §12 |
| `git status/merge-base/ls-remote` | État du dépôt avant/après | arbre propre, `main` intact |

**Itérations de mise au point documentées** (honnêteté de preuve) : run 1 (`--headless` retiré en firebase-tools v16), run 2 (v16 exige Java 25 → v14), run 3 (chemin `../../api/progress.js` corrigé), run 4 (43 ✅ / 12 ❌ : fixtures irréalistes), run 5 (62 ✅ / 5 ❌), run 6 (66 ✅ / 2 ❌), **run 7 : 68 ✅ / 0 ❌**.

## 7. Résultats de chaque scénario A à E (réellement exécutés sur le VRAI émulateur)

**Run final (2026-12-24 20:01 UTC) : 68 vérifications, 0 échec, 0 ignoré.** Extrait fidèle du journal :

| Scénario | ✅ | Contenu vérifié (sur émulateur réel) |
| --- | --- | --- |
| **A** — Création d'une section | **13** | Chapitre et section **créés réellement** dans Firestore ; `sectionsCount`=1 initialisé ; `rawInput` mot pour mot ; brouillon `analysisStatus=draft`, 0 crédit ; profile/subjectLabel ; **absence de doublon** (1 section, 1 chapitre) ; **preuve REST brute** : le chapitre est lisible via l'API HTTP du vrai émulateur (`sectionsCount=1` visible) |
| **B** — Création **concurrente**, même `opId`, chapitre **nouveau** | **8** | Mêmes `sectionId`+`chapterId`+matière des deux côtés ; **exactement une** réponse `replayed:true` ; **1 seule section réellement créée** ; **1 seul chapitre** ; **1 seul incrément** ; les deux réponses pointent vers un document existant ; **aucun double incrément de `markDailyActivity`** (`sectionsCreated` total = 1) ; journal `users/{uid}/creationOps` correct |
| **B2** — Création concurrente, même `opId`, chapitre **déjà existant** | **3** | Mêmes identités ; une seule réponse `replayed:true` ; un seul incrément (1→2) |
| **C** — Deux **suppressions** simultanées du même document | **6** | Aucune erreur ; **exactement une** réponse `alreadyDeleted:true` ; une seule suppression effective ; **aucun double décrément** (2→1) ; `sectionsCount` == réel ; l'autre section intacte |
| **D** — Cohérence des compteurs à chaque état | **15** | Chapitre **0 section** (compteur==réel==0) ; 1 section ; 2, 3, 4 sections (**à chaque étape**) ; création→suppression ; 5 opérations successives add/del alternées (**comparaison à chaque pas**) ; **vue dashboard réelle** : carte matière `sectionsCount`/`chaptersCount` correctes, `summary.totalSections` == réel |
| **E1** — Script : simulation par défaut | **5** | Mode SIMULATION annoncé ; écart Δ 9→1 journalisé **sans donnée personnelle** ; **aucune écriture** (compteur toujours 9 relu) ; exit 0 |
| **E2** — Script : refus sans double autorisation | **3** | `--apply` sans `--yes` → garde « --apply exige aussi --yes », **exit 2**, compteur inchangé (7) |
| **E3** — Script : correction transactionnelle | **5** | Mode APPLICATION RÉELLE annoncé ; compteur erroné (9) corrigé vers le **réel (1)** ; **autres champs intacts** (title, sentinelle `m11Fixture`, createdAt comparés avant/après) |
| **E4** — Section **ajoutée entre simulation et application** | **5** | Injection concurrente réelle pendant la fenêtre (`--apply-delay-ms=1600`) ; script signale « l'écart avait bougé depuis la simulation » ; **valeur ACTUELLE (3) écrite — jamais celle de la simulation (2) ni l'ancienne (5)** ; compteur == réel post-application |
| **E5** — Écart résolu pendant la fenêtre (même run) | **3** | « déjà cohérent » détecté, **aucune écriture parasite** (compteur et sentinelle intacts) |
| **E6** — Barrière anti-production du script | **1** | Sans credentials : **exit 2** + « FIREBASE_ADMIN_CREDENTIALS absent — rien à faire » (garde exécutée réellement) |
| Preuve de connexion (hub) | **1** | API Firebase Emulator Hub (127.0.0.1:4400) : JSON montrant Firestore actif sur 8081 |

**Tests réussis : 68. Échecs : 0. Ignorés : 0.** (Les runs intermédiaires 4→6 et leurs échecs sont documentés au §11.)

## 8. Nombre de tests réussis et échoués

| Niveau | Réussis | Échecs | Ignorés |
| --- | --- | --- | --- |
| **Suite d'intégration Firestore Emulator** (`tests/integration/`, code de production réel) | **68** | **0** | 0 |
| Preuves de harnais (refus hors émulateur, autotest négatif) | 2/2 validées par l'orchestrateur | 0 | 0 |
| **Régression `npm test`** (suites existantes, harnais mémoire) | **156** (19 + 27 + 37 + 73) | **0** | 0 |

## 9. Preuves de connexion à Firestore Emulator

1. **Hub** : `GET http://127.0.0.1:4400/emulators` → JSON réel : `{"firestore":{"listen":[{"address":"127.0.0.1","family":"IPv4","port":8081}],"pid":6199,…}}` (vérifié dans la suite + consigné au journal).
2. **API REST brute du vrai émulateur** : après création via le code de production, `GET http://127.0.0.1:8081/v1/projects/arvexa-fbf10/databases/(default)/documents/users/…/chapters/…` → **HTTP 200** avec `sectionsCount=1` visible (indépendant du SDK).
3. **Transactions réelles** : les créations/suppressions **concurrentes** (TESTS B/B2/C) ont déclenché des **conflits et rejeux réels du SDK admin** (comportement observable : une seule écriture commise, l'autre reprise) — impossible à produire avec une imitation mémoire.
4. **Process séparé** : le script de recalcul s'est connecté à l'émulateur depuis un process distinct (env `FIRESTORE_EMULATOR_HOST=127.0.0.1:8081`) et a vu/corrigé les données écrites par la suite.
5. Garde anti-production vérifiée par **exécution réelle** : sans `FIRESTORE_EMULATOR_HOST`, la suite sort exit 1 avec « ✋ REFUS ».

## 10. Confirmation qu'aucune donnée de production n'a été touchée

1. **Aucune credential réelle** : l'orchestrateur génère un service account **factice** en mémoire (clé RSA locale). La clé uploadée par le fondateur (`upload/arvexa-fbf10-…json`) n'a **ni été lue, ni copiée, ni committée** — vérifiable : aucun fichier de la branche ne la référence.
2. **Garde dur** : la suite refuse de démarrer sans `FIRESTORE_EMULATOR_HOST` (démontrée à chaque exécution) ; le script de recalcul garde son garde credentials (exit 2 démontré, TEST E6).
3. **Aucune connexion sortante** : tout le trafic est `127.0.0.1` (ports 8081/4400). Les credentials factices seraient de toute façon **invalides** contre la production (clé générée localement, jamais enregistrée chez Google).
4. **`main` non modifié** (`8eb7c6c` inchangé), aucune fusion, aucun déploiement Vercel, aucune migration.
5. **Données de test isolées et nettoyées** : UIDs `m11-test-*` supprimés récursivement après chaque scénario ; l'émulateur est arrêté à chaque run (données en mémoire, détruites).

## 11. Limites et tests non exécutés

1. **Règles de sécurité Firestore non exercées** : l'admin SDK **bypass** les règles par conception — cette suite valide la **logique applicative M1**, pas `firestore.rules` (un test des règles exigerait `@firebase/rules-unit-testing` + SDK client : hors périmètre, non exécuté).
2. **Multi-instances Vercel réel non testé** : la concurrence est reproduite par deux processus/appels simultanés contre un émulateur unique — pas par un vrai déploiement multi-instances.
3. **Tests des autres collections/actions** (flashcards, examens, paiements…) : hors périmètre M1 — non exécutés.
4. **Données réelles** : jamais utilisées (interdit) ; le recalcul n'a été appliqué **que** sur des données de test de l'émulateur.
5. **Runs intermédiaires** (4→6) : leurs échecs provenaient de **fixtures irréalistes et de mauvais calibrages de mon propre test** (documentés pour honnêteté) — le code de production n'était pas en cause sur ces points.

## 12. Éventuels défauts détectés

**a. DÉFAUT DE COUVERTURE DU SCRIPT DE RECALCUL — détecté par l'émulateur, corrigé (modif applicative minimale, justifiée).**
`quickAddSection` (v10.21) crée les chapitres **sans document matière** (`notebooks/{matière}` est un simple chemin de sous-collection). Or `inspectUser` du script énumérait uniquement les **documents matières** existants (créés par le suivi d'étude) → les écarts des matières créées **uniquement** par le flux instantané étaient **invisibles au recalcul**. Corrigé : `inspectUser` parcourt désormais les docs matières existants **+ les 16 matières autorisées** (même stratégie que `getDashboard`, qui parcourt lui-même `ALLOWED_SUBJECTS`). **À valider par ChatGPT** (liste des 16 matières alignée sur `ALLOWED_SUBJECTS` v8.47a — maintenir en cas d'évolution).

**b. Le dashboard reste correct** : il parcourt les matières fixes et voit les chapitres « orphelins de document matière » — vérifié par TEST D6 sur l'émulateur (aucun défaut ici).

**c. Diagnostic initial trompeur écarté** : plusieurs « anomalies » observées pendant la mise au point (RunQuery « vide », REST 404) se sont révélées être le **comportement correct de Firestore** sur des sous-collections sans document parent (mes fixtures initiales étaient irréalistes) — **aucun bug d'émulateur ni de SDK**. Documenté pour éviter une fausse piste à la revue.

**d. Modifications applicatives du script (récapitulatif) — strictement nécessaires, minimales :**
- `projectId: serviceAccount.project_id` explicite dans `initializeApp` (méthode officielle « connecter l'admin SDK à l'émulateur ») — production identique ;
- couverture matières (§12-a) ;
- `--apply-delay-ms` (défaut 0) : testabilité du TEST E4 — aucun changement de comportement par défaut.

## 13. Recommandations techniques

1. **Revue DT du patch `scripts/recount-sections.js`** (3 changements ci-dessus) avant toute fusion.
2. **Java 25 à terme** : firebase-tools v16 exige Java ≥ 25 ; v15.40 est fonctionnelle avec Java 21 (avertissement de dépréciation). Un JDK 25 dans l'environnement CI permettra de repasser sur v16 sans changement de test.
3. **Ajouter une suite de règles** (`@firebase/rules-unit-testing`) pour couvrir `firestore.rules` (lecture client, permissions) — complémentaire à cette suite (hors périmètre ici).
4. **CI** : brancher `npm run test:integration:firestore` sur la CI (l'émulateur y démarre en ~15 s après premier téléchargement du jar).
5. **Protocole live §8 du rapport M1** : reste la preuve finale post-déploiement (hors périmètre).

## 14. Verdict final

**VALIDÉ SOUS RÉSERVE.**

- ✅ Configuration Firebase Emulator **fonctionnelle** (réelle, isolée, reproductible, firebase.json de production intact).
- ✅ **68 vérifications d'intégration réelles** sur les API Firestore de l'émulateur : TESTS A/B/B2/C/D/E1–E6 **tous verts**, couvrant toutes les exigences de la mission (création, concurrence même `opId` sur chapitre nouveau et existant, suppressions simultanées, cohérence compteur↔réel à chaque état, simulation/recalcul complet).
- ✅ Régression : `npm test` **156 ✅, exit 0** — aucun test existant cassé.
- ✅ Aucune donnée réelle touchée ; aucune clé réelle utilisée ; `main` intact ; périmètre respecté (ni `quickAddSection`, ni `deleteSection`, ni pages, ni IA, ni crédits/quotas/paiements/règles).
- ✅ **Un défaut réel détecté et corrigé** (couverture matières du script de recalcul) — modification applicative minimale **soumise à validation DT**.
- ⚠️ **Réserves** : (1) le patch du script de recalcul doit passer la revue indépendante de ChatGPT ; (2) les règles Firestore ne sont pas exercées par cette suite (bypass admin) ; (3) la preuve « live » (protocole §8 du rapport M1) reste post-déploiement, hors périmètre de cette mission.

*Fin du rapport. Publié uniquement sur `fix/instant-sections-counter`, dans le commit `test(M1.1): add Firestore Emulator integration tests`.*
