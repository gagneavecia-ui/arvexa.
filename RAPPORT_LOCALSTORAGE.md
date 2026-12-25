# RAPPORT — CORRECTION 2 : LOCALSTORAGE / SESSIONSTORAGE ISOLÉS PAR COMPTE

> Branche de travail : `fix/five-issues-isolation-credits` (à partir de `main` = `3b545c5`).

## 1. Inventaire complet des clés locales (audit)

### Clés personnelles (doivent être isolées par compte)

| Clé | Contenu | Usage principal | Avant correction | Après correction |
| --- | --- | --- | --- | --- |
| `arvexa_read_parts` | Sections lues | progression (sync) | clé globale + stash uid, purgée au switch | purgée au switch (sync resetLive + module) |
| `arvexa_notes`, `arvexa_notes_meta` | Notes de lecture | progression | idem | idem |
| `arvexa_daily_activity`, `arvexa_daily_snap` | Activité quotidienne | progression + accueil | idem | idem |
| `arvexa_sync_owner`, `arvexa_sync_active_uid`, `arvexa_sync_u_*` | Métadonnées du sync | arvexa-sync.js | gérées par le sync | gérées par le sync (inchangées) |
| `arvexa_sync_legacy`, `arvexa_sync_asked_*` | Coffre v1.2 | arvexa-sync.js | proposition d'adoption | **archive pure, plus jamais proposée ni lue** (Correction 1) |
| `arvexa_user_data` | Profil (nom, classe, crédits, premium…) | index, arv-progress, marketplace, auth-guard | **clé globale partagée** ; lectures tolérant un cache sans `_uid` → **fuite** | **scoppée par UID** (`clé@uid` + enveloppe `__uid` vérifiée) ; cache sans propriétaire **jamais** adopté ; purgée au switch |
| `arvexa_dash_cache_v1` + `arvexa_dash_fresh_at` | Cache dashboard | index, arv-progress | globale (avec `_uid` partiel) | **scoppée** ; purgée au switch ; drapeau frais en sessionStorage scoppé |
| `arv_smart_cache_v1` | Carte intelligente | index | globale | **scoppée** |
| `arvexa_index_snapshot_persist` / sessionStorage `arvexa_index_snapshot` | Instantané d'accueil | index | globale (purge partiellement gérée) | purgée au switch (sync + module) ; sessionStorage scoppé pour les nouveaux usages |
| `arvexam_seen_*`, `arv_exam_subjects_v1`, `arv_exam_hist_v1` | Caches épreuves | exam.html | `_uid` vérifié à la lecture (hist/subjects) mais clé globale | **scoppées** (double protection : nom + enveloppe) |
| `arv_user_cache_<uid>` | Solde épreuves | exam.html | **déjà nominée par UID** (correct) | conservé (isolation par nom) + documenté |
| `arvexa_flash_library_v1`, `arvexa_flash_courses_v1` (`LIB_KEY`, `COURSES_CACHE`) | Bibliothèque de decks | flashcards.html | **aucune vérification d'uid → fuite réelle** | **scoppées** |
| `arvexa_qcm_cache_*`, `arvexa_mm_cache_*`, `arvexa_mm_pos_*` | Questionnaires / cartes mentales | pages de lecture | globales | purgées au changement de compte (préfixes) |
| `arvexa-streak-v1` | Série 🔥 locale | arvexa-streak.js | globale (resynchronisée au login) | purgée au switch (repli 0 avant resync cloud) |
| `arvexa_last_uid` | Dernier uid vu | login/register | globale (métadonnée) | **✅ revue v1.1** : conservée comme simple métadonnée d'appareil mais **plus jamais utilisée comme identité** — le module ne la lit plus et le profil figé de l'accueil lit `arvexa_sync_active_uid` |
| `arvexa_session` | Session utilisateur (uid, prénom, classe) | login/index/auth-guard | posée au login | purgée à la déconnexion (arvexa-confirm + sidebar) ; **✅ revue v1.1** : plus jamais lue comme preuve d'identité par le module |
| `arvexa_id_token` | Jeton | legacy | globale | purgée au switch |
| `arvexa_account_blocked` | Blocage compte | divers | globale | personnel-bloquant ; couvert par la purge des clés d'affichage (le compte bloqué ne repasse pas) |

### Clés NON personnelles (préférences d'appareil — volontairement préservées)

