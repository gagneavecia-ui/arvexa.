# RAPPORT TECHNIQUE MISSION M1 — Sections invisibles & compteurs Firestore

**Branche** : `fix/instant-sections-counter` (créée depuis `main` = `8eb7c6cfbc606b16f40dbb5cd81fb32e7da95ca1`, arbre propre)
**Date** : 2026-12-24 · **Auteur** : mission M1 (ingénieur backend senior, mandat fondateur/DT)
**Portée** : cohérence sections ↔ compteur `sectionsCount` ↔ vues du cahier/dashboard. **Aucun moteur IA, aucun prompt, aucun crédit, aucun quota, aucune règle Firebase, aucune variable d'environnement, aucune donnée de production touchés.**

---

## 1. Fichiers modifiés (liste précise)

| Fichier | Type | Contenu de la modification |
| --- | --- | --- |
| `api/progress.js` | modifié | `quickAddSection` réécrite (transaction atomique + idempotence + compteur) ; `deleteSection` atomique et exacte ; `getDashboard(uid, body)` dans le switch (support `noCache`) ; invalidation du cache dashboard après création ; couche de test dans `getAdminServices` ; exports `__m1Testables` (tests uniquement) |
| `arv-progress.html` | modifié | `opId` stable généré une fois et réutilisé par la retente automatique ; drapeau « données fraîches » posé après création (variable + sessionStorage) ; `renderNotebooksView` lit `getDashboard {noCache:true}` quand le drapeau est posé (cache conservé pour les navigations ordinaires) |
| `index.html` | modifié | `fetchBadgeDashboard` consomme le drapeau sessionStorage : ignore la limite 5 min et passe `noCache:true` juste après une création, puis pur le drapeau |
| `package.json` | modifié | chaîne `npm test` + `tests/instant-sections-counter.test.js` |
| `scripts/recount-sections.js` | **nouveau** | outil de recalcul sécurisé (simulation par défaut, application doublement autorisée) |
| `tests/instant-sections-counter.test.js` | **nouveau** | suite comportementale spécialisée (14 scénarios + contrats client/serveur) |

Diff complet : `+737 / −39` sur 6 fichiers (visible dans le commit de la branche).

## 2. Explication de la correction

**Cause racine (audit A-01)** : `quickAddSection` (v10.21) écrivait la section sans maintenir `sectionsCount` sur le chapitre, et créait le chapitre dans une écriture séparée *avant* la section. Toute l'UI (cartes matières du cahier, dashboard, flashcards) filtre sur `sectionsCount > 0` lu par l'agrégat `getDashboard` → les sections instantanées existaient en base mais étaient invisibles.

**Cas A — nouveau chapitre** : l'ID est réservé avant la transaction mais le document chapitre est créé **DANS** la transaction avec `sectionsCount: 1` en même temps que la section. Si l'écriture de la section échoue, **aucun chapitre vide n'existe** (tout le batch est annulé).

**Cas B — chapitre existant** : `sectionsCount: FieldValue.increment(1)` dans la **même transaction** que la création de la section → incrément exactement une fois, `updatedAt` actualisé, tous les autres champs du chapitre préservés (le `merge` ne touche que les deux champs).

**Atomicité** : une **transaction Firestore** (et non deux écritures indépendantes) regroupe chapitre + section + journal d'opération ; les lectures précèdent les écritures (contrainte du mandat), Firestore rejoue la transaction en cas de contention (deux onglets, deux instances). Vérifiée aussi pour `deleteSection` : suppression + décrément atomiques, avec re-lecture du compteur sous contention et plancher à 0 (un compteur hérité faux ne devient jamais négatif).

**Le parcours classique est intact** : `finalizeSection()` (utilisé par `createSection` et `autoAddSection`) n'a **pas** été modifié — zéro mention dans le diff.

## 3. Idempotence (protection contre les doublons) — conclusion documentée

**Le risque était RÉEL et confirmé** : depuis v10.21, la retente automatique du client (`503/502` ou erreur sans statut) relançait l'appel complet alors que la première tentative pouvait avoir **déjà écrit** la section (le commentaire « erreurs avant toute écriture » datait de l'ancien pipeline IA). Une réponse perdue après commit produisait donc une section en double.

