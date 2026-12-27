# DMU Portable Bénin

Application web médicale full-stack (React, TypeScript, Tailwind CSS, Express, PostgreSQL + Drizzle ORM, Firebase Auth pour la connexion Google) permettant la gestion du **Dossier Médical d’Urgence** et de la **carte d’urgence QR** signée côté serveur (ES256).

## Architecture

- **Frontend** : React 19 + TypeScript + Vite + Tailwind CSS (`src/`)
- **Backend** : Express + TypeScript (`server.ts`, `src/db/`)
- **Base de données unique** : PostgreSQL (via Drizzle ORM — `src/db/schema.ts`, `src/db/dmuRepo.ts`, `src/db/p1Repo.ts`). Firestore n’est plus utilisé.
- **Authentification** :
  - Identifiant + mot de passe haché (`scrypt`) avec activation obligatoire par **code d’invitation à usage unique** généré par un administrateur, expirant et stocké haché (`account_invitations`).
  - Connexion Google via **Firebase Auth** (vérification du jeton ID côté serveur via `firebase-admin/auth`, rôles et autorisations stockés dans PostgreSQL).
- **8 rôles métier** : Patient, Agent d’accueil, Infirmier, Médecin, Laborantin, Pharmacien, Administrateur d’établissement, Administrateur national.

## Sécurité

- **Aucune revendication libre de l’administrateur national** : `DMU_ADMIN_PASSCODE` est requis côté serveur (`503` si absent, `403` si `setupCode` invalide).
- **Annuaire non exposé** : `GET /api/auth/bootstrap-status` ne renvoie aucun identifiant ni liste de comptes.
- **Signature QR exclusivement côté serveur** (`src/db/qrSigner.ts`, ES256 P-256). Aucune clé privée ni signature dans le navigateur. Hors ligne, l’application réutilise uniquement le dernier QR signé par le serveur.
- **Contenu QR v2.0 minimal (urgence vitale uniquement)** : IMU, nom, prénom, date de naissance, sexe, groupe sanguin, allergies et 1 contact d’urgence principal (sans photo hash, pathologies, traitements ni couverture administrative).
- **Stockage hors ligne chiffré** (`src/lib/offlineStore.ts`) : aucun dossier médical en clair dans `localStorage`. Le cache hors ligne utilise **IndexedDB** chiffré en **AES-256-GCM** (clé dérivée par PBKDF2-SHA256 en mémoire uniquement, effacée à la déconnexion et à l’expiration de session).
- **Service Worker (`public/sw.js`)** : ne met en cache **aucune donnée médicale**, aucune route `/api/*` et aucune requête portant un en-tête `Authorization`.
- **Traçabilité** : journal d’audit chaîné par empreinte SHA-256.

## Variables d’environnement

Copier `.env.example` et renseigner les valeurs côté serveur (ne jamais commiter de secret) :

- `DMU_ADMIN_PASSCODE` : code serveur requis pour la première configuration de l’administrateur national (`ADM-NAT-01`).
- `DMU_SESSION_SECRET` : secret (min. 16 caractères) utilisé pour HMAC des codes OTP et signature de session.
- `DMU_QR_SIGNING_PRIVATE_JWK` : clé privée ECDSA P-256 au format JWK JSON pour la signature QR serveur (optionnel en développement local).
- `DMU_BOOTSTRAP_NATIONAL_ADMIN_EMAIL` : adresse e-mail Google vérifiée associée au compte administrateur national (optionnel).

## Scripts utiles

```bash
npm install        # Installer les dépendances
npm run dev        # Démarrer le serveur Express + Vite (port 3000)
npm run build      # Compiler le frontend Vite dans dist/
npm run lint       # Vérifier les types TypeScript (tsc --noEmit)
npm start          # Démarrer en production (tsx server.ts)
```
