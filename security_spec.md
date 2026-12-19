# Security Specification — DMU Portable Bénin (Multi-User RBAC)

## 1. Data Invariants
1. **Zero Self-Assigned Roles**: Roles (`patient`, `accueil`, `infirmier`, `medecin`, `laborantin`, `pharmacien`, `admin_etablissement`, `admin_national`) live exclusively in `/authorizations/{authEmail}` and `/admins/{uid}`. Users can never create or elevate their own authorization document.
2. **Establishment Isolation for Local Admins**: An `admin_etablissement` can only manage staff, authorizations, and supervision records strictly belonging to their own `etablissement`, and can never grant or edit `admin_national`.
3. **Patient Read-Only Clinical History**: A `patient` can only read their own record (`imu == auth.identifiant`) and can only update `telephone`, `adresse`, `contactsUrgence`, `derniereMaj`, `updatedAt`. They cannot alter allergies, pathologies, treatments, or blood group.
4. **Atomic Clinical Access Grants (OTP / Bris de Glace)**: A `medecin` creating or renewing an `/accessGrants/{grantId}` document MUST atomically create a corresponding immutable `/auditLogs/{auditId}` entry in the same Firestore batch (`existsAfter`). Closing a consultation or modifying clinical patient history requires an active unexpired `/accessGrants/GRANT-{imu}-{doctorUid}`.
5. **Immutable Validated Consultations & Pharmacy Confinement**: Once an episode reaches `statut == 'CLOTURE'`, diagnosis and prescription items cannot be altered or deleted. A `pharmacien` can only append `delivrancePharmacie` while proving `consultation.id`, `consultation.diagnostic`, and `consultation.ordonnance` remain unchanged.
6. **Immutable Append-Only Audit Chain**: `/auditLogs/{auditId}` forbids `update` and `delete` for every actor, including national administrators.
7. **Verified Identity & Strict Timestamps**: Every authenticated read/write requires `request.auth.token.email_verified == true`. All `createdAt`/`updatedAt` timestamps must equal `request.time`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Self-Privilege Escalation**: Non-admin user tries to create `/authorizations/attacker@example.com` with `role: "admin_national"`.
2. **Cross-Establishment Admin Spoof**: `admin_etablissement` at CHIC tries to grant a doctor role at CNHU-HKM.
3. **Unverified Admin Email Spoof**: Caller claims `email: "savyroyessor@gmail.com"` with `email_verified: false`.
4. **Patient Medical History Tampering**: Patient tries to remove `"Pénicilline"` from their own `allergies` array.
5. **Cross-Patient PII Read**: Patient `IMU-BJ-2026-004819` tries to read `patients/IMU-BJ-2026-007312`.
6. **Receptionist Diagnosis Injection**: `accueil` tries to update `allergies` or `antecedentsComplets` on a patient document.
7. **Unlogged Bris de Glace**: `medecin` tries to create `/accessGrants/GRANT-IMU-BJ-2026-004819-doc1` without creating the referenced `/auditLogs/{auditLogId}` in the same batch.
8. **Doctor Clinical Write Without Access Grant**: `medecin` tries to close a consultation on `/episodes/{id}` without an active `/accessGrants` doc.
9. **Pharmacist Diagnosis Tampering**: `pharmacien` modifies `consultation.diagnostic` while submitting `delivrancePharmacie`.
10. **Shadow Field Injection**: Authenticated user appends `isAdmin: true` or `bypassAudit: true` to a `patients` or `users` write.
11. **Audit Log Deletion / Mutation**: National admin tries to `update` or `delete` an entry in `/auditLogs/{id}`.
12. **Path / ID Poisoning & Timestamp Forgery**: Caller writes an oversized ID (>128 chars) or backdates `createdAt` instead of `request.time`.
