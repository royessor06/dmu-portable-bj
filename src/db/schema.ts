import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ============================================================================
// Enums (DMU Portable Bénin — 8 rôles, 10 modules)
// ============================================================================
export const actorRoleEnum = pgEnum('actor_role', [
  'patient',
  'accueil',
  'infirmier',
  'medecin',
  'laborantin',
  'pharmacien',
  'admin_etablissement',
  'admin_national',
]);

export const establishmentTypeEnum = pgEnum('establishment_type', [
  'CNHU',
  'CHIC',
  'HOPITAL_ZONE',
  'CENTRE_SANTE',
  'CLINIQUE',
  'LABO',
  'PHARMACIE',
  'ADMINISTRATION',
]);

export const serviceCategoryEnum = pgEnum('service_category', [
  'CLINIQUE',
  'MEDICO_TECHNIQUE',
  'ADMIN',
]);

export const userStatusEnum = pgEnum('user_status', ['ACTIVE', 'SUSPENDED']);

export const bloodGroupEnum = pgEnum('blood_group', [
  'O+',
  'O-',
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
]);

export const sexEnum = pgEnum('sex', ['F', 'M']);

export const coverageTypeEnum = pgEnum('coverage_type', [
  'ARCH',
  'CNSS',
  'Mutuelle',
  'Aucune',
]);

export const severityEnum = pgEnum('allergy_severity', ['Critique', 'Modérée']);
export const activeStatusEnum = pgEnum('active_status', ['ACTIVE', 'INACTIVE']);
export const conditionStatusEnum = pgEnum('condition_status', ['ACTIVE', 'RESOLUE']);
export const historyTypeEnum = pgEnum('history_type', [
  'HOSPITALISATION',
  'CHIRURGIE',
  'ANTECEDENT',
]);
export const treatmentStatusEnum = pgEnum('treatment_status', [
  'En cours',
  'Passé',
  'Arrêté',
]);

export const episodePriorityEnum = pgEnum('episode_priority', [
  'URGENCE_VITALE',
  'CIRCUIT_STANDARD',
]);
export const episodeStatusEnum = pgEnum('episode_status', [
  'TRIAGE',
  'ATTENTE_CONSTANTES',
  'ATTENTE_MEDECIN',
  'EN_CONSULTATION',
  'CLOTURE',
]);

export const accessModeEnum = pgEnum('access_mode', ['OTP', 'BRIS_DE_GLACE']);
export const recordLockStatusEnum = pgEnum('record_lock_status', ['DRAFT', 'VALIDATED']);

export const prescriptionStatusEnum = pgEnum('prescription_status', [
  'ACTIVE',
  'PARTIELLE',
  'DELIVREE',
  'ANNULEE',
]);
export const dispensationStatusEnum = pgEnum('dispensation_status', [
  'COMPLETE',
  'PARTIELLE',
  'RUPTURE',
]);

export const labCategoryEnum = pgEnum('lab_category', [
  'Biologie',
  'Imagerie',
  'Analyse diverse',
]);
export const labOrderStatusEnum = pgEnum('lab_order_status', [
  'Demandé',
  'En cours',
  'Résultat disponible',
  'Annulé',
]);

export const documentEntityTypeEnum = pgEnum('document_entity_type', [
  'LAB_RESULT',
  'PRESCRIPTION',
  'CONSULTATION',
  'PATIENT_PHOTO',
]);

export const appointmentStatusEnum = pgEnum('appointment_status', [
  'Planifié',
  'Confirmé',
  'Honoré',
  'Annulé',
  'Absent',
]);

export const otpChannelEnum = pgEnum('otp_channel', ['IN_APP', 'SMS', 'EMAIL']);

export const notificationTypeEnum = pgEnum('notification_type', [
  'RESULTAT_LABO',
  'ORDONNANCE_DELIVREE',
  'RDV_RAPPEL',
  'ACCES_DOSSIER',
  'BRIS_DE_GLACE_ALERTE',
  'SYSTEME',
]);

