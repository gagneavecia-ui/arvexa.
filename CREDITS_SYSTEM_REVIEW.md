# CREDITS_SYSTEM_REVIEW.md
## Mission « fix/credits-refund-allocation » — FIABILISATION DE LA CONSOMMATION ET DE LA RESTITUTION DES CRÉDITS

- **Dépôt** : `gagneavecia-ui/arvexa.` (le point final fait partie du nom)
- **Branche de travail** : `fix/credits-refund-allocation` (créée depuis le dernier état vérifié de `fix/audit-stabilisation` = commit `41a2c7e` « v10.17 »)
- **Branche sonore** : non touchée (`feat/arvexa-silent-luxury-sounds` est un chantier INDÉPENDANT)
- **main** : intouché · **Vercel** : aucun déploiement · **règles commerciales** : inchangées
- Fichiers du chantier : `api/_credits.js`, `api/arv.js`, `api/exam.js`, `api/planner.js`, `api/progress.js`, `tests/credits-refund-allocation.test.mjs` (nouveau), `CREDITS_SYSTEM_REVIEW.md` (ce fichier)

---

## 1. Diagnostic précis du défaut

La mission décrivait une **hypothèse** de défaut. Elle a été **vérifiée sur le code réel puis démontrée par exécution** avant toute modification :

