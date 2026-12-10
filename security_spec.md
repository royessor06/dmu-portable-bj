# Spécification de Sécurité Firestore — DMU Portable Bénin

## 1. Invariants de données

1. **Isolation stricte des dossiers et PII (`patients`)** : Un dossier patient ne peut être lu, listé, créé ou mis à jour que par son propriétaire (`ownerId == request.auth.uid`) avec email vérifié (`request.auth.token.email_verified == true`), ou par un administrateur déclaré dans `/admins/{uid}`. Aucune lecture globale `isSignedIn()` n'est autorisée.
2. **Intégrité relationnelle (`episodes`, `otpConsents`, `auditLogs`)** : Aucun épisode, consentement OTP ou événement d'audit ne peut être créé sans que le document parent `/patients/{patientId}` existe et appartienne au même `ownerId`.
3. **Verrouillage des états terminaux** : Un épisode dont `statut == 'CLOTURE'` et un consentement OTP dont `revoked == true || used == true` ne peuvent plus être modifiés côté client (hors administrateur).
4. **Journal d'audit immuable (`auditLogs`)** : Les journaux d'audit sont strictement *append-only* (`allow update, delete: if false;`).
5. **Intégrité temporelle & anti-empoisonnement** : Tous les horodatages `createdAt` / `updatedAt` sont validés via `request.time`. Tous les IDs respectent `^[a-zA-Z0-9_\-]+$` et toutes les chaînes/listes sont bornées en taille.

## 2. Les 12 charges malveillantes ("Dirty Dozen")

1. **Usurpation d'identité (`ownerId` falsifié)** : Création d'un document `patients` avec `ownerId != request.auth.uid`. → Rejeté (`PERMISSION_DENIED`).
2. **Champ fantôme ("Shadow Update")** : Ajout d'un champ non autorisé `isVerified: true` lors de la création ou mise à jour d'un patient. → Rejeté par `keys().hasOnly(...)` / `affectedKeys().hasOnly(...)`.
3. **Escalade de privilèges (`role: "admin"` sur `/users/{uid}`)** : Tentative d'ajouter un champ `role` ou `isAdmin` dans `/users/{uid}`. → Rejeté.
4. **Email non vérifié** : Écriture par un utilisateur avec `email_verified: false`. → Rejeté.
5. **Lecture PII par un tiers** : Requête `get` ou `list` sur `/patients` par un utilisateur authentifié non propriétaire. → Rejeté.
6. **Requête `list` sans filtre propriétaire** : Requête `collection('patients')` sans clause `where('ownerId', '==', uid)`. → Rejeté par `allow list` vérifiant `resource.data.ownerId == request.auth.uid`.
7. **Épisode orphelin** : Création d'un document `episodes` référençant un `patientId` inexistant ou appartenant à un autre utilisateur. → Rejeté par `exists()` + `get()`.
8. **Court-circuit d'état terminal** : Tentative de réouverture ou modification d'un épisode déjà `CLOTURE`. → Rejeté.
9. **Altération du journal d'audit** : Tentative de `update` ou `delete` sur `/auditLogs/{auditId}`. → Rejeté (`if false`).
10. **Réutilisation d'OTP révoqué** : Tentative de passer `used: true` sur un OTP déjà `revoked: true`. → Rejeté.
11. **Empoisonnement d'ID ou dépassement de taille** : ID contenant `/` ou `> 128` caractères, ou liste `allergies` > 20 éléments / chaîne `motif` > 400 caractères. → Rejeté.
12. **Falsification d'horodatage (`createdAt`)** : Envoi d'une date arbitraire à la place de `request.time`. → Rejeté.
