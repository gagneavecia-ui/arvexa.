# RAPPORT — MISSION COMPLÉMENTAIRE : RÉCUPÉRATION DES CHECKOUTS BLOQUÉS EN « PROCESSING »

**Projet :** ARVEXA
**Branche :** `fix/five-issues-isolation-credits` (base : `561edad`)
**Date :** 2026-12-25
**Statut :** ✅ Corrigé, testé sur le véritable Firestore Emulator, poussé sur la branche UNIQUEMENT (aucune fusion `main`, aucun déploiement).

---

## 1. Défaut reproduit

### 1.1 Le scénario de crash qui bloquait un paiement pour toujours

Le circuit d'activation d'un paiement SasPay est le suivant (code d'avant mission, branche `561edad`) :

```
canal (webhook OU verifier-paiement POST OU rescan)
  └─ activateCheckout()                      api/_activation.mjs
       ├─ claimPending()   ← VERROU : statut passe à « processing » (claimedAt posé)
       └─ activateCheckoutInner()
            ├─ addCredits(grantId = référence)   ← crédits + journal « grant:<référence> »
            ├─ purchases/{référence}             ← historique élève
            ├─ statut → « processed »
            └─ miroirs non bloquants (criticalLog, Telegram, parrainage)
```

Deux protections rendaient tout checkout `processing` irrécupérable après un crash :

1. **`claimPending()`** (api/_activation.mjs, ancien code) :

```js
const status = String(snap.data().status || '');
if (status === 'processed' || status === 'processing') {
  return { claimed: false, reason: 'already_' + status };
}
```

→ tout checkout `processing` était refusé **sans aucune notion d'expiration** : si le serveur mourait entre la réservation et la finalisation, plus aucun canal ne pouvait jamais reprendre le checkout.

2. **`rescanPaiements()`** (api/verifier-paiement.mjs, ancien code) :

```js
.where('status', 'in', ['pending', 'creating'])   // ← « processing » absent de la recherche
...
if (fresh.exists && fresh.data().status !== 'pending') { continue; }  // ← tout non-pending ignoré
```

→ le balayage quotidien ne voyait même pas les checkouts `processing`.

**Conséquence réelle :** un crash (redémarrage de function serverless, panne Firestore, timeout Vercel) survenu après `claimPending()` mais avant `activateCheckoutInner()` laissait un client qui a PAYÉ sans produit, définitivement — l'élève avait payé, le statut restait `processing`, ni le webhook retenté par SasPay, ni le retour navigateur, ni le cron quotidien ne pouvaient finaliser.

### 1.2 Reproduction (état d'avant mission)

Le scénario est reproduit par le nouveau test émulateur `T1` dans l'état ANCIEN du code : un checkout crédité (`grant:<référence>` posé) mais non finalisé reste `processing`, et toute relance d'`activateCheckout()` est refusée (`already_processing`) sans jamais finaliser. C'est précisément ce défaut que la correction élimine (voir §4, T1 : après correction la reprise finalise l'achat avec **zéro double crédit**).

### 1.3 Deux défauts satellites découverts lors de la relecture (corrigés au passage)

