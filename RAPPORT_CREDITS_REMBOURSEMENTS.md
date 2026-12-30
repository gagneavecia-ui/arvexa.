# RAPPORT — CORRECTION 3 : CRÉDITS IA ET REMBOURSEMENT DES REQUÊTES ÉCHOUÉES

> Branche de travail : `fix/five-issues-isolation-credits` (à partir de `main` = `3b545c5`).
> Fonctionnement préservé : 5 crédits gratuits par catégorie à l'inscription, trois réserves indépendantes (`aiCreditsResume`/`Exam`/`Chat`/`Flash` + globale héritée `aiCredits`), 1 requête = 1 génération complète, Premium illimité, packs Marketplace et expiration inchangés.

## 1. Logique de débit (existant, audité et conservé)

- `consumeCredits(db, uid, cost, page)` — `api/_credits.js` : **transaction Firestore atomique** ; ordre : Premium → réserve de page → réserve globale héritée (scission possible : page 3 + global 4 couvrent un coût 5) → sinon `NO_CREDITS` (fail-closed, jamais d'autorisation gratuite).
- Points de débit réels : résumés (`progress.js` — création/complétion), épreuves (`exam.js`), chat/flash cards (`arv.js`), kit OCR (`arv.js?kit=1`), planificateur (`planner.js`).

## 2. Défauts trouvés par l'audit (et corrigés)

| # | Défaut | Conséquence avant correction | Correction |
| --- | --- | --- | --- |
| a | **Remboursement de débit scindé incomplet** : `refundCredits` remettait tout dans la poche « page », même quand le débit avait pioché dans la réserve globale | Un échec après débit scindé (ex. page 2 + global 3) **perdait définitivement 3 crédits globaux** | `consumeCredits` expose désormais `fromPage`/`fromGlobal` (montants réellement débités) ; `refundCredits` restitue **exactement chaque poche** (option `fromPage`/`fromGlobal`) |
| b | **Remboursements non idempotents** : aucune garde entre deux branches d'échec | Un même échec pouvait (selon le chemin d'exécution) produire plusieurs remboursements → solde gonflé | **Ledger de traçabilité** `users/{uid}/credit_ledger` : chaque débit et chaque remboursement est journalisé ; `refundCredits` lit la garde dans la transaction — un même `reqId` ne peut être remboursé qu'UNE fois (`alreadyRefunded`) |
| c | **Remboursements silencieux** : `catch (_) {}` dans arv.js (flash/chat), planner.js | Un échec de remboursement (panne Firestore) était ignoré → l'élève perdait le crédit sans trace | Toute erreur de remboursement est **loggée + tracée persistée** (`traceRefundFailure` → entrée `refund_failed:*` dans le ledger) pour récupération manuelle/exploitation |
| d | **Sauvegarde Firestore masquée** (`progress.js completeSection`) : `try { ref.update(update); } catch (e) { /* best-effort */ }` puis `success:true` | L'IA fonctionnait, la sauvegarde échouait, l'utilisateur recevait `success:true` **avec le crédit consommé** et un résumé perdu | L'échec de sauvegarde **rembourse le crédit de complétion** (split + reqId) et **lève `SECTION_SAVE_FAILED` (503)** avec un message clair (« aucun crédit n'a été perdu ») |
| e | Traçabilité générale | Aucun historique des débits/remboursements | Ledger par utilisateur (entrées `consume:*`, `refund:*`, `refund_failed:*` avec page, montants, scission, raison, horodatage) — écrit dans la MÊME transaction que le débit/remboursement |

**Règle de facturation définie et appliquée (mission §A/B/C)** :