`arvexa-theme`, `arvexa-lang`/`arvx-lang`, `arvexa_sounds`, `arvexa-dial`, `arvexa_splash_seen`, `arvexa_analytics_optout`, `arvexa_bgdl_choice`, `arvexa_prewarm_done`, `arvexa_pending_cleanup`, `arvexa-sw-*`, `redirectAfterLogin`/`redirectAfterAuth` (session), `arvexa_avis_envoye` (par appareil), `arvexa-sw-version-toast`, `arvexa_notif_dot` — **aucune purge** (comportement légitime d'appareil, exigence mission).

### Stockages autres

- **Service Worker** (`service-worker.js`) : `/api/**` **jamais intercepté** (vérifié) → aucune réponse personnalisée mise en cache SW ; le precache ne contient que des ressources statiques de cours (demande propriétaire conservée).
- **IndexedDB** : utilisé par Firebase Auth (persistance de session — mécanisme Firebase natif par compte) et le cache Firestore des modules SDK ; aucune donnée applicative ARVEXA n'y est écrite directement → rien à scoper.
- **Cache Storage** : uniquement le precache statique du SW (ci-dessus).

## 2. Méthode d'isolation par UID

**Nouveau module `arvexa-user-storage.js`** (chargé par `index.html`, `arv-progress.html`, `exam.html`, `flashcards.html`, `marketplace.html`) :

1. **Scoping par clé** : chaque donnée personnelle est écrite sous `clé@uid` — deux comptes ne partagent JAMAIS le même enregistrement.
2. **Double vérification de propriété** : la valeur est enveloppée `{__uid, v, at}`. À CHAQUE lecture : le nom (`@uid`) **ET** le champ embarqué doivent correspondre au compte actif ; un mismatch → valeur traitée comme absente **et purgée**.
3. **Pas d'identité confirmée → pas de données** : `get()` renvoie la valeur par défaut tant qu'aucun uid actif n'est connu **exclusivement `arvexa_sync_active_uid`** — posé après la confirmation Firebase Auth par le cycle de vie du sync et retiré/nullé à la déconnexion. **✅ Revue v1.1 : le module ne lit plus JAMAIS `arvexa_session` ni `arvexa_last_uid`** (simples caches, pas des preuves d'identité) : un utilisateur déconnecté — ou après un changement de compte — est traité comme non identifié et ne peut lire aucun cache personnel ; les espaces `clé@uid` des autres comptes restent en place (rien n'est détruit).
3b. **✅ Revue v1.1 — réponses tardives** : le module expose `sessionToken()` (jeton capturé au départ d'une requête) et `isCurrentSession(token)` (vérification à l'arrivée) ; les pages à écritures async (dashboard accueil, listener `users/{uid}` d'arv-progress, 4 callbacks marketplace) abandonnent toute réponse dont le compte a changé pendant l'aller-retour — la réponse de A ne touche jamais les caches ni l'interface de B.
4. **Invalidation au changement de compte** : un garde léger (300 ms + pageshow/focus/visibility) détecte le changement d'uid actif, émet l'événement `arvexa-user-switch` et **purge toutes les clés personnelles globales restantes** (listées dans `LEGACY_PERSONAL_KEYS`/`LEGACY_PERSONAL_PREFIXES`) — un compte entrant ne peut hériter d'aucun affichage de l'ancien, même pour les usages non encore migrés.
5. **Préférences d'appareil préservées** : la purge ne touche jamais theme/langue/sons/choix SW.
6. **Durcissements des lectures existantes** : `index.html` (porte instantanée persistante) et `marketplace.html` n'adoptent plus un cache `arvexa_user_data` **sans propriétaire** (`data._uid === sess.uid` obligatoire) ; `arv-progress.html` lit/écrit via le module.

## 3. Vérifications des caches (résultats des tests)

| Test (extrait de `tests/five-issues.test.js` — C2, 19 vérifications ✅) | Résultat |
| --- | --- |
| Écriture scoppée `clé@uid` + enveloppe `__uid` ; la clé globale non scoppée n'est jamais écrite | Réussi |
| Compte B ne voit RIEN de A (espace navigateur partagé) ; A reconnecté retrouve SES données | Réussi |
| Enveloppe injectée d'un autre compte → purgée et jamais affichée | Réussi |
| SessionStorage scoppé aussi (instantané d'accueil) | Réussi |
| Changement de compte → caches personnels globaux purgés ; préférences d'appareil préservées | Réussi |
| Flashcards/exam/dashboard/smart/user_data scoppés ou durcis (statique) | Réussi |
| Syntaxe JS inline des 8 pages (node --check) : **37 blocs OK** | Réussi |
| Régression `npm test` : **exit 0** (2 tests de présence du drapeau frais adaptés au nouveau mécanisme scoppé — impératif M1 inchangé) | Réussi |

## 4. Réserves

1. Les clés de **progression** (`arvexa_read_parts`, notes, activité) restent en clés « live globales » gérées par `arvexa-sync.js` (stash par uid + reset + purges élargies) : leur isolation est garantie par le cycle de vie du compte (Correction 1) plutôt que par scoping — une migration complète vers `ArvexaUserStore` est possible plus tard sans changement de comportement observable.
2. `arv_user_cache_<uid>` (exam) est conservé sous sa forme nominée par uid (déjà isolée) pour minimiser les modifications.
3. Test non exécuté : vérification navigateur réel multi-profils (les tests sont des tests fonctionnels Node du module + statiques).