- **`claimPending()` ne refusait pas `failed`** : la garde ne couvrait que `processed`/`processing`. Un checkout `failed` qui recevait un `transaction.success` tardif aurait donc été RÉCLAMÉ puis réactivé. La mission exige « ne jamais reprendre un checkout processed ou failed » → corrigé (T4/T5 le verrouillent par test).
- **Les `creating` étaient balayés puis ignorés** : la requête v9.6 incluait `creating` (« doc écrit avant l'appel SasPay, mise à jour de session possiblement ratée ») mais le contrôle frais `status !== 'pending'` les sautait avant toute vérification SasPay — le comportement contredisait son propre commentaire. Aligné : les `creating` suivent désormais le chemin prévu par la v9.6 (vérification SasPay fail-closed, puis activation par `activateCheckout()`).

---

## 2. Fichiers modifiés

| Fichier | Modifications |
|---|---|
| `api/_activation.mjs` | +94 / −2 — verrou avec expiration (lease) : constante exportée `PROCESSING_LOCK_MS` (5 min), helpers exportés `claimedAtMillis()` et `isProcessingLockValid()` (source UNIQUE partagée avec le rescan), `claimPending()` réécrite : `processed`/`failed` définitifs, `processing` refusé SEULEMENT si verrou valide, verrou expiré repris ATOMIQUEMENT dans la même transaction (`claimedAt` frais + `reclaimedAt` + `lockReclaims`). **`grantId = pendingRef.id` et l'idempotence transactionnelle de `addCredits` sont inchangés.** |
| `api/verifier-paiement.mjs` | +46 / −6 — import de `isProcessingLockValid` (même définition du verrou que `claimPending`) ; requête rescan étendue à `['pending', 'creating', 'processing']` ; revalidation fraîche avant toute activation : `pending`/`creating` éligibles, `processing` SEULEMENT si verrou expiré (sinon compté `stillProcessing` et ignoré — jamais déverrouillé prématurément), autres statuts ignorés ; les données FRAÎCHES du document servent à la suite (session, montant, uid) ; les vérifications SasPay (statut réel PAID relu serveur→serveur + montant relu du détail et comparé) sont CONSERVÉES à l'identique ; la reprise réelle reste confiée à `activateCheckout()` (aucun contournement de `claimPending()`) ; réponse JSON et message Telegram enrichis du compteur `stillProcessing`. |
| `package.json` | +1 — script `test:recovery:emulator`. |
| `tests/integration-mission/recovery.emulator.test.js` | NOUVEAU (223 lignes) — les 5 tests obligatoires sur l'émulateur réel. |
| `tests/integration-mission/run-recovery.js` | NOUVEAU (86 lignes) — orchestrateur (credentials factices en mémoire, démarrage/arrêt de l'émulateur). |
| `tests/integration-mission/firebase.recovery.json` | NOUVEAU — config émulateur dédiée (ports 8086/4405, `firebase.json` racine intact). |

**Non modifiés (et vérifiés inchangés) :** `api/_credits.js` (idempotence `grantId` intacte), `api/saspay-webhook.mjs` (bénéficie du lease sans changement), `api/creer-checkout.mjs`, `api/_ocr_pipeline.js`, tout le front, tout ce qui concerne l'icône/Service Worker de `main`.

---

## 3. Logique de récupération

### 3.1 Le verrou avec expiration (lease) — `claimPending()`

Décision dans UNE transaction Firestore (lecture du statut + écriture du verrou atomiques) :

| Statut lu | Décision |
|---|---|
| `processed` | **Refus définitif** (`already_processed`) — déjà activé, jamais repris. |
| `failed` | **Refus définitif** (`already_failed`) — paiement échoué/fermé, jamais repris. *(Avant : aurait été réclamé — défaut satellite corrigé.)* |
| `processing` + verrou VALIDE (`claimedAt` < 5 min) | **Refus** (`lock_valid`) sans AUCUNE écriture — un canal actif (webhook, vérification serveur) possède le checkout : protection anti double-activation inchangée. |
| `processing` + verrou EXPIRÉ (≥ 5 min) ou `claimedAt` absent/illisible (orphelin) | **Reprise atomique** : la transaction réécrit `claimedAt` (horodatage SERVEUR frais), pose `reclaimedAt` et incrémente `lockReclaims` (traçabilité opérationnelle) → `{ claimed: true, reclaimed: true }`. Deux canaux concurrents ne peuvent pas tous deux reprendre : la transaction perdante est rejouée par Firestore, lit le `claimedAt` FRAIS du gagnant et se retire en `lock_valid`. |
| `pending` / `creating` / autre | Réservation normale (comportement v9.6 inchangé). |

**Durée du verrou : 5 minutes (`PROCESSING_LOCK_MS = 5 * 60 * 1000`).** Une activation complète (transactions Firestore + historique + miroirs non bloquants) prend quelques secondes et les fonctions serverless Vercel sont limitées à 60 s : 5 minutes couvre très largement toute exécution légitime (**aucun déverrouillage prématuré d'un checkout actif**) tout en rendant un checkout crashé récupérable presque immédiatement après sa mort.

### 3.2 Les trois chemins de récupération d'un checkout `processing` crashé

Tous les trois aboutissent au même appel `activateCheckout()` → `claimPending()` (verrou transactionnel), sans contournement :

1. **Webhook SasPay retenté** (SasPay renvoie `transaction.success` car l'activation avait répondu 5xx) → montant du payload vérifié → reprise dès que le verrou expire.
2. **Retour navigateur** (`POST /api/verifier-paiement?ref=`) : le POST ne court-circuite que `processed`/`failed` ; il relit le statut et le montant chez SasPay (serveur→serveur) puis appelle `activateCheckout()` — refusé tant que le verrou est valide (`lock_valid`), finalisé dès expiration.
3. **Rescan quotidien** (`GET /api/verifier-paiement`, cron) : la requête inclut désormais `processing` ; seuls les verrous EXPIRÉS sont éligibles (les autres sont comptés `stillProcessing` et ignorés) ; le statut PAID et le montant sont re-relu chez SasPay, puis `activateCheckout()` tranche atomiquement.

### 3.3 Pourquoi il ne peut pas y avoir de double crédit

L'idempotence `grantId` de la mission précédente est CONSERVÉE telle quelle :

- `claimPending()` reprend le verrou MAIS ne crédite rien ;
- `activateCheckoutInner()` transmet toujours `grantId = pendingRef.id` à `addCredits()`, qui trouve le journal `credit_ledger/grant:<référence>` créé DANS LA MÊME transaction que le solde lors de l'attribution d'avant crash → `alreadyGranted` : **aucune écriture de solde**, résultat rejoué, et la finalisation (historique `purchases/{ref}` + statut `processed`) se déroule normalement ;
- si le crash est survenu AVANT l'attribution, le journal n'existe pas → attribution normale une seule fois ;
- si le journal existait mais incohérent avec la demande (impossible ici puisque `grantId` = référence du même checkout) → refus explicite `GRANT_PROOF_MISMATCH`, verrou relâché, alerte.

### 3.4 Invariants préservés

- Vérification du statut réel du paiement chez SasPay et du montant payé (≥ attendu) AVANT toute activation, sur les 3 canaux.
- Aucune reprise d'un paiement échoué (`failed`) ou déjà traité (`processed`).
- Reservation atomique anti double-activation (deux canaux simultanés : un seul obtient la main).
- `claimPending()` reste le SEUL poseur de verrou ; le rescan ne fait que déléguer.
- Tarifs, crédits, règles commerciales, interface : intouchés.

---

## 4. Tests réellement exécutés et résultats

### 4.1 Nouvelle suite obligatoire — `npm run test:recovery:emulator` (véritable Firestore Emulator, code de production réel `api/_activation.mjs` + `api/_credits.js`, credentials factices, aucune connexion sortante)

**Résultat : 29 vérifications passées, 0 échec.**

| Test | Scénario | Vérifications clés | Résultat |
|---|---|---|---|
| **T1 — Crash après attribution** | checkout créé → statut `processing` posé (comme `claimPending`) → attribution RÉELLE `addCredits(grantId = référence)` + journal `grant:<référence>` → crash simulé (ni historique ni statut) → verrou expiré (claimedAt − 6 min) → relance du mécanisme (`activateCheckout`, processedVia `rescan`) | activation réussie ; **solde augmenté UNE SEULE fois** (5 → 7, jamais 9) ; historique `purchases/{ref}` créé (`granted`, credits 2) ; checkout devenu **`processed`** avec traces de reprise (`reclaimedAt`, `lockReclaims = 1`) ; journal `grant` unique et inchangé | ✅ 8/8 |
| **T2 — Verrou encore valide** | checkout `processing` récent (claimedAt frais) → tentative d'activation | refusée avec `lock_valid` ; solde inchangé (5) ; checkout toujours `processing`, verrou intact (ni `reclaimedAt` ni `lockReclaims`) ; aucun historique ni journal | ✅ 5/5 |
| **T3 — Deux récupérations simultanées** | checkout `processing` à verrou expiré, crédités d'avant crash (journal posé) → DEUX `activateCheckout()` lancés en `Promise.all` | **une seule** obtient le verrou ; la perdante refusée explicitement sans rien modifier ; **une seule attribution** (7, jamais 9) ; un seul historique ; checkout `processed` ; journal conforme (credits 2, grantId = référence) | ✅ 6/6 |
| **T4 — Checkout déjà traité** | checkout `processed` → tentative de réactivation | refusée (`already_processed`) ; solde inchangé (5) ; aucun historique ni journal ; statut reste `processed` | ✅ 4/4 |
| **T5 — Checkout échoué** | checkout `failed` → tentative de réactivation automatique | refusée (`already_failed` — **impossible avant cette mission**, le verrou aurait été réclamé) ; solde inchangé ; statut reste `failed`, rien créé | ✅ 3/3 |
| Préambule | hub émulateur ; constante `PROCESSING_LOCK_MS = 300000` ; helper `isProcessingLockValid` (frais → valide, expiré → invalide, absent → invalide/récupérable) | | ✅ 3/3 |

### 4.2 Non-régression — toutes les suites existantes relancées sur la même version du code

| Suite (commande) | Périmètre | Résultat |
|---|---|---|
| `npm run test:recovery:emulator` (NOUVELLE) | les 5 scénarios de récupération ci-dessus | **29/29 ✅** |
| `npm run test:mission:emulator` | crédits réels (débit/scission/remboursement/idempotence), OCR (machine à états, compensation), régularité M1, isolation comptes | **34/34 ✅** |
| `npm run test:security:emulator` | sécurité financière (remboursement sur preuve de débit F1-F9, OCR O1-O13, **idempotence achats D1-D10 dont D7 reprise après panne et D8 double activation simultanée**) | **69/69 ✅** |
| `npm run test:finale:emulator` | corrections finales moteur financier (idempotence `grantId`, validation stricte des pages, confirmations de remboursement) | **56/56 ✅** |
| `npm run test:production:emulator` | routes de production réelles contre l'émulateur (achat, consommation, OCR, remboursement) | **12/12 ✅** |
| `npm run test:integration:firestore` | M1 / M1.1 (sections instantanées, dashboard) + auto-test du harnais (le harnais échoue bien sur une assertion fausse : `exit=1 attendu ✅`) | **68/68 ✅** |
| `npm test` (5 suites unitaires) | `credits.test.js` ✅ tout passe · `v10-20-audit.test.js` ✅ tout passe · `v10-21.test.js` ✅ tout passe · `instant-sections-counter.test.js` **74/74 ✅** · `five-issues.test.js` **104/104 ✅** | **0 échec** |

**Total émulateur : 268 vérifications passées, 0 échec** (+ suites unitaires complètes).

### 4.3 Vérification des soldes, journaux, statuts et historiques après CHAQUE scénario

Chaque test T1-T5 relit depuis l'émulateur, après exécution : le document `users/{uid}` (soldes `aiCreditsResume`/`aiCredits`), le journal `users/{uid}/credit_ledger/grant:<référence>` (montant, page, grantId), le document `users/{uid}/purchases/<référence>` (historique), et `saspayPendingCheckouts/<référence>` (statut, `claimedAt`, `reclaimedAt`, `lockReclaims`). Aucune incohérence constatée : à chaque scénario, solde crédité exactement une fois, journal conforme, statut final correct, historique présent si et seulement si l'activation a réussi.

---

## 5. Cas non testés et raisons

| Cas | Raison |
|---|---|
| **Rescan E2E en HTTP réel** (`GET /api/verifier-paiement` déclenchant l'appel réseau SasPay) | le rescan interroge `api.saspay.me` avec `SASPAY_API_KEY` : aucune clé réelle ni sortie réseau autorisée dans la sandbox. Chaque BRIQUE du rescan est néanmoins testée séparément : détection des `processing` à verrou expiré (helper partagé `isProcessingLockValid`, testé), reprise réelle (`activateCheckout`/`claimPending` sur émulateur, T1/T3), statuts et montant (code inchangé, relis et validé), syntaxe (`node --check`). |
| **Webhook SasPay réel** (retry 5xx après `lock_valid`) | nécessite la signature/le secret SasPay et un appel entrant réel ; le webhook n'a PAS été modifié — il appelle la même `activateCheckout()` que les tests T1-T5, et son comportement de retry (5xx) est inchangé. |
| **Crash pendant une activation d'ABONNEMENT** (`kind: 'subscription'`) | l'activation abonnement est UN SEUL batch atomique Firestore (profil + historique + statut `processed` en une écriture) : un crash mid-batch ne peut laisser AUCUN état à moitié activé, et la reprise après expiration du verrou rejoue le batch — le mécanisme de verrou partagé est le même que celui testé (T1-T5, `kind: 'credits'`). |
| **Réponse navigateur `lock_valid` du POST** (message affiché à l'utilisateur pendant qu'un autre canal active) | le POST nécessite Firebase admin réel + SasPay ; la brique `claimPending` qui renvoie `lock_valid` est testée (T2) et l'UI n'a pas le droit d'être modifiée par cette mission. |
| **Décalage d'horloge entre instances Vercel** | `claimedAt` est un horodatage SERVEUR Firestore (horloge Google, homogène entre toutes les instances et le rescan) ; non reproductible localement. |
| **> 50 checkouts récupérables en un passage** (`RESCAN_MAX = 50`) | borne de requêtage préexistante, inchangée par la mission ; les non-traités sont repris au passage suivant (cron quotidien) — non testé, comportement identique à celui déjà en production pour les `pending`. |

---

## 6. Restrictions — respect vérifié

- ✅ Tarifs, crédits et règles commerciales : AUCUNE modification (grilles et montants intacts).
- ✅ Interface : AUCUNE modification.
- ✅ Idempotence `grantId` : PRÉSERVÉE (aucune ligne de `api/_credits.js` ni du bloc `grantId = pendingRef.id` changée ; T1 prouve la non-double-attribution après reprise).
- ✅ Icône et Service Worker de `main` : intouchés.
- ✅ Aucune fusion dans `main`, aucun déploiement : le travail est poussé sur `fix/five-issues-isolation-credits` uniquement.
- ✅ Aucune donnée financière réelle : tests exécutés exclusivement sur le Firestore Emulator avec des credentials FACTICES générés en mémoire (garde anti-production : la suite refuse de tourner sans `FIRESTORE_EMULATOR_HOST`).
- ✅ Aucun secret dans ce rapport ni dans le code poussé.

## 7. Livraison

- **Branche :** `fix/five-issues-isolation-credits` — push uniquement, sans merge, sans déploiement.
- **Critère de réussite de la mission :** un paiement peut être finalisé après un véritable crash serveur — **sans double attribution** (T1/T3), **sans perte de commande** (T1 : historique + statut finalisés), **sans déverrouillage prématuré d'un checkout actif** (T2). Objectif atteint et prouvé sur l'émulateur réel.
