# RAPPORT_AUDIT_GLOBAL_FINANCIER.md — ARVEXA SCHOOL



> Dépôt : `gagneavecia-ui/arvexa.` · Branche : `fix/five-issues-isolation-credits` · Commit des corrections (code + tests) : **`d1709b332a35db40f61c4f6d328837f9add4483b`** — hash du commit final (rapport inclus) rappelé dans la synthèse de fin de mission

> Mission : audit et sécurisation COMPLÈTE du moteur financier (crédits, journaux, pipeline OCR), après les deux missions précédentes (montant exact, machine à états OCR, validation des preuves). Relecture intégrale du code AVANT modifications ; corrections minimales ; signatures publiques inchangées.



---



## 1. DÉFAUTS RÉELLEMENT CONSTATÉS (après relecture du code de la branche)



| # | Fonction (fichier) | Défaut constaté | Gravité |

| --- | --- | --- | --- |

| 1 | `consumeCredits` (`api/_credits.js`) | **Aucune validation du coût** : un coût NÉGATIF **augmentait le solde** (`fromPage = min(pageCredits, -3) = -3` → poche re-créditée) et écrivait un journal `cost` négatif ; coût décimal débité partiellement ; coût non fini → `NO_CREDITS` incohérent ; aucun plafond. | Critique |

| 2 | `consumeCredits` | **Rejeu `reqId` par simple EXISTENCE** : le journal existait → `alreadyConsumed: true` sans valider type/coût/page/poches → un identifiant réutilisé pour une demande DIFFÉRENTE était accepté, un journal malformé passait pour une preuve. | Critique |

| 3 | `addCredits` (`api/_credits.js`) | **Conversions silencieuses** : `credits` invalide (négatif, nul, `'abc'`) → **1 crédit ajouté** (`Math.max(1, ...)`) ; `validityDays` invalide → 30 jours par défaut ; page inconnue → traitée silencieusement comme réserve globale. | Critique |

| 4 | `refundCredits` | Montant et nombres du journal **tronqués silencieusement** (`Math.floor(Number(...))`) : décimal 2.5 → 2 accepté ; un doc `refund` altéré en décimal passait la cohérence ; `alreadyRefunded` retourné **AVANT** les validations de la demande → une nouvelle demande incorrecte (montant/poche) était « acceptée ». | Majeur |

| 5 | `reserveWithDebit` (`api/_ocr_pipeline.js`) | Coût converti silencieusement (`Math.max(1, floor(...))` : négatif → 1, décimal → tronqué) ; **page inconnue traitée comme réserve globale** ; `alreadyBilled` sans validité stricte ni page → un journal existant non conforme aurait pu être **écrasé** par un second débit (premier débit sans preuve) ; lien `billedReqId` non vérifié. | Critique |

| 6 | `finishOcrPipeline` | `proofOk` avec troncatures silencieuses (décimal accepté) ; preuve RELUE avant remboursement incomplète (pas de somme/poches) ; confirmation `refunded` possible si le résultat du remboursement était absent (gardes `refundRes &&`). | Majeur |

| 7 | `compensateOcrPipeline` | `debitValid` minimal (type + `cost > 0` après `floor`) : décimal/négatif acceptés, ni somme ni poches ni page ; cohérence du journal `refund` calculée sur des valeurs **tronquées** (1.5 → 1 passait pour cohérent) ; confirmation possible si résultat absent. | Majeur |

| 8 | `activateCheckoutInner` (`api/_activation.mjs`, appelant) | Clamp silencieux `Math.max(1, ...)` **AVANT** l'appel à `addCredits` + aucun traitement d'un éventuel refus → une donnée produit invalide devenait **1 crédit + statut « granted »**. | Critique (chaîne de paiement) |