export const auditModeEnum = pgEnum('audit_mode', [
  'QR_OFFLINE',
  'OTP',
  'BRIS_DE_GLACE',
  'MISE_A_JOUR_QR',
  'REVOCATION_OTP',
  'REVOCATION_ACCES',
  'RESULTAT_LABO',
  'DELIVRANCE_PHARMACIE',
  'CREATION_PATIENT',
  'ADMINISTRATION',
]);

export const signingKeyStatusEnum = pgEnum('signing_key_status', [
  'ACTIVE',
  'ROTATED',
  'REVOKED',
]);

export const syncStatusEnum = pgEnum('sync_status', ['PROCESSED', 'REJECTED']);

// ============================================================================
// Module 1 — Organisation, utilisateurs & habilitations
// ============================================================================
export const establishments = pgTable('establishments', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull().unique(),
  nom: text('nom').notNull().unique(),
  type: establishmentTypeEnum('type').notNull().default('HOPITAL_ZONE'),
  departement: text('departement').notNull().default('Atlantique'),
  commune: text('commune').notNull().default('Abomey-Calavi'),
  telephone: text('telephone'),
  actif: boolean('actif').notNull().default(true),
  createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
});

export const services = pgTable(
  'services',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    establishmentId: uuid('establishment_id')
      .notNull()
      .references(() => establishments.id, {onDelete: 'restrict'}),
    nom: text('nom').notNull(),
    categorie: serviceCategoryEnum('categorie').notNull().default('CLINIQUE'),
    actif: boolean('actif').notNull().default(true),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('services_est_nom_uidx').on(t.establishmentId, t.nom)],
);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  authUid: text('auth_uid').unique(), // Firebase Auth UID (Google Sign-In)
  email: text('email').unique(),
  phone: text('phone').unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash'), // scrypt hash (never exposed to browser)
  accountActivated: boolean('account_activated').notNull().default(false),
  status: userStatusEnum('status').notNull().default('ACTIVE'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', {withTimezone: true}),
  lastLoginAt: timestamp('last_login_at', {withTimezone: true}),
  createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
});

export const userAssignments = pgTable(
  'user_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'cascade'}),
    role: actorRoleEnum('role').notNull(),
    establishmentId: uuid('establishment_id').references(() => establishments.id, {
      onDelete: 'restrict',
    }),
    serviceId: uuid('service_id').references(() => services.id, {onDelete: 'set null'}),
    matricule: text('matricule').notNull().unique(),
    numeroOrdre: text('numero_ordre'),
    actif: boolean('actif').notNull().default(true),
    grantedByUserId: uuid('granted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    validFrom: timestamp('valid_from', {withTimezone: true}).notNull().defaultNow(),
    validUntil: timestamp('valid_until', {withTimezone: true}),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [
    index('user_assignments_user_idx').on(t.userId),
    index('user_assignments_est_role_idx').on(t.establishmentId, t.role),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'cascade'}),
    activeAssignmentId: uuid('active_assignment_id').references(() => userAssignments.id, {
      onDelete: 'set null',
    }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
    revokedAt: timestamp('revoked_at', {withTimezone: true}),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, {onDelete: 'cascade'}),
  tokenHash: text('token_hash').notNull().unique(),
  issuedByUserId: uuid('issued_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
  usedAt: timestamp('used_at', {withTimezone: true}),
  createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
});

