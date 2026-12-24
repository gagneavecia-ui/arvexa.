# AUDIT GLOBAL ARVEXA — 2026-12-24

**Audit technique, fonctionnel, visuel et comportemental — lecture seule — zéro modification du produit**

| Champ | Valeur |
| --- | --- |
| Dépôt GitHub | `gagneavecia-ui/arvexa` |
| Branche audité | `main` — commit **`8eb7c6c`** (fusion v10.21, arbre propre) |
| Production réellement servie | **`arvexaschool.vercel.app` → déploiement `dpl_GErLnguQLhvqKVMa1Rw6Sdjs8v4w`** (cible `production`, READY le 24/12/2026 à 15:04 UTC, commit `8eb7c6c`, vérifié par contenu : `arvexa-session-guard.js` servi, `quickAddSection` présent, marqueurs `v10.21`) |
| Écart production ↔ branche | **AUCUN** — la production sert exactement le commit audité |
| Projet Firebase | `arvexa-fbf10` |
| Horodatage de l'audit | début **2026-12-24 17:48 UTC**, fin ~20:00 UTC |
| Auditeur | Directeur technique adjoint (agent Z.ai), mandat lecture seule |
| Compte de test utilisé | compte d'audit dédié existant (0 résumé · 3 examens · 4 flash · 0 chat · non premium) |
| Contenu débitté pendant l'audit | **0 crédit, 0 paiement** — les tests de facturation ont été conçus pour s'arrêter avant tout appel IA |

---

## 1. Résumé exécutif

ARVEXA est dans un **état globalement sain** pour un lancement étudiant : les 28 pages servies se rendent **sans aucune erreur console et sans aucun débordement horizontal** (desktop 1280 px et mobile 375 px), le cycle d'authentification est complet et protégé, les règles Firestore verrouillent sévèrement la manipulation des crédits, aucune clé IA n'est exposée côté client, et tous les paywalls testés (photos, PDF, chat ARV) déclenchent **avant tout appel réseau facturable**.

L'audit a néanmoins trouvé **une anomalie de niveau P1 directement liée à la nouveauté phare v10.21** : les sections créées par le nouveau flux « résumé instantané » (`quickAddSection`) sont **enregistrées en base mais invisibles dans le cahier de résumés et le tableau de bord**, car ce nouveau chemin d'écriture oublie d'incrémenter le compteur `sectionsCount` que toute l'interface utilise pour décider ce qu'elle affiche. Un élève qui ajoute un cours par texte peut donc « perdre » sa section visuellement dès qu'il ferme la bannière de succès. La cause racine est identifiée avec précision (fichier + fonction + ligne), la correction est simple et contient un point d'attention de régression (les compteurs déjà faux doivent être recalculés).

Les autres constats sont de niveau P2/P3 : incohérence de cible de redirection hors-session selon les pages, empilement possible de modales sur la page Résumé, code mort et commentaires obsolètes (pop-up globale v8.82 jamais chargée, « SW retiré » v8.91 alors que le SW est actif v9.7, timbre de version SW figé à v10.19), garde d'origine contournable sur `/api/telegram`, mélange config Vercel legacy/moderne, et double pipeline Vercel (deux projets redéploient chaque push).

