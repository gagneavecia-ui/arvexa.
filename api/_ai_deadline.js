/*! api/_ai_deadline.js — mission 6 (C7) — ÉCHÉANCE GLOBALE DES CASCADES IA
================================================================
Problème : une fonction Vercel est tuée à sa maxDuration — si la cascade de
fournisseurs dépasse ce budget, le remboursement du crédit (qui arrive APRÈS
les appels IA) n'est jamais exécuté : l'élève est débité sans service.

Solution : chaque parcours IA crée une échéance UNIQUE au début du handler :
  · totalMs   : budget GLOBAL strictement inférieur à la maxDuration réelle
                (arv.js : maxDuration 60 → budget 50 s) ;
  · reserveMs : temps TOUJOURS réservé à la fin (Firestore, remboursements,
                réponse HTTP) — jamais consommé par un appel IA ;
  · perCallMaxMs : plafond d'un appel fournisseur ;
  · minUsableMs  : on ne démarre PAS un nouveau fournisseur si le temps
                disponible ne permet plus de le terminer proprement.

Utilisation :
  const deadline = createAiDeadline({ totalMs: 50000, reserveMs: 8000 });
  for (const provider of providers) {
    if (!deadline.canStartNext()) break;      // plus rien de démarrable
    const budget = deadline.budgetForNext();  // temps accordé à CET appel
    await callProvider(provider, ..., budget); // annulé à l'échéance
  }
  // même en échec total, il reste ≥ reserveMs pour rembourser et répondre.

Module PUR et testable : le temps est injecté via opts.clock (tests : six
scénarios de la mission — premier fournisseur en échec, deux dépassements,
tous indisponibles, réussite secondaire, échéance atteinte, remboursement
protégé).
================================================================ */
'use strict';

function createAiDeadline(opts = {}) {
  const totalMs = Math.max(1000, Math.floor(Number(opts.totalMs) || 50000));
  const reserveMs = Math.max(0, Math.floor(Number(opts.reserveMs) || 8000));
  const perCallMaxMs = Math.max(500, Math.floor(Number(opts.perCallMaxMs) || 25000));
  const minUsableMs = Math.max(0, Math.floor(Number(opts.minUsableMs) || 4000));
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const startedAt = clock();

  function elapsed() { return Math.max(0, clock() - startedAt); }
  function remaining() { return Math.max(0, totalMs - elapsed()); }
  /* Temps encore utilisable pour un appel IA (la réserve finale n'y touche jamais) */
  function usable() { return Math.max(0, remaining() - reserveMs); }
  /* Budget accordé au prochain appel : plafonné au temps réellement restant */
  function budgetForNext() { return Math.max(0, Math.min(perCallMaxMs, usable())); }
  /* Un fournisseur ne démarre que s'il peut être terminé proprement */
  function canStartNext() { return budgetForNext() >= minUsableMs; }

  return {
    startedAt, totalMs, reserveMs, perCallMaxMs, minUsableMs,
    elapsed, remaining, usable, budgetForNext, canStartNext
  };
}

module.exports = { createAiDeadline };