export const accountInvitations = pgTable(
  'account_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'cascade'}),
    identifiant: text('identifiant').notNull(),
    targetKind: text('target_kind').notNull(), // 'patient' | 'staff'
    establishmentId: uuid('establishment_id').references(() => establishments.id, {
      onDelete: 'set null',
    }),
    codeHash: text('code_hash').notNull().unique(), // salted SHA-256 — never plaintext
    issuedByUserId: uuid('issued_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
    attemptsCount: integer('attempts_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    revokedAt: timestamp('revoked_at', {withTimezone: true}),
    usedAt: timestamp('used_at', {withTimezone: true}),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [
    index('account_invitations_ident_idx').on(t.identifiant),
    index('account_invitations_expires_idx').on(t.expiresAt),
  ],
);

// ============================================================================
// Module 2 — Patients & identité unique
// ============================================================================
export const patients = pgTable(
  'patients',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .unique()
      .references(() => users.id, {onDelete: 'set null'}),
    imu: text('imu').notNull().unique(),
    npi: text('npi').unique(),
    nom: text('nom').notNull(),
    prenom: text('prenom').notNull(),
    dateNaissance: text('date_naissance').notNull(), // YYYY-MM-DD
    sexe: sexEnum('sexe').notNull(),
    adresse: text('adresse').notNull().default(''),
    commune: text('commune').notNull().default(''),
    telephone: text('telephone').notNull().default(''),
    email: text('email'),
    groupeSanguin: bloodGroupEnum('groupe_sanguin').notNull(),
    photoUrl: text('photo_url').notNull().default(''),
    photoDocumentId: uuid('photo_document_id'),
    photoHash: text('photo_hash').notNull(),
    registeredEstablishmentId: uuid('registered_establishment_id').references(
      () => establishments.id,
      {onDelete: 'restrict'},
    ),
    accountActivated: boolean('account_activated').notNull().default(false),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [
    index('patients_nom_prenom_dob_idx').on(t.nom, t.prenom, t.dateNaissance),
    index('patients_est_idx').on(t.registeredEstablishmentId),
  ],
);

export const patientEmergencyContacts = pgTable(
  'patient_emergency_contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'cascade'}),
    priorityOrder: integer('priority_order').notNull().default(1),
    nom: text('nom').notNull(),
    telephone: text('telephone').notNull(),
    lien: text('lien').notNull(),
  },
  (t) => [index('patient_contacts_pat_idx').on(t.patientId)],
);

export const patientCoverages = pgTable(
  'patient_coverages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'cascade'}),
    type: coverageTypeEnum('type').notNull().default('Aucune'),
    numeroAssure: text('numero_assure').notNull().default(''),
    statut: text('statut').notNull().default('Actif'),
    validUntil: text('valid_until'),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('patient_coverages_pat_idx').on(t.patientId)],
);

// ============================================================================
// Module 3 — Dossier médical structuré (historisé, non supprimable)
// ============================================================================
export const patientAllergies = pgTable(
  'patient_allergies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    substance: text('substance').notNull(),
    codeCim10: text('code_cim10').notNull().default('Z88.9'),
    severite: severityEnum('severite').notNull().default('Critique'),
    statut: activeStatusEnum('statut').notNull().default('ACTIVE'),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('patient_allergies_pat_idx').on(t.patientId)],
);

export const patientChronicConditions = pgTable(
  'patient_chronic_conditions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    libelle: text('libelle').notNull(),
    codeCim10: text('code_cim10').notNull().default('R69'),
    statut: conditionStatusEnum('statut').notNull().default('ACTIVE'),
    diagnosedAt: text('diagnosed_at'),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('patient_conditions_pat_idx').on(t.patientId)],
);

export const patientVaccinations = pgTable(
  'patient_vaccinations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    vaccin: text('vaccin').notNull(),
    dose: text('dose'),
    lot: text('lot'),
    administeredAt: text('administered_at').notNull(),
    establishmentId: uuid('establishment_id').references(() => establishments.id, {
      onDelete: 'set null',
    }),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('patient_vaccines_pat_idx').on(t.patientId)],
);

export const patientMedicalHistory = pgTable(
  'patient_medical_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    type: historyTypeEnum('type').notNull(),
    libelle: text('libelle').notNull(),
    startDate: text('start_date'),
    endDate: text('end_date'),
    establishmentName: text('establishment_name'),
    summary: text('summary'),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('patient_history_pat_idx').on(t.patientId)],
);

