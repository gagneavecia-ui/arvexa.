# SOUND_SYSTEM_REVIEW.md
## Mission « ARVEXA — SILENT LUXURY SOUND SYSTEM » (v10.18)

- **Dépôt** : `gagneavecia-ui/arvexa.` (le point final fait partie du nom)
- **Branche de travail** : `feat/arvexa-silent-luxury-sounds` — créée depuis le dernier état vérifié de `fix/audit-stabilisation` (commit `41a2c7e` « v10.17 »), existence et dernier commit vérifiés avant création
- **Branche crédits** : non touchée (`fix/credits-refund-allocation` est un chantier INDÉPENDANT)
- **main / fix/audit-stabilisation** : intouchés · **Vercel** : aucun déploiement · **aucun merge**
- Décisions appliquées à la lettre : DA Silent Luxury · intensité équilibrée · architecture hybride · volume initial **60 %** · moteur centralisé · priorité qualité/cohérence/discrétion/mobile

---

## 1. Inventaire du système sonore AVANT modification (audit réel du code)

### Moteurs dispersés (une copie quasi identique par page — risque de dérive)
| Page | Moteur | Identifiants définis | Sites d'appel |
|---|---|---|---|
| `arv-progress.html` | `window.ARVX_SND` inline (v10.15) + relais `acSnd()` | ding, chime, pop, tick, err, click, start, success, good, **bad (défini, jamais appelé — code mort)** | **27** |
| `exam.html` | `window.ARVX_SND` inline (v10.9/v10.10) | ding, chime, pop, tick, err, click, start, warn, timeup | **11** |
| `flashcards.html` | `window.ARVX_SND` inline (v10.10) | ding, chime, start, err, click | **3** |
| `flashcards-deck.html` | `window.ARVX_SND` inline (v10.10) | + flipA, flipB, navFwd, navBack (sons distincts par direction, demande propriétaire v10.10) | **4** |
| `index.html` | `window.__arvxAvisSnd` mini-moteur (v10.15) | success, err (confirmation d'avis) | **2** (success via double chemin ARVX_SND/\_\_arvxAvisSnd) |
| `mathmind.html` | moteur de jeu autonome (réglage `state.settings.sound` propre au jeu) | select/correct/wrong/start/win/complete | hors périmètre (jeu) — **préservé tel quel** |

### Événements déclencheurs recenzés (exemples significatifs)
- **arv-progress** : ouverture modale, choix de mode, lancement extraction, *chaque* étape franchie (tick), *chaque* lot OCR (tick), image prête, extraction terminée (ding), analyse terminée (success), erreurs, sélection/désélection de pages PDF, « tout sélectionner » (good), dictée (cap 4000 mots), doublon (pop), verrouillage à 100 %.
- **exam** : génération lancée (start), examen généré (chime), photo transcrite (ding ×2), erreurs (err ×3), chrono démarré (start), jalons 600/300/60/30/10 s (warn), temps écoulé (timeup), correction prête (chime).
- **deck** : retournement recto→verso / verso→recto (flipA/flipB), avancer/reculer (navFwd/navBack), fin de série (chime).

### Préférences déjà enregistrées
- Clé **`arvexa_sounds`** (`'on'` | `'off'`, défaut `'on'`) — lue par les 4 moteurs inline. **Conservée telle quelle** par le nouveau moteur (compatibilité complète avec les préférences déjà posées).
- **AUCUNE UI de réglage n'existait** : `ARVX_SND.set()` n'était appelé par aucun composant (grep vérifié) — l'utilisateur ne pouvait pas couper les sons. Le réglage Profil (section « Sons ») est donc ajouté dans un **emplacement existant** (profil.html, à côté d'Apparence/Langue), sans nouvelle page.

