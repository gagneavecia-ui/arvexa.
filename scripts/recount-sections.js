#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════
   ARVEXA — SCRIPTS/RECOUNT-SECTIONS.JS (✅ M1 — NOUVEAU)
   OUTIL DE RECALCUL SÉCURISÉ DES COMPTEURS "sectionsCount"
   ═══════════════════════════════════════════════════════════════════
   Contexte (audit du 24/12/2026, anomalie A-01) : les chapitres créés par
   quickAddSection avant la correction portent un compteur sectionsCount
   faux (0 au lieu de 1) → les matières concernées disparaissaient des
   vues « Mes matières » et du tableau de bord (filtre sectionsCount > 0).

   CE QUE FAIT CET OUTIL :
   1. MODE SIMULATION (par défaut — DRY-RUN, zéro écriture) :
      parcourt les utilisateurs (pagination), compte les documents RÉELS
      de chaque sous-collection sections (y compris les brouillons, qui
      sont bien présents dans le cahier) et compare au champ sectionsCount
      du chapitre. Journal des différences SANS donnée personnelle
      (uid tronqué, ids seulement — jamais de titre ni d'email).
   2. MODE APPLICATION (--apply --yes, DOUBLE autorisation explicite) :
      ✅ M1-r2 (revue DT) — l'application est TRANSACTIONNELLE : pour chaque
      chapitre en écart, le comptage réel est REFAIT AU MOMENT de l'écriture
      (relecture chapitre + sections dans la transaction). Le nombre mesuré
      pendant la simulation n'est JAMAIS appliqué tel quel — si des sections
      ont été créées/supprimées entre-temps (création instantanée, retente,
      suppression), c'est la valeur ACTUELLE qui est écrite et l'écart est
      signalé. Condition opérationnelle : n'appliquer que lorsque les comptes
      ciblés ne créent ni ne suppriment pas de sections (fenêtre calme,
      idéalement en limitant avec --uid). Aucun lancement automatique :
      cet outil ne s'exécute QUE si un opérateur le lance volontairement.

   UTILISATION :
     export FIREBASE_ADMIN_CREDENTIALS='{ ...service account json... }'
     node scripts/recount-sections.js                     # simulation globale
     node scripts/recount-sections.js --uid=UID1,UID2     # simulation ciblée
     node scripts/recount-sections.js --limit=200         # plafonner le parcours
     node scripts/recount-sections.js --apply --yes       # application RÉELLE
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const YES = args.includes('--yes');
// ✅ M1.1 — délai facultatif avant la phase d'application (TESTABILITÉ : permet
// d'injecter une création/suppression concurrente ENTRE la simulation et
// l'application, pour prouver que la transaction écrit bien la valeur ACTUELLE).
// Défaut 0 : comportement de production strictement inchangé.
// Usage : --apply-delay-ms=1500
const applyDelayMs = (() => {
  const a = args.find((x) => x.startsWith('--apply-delay-ms='));
  if (!a) return 0;
  const n = Number(a.slice('--apply-delay-ms='.length));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 60000) : 0;
})();
const uidFilter = (() => {
  const a = args.find((x) => x.startsWith('--uid='));
  if (!a) return null;
  return a.slice('--uid='.length).split(',').map((s) => s.trim()).filter(Boolean);
})();
const limitArg = (() => {
  const a = args.find((x) => x.startsWith('--limit='));
  return a ? Number(a.slice('--limit='.length)) || 0 : 0;
})();

function shortUid(uid) { return String(uid || '').slice(0, 8) + '…'; }