**Protection implémentée** (identifiant de requête unique, réutilisé à l'identique lors de la reprise) :
1. Le client génère un `opId` (UUID) **avant** la première tentative et le réutilise dans la retente (paramètres stables).
2. Le serveur rejette les identifiants non conformes (`^[A-Za-z0-9_-]{8,64}$`) — sans `opId`, comportement transactionnel non idempotent comme avant (compatibilité).
3. **Garde de reprise** : si `users/{uid}/creationOps/{opId}` existe déjà, le serveur renvoie le résultat initial (`replayed: true`) sans rien réécrire.
4. **ID de section déterministe** (`'op_' + opId`) : deux exécutions concurrentes de la même opération visent le même document → aucun doublon possible même si les deux franchissent la garde de lecture.
5. **Rejeu transactionnel** : sous contention, la transaction est rejouée, relit `creationOps`, constate l'existence et retourne sans incrémenter.

Preuves : test 6 (reprise séquentielle) et test 13 (double-fire concurrent avec séquencement déterministe : conflit détecté et rejoué, 1 section, compteur 1, même `sectionId`).

**Note** : `markDailyActivity` reste volontairement hors transaction (best-effort, inchangé) — en cas de reprise après réponse perdue, la statistique « sectionsCreated » du jour peut compter +1 cosmétique. Documenté comme limite acceptée (§7).

## 4. Résultats de tous les tests

```
npm test → exit 0
├─ tests/credits.test.js            (moteur de crédits — 17 cas)            ✅
├─ tests/v10-20-audit.test.js       (harnais audit, extract-tracker…)       ✅
├─ tests/v10-21.test.js             (39 vérifications résumé instantané)    ✅
└─ tests/instant-sections-counter.test.js  (NOUVEAU — 54 vérifications)     ✅
```

La suite M1 exécute le **code de production réel** (`require('../api/progress.js')`) sur un Firestore factice **transactionnel** qui modélise : versions de documents, détection de conflit au commit (sémantique Firestore : tout document *lu* modifié par autrui → conflit), rejeu automatique, atomicité (aucun commit partiel), transformations `FieldValue`. Couverture :

1. ✅ Nouveau chapitre → `sectionsCount: 1` immédiat
2. ✅ Deuxième section même chapitre → compteur 2
3. ✅ Ajout dans un chapitre existant (chapterId imposé) → incrément exactement une fois (2→3), titre préservé
4. ✅ 4 créations successives → compteur == réel == N à chaque étape
5. ✅ Échec d'écriture injecté → erreur remontée, **aucune** section, **aucun** compteur, **aucun** chapitre orphelin
6. ✅ Reprise même `opId` → même `sectionId`, `replayed: true`, 1 section, compteur 1
7. ✅ Suppression → décrément exact (2→1) ; compteur hérité faux → jamais négatif
8. ✅ Chapitre sans champ compteur → passe à 1 (pas de NaN)
9. ✅ Chapitre au compteur incorrect hérité → +1 prévisible, écart resté détectable pour le recalcul
10. ✅ Relecture dashboard après création → matières visibles (filtre `sectionsCount>0` satisfait), `summary` cohérent, `noCache:true` accepté
11. ✅ Cohérence carte matière (2) == carte chapitre (2) == vue détaillée (2)
12. ✅ Brouillons conservés (`analysisStatus: draft`, `rawInput` mot pour mot, `ocrBilled`, profil) et comptés
13. ✅ Double-fire concurrent (même opId) → conflit détecté et rejoué, 1 section, compteur 1
14. ✅ Deux créations concurrentes distinctes même chapitre → 3 sections, compteur 3 (2 incréments sous contention), ids distincts
15. ✅ Contrats câblés (source) : `opId` stable côté client, drapeaux frais page cahier + accueil, `getDashboard(uid, body)`, invalidation cache, chapitre créé dans la transaction

**Honnêteté de preuve** : le fake modélise les sémantiques de Firestore avec fidélité (versions, contention, atomicité) mais ne remplace pas un test sur Firestore réel — l'émulateur n'était pas disponible sans nouvelle dépendance (non installée conformément au cadre). La preuve finale reste le **test live post-déploiement** (protocole §8).

`node --check` : `api/progress.js` OK ; blocs inline JS de `arv-progress.html` et `index.html` : 0 erreur (les 2 « erreurs » initiales étaient des `<script type="importmap">`, faux positifs préexistants).

## 5. Résultat du mode simulation de recalcul (données réelles, lecture seule)

Outil : `scripts/recount-sections.js` — simulation par défaut, journal sans donnée personnelle (uid tronqué + ids), pagination (lots de 300, `--limit`), portage ciblé (`--uid=`), application protégée par **double** autorisation (`--apply --yes`), refus sans `FIREBASE_ADMIN_CREDENTIALS`. **Aucun lancement automatique** : l'outil n'est pas câblé à cron/Vercel — il ne s'exécute que si un opérateur le lance.

Simulation **réelle exécutée** sur le compte d'audit (le seul utilisateur explicitement sélectionné, en lecture seule via la session authentifiée du navigateur — aucune écriture) :

```
Utilisateur : 3exJi5qq…  (compte de test dédié)
Chapitres vérifiés : 3
  chimie/Eq8VvjWHiT6x3o71z3NJ   compteur=0   réel=1   écart=+1   ← A-01 (créé par quickAddSection avant correction)
  mathematiques/D3Y54kjumQdgCm9KXDXi  compteur=1  réel=1  ✓
  mathematiques/Qia5AFTQEbsFycvePC4Y  compteur=1  réel=1  ✓
Écarts détectés : 1
```

L'écart confirme le diagnostic avec précision : seuls les chapitres créés par l'ancien `quickAddSection` sont faux ; les chapitres de l'ancien parcours (`finalizeSection`) sont corrects. **Aucune application n'a été lancée sur production** (interdiction) — l'application se fera après déploiement et validation :

```
export FIREBASE_ADMIN_CREDENTIALS='{…}'
node scripts/recount-sections.js                 # simulation globale (recommandé d'abord)
node scripts/recount-sections.js --apply --yes   # application réelle (après lecture des écarts)
```

## 6. Diff complet

Résumé du diff (`git diff main…fix/instant-sections-counter --stat`) :

```
 api/progress.js                        | 173 ++++++++++++---
 arv-progress.html                      |  49 +++-
 index.html                              |  14 +-
 package.json                           |    2 +-
 scripts/recount-sections.js            | 144 ++++++++++++
 tests/instant-sections-counter.test.js | 394 +++++++++++++++++++++++++++++++++
 6 files changed, 737 insertions(+), 39 deletions(-)
```

Le diff intégral est consultable dans le commit unique de la branche (`git show`). Les modifications sont toutes bornées à l'objectif M1 ; `finalizeSection`, `createSection`, `autoAddSection`, `completeSection`, le moteur IA, les crédits, les quotas, les règles Firestore et les variables d'environnement sont **inchangés**.

## 7. Limites restantes (transparence)

1. **Preuve fake vs réel** : l'atomicité/idempotence sont prouvées sur un harnais fidèle aux sémantiques Firestore, pas sur Firestore réel (émulateur indisponible sans nouvelle dépendance). Test live à faire après déploiement (§8).
2. **Statistique « sectionsCreated »** (dailyActivity) : possible +1 cosmétique lors d'une reprise après réponse perdue (hors transaction, inchangé). Sans impact fonctionnel.
3. **Documents `creationOps`** : quelques centaines d'octets par création, sans purge automatique (TTL Firestore nécessiterait une configuration projet — hors périmètre). Volume négligeable ; purge possible via l'outil de recalcul si besoin un jour.
4. **Cache multi-instances** : après création, la cohérence passe par l'**actualisation explicite** du client (`noCache:true`) — conforme au mandat (« ne pas supposer qu'une purge de Map locale invalide les autres instances »). Les caches des autres instances restent servis ≤ 120 s pour les navigations ordinaires sans drapeau (comportement conservé).
5. **Anciens compteurs** : la correction ne répare pas rétroactivement les compteurs déjà faux (prévisible, testé au cas 9) — c'est le rôle de l'outil de recalcul, à lancer après déploiement.

