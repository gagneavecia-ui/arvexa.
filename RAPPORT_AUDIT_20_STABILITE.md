# RAPPORT — AUDIT 20 SCRIPTS + CORRECTIONS DE STABILITÉ ARVEXA (v10.21)

**Branche :** `fix/stabilite-navigation-donnees` (depuis `main` be9b2ab, publié)
**Date :** 2026-12-25
**Méthode :** 20 audits, CHACUN avec un script DIFFÉRENT (20 techniques distinctes), corrections à la lettre, puis test complet A→Z.

---

## 1. Causes racines des symptômes constatés

| Symptôme constaté | Cause racine réelle trouvée par l'audit |
|---|---|
| « Le Service Worker ne fonctionne pas très bien » | Le fichier SW n'avait **pas changé** lors de la fusion de la branche financière → aucun install/activate → **cache v10.20 périmé** alors que **13 fichiers client** avaient changé (audit 02). Les pages étaient servies en mélange ancien/nouveau. |
| « Bugs de chargement entre les pages » | Même cause + 4 pages (exam, flashcards, deck, 404) qui **n'enregistraient pas le SW** (audit 15) → pas de rechargement silencieux à la mise à jour quand on entre par ces pages, pas d'instantané, pas de prefetch. |
| « Les données Firebase n'interviennent pas au bon moment » | Les peintures instantanées de l'accueil lisaient le marqueur **non estampillé** `arvexa_session` avant la confirmation Firebase (audits 06/17) — un marqueur d'un ANCIEN compte pouvait être peint (classe, prénom) et le chemin hors-ligne rendait même le tableau de bord de l'ancien compte. |
| « Nouveau compte sur le même téléphone pas à zéro » | Les anciens JS du cache SW (pré-barrière C1) + les 6 chemins de peinture non gardés ci-dessus. Sur le code main corrigé, l'audit 13 (module client RÉEL + émulateur Firestore) prouve le zéro total. |
| « Épreuve lente / boutons / flashcards / cartes résumé » | Côté code main : tout est sain (audits 04, 07, 08, 09, 16, 19 — contrat serveur vérifié champ par champ, remboursements présents, anti-spin présent, handlers définis). Les symptômes venaient du mélange de caches ci-dessus ; ils disparaissent avec le bump v10.21. |

## 2. Les 20 audits (chaque analyse = un script différent)

| # | Script | Technique | Résultat |
|---|---|---|---|
| 01 | `audit-01-sw-version.js` | SW ↔ disque (version, précachage) | ✅ après fix |
| 02 | `audit-02-sw-stale-mix.js` | git : fichiers client changés depuis le dernier bump SW | ❌→✅ après fix (13 fichiers = cause racine) |
| 03 | `audit-03-links.js` | crawl des liens/redirections de toutes les pages ↔ fichiers réels | ✅ (0 lien cassé) |
| 04 | `audit-04-handlers.js` | handlers inline ↔ fonctions définies (boutons) | ✅ (tous définis) |
| 05 | `audit-05-isolation-keys.js` | toutes les écritures localStorage ↔ scoping uid | ❌→✅ après fix |
| 06 | `audit-06-firebase-timing.js` | attente de confirmation Firebase par page | ❌→✅ après fix |
| 07 | `audit-07-flashcards-flow.js` | flux Flashcards ← Résumé (champs ↔ serveur) | ✅ (listFlashCourses sain) |
| 08 | `audit-08-exam-flow.js` | contrat page Épreuve ↔ api/exam.js (coûts, remboursement, boutons) | ✅ |
| 09 | `audit-09-resume-cards.js` | pipeline de cartes du Résumé (dashboard, caches, réponses tardives) | ✅ |
| 10 | `audit-10-api-endpoints.js` | tous les fetch /api ↔ handlers existants | ✅ (8/8 endpoints) |
| 11 | `audit-11-js-syntax.js` | syntaxe de chaque .js + de CHAQUE bloc inline (page entière morte si erreur) | ✅ (0 erreur réelle) |
| 12 | `audit-12-credits-costs.js` | grille de coûts serveur ↔ usages API | ✅ |
| 13 | `audit-13-new-account-zero.js` | **émulateur Firestore + module client réel** : nouveau compte = zéro | ✅ 10/10 |
| 14 | `audit-14-guard-coverage.js` | couverture auth-guard/session-guard par page | ✅ |
| 15 | `audit-15-manifest-pwa.js` | manifest, icônes, enregistrement SW | ❌→✅ après fix (4 pages corrigées) |
| 16 | `audit-16-progress-actions.js` | actions client ↔ routeurs serveur (progress + exam + arv-history) | ✅ (24 actions vérifiées) |
| 17 | `audit-17-late-responses.js` | gardes anti-réponse-tardive par page | ✅ 0 bloquant |
| 18 | `audit-18-duplicate-ids.js` | IDs dupliqués SIMULTANÉS (templates JS exclus) | ✅ (les « doublons » étaient des gabarits modaux) |
| 19 | `audit-19-exam-perf.js` | performance/robustesse épreuve (spin infini, timeouts) | ✅ |
| 20 | `audit-20-regression-matrix.js` | matrice de régression : TOUTES les suites A→Z | ✅ 268 vérifications |