export const patientTreatments = pgTable(
  'patient_treatments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    medicament: text('medicament').notNull(),
    posologie: text('posologie').notNull(),
    statut: treatmentStatusEnum('statut').notNull().default('En cours'),
    startedAt: timestamp('started_at', {withTimezone: true}).notNull().defaultNow(),
    endedAt: timestamp('ended_at', {withTimezone: true}),
    stopReason: text('stop_reason'),
    prescriptionItemId: uuid('prescription_item_id'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [index('patient_treatments_pat_idx').on(t.patientId)],
);

// ============================================================================
// Module 8 (part 1) — Consentements OTP & autorisations médecins (référencé par consultations)
// ============================================================================
export const otpConsents = pgTable(
  'otp_consents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    codeHash: text('code_hash').notNull(), // HMAC/SHA-256 — never plaintext
    channel: otpChannelEnum('channel').notNull().default('IN_APP'),
    expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
    attemptsCount: integer('attempts_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    revokedAt: timestamp('revoked_at', {withTimezone: true}),
    usedAt: timestamp('used_at', {withTimezone: true}),
    usedByUserId: uuid('used_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('otp_consents_pat_idx').on(t.patientId)],
);

// Module 9 (part 1) — Audit immuable append-only
export const auditLogs = pgTable(
  'audit_logs',
  {
    seqId: bigserial('seq_id', {mode: 'bigint'}).notNull().unique(),
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id').references(() => patients.id, {onDelete: 'restrict'}),
    actorUserId: uuid('actor_user_id').references(() => users.id, {onDelete: 'restrict'}),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    establishmentId: uuid('establishment_id').references(() => establishments.id, {
      onDelete: 'set null',
    }),
    establishmentName: text('establishment_name').notNull(),
    mode: auditModeEnum('mode').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull().default('PATIENT'),
    entityId: text('entity_id'),
    motif: text('motif').notNull(),
    ipAddress: text('ip_address'),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [
    index('audit_logs_pat_created_idx').on(t.patientId, t.createdAt),
    index('audit_logs_est_created_idx').on(t.establishmentId, t.createdAt),
    index('audit_logs_mode_idx').on(t.mode),
  ],
);

export const medicalAccessGrants = pgTable(
  'medical_access_grants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    doctorUserId: uuid('doctor_user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'restrict'}),
    establishmentId: uuid('establishment_id').references(() => establishments.id, {
      onDelete: 'restrict',
    }),
    mode: accessModeEnum('mode').notNull(),
    otpConsentId: uuid('otp_consent_id').references(() => otpConsents.id, {
      onDelete: 'set null',
    }),
    motif: text('motif').notNull(),
    auditLogId: uuid('audit_log_id')
      .notNull()
      .references(() => auditLogs.id, {onDelete: 'restrict'}),
    grantedAt: timestamp('granted_at', {withTimezone: true}).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
    revokedAt: timestamp('revoked_at', {withTimezone: true}),
    revokedByUserId: uuid('revoked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    index('access_grants_pat_doc_idx').on(t.patientId, t.doctorUserId),
    index('access_grants_expires_idx').on(t.expiresAt),
  ],
);

// ============================================================================
// Module 4 — Parcours de soins, constantes & consultations
// ============================================================================
export const careEpisodes = pgTable(
  'care_episodes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    episodeCode: text('episode_code').notNull().unique(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    establishmentId: uuid('establishment_id')
      .notNull()
      .references(() => establishments.id, {onDelete: 'restrict'}),
    serviceId: uuid('service_id').references(() => services.id, {onDelete: 'set null'}),
    priorite: episodePriorityEnum('priorite').notNull().default('CIRCUIT_STANDARD'),
    statut: episodeStatusEnum('statut').notNull().default('ATTENTE_CONSTANTES'),
    motifArrivee: text('motif_arrivee').notNull(),
    couvertureVerifiee: boolean('couverture_verifiee').notNull().default(false),
    triagedByUserId: uuid('triaged_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    triParNom: text('tri_par_nom').notNull(),
    arrivedAt: timestamp('arrived_at', {withTimezone: true}).notNull().defaultNow(),
    closedAt: timestamp('closed_at', {withTimezone: true}),
    clientRequestId: text('client_request_id').unique(),
  },
  (t) => [
    index('episodes_est_status_idx').on(t.establishmentId, t.statut),
    index('episodes_pat_arrived_idx').on(t.patientId, t.arrivedAt),
  ],
);

export const vitalSigns = pgTable(
  'vital_signs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    episodeId: uuid('episode_id')
      .notNull()
      .references(() => careEpisodes.id, {onDelete: 'restrict'}),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    infirmierNom: text('infirmier_nom').notNull(),
    taSystolique: integer('ta_systolique').notNull(),
    taDiastolique: integer('ta_diastolique').notNull(),
    temperature: numeric('temperature', {precision: 4, scale: 1}).notNull(),
    pouls: integer('pouls').notNull(),
    spo2: integer('spo2').notNull(),
    glycemie: numeric('glycemie', {precision: 4, scale: 2}).notNull(),
    poids: numeric('poids', {precision: 5, scale: 1}),
    taille: numeric('taille', {precision: 5, scale: 1}),
    motif: text('motif').notNull().default(''),
    criticalAlerts: jsonb('critical_alerts').$type<string[]>().notNull().default([]),
    entryDurationSec: integer('entry_duration_sec').notNull().default(0),
    recordedAt: timestamp('recorded_at', {withTimezone: true}).notNull().defaultNow(),
    clientRequestId: text('client_request_id').unique(),
  },
  (t) => [
    index('vitals_episode_idx').on(t.episodeId),
    index('vitals_pat_recorded_idx').on(t.patientId, t.recordedAt),
  ],
);

export const consultations = pgTable(
  'consultations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    episodeId: uuid('episode_id')
      .notNull()
      .references(() => careEpisodes.id, {onDelete: 'restrict'}),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    doctorUserId: uuid('doctor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    medecinNom: text('medecin_nom').notNull(),
    establishmentId: uuid('establishment_id')
      .notNull()
      .references(() => establishments.id, {onDelete: 'restrict'}),
    accessGrantId: uuid('access_grant_id')
      .notNull()
      .references(() => medicalAccessGrants.id, {onDelete: 'restrict'}),
    modeAcces: accessModeEnum('mode_acces').notNull(),
    motifBrisDeGlace: text('motif_bris_de_glace'),
    diagnostic: text('diagnostic').notNull(),
    codeCim10: text('code_cim10').notNull().default('R69'),
    observations: text('observations').notNull().default(''),
    transferNote: text('transfer_note'),
    statut: recordLockStatusEnum('statut').notNull().default('VALIDATED'),
    validatedAt: timestamp('validated_at', {withTimezone: true}).notNull().defaultNow(),
    clientRequestId: text('client_request_id').unique(),
  },
  (t) => [
    index('consultations_episode_idx').on(t.episodeId),
    index('consultations_pat_validated_idx').on(t.patientId, t.validatedAt),
  ],
);

export const consultationAddenda = pgTable('consultation_addenda', {
  id: uuid('id').defaultRandom().primaryKey(),
  consultationId: uuid('consultation_id')
    .notNull()
    .references(() => consultations.id, {onDelete: 'restrict'}),
  authorUserId: uuid('author_user_id')
    .notNull()
    .references(() => users.id, {onDelete: 'restrict'}),
  note: text('note').notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
});

// ============================================================================
// Module 5 — Prescriptions & pharmacie
// ============================================================================
export const prescriptions = pgTable(
  'prescriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    consultationId: uuid('consultation_id')
      .notNull()
      .references(() => consultations.id, {onDelete: 'restrict'}),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    prescriberUserId: uuid('prescriber_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    establishmentId: uuid('establishment_id')
      .notNull()
      .references(() => establishments.id, {onDelete: 'restrict'}),
    statut: prescriptionStatusEnum('statut').notNull().default('ACTIVE'),
    allergyOverrideReason: text('allergy_override_reason'),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('prescriptions_pat_status_idx').on(t.patientId, t.statut)],
);

export const prescriptionItems = pgTable(
  'prescription_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    prescriptionId: uuid('prescription_id')
      .notNull()
      .references(() => prescriptions.id, {onDelete: 'cascade'}),
    medicament: text('medicament').notNull(),
    dci: text('dci'),
    posologie: text('posologie').notNull(),
    duree: text('duree').notNull(),
    quantitePrescrite: integer('quantite_prescrite').notNull().default(1),
  },
  (t) => [index('prescription_items_rx_idx').on(t.prescriptionId)],
);