## 8. Protocole de validation live (après déploiement, pour le DT)

1. Créer une section par texte (0 crédit) → la matière apparaît **immédiatement** dans « Mes matières » et le dashboard (sans recharger plus d'une fois) ; stats « SECTIONS » correcte.
2. Recharger la page → la section est toujours là.
3. Lancer `node scripts/recount-sections.js` (simulation) → attendu : l'écart historique visible ; puis `--apply --yes` → 0 écart à la re-simulation.
4. Générer des flashcards depuis la matière nouvellement visible (1 crédit flash, avec autorisation) → les sections y sont proposées.
5. Double-fire simulé : couper le réseau juste après un clic de création, rétablir, laisser la retente → une seule section en base.

---

## RÉVISION 2 — Corrections suite à la revue du directeur technique (même branche)

La revue indépendante a relevé **deux défauts** et **un point de vigilance**. Les trois corrections sont appliquées sur `fix/instant-sections-counter` (un commit de révision, aucune fusion, aucun déploiement).

### R-1. Idempotence concurrente de `quickAddSection()` — `api/progress.js`

**Défaut confirmé** : dans la transaction, la rencontre d'un `creationOps/{opId}` déjà enregistré faisait un simple `return` ; la fonction poursuivait avec ses variables **locales** de la deuxième exécution — et pouvait retourner les identifiants d'un chapitre qu'elle avait réservé mais **jamais créé** (les deux exécutions peuvent réserver des ID de chapitre différents avant la contention).

**Correction** : la transaction capture désormais `replayedOp = opSnap.data()` ; après le commit, si `replayedOp` est présent, la fonction retourne immédiatement les **véritables** `subject`, `chapterId`, `chapterTitle`, `sectionId`, `createdChapter` (et `subjectLabel`, `classifiedLocally`, contenu) de l'opération enregistrée, avec `replayed: true`. **Aucun** incrément de compteur, **aucun** `markDailyActivity` (rien n'a été créé par la reprise — la statistique quotidienne reste exacte). L'invalidation du cache dashboard est conservée (cette instance peut servir un état antérieur). Les données enregistrées proviennent du **même commit** que la section (atomicité) → la réponse de reprise pointe nécessairement vers des documents réellement existants.

