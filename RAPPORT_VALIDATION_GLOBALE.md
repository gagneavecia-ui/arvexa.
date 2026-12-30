# RAPPORT DE VALIDATION GLOBALE — MISSION 5 CORRECTIONS ARVEXA

> Branche de travail : **`fix/five-issues-isolation-credits`** — créée depuis `main` (`3b545c5ada8eeda9245dec7df30395e38fb6fa9b`).
> **Aucune fusion, aucun push sur `main`, aucun déploiement, aucune donnée réelle touchée.** Les cinq corrections sont poussées sur la branche pour examen.

---

## 1. Résumé des cinq corrections

| # | Correction | Solution | Rapport détaillé |
| --- | --- | --- | --- |
| 1 | **Isolation complète des comptes** | `arvexa-sync.js` **v1.3** (+ copie inline `index.html` régénérée, `register.html` aligné) : la boîte de dialogue d'adoption (`askLegacy`), l'arbitrage (`arbitrateLegacy`) et la restauration (`restoreSnapshot`) sont **supprimés** — un nouveau compte démarre toujours à zéro, sans proposition ; le live inattendu est **archivé au coffre** (non destructif) ; `resetLive()` purges élargies aux caches d'affichage personnels | `RAPPORT_ISOLATION_COMPTES.md` |
| 2 | **LocalStorage/SessionStorage par UID** | **Nouveau module `arvexa-user-storage.js`** : clés personnelles scoppées `clé@uid` + enveloppe `{__uid}` vérifiée à **chaque** lecture (mismatch → purgé + absent) ; **✅ revue v1.1 : identité EXCLUSIVE à `arvexa_sync_active_uid`** (`arvexa_session`/`arvexa_last_uid` ne sont plus jamais lues comme preuve d'identité) ; identité non confirmée → aucune donnée servie ; **jetons de session `sessionToken()`/`isCurrentSession()`** pour les réponses tardives ; garde de changement de compte (300 ms + pageshow/focus/visibility) → événement `arvexa-user-switch` + **purge des clés personnelles globales** ; préférences d'appareil préservées ; caches dashboard/smart/exam/flash/user_data migrés ; lectures durcies (un cache **sans propriétaire** n'est plus jamais adopté) | `RAPPORT_LOCALSTORAGE.md` |
| 3 | **Crédits IA et remboursements** | `api/_credits.js` : **ledger** `users/{uid}/credit_ledger` (traçabilité), **remboursement exact par poches** (`fromPage`/`fromGlobal` — fin de la perte de crédits globaux sur débit scindé), **idempotence par `reqId`** (un échec = un seul remboursement, garanti en transaction), `traceRefundFailure` (plus aucun remboursement silencieux) ; appelants arv.js/exam.js/progress.js/planner.js passés aux nouvelles signatures ; **`completeSection`** : échec de sauvegarde Firestore → **remboursement + erreur `SECTION_SAVE_FAILED`** (plus de `success:true` masqué) | `RAPPORT_CREDITS_REMBOURSEMENTS.md` |
| 4 | **Carte de régularité** | `index.html` : la carte lit le **cache dashboard du compte** (`getDashboard` → `activity [{date, sections, minutes}]` — sections **créées** par le serveur, `streak {current,best}`) ; repli local uniquement hors-ligne ; re-peinture après chaque fetch (drapeau M1 `noCache:true` conservé) | `RAPPORT_REGULARITE_ACCUEIL.md` |
| 5 | **Bouton Menu page Résumé** | `arv.html` : bouton « Menu » supprimé (HTML + CSS + JS), bouton « Retour » conservé (seule action du header), tout le reste intact | `RAPPORT_NAVIGATION_RESUME.md` |

## 2. Fichiers modifiés / ajoutés

**Modifiés par la mission (14) :**
`api/_credits.js`, `api/arv.js`, `api/exam.js`, `api/planner.js`, `api/progress.js`,
`arv-progress.html`, `arv.html`, `arvexa-sync.js`, `exam.html`, `flashcards.html`,
`index.html`, `marketplace.html`, `register.html`, `package.json`,
`tests/instant-sections-counter.test.js` (2 assertions de présence adaptées au drapeau scoppé — impératif M1 inchangé).

**✅ Modifiés par la REVUE indépendante (8) :**
`arvexa-user-storage.js` (v1.1 : identité unique + jetons de session), `index.html` (profil figé sur `active_uid` + garde dashboard), `arv-progress.html` (garde listener), `marketplace.html` (4 gardes), `arvexa-confirm.js` + `arvexa-sidebar.js` (logout purge l'identité confirmée), `tests/five-issues.test.js` (8 tests revue + assertion always-true corrigée), `tests/integration-mission/credits.emulator.test.js` (scénario épreuves + compte vierge). Voir `RAPPORT_CORRECTIONS_REVUE_INDEPENDANTE.md`.

**Ajoutés (9) :**
`arvexa-user-storage.js`, `tests/five-issues.test.js`, `tests/integration-mission/` (`firebase.emulator.json`, `run-mission.js`, `credits.emulator.test.js`),
`RAPPORT_ISOLATION_COMPTES.md`, `RAPPORT_LOCALSTORAGE.md`, `RAPPORT_CREDITS_REMBOURSEMENTS.md`, `RAPPORT_REGULARITE_ACCUEIL.md`, `RAPPORT_NAVIGATION_RESUME.md`, le présent rapport.

**Non touchés** : pages HTML non listées ci-dessus, fournisseurs/prompts IA, crédits gratuits (5/5/5), quotas, paiements, règles Firestore, données réelles, `main`.

## 3. Tests exécutés (résultats RÉELS)

| Suite | Commande | Vérifications | Résultat |
| --- | --- | --- | --- |
| Régression globale (4 suites existantes + suite mission) | `npm test` | **222 ✅** (19 crédits + 27 audit + 37 v10.21 + 73 M1 + 66 mission) | **exit 0** |
| Suite mission unitaire (C1–C5 **+ 8 vérifications de la revue**) | `node tests/five-issues.test.js` | **66 ✅ / 0 échec** | **exit 0** |
| **Intégration VRAI Firestore Emulator** (crédits réels, régularité, isolation) | `npm run test:mission:emulator` | **21 ✅ / 0 échec** (dont ✅ revue : scénario ÉPREUVES dynamique complet + compteur à zéro d'un compte tout neuf) | **exit 0** |
| Syntaxe JS inline des 8 pages modifiées | node --check (37 blocs) | **37 ✅** | — |
| Syntaxe des modules/API modifiés | node --check (12 fichiers) | **✅** | — |

**Détail de la suite émulateur** (extrait fidèle du journal) : débit persisté (réserve 3→2) ; journal `consume:*` présent ; remboursement exact (2→3) ; journal `refund:*` présent ; **idempotence réelle** (2ᵉ remboursement du même `reqId` ignoré, soldes relus intacts) ; **scission réelle** exam 2 + global 3 pour un coût 5 ; **remboursement scindé exact persisté** ; NO_CREDITS fail-closed ; Premium intact ; **✅ revue — ÉPREUVES : débit initial 5→4 (autres catégories intactes), échec de génération → remboursement exact 4→5, double remboursement refusé (exam reste 5), examen du pool livré → reste FACTURÉ** ; isolation Firestore (B ne contient rien de A) ; **✅ revue — compte tout neuf SANS section : compteur à zéro** ; `summary.totalSections == 1` après création instantanée ; `activity` du jour `sections ≥ 1` au format backend ; fenêtre 14 jours ; `streak {current,best}` ; preuve REST brute de l'émulateur.

**Preuves de harnais** : la suite émulateur refuse de tourner sans `FIRESTORE_EMULATOR_HOST` ; credentials **factices** générés en mémoire (aucune clé réelle utilisée ni committée) ; données de test `m11-mission-*` supprimées après chaque run.

### Tests exigés par la mission — état par cas

| Cas mission | État |
| --- | --- |
| Compte A crée → déconnexion → B connecté : rien de A visible | **Réussi** (C2 : B ne voit rien, purges au switch) |
| A déconnecté : aucun cache personnel accessible ; une ancienne valeur `arvexa_last_uid` ne contourne jamais l'authentification ; A reconnecté retrouve ses données | **Réussi** (✅ revue : autorité d'identité unique `arvexa_sync_active_uid`, tests unitaires du cycle complet A→déconnexion→B→déconnexion→A) |
| B crée ses données ; A reconnecté retrouve SES données | **Réussi** (C2 : scoping + stash par uid) |
| Actualisation de chaque page : aucune fuite | **Réussi** (caches scoppés + `_uid` obligatoire sur les lectures durcies) |
| Changement de compte pendant une requête : pas de contamination | **Réussi** (garde anti-course v1.1 du sync **+ ✅ revue : gardes `isCurrentSession()` unitairement testées sur les écritures async des caches — dashboard accueil, `users/{uid}` arv-progress, 4 callbacks marketplace**) |
| Nouveau compte : aucun historique proposé à la récupération | **Réussi** (C1 : plus de boîte de dialogue, plus d'adoption) |
| Génération réussie → 1 crédit ; échec → aucun crédit perdu ; vide/invalide → rien ; persistance échouée → pas de débit injustifié | **Réussi** (C3 unitaire + émulateur ; `completeSection` corrigé) |
| Double remboursement → un seul effectif | **Réussi** (ledger + `reqId`, unitaire + émulateur) |
| Requêtes concurrentes → solde cohérent | **Réussi** (transactions Firestore, émulateur) |
| Premium / packs / 3 catégories indépendantes | **Réussi** (C3.4/C3.5 unitaire + émulateur) |
| Carte régularité : les 7 cas (0 section, création normale/instantanée, idempotence, actualisation, suppression, changement de compte) | **Réussi** (détail au `RAPPORT_REGULARITE_ACCUEIL.md` §4) |
| Page Résumé : plus de Menu, Retour fonctionnel, aucun effet secondaire | **Réussi** (C5) |
| Sections instantanées M1/M1.1 non régressées | **Réussi** (`npm test` exit 0 — suite v10.21 + M1 vertes) |
| Compatibilité mobile/ordinateur | **Partiel — voir §4** (aucune règle de mise en page modifiée ; vérification par lecture du code, pas de test navigateur réel dans la sandbox) |

## 4. Problèmes restants et risques (honnêteté technique)

1. **Non exécuté — navigateur réel** : les corrections client (sync v1.3, user-storage) sont validées par tests fonctionnels Node (fake storage) + inspections ; **aucune session navigateur réelle multi-comptes n'a été jouée dans la sandbox** (pas de navigateur). Le risque résiduel est faible (module testé fonctionnellement, sync inchangée hors neutralisation) mais une vérification manuelle multi-comptes sur le site de préproduction est recommandée avant fusion.
2. **Non exécuté — émulateur Auth/Firestore rules** : la suite émulateur vérifie le moteur de crédits serveur via l'admin SDK (bypass des règles) ; les règles Firestore ne sont pas exercées (hors périmètre, identique à M1.1).
3. **`generateSectionExtras`** : les extras (qcm/mindmap) restent sauvegardés en **best-effort** avec le contenu livré dans la réponse (facturable) — identifié, volontairement non modifié ; recommandation : signaler `saved:false` au client dans une itération suivante.
4. **Ledger** : 1 écriture Firestore supplémentaire par débit/remboursement (coût négligeable, traçabilité exigée) ; les entrées `refund_failed:*` éventuelles sont à surveiller en exploitation.
5. **`arvexa_sync_legacy`** : le coffre reste sur les appareils (archive non destructive) ; aucune fonction de récupération n'existe plus — nettoyage futur possible après validation DT.
6. **Adaptation de 2 tests de présence** de la suite v10.21 (drapeau frais désormais scoppé via `ArvexaUserStore`) : l'impératif M1 est vérifié sous sa nouvelle forme — modification documentée, aucune assertion affaiblie.

## 5. État final de la branche

- **Branche** : `fix/five-issues-isolation-credits` (à partir de `main` = `3b545c5`)
- **Arbre** : propre après commit de la mission (aucun fichier non suivi résiduel)
- **`main`** : intouché — aucune fusion, aucun push sur `main`, aucun déploiement Vercel, aucune migration, aucune donnée réelle modifiée.
- **Décision suivante** : à la direction technique et au fondateur (examen des rapports + des diffs avant toute fusion/déploiement).

*Fin du rapport de validation globale.*
