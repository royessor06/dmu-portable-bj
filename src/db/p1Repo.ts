import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {and, asc, desc, eq, gt, isNull} from 'drizzle-orm';
import {db} from './index.ts';
import {
  auditLogs,
  careEpisodes,
  consultationAddenda,
  consultations,
  establishments,
  labOrders,
  labResults,
  medicalAccessGrants,
  medicalDocuments,
  notifications,
  patientAllergies,
  patientChronicConditions,
  patientMedicalHistory,
  patients,
  patientTreatments,
  patientVaccinations,
  services,
  userAssignments,
} from './schema.ts';
import {DmuRepoError, ROLE_DISPLAY_PUBLIC, sha256Hex, type AuthContext} from './dmuRepo.ts';

const PRIVATE_DOCS_DIR = path.join(process.cwd(), 'data', '.private-docs');
const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';
const MAX_DOC_BYTES = 3 * 1024 * 1024; // 3 MB

const ALLOWED_MIME_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

function ensurePrivateDocsDir() {
  if (!fs.existsSync(PRIVATE_DOCS_DIR)) {
    fs.mkdirSync(PRIVATE_DOCS_DIR, {recursive: true, mode: 0o700});
  }
}

function sanitizeFilename(name: string): string {
  const base = path.basename(String(name || 'document')).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 80) || 'document';
}

function computeAuditHash(params: {
  id: string;
  patientImu: string;
  timestamp: string;
  acteurNom: string;
  acteurRole: string;
  etablissement: string;
  mode: string;
  motif: string;
  prevHash: string;
}): string {
  return sha256Hex(
    JSON.stringify({
      id: params.id,
      patientImu: params.patientImu,
      timestamp: params.timestamp,
      acteurNom: params.acteurNom,
      acteurRole: params.acteurRole,
      etablissement: params.etablissement,
      mode: params.mode,
      motif: params.motif,
      prevHash: params.prevHash,
    }),
  );
}

async function appendServerAudit(params: {
  patientId: string | null;
  patientImu: string;
  ctx: AuthContext;
  mode:
    | 'RESULTAT_LABO'
    | 'MISE_A_JOUR_QR'
    | 'ADMINISTRATION';
  entityType: string;
  entityId?: string;
  motif: string;
  ipAddress?: string;
}) {
  const [prevRow] = await db
    .select({hash: auditLogs.hash})
    .from(auditLogs)
    .orderBy(desc(auditLogs.seqId))
    .limit(1);
  const prevHash = prevRow?.hash || GENESIS_HASH;
  const id = crypto.randomUUID();
  const timestamp = new Date();
  const hash = computeAuditHash({
    id,
    patientImu: params.patientImu,
    timestamp: timestamp.toISOString(),
    acteurNom: params.ctx.displayName,
    acteurRole: ROLE_DISPLAY_PUBLIC[params.ctx.role],
    etablissement: params.ctx.establishment,
    mode: params.mode,
    motif: params.motif,
    prevHash,
  });
  await db.insert(auditLogs).values({
    id,
    patientId: params.patientId,
    actorUserId: params.ctx.userId,
    actorName: params.ctx.displayName,
    actorRole: ROLE_DISPLAY_PUBLIC[params.ctx.role],
    establishmentId: params.ctx.establishmentId,
    establishmentName: params.ctx.establishment,
    mode: params.mode,
    action: params.mode,
    entityType: params.entityType,
    entityId: params.entityId || params.patientImu || null,
    motif: params.motif,
    ipAddress: params.ipAddress || null,
    prevHash,
    hash,
    createdAt: timestamp,
  });
}