export const dispensations = pgTable(
  'dispensations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    prescriptionId: uuid('prescription_id')
      .notNull()
      .references(() => prescriptions.id, {onDelete: 'restrict'}),
    pharmacistUserId: uuid('pharmacist_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    pharmacienNom: text('pharmacien_nom').notNull(),
    establishmentId: uuid('establishment_id').references(() => establishments.id, {
      onDelete: 'set null',
    }),
    officine: text('officine').notNull(),
    statut: dispensationStatusEnum('statut').notNull().default('COMPLETE'),
    note: text('note'),
    dispensedAt: timestamp('dispensed_at', {withTimezone: true}).notNull().defaultNow(),
    clientRequestId: text('client_request_id').unique(),
  },
  (t) => [index('dispensations_rx_idx').on(t.prescriptionId)],
);

export const dispensationItems = pgTable('dispensation_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  dispensationId: uuid('dispensation_id')
    .notNull()
    .references(() => dispensations.id, {onDelete: 'cascade'}),
  prescriptionItemId: uuid('prescription_item_id')
    .notNull()
    .references(() => prescriptionItems.id, {onDelete: 'restrict'}),
  quantiteDelivree: integer('quantite_delivree').notNull().default(0),
  substitutedMedicament: text('substituted_medicament'),
  stockOut: boolean('stock_out').notNull().default(false),
});