**Scénario de la mission (reproduit à l'identique, sortie réelle avant correction)** :

```
── SCÉNARIO 1 (mission) : débit réparti 3+2 puis refundCredits(5, "resume") SANS reçu
   état initial      : page(aiCreditsResume)=3  global(aiCredits)=4
   consumeCredits(5) : allowed=true mode=page restants page=0 global=2
   après débit       : page=0  global=2
   après remboursement : page=5  global=2
   VERDICT : ❌ DÉFAUT — attendu page=3 global=4

── SCÉNARIO 2 (coût réel COSTS.resume=1) : page vide → débit global, refund vers PAGE
   état initial      : page(aiCreditsResume)=0  global(aiCredits)=4
   consumeCredits(1) : allowed=true mode=credits (débit venu du global)
   après débit       : page=0  global=3
   après remboursement : page=1  global=3
   VERDICT : ❌ DÉFAUT — le crédit a migré de la poche global vers la poche page
```

Deux manifestations du MÊME défaut racine :

1. **Débit réparti mal restitué** (scénario 1) : coût > solde de page → `consumeCredits` fractionne (page d'abord, puis réserve globale héritée `aiCredits`), mais `refundCredits(amount, page)` déversait le **total** dans la poche de page. Le **total** était bon, les **soldes individuels** faux (page 5 / global 2 au lieu de 3 / 4) → les consommations suivantes partaient d'un état faussé (l'élève « perdait » sa réserve historique au profit de la poche de page).
2. **Migration de poche** (scénario 2 — atteignable avec les coûts actuels, `resume`/`chat`/`exam`/`flash` = 1) : poche de page **vide** → le crédit vient **tout entier du global** ; le remboursement le posait dans la **poche de page** → au fil des échecs, la réserve historique se vidait au profit des poches de page.

## 2. Cause technique confirmée

- `consumeCredits()` (api/_credits.js) calcule la répartition réelle (`fromPage`/`fromGlobal`) et la retourne (`remainingPage`/`remainingGlobal`), mais **ne la persiste nulle part** : cette information mourrait à la fin de la requête.
- `refundCredits(db, uid, amount, page)` ne disposait d'aucune provenance : sa signature (`amount`, `page`) ne pouvait que poser `amount` dans la poche `page` — mathématiquement incapable de restaurer une répartition.
- Constat annexé (chemins relevés pendant l'audit, §6 de la mission) : tous les remboursements existants sont des remboursements **intégraux après échec** (planner, flash, chat, résumés, épreuves ×2 chemins). Aucun remboursement partiel n'était utilisé ; le kit OCR (`/api/arv?kit=1`) ne rembourse pas en cas d'échec (comportement préexistant, hors périmètre — voir §8).

## 3. Architecture de la correction — le reçu de consommation

**Principe : la provenance de chaque unité débitée est figée au moment du débit, jamais reconstruite à partir des soldes actuels.**

1. **`consumeCredits()` écrit un reçu** `users/{uid}/creditReceipts/{id}` **DANS LA MÊME TRANSACTION** que le débit (soit les deux, soit rien) :
   ```json
   {
     "cost": 5, "page": "resume", "pageField": "aiCreditsResume",
     "allocationPage": 3, "allocationGlobal": 2,
     "status": "consumed", "refundedPage": 0, "refundedGlobal": 0,
     "createdAt": "<Date>"
   }
   ```
   Chemins **premium** et **NO_CREDITS** : aucun reçu (rien débité → rien à rembourser).
2. **`refundCredits(db, uid, amount, page, { receipt })`** (nouveau 5ᵉ paramètre optionnel) exploite le reçu :
   - chaque montant retourne dans **SA poche d'origine** (`allocationPage` → poche page, `allocationGlobal` → `aiCredits`) ;
   - **idempotent** : reçu `status === 'refunded'` → no-op (retour `{refunded:false, idempotent:true}`) — un second appel, même **parallèle**, ne crédite plus rien (transaction Firestore : une seule gagne) ;
   - **plafonné** : jamais plus que le reste dû (`.min(amount, remainTotal)`) — réclamer 99 sur un coût 5 ne crédite rien de plus ;
   - **partiels exacts** : un remboursement partiel suit l'ordre de la consommation (page d'abord, puis global), le reçu suit l'état (`partially_refunded` → `refunded`) ;
   - le tout en **une seule transaction** qui écrit soldes + état du reçu ensemble (pas d'état intermédiaire exploitable).
3. **Compatibilité** : `refundCredits()` **sans** reçu conserve le comportement historique exact (une seule poche) — les anciens intégrateurs et données antérieures ne cassent pas. Reçu **introuvable en base** (purge) : repli historique **une seule poche**, signalé (`receiptMissing:true`) — jamais de répartition approximative reconstruite.
4. **Tous les appelants internes ont été migrés** vers le reçu (voir §4) : le parcours historique ne sert plus qu'aux intégrateurs externes éventuels.
5. Aucune règle commerciale modifiée : `COSTS` (`chat:1, exam:1, correct:0, planner:5, resume:1, flash:1`), quotas, expiration, avantages Premium — **inchangés** (testé).

## 4. Liste des fichiers modifiés / migrés

| Fichier | Changement |
|---|---|
| `api/_credits.js` | Reçu de consommation écrit dans la transaction de débit ; `refundCredits(..., { receipt })` (provenance exacte, idempotence, plafond, partiels) ; chemin historique sans reçu conservé ; en-tête documenté (v10.18) |
| `api/planner.js` | Reçu capturé (`creditResult.receipt`) et passé au remboursement après échec IA (fallback local) |
| `api/arv.js` | Flash : `reservation.flashReceipt` → remboursement reçu-guidé. Chat : `reservation.creditReceipt` → remboursement reçu-guidé. |
| `api/progress.js` | Résumés : `creditReceipt` porté par les entitlements jusqu'à `releaseSectionEntitlements` → remboursement reçu-guidé |
| `api/exam.js` | Épreuves : `reservation.creditReceipt` → les DEUX sites de remboursement (succès tardif après le 503 / échec de génération) reçus-guidés |
| `tests/credits-refund-allocation.test.mjs` | **Nouveau** — 13 tests couvrant les 10 tests exigés + invariants |

Volume : `5 fichiers modifiés, 240 insertions(+), 22 suppressions(-)` + 1 fichier de tests nouveau.

## 5. Diff complet

```diff
 api/_credits.js | 209 ++++++++++++++++++++++++++++++++++++++++++++++++++++----
 api/arv.js      |  20 ++++--
 api/exam.js     |  13 +++-
 api/planner.js  |   9 ++-
 api/progress.js |  11 ++-
 5 files changed, 240 insertions(+), 22 deletions(-)
```

Diff intégral disponible sur le commit de la branche (`git show <commit>`). Résumé des hunks clés :

- **`_credits.js — consumeCredits`** (chemin réparti et chemin global) : ajout de `transaction.set(userRef.collection('creditReceipts').doc(receiptId), { cost, page, pageField, allocationPage: fromPage, allocationGlobal: fromGlobal, status: 'consumed', refundedPage: 0, refundedGlobal: 0, createdAt })` **dans la même transaction** que `transaction.update(userRef, update)` ; retour enrichi de `receipt: { id, cost, page, pageField, allocationPage, allocationGlobal }`.
- **`_credits.js — refundCredits`** : nouvelle signature `(db, uid, amount, page, opts = {})` :
  - `opts.receipt.id` → transaction unique : lecture du reçu ; `status==='refunded'` → `{refunded:false, idempotent:true}` ; sinon `cap = min(n, remainP+remainG)`, `backP = min(remainP, cap)`, `backG = min(remainG, cap-backP)` ; écriture des soldes **et** du reçu (`refundedPage/refundedGlobal/status/refundedAt`) ensemble ;
  - reçu introuvable → repli historique une poche (`receiptMissing:true`) ;
  - sans `opts.receipt` → code historique inchangé (retour enrichi `{refunded:true, legacy:true}`).
- **`arv.js`** : `flashReceipt: flashResult.receipt || null` sur la réservation flash ; `creditReceipt: creditResult.receipt || null` sur la réservation chat ; les deux `refundCredits(...)` du `catch` passent `{ receipt: reservation.xxxReceipt }`.
- **`exam.js`** : `reservation.creditReceipt = creditResult.receipt || null` à la consommation ; les deux sites (succès tardif 503 + `refundExamCredit`) passent `{ receipt: reservation.creditReceipt || null }`.
- **`progress.js`** : l'objet entitlements gagne `creditReceipt` ; `releaseSectionEntitlements` passe `{ receipt: quota.creditReceipt || null }`.
- **`planner.js`** : `let creditReceipt = null` capté à la consommation ; remboursement du fallback local : `{ receipt: creditReceipt }`.

## 6. Nouveaux tests (13 — `tests/credits-refund-allocation.test.mjs`)

| # | Test exigé par la mission | Implémentation |
|---|---|---|
| 1 | Consommation dans un seul pool | Test 1 — poche page débitée, globale intacte, reçu persisté fidèle |
| 2 | Remboursement dans un seul pool | Test 2 — solde initial restauré à l'identique, reçu soldé |
| 3 | Consommation répartie entre deux pools | Test 3 — page 3 / global 4, coût 5 → débit 3+2 vérifié **par poche** |
| 4 | Remboursement de la consommation répartie | Test 4 — 3 → page, 2 → global, `[aiCreditsResume, aiCredits] == [3, 4]` |
| 5 | Remboursement en double | Test 5 — second appel `idempotent:true`, aucune unité ajoutée ; réclamer 99 ne dépasse pas le débit |
| 6 | Consommation insuffisante | Test 6 — `NO_CREDITS`, aucun débit partiel en base, **aucun reçu créé** |
| 7 | Plusieurs consommations indépendantes | Test 7 — deux répartitions (3+2 puis 0+2) ; chaque remboursement suit SON reçu ; l'état initial revient |
| 8 | Remboursement partiel | Test 8 — partiel 4/5 (page +3, global +1, `partially_refunded`), partiel 1/1 (global +1, `refunded`), puis no-op |
| 9 | Concurrence | Test 9 — 2 remboursements parallèles du même reçu → une seule restitution, poches exactes ; + rappel 2 débits parallèles |
| 10 | API arv.js (parcours réel) | Test 10 + 10 bis — **handler réel** `api/arv.js` (firebase-admin factice, zéro réseau) : tâche flash avec poche flash=1 → restitution en poche flash ; poche flash **vide** + globale 3 → le crédit **reste au global** (aucune migration) ; tâche chat pareil |
| + | Invariants | Premium/NO_CREDITS → aucun reçu ; retour premium inchangé (`deepEqual`) ; grille des coûts inchangée |
| + | Compatibilité | `refundCredits` sans reçu = comportement historique (`legacy:true`) |

Les tests examinent **les soldes de chaque pool**, jamais le seul total (exigence §8 de la mission).

## 7. Résultats RÉELS des tests exécutés

Commandes (réellement exécutées dans le dépôt, sur la branche) :

```
npm run check     → exit 0 (node --check sur progress/_credits/exam/arv/verifier-paiement/_activation/saspay-webhook)
npm test          → node --test tests/*.test.mjs
```

Sorties réelles :

```
ℹ tests 97
ℹ pass 97
ℹ fail 0
ℹ cancelled 0
```

- Suite complète : **97/97 ✔** (84 préexistants — dont les 15 tests de cohérence crédits v10.17 qui continuent de passer sans modification — + 13 nouveaux).
- Nouvelle seule : `node --test tests/credits-refund-allocation.test.mjs` → **13/13 ✔**.
- Démonstration avant/après (script d'audit hors dépôt, `scripts/demo-credits-defect.mjs` sur le code de la branche) : scénarios SANS reçu = 2 défauts (comportement historique documenté) ; scénarios AVEC reçu = 3/3 corrects (répartition 3/4 restaurée, aucun transfert de poche, double remboursement no-op).

## 8. Compatibilité avec les anciens appels

- **Anciens appels sans reçu** (aucun dans le dépôt après migration, mais l'API reste publique) : comportement historique conservé à l'identique — le crédit part dans la poche de la page fournie, ou dans la réserve globale si `page` est absent. Testé (« Compatibilité »).
- **Données existantes** : aucun document `creditReceipts` n'existe avant ce déploiement → aucune migration nécessaire ; les consommations déjà remboursées n'ont pas de reçu et ne sont pas concernées. Les nouveaux reçus ne portent que les nouveaux débits.
- **Reçu perdu** (purge manuelle ou doc supprimé) : repli historique **une seule poche**, jamais de répartition approximative reconstruite à partir des soldes — conforme à l'exigence « Ne fais pas de remboursement approximatif » ; signalé dans le retour (`receiptMissing:true`).
- **Firestore réel** : `transaction.set` sur une sous-collection dans `runTransaction` est supporté nativement (une seule transaction = cohérence soldes + reçu). Le double incendie idempotence (drapeau en mémoire `reservation.creditMode/flashMode` **+** état du reçu persisté) protège à la fois contre les doubles appels intra-requête (reprise réseau) et inter-requêtes (retry, crash entre débit et remboursement).
- **Chemins identifiés mais non modifiés** (comportements métier préexistants, hors périmètre de la mission qui interdit de transformer la correction en refonte) :
  - le **kit OCR** (`/api/arv?kit=1`) ne rembourse pas son crédit en cas d'échec IA (aucun remboursement n'existait) — signalé au fondateur si une harmonisation est souhaitée ;
  - `addCredits` (rechargement SasPay) : inchangé — n'est pas une restitution.

## 9. Analyse des risques de régression

| Risque | Analyse | Parade |
|---|---|---|
| Changement de comportement pour les parcours existants | Aucun parcours ne change de politique : mêmes déclencheurs de remboursement, mêmes montants (coûts inchangés) ; seule la **poche destinataire** devient exacte | 84 tests préexistants passent sans modification |
| Premium déjà actif | Aucun reçu, aucun débit — retour `deepEqual` identique (testé) | Test « Invariants » |
| Transaction Firestore plus lourde (1 doc de reçu en +) | Écriture supplémentaire minuscule dans la MÊME transaction (pas de latence réseau ajoutée : un seul aller-retour) ; coût Firestore marginal (1 write par consommation IA) | — |
| Reçus accumulés dans `users/{uid}/creditReceipts` | 1 doc par consommation IA remboursable ; volumétrie très inférieure aux sous-collections existantes (messages, corrections) ; aucune lecture en hot path | Aucune purge ajoutée (hors périmètre) |
| Concurrence (2 remboursements du même reçu) | Sémantique transactionnelle Firestore : un gagne, l'autre lit `refunded` → no-op | Test 9 |
| Un appelant oublierait le reçu | Le chemin sans reçu reste fonctionnel (historique) — dégradation contrôlée, pas de crash, pas de crédit perdu (le total est toujours restitué, seule la poche peut être approximative) | Tous les appelants internes migrés (grep vérifié) |
| Double remboursement cross-requête | Drapeaux mémoire (existant) + état persisté du reçu (nouveau) | Tests 5 et 9 |

## 10. Validation finale

- La répartition des crédits est conservée (démonstration + tests).
- Les remboursements sont idempotents (tests 5, 8, 9 — y compris parallèles).
- Les transactions sont cohérentes (reçu écrit dans la transaction du débit ; soldes + état du reçu dans la transaction du remboursement).
- Les tests couvrent les 10 scénarios critiques exigés, par poche individuelle.
- Les anciens parcours restent compatibles (tests dédiés + 84 tests préexistants inchangés).
- Tarifs, quotas, coûts, quotas gratuits, Premium, parcours utilisateur : STRICTEMENT inchangés (`COSTS` testé en `deepEqual`).

Le fondateur conserve le pouvoir de décision final ; la revue indépendante (ChatGPT) dispose de ce fichier, du diff du commit et des sorties de tests réelles.
