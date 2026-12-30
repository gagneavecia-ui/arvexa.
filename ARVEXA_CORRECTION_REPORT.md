# ARVEXA — RAPPORT D'AUDIT ET DE CORRECTION (MISSION 6)

> Dépôt : `gagneavecia-ui/arvexa.` · Branche de travail : `fix/five-issues-isolation-credits`
> Base de départ : commit mission 5 + revue indépendante (`db284dc`).
> Périmètre : les 9 corrections de l'audit (C1–C9). Aucune fusion vers `main`, aucun déploiement, aucune donnée de production touchée, aucune règle tarifaire modifiée.

## 1. Résumé des problèmes trouvés (vérifiés dans le code actuel)

| # | Problème | Vérification dans le code réel |
| --- | --- | --- |
| C1 | Les caches personnels pouvaient être servis au démarrage d'une page via l'UID persisté (`arvexa_sync_active_uid`) avant toute confirmation Firebase ; `onStale()`/portes instantanées peignaient des données avant confirmation | Confirmé : `uid()` du module lisait le LocalStorage dès le chargement |
| C2 | `flashcards-deck.html` (lecture) lisait les clés GLOBALES `arvexa_flash_library_v1`/`arvexa_flash_deck_v1` ; la génération écrivait le dernier paquet en global | Confirmé (grep localStorage direct sur les 2 pages) |
| C3 | La facturation OCR dépendait du navigateur : `pipelineOcrBilled` (chemin mort mais présent) et surtout `source` client → `ocrBilled` → remboursements sans preuve (un texte tapé déclarait « photos » et gagnait un crédit) | Confirmé (progress.js L4283, L4396, L5252) |
| C4 | Un PDF de N pages = N appels `kit=1` = N débits (reqId unique par appel) | Confirmé (arv.js kit L764 : reqId horodaté par appel) |
| C5 | `consumeCredits()` n'était pas idempotent au débit (seul le remboursement l'était) | Confirmé (aucune lecture du journal consume dans la transaction) |
| C6 | La mission 5 avait supprimé le bouton Menu d'**arv.html** (ARV Assistant) au lieu de la page **Résumé** (arv-progress.html) qui gardait son burger | Confirmé (git show 3b545c5:arv.html ; burger `menuToggle` présent dans arv-progress.html) |
| C7 | La cascade texte d'**arv.js** n'avait AUCUNE échéance globale (3 fournisseurs × 25 s pour maxDuration 60) → la fonction pouvait être tuée avant le remboursement. exam.js (52 s/90) et progress.js (56 s/90) en avaient déjà une | Confirmé (callProvider timeout fixe 25 s) |
| C8 | La validation des flashcards (8-12 cartes, champs) était uniquement CLIENT — le serveur renvoyait 200 + texte brut, potentiellement inutilisable, déjà facturé | Confirmé (reply brut renvoyé sans contrôle) |
| C9 | Les tests vérifiaient le MOTEUR (`_credits.js`) directement, pas les ROUTES de production | Confirmé (aucun test de handler réel) |

## 2. Liste des fichiers modifiés

