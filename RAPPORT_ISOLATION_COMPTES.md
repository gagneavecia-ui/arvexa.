# RAPPORT — CORRECTION 1 : ISOLATION COMPLÈTE DES COMPTES

> Branche de travail : `fix/five-issues-isolation-credits` (à partir de `main` = `3b545c5`).

## 1. Audit : causes découvertes

L'architecture de progression locale (`arvexa-sync.js` v1.2, **dupliquée inline dans `index.html`**) implémentait déjà une isolation par stash d'UID (v1.1), mais conservait un mécanisme v1.2 « coffre de l'appareil + confirmation unique » :

1. **La boîte de dialogue d'adoption** (`askLegacy()`) : quand un compte entrant n'a ni stash ni données cloud, le système lui **proposait** d'adopter les données locales inattendues (« Progression trouvée — sont-elles les tiennes ? Oui, garder / Non, à zéro »). Accepter transférait les données d'un autre compte dans le nouveau — **exactement le comportement interdit par la mission** (le compte B peut récupérer les données de A ; et la modale apparaît sur tout nouveau compte).
2. **Le mécanisme « historique »** visé par la mission (`arvexa_sync_legacy` + `arbitrateLegacy()`) était donc **encore actif** : à chaque nouveau compte sans cloud, la modale proposait la récupération.
3. Facteurs aggravants trouvés dans l'audit : les **caches d'affichage personnels** hors progression (`arvexa_user_data`, `arvexa_dash_cache_v1`, `arv_smart_cache_v1`, snapshots d'accueil, caches exam/flashcards) n'étaient pas couverts par `resetLive()` — un compte entrant pouvait voir des éléments d'affichage de l'ancien compte (traités à la Correction 2).
4. La copie inline de `index.html` (v10.5, « fichier supprimé, demande du propriétaire ») était **byte-identique** à `arvexa-sync.js` — toute correction doit être appliquée aux deux.

## 2. Corrections effectuées (`arvexa-sync.js` v1.2 → **v1.3**, et copie inline de `index.html` régénérée)

| Élément | Avant (v1.2) | Après (v1.3) |
| --- | --- | --- |
| `askLegacy()` (modale de proposition) | Proposait l'adoption à chaque compte sans cloud | **SUPPRIMÉE** — plus jamais de boîte de dialogue |
| `arbitrateLegacy()` (arbitrage d'adoption) | Oui → adoption + upload ; Non → coffre gardé | **SUPPRIMÉ** — plus aucun arbitrage |
| `restoreSnapshot()` (écrit les données adoptées) | Utilisé par l'adoption | **SUPPRIMÉ** |
| `syncDown()` | Court-circuitait la fusion vers l'arbitrage quand le coffre existait | Fusionne **exclusivement** le document cloud du compte authentifié (`users/{uid}/progression/course`) |
| `handleLogin()` (compte inconnu sans stash) | `legacyPending` + question après lecture cloud | Archive le live inattendu au coffre (`archiveToSlot`) **puis** `resetLive()` — **sans aucune proposition** |
| Coffre `arvexa_sync_legacy` | Était « proposé » | Reste comme **archive non destructive** (données de l'ancien compte jamais détruites — exigence mission), plus jamais lu pour adoption |
| Marqueurs `arvexa_sync_asked_*` | Écrits à chaque question | Plus jamais écrits ni lus (inertes) |
| `resetLive()` | Progression + snapshots | **Élargi** : purge aussi `arvexa_user_data`, `arvexa_dash_cache_v1`, `arvexa_dash_fresh_at`, `arv_smart_cache_v1`, caches flash/exam, `arv_user_cache_`, `arv_parcours_paint_v1` + préfixes dynamiques (qcm/mindmap/vus) — l'affichage du compte précédent ne peut pas hériter |
| `register.html` | Archive au coffre + purge (commentaire annonçant la proposition) | Comportement conservé (archive **non destructive**) + commentaire aligné v1.3 |

**Garanties conservées** : garde anti-course v1.1 (switch pendant une requête réseau → écritures annulées), stash par UID (A retrouve ses données), push arrayUnion concurrent-sûr, hors-ligne.

**✅ Revue indépendante (correctifs complémentaires)** : au-delà du sync, les écritures **asynchrones** des caches personnels sont gardées par identité (`ArvexaUserStore.sessionToken()`/`isCurrentSession()`) — dashboard accueil, listener `users/{uid}` d'arv-progress, 4 callbacks marketplace : une réponse réseau d'une session périmée est abandonnée sans toucher au cache ni à l'interface. La déconnexion délibérée retire aussi l'identité confirmée (`arvexa_sync_active_uid` purgé par `arvexa-confirm` et le repli sidebar). Détail : `RAPPORT_CORRECTIONS_REVUE_INDEPENDANTE.md`.

## 3. Résultat attendu vs obtenu

| Exigence de la mission | Statut |
| --- | --- |
| Un nouveau compte démarre indépendamment, sans dialogue | ✅ (adoption supprimée, plus de modale) |
| Aucune proposition de récupération d'ancien historique | ✅ (coffre = archive pure, plus jamais proposé) |
| Ne pas supprimer arbitrairement les données de l'ancien compte | ✅ (stash par uid conservé + coffre conserve le live inattendu) |
| Les données Firestore restent isolées par utilisateur | ✅ (chemins `users/{uid}/…` inchangés ; test émulateur : le document de B ne contient rien de A) |
| Un changement de compte invalide les anciennes données affichées | ✅ (resetLive élargi + purge Correction 2) |
| Une réponse tardive de l'ancien compte ne contamine pas le nouveau | ✅ (garde anti-course `myUid` inchangée, vérifiée par les tests) |

## 4. Tests (extraits — détail complet au §tests de RAPPORT_VALIDATION_GLOBALE.md)

- `tests/five-issues.test.js` C1 (11 vérifications) : **toutes réussies** — arbitrage/boîte de dialogue supprimés, archive non destructive, copie inline alignée, register aligné.
- Suite d'intégration émulateur (`npm run test:mission:emulator`, 16 ✅) : isolation Firestore réelle démontrée (`compte B ne contient RIEN de A`).
- Régression `npm test` : **exit 0** — le comportement M1/M1.1 (sections instantanées, compteurs) reste intact.

## 5. Limites et réserves

1. Les données du **coffre** restent sur l'appareil (archive) : aucun mécanisme de récupération n'existe plus dans l'application — une récupération éventuelle ne pourrait se faire que manuellement par l'équipe.
2. La correction porte sur la **progression** (sync) et les caches d'affichage ; le scoping complet des clés personnelles est traité dans `RAPPORT_LOCALSTORAGE.md` (Correction 2).
3. Test non exécuté : navigation réelle multi-comptes sur appareil physique (hors environnement sandbox) — couverte par les tests fonctionnels du module + les garanties du sync.
