# RAPPORT — LANCEMENT EN PRODUCTION + TESTS TEMPS RÉEL PAGE PAR PAGE

**Date** : 25 décembre 2026
**Périmètre** : production réelle `https://arvexaschool.vercel.app` — navigateur réel, compte réel, déploiement Vercel
**Exigence du propriétaire** : « tout ce qu'on va faire on va le faire en production… les corrections lance-les en production et tu testes en temps réel page par page tout ça »

---

## 1. État de départ — les corrections déjà faites sont bien en production

Avant toute nouvelle action, vérification de la chaîne complète :

| Vérification | Résultat |
|---|---|
| Branche `main` locale = `origin/main` | ✅ `be9b2ab` (Merge PR #3 de `fix/five-issues-isolation-credits`) |
| Toutes les corrections précédentes sur main (5 corrections + missions A/B + récupération checkouts `63ce53f`) | ✅ présentes (`api/_activation.mjs` : lease 5 min, idempotence `grantId`) |
| Déploiement Vercel = main | ✅ hash identiques sur `service-worker.js`, `index.html`, `arv.html`, `arvexa-user-storage.js` ; SW `arvexa-fast-v10.20` en ligne |
| API serveur vivantes | ✅ `POST /api/verifier-paiement` → réponse JSON correcte (`Référence invalide` sans ref) ; kit IA `/api/arv?kit=1` → `AUTH_REQUIRED` sans jeton (normal) |

**Conclusion** : les corrections déjà réalisées étaient DÉJÀ lancées en production (le propriétaire avait fusionné le PR #3). Le travail suivant a donc été : tester tout en temps réel, trouver les bugs restants, les corriger EN PRODUCTION, re-tester.

---

## 2. Méthode de test temps réel

- Navigateur Chromium réel (viewport mobile 420 px, comme un téléphone).
- **Compte réel créé sur la production** : `testprod.isolation.dec@gmail.com` (TestProd IsolationDec, Terminale C) → parcours complet d'inscription, d'usage IA, puis **second compte** `second.compte.iso@gmail.com` (Second CompteIso) sur le MÊME navigateur pour l'isolation stricte.
- Chaque page : chargement, erreurs console, données affichées, **chaque bouton critique cliqué réellement**.
- Toutes les **IA testées avec de vraies demandes** (résumé de cours, flash cards, épreuve + correction, chat).

---

## 3. Bugs trouvés en production (temps réel) et CORRIGÉS

### BUG 1 — Marketplace : compteurs de requêtes figés sur « — » (grade : majeur)

**Observé en live** : tableau de bord Marketplace affichait `— / — / —` pour Résumé / Examens / Flash Cards alors que le solde existait (4/4/4, vérifié Firestore + localStorage). Le texte du bas restait « Bienvenue : 5 requêtes offertes… » (HTML initial jamais repeint).

**Cause racine** : `marketplace.html` n'embarque NI `arvexa-sync.js` NI `auth-guard.js`, et son `onAuthStateChanged` n'appelle pas `ArvexaUserStore.confirmUid()`. Conséquence mesurée en live : `ArvexaUserStore.uid() === null` pour toujours →
- peinture instantanée depuis le cache impossible (`get()` renvoie `null` même si le cache scoppé existe) ;
- **toutes les réponses Firestore rejetées** : `isCurrentSession(uid) === false` fait sortir du `onSnapshot users/{uid}` ET de la lecture serveur `getDoc {source:'server'}`.
→ aucun des 3 canaux d'affichage ne peint → « — » permanent.

**Correction** (`marketplace.html`, commit `6f3f817`) : `confirmUid(user.uid)` au début du handler auth + `revoke()` sur déconnexion réelle (après le garde « loose » de la v10.21 anti-déconnexion).

**Validé en production après déploiement** : `confirmedUid = mVP2vSITtXbJ8LFAm7DBPMqYx6Q2`, compteurs `4 / 4 / 4`.

### BUG 2 — Accueil : tableau de bord à 0 alors que le compte a des données (grade : majeur)

**Observé en live** : accueil connecté affichait « 0 SECTIONS / 0 min / 0 % » alors que le compte avait 1 section résumée, 1 chapitre, 4 min d'étude (la page Progression, elle, affichait les vraies valeurs — son code ne dépend pas du même chemin). Nom et classe passaient, les stats restaient à zéro : exactement le « Firebase n'intervient pas au bon moment » et les « bugs de chargement entre pages » rapportés.

**Cause racine** : `index.html` embarque le sync INLINE (v1.2 ancienne, « fichier supprimé, demande du propriétaire ») **sans le mécanisme `confirmUid`** (mesuré : 0 occurrence) → même blocage que la Marketplace : caches scoppés illisibles + réponses Firestore rejetées.

**Correction** (`index.html`, commit `6f3f817`) :
1. `confirmUid(user.uid)` dans le handler `onAuthStateChanged` principal ;
2. confirmation hors-ligne depuis la session locale (`confirmUid(offUid)`) — l'accueil reste utilisable hors réseau ;
3. `revoke()` dans `ejectNow()` (déconnexion réelle) — plus aucun cache scoppé ne peut peindre pour l'ancien compte.

**Validé en production après déploiement** : `confirmedUid` correct, « 1 SECTION », « 4 min », cache utilisateur lisible.

### BUG 3 — Bannière « Installer » avale des clics de formulaire (grade : moyen)

**Observé en live** (register.html, étape 5, mobile 420 px) : la checkbox « J'accepte les conditions » est géométriquement sous la bannière d'installation (`hit-test` au centre renvoyait `IMG` de la bannière). Le texte (.ib-txt) et l'image avaient `pointer-events:auto` **sans aucun handler** → le clic était avalé, l'élève devait scroller/compter sur la chance pour cocher. C'est un des « bugs de boutons » rapportés.

**Correction** (`register-sw.js`, commit `76b4707`) : `.ib-txt` et `img` → `pointer-events:none` (hérité du conteneur déjà passant v8.89) ; seul le bouton « Installer » reste interactif.

**Validé en production après déploiement** : hit-test au centre de la checkbox → `INPUT` (la checkbox elle-même) ; bouton « Installer » toujours cliquable ; la bannière reste visible partout.

---

## 4. Tests temps réel page par page — RÉSULTATS (production)

| Page | Test réel effectué | Résultat |
|---|---|---|
| **Inscription** (register) | Parcours 5 étapes complet ×2 comptes réels (identité, e-mail+mdp, classe Tle C, WhatsApp, conditions) | ✅ comptes créés, redirection onboarding, uid Firebase actif |
| **Onboarding** | « Commencer l'aventure » | ✅ → accueil connecté |
| **Accueil** | Dashboard connecté, données réelles | ✅ après BUG 2 corrigé : 1 section, 4 min, prénom, classe |
| **Résumé** | Ajout d'un vrai cours (Fonctions exponentielles, 441 car.) → création instantanée → classement IA → « Terminer le résumé » | ✅ section créée, classée « 📐 Mathématiques » automatiquement, **résumé IA complet généré** (explication du prof, points clés, termes, KaTeX), carte matière construite, statistiques mises à jour |
| **Flash Cards** | Sélection matière → chapitre → génération paquet IA | ✅ matière et chapitre du Résumé affichés, **10 cartes IA générées** avec Q/R correctes, paquet enregistré |
| **Épreuve** | Préparer → matière + cours + durée → générer → répondre QCM + rédactions → terminer et corriger | ✅ **épreuve IA générée sur le vrai cours** (exp(0), exp(−x), dérivée de exp(3x)…), chrono 3 h actif, solde débité proprement (5→4), **correction IA détaillée** note /20, question par question, commentaires du correcteur |
| **Chat ARV** | Question posée sans crédits chat | ✅ paywall clair « Recharge tes crédits / Premium » (design : réserve chat séparée achetable — vérifié dans `api/_credits.js`) ; bouton Envoyer actif, entrée pour envoyer OK |
| **Progression** | Affichage + boutons | ✅ vraies données (1 section, 4 min, 7 % régularité), aucune erreur |
| **Marketplace** | Tableau de bord + packs | ✅ après BUG 1 corrigé : compteurs 4/4/4 ; catalogue statique peint instantanément ; boutons packs branchés |
| **Profil / Abonnement / Notifications / Outils / Historique / Planificateur / Quotidien / MathMind** | Chargement + erreurs | ✅ 0 erreur console, contenu correct (Historique Premium verrouillé sans abonnement = normal) |
| **Calculatrice** | Calcul réel | ✅ 7 × 8 = 56 |
| **Question du jour** | Compte sans leçons | ✅ message correct « créée uniquement à partir de TES leçons » (compte 2 isolé) |

### IA testées avec de vraies demandes (le point prioritaire du propriétaire)

| IA | Test réel en production | Résultat |
|---|---|---|
| Classement de matière | Cours d'exponentielles brut | ✅ « 📐 Mathématiques — classé automatiquement » |
| Résumé complet | 441 caractères de cours | ✅ explication + points clés + termes (vérifiés à la lecture) |
| Flash Cards | Paquet sur le cours | ✅ 10 cartes, Q/R fidèles au cours |
| Épreuve | Examen 3 h sur le cours | ✅ QCM + rédactions + barème /20 |
| Correction | 5 QCM + 5 rédactions soumises | ✅ note 1/20, attendu/réponse par question, encouragement |
| OCR / kit API | Endpoint `/api/arv?kit=1` | ✅ auth exigée, handler vivant (cascade Gemini→OpenRouter→Groq intacte) |

### Service Worker (« service Walker » dans la demande)

- Version en ligne : `arvexa-fast-v10.20`, cache `arvexa-precache-v10.20`, contrôleur actif sur toutes les pages testées. ✅
- **Mode hors-ligne réel** : avion activé → l'accueil se charge entièrement depuis le cache (contenu complet). ✅
- Pages servies en stale-while-revalidate : une 2ᵉ visite récupère la dernière version (vérifié lors des déploiements de cette session — les corrections sont visibles après rechargement, comportement établi du site). ✅

---

## 5. Isolation stricte des comptes — exigence clé validée en production

**Scénario réel exécuté** : compte 1 (avec 1 section, 1 épreuve, 1 paquet de cartes, historique) puis **création d'un compte 2 sur le MÊME navigateur** (même téléphone).

| Vérification | Compte 1 (TestProd) | Compte 2 (Second) sur le même appareil |
|---|---|---|
| uid | `mVP2vSITtXbJ8LFAm7DBPMqYx6Q2` | `AaA7Rtn5EFgNQiHW2I7tGbQtCha2` (nouveau) |
| Sections résumées | 1 | **0** ✅ |
| Temps d'étude | 4 min | **0 min** ✅ |
| Crédits | 4/4/4 (après usage réel) | **5/5/5** (bienvenue frais, scoppés au nouvel uid) ✅ |
| Cours « FONCTIONS EXPONENTIELLES » | présent | **absent** sur Résumé, Flash Cards, Question du jour, Épreuves ✅ |
| Historique épreuves | 1 corrigée | **« Aucune épreuve »** ✅ |
| Bibliothèque Flash Cards | 1 paquet | **« Aucun paquet enregistré »** ✅ |

Aucune divergence inter-comptes : toutes les clés personnelles sont scoppées par uid (`arvexa_sync_u_<uid>_*`, `key@uid`) et la correction BUG 2 garantit désormais que la confirmation d'identité ouvre/ferme proprement l'accès aux caches du bon compte (y compris hors-ligne), avec révocation à la déconnexion réelle.

---

## 6. Corrections poussées en production cette session

| Commit | Contenu | Déploiement |
|---|---|---|
| `6f3f817` | **fix(production)** : confirmation d'identité Firebase sur index + marketplace ; nouveau test `tests/confirm-uid-pages.test.js` (17 vérifications) | ✅ déployé, validé en live |
| `76b4707` | **fix(boutons)** : bannière « Installer » — seuls le bouton interactif capte les clics | ✅ déployé, validé en live |

## 7. Tests automatisés exécutés avant chaque push (non-régression)

| Suite | Résultat |
|---|---|
| `tests/confirm-uid-pages.test.js` (NOUVEAU) | **17/17 ✅** (reproduction du bug avec stockages factices, isolation inter-comptes, garde « loose », T4 : toute page qui lit le store scoppé doit avoir un confirmateur) |
| `tests/five-issues.test.js` | **104 vérifications ✅** |
| `tests/v10-21.test.js` | ✅ complet |
| `tests/credits.test.js` | ✅ tout passe |
| `tests/v10-20-audit.test.js` | ✅ tout passe (sécurité, prix serveur, health) |
| `tests/instant-sections-counter.test.js` | **74 vérifications ✅** |
| Syntaxe JS de tous les blocs inline modifiés | ✅ (index.html 15 blocs, marketplace.html 4 blocs) |

## 8. Limites honnêtes

- Le **paiement réel** (SasPay) et la **génération d'épreuve/flash cards payante avec crédits achetés** n'ont pas été exécutés en argent réel (aucun achat effectué) ; les chemins API correspondants répondent correctement et leur logique financière était déjà verrouillée par les tests émulateur des sessions précédentes (idempotence, lease, remboursements).
- Le **chat ARV avec crédits** n'a pas pu être testé en génération réelle : le compte de test est gratuit et la réserve « chat » démarre à 0 par design (vérifié dans `api/_credits.js` : à l'inscription seuls Résumé/Examens/Flash Cards reçoivent 5 requêtes) ; le paywall s'affiche proprement.
- Les tests automatisés de cette session sont **statiques + comportementaux en mémoire** (pas d'émulateur Firestore pour ce lot) : les 29 vérifications émulateur de la mission précédente restent la couverture Firestore.
- La bannière « Installer » peut recouvrir visuellement le bas des formulaires (elle réserve son espace en bas de page pour laisser scroller) ; après le fix, un clic sur la zone recouverte atteint l'élément du formulaire.

## 9. Conclusion

- Les corrections antérieures sont **bien en production** (fusion PR #3 + déploiement Vercel vérifié par hash).
- **3 bugs réels de production ont été trouvés en temps réel, corrigés et validés en direct** : compteurs Marketplace « — », tableau de bord accueil à 0 (les deux causés par l'absence de confirmation d'identité Firebase), clics avalés par la bannière d'installation.
- **Toutes les IA principales ont été testées avec de vraies demandes** : classement, résumé, flash cards, épreuve, correction.
- **L'isolation des comptes est prouvée en production** : un nouveau compte sur le même appareil démarre TOTALEMENT à zéro.
- Le site est stable page par page, du bouton au moteur IA, sur `main` (`76b4707`), déployé et vérifié en ligne.