**Modules/API (7)** : `arvexa-user-storage.js` (v1.2 : barrière d'auth), `api/_ocr_pipeline.js` (NOUVEAU : gestion serveur des pipelines OCR), `api/_ai_deadline.js` (NOUVEAU : échéance globale IA), `api/arv.js` (kit pipeline + ocr-state + validation flashcards + deadline), `api/progress.js` (compensations à pipeline vérifié), `auth-guard.js` (confirmation Firebase), `arvexa-sync.js` (confirmUid/revoke).

**Pages (5)** : `index.html` (re-peinture à la confirmation + identité du profil figé), `arv-progress.html` (burger Menu supprimé, Retour conservé + pipelineId OCR client), `arv.html` (bouton Menu restauré à l'identique), `flashcards.html` (deck scoppé + confirmation), `flashcards-deck.html` (lecture scoppée uniquement + mini-bloc auth + re-boot).

**Tests (5)** : `tests/five-issues.test.js` (18 nouvelles vérifications C1/C2/C5/C7/C8 + C5 corrigé vers arv-progress.html), `tests/integration-mission/credits.emulator.test.js` (13 checks pipelines OCR + scénario EXAM), `tests/integration-production/` (NOUVEAU : orchestrateur + routes.emulator.test.js + config émulateur dédiée), `tests/v10-20-audit.test.js` + `tests/v10-21.test.js` + `tests/instant-sections-counter.test.js` (3 assertions alignées au nouveau contrat OCR sécurisé — aucun affaiblissement : elles vérifient désormais l'absence d'USAGE des drapeaux client et l'exigence d'un pipeline vérifié).

## 3. Description de chaque correction (références précises)

### C1 — Isolation stricte : barrière d'authentification au démarrage
- `arvexa-user-storage.js` v1.2 : `confirmedId` en mémoire (NULL à chaque chargement) ; `uid()` → `confirmedId` ; `confirmUid(id)`/`revoke()` n'acceptent QUE des événements Firebase Auth réels ; émission `arvexa-auth-confirmed`/`arvexa-auth-revoked` ; `onStorageEvent` sur `storage` (`arvexa_sync_active_uid`/`arvexa_session`) : une identité contredite par un autre onglet est révoquée immédiatement (déconnexion dans un onglet pendant que l'autre est ouvert).
- Branchement : `arvexa-sync.js` handleLogin→`confirmUid(uid)`/handleLogout→`revoke()` ; `auth-guard.js` `finish(user)`→`confirmUid(user.uid)` (avant `onUser`) et départ sans utilisateur→`revoke()` ; changement de compte confirmé → re-confirmation ; `flashcards.html` (auth inline) ; `flashcards-deck.html` (mini-bloc auth module + `__arvexaDeckBoot` rejoué à la confirmation).
- `index.html` : les portes instantanées ne servent RIEN avant confirmation (`uid()` → null) et la peinture est REJOUÉE à l'événement (`__arvexaApplyInstant` + nouveau `__arvexaPaintInstantProfile`). Pages publiques (auth-choice/login) non affectées. Hors-ligne : Firebase Auth confirme localement l'utilisateur persisté (`onAuthStateChanged` émet même sans réseau) → les caches restent servis hors ligne UNE fois l'identité confirmée.

### C2 — Flash Cards par UID (génération ET lecture)
- `flashcards.html` : dernier paquet écrit via `ArvexaUserStore.set('arvexa_flash_deck_v1', …)` (espace `clé@uid`).
- `flashcards-deck.html` : charge `arvexa-user-storage.js` ; lecture UNIQUEMENT via `ArvexaUserStore.get` (bibliothèque scoppée + dernier paquet scoppé, identité confirmée exigée) ; les anciennes clés GLOBALES ne sont plus jamais lues (neutralisées). **Migration** : aucune migration automatique possible (le propriétaire d'une bibliothèque globale n'est pas prouvable) → rien n'est détruit, la clé globale devient inerte. Un paquet d'un autre compte est introuvable.

### C3 — Gestion serveur des pipelines OCR (`api/_ocr_pipeline.js`)
- Chaque pipeline : identifiant unique validé (`^[A-Za-z0-9_-]{8,80}$`), UID propriétaire (jeton Firebase), réservation serveur, statut `reserved → processing → completed | refunded | abandoned`, facturation vérifiable (journal `credit_ledger/consume:ocr:{id}`), compensation idempotente (`ocr-comp:{id}`).
- Transitions SERVEUR : `reserveOcrPipeline` (create + uid match + pipeline fermé refusé), `markOcrPipeline` (partsDone/partsFailed tracés serveur), `finishOcrPipeline` (le signal client `ocr-state outcome` n'est honoré que contre l'état RÉEL : refund uniquement si AUCUN lot servi), `compensateOcrPipeline` (uid + status completed + jamais compensée, poches restaurées depuis le journal).
- `progress.js` : les compensations exigent un pipeline VÉRIFIÉ ; `pipelineOcrBilled` et la dérivation `source → ocrBilled` sont SUPPRIMÉS (aucun usage client restant) ; `ocrPipelineId` vérifié est stocké en section.
- `arv.js` kit : route sans coût `task:'ocr-state'` ; réservation au 1ᵉʳ lot ; débit idempotent `reqId:'ocr:{pipelineId}'`.

### C4 — UNE facturation par pipeline (PDF multipages)
- Les N lots partagent `pipelineId` (client : `acBeginOcrPipeline` sessionStorage, survit à l'actualisation) et le même reqId idempotent → UN débit. Échec d'un lot : tracé serveur, remboursement décidé à la fin du pipeline (aucun lot servi → refunded). Réutilisation d'un identifiant terminé/remboursé → refus (409) ; répétition de requête → `alreadyConsumed` sans nouveau débit.

### C5 — `consumeCredits()` idempotent
- La transaction lit d'abord `credit_ledger/consume:{reqId}` : existe → replay (`alreadyConsumed:true`, poches d'origine, solde actuel) SANS décrément ; journal + décréments dans la MÊME transaction (concurrence sérialisée par Firestore). Un reqId différent débite normalement — aucun parcours existant bloqué.

### C6 — Bouton Menu sur la VRAIE page Résumé
- `arv-progress.html` : burger `#menuToggle` + CSS `.menu-toggle` supprimés, bouton Retour conservé. `arv.html` : bouton Menu restauré À L'IDENTIQUE (HTML + CSS + écouteur `openSidebar` déjà présent). `tests/five-issues.test.js` C5 : vérifie le VRAI fichier et échoue si le Menu réapparaît sur arv-progress.html.

### C7 — Échéances globales IA (`api/_ai_deadline.js`)
- Module pur (temps injecté) : `totalMs` 50 s < maxDuration 60 d'arv.js, `reserveMs` 8 s toujours réservé (Firestore + remboursements + réponse), `perCallMaxMs` 25 s, `minUsableMs` : aucun fournisseur démarré si le temps ne suffit plus. Branché sur `callProvider` + `generateWithFallback` + retry flash + objectif (cascade conservée). exam.js/progress.js gardent leurs budgets existants (vérifiés non régressés).

### C8 — Validation flashcards côté serveur
- `parseFlashCardsReply` (exposé pour la testabilité, production inchangée) : contrat 8-12 cartes, question/réponse non vides ; refus → 1 tentative de correction (rappel de format, aucun re-débit) puis `FLASH_INVALID` → remboursement journalisé + réponse 502 claire (jamais un `success:true` masquant un échec). Validation cliente conservée en second rideau.

### C9 — Tests au niveau des routes de production
- `tests/integration-production/` : handlers RÉELS appelés sur le VRAI émulateur Firestore ; seuls `fetch` (fournisseurs IA) et `admin.auth().verifyIdToken` (jetons `TESTTOKEN:<uid>`) sont mockés de façon contrôlée — aucun code de production remplacé.

## 4. Choix techniques expliqués

1. **Confirmation en mémoire (v1.2)** : seule une confirmation par événement Firebase du chargement courant est une preuve ; le LocalStorage est un cache, pas un juge. Le sync/l'auth-guard confirmant AVANT de peindre, l'UX reste quasi identique (utilisateur persisté : confirmation locale même hors ligne).
2. **Compensation par pipeline vérifié** : fail-closed — sans preuve serveur (doc `ocr_pipelines` au nom de l'utilisateur, statut completed), pas de remboursement. Les anciens clients en cache perdront la compensation jusqu'à propagation du SW.
3. **Décision de remboursement côté serveur** : le signal client `ocr-state` n'est qu'un signal — l'état réel (lots servis constatés à chaque appel) conditionne tout ; un menteur ne gagne ni ne perd de crédit.
4. **Idempotence par journal** : un document `credit_ledger/consume:{reqId}` unique écrit dans la même transaction que les décréments = idempotence atomique sans nouvelle collection.
5. **Migration flashcards refusée** : impossible de prouver le propriétaire d'une clé globale → préservation sans adoption (aucune donnée détruite).
6. **Restauration du menu d'arv.html** : la correction C5 de la mission 5 visait la mauvaise page ; le code d'origine (openSidebar) était intact → restauration à l'identique, design inchangé.

## 5. Tests exécutés

| Suite | Commande | Résultat réel |
| --- | --- | --- |
| Régression complète (5 suites : 19 crédits + 27 audit v10.20 + 37 v10.21 + 73 M1 + 102 mission) | `npm test` | **exit 0 — 258 ✅** |
| Firestore Emulator mission (crédits réels + 13 checks pipelines OCR + scénario épreuves + compte vierge + régularité + isolation) | `npm run test:mission:emulator` | **exit 0 — 33 ✅ / 0 échec** |
| ROUTES DE PRODUCTION réelles (arv flash succès/échec, pipeline OCR branché, quickAddSection anti-menteur, exam échec→remboursement / succès→crédit conservé) | `npm run test:production:emulator` | **exit 0 — 12 ✅ / 0 échec** |
| Syntaxe JS inline des pages (index, arv, arv-progress, flashcards, flashcards-deck…) et modules/API | `node --check` par bloc/fichier | **0 échec** |
| Tests de crédit/OCR multipages/isolation/flashcards : couverts par les suites ci-dessus (fake Firestore transactionnel + émulateur réel + routes réelles) | — | **exécutés, verts** |

## 6. Résultats réels des tests (extraits)

- Emulateur mission : « OCR : lots 2 et 3 du MÊME pipeline → AUCUN nouveau débit (alreadyConsumed) ✅ », « OCR : double compensation IMPOSSIBLE ✅ », « OCR : un autre compte ne peut ni réserver, ni terminer, ni compenser le pipeline d'autrui (UID_MISMATCH) ✅ », « EXAM double remboursement refusé ✅ », « abandon SANS lot servi → remboursement SERVEUR ✅ », « abandon APRÈS un lot servi → pas de remboursement ✅ ».
- Routes production : « flash 1 seule carte → 502 FLASH_INVALID + crédit REMBOURSÉ ✅ », « source « photos » SANS pipeline → ocrBilled reste FAUX ✅ », « exam livré → 200 et le crédit RESTE débité ✅ ».
- Mission : « C1 : au démarrage, l'identité commence NON confirmée — un ancien UID en LocalStorage ne prouve RIEN ✅ », « storage event inter-onglets → révocation immédiate ✅ ».

## 7. Tests non exécutés et raisons

- **Test navigateur réel** (2 onglets ouverts, scénarios visuels de connexion/changement de compte) : pas de navigateur disponible dans l'environnement — la barrière C1 est vérifiée par tests fonctionnels Node (stockage factice, événements injectés) + inspections statiques + le flux Firebase des pages (auth-guard/sync) n'a pas été joué sur navigateur. **Recommandé en préproduction avant fusion.**
- **Parcours OCR kit sur ROUTE réelle** (handler du kit lit le body en STREAM d'un vrai socket Vercel, non reproductible avec des request factices) : le pipeline est testé AU NIVEAU MODULE sur l'émulateur (13 checks, même code `_credits`/`ocr_pipelines`) et le branchement kit est vérifié statiquement (3 anchors).
- **Règles Firestore sur émulateur** : hors périmètre, inchangées.

## 8. Risques résiduels

1. Pipeline OCR abandonné BRUTALEMENT (fermeture de page) sans signal de fin : le débit reste « processing » sans service tant qu'aucune reprise avec le même pipelineId — l'actualisation reprend le pipeline (idempotent) ; un nettoyage TTL serait un raffinement futur.
2. Anciens clients en cache (SW) : sans `pipelineId` vérifiable, pas de compensation OCR (fail-closed) — jusqu'à propagation du SW bumpé.
3. La peinture pré-confirmation sur index.html est repoussée de ~200-800 ms (temps de confirmation Firebase locale) : écran de splash légèrement plus long, aucune régression fonctionnelle constatée aux tests.
4. Le handler kit n'a pas pu être exécuté via un request factice (streaming) — couvert au niveau module + statique (voir §7).

## 9. Problèmes non corrigés

- `generateSectionExtras` reste best-effort pour les extras (décision déjà documentée — le contenu est livré).
- L'archive locale `arvexa_sync_legacy` est préservée (jamais servie, jamais détruite) — inchangée.
- Aucune rotation/clé de santé sur `ocr_pipelines` (collection à purge périodique recommandée côté ops).

## 10. État de la compatibilité avec `main`

- `main` a divergé d'**un seul commit** (`078e041` — NOUVEAU LOGO) touchant EXCLUSIVEMENT : `icon.png`, `notif-icon.png`, `service-worker.js`.
- Notre branche ne modifie AUCUN de ces trois fichiers → **aucun conflit de contenu prévu** ; seule la version du cache SW (v10.20 côté main) sera à rebumper si les pages sont modifiées après fusion (nous ne touchons pas le SW).
- **Stratégie de réconciliation proposée (aucune fusion automatique, aucune action exécutée)** : 1) merger `origin/main` dans `fix/five-issues-isolation-credits` (merge sans conflit attendu, fichiers disjoints) ; 2) relancer `npm test` + les 2 suites émulateur après le merge ; 3) faire valider, puis fusionner vers `main` via PR avec revue humaine. **En attente d'autorisation.**