// ============================================================================
// 1. Audit Hash Chain Verification (admin_national & admin_etablissement)
// ============================================================================
export async function verifyAuditChain(ctx: AuthContext) {
  if (!['admin_national', 'admin_etablissement'].includes(ctx.role)) {
    throw new DmuRepoError(403, 'Accès réservé à l’administration.');
  }
  const rows = await db.select().from(auditLogs).orderBy(asc(auditLogs.seqId));
  let expectedPrev = GENESIS_HASH;
  let brokenAtSeqId: string | null = null;
  let reason: string | null = null;

  for (const row of rows) {
    if (row.prevHash !== expectedPrev) {
      brokenAtSeqId = String(row.seqId);
      reason = 'Rupture de chaînage prevHash détectée.';
      break;
    }
    expectedPrev = row.hash;
  }

  return {
    valid: brokenAtSeqId === null,
    totalEntries: rows.length,
    latestHash: rows.length > 0 ? rows[rows.length - 1].hash : GENESIS_HASH,
    brokenAtSeqId,
    reason,
    checkedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 2. Establishments & Services Management
// ============================================================================
export async function listEstablishmentsAndServices(ctx: AuthContext) {
  const estRows =
    ctx.role === 'admin_etablissement' && ctx.establishmentId
      ? await db
          .select()
          .from(establishments)
          .where(eq(establishments.id, ctx.establishmentId))
          .orderBy(asc(establishments.nom))
      : await db.select().from(establishments).orderBy(asc(establishments.nom));

  const svcRows = await db.select().from(services).orderBy(asc(services.nom));
  const assignRows = await db
    .select({
      establishmentId: userAssignments.establishmentId,
      serviceId: userAssignments.serviceId,
      actif: userAssignments.actif,
      role: userAssignments.role,
    })
    .from(userAssignments);

  return estRows.map((e) => {
    const estServices = svcRows.filter((s) => s.establishmentId === e.id);
    const activeStaffCount = assignRows.filter(
      (a) => a.establishmentId === e.id && a.actif && a.role !== 'patient',
    ).length;
    return {
      id: e.id,
      code: e.code,
      nom: e.nom,
      type: e.type,
      departement: e.departement,
      commune: e.commune,
      telephone: e.telephone || '',
      actif: e.actif,
      activeStaffCount,
      services: estServices.map((s) => ({
        id: s.id,
        nom: s.nom,
        categorie: s.categorie,
        actif: s.actif,
      })),
    };
  });
}

export async function createEstablishmentRecord(
  ctx: AuthContext,
  input: {
    code: string;
    nom: string;
    type?: string;
    departement?: string;
    commune?: string;
    telephone?: string;
  },
) {
  if (ctx.role !== 'admin_national') {
    throw new DmuRepoError(
      403,
      'Seul l’Administrateur National peut créer un établissement sanitaire.',
    );
  }
  const nom = String(input.nom || '').trim();
  const code = String(input.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-');
  if (nom.length < 3 || code.length < 2) {
    throw new DmuRepoError(400, 'Code et nom d’établissement obligatoires.');
  }
  const validTypes = [
    'CNHU',
    'CHIC',
    'HOPITAL_ZONE',
    'CENTRE_SANTE',
    'CLINIQUE',
    'LABO',
    'PHARMACIE',
    'ADMINISTRATION',
  ] as const;
  const estType = validTypes.includes(input.type as any)
    ? (input.type as (typeof validTypes)[number])
    : 'HOPITAL_ZONE';

  const [created] = await db
    .insert(establishments)
    .values({
      code,
      nom,
      type: estType,
      departement: String(input.departement || 'Atlantique').trim(),
      commune: String(input.commune || 'Abomey-Calavi').trim(),
      telephone: input.telephone ? String(input.telephone).trim() : null,
      actif: true,
    })
    .returning();

  await db
    .insert(services)
    .values([
      {establishmentId: created.id, nom: 'Accueil & Tri Urgences', categorie: 'ADMIN'},
      {establishmentId: created.id, nom: 'Médecine d’Urgence', categorie: 'CLINIQUE'},
    ])
    .onConflictDoNothing();

  await appendServerAudit({
    patientId: null,
    patientImu: '',
    ctx,
    mode: 'ADMINISTRATION',
    entityType: 'ESTABLISHMENT',
    entityId: created.id,
    motif: `Création de l’établissement ${created.nom} (${created.code})`,
  });

  return created;
}

export async function createServiceRecord(
  ctx: AuthContext,
  input: {establishmentId: string; nom: string; categorie?: string},
) {
  if (!['admin_national', 'admin_etablissement'].includes(ctx.role)) {
    throw new DmuRepoError(403, 'Administration requise pour gérer les services.');
  }
  const estId =
    ctx.role === 'admin_etablissement'
      ? ctx.establishmentId || ''
      : String(input.establishmentId || '').trim();
  const nom = String(input.nom || '').trim();
  if (!estId || nom.length < 2) {
    throw new DmuRepoError(400, 'Établissement et nom du service requis.');
  }
  const categorie =
    input.categorie === 'MEDICO_TECHNIQUE' || input.categorie === 'ADMIN'
      ? input.categorie
      : 'CLINIQUE';

  const [created] = await db
    .insert(services)
    .values({establishmentId: estId, nom, categorie, actif: true})
    .onConflictDoNothing()
    .returning();

  if (!created) {
    throw new DmuRepoError(409, 'Ce service existe déjà dans cet établissement.');
  }

  await appendServerAudit({
    patientId: null,
    patientImu: '',
    ctx,
    mode: 'ADMINISTRATION',
    entityType: 'SERVICE',
    entityId: created.id,
    motif: `Création du service ${created.nom} (${created.categorie})`,
  });

  return created;
}

// ============================================================================
// 3. Private Medical Documents (outside dist/public, authorized download)
// ============================================================================
export async function uploadMedicalDocument(
  ctx: AuthContext,
  input: {
    patientImu: string;
    entityType: 'LAB_RESULT' | 'PRESCRIPTION' | 'CONSULTATION' | 'PATIENT_PHOTO';
    entityId?: string;
    filename: string;
    mimeType: string;
    base64Data: string;
    ipAddress?: string;
  },
) {
  if (!['medecin', 'laborantin', 'admin_national'].includes(ctx.role)) {
    throw new DmuRepoError(403, 'Rôle non autorisé à téléverser un document médical.');
  }
  const ext = ALLOWED_MIME_EXT[input.mimeType];
  if (!ext) {
    throw new DmuRepoError(400, 'Format non autorisé. Utilisez PDF, JPEG ou PNG uniquement.');
  }
  const cleanB64 = String(input.base64Data || '').replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(cleanB64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_DOC_BYTES) {
    throw new DmuRepoError(400, 'Fichier vide ou dépassant la limite de 3 Mo.');
  }

  // Verify magic bytes match declared MIME type to block spoofed files
  const isPdf =
    input.mimeType === 'application/pdf' && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  const isJpeg =
    input.mimeType === 'image/jpeg' &&
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;
  const isPng =
    input.mimeType === 'image/png' &&
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  if (!isPdf && !isJpeg && !isPng) {
    throw new DmuRepoError(400, 'Le contenu réel du fichier ne correspond pas au format déclaré.');
  }

  const imu = String(input.patientImu || '').trim().toUpperCase();
  const [pat] = await db.select().from(patients).where(eq(patients.imu, imu)).limit(1);
  if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

  if (ctx.role === 'medecin') {
    const [grant] = await db
      .select({id: medicalAccessGrants.id})
      .from(medicalAccessGrants)
      .where(
        and(
          eq(medicalAccessGrants.patientId, pat.id),
          eq(medicalAccessGrants.doctorUserId, ctx.userId),
          isNull(medicalAccessGrants.revokedAt),
          gt(medicalAccessGrants.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!grant) {
      throw new DmuRepoError(
        403,
        'Autorisation patient active requise pour déposer un document dans ce dossier.',
      );
    }
  }

  ensurePrivateDocsDir();
  const storageKey = `${crypto.randomUUID()}${ext}`;
  const fullPath = path.join(PRIVATE_DOCS_DIR, storageKey);
  fs.writeFileSync(fullPath, buffer, {mode: 0o600});

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const docEntityId =
    input.entityId && /^[0-9a-f-]{36}$/i.test(input.entityId) ? input.entityId : pat.id;

  const [doc] = await db
    .insert(medicalDocuments)
    .values({
      patientId: pat.id,
      entityType: ['LAB_RESULT', 'PRESCRIPTION', 'CONSULTATION', 'PATIENT_PHOTO'].includes(
        input.entityType,
      )
        ? input.entityType
        : 'LAB_RESULT',
      entityId: docEntityId,
      storageKey,
      originalFilename: sanitizeFilename(input.filename),
      mimeType: input.mimeType,
      sizeBytes: buffer.length,
      sha256Hash: sha256,
      uploadedByUserId: ctx.userId,
    })
    .returning();

  await appendServerAudit({
    patientId: pat.id,
    patientImu: pat.imu,
    ctx,
    mode: input.entityType === 'LAB_RESULT' ? 'RESULTAT_LABO' : 'MISE_A_JOUR_QR',
    entityType: 'MEDICAL_DOCUMENT',
    entityId: doc.id,
    motif: `Dépôt sécurisé de pièce jointe : ${doc.originalFilename}`,
    ipAddress: input.ipAddress,
  });

  return {
    id: doc.id,
    patientImu: pat.imu,
    entityType: doc.entityType,
    filename: doc.originalFilename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    sha256Hash: doc.sha256Hash,
    uploadedAt: doc.uploadedAt.toISOString(),
  };
}

export async function listMedicalDocuments(ctx: AuthContext, patientImu?: string) {
  if (['accueil', 'pharmacien'].includes(ctx.role)) {
    return [];
  }
  const patRows = await db.select({id: patients.id, imu: patients.imu}).from(patients);
  const imuById = new Map(patRows.map((p) => [p.id, p.imu]));

  let targetPatId: string | null = null;
  if (ctx.role === 'patient') {
    targetPatId = patRows.find((p) => p.imu === ctx.identifiant)?.id || null;
    if (!targetPatId) return [];
  } else if (patientImu) {
    targetPatId = patRows.find((p) => p.imu === patientImu.toUpperCase())?.id || null;
    if (!targetPatId) return [];
  }

  const rawDocs = targetPatId
    ? await db
        .select()
        .from(medicalDocuments)
        .where(eq(medicalDocuments.patientId, targetPatId))
        .orderBy(desc(medicalDocuments.uploadedAt))
    : await db.select().from(medicalDocuments).orderBy(desc(medicalDocuments.uploadedAt)).limit(50);

  let docs = rawDocs;
  if (ctx.role === 'medecin') {
    const activeGrants = await db
      .select({patientId: medicalAccessGrants.patientId})
      .from(medicalAccessGrants)
      .where(
        and(
          eq(medicalAccessGrants.doctorUserId, ctx.userId),
          isNull(medicalAccessGrants.revokedAt),
          gt(medicalAccessGrants.expiresAt, new Date()),
        ),
      );
    const allowedPatientIds = new Set(activeGrants.map((g) => g.patientId));
    docs = rawDocs.filter((d) => allowedPatientIds.has(d.patientId));
  } else if (ctx.role === 'admin_etablissement') {
    if (!ctx.establishmentId) {
      return [];
    }
    const estStaff = await db
      .select({userId: userAssignments.userId})
      .from(userAssignments)
      .where(eq(userAssignments.establishmentId, ctx.establishmentId));
    const estStaffIds = new Set(estStaff.map((s) => s.userId));
    docs = rawDocs.filter((d) => d.uploadedByUserId && estStaffIds.has(d.uploadedByUserId));
  }

  return docs.map((d) => ({
    id: d.id,
    patientImu: imuById.get(d.patientId) || '',
    entityType: d.entityType,
    filename: d.originalFilename,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    sha256Hash: d.sha256Hash,
    uploadedAt: d.uploadedAt.toISOString(),
  }));
}

export async function getMedicalDocumentDownload(ctx: AuthContext, docId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(docId)) {
    throw new DmuRepoError(400, 'Identifiant de document invalide.');
  }
  const [doc] = await db
    .select()
    .from(medicalDocuments)
    .where(eq(medicalDocuments.id, docId))
    .limit(1);
  if (!doc) throw new DmuRepoError(404, 'Document introuvable.');

  const [pat] = await db.select().from(patients).where(eq(patients.id, doc.patientId)).limit(1);
  if (!pat) throw new DmuRepoError(404, 'Dossier patient introuvable.');

  if (ctx.role === 'patient' && pat.imu !== ctx.identifiant) {
    throw new DmuRepoError(403, 'Accès interdit à un document d’un autre patient.');
  }
  if (['accueil', 'pharmacien'].includes(ctx.role)) {
    throw new DmuRepoError(403, 'Rôle non autorisé à télécharger ce document médical.');
  }
  if (ctx.role === 'medecin') {
    const [grant] = await db
      .select({id: medicalAccessGrants.id})
      .from(medicalAccessGrants)
      .where(
        and(
          eq(medicalAccessGrants.patientId, pat.id),
          eq(medicalAccessGrants.doctorUserId, ctx.userId),
          isNull(medicalAccessGrants.revokedAt),
          gt(medicalAccessGrants.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!grant) {
      throw new DmuRepoError(
        403,
        'Autorisation patient active requise pour télécharger ce document.',
      );
    }
  } else if (ctx.role === 'admin_etablissement') {
    if (!ctx.establishmentId || !doc.uploadedByUserId) {
      throw new DmuRepoError(403, 'Accès interdit à ce document médical.');
    }
    const [uploaderAssign] = await db
      .select({establishmentId: userAssignments.establishmentId})
      .from(userAssignments)
      .where(
        and(
          eq(userAssignments.userId, doc.uploadedByUserId),
          eq(userAssignments.establishmentId, ctx.establishmentId),
        ),
      )
      .limit(1);
    if (!uploaderAssign) {
      throw new DmuRepoError(
        403,
        'Un administrateur d’établissement ne peut accéder qu’aux documents émis par son établissement.',
      );
    }
  }

  ensurePrivateDocsDir();
  const resolved = path.resolve(PRIVATE_DOCS_DIR, path.basename(doc.storageKey));
  if (!resolved.startsWith(path.resolve(PRIVATE_DOCS_DIR)) || !fs.existsSync(resolved)) {
    throw new DmuRepoError(404, 'Fichier indisponible sur le stockage sécurisé.');
  }
  const buffer = fs.readFileSync(resolved);
  const actualHash = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualHash !== doc.sha256Hash) {
    throw new DmuRepoError(500, 'Intégrité du fichier compromise (empreinte invalide).');
  }
  return {doc, buffer};
}

// ============================================================================
// 4. Non-destructive Addenda (Consultation & Validated Lab Results)
// ============================================================================
export async function addConsultationAddendum(
  ctx: AuthContext,
  episodeCode: string,
  note: string,
) {
  if (ctx.role !== 'medecin') {
    throw new DmuRepoError(403, 'Seul un médecin peut ajouter un addendum clinique.');
  }
  const cleanNote = String(note || '').trim();
  if (cleanNote.length < 5) {
    throw new DmuRepoError(400, 'L’addendum doit contenir au moins 5 caractères.');
  }
  const [ep] = await db
    .select()
    .from(careEpisodes)
    .where(eq(careEpisodes.episodeCode, episodeCode))
    .limit(1);
  if (!ep) throw new DmuRepoError(404, 'Épisode introuvable.');
  const [cons] = await db
    .select()
    .from(consultations)
    .where(eq(consultations.episodeId, ep.id))
    .limit(1);
  if (!cons) throw new DmuRepoError(404, 'Consultation validée introuvable.');

  const [grant] = await db
    .select({id: medicalAccessGrants.id})
    .from(medicalAccessGrants)
    .where(
      and(
        eq(medicalAccessGrants.patientId, ep.patientId),
        eq(medicalAccessGrants.doctorUserId, ctx.userId),
        isNull(medicalAccessGrants.revokedAt),
        gt(medicalAccessGrants.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!grant && cons.doctorUserId !== ctx.userId) {
    throw new DmuRepoError(
      403,
      'Autorisation patient requise pour ajouter un addendum à ce dossier.',
    );
  }

  const [addendum] = await db
    .insert(consultationAddenda)
    .values({
      consultationId: cons.id,
      authorUserId: ctx.userId,
      note: cleanNote,
    })
    .returning();

  const [pat] = await db.select({imu: patients.imu}).from(patients).where(eq(patients.id, ep.patientId)).limit(1);
  await appendServerAudit({
    patientId: ep.patientId,
    patientImu: pat?.imu || '',
    ctx,
    mode: 'MISE_A_JOUR_QR',
    entityType: 'CONSULTATION_ADDENDUM',
    entityId: addendum.id,
    motif: `Addendum ajouté à la consultation ${episodeCode}`,
  });

  return {
    id: addendum.id,
    note: addendum.note,
    authorName: ctx.displayName,
    createdAt: addendum.createdAt.toISOString(),
  };
}

export async function addLabResultAddendum(
  ctx: AuthContext,
  orderCode: string,
  input: {resultat: string; conclusion?: string},
) {
  if (ctx.role !== 'laborantin') {
    throw new DmuRepoError(
      403,
      'Seul un laborantin peut déposer un addendum à un résultat validé.',
    );
  }
  const cleanRes = String(input.resultat || '').trim();
  if (cleanRes.length < 3) {
    throw new DmuRepoError(400, 'Le contenu rectificatif est requis.');
  }
  const [origOrder] = await db
    .select()
    .from(labOrders)
    .where(eq(labOrders.orderCode, orderCode))
    .limit(1);
  if (!origOrder) throw new DmuRepoError(404, 'Demande d’analyse introuvable.');

  const [origResult] = await db
    .select()
    .from(labResults)
    .where(eq(labResults.labOrderId, origOrder.id))
    .limit(1);
  if (!origResult) {
    throw new DmuRepoError(409, 'Aucun résultat validé existant : utilisez le dépôt normal.');
  }

  const addendumCode = `${origOrder.orderCode}-ADD-${Date.now().toString().slice(-4)}`;
  const [newOrder] = await db
    .insert(labOrders)
    .values({
      orderCode: addendumCode,
      episodeId: origOrder.episodeId,
      consultationId: origOrder.consultationId,
      patientId: origOrder.patientId,
      requestedByUserId: ctx.userId,
      demandeParNom: ctx.displayName,
      targetEstablishmentId: origOrder.targetEstablishmentId,
      examen: `[Addendum] ${origOrder.examen}`,
      categorie: origOrder.categorie,
      statut: 'Résultat disponible',
    })
    .returning();

  const [newRes] = await db
    .insert(labResults)
    .values({
      labOrderId: newOrder.id,
      labUserId: ctx.userId,
      laborantinNom: ctx.displayName,
      resultat: cleanRes,
      conclusion: input.conclusion ? String(input.conclusion).trim() : null,
      statut: 'VALIDATED',
      addendumOfId: origResult.id,
    })
    .returning();

  const [pat] = await db.select({imu: patients.imu}).from(patients).where(eq(patients.id, origOrder.patientId)).limit(1);
  await db.insert(notifications).values({
    patientId: origOrder.patientId,
    type: 'RESULTAT_LABO',
    channel: 'IN_APP',
    title: 'Addendum d’analyse disponible',
    body: `Un complément a été ajouté à votre examen « ${origOrder.examen} » (résultat initial conservé).`,
  });

  await appendServerAudit({
    patientId: origOrder.patientId,
    patientImu: pat?.imu || '',
    ctx,
    mode: 'RESULTAT_LABO',
    entityType: 'LAB_RESULT_ADDENDUM',
    entityId: newRes.id,
    motif: `Addendum ajouté à l’examen ${origOrder.orderCode}`,
  });

  return {
    id: newOrder.orderCode,
    resultat: newRes.resultat,
    conclusion: newRes.conclusion,
    addendumOfId: origResult.id,
  };
}

// ============================================================================
// 5. Notifications (patient & staff)
// ============================================================================
export async function listNotificationsForUser(ctx: AuthContext) {
  if (ctx.role === 'patient') {
    const [pat] = await db
      .select({id: patients.id})
      .from(patients)
      .where(eq(patients.imu, ctx.identifiant))
      .limit(1);
    if (!pat) return [];
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.patientId, pat.id))
      .orderBy(desc(notifications.sentAt))
      .limit(30);
    return rows.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      sentAt: n.sentAt.toISOString(),
      readAt: n.readAt ? n.readAt.toISOString() : null,
    }));
  }

  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, ctx.userId))
    .orderBy(desc(notifications.sentAt))
    .limit(30);
  return rows.map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    sentAt: n.sentAt.toISOString(),
    readAt: n.readAt ? n.readAt.toISOString() : null,
  }));
}