// ============================================================================
// Module 6 — Laboratoire, imagerie & stockage privé
// ============================================================================
export const labOrders = pgTable(
  'lab_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderCode: text('order_code').notNull().unique(),
    episodeId: uuid('episode_id').references(() => careEpisodes.id, {onDelete: 'set null'}),
    consultationId: uuid('consultation_id').references(() => consultations.id, {
      onDelete: 'set null',
    }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    demandeParNom: text('demande_par_nom').notNull(),
    targetEstablishmentId: uuid('target_establishment_id').references(
      () => establishments.id,
      {onDelete: 'set null'},
    ),
    examen: text('examen').notNull(),
    categorie: labCategoryEnum('categorie').notNull().default('Biologie'),
    statut: labOrderStatusEnum('statut').notNull().default('Demandé'),
    requestedAt: timestamp('requested_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [
    index('lab_orders_pat_status_idx').on(t.patientId, t.statut),
    index('lab_orders_status_idx').on(t.statut),
  ],
);

export const labResults = pgTable('lab_results', {
  id: uuid('id').defaultRandom().primaryKey(),
  labOrderId: uuid('lab_order_id')
    .notNull()
    .unique()
    .references(() => labOrders.id, {onDelete: 'restrict'}),
  labUserId: uuid('lab_user_id').references(() => users.id, {onDelete: 'set null'}),
  laborantinNom: text('laborantin_nom').notNull(),
  resultat: text('resultat').notNull(),
  conclusion: text('conclusion'),
  abnormalFlag: boolean('abnormal_flag').notNull().default(false),
  statut: recordLockStatusEnum('statut').notNull().default('VALIDATED'),
  validatedAt: timestamp('validated_at', {withTimezone: true}).notNull().defaultNow(),
  addendumOfId: uuid('addendum_of_id'),
});

export const medicalDocuments = pgTable(
  'medical_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    entityType: documentEntityTypeEnum('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256Hash: text('sha256_hash').notNull(),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    retentionUntil: timestamp('retention_until', {withTimezone: true}),
    uploadedAt: timestamp('uploaded_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (t) => [index('medical_docs_pat_idx').on(t.patientId)],
);

// ============================================================================
// Module 7 — Rendez-vous
// ============================================================================
export const appointments = pgTable(
  'appointments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    appointmentCode: text('appointment_code').notNull().unique(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    establishmentId: uuid('establishment_id')
      .notNull()
      .references(() => establishments.id, {onDelete: 'restrict'}),
    serviceId: uuid('service_id').references(() => services.id, {onDelete: 'set null'}),
    serviceName: text('service_name').notNull(),
    doctorUserId: uuid('doctor_user_id').references(() => users.id, {onDelete: 'set null'}),
    medecinNom: text('medecin_nom').notNull(),
    scheduledAt: timestamp('scheduled_at', {withTimezone: true}).notNull(),
    motif: text('motif').notNull(),
    statut: appointmentStatusEnum('statut').notNull().default('Planifié'),
    cancelReason: text('cancel_reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    creeParNom: text('cree_par_nom').notNull(),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
    clientRequestId: text('client_request_id').unique(),
  },
  (t) => [
    index('appointments_pat_sched_idx').on(t.patientId, t.scheduledAt),
    index('appointments_est_sched_idx').on(t.establishmentId, t.scheduledAt),
  ],
);

// ============================================================================
// Module 8 (part 2) — Notifications
// ============================================================================
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, {onDelete: 'cascade'}),
    patientId: uuid('patient_id').references(() => patients.id, {onDelete: 'cascade'}),
    type: notificationTypeEnum('type').notNull(),
    channel: otpChannelEnum('channel').notNull().default('IN_APP'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    deliveryStatus: text('delivery_status').notNull().default('SENT'),
    sentAt: timestamp('sent_at', {withTimezone: true}).notNull().defaultNow(),
    readAt: timestamp('read_at', {withTimezone: true}),
  },
  (t) => [
    index('notifications_user_read_idx').on(t.userId, t.readAt),
    index('notifications_pat_idx').on(t.patientId),
  ],
);