## 3. Corrections appliquées (à la lettre)

1. **Service Worker v10.20 → v10.21** (`service-worker.js`) : nouveau cache `arvexa-precache-v10.21` → install/activate réels chez TOUS les élèves → purge des anciens caches + rechargement silencieux (register-sw.js) → fini le mélange ancien/nouveau. **Le précachage intègre désormais les fichiers de la barrière d'identité** : `arvexa-user-storage.js`, `arvexa-session-guard.js`, `arvexa-spa.js`, `arvexa-i18n.js`, `arvexa-loader.js`, `arvexa-precache.js`, `katex-utils.js` (auparavant servis en SWR : un navigateur pouvait exécuter l'ANCIEN user-storage sans barrière C1 sur la NOUVELLE page).
2. **Estampillage par uid du marqueur de session** (`index.html`) : `freezeExamInfoToSession()` écrit désormais `sess.uid` (compte confirmé qui écrit) + `frozenAt` — une réponse TARDIVE d'un ancien compte ne peut plus fusionner ses champs dans le marqueur du compte courant.
3. **Six gardes croisées d'identité** (`index.html`) : chaque peinture instantanée exige désormais que le uid du marqueur **concorde avec `arvexa_sync_active_uid`** (posé par la confirmation Firebase) : peinture du profil hero, snapshot sessionStorage, snapshot persist (démarrage à froid), restauration du splash, peinture « parcours », rendu hors-ligne du tableau de bord. Un autre compte sur le même téléphone → RIEN n'est peint avant confirmation → **le nouveau compte démarre TOTALEMENT à zéro**.
4. **register-sw.js ajouté à exam.html, flashcards.html, flashcards-deck.html, 404.html** : entrée directe sur ces pages = SW enregistré, cache instantané, analytics, prefetch, rechargement silencieux à chaque mise à jour.
5. **20 scripts d'audit** committés dans `tests/audit/` (+ config émulateur dédiée) — relançables à tout moment : `node tests/audit/audit-XX-*.js`.

## 4. Tests réellement exécutés (A→Z)

| Suite | Résultat |
|---|---|
| `npm test` (5 suites unitaires : crédits, audit v10.20, v10.21, compteur sections, 5 corrections + C1) | ✅ 0 échec (74 + 104 + suites complètes) |
| `test:mission:emulator` (crédits/OCR/M1/isolation) | ✅ 34/34 |
| `test:security:emulator` (sécurité financière D1-D10) | ✅ 69/69 |
| `test:finale:emulator` (moteur financier final) | ✅ 56/56 |
| `test:production:emulator` (routes réelles : achat/IA/OCR/remboursement) | ✅ 12/12 |
| `test:recovery:emulator` (récupération checkouts crashés) | ✅ 29/29 |
| `test:integration:firestore` (M1/M1.1 + auto-test harnais) | ✅ 68/68 |
| **AUDIT 13 — émulateur + module client réel : téléphone partagé, compte B nouveau** | ✅ 10/10 (B = zéro partout ; A intact ; dashboard serveur de B vide) |
| **20 audits statiques** | ✅ tous verts |

**Total : 268 vérifications émulateur + suites unitaires + 20 audits — 0 échec.** L'IA (chat ARV, épreuves, résumés, flashcards), les paiements (création, webhook, récupération), les remboursements et les boutons sont couverts par les suites routes/production/financières ci-dessus.

## 5. Comportement attendu après déploiement

- À la première visite après publication : nouveau SW installé → anciens caches purgés → **un seul rechargement silencieux** → tout le monde passe proprement en v10.21 (plus jamais d'ancien JS sans barrière).
- **Changer de compte sur le même téléphone = écran entièrement à zéro** (progression, épreuves, flashcards, credits) ; les données de l'ancien compte restent intactes et redeviennent visibles en se reconnectant.
- Épreuve/Flashcards/Résumé retrouvent la fiabilité d'avant : le code de ces pages n'avait PAS régressé — c'était le mélange de caches qui les cassait ; il est éliminé à la racine.

## 6. Restrictions respectées

Aucune règle commerciale/dapartement modifiée, aucune refonte d'interface, idempotence `grantId` intacte, aucune donnée réelle touchée (émulateur + credentials factices), aucun secret dans le code ni le rapport.
