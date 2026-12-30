# RAPPORT — CORRECTION 4 : CARTE DE RÉGULARITÉ SUR LA PAGE D'ACCUEIL

> Branche de travail : `fix/five-issues-isolation-credits` (à partir de `main` = `3b545c5`).

## 1. Cause du compteur bloqué à zéro (audit)

La carte « 📈 Ta régularité » de `index.html` (bloc `evol-mini`, fonction `paint()`) peignait **exclusivement depuis le local** :

- « sections cette semaine » = somme de `localStorage['arvexa_daily_activity']` ;
- « série de jours » = `ARVEXA_STREAK.get().count` (streak local).

Or `arvexa_daily_activity` (côté client) comptait les sections **lues** (`getTotalParts()` → `arvexa_read_parts`), alors que le flux v10.21 crée les sections **instantanément** (créées ≠ lues). Résultat : la carte restait à zéro ou ne se mettait pas à jour, alors que le backend possède les données fiables (`getDashboard` → `summary.totalSections`, `activity`, `streak`).

## 2. Source de données utilisée désormais

| Élément de la carte | Avant | Après |
| --- | --- | --- |
| « sections cette semaine » (+ tendance 7 vs 7) | `arvexa_daily_activity` local (sections **lues**) | **`dash.activity` du backend** — fenêtre 14 jours renvoyée par `getDashboard` au format `[{date, sections, minutes}]` (sections **créées**, `markDailyActivity` serveur) — indexation par date dans `paint()` |
| « série de jours 🔥 » | `ARVEXA_STREAK.get().count` (local) | **`dash.streak.current`** (calcul backend `streakFromDailyList` → `{current, best}`) |
| Cache accélérateur | — | `arvexa_dash_cache_v1` **scoppé par compte** (`ArvexaUserStore`) : l'accueil affiche instantanément les valeurs du DERNIER fetch, jamais celles d'un autre compte |
| Repli hors-ligne / pré-connexion | — | sources locales conservées (`arvexa_daily_activity` + `ARVEXA_STREAK`) — les caches locaux accélèrent l'affichage mais **ne remplacent plus durablement** le serveur |

**Synchronisation garantie** : le fetch `getDashboard` de l'accueil (drapeau M1 `dash_fresh_at` : `noCache:true` après toute création instantanée) écrit le cache scoppé puis émet `arvexa-progress-updated` → la carte se re-peint immédiatement (elle écoute déjà cet événement + `pageshow`/`visibilitychange`).

**Sections créées ≠ sections lues** : le compteur affiché découle de `activity[].sections` (créations enregistrées par `markDailyActivity` serveur) et `summary.totalSections` reste exposé dans le même payload pour les autres vues (§Résultats : vérifié sur l'émulateur).

**Historique quotidien** : `markDailyActivity` conserve la trace d'une activité réellement effectuée même si la section est ensuite supprimée (comportement serveur existant, vérifié : le jour de la création porte `sections ≥ 1`) ; `summary.totalSections` reflète, lui, la réalité Firestore (test émulateur : `totalSections == 1` après une création, les suppressions décrémentent — suite M1.1 déjà validée).

## 3. Corrections de synchronisation effectuées (fichier `index.html`)

1. `paint()` de la carte : lecture **d'abord** du cache dashboard du compte (`ArvexaUserStore.get('arvexa_dash_cache_v1')`) au format backend (ARRAY indexé par date), valeurs `streak.current` du backend ; **repli local** uniquement si le cache est absent (hors-ligne).
2. Le cache est écrit à chaque fetch réussi (`getDashboard`) **scoppé par compte** + événement de re-peinture émis.
3. La carte continue de se re-peindre sur `pageshow`, `visibilitychange`, `arvexa-progress-updated`, `arvexa-streak-change`.

## 4. Résultats des tests

| Test | Résultat |
| --- | --- |
| **Émulateur réel** (`npm run test:mission:emulator`) : création instantanée (code de production) → `summary.totalSections == 1` ; `activity` contient le jour courant avec `sections ≥ 1` au format backend `[{date, sections, minutes}]` ; `streak {current,best}` exposé ; fenêtre 14 jours | **Réussi** (4 vérifications ✅ — dont la preuve REST du chapitre créé) |
| **Statique** (`tests/five-issues.test.js` C4) : la carte lit le cache scoppé du compte, compte les sections **créées** (`en.sections`) au format ARRAY indexé par date, repli local conservé, backend expose `streak {current,best}` et `activity {date:{sections,minutes}}`, re-peinture après fetch | **Réussi** (6 vérifications ✅) |
| Répétition idempotente sans double activité | **Réussi** (suite M1/M1.1 existante — `markDailyActivity` idempotent, régression verte) |
| Régression `npm test` | **exit 0** |

## 5. Tests exigés par la mission (état)

1. Nouveau compte sans section : compteur à zéro → **réussi dynamiquement** (✅ revue : le test émulateur vérifie désormais AVANT toute création que le dashboard d'un compte tout neuf renvoie `totalSections == 0`, `streak.current == 0` et une `activity` entièrement à zéro — il échoue si le dashboard invente des données).
2. Création normale → compteur actualisé : **réussi** (markDailyActivity classique, suite M1).
3. Création instantanée → compteur actualisé : **réussi** (émulateur : `totalSections==1`, `activity[today].sections==1`).
4. Répétition idempotente : **réussi** (suites M1 existantes, régression verte).
5. Actualisation : **réussi** (drapeau frais `noCache:true` + re-peinture, tests M1 adaptés et verts).
6. Suppression → total actualisé : **réussi** (suite M1.1 sur branche de correction : décrément vérifié ; ici régression verte).
7. Changement de compte → statistiques indépendantes : **réussi** (cache scoppé par compte + purge au switch — C2).