// ============================================================================
// Module 9 (part 2) — Signature QR serveur & synchronisation hors ligne
// ============================================================================
export const signingKeys = pgTable('signing_keys', {
  kid: text('kid').primaryKey(),
  publicJwk: jsonb('public_jwk').$type<JsonWebKey>().notNull(),
  privateKeyRef: text('private_key_ref').notNull(), // env/secret reference, never returned to clients
  status: signingKeyStatusEnum('status').notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', {withTimezone: true}),
});

export const qrCards = pgTable(
  'qr_cards',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, {onDelete: 'restrict'}),
    version: integer('version').notNull().default(1),
    kid: text('kid')
      .notNull()
      .references(() => signingKeys.kid, {onDelete: 'restrict'}),
    payloadHash: text('payload_hash').notNull(),
    issuedAt: timestamp('issued_at', {withTimezone: true}).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
    revokedAt: timestamp('revoked_at', {withTimezone: true}),
  },
  (t) => [index('qr_cards_pat_idx').on(t.patientId)],
);

export const syncOperations = pgTable('sync_operations', {
  clientRequestId: text('client_request_id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, {onDelete: 'set null'}),
  deviceId: text('device_id'),
  operationType: text('operation_type').notNull(),
  status: syncStatusEnum('status').notNull().default('PROCESSED'),
  reason: text('reason'),
  processedAt: timestamp('processed_at', {withTimezone: true}).notNull().defaultNow(),
});