**Fonctions annexes examinées SANS modification (saines — §G de la mission) :** `traceRefundFailure` (écrit uniquement un trace `refund_failed:*`, n'accorde rien), `logOcrAnomaly` (`ocr-anomaly:*`), `markCompensationFailed`, `markOcrPipeline` (compteurs de lots, non financiers), `readCreditsBalance`/`isPremiumUser` (lectures pures). Aucune donnée malformée ne peut y devenir une preuve financière : les preuves (`consume:*`, `refund:*`) ne sont écrites que par `consumeCredits`/`reserveWithDebit`/`refundCredits` et désormais toutes revalidées par leur CONTENU à la lecture.



---



## 2. FICHIERS ET FONCTIONS MODIFIÉS



| Fichier | Fonctions | Nature |

| --- | --- | --- |

| `api/_credits.js` | `consumeCredits`, `addCredits`, `refundCredits` + constantes `MAX_COST`/`MAX_CREDITS_ADD`/`MAX_VALIDITY_DAYS` + helper `isStrictNonNegInt` | Validations strictes à l'entrée et sur toutes les preuves ; réordonnancement des contrôles |

| `api/_ocr_pipeline.js` | `reserveWithDebit`, `finishOcrPipeline`, `compensateOcrPipeline` + helpers `isStrictNonNegInt`/`validDebitJournal` | Preuve de débit strictement validée partout ; coût/page stricts ; refus d'écrasement de journal ; confirmations durcies |

| `api/_activation.mjs` | `activateCheckoutInner` (appelant addCredits) | Correction minimale DOCUMENTÉE : passage des valeurs brutes au validateur strict + traitement explicite du refus (verrou relâché, jamais de « granted ») |

| `tests/integration-security/finale.emulator.test.js` | Section D (CT1-CT11, AD1-AD7, RF4/RF6/RF8/RF9, PL1-PL4) | 26 nouvelles vérifications émulateur, soldes avant/après chaque refus |



**Appelants vérifiés (aucun changement nécessaire sauf `_activation.mjs`) :**



- `api/arv.js` : `consumeCredits` ×2 (`COSTS.chat`/`COSTS.flash`, pages `chat`/`flash`), fallback kit (`COSTS.chat`/`COSTS.resume`, pages valides), `reserveWithDebit`/`finishOcrPipeline`/`markOcrPipeline` (coût `COSTS.chat`/`COSTS.resume`, page `chat`/`resume`), `refundCredits` ×2 (montants exacts) + `traceRefundFailure`. Gestion d'erreurs : `!reserved.ok` → 409/429, exceptions → 503 — **compatible avec les nouveaux codes** (`COST_INVALID`, `PAGE_UNKNOWN`, `DEBIT_PROOF_MISMATCH`, `DEBIT_LINK_MISMATCH` passent par la branche 409 existante).

- `api/exam.js` : `consumeCredits` (`COSTS.exam`, `exam`) + `refundCredits` (`COSTS.exam`) — exacts, compatibles.

- `api/planner.js` : `consumeCredits` (`COSTS.planner`, page `null` → réserve globale héritée) + `refundCredits` (`COSTS.planner`, `null`) — exacts, compatibles.

- `api/progress.js` : `consumeCredits` (`COSTS.resume`, `resume`) + `refundCredits` ×2 + `compensateOcrPipeline` ×2 — exacts, compatibles.

- `api/_activation.mjs` : corrigé (voir §3-C).

- Les refus de remboursement (`refused`) ne déplacent JAMAIS d'argent : les appelants actuels qui ne journalisent que les exceptions restent financièrement sûrs (documenté, non modifié).



---



## 3. CORRECTIONS : PROBLÈME INITIAL → CORRECTION → RÉSULTAT



### A. `consumeCredits()`



- **Problème** : aucun contrôle du coût ; rejeu par existence.

- **Correction** : ① validation STRICTE à l'entrée, AVANT toute lecture/écriture — `isStrictNonNegInt(cost) && cost > 0 && cost <= MAX_COST`, sinon `{ allowed:false, code:'COST_INVALID' }` (nul, négatif, décimal, non numérique, non fini) ; ② le rejeu `reqId` valide désormais le CONTENU du journal contre la demande : type `consume`, coût identique, page identique, poches entières finies ≥ 0, somme ÉGALE au coût, cohérence page↔poches (global → `fromPage` 0) — incohérence ou identifiant réutilisé → `{ allowed:false, code:'CONSUME_PROOF_INVALID' }` sans aucune écriture ; rejeu VALIDE → résultat d'origine rejoué, solde jamais modifié.

- **Résultat** : CT1-CT11 ✅ — un coût négatif ne peut plus augmenter un solde ; une réutilisation d'identifiant est refusée.



### B. `addCredits()`



- **Problème** : toute donnée invalide devenait 1 crédit + 30 jours ; page inconnue → global.

- **Correction** : `credits` entier fini > 0 ≤ `MAX_CREDITS_ADD` sinon `CREDITS_INVALID` ; `validityDays` entier fini > 0 ≤ `MAX_VALIDITY_DAYS` sinon `VALIDITY_INVALID` ; `page` fournie doit appartenir à `PAGES` sinon `PAGE_UNKNOWN` (undefined/null/'' → global hérité : compatibilité anciens packs conservée). Refus = `{ refused:true, code }` — AUCUN crédit, AUCUNE date modifiée. Chemin de crédit valide et cumul d'expiration INCHANGÉS.

- **Résultat** : AD1-AD7 ✅ — achat valide + cumul vérifiés ; aucune conversion silencieuse.



### C. `refundCredits()` + appelant `_activation.mjs`



- **Problème** : troncatures silencieuses (montant, `cd.*`, `rd.*`) ; `alreadyRefunded` avant les validations de la demande ; `_activation.mjs` clampait puis ignorait les refus.

- **Correction** : montant strict (`AMOUNT_REQUIRED` si absent/nul ; `AMOUNT_INVALID` si négatif/décimal/non numérique/non fini) ; `cd.cost`/`cd.fromPage`/`cd.fromGlobal` entiers finis stricts sinon `INVALID_PROOF`/`INCONSISTENT_PROOF` (+ cohérence page↔poches : page global/inconnue → `fromPage` 0) ; `rd.amount`/`rd.fromPage`/`rd.fromGlobal` entiers finis stricts sinon `REFUND_PROOF_AMOUNT`/`REFUND_PROOF_POCKETS` ; **ordre réordonné** : preuve → poche (`WRONG_POCKET`) → montant exact (`AMOUNT_BELOW/EXCEEDS_DEBIT`) → validation du doc refund (cohérent → `alreadyRefunded`) → profil → écritures. `_activation.mjs` : valeurs BRUTES transmises à `addCredits` + refus explicite → `throw` (le filet `activateCheckout` relâche le verrou : paiement laissé `pending`, JAMAIS de crédit ni de « granted » sur donnée invalide).

- **Résultat** : RF4/RF6/RF8/RF9 ✅ + V1-V8 et A1-A6 inchangés ✅ — un remboursement déjà effectué ne fait plus accepter une demande incorrecte ; les décimaux sont refusés partout.



### D. `reserveWithDebit()`



- **Problème** : coût converti silencieusement ; page inconnue → réserve globale ; journal existant non vérifié strictement (risque d'écrasement) ; lien non vérifié.

- **Correction** : coût strict (`COST_INVALID`) ; page ∈ `PAGES` ∪ `'global'` sinon `PAGE_UNKNOWN` (défaut `'resume'` inchangé) ; lien `billedReqId` présent-et-différent → `DEBIT_LINK_MISMATCH` (absent = pipeline ancien → compatible) ; `alreadyBilled = validDebitJournal(cd) && cd.cost === cost && cd.page === page` ; si un journal EXISTE sans être conforme à la demande → `DEBIT_PROOF_MISMATCH` — **un journal financier n'est jamais écrasé**. Atomisme réservation+débit+journal+pipeline conservé (une seule transaction).

- **Résultat** : PL1-PL4 ✅ — aucun pipeline financé sans preuve ; aucun second débit sur un journal incohérent.



### E. `finishOcrPipeline()`



- **Problème** : preuve tronquée silencieusement ; relecture incomplète ; confirmation possible sans résultat.

- **Correction** : `proofOk = validDebitJournal(cd)` (strict, avant le verrou `refunding`) ; preuve RELUE strictement avant remboursement ; `if (!refundRes || (refundRes.refused && !refundRes.alreadyRefunded))` → `failed` + anomalie — **`refunded` n'est jamais confirmé sans remboursement prouvé** ; reprise `refunding` et règle « lots servis » inchangées.

- **Résultat** : suites O (26 ✅ sécurité) + PL3/PL4 ✅.



### F. `compensateOcrPipeline()`



- **Problème** : `debitValid` minimal ; cohérence sur valeurs tronquées.

- **Correction** : `debitValid = validDebitJournal(cd)` (entiers finis, somme exacte, page cohérente) ; cohérence du journal `refund` avec sentinelle `-1` sur `cd.*` malformés + `isStrictNonNegInt(rd.*)` — décimal/négatif/manquant → `COMPENSATION_PROOF_INVALID` + anomalie ; `dec.cost = cd.cost` strict ; `dec.page` défaut `'global'` aligné sur le validateur ; `if (!r)` → `COMPENSATION_REFUND_ERROR` + état `failed` — jamais de confirmation sans résultat.

- **Résultat** : V2/V6/V6b/V7/V8 + K1-K9 inchangés ✅.



---



## 4. TESTS RÉELLEMENT EXÉCUTÉS (commandes exactes et résultats)



```bash

node --check api/_credits.js api/_ocr_pipeline.js api/_activation.mjs tests/integration-security/finale.emulator.test.js   # ✅ syntaxes OK

npm run test:finale:emulator      # exit 0 — 56 ✅ / 0 échec  (30 précédentes + 26 nouvelles CT/AD/RF/PL)

npm run test:security:emulator    # exit 0 — 26 ✅ / 0 échec

npm run test:mission:emulator     # exit 0 — 34 ✅ / 0 échec

npm run test:production:emulator  # exit 0 — 12 ✅ / 0 échec

npm test                          # exit 0 — 316 ✅ / 0 échec (74+27+37+74+104)

```



Toutes sur le VRAI Firestore Emulator (ports dédiés) pour les suites émulateur ; chaque scénario vérifie les SOLDES AVANT/APRÈS, l'absence de crédit indu et la cohérence des journaux/états.



### Couverture de la liste obligatoire de la mission



| Exigence | Vérification(s) |

| --- | --- |

| **Consommation** : coût valide / nul / négatif / décimal / non numérique / non fini | CT1 / CT2 / CT3 / CT4 / CT5 / CT6 |

| même `reqId` même demande / coût différent / page différente | CT7 / CT8 / CT9 |

| journal consume malformé / poches ≠ coût | CT10 / CT11 (scénarios d'altération = l'objet du test) |

| **Ajout** : achat valide / négatifs / nuls / décimaux / durée invalide / page inconnue / cumul expiration | AD1 / AD2 / AD3 / AD4 / AD5 / AD6 / AD7 |

| **Remboursement** : valide / double / preuve absente | A3 / V1 / A5 (finale) |

| mauvaise preuve / montant différent / montant décimal / poche invalide | RF4 / A1+A2 / RF6 / A6 |

| journal refund malformé | RF8 (+ V3/V4/V5 preuves altérées) |

| mauvaise demande après remboursement déjà effectué | RF9 |

| interruption et reprise / appels concurrents | K4+K5+V8 / A4+V7+K2+F7 |

| **Pipeline** : page inconnue / coût invalide / débit atomique valide | PL1 / PL2 / PL3 |

| journal incohérent / absence de preuve / mauvais propriétaire | PL4 / K6+O-route / K7 |

| reprise `refunding` / reprise `compensating` / `compensated` sans preuve | O10 / K4 / V6+V6b |

| remboursement valide / compensation ×2 / concurrence | O10+O11 / K3 / K2+V7 |



---



## 5. TESTS NON EXÉCUTÉS ET RAISONS



- **Webhook SasPay réel** : aucun service de paiement externe joignable depuis cet environnement (aucune donnée réelle touchée par principe). Le chemin `_activation.mjs` est vérifié par relecture + `node --check` ; l'ajout d'une suite émulateur dédiée à `activateCheckout` serait un nouveau fichier hors périmètre minimal — signalé ici.

- **Navigateur réel / interface** : aucun fichier front touché (icône et service worker de `main` intacts, non re-testés car non modifiés).

- **Firestore de production** : interdit (aucun accès, aucun déploiement).



---



## 6. RISQUES RESTANTS



- **Journals d'anciennes versions avec page inconnue** : `validDebitJournal` les accepte si `fromPage === 0` (seule forme produite par le code historique — vérifié : les appelants ne transmettent que `chat`/`resume`) ; compatibilité anciennes données valides conservée.

- **Plafonds** : `MAX_COST = 1000`, `MAX_CREDITS_ADD = 100000`, `MAX_VALIDITY_DAYS = 3650` — généreux vs le barème réel (coûts 1-5) ; à ajuster si le catalogue évolue au-delà.

- **`addCredits` refuse désormais explicitement** : tout NOUVEL appelant devra traiter `{ refused, code }` (l'unique appelant actuel est corrigé).

- **`_activation.mjs` sur donnée produit invalide** : le paiement reste `pending` (verrou relâché, aucun crédit) → intervention exploitation requise ; comportement fail-closed voulu.

- Les refus de remboursement sont traités « rien à faire » par certains appelants (journalisation seulement sur exception) : sûr financièrement (un refus ne déplace jamais d'argent), signalé pour information.



---



## 7. ÉTAT GIT, BRANCHE ET CONTRAINTES



- **Commit des corrections (code + tests) : `d1709b332a35db40f61c4f6d328837f9add4483b`** — le rapport lui-même est ajouté dans le commit final suivant ; **le hash du commit final est vérifié par `git ls-remote` après push et rappelé dans la synthèse de fin de mission** (un rapport ne peut pas contenir son propre hash).

- **`main` NON modifié** : reste sur `078e041` (v10.20 — icône + service worker intacts) — vérifié par `git ls-remote` avant et après push.

- **AUCUN merge, AUCUN déploiement**, aucune permission GitHub contournée, aucun secret dans le dépôt (credentials de test générés en mémoire).



### Résumé du diff (4 fichiers)



```

api/_activation.mjs                                |  16 +-
 api/_credits.js                                    | 161 +++++++++++++++----
 api/_ocr_pipeline.js                               | 129 +++++++++++----
 tests/integration-security/finale.emulator.test.js | 173 ++++++++++++++++++++-
 4 files changed, 418 insertions(+), 61 deletions(-)

```