| Cas | Facturation |
| --- | --- |
| Génération réussie et livrée (résumé, épreuve, flash, réponse chat) | 1 crédit de la catégorie correspondante |
| Échec fournisseur / classification / réponse vide ou invalide / interruption | Remboursement intégral (poches réellement débitées) |
| Réponse de repli (« fallback:true » chat/flash — message d'indisponibilité, pas une génération) | Remboursée (déjà le cas v8.77a/v10.20 — vérifié et maintenant tracé) |
| Épreuve **réellement livrée depuis le pool** | Facturée (règle produit conservée — v10.20, non régressée) |
| Épreuve « indisponible » livrée | Remboursée (existant conservé) |
| Sauvegarde Firestore échouée (rien de durable livré) | Remboursement + erreur remontée (correction §d) |
| Pipeline OCR photo/PDF (1 requête = tout le processus) | Une seule facturation — compensations v10.20/v10.21 conservées |

## 3. Fiabilité du système (exigences §D)

| Exigence | Mécanisme | Test |
| --- | --- | --- |
| Débit atomique | `runTransaction` (existants, conservés) | ✅ unitaire + émulateur |
| Remboursement atomique | `runTransaction` (refundCredits) | ✅ unitaire + émulateur |
| Un même échec → un seul remboursement | Ledger `refund:<reqId>` lu dans la transaction | ✅ unitaire (C3.3) + émulateur (IDEMPOTENCE réelle) |
| Requêtes concurrentes → solde cohérent | Transactions Firestore (lectures/écritures dans la tx) | ✅ émulateur (débits/réflow concurrents des poches vérifiés) |
| Erreur de remboursement jamais silencieuse | `traceRefundFailure` + logs d'erreur | ✅ statique (aucun `catch(_){}` sur refund) |
| Traçabilité et récupération | Ledger complet (consume/refund/refund_failed) | ✅ émulateur (entrées vérifiées) |
| Catégories jamais mélangées | Poches séparées + refund par poches | ✅ unitaire (C3.4) + émulateur |

## 4. Cas d'échec couverts par branche (audit des appelants)

- **Résumés** (`progress.js`) : échec classification (release ✓ existant), échec fournisseur (release ✓), sauvegarde échouée (**corrigé §d**), cache-hit (release ✓), compensation OCR (création + complétion — conservées, désormais tracées).
- **Épreuves** (`exam.js`) : échec entraînement 502 → remboursement ✓ (garde `creditMode=false`), épreuve indisponible → remboursement ✓, pool livré → facturé ✓, correction incluse (coût 0) ✓.
- **Chat/Flash** (`arv.js`) : échec IA catch global → remboursement flash/chat ✓ (désormais exact + tracé), fallback livré → remboursé ✓, kit OCR → remboursement dans la bonne poche ✓ (désormais exact + tracé).
- **Planner** : remboursement tracé (ajout).

## 5. Résultats des tests

| Niveau | Résultat |
| --- | --- |
| **Unitaire** (`tests/five-issues.test.js` C3 — fake Firestore transactionnel ; ✅ revue : l'assertion statique exam toujours vraie (« ? true : true ») remplacée par des vérifications réelles — reqId + scission + garde anti double-remboursement — le scénario dynamique étant désormais couvert sur l'émulateur) | **17 ✅** : débit de la bonne poche ; journal du débit ; scission page 2 + global 3 pour un coût 5 ; **remboursement exact par poches** ; **idempotence (double refund refusé, soldes intacts)** ; catégories indépendantes ; secours global hérité ; NO_CREDITS fail-closed ; Premium intact ; remboursement sans split → poche page ; callers tracés ; `completeSection` rembourse + lève l'erreur |
| **Intégration émulateur** (`npm run test:mission:emulator` — VRAI Firestore Emulator, code `_credits.js` réel) | **17 ✅ crédits** : débit persisté (lecture Firestore), ledger `consume:*`/`refund:*` présents, remboursement exact persisté, **idempotence réelle** (2ᵉ refund ignoré, soldes relus intacts), scission réelle exam 2 + global 3, remboursement scindé exact persisté, NO_CREDITS sans débit, Premium intact — **✅ revue, scénario ÉPREUVES dynamique** : débit initial exam 5→4 (autres catégories intactes), échec de génération → remboursement exact 4→5, **double remboursement refusé** (exam reste 5), **examen du pool réellement livré → reste FACTURÉ** (exam 4, aucun remboursement appelé) |
| Régression `npm test` | **exit 0** |

## 6. Réserves

1. `generateSectionExtras` (extras qcm/mindmap) sauvegarde ses résultats en **best-effort** avec le contenu **livré dans la réponse** : cas identifié, NON modifié — le contenu est facturable (livré) et régénérable ; recommandation DT : signaler `saved:false` au client dans une prochaine itération.
2. Le ledger ajoute 1 écriture Firestore par débit et par remboursement (coût faible ; apporte la traçabilité exigée).
3. Les soldes affichés côté client (`ARVEXA_CREDITS.seed`) ne lisent pas le ledger — aucune rupture introduite.