### Sons doublés identifiés
1. **exam** jouait `start` **deux fois** par opération (« génération lancée » puis « l'épreuve commence » au chrono).
2. **arv-progress** jouait `start` **deux fois** par opération photo/PDF (`acJobBegin` → extraction, puis `submitAutoAdd` → analyse enchaînée).
3. Le moteur lui-même était **dupliqué 4 fois** (copier-coller avec dérive possible).

### Interactions qui ne doivent plus produire de son (décision DA — appliquées)
Chronomètre démarré · étapes intermédiaires · OCR/progression PDF · ouverture de modale · choix de mode · sélection de pages · navigation du deck (par défaut) · transcription ordinaire… (voir §6).

### Dépendances entre pages
Les moteurs inline étaient des copies indépendantes ; aucun partage. Le kit IA (`arvx-ai.js`, `/api/arv?kit=1`) n'émettait aucun son. Aucune autre dépendance sonore inter-pages. `service-worker.js` classe `.mp3/.wav/.ogg` comme « HEAVY » (jamais cachés) — inchangé.

---

## 2. Architecture du nouveau moteur (`arvexa-sound.js`, unique pour tout le site)

Architecture **hybride** conforme aux 10 exigences de la mission :

1. **Fichiers audio originaux** (`assets/sounds/*.mp3`) synthétisés par le script conservé `assets/sounds/generate_sounds.py` (addition d'oscillateurs numpy, aucune copie, aucune signature d'une autre marque, aucun bruitage téléchargé).
2. **Lecture des FICHIERS en priorité** via un pool fixe d'éléments `<audio>` réutilisés.
3. **Repli Web Audio API** (synthèse oscillateurs aux mêmes contours) si un fichier ne peut être chargé ou joué (`error` event, `play().catch`, API Audio absente).
4. **Volume centralisé** : préférence `arvexa_sound_volume` (0–100), **défaut 60 %**, appliqué aux fichiers (`el.volume`) et au repli (gain).
5. **Activation/désactivation globale** : clé **historique `arvexa_sounds`** conservée ; la désactivation est **totale** (court-circuit en tête de `play()`, **y compris le repli Web Audio**).
6. **Priorités** : navigationWhisper 1 → softClick/glassConfirm/processingPulse 2 → successSignature/softAlert/achievement 3 → timeAlert 4 → timeAlertEnd 5.
7. **Anti double-déclenchement** : intervalle minimal par son (`gap`, ex. achievement 1200 ms, softClick 70 ms).
8. **Anti chevauchement désagréable** : fenêtre de politesse de 120 ms (un son récent de priorité ≥ ne peut être écrasé).
9. **Erreurs de lecture absorbées** : `play()` ne lève jamais (try/catch global), repli automatique.
10. **Compatibilité Android / mobile** : AudioContext **unique** créé au **premier geste** (pointerdown/touchstart/keydown, `once` + `passive`), `resume()` au geste, **aucun son avant un geste utilisateur** (autoplay policies respectées), **préchargement APRÈS le geste seulement** — le chargement des pages n'est **jamais** ralenti ; listeners passifs ; zéro fuite (pool fixe, un seul contexte).
- Événement `arvexa-soundchange` + écoute `storage` : synchro multi-onglets du réglage.
- API : `ARVEXA_SND.play(id) · setEnabled/isEnabled · setVolume/getVolume · setNavWhisper/navWhisperEnabled · unlock() · ids · VERSION`.

## 3. Fichiers AJOUTÉS
| Fichier | Rôle | Taille |
|---|---|---|
| `arvexa-sound.js` | moteur audio centralisé hybride | ~9,5 Ko |
| `assets/sounds/softClick.mp3` … `navigationWhisper.mp3` | 9 fichiers audio originaux (8 identifiants + variante fin) | **19,9 Ko au total** |
| `assets/sounds/generate_sounds.py` | script source de régénération (exigence mission §6) | — |
| `tests/sound-system.test.mjs` | 17 tests automatisés | — |
| `SOUND_SYSTEM_REVIEW.md` | ce rapport | — |

## 4. Fichiers MODIFIÉS
| Fichier | Changement |
|---|---|
| `arv-progress.html` | moteur inline supprimé → moteur commun ; 27 sites refondus : début → processingPulse (UN seul par opération, garde `!acJob.active` sur le 2ᵉ démarrage), étapes/OCR/PDF → **silence** (13 déclencheurs retirés), résumé terminé → successSignature, erreurs → softAlert (11), **annulation AC_CANCELLED → aucun son**, doublon → softAlert (opération refusée, message conservé) |
| `exam.html` | moteur inline supprimé → moteur commun ; génération → processingPulse, examen généré + correction → successSignature, photo transcrite → glassConfirm, erreurs → softAlert, chrono démarré → **silence**, jalons → timeAlert, fin du temps → timeAlertEnd (distincte, douce) |
| `flashcards.html` | moteur inline supprimé → moteur commun ; génération → processingPulse, cartes prêtes → successSignature, erreur → softAlert |
| `flashcards-deck.html` | moteur inline supprimé → moteur commun ; navigation ordinaire → **silence par défaut** (flipA/flipB/navFwd/navBack migrés vers navigationWhisper **facultatif, désactivé par défaut**), série terminée → achievement |
| `index.html` | `__arvxAvisSnd` supprimé → moteur commun ; avis envoyé → successSignature, échec → softAlert (retours utiles conservés) |
| `profil.html` | **section « Sons »** dans l'interface existante (même design que Apparence/Langue) : switch global, curseur de volume (60 %), switch « sons de navigation » (off par défaut) ; aperçus sonores à l'activation |
| `service-worker.js` | `arvexa-sound.js` ajouté aux CORE_ASSETS ; montée de version `arvexa-fast-v10.18` / `arvexa-precache-v10.18` (nécessaire pour précacher le nouveau fichier) |
| `package.json` | `npm run check` étendu (`arvexa-sound.js`, `service-worker.js`) |

Aucun fichier métier (API, Firebase, paiements, crédits, tarifs, parcours d'authentification) n'est touché.

## 5. Catalogue des sons EFFECTIVEMENT créés (9 fichiers, mesurés par décodage PCM)

| Identifiant | Fonction | Durée cible | **Durée réelle** | Poids | Contour sonore (original ARVEXA) |
|---|---|---|---|---|---|
| softClick | confirmation discrète d'une interaction importante | 40–80 ms | **60 ms** | 0,9 Ko | sine 1150 Hz + micro-souffle tactile, décroissance très courte |
| glassConfirm | confirmation élégante (action validée) | 150–250 ms | **210 ms** | 1,8 Ko | Do6 cristallin + partiels inharmoniques légers (verre, sans stridence) |
| processingPulse | démarrage d'un traitement IA — **1 seul déclenchement** | 180–300 ms | **265 ms** | 2,1 Ko | souffle montant C5→E5 + micro-texture cristalline |
| successSignature | réussite — **identique sur toutes les pages** | 350–500 ms | **450 ms** | 3,2 Ko | deux notes harmonieuses ascendantes Mi5→La5 (+ octave douce) |
| softAlert | erreur / avertissement — jamais alarmant | 180–300 ms | **240 ms** | 2,0 Ko | glissando descendant doux La4→Mi4 |
| timeAlert | échéance d'examen (jalons retenus) | 200–350 ms | **290 ms** | 2,3 Ko | double pulsation douce, même hauteur |
| timeAlertEnd | **fin du temps** — variante DISTINCTE de timeAlert | 200–350 ms | **350 ms** | 2,6 Ko | motif descendant Sol5→Mi5→Do5, identifiable, non agressif |
| achievement | accomplissement (fin de série de flash cards) | 500–700 ms | **670 ms** | 4,5 Ko | arpège chaud Do5-Mi5-Sol5-Do6, timbre plus chaleureux que successSignature |
| navigationWhisper | retour sonore facultatif — **DÉSACTIVÉ par défaut** | 30–60 ms | **45 ms** | 0,7 Ko | souffle filtré 1,5–4,2 kHz + sine très faible |

Vérifications réelles : décodage ffmpeg complet (durées = contenu PCM), niveaux max homogènes ≈ −5,1 à −5,7 dBFS (aucun son muet, aucune crête agressive), en-têtes MP3 valides, graine fixe dans le script (régénération identique). **Limite assumée : je ne peux pas ÉCOUTER les fichiers dans cet environnement** (§14 de la mission) — les vérifications objectives ci-dessus (durée, spectre contenu dans la synthèse, niveau, décodabilité) sont exhaustives mais l'agrément auditif final appartient au fondateur.

## 6. Règles d'utilisation par page (APPLIQUÉES — testées)

| Page | Événement | Son |
|---|---|---|
| **Accueil (index)** | clic ordinaire / changement d'écran | silence |
| | avis envoyé | successSignature |
| | échec d'envoi d'avis | softAlert |
| **Résumé (arv-progress)** | début du traitement (extraction OU analyse, **un seul pulse par opération**) | processingPulse |
| | étapes intermédiaires, OCR, progression PDF | **silence** (13 déclencheurs retirés) |
| | résumé terminé | successSignature |
| | erreur (échec génération, rien lu, limite dictée, doublon…) | softAlert |
| | **annulation (AC_CANCELLED)** | **aucun son** (ni réussite tardive, ni alerte) |
| **Épreuves (exam)** | début de génération | processingPulse |
| | examen généré | successSignature |
| | chronomètre démarré | **silence** |
| | jalons 10 min / 5 min / 1 min / 30 s / 10 s | timeAlert — jalons **conservés** : v10.10, demande explicite du propriétaire = « nécessité pédagogique déjà validée » (échappatoire prévu par la mission §5-F) |
| | fin du temps | timeAlertEnd (distinct, non agressif) |
| | correction disponible | successSignature |
| | transcription photo réussie | glassConfirm |
| | erreur | softAlert |
| **Flash Cards (flashcards)** | début de génération | processingPulse |
| | cartes prêtes | successSignature |
| | erreur | softAlert |
| **Révision (deck)** | navigation ordinaire (retournement, avancer/reculer) | **silence par défaut** ; navigationWhisper uniquement si l'utilisateur l'active (Préfil → Sons de navigation) — hors « déplacements entre cartes » automatiques |
| | série terminée | achievement (anti-spam 1200 ms ; **pas** après chaque carte) |
| **Profil** | activation des sons / changement de volume / activation navigation | softClick / glassConfirm / navigationWhisper (aperçus) |

Règles catalogue respectées : softClick jamais sur un clic ordinaire (utilisé uniquement comme aperçu d'activation dans Profil) ; processingPulse un seul par génération ; softAlert jamais sur les validations ordinaires ou messages informatifs (le doublon de cours = opération impossible → softAlert, message conservé) ; achievement jamais après chaque carte.

## 7. Résultats des tests (RÉELS)

```
Commandes exécutées (dans le dépôt, branche feat/arvexa-silent-luxury-sounds) :
  npm test         → node --test tests/*.test.mjs
  npm run check    → node --check sur les API + arvexa-sound.js + service-worker.js

Sorties réelles :
  ℹ tests 101
  ℹ pass 101
  ℹ fail 0
  ℹ cancelled 0   |   ℹ skipped 0
  npm run check   → exit 0
```

- **17 nouveaux tests** (`tests/sound-system.test.mjs`) : fichiers (présence, MP3 valides, script de régénération conservé), **durées réelles décodées dans les fourchettes du catalogue** (ffmpeg, SKIP automatique si ffmpeg absent — jamais de faux succès), niveaux non muets, poids total < 60 Ko, 10 exigences d'architecture hybride, préchargement après geste uniquement, catalogue complet, inclusion unique du moteur par page, **identifiants uniquement dans le catalogue approuvé**, **zéro résidu des anciens moteurs**, silences obligatoires (étapes intermédiaires, OCR/PDF, chrono, annulation), un seul pulse par opération, comptes exacts par page, section Profil complète, **tous les scripts inline des pages modifiées compilent** (vm.Script + node --check pour les modules ESM — 41 blocs vérifiés).
- Les 84 tests préexistants passent sans modification → **aucune régression**.
- Tests **non réalisables** dans cet environnement (déclarés, jamais simulés) : écoute subjective des sons ; lecture réelle sur appareil Android/iOS physique ; latence de lecture sur réseau mobile réel.

## 8. Problèmes restants / points d'attention (transparence)
1. **Écoute subjective impossible** ici — le fondateur (décideur final) doit écouter les 9 sons sur son téléphone ; une régénération d'ajustement est un `python3 assets/sounds/generate_sounds.py` après retouche des paramètres du script.
2. **mathmind.html** conserve son moteur de jeu autonome et son réglage propre : hors périmètre de la mission (pages listées ≠ mathmind), le migrer changerait le comportement d'une fonctionnalité de jeu — signalé plutôt qu'imposé.
3. **sons de navigation facultatifs** : la variante directionnelle v10.10 (flipA/flipB/navFwd/navBack, demande propriétaire) est remplacée par un whisper unique désactivé par défaut, conformément à la directive Silent Luxury (mission §5-H et §8, qui sont postérieures et explicites). Le fondateur peut réactiver une variante directionnelle en une retouche du script si souhaité.
4. Le **premier jeu d'un son par page télécharge le fichier** (HTTP cache ensuite) : ~0,7–4,5 Ko par son, hors SW ( HEAVY_RE inchangé), chargé après geste → aucun impact au chargement des pages.
5. L'**aperçu sonore du Profil** (softClick/glassConfirm à l'activation) est un ajout minimal justifié : sans lui, l'utilisateur activerait un son « à l'aveugle ».

## 9. Résumé des changements
Un moteur unique (`arvexa-sound.js`) remplace les 5 moteurs dispersés (4 copies inline + le mini-moteur d'avis) ; 9 fichiers audio originaux (~20 Ko) synthétisés par un script source conservé ; câblage refondu page par page selon les règles Silent Luxury (silences d'intermédiaires, chrono silencieux, annulation silencieuse, pulse unique, signature de succès identique partout) ; réglage utilisateur complet dans l'interface Profil existante (activation, volume 60 %, navigation off par défaut) ; SW précache le moteur. Tarifs, crédits, Firebase, API, paiements, auth, design général : intacts.

## 10. Lien vers la branche de travail
`https://github.com/gagneavecia-ui/arvexa./tree/feat/arvexa-silent-luxury-sounds`

## 11. Commit identifiable
`feat/arvexa-silent-luxury-sounds — v10.18 : moteur audio centralisé SILENT LUXURY` (SHA reporté dans la réponse finale ; branche créée depuis `41a2c7e`, dernier commit vérifié de `fix/audit-stabilisation`).

---
Le fondateur reste le décideur final ; la revue indépendante (ChatGPT) dispose de ce rapport, du diff complet du commit et des sorties de tests réelles.