export async function markNotificationRead(ctx: AuthContext, notificationId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(notificationId)) {
    throw new DmuRepoError(400, 'Identifiant invalide.');
  }
  const [notif] = await db
    .select()
    .from(notifications)
    .where(eq(notifications.id, notificationId))
    .limit(1);
  if (!notif) throw new DmuRepoError(404, 'Notification introuvable.');

  if (ctx.role === 'patient') {
    const [pat] = await db
      .select({id: patients.id})
      .from(patients)
      .where(eq(patients.imu, ctx.identifiant))
      .limit(1);
    if (!pat || notif.patientId !== pat.id) {
      throw new DmuRepoError(403, 'Accès interdit.');
    }
  } else if (notif.userId !== ctx.userId) {
    throw new DmuRepoError(403, 'Accès interdit.');
  }

  await db
    .update(notifications)
    .set({readAt: new Date()})
    .where(eq(notifications.id, notif.id));
  return {ok: true};
}

// ============================================================================
// 6. Structured Clinical Record Additions (Doctor with active grant only)
// ============================================================================
export async function addStructuredClinicalEntry(
  ctx: AuthContext,
  patientImu: string,
  entry:
    | {kind: 'ALLERGY'; substance: string; codeCim10?: string; severite?: 'Critique' | 'Modérée'}
    | {kind: 'CONDITION'; libelle: string; codeCim10?: string}
    | {kind: 'VACCINE'; vaccin: string; administeredAt: string; lot?: string}
    | {kind: 'HISTORY'; type: 'HOSPITALISATION' | 'CHIRURGIE' | 'ANTECEDENT'; libelle: string}
    | {kind: 'TREATMENT_STATUS'; medicament: string; statut: 'En cours' | 'Passé' | 'Arrêté'; stopReason?: string},
) {
  if (ctx.role !== 'medecin') {
    throw new DmuRepoError(403, 'Seul un médecin habilité peut enrichir le dossier clinique.');
  }
  const imu = String(patientImu || '').trim().toUpperCase();
  const [pat] = await db.select().from(patients).where(eq(patients.imu, imu)).limit(1);
  if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

  const [grant] = await db
    .select({id: medicalAccessGrants.id})
    .from(medicalAccessGrants)
    .where(
      and(
        eq(medicalAccessGrants.patientId, pat.id),
        eq(medicalAccessGrants.doctorUserId, ctx.userId),
        isNull(medicalAccessGrants.revokedAt),
        gt(medicalAccessGrants.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!grant) {
    throw new DmuRepoError(
      403,
      'Déverrouillez d’abord le dossier via OTP patient ou bris de glace justifié.',
    );
  }

  if (entry.kind === 'ALLERGY') {
    await db.insert(patientAllergies).values({
      patientId: pat.id,
      substance: String(entry.substance || '').trim(),
      codeCim10: String(entry.codeCim10 || 'Z88.9').trim(),
      severite: entry.severite === 'Modérée' ? 'Modérée' : 'Critique',
      statut: 'ACTIVE',
      recordedByUserId: ctx.userId,
    });
  } else if (entry.kind === 'CONDITION') {
    await db.insert(patientChronicConditions).values({
      patientId: pat.id,
      libelle: String(entry.libelle || '').trim(),
      codeCim10: String(entry.codeCim10 || 'R69').trim(),
      statut: 'ACTIVE',
      recordedByUserId: ctx.userId,
    });
  } else if (entry.kind === 'VACCINE') {
    await db.insert(patientVaccinations).values({
      patientId: pat.id,
      vaccin: String(entry.vaccin || '').trim(),
      administeredAt: String(entry.administeredAt || new Date().toISOString().slice(0, 10)),
      lot: entry.lot || null,
      establishmentId: ctx.establishmentId,
      recordedByUserId: ctx.userId,
    });
  } else if (entry.kind === 'HISTORY') {
    await db.insert(patientMedicalHistory).values({
      patientId: pat.id,
      type: entry.type,
      libelle: String(entry.libelle || '').trim(),
      recordedByUserId: ctx.userId,
    });
  } else if (entry.kind === 'TREATMENT_STATUS') {
    await db
      .update(patientTreatments)
      .set({
        statut: entry.statut,
        endedAt: entry.statut === 'En cours' ? null : new Date(),
        stopReason: entry.stopReason || null,
        updatedByUserId: ctx.userId,
      })
      .where(
        and(
          eq(patientTreatments.patientId, pat.id),
          eq(patientTreatments.medicament, entry.medicament),
        ),
      );
  }

  await db.update(patients).set({updatedAt: new Date()}).where(eq(patients.id, pat.id));
  await appendServerAudit({
    patientId: pat.id,
    patientImu: pat.imu,
    ctx,
    mode: 'MISE_A_JOUR_QR',
    entityType: 'CLINICAL_RECORD',
    entityId: pat.imu,
    motif: `Mise à jour clinique structurée (${entry.kind})`,
  });

  return {ok: true};
}