async function main() {
  if (APPLY && !YES) {
    console.error('✋ Mode application refusé : --apply exige aussi --yes (double autorisation explicite).');
    process.exit(2);
  }
  const credentials = process.env.FIREBASE_ADMIN_CREDENTIALS;
  if (!credentials || !credentials.trim()) {
    console.error('✋ FIREBASE_ADMIN_CREDENTIALS absent — rien à faire. (Aucun accès production depuis cet environnement.)');
    process.exit(2);
  }
  const serviceAccount = JSON.parse(credentials);
  const admin = require('firebase-admin');
  // ✅ M1.1 — projectId EXPLICITE (project_id du service account) : méthode
  // officielle pour connecter l'admin SDK à Firebase Emulator. En production
  // le comportement est IDENTIQUE (le SDK résolvait déjà ce même project_id).
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(serviceAccount), projectId: serviceAccount.project_id });
  const db = admin.firestore();

  console.log(`MODE : ${APPLY && YES ? '⚠️  APPLICATION RÉELLE (--apply --yes)' : 'SIMULATION (dry-run, zéro écriture)'}`);
  if (uidFilter) console.log(`Portée : ${uidFilter.length} utilisateur(s) explicitement sélectionné(s)`);
  if (limitArg) console.log(`Plafond : ${limitArg} utilisateurs max`);

  let scanned = 0;
  let chaptersChecked = 0;
  const diffs = [];
  let cursor = null;

  while (true) {
    let q = db.collection('users').orderBy('__name__').limit(300);
    if (uidFilter) {
      // Portée explicite : interrogation directe des utilisateurs demandés.
      for (const uid of uidFilter) await inspectUser(uid);
      break;
    }
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;
    for (const u of snap.docs) {
      await inspectUser(u.id);
      scanned++;
      if (limitArg && scanned >= limitArg) break;
    }
    if (limitArg && scanned >= limitArg) break;
    cursor = snap.docs[snap.docs.length - 1];
    if (snap.size < 300) break;
  }

  async function inspectUser(uid) {
    if (uidFilter && !uidFilter.includes(uid)) return;
    // ✅ M1.1 (défaut détecté par l'émulateur) — couverture COMPLÈTE :
    // (1) les docs matières existants (créés par le suivi d'étude) ET
    // (2) TOUTES les matières autorisées, MÊME sans document matière :
    // quickAddSection (v10.21) crée les chapitres directement sous
    // notebooks/{matière}/chapters SANS créer le document matière, et
    // getDashboard parcourt lui-même toutes les matières autorisées
    // (api/progress.js) — le recalcul doit couvrir au moins autant.
    // Liste alignée sur ALLOWED_SUBJECTS (api/progress.js, v8.47a) :
    // à maintenir en cas d'évolution des matières.
    const M11_SUBJECTS = ['mathematiques', 'physique', 'chimie', 'svt',
      'philosophie', 'histoire', 'geographie', 'anglais',
      'francais', 'informatique', 'technologie', 'economie',
      'espagnol', 'allemand', 'education_civique', 'arts'];
    const notebooksCol = db.collection('users').doc(uid).collection('notebooks');
    const notebooksSnap = await notebooksCol.get();
    const subjectRefs = notebooksSnap.docs.map((nb) => nb.ref);
    for (const s of M11_SUBJECTS) {
      if (!notebooksSnap.docs.some((nb) => nb.id === s)) subjectRefs.push(notebooksCol.doc(s));
    }
    for (const nb of subjectRefs) {
      const chaptersSnap = await nb.collection('chapters').get();
      for (const ch of chaptersSnap.docs) {
        chaptersChecked++;
        let real = 0;
        try {
          // ✅ M1 — comptage RÉEL par agrégation (brouillons inclus : ils font
          // partie du cahier). Repli sur size() si l'agrégation est indisponible.
          const agg = await ch.ref.collection('sections').count().get();
          real = Number(agg.data().count || 0);
        } catch (e) {
          const s = await ch.ref.collection('sections').get();
          real = s.size;
        }
        const stored = Number(ch.data()?.sectionsCount || 0);
        if (stored !== real) {
          diffs.push({ uid: shortUid(uid), fullUid: uid, subject: nb.id, chapterId: ch.id, stored, real, delta: real - stored });
          console.log(`  Δ utilisateur=${shortUid(uid)} matière=${nb.id} chapitre=${ch.id} compteur=${stored} réel=${real} écart=${real - stored}`);
        }
      }
    }
  }

  console.log('─────────────────────────────────────────────');
  console.log(`Utilisateurs parcourus : ${scanned}${uidFilter ? ` (+${uidFilter.length} ciblés)` : ''}`);
  console.log(`Chapitres vérifiés     : ${chaptersChecked}`);
  console.log(`Écarts détectés        : ${diffs.length}`);
  if (diffs.length) {
    const totalDelta = diffs.reduce((s, d) => s + d.delta, 0);
    console.log(`Somme des écarts       : ${totalDelta} (valeur réelle − valeur stockée)`);
    if (APPLY && YES) {
      console.log('Application TRANSACTIONNELLE (✅ M1-r2, revue DT) : le comptage réel est REFAIT à l instant de l écriture, pour chaque chapitre — le nombre de la simulation n est JAMAIS appliqué tel quel.');
      console.log('⚠️ Condition opérationnelle : n appliquer que lorsque les comptes ciblés ne créent ni ne suppriment pas de sections (fenêtre calme — ex. limiter avec --uid à des comptes hors activité). Même si un changement survient pendant l exécution, la transaction écrit la valeur ACTUELLE : aucune donnée obsolète n est appliquée.');
      if (applyDelayMs > 0) {
        console.log(`⏳ Délai de test avant application : ${applyDelayMs} ms (fenêtre pour injecter un changement concurrent — usage test uniquement).`);
        await new Promise((r) => setTimeout(r, applyDelayMs));
      }
      let fixed = 0;
      let moved = 0;
      let coherent = 0;
      for (const d of diffs) {
        const chRef = db.collection('users').doc(d.fullUid)
          .collection('notebooks').doc(d.subject)
          .collection('chapters').doc(d.chapterId);
        // ✅ M1-r2 — TRANSACTION : relecture du chapitre + recompte RÉEL des
        // sections AU MOMENT de l'écriture (les requêtes de lecture sont
        // supportées dans les transactions). Si des sections ont changé depuis
        // la simulation, c'est la valeur ACTUELLE qui est écrite — jamais le
        // nombre (potentiellement obsolète) mesuré pendant la simulation.
        const applied = await db.runTransaction(async (tx) => {
          const [chSnap, secsSnap] = await Promise.all([
            tx.get(chRef),
            tx.get(chRef.collection('sections'))
          ]);
          const realNow = secsSnap.size;
          const storedNow = Number(chSnap.data()?.sectionsCount || 0);
          if (storedNow === realNow) return { skip: true, realNow };
          tx.set(chRef, { sectionsCount: realNow }, { merge: true });
          return { skip: false, realNow };
        });
        if (applied.skip) {
          coherent++;
          console.log(`  = déjà cohérent : ${d.uid} ${d.subject}/${d.chapterId} (réel actuel=${applied.realNow}, l écart a été résolu entre-temps)`);
        } else {
          fixed++;
          if (applied.realNow !== d.real) {
            moved++;
            console.log(`  ✔ corrigé : ${d.uid} ${d.subject}/${d.chapterId} → ${applied.realNow} (l écart avait bougé depuis la simulation : ${d.real} → ${applied.realNow}, valeur ACTUELLE appliquée)`);
          } else {
            console.log(`  ✔ corrigé : ${d.uid} ${d.subject}/${d.chapterId} → ${applied.realNow}`);
          }
        }
      }
      console.log(`TERMINÉ : ${fixed} chapitre(s) corrigé(s), ${coherent} déjà cohérent(s)${moved ? `, ${moved} recompté(s) à la volée` : ''}.`);
    } else {
      console.log('Simulation terminée — AUCUNE écriture effectuée.');
      console.log('Pour appliquer : node scripts/recount-sections.js --apply --yes');
    }
  }
  process.exit(0);
}

main().catch((e) => { console.error('Échec :', e.message || e); process.exit(1); });