## 11. Procédure de vérification manuelle (préproduction)

1. Compte A connecté (données présentes) → déconnexion → connexion compte B : B ne voit RIEN de A ; actualisation pendant le changement ; fermer/rouvrir le navigateur ; reconnexion de A → ses données sont là.
2. Deux onglets : déconnexion dans l'onglet 1 → l'onglet 2 perd l'accès personnel immédiatement (sans refresh).
3. Flash Cards : génération paquet (A) → B ne voit ni le dernier paquet ni la bibliothèque de A ; lecture depuis « Mes paquets » ; suppression.
4. OCR : photo (1 débit), PDF 1/2/3 pages (1 seul débit quel que soit le nombre de lots), échec réseau pendant le 2ᵉ lot → vérifier `credit_ledger` : 1 `consume:ocr:…` et, si abandon sans lot servi, 1 remboursement.
5. OCR piégé : POST `/api/progress` avec `source:'photos'` mais SANS `pipelineId` → la section est créée mais `ocrBilled:false` (aucune compensation).
6. Flash Cards : réponse IA invalide simulée (ou coupe réseau en cours) → 502 `FLASH_INVALID` et le crédit flash est restitué (Marketplace).
7. Page Résumé : plus de bouton Menu, le Retour fonctionne (mobile + desktop). ARV Assistant : le Menu rouvre la sidebar des conversations, le Retour fonctionne.
8. Changer le compte pendant un chargement lent : aucune donnée de l'ancien compte ne s'affiche même transitoirement.

## 12. Conclusion

Les neuf corrections sont implémentées, testées (258 ✅ unitaires + 33 ✅ émulateur mission + 12 ✅ routes de production réelles, tous exit 0) et poussées sur `fix/five-issues-isolation-credits`. La branche est **prête pour une revue indépendante** ; elle n'est PAS prête pour une mise en production sans : la validation navigateur réelle (§7), l'autorisation de réconciliation avec `main` (§10) et la validation humaine finale. ARVEXA n'est pas « sécurisé à 100 % » : les risques résiduels listés en §8 restent à maîtriser.
