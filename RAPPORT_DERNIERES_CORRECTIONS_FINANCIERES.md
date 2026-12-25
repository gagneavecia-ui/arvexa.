# RAPPORT_DERNIERES_CORRECTIONS_FINANCIERES.md

**Mission** — Corrections finales du moteur financier ARVEXA (priorité absolue : empêcher les doubles crédits d'achat).
**Branche** : `fix/five-issues-isolation-credits` — **base** : `5af2d097da85f5e4edef88a00fc31f473aed7fa4`
**Commit des corrections** : `879ed0c4e69a8fcfe824dee90ef863523b8099e8` (le présent rapport est poussé dans le commit suivant).
**Périmètre respecté** : aucune fusion vers `main`, aucun déploiement, aucune donnée de production touchée, aucun secret inscrit, corrections M1/M1.1 (sections instantanées) préservées, changements d'icône/SW de `main` non modifiés.

---

## 1. Défauts réellement reproduits

Chaque défaut a été **exécuté contre le code AVANT correction** (extraction `git show 5af2d097` dans un répertoire isolé `/tmp/repro`, scripts dédiés, mock Firestore hiérarchique) :

| # | Défaut | Reproduction réelle (sortie du script) |
|---|--------|-----------------------------------------|
| 1 | `consumeCredits()` convertissait une page inconnue en réserve **globale** : `page && PAGE_FIELD[page] ? PAGE_FIELD[page] : null` | `consumeCredits(db, u1, 1, 'maths')` sur l'ancien code → **accepté** et débité sur `aiCredits` (7 → 6) ✅ reproduit |
| 2 | `reserveWithDebit()` convertissait toute valeur non chaîne en défaut `'resume'` : `(opts.page && typeof opts.page === 'string') ? opts.page : 'resume'` | `reserveWithDebit(..., { cost: 1, page: 5 })` sur l'ancien code → **accepté**, poche `resume` débitée (5 → 4) ✅ reproduit |
| 3 | `addCredits()` **sans aucun mécanisme d'idempotence** : un checkout crédité puis interrompu avant l'historique/le statut était re-crédité à la reprise | Deux appels identiques sur l'ancien code → **+4 crédits au lieu de +2** ✅ reproduit |
| 4 | `finishOcrPipeline()` acceptait une **réponse de remboursement vide** (`{}`) comme un succès : `!refundRes || (refundRes.refused && !refundRes.alreadyRefunded)` ne vérifiait ni le montant ni le journal | Stub `refundCredits → {}` sur l'ancien code → statut **« refunded » posé à tort**, aucun journal refund écrit, solde intact ✅ reproduit |

Défauts confirmés par lecture du code (même mécanisme, non exécutés isolément) :
- `activateCheckoutInner()` convertissait silencieusement un `creditPage` inconnu (`'maths'`, `42`, objet) en `null` → **pack dédié vers la réserve globale** (ligne 154 de l'ancien `_activation.mjs`) ;
- `refundCredits()` : même conversion silencieuse de la page demandée (`wantField`) ;
- `compensateOcrPipeline()` : un résultat non vide (`{}`) passait le contrôle `r.refused` et confirmait « compensated » sans preuve ;
- `creer-checkout.mjs` (produits Firestore hérités) : même conversion de `product.creditPage` inconnu en `null` **avant encaissement** ;
- `PAGE_LABELS` sans `flash` → étiquette indéfinie dans l'avis Telegram des packs Flash.

## 2. Fonctions corrigées

| Fonction | Fichier | Correction |
|----------|---------|------------|
| `addCredits()` | `api/_credits.js` | Idempotence transactionnelle par `grantId` (voir §4-A) |
| `consumeCredits()` | `api/_credits.js` | Validation stricte de la page AVANT la transaction |
| `refundCredits()` | `api/_credits.js` | Validation stricte de la page AVANT la transaction |
| `activateCheckoutInner()` | `api/_activation.mjs` | Transmet `grantId = pendingRef.id` ; validation stricte de `creditPage` ; `PAGE_LABELS` + `flash` |
| `activateCheckout()` / `claimPending()` | `api/_activation.mjs` | **Inchangés** (mécanisme de réservation conservé) — le filet « retour à pending » reprend le checkout sans double crédit grâce au journal |
| `reserveWithDebit()` | `api/_ocr_pipeline.js` | Validation stricte de la page (absente → défaut `resume` documenté ; `'global'` autorisé par le contrat ; le reste refusé) |
| `finishOcrPipeline()` | `api/_ocr_pipeline.js` | Confirmation financière stricte avant l'état `refunded` |
| `compensateOcrPipeline()` | `api/_ocr_pipeline.js` | Confirmation financière stricte avant l'état `compensated` |
| `validRefundJournalAgainstProof()` (nouvelle) | `api/_ocr_pipeline.js` | Validation d'un journal refund PAR SON CONTENU contre la preuve de débit |
| handler `creer-checkout` | `api/creer-checkout.mjs` | Validation stricte de `product.creditPage` (fail-closed avant encaissement) |

## 3. Fichiers modifiés

```
api/_credits.js                                  (+95 lignes env.)
api/_activation.mjs                              (+45 / −4)
api/_ocr_pipeline.js                             (+110 / −12)
api/creer-checkout.mjs                           (+25 / −8)
tests/credits.test.js                            (sections 9, 10, 11 + mock hiérarchique)
tests/integration-security/finances.emulator.test.js  (sections D, E, F : 46 nouvelles vérifications)
RAPPORT_DERNIERES_CORRECTIONS_FINANCIERES.md     (ce rapport)
```
Aucun autre fichier touché (`package-lock.json` restauré après `npm install`, aucune dépendance ajoutée).

## 4. Explications avant/après

### A. Idempotence transactionnelle des achats (`addCredits` + `grantId`)

**Avant** : `addCredits()` modifiait le solde en transaction, **sans preuve d'attribution**. Si `activateCheckoutInner()` plantait après l'attribution (avant `purchases/{ref}` et `status:'processed'`), le filet relâchait le verrou (retour « pending ») et la reprise re-créditait intégralement (défaut 3 reproduit).

**Après** :
1. `addCredits(db, uid, { credits, validityDays, page, grantId })` — `grantId` facultatif (appelants historiques inchangés) ;
2. **Dans la transaction Firestore** : lecture du profil PUIS du journal `users/{uid}/credit_ledger/grant:<grantId>` (toutes les lectures avant toute écriture) ;
3. Journal absent → crédit + **création du journal dans la MÊME transaction** (atomique : aucun crédit sans preuve, aucune preuve sans crédit) ;
4. Journal existant → validé **par son contenu** : `type === 'grant'`, `grantId`, `uid` propriétaire, `credits`, `validityDays`, `page`, `expiryMs` entiers finis stricts. Cohérent → `{ alreadyGranted: true, credits: <solde courant>, expiryMs: <expiration journalisée> }` **sans aucune écriture** ; toute divergence → `{ refused: true, code: 'GRANT_PROOF_MISMATCH' }` + anomalie `grant_anomaly:<grantId>` (écrite en `merge:true` — la preuve existante n'est **jamais** remplacée ni écrasée) ;
5. `activateCheckoutInner()` transmet **obligatoirement** `grantId: pendingRef.id` → identifiant unique par utilisateur et par opération (une référence SasPay = une attribution) ;
6. Une reprise du même checkout : `alreadyGranted` n'est pas un refus → `purchases/{ref}` et `status:'processed'` sont finalisés **sans crédit supplémentaire** ; l'`expiryMs` journalisé garantit un historique identique au premier passage ;
7. Une nouvelle commande (autre référence) → autre `grantId` → ses propres crédits.

### B. Validation stricte des pages

**Avant** : `consumeCredits`/`refundCredits` (`page && PAGE_FIELD[page] ? ... : null`), `reserveWithDebit` (`opts.page && typeof opts.page === 'string' ? opts.page : 'resume'`) et `activateCheckoutInner` (`includes(String(pending.creditPage || '')) ? ... : null`) convertissaient silencieusement toute valeur invalide en réserve globale (défauts 1-2 reproduits).

**Après** (règle uniforme) :
- pages reconnues (`resume`/`chat`/`exam`/`flash`) → acceptées ;
- `null`/`undefined` → réserve globale **historique uniquement** (compatibilité anciens packs et remboursements réellement globaux conservée — les anciens journaux valides ne sont pas cassés) ;
- chaîne vide, page inconnue, nombre, objet, tableau → `PAGE_UNKNOWN`, **refusé avant toute transaction** : aucun solde modifié, aucun journal écrit, aucun pipeline créé ; le contrôle en tête de `consumeCredits` couvre aussi le **rejeu de `reqId`** ;
- `reserveWithDebit` : propriété **absente** → défaut documenté `'resume'` (seul cas autorisé) ; `'global'` accepté (autorisé par le contrat documenté de la fonction) ; explicitement `null` → refus ;
- `activateCheckoutInner` : `creditPage` absent/null → global historique ; valeur inconnue → `credits_grant_refused:PAGE_UNKNOWN` (verrou relâché, anomalie explicite) — jamais de conversion en `null` ;
- `creer-checkout.mjs` : même règle sur les produits Firestore hérités → 400 « Produit mal configuré » **avant** appel SasPay ; pages identiques au catalogue `CREDIT_PACKS` (serveur) et aux réserves de l'activation.

### C. Confirmations strictes des remboursements OCR

**Avant** (défaut 4 reproduit) : `finishOcrPipeline` confirmait « refunded » dès que `refundRes` était un objet non vide non-refusé — `{}`, montant absent ou incorrect, journal absent ou incohérent passaient. Idem `compensateOcrPipeline` pour « compensated ».

**Après** — accepté **uniquement** :
- **Cas 1 (nouveau remboursement)** : résultat non refusé **ET** `refunded === proofCost` (montant effectivement remboursé = coût prouvé) **ET** journal `refund:ocr:<id>` relu puis validé par `validRefundJournalAgainstProof()` (type `refund`, preuve `consume:ocr:<id>`, `amount` = coût du débit, `fromPage`/`fromGlobal` identiques à la scission du débit) ;
- **Cas 2 (déjà remboursé)** : `alreadyRefunded === true` **ET** journal existant et cohérent avec le débit initial ;
- refusés : `null`, `undefined`, `{}`, montant absent/inférieur/supérieur, résultat refusé, journal absent ou incohérent → **jamais** d'état final : anomalie journalisée + verrou `refunding` **préservé** (reprise sûre par un appel suivant) ou état `failed` **récupérable** (`markCompensationFailed`) ; seul un refus explicite et déterministe de `refundCredits` (code stable) conduit à `failed`, comme auparavant. Les états récupérables, les verrous et la reprise après panne sont intégralement préservés.

## 5. Tests réellement exécutés et résultats

| Suite | Commande | Résultat réel |
|-------|----------|---------------|
| Unitaires moteur de crédits (sections 1-11, dont 3 nouvelles) | `node tests/credits.test.js` | **Toutes passent** (24 checks + sections 9-11 : ~40 assertions) — `🎉 TOUS LES TESTS PASSENT` |
| Chaîne complète `npm test` (credits + v10-20-audit 74 checks + v10-21 + instant-sections-counter + five-issues 104 checks) | `npm test` | **exit 0** — « VALIDATION LOCALE COMPLÈTE », « SUITE v10.21 COMPLÈTE », « 74 vérification(s) passée(s), 0 échec(s) » |
| Sécurité financière — Firestore **émulateur réel** (A finances 12 + B OCR 12 + D achats 16 + E pages 18 + F confirmations OCR 13) | `npm run test:security:emulator` | **69 vérification(s) passée(s), 0 échec(s)** |
| Mission finale — émulateur réel (montant exact, compensation récupérable, validation stricte AD/CT/RF/PL) | `npm run test:finale:emulator` | **56 vérification(s) FINALE passée(s), 0 échec(s)** |
| Mission 5 corrections — émulateur réel (dont remboursements EXAM : débit initial, échec → remboursement exact, double refusé, fourni → facturé) | `npm run test:mission:emulator` | **34 vérification(s) émulateur passée(s), 0 échec(s)** |
| Intégration M1/M1.1 (sections instantanées) — émulateur réel | `npm run test:integration:firestore` | **68 vérification(s) intégration passée(s), 0 échec(s)** (M1/M1.1 préservées) |
| Routes de production — émulateur réel | `npm run test:production:emulator` | **12 vérification(s) ROUTES DE PRODUCTION passée(s), 0 échec(s)** |
| Reproductions avant/après (preuve des défauts) | `node /tmp/repro/repro.js` + `node /tmp/repro/repro4.js` sur le code `5af2d097` | **4/4 défauts reproduits** |
| Syntaxe des fichiers modifiés | `node --check` × 6 | ✅ 6/6 OK |

## 6. Commandes exactes

```bash
node --check api/_credits.js && node --check api/_ocr_pipeline.js && node --check api/_activation.mjs && node --check api/creer-checkout.mjs
node --check tests/credits.test.js && node --check tests/integration-security/finances.emulator.test.js
npm install --no-audit --no-fund          # dépendances du dépôt uniquement (aucune ajoutée)
node tests/credits.test.js
npm test
npm run test:security:emulator
npm run test:finale:emulator
npm run test:mission:emulator
npm run test:integration:firestore
npm run test:production:emulator
git show 5af2d097:api/_credits.js > /tmp/repro/_credits_old.js && node /tmp/repro/repro.js   # reproduction défauts 1-3
node /tmp/repro/repro4.js                                                                     # reproduction défaut 4
```

## 7. Résultats détaillés (extraits clés des nouvelles suites)

**D — Idempotence des achats (émulateur réel)** :
- D1 première attribution avec `grantId` → créditée (exam 5 → 8), journal `grant:ARV-D1` posé ;
- D2 même `grantId` → `alreadyGranted`, solde **inchangé** (8, jamais 11) ;
- D3 même `grantId`, montant différent → `GRANT_PROOF_MISMATCH`, solde **et** journal intacts ;
- D4 même `grantId`, page différente → refus, aucune poche touchée ;
- D5 même `grantId`, autre utilisateur → crédité dans **son** espace (jamais mélangé) ;
- D6 journal malformé → refus, preuve **jamais écrasée**, anomalie `grant_anomaly` journalisée ;
- **D7-a** attribution réelle puis **panne simulée avant historique/statut** (resume 5 → 7, checkout toujours `pending`, `purchases/{ref}` inexistant) ; **D7-b** reprise via `activateCheckout()` → crédité **une seule fois** (resume 7, jamais 9) ; **D7-c** historique (`purchases granted`) **et** statut (`processed`) finalisés ;
- D8 deux activations **simultanées** → une seule attribution (exam 7, jamais 9) ;
- D9 nouvelle commande (autre référence) → ses propres crédits (exam 7 → 8) ;
- D10 `creditPage: 'maths'` → activation refusée (`credits_grant_refused:PAGE_UNKNOWN`), solde intact, verrou relâché (`pending`).

**E — Pages strictes (émulateur réel)** : `''`, `'maths'`, `5`, `{}`, `['resume']` refusés (`PAGE_UNKNOWN`) dans `consumeCredits`/`refundCredits`/`reserveWithDebit`, soldes intacts à chaque refus ; `undefined`/`null` → réserve globale historique acceptée ; `reserveWithDebit` sans page → défaut `resume` documenté ; `'global'` → débite **seulement** la réserve globale.

**F — Confirmations OCR strictes (injection de pannes réelles par patch du module au moment de l'appel)** :
- F2 résultat `{}` → pas « refunded », verrou `refunding` préservé, anomalie ; reprise → **un seul** remboursement (+1) ;
- F3 montant inférieur (`0` au lieu de `1`) → `REFUND_AMOUNT_MISMATCH`, verrou préservé ; reprise → un seul (+1) ;
- F4 montant annoncé **sans** journal → `REFUND_PROOF_INVALID`, pas « refunded » ; reprise → remboursement réel unique (resume restauré à 5, jamais 6) ;
- F5 journal incohérent (amount 2 ≠ débit 1) → `REFUND_PROOF_INVALID`, pas « refunded » ;
- F6 résultat refusé → `failed` (déterministe), aucun crédit créé ;
- F7 compensation résultat `{}` → pas « compensated » (état `failed` **récupérable**) ; reprise → une seule restitution (+1) ;
- F8 compensation montant inférieur → refus puis reprise → une seule restitution ;
- F9 crash après remboursement avant confirmation → reprise reconnaît le journal → **aucune** double restitution ;
- F10 deux compensations simultanées → un seul remboursement (+1).

## 8. Tests non exécutés et raisons

| Test | Statut | Raison |
|------|--------|--------|
| `npm run test:integration` | **Non exécuté (bloqué par conception)** | Garde anti-production du dépôt : refuse de tourner sans `FIRESTORE_EMULATOR_HOST` (jamais contre une base réelle). Sa version émulateur `npm run test:integration:firestore` a **réussi** (68 vérifications). |
| Tests via Firebase Console / production réelle | **Non exécuté (interdit)** | Règles de mission : ne pas toucher aux données réelles des utilisateurs, ne pas déployer. |
| Test navigateur réel du flux d'achat SasPay | **Non exécuté** | Aucun navigateur ni clé SasPay dans cet environnement ; couvert par les transactions réelles sur l'émulateur (D7/D8) — aucune affirmation de test navigateur n'est faite ici. |

## 9. Preuve de non-double-attribution après interruption

Test **D7** (`npm run test:security:emulator`, émulateur Firestore réel, fonctions réelles) :
1. Utilisateur frais : `resume 5, global 3` ;
2. Checkout valide créé côté serveur : `saspayPendingCheckouts/ARV-TEST-D7-…` (`kind:'credits'`, `credits:2`, `creditPage:'resume'`, `status:'pending'`) ;
3. Attribution **réelle** par la vraie `addCredits()` avec `grantId = pendingRef.id` (exactement ce que fait `activateCheckoutInner`) : `resume 5 → 7`, journal `grant:<ref>` posé dans la même transaction ;
4. **Panne simulée** : l'exécution s'arrête net — aucun historique, aucun statut (état identique à un crash après attribution) ;
5. Reprise : le vrai `activateCheckout()` re-claim le checkout, transmet le même `grantId`, trouve le journal **cohérent** → `alreadyGranted` ;
6. Résultats vérifiés : `resume` final = **7** (jamais 9) — une seule attribution ; `purchases/{ref}.status === 'granted'` ; checkout `status === 'processed'`.

Compléments : **D8** (deux activations simultanées → une seule attribution), **D9** (une nouvelle commande reçoit ses propres crédits), **D2/D3/D6** (rejeux et preuves incohérentes/malformées → refus, preuve jamais écrasée).

## 10. Preuve de cohérence des soldes et journaux

Chaque vérification des suites ci-dessus relit les **soldes réels** (`balances(uid)`) et les **journaux réels** (`users/{uid}/credit_ledger/<doc>`) après chaque opération :
- attribution → journal `grant:<grantId>` { type, grantId, uid, credits, validityDays, page, expiryMs } identique au débit de poche effectué (D1 : exam 5 → 8 ET journal `credits:3`) ;
- aucun refus ne laisse de trace de solde ou de journal (D3/D4/D6, E *, F *) ;
- tout remboursement est lié à un journal `consume:` prouvé (somme `fromPage + fromGlobal === cost` validée) et écrit un journal `refund:` cohérent, relu et validé avant tout état final (F2-F10, O9-O13) ;
- invariants d'ensemble : **aucun crédit sans preuve, aucune preuve sans crédit, aucune preuve écrasée, aucun état final sans confirmation financière vérifiable**.

## 11. Hash du commit final

- **Commit des corrections** : `879ed0c4e69a8fcfe824dee90ef863523b8099e8` (sur `fix/five-issues-isolation-credits`, base `5af2d097da85f5e4edef88a00fc31f473aed7fa4`)
- Le présent rapport est poussé dans le **commit suivant** sur la même branche ; le SHA exact du dernier commit est fourni au propriétaire avec le lien GitHub de la branche.
- Aucune fusion vers `main`, aucun déploiement : `main` conserve intactes les corrections d'icône/Service Worker (v10.20).
