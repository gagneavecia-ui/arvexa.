# ARVEXA School

Ce dossier est la livraison destinée à Vercel/Firebase. Il contient une seule copie du site, les pages frontend, les routes API, les règles Firebase et les assets nécessaires.

## Points principaux

- Auth Firebase avec persistence locale.
- Page `auth-choice.html` pour distinguer inscription et connexion sans deviner le statut du visiteur.
- Dashboard et pages privées protégés après résolution de l'état Auth.
- API IA côté serveur uniquement.
- Quota et statut Premium vérifiés côté serveur.
- Cache des sujets et résultats dans Firestore.
- Planificateur Premium via `planificateur.html` et `/api/planner`.
- Règles Firestore et Storage incluses.

## Tests (audit v10.16)

```bash
npm test
```

Suite Node.js native (`node:test`, aucun framework externe) : garde de réponse unique des API (fin des `ERR_HTTP_HEADERS_SENT`), délai 55 s + annulation des appels IA, sécurité du rescan SasPay (CRON_SECRET, grâce « creating »), moteur de crédits par page, validation des réponses IA (QCM / carte mentale), verrouillage admin de `/api/health`, cohérence des 28 pages du Service Worker, protections v10.4 des règles Firestore, configuration Vercel.

Vérification statique des pages et des liens :

```bash
node scripts/check-pages.mjs
```

## Variables d'environnement

La liste complète et à jour des variables réellement utilisées (Firebase, SasPay, CRON_SECRET, Kado, Cloudflare, Groq, OpenRouter, Gemini, Mistral, Telegram, APP_ORIGIN…) est documentée dans `.env.example` — sans aucune valeur réelle.

À noter (v10.16) :

- `CRON_SECRET` est désormais **obligatoire en production** : sans elle, le rescan quotidien des paiements SasPay (`GET /api/verifier-paiement`, planifié par le cron Vercel de `vercel.json`) refuse de s'exécuter (503).
- Le déploiement des règles Firestore via `GET /api/health?deployrules=1` a été **retiré** (403) : les diagnostics avancés de `/api/health` exigent un jeton Firebase d'administrateur vérifié côté serveur ; le déploiement des règles redevient une opération manuelle du propriétaire.

## Sécurité

Ne committe jamais `.env`, un compte de service Firebase, une clé IA, un fichier `.pem` ou un fichier `.key`. Les secrets doivent rester dans Vercel Environment Variables.