**Le moteur IA n'a pas été touché** (aucun modèle, prompt, quota, fallback, crédit modifié). Son comportement *observable* a été audité : les gardes-fous de facturation fonctionnent (paywall avant appel), l'anti-double-clic fonctionne (1 section pour 2 clics subsecond, vérifié en base). Les tests qui auraient débitté des crédits réels (génération d'examen, génération de flashcards, complétion IA du résumé, régénération du quotidien) n'ont **pas** été exécutés — interdiction explicite — et sont documentés comme NON TESTÉ avec leur protocole de test pour la phase 2.

Chiffres clés : **28 pages servies examinées · ~80 tests/points de contrôle exécutés · 1 P1 · 2 P2 · 6 P3 · 2 À RISQUE (non reproduits) · 0 P0**.

---

## 2. Version de production et commit audité

- **Ne jamais supposer** que le dernier commit GitHub = production : l'identité du déploiement de production a été **résolue via l'API Vercel** (`/v4/aliases` → `dpl_GErLnguQLhvqKVMa1Rw6Sdjs8v4w` → `/v13/deployments` → `githubCommitSha`), puis confirmée par le **contenu servi** (artefacts v10.21 présents). La date « 18/09 » visible dans la table des alias est la date de *création de l'alias*, pas du déploiement.
- Branche `main` locale = `origin/main` = `8eb7c6c`. Arbre de travail propre (0 modification).
- **Constat d'infrastructure** : le même dépôt est connecté à **deux projets Vercel** — `arvexaschool` (officiel, alias `arvexaschool.vercel.app`) **et** `arvexa-point` (alias `arvexa-point.vercel.app`). Chaque push vers `main` déclenche **deux** builds production identiques (vérifié le 24/12 15:04 : deux déploiements `READY` pour `8eb7c6c`). Conséquences : double coût de build/fonctions et risque de dérive de configuration entre les deux projets. → anomalie A-09 (P3, infrastructure).
- **Constat de dépôt** : le compte GitHub contient **`arvexa.`** (avec point final — c'est LUI le dépôt de production, connecté à Vercel, branches `main`/`fix/*`/audit) **et un miroir `arvexa`** (sans point) qui n'expose qu'une branche `main` figée — source de confusion possible (l'API du miroir ne voit pas les branches d'audit). Recommandation : archiver ou renommer le miroir pour éviter toute erreur de dépôt.
- Divers : le compte Vercel contient **19 autres projets résiduels** (arvexa-academy, arvx-base, brouillons…) qui ne sont pas connectés à ce dépôt — recommandation de ménage hors périmètre du code.
- Journaux d'exécution (runtime logs) : **BLOQUÉ** — non accessibles avec les permissions disponibles ; l'audit s'est appuyé sur les comportements live et les tests de code.

## 3. Inventaire des fichiers (dépôt, `git ls-files`)

| Catégorie | Nombre | Détail |
| --- | --- | --- |
| Pages HTML | 27 (+ `404.html`) | 28 pages servies au total |
| API serveur (`api/`) | 15 | `arv.js`, `progress.js`, `exam.js`, `health.js`, `arv-history.js`, `planner.js`, `reset-password.js`, `_credits.js`, `_activation.mjs`, `_telegram.mjs`, `telegram.js`, `creer-checkout.mjs`, `verifier-paiement.mjs`, `recharger-code.mjs`, `saspay-webhook.mjs` |
| Modules JS racine | 29 | `theme`, `spa`, `loader`, `loading-cap`, `i18n`, `menu`, `sidebar`, `modal`, `confirm`, `paywall`, `credits`, `data`, `cache`, `sync`, `streak`, `classes`, `applock`, `refresh`, `session-guard`, `auth-guard`, `arvx-ai`, `contact`, `soon`, `analytics`, `register-sw`, `service-worker`, `katex-utils`, `exam-date`, `wake-lock`, `extract-tracker`, `precache` |
| CSS | 2 | `arvexa-ui.css` (28 pages), `perf.css` (27 pages) |
| Vendored | 64 | KaTeX (fonts/JS/contrib), `pdf.min.js` + worker |
| Tests | 3 | `credits.test.js`, `v10-20-audit.test.js`, `v10-21.test.js` — **83 assertions, toutes passantes** |
| Configuration | 12 | `vercel.json`, `firebase.json`, `firestore.rules` (896 lignes), `storage.rules`, `manifest.json`, `service-worker.js`, `firebase-messaging-sw.js`, `register-sw.js`, `package.json`, `.env.example`, `.gitignore`, `README.md` |
| Images | 8 | logos + QR (amanata, mynita, wave) |
| Données statiques | 3 | `parcours.json`, `progress-totals.json`, `quotidien.json` |

Dépendances `package.json` : `firebase-admin@^13`, `nodemailer@^10`. Node ≥ 18. **Aucune dépendance installée ou mise à jour pendant l'audit.**

## 4. Inventaire exhaustif des pages

**Publiques** : `index.html` (accueil), `login.html`, `register.html`, `auth-choice.html`, `forgot-password.html`, `conditions.html`, `confidentialite.html`, `arv.html` (assistant ARV — utilisable puis paywall), `calculatrice.html`, `mathmind.html`, `formulaires.html` (consultation), `flashcards-deck.html` (visualiseur).
**Après authentification** : `arv-progress.html` (cahier de résumés — page IA n°1), `exam.html` (épreuves — page IA n°2), `exam-history.html`, `flashcards.html` (génération — page IA n°3), `flashcards-deck.html` (révision), `profil.html`, `progression.html`, `planificateur.html`, `quotidien.html`, `formulaires.html` (mode connecté), `notifications.html`, `marketplace.html`, `abonnement.html`, `onboarding.html`, `outils.html`, `whatsapp.html` (communauté), `tableau-periodique.html`.
**Pages administrateur** : **aucune dans ce dépôt**. La console d'administration vit dans un **projet Vercel séparé** (`admin`) — hors périmètre du dépôt, accès non disponible → tests admin : **BLOQUÉ** (voir §12 : les protections Firestore `role == 'admin'` ont été vérifiées dans les règles).
**Quatrième page consommatrice d'IA** : `quotidien.html` appelle `/api/arv` (`chargerIa`, ligne ~980) pour (re)générer des questions — **non déclenché** pendant l'audit (risque de débit). Les « 3 pages IA » du mandat = Résumés, Examens, Flash Cards ; `arv.html` (chat) et `quotidien.html` sont des consommateurs IA secondaires, également audités côté comportement.

## 5. Cartographie des dépendances

**Socle commun (chargé par les 28 pages)** : `theme.js`, `arvexa-spa.js`, `arvexa-loading-cap.js`, `arvexa-loader.js`, `arvexa-i18n.js`, `arvexa-applock.js` (anti-copie, 27/28), `arvexa-refresh.js` (bouton ↻, 28/28), `arvexa-ui.css`. `register-sw.js` sur 24 pages, `analytics.js` sur 23 (absent : exam, flashcards, flashcards-deck, marketplace — incohérence mineure de télémétrie, sans impact produit).

**Session — deux mécanismes complémentaires** :
- `auth-guard.js` — importé **par module ES** (pas par balise `src`) dans 6 pages : `arv-progress`, `arv`, `exam`, `planificateur`, `progression`, `whatsapp`. Il fournit `requireAuth()` (grâce 600 ms + second niveau 1500 ms + max 5 s + stabilisateur v8.61a « null passager » 20 s + rechargement propre, jamais d'éjection brutale, respect de `__ARVEXA_LOGGING_OUT`).
- `arvexa-session-guard.js` — balise classique sur 6 pages **sans** auth-guard : `abonnement`, `flashcards`, `index`, `marketplace`, `onboarding`, `profil` (v10.21-c : stabilisateur 60 s + keepalive 45 min + 7 portes d'interaction protégées).
- Les autres pages protégées (`formulaires`, `tableau-periodique`, `profil`…) embarquent leur propre garde inline (`redirectToLogin()` locale avec `redirectAfterLogin` en sessionStorage).

**Kit IA client** : `arvx-ai.js` chargé par `arv-progress.html` uniquement ; `_shared/arvx-ai-handler.js` consommé par `api/arv.js` (serveur) — **`/_shared/` est bloqué en 404 par vercel.json** (vérifié live).
**KaTeX** : 8 pages (résumés, examens, formulaires…). **Firebase JS SDK** : chargé par balise dans 13 pages + imports modules ailleurs.
**Appels IA serveur** : `/api/arv` depuis `arv-progress`, `arv`, `exam`, `flashcards`, `quotidien`, `register` ; `/api/exam` depuis `exam` + `exam-history` ; `/api/progress` (23 actions) depuis `arv-progress`, `exam-history`, `progression`, `forgot-password`.

## 6. État fonctionnel page par page

Statuts : **VALIDÉ** (test exécuté et réussi) · **ÉCHEC** (problème reproduit) · **PARTIEL** · **NON TESTÉ** (raison donnée) · **BLOQUÉ** · **À RISQUE** (vu dans le code, non reproduit). Détail des preuves en §8.

| Page | Fonctionnalités identifiées | Testées | VALIDÉ | ÉCHEC | NON TESTÉ / BLOQUÉ | Synthèse |
| --- | --- | --- | --- | --- | --- | --- |
| index (accueil) | nav, dashboard cache, carte Mon parcours, streak, langue, thème | 8 | 7 | 0 | 1 (bascule langue/thème non ciblable) | Sain — voir A-04 (commentaires) |
| login | erreur mdp, connexion, redirection | 3 | 3 | 0 | 0 | VALIDÉ |
| register | formulaire 5 étapes, brouillon localStorage | 1 | 0 | 0 | 1 (création de compte = données prod) | NON TESTÉ (volontaire) |
| auth-choice | choix connexion/inscription | 1 | 1 | 0 | 0 | VALIDÉ (rendu) |
| forgot-password | validation email, endpoint public | 2 | 2 | 0 | 0 | VALIDÉ (400 sans email valide) |
| arv-progress (cahier) | liste matières, stats, modale 4 modes, création instantanée, double-clic, chapitre, section, Terminer, encart instantané | 12 | 9 | 2 (A-01, A-02) | 1 (complétion IA : 0 crédit) | **P1 A-01** |
| arv (chat ARV) | envoi, paywall 0 crédit | 3 | 3 | 0 | 0 | VALIDÉ |
| exam | chip crédits, config, états vides | 4 | 4 | 0 | génération (crédit) NON TESTÉ | VALIDÉ (hors génération) |
| exam-history | historique premium | 2 | 2 | 0 | 0 | VALIDÉ (paywall premium correct) |
| flashcards | chip 4, choix matière/chapitre depuis cahier | 2 | 2 | 0 | génération (crédit) NON TESTÉ | VALIDÉ — impacté par A-01 (source = cahier) |
| flashcards-deck | état vide sans paquet | 1 | 1 | 0 | 0 | VALIDÉ |
| marketplace | solde total (0+3+4=7 ✓), produits, session-guard | 4 | 4 | 0 | 0 | VALIDÉ |
| abonnement | offres, déconnexion, paywall premium | 2 | 2 | 0 | achat (transaction) NON TESTÉ | VALIDÉ (hors achat) |
| profil | données, streak, déconnexion | 3 | 3 | 0 | 0 | VALIDÉ |
| progression | rendu, exam-date | 1 | 1 | 0 | 0 | VALIDÉ (rendu) |
| planificateur | rendu PREMIUM, API dédiée | 2 | 1 | 0 | 1 (écriture plan : risque crédit/donnée) | PARTIEL |
| quotidien | 4 questions préparées, réponse | 1 | 1 | 0 | régénération IA NON TESTÉ (risque crédit) | PARTIEL |
| formulaires | onglets matières, filtres | 2 | 2 | 0 | 0 | VALIDÉ |
| tableau-periodique | rendu protégé | 1 | 1 | 0 | 0 | VALIDÉ |
| calculatrice | calcul 7×8=56 | 1 | 1 | 0 | 0 | VALIDÉ |
| mathmind | rendu jeu | 1 | 1 | 0 | 0 | VALIDÉ (rendu) |
| notifications | rendu, badge | 1 | 1 | 0 | 0 | VALIDÉ |
| onboarding | redirection utilisateur existant → accueil | 1 | 1 | 0 | 0 | VALIDÉ |
| outils | rendu, liens | 1 | 1 | 0 | 0 | VALIDÉ |
| whatsapp | rendu communauté | 1 | 1 | 0 | 0 | VALIDÉ |
| conditions / confidentialite | rendu, structure légale | 2 | 2 | 0 | 0 | VALIDÉ |
| 404 | rendu | 1 | 1 | 0 | 0 | VALIDÉ |
| admin (projet séparé) | — | 0 | 0 | 0 | 2 BLOQUÉ (pas d'accès, pas dans le dépôt) | BLOQUÉ |

## 7. État visuel page par page

Sweep systématique **desktop 1280×800** puis **mobile 375×812** (redimensionnement réel du navigateur de test), sur les 28 pages servies :

- **Débordement horizontal (`scrollWidth - clientWidth`)** : **0 px sur les 28 pages, aux deux tailles**.
- **Erreurs console** : **0 sur les 28 pages** (les `net::ERR` de ressources filtrés : aucun significatif).
- **États de chargement** : écran ARVEXA (`arvexa-loader`) présent partout, ne bloque pas le contenu (débloqué ≤ 5 s sur toutes les pages testées).
- **États vides** : de qualité (exam « Ta moyenne apparaîtra après ta première épreuve », flashcards-deck « Aucun paquet ouvert », exam-history paywall premium propre).
- **Titres/h1 cohérents** avec la fonction de chaque page (une seule bizarrerie : `auth-choice.html` rend le contenu de l'accueil quand on l'ouvre en direct — redirection de bienvenue, non perturbant).
- Défaut visuel isolé : **A-02** (empilement de modales sur arv-progress, voir §15) ; cartes chapitre affichant « 0 section » (symptôme de A-01).

## 8. Résultats des tests interactifs (avec preuves)

Méthode : navigateur réel headless (Chrome) piloté par commandes structurées + lectures DOM/Firestore dans le contexte de la page + captures texte à chaque étape. Chaque ligne : action → résultat observé → statut.

1. **Mauvais mot de passe** (login) → message d'erreur affiché → **VALIDÉ**.
2. **Connexion correcte** → redirection `/index.html`, session localStorage posée → **VALIDÉ**.
3. **Déconnexion volontaire (profil)** → modale de confirmation → `/auth-choice.html`, `arvexa_session` purgée → **VALIDÉ**.
4. **Reconnexion** → `/index.html`, session restaurée → **VALIDÉ**.
5. **Persistance de session entre sessions navigateur** (IndexedDB `firebaseLocalStorageDb`) → uid conservé → **VALIDÉ**.
6. **Pages hors-session** : `exam` → `login.html` ; `arv-progress`, `exam-history` → **accueil** (cible incohérente) ; `tableau-periodique` → login → **VALIDÉ pour la protection, ÉCHEC d'homogénéité (A-03)**.
7. **Cahier : liste « Mes matières »** → 1 matière (Mathématiques, 2 sections) alors que Firestore contient `[chimie] 1 chap./1 section` + `[mathematiques] 2/2` → **ÉCHEC (A-01, P1)**.
8. **Modale Ajouter : 4 modes** (Texte/Photos/Vocal/PDF) → **VALIDÉ**.
9. **Création instantanée par texte** (0 crédit) → section ouverte en ~2 s, classée automatiquement, contenu visible immédiatement, **0 crédit débité** → **VALIDÉ**.
10. **Anti-double-clic** : 2 clics subsecond sur le submit → **exactement 1 section** en Firestore (`chapitre[cop2ShJx…] 1 section(s)`) → **VALIDÉ**.
11. **Vue chapitre** → « 1 section · 0 étudiée », liste de sections correcte ; **carte chapitre parente** → « 0 section » (compteur champ) → **PARTIEL (A-08, symptôme de A-01)**.
12. **Vue section** (preuve 15:04-15:09 du jour) : onglets Résumé/Questionnaires/Carte mentale, contenu « TON COURS » immédiat, bannière « Terminer le résumé », encart d'ajout instantané → **VALIDÉ**.
13. **Modale Ajouter : fermeture** → le bouton `#modal-close` existe ; mon premier essai (clic textuel) n'a pas fermé la modale, le retest ciblé n'a pu confirmer (modale déjà re-adoptée par la SPA entre deux commandes) → **PARTIEL — à confirmer en 1 test manuel**.
14. **Calculatrice** : 7 × 8 = 56 → **VALIDÉ**.
15. **Formulaires** : onglet Physique → contenu physique filtré → **VALIDÉ**.
16. **Marketplace** : « TABLEAU DE BORD · TES REQUÊTES : 0 RÉSUMÉ / 3 EXAMENS / 4 FLASH CARDS », total 7 affiché cohérent → **VALIDÉ**.
17. **Abonnement** : offres rendues ; **aucun clic d'achat** (interdiction) → **VALIDÉ (rendu)** / achat NON TESTÉ.
18. **Exam-history** : mur premium propre pour un compte non premium → **VALIDÉ**.
19. **Onboarding** (compte déjà onboardé) → redirection accueil → **VALIDÉ**.
20. **404** → page dédiée rendue → **VALIDÉ**.
21. **Déconnexion idle observée une fois** (session perdue après ~2 h 40 d'inactivité du navigateur de test, 17:48) — non reproductible après reconnexion (persistance OK sur 1 h+) ; cause la plus probable : recyclage du navigateur de test (perte d'IndexedDB), pas un défaut produit → **À RISQUE (A-11)**, à surveiller.

## 9. Résultats des tests techniques

- **Syntaxe** : `node --check` sur **50/50 fichiers** (racine + `api/*.js` + `api/*.mjs` + `tests/`) → **0 erreur**.
- **Suite de tests** : `npm test` = 3 suites (`credits.test.js` moteur de crédits 17 cas ; `v10-20-audit.test.js` harnais audit ; `v10-21.test.js` 39 vérifications dont classifieur local exécuté réellement) → **83 assertions, toutes passantes** (exécutées pendant l'audit, sans modification).
- **Code mort / orphelins** : `arvexa-extract-tracker.js` **jamais chargé par aucune page** (pop-up globale v8.82 « Ton cours est prêt » remplacée à v8.89 par la pop-up « limite fluide ») mais toujours présent + **commentaires obsolètes** qui prétendent qu'il est « chargé par toutes les pages » (`arv-progress.html:7711`, `api/progress.js:3781`) ; `arvexa-precache.js` retiré en v8.91 (fichier resté, référencé seulement dans des commentaires) ; `service-worker.js` **actif** (enregistré par `register-sw.js` v9.7, 24 pages) malgré les commentaires v8.91 « SW retiré » encore présents dans `index.html:787` et `auth-choice.html:1174`.
- **Timbre de version SW périmé** : `service-worker.js:49` → `SW_VERSION = 'arvexa-fast-v10.19'` servi en production v10.21. Impact fonctionnel faible (le SW se met à jour par diff d'octets, `updateViaCache:'none'` + skipWaiting), mais la garde anti-boucle de rechargement clé sur cette version peut sauter un rechargement utile. → A-06.
- **Promesses/écouteurs** : les gardes d'auth centralisent les timers/nettoyages (C1-C7 documentés dans `auth-guard.js`) ; aucun double-`addEventListener` détecté sur les éléments testés ; les flags anti-doublon (`window.__ARV_SPA__`, `__ARVEXA_REFRESH__`, `__arvexaAppLock`, `__ARV_EXTRACT_TRACKER__`) sont systématiques dans les modules partagés.
- **Références HTML** : tous les `getElementById` testés fonctionnels sur les pages auditées (`#acSubmitBtn`, `#acText`, `#sendBtn`, `#refreshBtn`, `#modal-close`, `#logoutBtn`, `#finishSectionBtn`…) ; la quasi-totalité des boutons visibles est câblée (exception : voir A-02 pour la fermeture de modale en cascade).

## 10. Audit Firebase

- **Auth** : persistance `browserLocalPersistence` forcée (`auth-guard.js`), configuration Web publique par design (protection assurée par les règles Firestore, pas par la clé). Énumération d'emails : messages d'erreur génériques observés. Session : stabilisateur actif des deux côtés (auth-guard 20 s / session-guard 60 s) + keepalive 45 min (v10.21-c).
- **Firestore — `firestore.rules` (896 lignes)** :
  - `users/{uid}` : lecture propriétaire-ou-admin ; **création verrouillée** (`premium == false`, pas de `role`, pas de `creditsExpiry`) ; **mise à jour : les champs sensibles (`premium`, `role`, crédits, `creditsExpiry`, statut) sont retirés par la règle** — seul le SDK admin (API serveur) peut les écrire ; suppression admin-only. **Anti-triche vérifié dans le code des règles** (cohérent avec le live v10.4 déployé lors de la v10.20).
  - Sous-collections (`notebooks`, `chapters`, `sections`, `dailyActivity`, `notebookQuota`…) : lecture/création propriétaire, **update+delete = false** (serveur uniquement) — cf. lignes 200-208.
  - Admin : helper `role == 'admin'` sur le document utilisateur.
- **Storage — `storage.rules`** : `promo-files` lecture connectée, écriture propriétaire avec **taille ≤ 8 Mo** et **content-type PDF/image** vérifiés côté règle, suppression propriétaire.
- **Structure de données** : `users/{uid}/notebooks/{matière}/chapters/{chapitre}/sections/{section}` + `dailyActivity/{date}` + `notebookQuota/sections-{période}` — cohérente entre `api/progress.js` et le client.
- **Vérification live des règles déployées** : NON TESTÉE (nécessiterait la console Firebase) ; la cohérence repo ↔ live a été contrôlée lors du déploiement v10.20 (déployées et vérifiées alors).
- **Messaging** : `firebase-messaging-sw.js` présent (notifications push) ; non testable sans appareil réel → NON TESTÉ.

## 11. Audit backend (15 endpoints, `/api/*`)

| Endpoint | Sans auth (observé) | Verdict |
| --- | --- | --- |
| `POST /api/arv` | 401 | VALIDÉ |
| `POST /api/progress` (23 actions) | 401 | VALIDÉ |
| `POST /api/exam` | 401 | VALIDÉ |
| `GET /api/exam` | 405 (POST-only) | VALIDÉ |
| `GET/POST /api/arv-history` | 401 | VALIDÉ |
| `GET/POST /api/planner` | 401 | VALIDÉ |
| `POST /api/recharger-code` | 401 | VALIDÉ |
| `POST /api/creer-checkout` | 401 | VALIDÉ |
| `GET /api/verifier-paiement` (cron 05:00) | 401 sans secret | VALIDÉ |
| `POST /api/saspay-webhook` | 401 sans signature | VALIDÉ |
| `GET /api/health` | 200 (sonde) | VALIDÉ |
| `POST /api/reset-password` | 400 sans email valide (flux public par design) | VALIDÉ |
| `POST /api/telegram` | 400 avec garde d'origine + 429 — **garde contournable sans en-tête Origin** (`api/telegram.js:47`) | PARTIEL → A-05 |
| Clés IA | uniquement via `process.env` (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`…) — **aucune clé en dur** dans `api/` | VALIDÉ |
| Validation d'entrées | `quickAddSection` : trims, longueurs bornées, `MAX_CONTENT_LENGTH` 60 000, plafond PDF 8 000 mots (v10.21-a) ; renames nettoyés (`cleanRenameTitle`) | VALIDÉ |
| Gestion d'erreurs | codes structurés (`SERVICE_BUSY` 503 + disjoncteur quota 10 min, `FREE_SECTION_LIMIT`, remboursement sur échec IA v10.20) | VALIDÉ (comportement observé au §13) |

## 12. Audit sécurité

1. **Contrôle d'accès pages privées** : effectif (import `requireAuth` + gardes inline), vérifié hors-session sur 4 pages → VALIDÉ.
2. **Autorisation côté serveur** : 401 systématique sans jeton (matrice §11) → VALIDÉ.
3. **Routes admin** : aucune page admin dans le dépôt ; règles Firestore `role == 'admin'` correctes ; console admin = projet Vercel séparé → BLOQUÉ (documenté).
4. **Règles Firestore/Storage** : cf. §10 — crédits/premium/role **impossibles à écrire depuis le client** → VALIDÉ.
5. **Secrets côté client** : scan `sk-`, `gsk_`, `xoxb-`, `AIza…` → seules les **config Firebase Web publiques** (par design) ; clés IA uniquement serveur/env → VALIDÉ. (Aucune valeur de secret n'est reproduite dans ce rapport.)
6. **Fichiers sensibles servis ?** `/firestore.rules`, `/storage.rules`, `/_shared/*`, `/firebase.json` → **404 en production** (bloc `routes` de vercel.json) → VALIDÉ.
7. **Manipulation des crédits** : chemin client→serveur uniquement ; quota `notebookQuota` par période + remboursements v10.20 → VALIDÉ (architecture) ; test d'exploitation non tenté (hors mandat).
8. **En-têtes HTTP** (vercel.json) : `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera/mic/geo self), `HSTS` 1 an, HTML en `no-cache` → VALIDÉ (présents dans la config ; vérifiés dans la configuration du déploiement).
9. **Double traitement / double débit** : anti-double-clic vérifié live (1 section) ; compensation OCR « 1 requête = tout le processus » (v10.20) codée et testée par la suite de tests → VALIDÉ.
10. **Perte de données** : SWR cache (`arvexa-cache.js`) + `arvexa-sync.js` (brouillons locaux) atténuent les pertes ; suppression admin-only côté règles → VALIDÉ.

## 13. Audit comportemental des trois pages IA (moteur non touché)

**Page 1 — Résumés (`arv-progress.html`)**
- *Parcours texte* : sélection mode → saisie → soumission → **section créée en ~2 s sans IA** (`quickAddSection`), bannière succès + navigation directe, contenu visible immédiatement, classifieur local de matière fonctionnel (test « tableau périodique » → Chimie ; « gravité » → Physique), **0 crédit débité à la création** → VALIDÉ.
- *Parcours photos (0 crédit)* : pièce jointe simulée (fichier PNG construit en mémoire, `DataTransfer`) → **paywall « Requêtes épuisées » (Plus tard / Premium / Recharger) AVANT tout appel réseau** : `apiArvCalls: 0` mesuré via Performance API → VALIDÉ.
- *Parcours PDF (0 crédit)* : paywall au choix du mode, `apiArvCalls: 0` → VALIDÉ.
- *Après rechargement* : la section existe en base (vérifié Firestore) → VALIDÉ.
- *Annulation* : fermeture de modale → PARTIEL (A-02).
- *Double-clic* : 1 seule section créée → VALIDÉ.

**Page 2 — Examens (`exam.html`)**
- Interface : chip « 3 », écran de configuration, états vides soignés → VALIDÉ. **Génération NON TESTÉE** (débit réel de 1 crédit examen interdit par le mandat). Le chemin serveur (`api/exam.js` + remboursement sur échec, suite de tests) est couvert par les 83 assertions.

**Page 3 — Flash Cards (`flashcards.html`)**
- Interface : chip « 4 », « 1 paquet = 1 requête », choix matière/chapitre **issu du cahier** → VALIDÉ. **Génération NON TESTÉE** (débit interdit). **Impact indirect de A-01** : les sections instantanées invisibles dans le cahier ne sont pas proposées comme source de cartes.

**Consommateurs IA secondaires** : `arv.html` (chat) — envoi à 0 crédit → **offre Premium affichée, 0 appel `/api/arv`** → VALIDÉ. `quotidien.html` — 4 questions préparées servies ; **régénération IA NON TESTÉE** (risque de débit).

**Comportement pendant traitement** (observable) : indicateurs de vie de la cascade (v10.21-b) présents dans le code et couverts par la suite v10.21 ; à 0 crédit, aucun état d'attente trompeur : les refus sont immédiats et explicites.

## 14. Problèmes IA réservés à la phase 2 (à traiter, ne pas corriger dans cette phase)

Rappel : le moteur IA (modèles, prompts, quotas, fallbacks, routage, découpage, crédits) est **hors périmètre de modification**. Rien d'observable n'est cassé côté client ; les points suivants ne pourront être tranchés qu'avec des crédits de test autorisés :

1. **Complétion IA du résumé (« Terminer le résumé »)** : non testée E2E (compte à 0 résumé). Protocole phase 2 : créditer 1 requête de test → cliquer Terminer → vérifier 1 débit, `analysisStatus` done, titre IA, cartes mentales 12 cartes en ligne horizontale, questionnaires générés.
2. **Cascade OCR photo/PDF de bout en bout** : paywall testé à 0 crédit ; la cascade complète (retentes 3→2, replis image par image, `gemini-flash-lite-latest` ajouté) nécessite des crédits réels pour être observée en production.
3. **Régénération du quotidien** (`chargerIa`, `/api/arv`) : vérifier le message de facturation et le refus à 0 crédit.
4. **Événement quota Firestore observé pendant l'audit** : un passage a retourné « Service momentanément saturé » (disjoncteur v8.87/8.88) sur le compte de test après un trafic de test intensif — comportement de conception honnête, à surveiller en charge réelle (pas une anomalie IA).

## 15. Liste des anomalies confirmées — tableau central

| ID | Page | Anomalie | Gravité | Fichier | Preuve | Confiance |
| --- | --- | --- | --- | --- | --- | --- |
| A-01 | arv-progress / index / flashcards | **Sections créées en instantané invisibles** dans « Mes matières » et le dashboard ; stats « 2 SECTIONS » vs « 3 CHAPITRES » ; flashcards privées de cette source | **P1** | `api/progress.js` — `quickAddSection` (~L4361) n'appelle pas `finalizeSection` (L3801) qui écrit `sectionsCount: FieldValue.increment(1)` (L3859-3866) | Firestore : `[chimie] 1 chap., 1 section` présent ; UI « Mes matières » = Mathématiques uniquement ; cache dashboard `sectionsCount: 0` pour Chimie ; repro textuel reproductible | **Haute** (code + live) |
| A-02 | arv-progress | **Empilement de modales** (Ajouter + Confirmation + « Requêtes épuisées » visibles simultanément) après refus du paywall ; fermeture `#modal-close` non confirmée | P2 | `arv-progress.html` (gestion modales + paywall) | Capture DOM : 4 couches visibles en même temps (18:5x) | Moyenne (reproduit 1 fois, flux scripté) |
| A-03 | exam vs arv-progress/exam-history | **Cible de redirection hors-session incohérente** : exam → `login.html` mais cahier/historique → accueil | P2 | gardes inline des pages (`redirectToLogin`/`onNoUser`) | Sweep hors-session 17:48 : exam affiche la connexion ; arv-progress affiche l'accueil | Haute |
| A-04 | arv-progress, index, auth-choice, api/progress.js | **Code mort + commentaires menteurs** : pop-up globale v8.82 jamais chargée ; « SW retiré » (v8.91) alors que SW actif (v9.7) ; `arvexa-precache.js` orphelin | P3 | `arvexa-extract-tracker.js`, `arvexa-precache.js`, commentaires cités | Références croisées complètes (0 page ne charge le tracker) ; grep commentaires | Haute |
| A-05 | api/telegram | **Garde d'origine contournable** si la requête n'a pas d'en-tête Origin (conditions : `allowedOrigin && origin && …`) | P3 (À RISQUE) | `api/telegram.js:47` | Lecture de code ; non exploité | Haute (code) |
| A-06 | service-worker | **Timbre de version figé** : `SW_VERSION='arvexa-fast-v10.19'` servi en v10.21 | P3 | `service-worker.js:49` | `curl service-worker.js` en prod | Haute |
| A-07 | config | **vercel.json mélange `routes` (legacy) et config moderne** (headers/crons) — fonctionne (404 vérifiés) mais fragile | P3 | `vercel.json` | Lecture config + 404 live sur règles | Haute |
| A-08 | arv-progress | Carte chapitre affiche « 0 section » tandis que la vue chapitre affiche « 1 section » (même racine que A-01 : champ compteur vs comptage live) | P3 | `arv-progress.html` (cartes) + `api/progress.js` (agrégat L3262) | Captures DOM du même chapitre | Haute |
| A-09 | infrastructure | **Double pipeline Vercel** : `arvexaschool` **et** `arvexa-point` redéploient chaque push (2 builds production par commit) | P3 | Config Vercel (hors dépôt) | API Vercel : 2 déploiements READY pour `8eb7c6c` à 15:04 | Haute |
| A-10 | index (header) | Bascules langue/thème présentes à l'écran mais **non identifiables dans le DOM** testé (pas de test fonctionnel possible) | P3 | `index.html` | Sélecteurs <button>/<i> : introuvables ; texte « FR EN 🌙 » visible | Faible (limitation d'outillage) |
| A-11 | (transverse) | **Déconnexion idle observée 1 fois** après ~2 h 40 — cause indéterminée (recyclage du navigateur de test probable, persistance re-vérifiée OK ensuite) | À RISQUE | — | Journal d'audit 17:48 ; non reproductible en 1 h+ de session continue | Faible |

**Total : 0 P0 · 1 P1 · 2 P2 · 6 P3 · 2 À RISQUE.**

## 16. Liste des risques non reproduits

- **A-11** (déconnexion idle) — cf. tableau ; le stabilisateur v10.21-c couvre le scénario « null passager », la persistance est re-vérifiée OK ; surveillance recommandée côté support élèves.
- **A-05** (telegram sans Origin) — vecteur de spam théorique ; le 429 existe, l'exploitation n'a pas été tentée.
- **Compteur `sectionsCount` sur les données existantes** : tout chapitre créé via `quickAddSection` depuis la mise en ligne de v10.21 (24/12 15:04) a potentiellement un compteur faux — nombre d'élèves touchés inconnu (nécessite un script de recalage, cf. mission M1).
- **Garde anti-boucle SW** clé sur un timbre de version figé (A-06) — pourrait sauter un rechargement silencieux utile lors d'une mise à jour.

## 17. Causes racines

1. **CR-1 (explique A-01 et A-08)** : deux chemins d'écriture des sections — `finalizeSection()` (partagé, maintient le compteur) vs `quickAddSection()` (v10.21, écrit direct sans compteur) — et une UI qui **filtre par compteur** (`sectionsCount > 0`) au lieu de compter les documents. Une seule correction (incrément + recalage) élimine 2 anomalies.
2. **CR-2 (explique A-04, A-06)** : absence de rituel de sortie de version — les fichiers morts et les commentaires ne sont jamais purgés, le timbre SW n'est pas bumpé. Une checklist de version (fichier mort ? commentaire obsolète ? timbre SW ?) suffit.
3. **CR-3 (explique A-03)** : les gardes d'auth ont été implémentées page par page (inline) plutôt que centralisées — d'où des cibles de redirection hétérogènes et des nuances de comportement entre pages.
4. **CR-4 (explique A-02)** : sur arv-progress, paywall, modale d'ajout et confirmations sont des couches séparées sans gestionnaire d'empilement unique.
5. **CR-5 (explique A-07, A-09)** : configuration d'infrastructure accumulée (legacy `routes` + double projet) sans révision périodique.

## 18. Tests non exécutés et raisons

| Test | Raison | Protocole pour la phase 2 |
| --- | --- | --- |
| Génération d'un examen (E2E) | débit réel de 1 crédit examen — interdiction | créditer 1 test → générer → vérifier débit, correction, remboursement sur échec |
| Génération flashcards (E2E) | débit réel — interdiction | idem (1 crédit flash) |
| Complétion IA « Terminer le résumé » | 0 crédit résumé sur le compte | cf. §14.1 |
| Cascade OCR photo/PDF complète | paywall à 0 crédit (conforme) ; cascade = appel IA facturable | cf. §14.2 |
| Régénération quotidien | risque de débit | cf. §14.3 |
| Achat Stripe / code de rechargement | transaction réelle interdite | test en environnement de test Stripe |
| Console admin | projet Vercel séparé, accès non fourni | fournir l'accès ou auditer le dépôt admin séparé |
| Règles Firestore déployées (live) | console Firebase requise | `firebase deploy --only firestore:rules --dry-run` ou lecture console |
| Runtime logs Vercel | permissions insuffisantes | activer un log drain ou fournir le rôle adéquat |
| Hors-ligne / réseau lent | pas d'émulation réseau fiable dans l'outillage | DevTools throttling manuel sur 3 pages clés |
| Charge / stress | interdit sans autorisation explicite | — |

## 19. Risques de régression

- **M1 (compteur)** : en incrémentant `sectionsCount` dans `quickAddSection`, veiller à (a) la création de NOUVEAU chapitre (set initial = 1), (b) l'ajout dans un chapitre EXISTANT (increment), (c) le **recalage des compteurs déjà faux** (script one-shot : recompter les sections réelles par chapitre), (d) ne pas toucher aux chemins `createSection`/`autoAddSection` (déjà corrects). Test : suite v10.21 + nouveau cas de test compteur.
- **M2 (redirections)** : changer les cibles peut casser `redirectAfterLogin` — préserver la logique C1 (pathname+search+hash).
- **M3 (nettoyage)** : supprimer `arvexa-extract-tracker.js` exige de vérifier qu'aucun test ne le lit (`tests/v10-20-audit.test.js:103` lit le fichier — adapter le test), et corriger les commentaires.
- **A-06 (timbre SW)** : bump obligatoirement couplé à un `PRECACHE` versionné pour invalider l'ancien cache proprement.
- **A-09 (double pipeline)** : déconnecter `arvexa-point` du dépôt GitHub AVANT suppression, sinon perte du site miroir pendant la fenêtre de bascule.

## 20. Fichiers à corriger

| Priorité | Fichier | Objet |
| --- | --- | --- |
| 1 | `api/progress.js` | `quickAddSection` : incréments `sectionsCount` + recalage (script) |
| 2 | `arv-progress.html` | empilement de modales ; cible de redirection hors-session ; commentaires v8.82/v8.91 ; `#modal-close` à confirmer |
| 2 | `index.html`, `auth-choice.html` | commentaires « SW retiré » obsolètes |
| 3 | `exam.html`, `exam-history.html` | cible de redirection (aligner) ; (+ `flashcards.html` si harmonisation) |
| 3 | `service-worker.js` | bump `SW_VERSION` + `PRECACHE` |
| 4 | `api/telegram.js` | exigence d'Origin/referrer inconditionnelle |
| 4 | `vercel.json` | migrer `routes` → règles modernes |
| 4 | supprimer | `arvexa-extract-tracker.js`, `arvexa-precache.js` (après adaptation du test) |
| 5 | infrastructure Vercel | déconnecter `arvexa-point` du dépôt |

## 21. Plan de correction priorisé (7 requêtes disponibles — 6 missions suffisent)

**Mission M1 — P1 « sections invisibles » (la seule critique)** · anomalies A-01 + A-08.
Objectif : rendre visibles les sections instantanées. Fichiers : `api/progress.js` (+ script de recalage one-shot, côté serveur/admin).
Critères d'acceptation : après création d'une section par texte → elle apparaît dans « Mes matières », le dashboard et les stats (« SECTIONS » correct) ; carte chapitre et vue chapitre cohérentes ; anciens chapitres recalés.
Tests : nouveau cas dans `tests/v10-21.test.js` (compteur) + test live cahier/dashboard/flashcards.

**Mission M2 — cohérence UX transverse** · A-02 + A-03 (+ `#modal-close`).
Objectif : une seule modale visible à la fois ; redirection hors-session uniforme (→ `login.html` avec `redirectAfterLogin` partout) ; fermeture de modale confirmée.
Fichiers : `arv-progress.html`, `exam.html`, `exam-history.html`, gardes inline.
Tests : scénario paywall-refus-reprise ; sweep hors-session sur 6 pages protégées.

**Mission M3 — hygiène de version (sortie de version propre)** · A-04 + A-06.
Objectif : purger le code mort, corriger les commentaires, bumpé le timbre SW.
Fichiers : `arvexa-extract-tracker.js` (suppr. + adapter `tests/v10-20-audit.test.js`), `arvexa-precache.js` (suppr.), `index.html`, `auth-choice.html`, `arv-progress.html`, `api/progress.js` (commentaires), `service-worker.js`.
Tests : `npm test` + vérification SW (timbre + mise à jour silencieuse).

**Mission M4 — durcissement léger** · A-05 + A-07.
Objectif : Origin/referrer exigé inconditionnellement sur `/api/telegram` ; moderniser vercel.json (garder les 404 de protection).
Fichiers : `api/telegram.js`, `vercel.json`.
Tests : POST sans Origin → refus ; POST avec Origin légitime → 200 ; 404 sur règles toujours OK.

**Mission M5 — infrastructure** · A-09.
Objectif : un seul pipeline (déconnecter `arvexa-point`), documenter les projets résiduels à archiver.
Fichiers : configuration Vercel/GitHub (hors dépôt).
Critères : un seul build production par push ; `arvexaschool.vercel.app` inchangé.

**Mission M6 — QA IA phase 2** · §14 (moteur IA intact).
Objectif : exécuter les tests crédités (complétion, cascade OCR, quotidien, exam, flashcards) avec un budget de crédits de test accordé par le fondateur.
Critères : chaque débit vérifié, chaque échec remboursé, 12 cartes mentales, PDF 3 pages/8 000 mots confirmés en réel.

*(M7 non nécessaire : regrouper M4+M5 si une requête doit être économisée.)*

## 22. Conclusion technique

ARVEXA v10.21 est **structurellement sain** : surface d'attaque maîtrisée (401 systématiques, règles Firestore sévères, secrets en environnement serveur, fichiers sensibles masqués), UX solide (0 erreur console, 0 débordement mobile sur 28 pages, états vides soignés, session stabilisée des deux côtés), et une discipline de test réelle (83 assertions exécutées pendant l'audit). Le gardien de facturation est fiable : **chaque parcours IA testé s'arrête avant l'appel réseau quand le solde est nul**, et l'anti-double-clic est effectif en base.

Le seul défaut qui touche réellement les élèves est **A-01 (P1)**, introduit par la v10.21 du jour même : ses sections instantanées s'enregistrent mais s'effacent visuellement du cahier. C'est une régression de *visibilité* — pas de données —, localisée dans une fonction unique, avec une correction courte et un recalage nécessaire des compteurs déjà écrits. Les constats P2/P3 sont des questions de cohérence, d'hygiène et de configuration, sans impact fonctionnel direct.

L'audit n'a modifié **aucun fichier produit, aucune donnée, aucun crédit, aucune règle** ; ses seuls écrits sont ce rapport et le branchement Git qui le porte. La feuille de route M1→M6 est prête à être exécutée dès validation du fondateur et du directeur technique — **aucune correction n'a été commencée**.

---

## Annexe — Matrice de couverture de l'audit

| Axe | Couvert | Méthode | Résultat |
| --- | --- | --- | --- |
| 28 pages servies × rendu | 28/28 | sweep navigateur desktop+mobile, console, overflow | 0 erreur / 0 débordement |
| Interactions B (boutons, modales, onglets, formulaires) | ~45 interactions sur 18 pages | pilotage DOM + lecture d'états | 43 VALIDÉ, 2 anomalies (A-01, A-02) |
| Persistance C (rechargement, session, Firestore) | 8 scénarios | rechargements + lectures Firestore directes | VALIDÉ (dont A-01 = écart UI↔base) |
| Code D (syntaxe, refs, code mort) | 50 fichiers + références croisées | node --check, greps structurés, git -S | 50/50 ; 2 orphelins identifiés |
| API backend | 15/15 endpoints sondés | curl sans auth + lecture code | 13 VALIDÉ, 1 PARTIEL (telegram), 1 N/A (health ouvert par design) |
| Firebase | règles + structure + auth | lecture règles + session réelle | VALIDÉ ; règles déployées : NON TESTÉ (console requise) |
| Pages IA (comportement) | 3 pages + 2 consommateurs | parcours à 0 crédit, anti-double-clic, Performance API | paywalls préalables VALIDÉ ; E2E crédité NON TESTÉ (interdit) |
| Admin | 0 | hors dépôt / hors accès | BLOQUÉ |
| Journaux runtime | 0 | permissions | BLOQUÉ |

*Fin du rapport d'audit — aucune correction appliquée. Le fondateur et le directeur technique valident avant toute intervention.*