### R-2. Test 13 renforcé — `tests/instant-sections-counter.test.js`

Le test ne se contentait pas de comparer les `sectionId` (ce qui masquait le défaut : l'ID de section est déterministe même quand le `chapterId` est faux). Il vérifie désormais : mêmes identités des deux côtés (`sectionId` **+** `chapterId` **+** matière) ; exactement **une** réponse `replayed: true` ; **existence réelle** du chapitre et de la section retournés dans la base ; **un seul** document section ; **un seul** chapitre créé (aucun chapitre fantôme) ; **un seul** incrément (compteur = 1) ; `markDailyActivity` non incrémenté par la reprise (`sectionsCreated` total = 1) ; conflit détecté et rejoué.

### R-3. Suppression concurrente — `deleteSection()`

**Défaut** : l'existence de la section n'était vérifiée qu'**avant** la transaction (fenêtre TOCTOU) — deux suppressions concurrentes pouvaient toutes deux décrémenter.

**Correction** : la transaction lit **le chapitre ET la section** (lectures avant écritures) ; si la section n'existe plus, elle s'arrête **sans décrémenter** et la fonction renvoie `{ success: true, alreadyDeleted: true }` (réponse cohérente, l'état demandé est atteint — jamais d'erreur pour un état déjà obtenu). Le 404 initial est conservé pour le cas évident hors course. **Nouveau test 16** : deux suppressions concurrentes du même document → aucune erreur ; exactement une réponse `alreadyDeleted: true` ; une seule suppression effective ; **un seul** décrément (2→1) ; compteur final == nombre réel de sections ; l'autre section intacte.

### R-4. Recalcul historique sécurisé — `scripts/recount-sections.js`

**Point de vigilance confirmé** : l'application écrivait `sectionsCount = valeur mesurée pendant la SIMULATION` — si des sections étaient créées/supprimées entre le comptage et l'application, le nombre obsolète écrasait un compteur pourtant correct.

**Correction** : l'application est désormais **transactionnelle** — pour chaque chapitre en écart, la transaction relit le chapitre et **recompte les sections réelles au moment de l'écriture** (`realNow`) ; le nombre de la simulation n'est **jamais** appliqué tel quel. Trois issues possibles par chapitre : corrigé vers la valeur actuelle ; « déjà cohérent » (l'écart a été résolu entre-temps) ; corrigé avec mention explicite « l'écart avait bougé depuis la simulation ». **Condition opérationnelle** documentée dans l'outil et le test 17 : n'appliquer que dans une fenêtre calme des comptes ciblés (idéalement via `--uid` hors activité). La simulation reste le comportement par défaut ; `--apply --yes` requis.

### Bilan de la révision

```
npm test → exit 0
└─ tests/instant-sections-counter.test.js : 73 vérifications (54 → 73 : +9 test 13 renforcé,
   +7 test 16 suppression concurrente, +7 test 17 contrat outil recalcul −1 ajusté)   ✅
```

`node --check` : `api/progress.js` et `scripts/recount-sections.js` OK. Fichiers touchés par la révision : `api/progress.js`, `scripts/recount-sections.js`, `tests/instant-sections-counter.test.js`, le présent rapport. Les pages, l'IA, les crédits, les quotas et les règles restent inchangés.

### Limites restantes (révision 2)

1. La preuve reste un harnais fidèle aux sémantiques Firestore (versions, contention, atomicité), pas Firestore réel — le protocole live (§8) demeure la preuve finale. Le test 16 repose sur le même modèle de contention que le test 13 (déterministe via le séquencement des commits).
2. `alreadyDeleted: true` : champ additionnel dans la réponse de `deleteSection` (succès idempotent) — les clients existants qui ne lisent que `success` sont inchangés.
3. La lecture d'une requête (`tx.get(query)`) dans les transactions Firestore est supportée par le SDK admin mais rend l'application légèrement plus coûteuse par chapitre (relecture complète des sections d'un chapitre — volumétrie faible : quelques sections par chapitre).
4. La condition opérationnelle « fenêtre calme » reste une recommandation de procédure (la transaction rend l'écriture sûre même en dehors, mais minimise les « recomptés à la volée »).

## 9. Statut

Révision 2 **terminée et testée sur la même branche** — **non fusionnée**, **non déployée**, **aucune migration de production lancée**. En attente de la nouvelle vérification du directeur technique et de la validation du fondateur avant toute publication.
