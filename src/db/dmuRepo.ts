import crypto from 'node:crypto';
import type {DecodedIdToken} from 'firebase-admin/auth';
import {and, asc, desc, eq, gt, inArray, isNull, or} from 'drizzle-orm';
import {db} from './index.ts';
import {
  accountInvitations,
  appointments,
  auditLogs,
  careEpisodes,
  consultationAddenda,
  consultations,
  dispensations,
  establishments,
  labOrders,
  labResults,
  medicalAccessGrants,
  notifications,
  otpConsents,
  patientAllergies,
  patientChronicConditions,
  patientCoverages,
  patientEmergencyContacts,
  patientMedicalHistory,
  patients,
  patientTreatments,
  patientVaccinations,
  prescriptionItems,
  prescriptions,
  services,
  sessions,
  syncOperations,
  userAssignments,
  users,
  vitalSigns,
} from './schema.ts';
import {ensureEstablishmentByName, ensureService, getBootstrapNationalAdminEmail} from './seed.ts';

export type ActorRole =
  | 'patient'
  | 'accueil'
  | 'infirmier'
  | 'medecin'
  | 'laborantin'
  | 'pharmacien'
  | 'admin_etablissement'
  | 'admin_national';

export interface AuthContext {
  sessionId?: string;
  userId: string;
  assignmentId: string;
  identifiant: string;
  role: ActorRole;
  displayName: string;
  establishmentId: string | null;
  establishment: string;
  authMode: 'password' | 'firebase';
}

export class DmuRepoError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, options?: {code?: string; cause?: unknown}) {
    super(message, options?.cause ? {cause: options.cause} : undefined);
    this.status = status;
    this.code = options?.code;
  }
}

export const ROLE_DISPLAY_PUBLIC: Record<ActorRole, string> = {
  patient: 'Patient',
  accueil: 'Agent d’accueil',
  infirmier: 'Infirmier(ère)',
  medecin: 'Médecin',
  laborantin: 'Laborantin(e)',
  pharmacien: 'Pharmacien(ne)',
  admin_etablissement: 'Admin. Établissement',
  admin_national: 'Admin. National',
};

const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const ACCESS_GRANT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const OTP_TTL_MS = 15 * 60 * 1000; // 15 minutes

const OTP_HMAC_SECRET =
  process.env['DMU_SESSION_SECRET'] && process.env['DMU_SESSION_SECRET'].trim().length >= 16
    ? process.env['DMU_SESSION_SECRET'].trim()
    : crypto.randomBytes(32).toString('hex');

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hashOtpCode(patientImu: string, code: string): string {
  return crypto
    .createHmac('sha256', OTP_HMAC_SECRET)
    .update(`${patientImu.toUpperCase()}:${code.trim()}`)
    .digest('hex');
}

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_INVITE_TTL_HOURS = 48;

function normalizeInvitationCode(code: string): string {
  return String(code || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}

function generateRawInvitationCode(): string {
  let raw = '';
  for (let i = 0; i < 12; i++) {
    raw += INVITE_ALPHABET[crypto.randomInt(0, INVITE_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function hashInvitationCode(identifiant: string, rawCode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const norm = normalizeInvitationCode(rawCode);
  const digest = crypto
    .createHash('sha256')
    .update(`DMU-INVITE:${salt}:${identifiant.toUpperCase()}:${norm}`)
    .digest('hex');
  return `inv1$${salt}$${digest}`;
}

function verifyInvitationCodeHash(
  identifiant: string,
  providedCode: string,
  storedHash: string,
): boolean {
  if (!storedHash.startsWith('inv1$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const norm = normalizeInvitationCode(providedCode);
  if (norm.length < 8) return false;
  const actualHex = crypto
    .createHash('sha256')
    .update(`DMU-INVITE:${salt}:${identifiant.toUpperCase()}:${norm}`)
    .digest('hex');
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(actualHex, 'hex');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plain: string, storedHash?: string | null): boolean {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.startsWith('scrypt$')) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(plain, salt, 64);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function getEnvAdminPasscode(): string {
  const raw = process.env['DMU_ADMIN_PASSCODE'];
  return typeof raw === 'string' && raw.trim().length >= 6 ? raw.trim() : '';
}

function verifyEnvPasscode(plain: string, envPasscode: string): boolean {
  const a = crypto.createHash('sha256').update(plain).digest();
  const b = crypto.createHash('sha256').update(envPasscode).digest();
  return crypto.timingSafeEqual(a, b);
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

function wrapDbError(err: unknown, fallbackMessage: string): never {
  if (err instanceof DmuRepoError) throw err;
  console.error('[DMU DB Error]:', err);
  throw new DmuRepoError(500, fallbackMessage, {cause: err});
}

// ============================================================================
// Sessions & Authentication (password + Firebase Google Sign-In unified)
// ============================================================================
export async function createDbSession(params: {
  userId: string;
  assignmentId: string;
  ipAddress?: string;
  userAgent?: string;
}): Promise<string> {
  try {
    const rawToken = `dmu_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await db.insert(sessions).values({
      userId: params.userId,
      activeAssignmentId: params.assignmentId,
      tokenHash,
      expiresAt,
      ipAddress: params.ipAddress || null,
      userAgent: params.userAgent || null,
    });
    return rawToken;
  } catch (err) {
    wrapDbError(err, 'Impossible de créer la session sécurisée.');
  }
}

export async function revokeDbSession(token: string): Promise<void> {
  try {
    const tokenHash = sha256Hex(token);
    await db
      .update(sessions)
      .set({revokedAt: new Date()})
      .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)));
  } catch (err) {
    console.error('[DMU DB Error] revokeDbSession:', err);
  }
}

export async function resolvePasswordSession(token: string): Promise<AuthContext | null> {
  if (!token || !token.startsWith('dmu_')) return null;
  try {
    const tokenHash = sha256Hex(token);
    const now = new Date();
    const rows = await db
      .select({
        sessionId: sessions.id,
        userId: users.id,
        displayName: users.displayName,
        userStatus: users.status,
        assignmentId: userAssignments.id,
        identifiant: userAssignments.matricule,
        role: userAssignments.role,
        assignActif: userAssignments.actif,
        establishmentId: userAssignments.establishmentId,
        establishmentName: establishments.nom,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .innerJoin(userAssignments, eq(sessions.activeAssignmentId, userAssignments.id))
      .leftJoin(establishments, eq(userAssignments.establishmentId, establishments.id))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, now),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row || row.userStatus !== 'ACTIVE' || !row.assignActif) return null;

    return {
      sessionId: row.sessionId,
      userId: row.userId,
      assignmentId: row.assignmentId,
      identifiant: row.identifiant,
      role: row.role as ActorRole,
      displayName: row.displayName,
      establishmentId: row.establishmentId,
      establishment: row.establishmentName || 'Ministère de la Santé (PDSN)',
      authMode: 'password',
    };
  } catch (err) {
    console.error('[DMU DB Error] resolvePasswordSession:', err);
    return null;
  }
}

export async function resolveFirebaseAuthContext(
  decoded: DecodedIdToken,
): Promise<AuthContext | null> {
  try {
    const email = (decoded.email || '').trim().toLowerCase();
    const uid = decoded.uid;

    // 1. Lookup by auth_uid first, then verified email
    let [userRow] = await db
      .select()
      .from(users)
      .where(eq(users.authUid, uid))
      .limit(1);

    if (!userRow && email) {
      [userRow] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (userRow && !userRow.authUid) {
        await db.update(users).set({authUid: uid, updatedAt: new Date()}).where(eq(users.id, userRow.id));
      }
    }

    // 2. Auto-bootstrap the designated national admin email if configured via env and missing
    const bootstrapAdminEmail = getBootstrapNationalAdminEmail();
    if (!userRow && bootstrapAdminEmail && email === bootstrapAdminEmail) {
      const pdsnId = await ensureEstablishmentByName('Ministère de la Santé (PDSN)');
      const svcId = await ensureService(pdsnId, 'Supervision Nationale', 'ADMIN');
      const [created] = await db
        .insert(users)
        .values({
          authUid: uid,
          email,
          displayName: decoded.name || 'Coordination Nationale DMU',
          accountActivated: true,
          status: 'ACTIVE',
        })
        .returning();
      await db
        .insert(userAssignments)
        .values({
          userId: created.id,
          role: 'admin_national',
          establishmentId: pdsnId,
          serviceId: svcId,
          matricule: 'ADM-NAT-01',
          actif: true,
        })
        .onConflictDoNothing({target: userAssignments.matricule});
      userRow = created;
    }

    if (!userRow || userRow.status !== 'ACTIVE') {
      return null;
    }

    const assignRows = await db
      .select({
        assignmentId: userAssignments.id,
        identifiant: userAssignments.matricule,
        role: userAssignments.role,
        establishmentId: userAssignments.establishmentId,
        establishmentName: establishments.nom,
        actif: userAssignments.actif,
      })
      .from(userAssignments)
      .leftJoin(establishments, eq(userAssignments.establishmentId, establishments.id))
      .where(and(eq(userAssignments.userId, userRow.id), eq(userAssignments.actif, true)))
      .orderBy(desc(userAssignments.createdAt));

    if (assignRows.length === 0) return null;

    // Prioritize highest-privilege active assignment deterministically (never client-chosen!)
    const roleRank: Record<string, number> = {
      admin_national: 8,
      admin_etablissement: 7,
      medecin: 6,
      pharmacien: 5,
      laborantin: 4,
      infirmier: 3,
      accueil: 2,
      patient: 1,
    };
    assignRows.sort((a, b) => (roleRank[b.role] || 0) - (roleRank[a.role] || 0));
    const chosen = assignRows[0];

    await db.update(users).set({lastLoginAt: new Date()}).where(eq(users.id, userRow.id));

    return {
      userId: userRow.id,
      assignmentId: chosen.assignmentId,
      identifiant: chosen.identifiant,
      role: chosen.role as ActorRole,
      displayName: userRow.displayName,
      establishmentId: chosen.establishmentId,
      establishment: chosen.establishmentName || 'CHIC d’Abomey-Calavi',
      authMode: 'firebase',
    };
  } catch (err) {
    console.error('[DMU DB Error] resolveFirebaseAuthContext:', err);
    return null;
  }
}

export async function getBootstrapStatus() {
  try {
    const envAdminConfigured = getEnvAdminPasscode().length > 0;
    const natRows = await db
      .select({
        passwordHash: users.passwordHash,
      })
      .from(userAssignments)
      .innerJoin(users, eq(userAssignments.userId, users.id))
      .where(eq(userAssignments.matricule, 'ADM-NAT-01'))
      .limit(1);

    const adminClaimed = Boolean(natRows[0]?.passwordHash);

    return {
      envAdminConfigured,
      adminClaimed,
      needsFirstRunAdminSetup: false,
    };
  } catch (err) {
    wrapDbError(err, 'Impossible de lire le statut d’initialisation.');
  }
}

export async function claimNationalAdmin(
  params: {motDePasse: string; setupCode?: string},
  ip?: string,
  userAgent?: string,
) {
  const envPasscode = getEnvAdminPasscode();
  if (!envPasscode) {
    throw new DmuRepoError(
      503,
      'La configuration initiale nécessite la variable serveur DMU_ADMIN_PASSCODE. Aucune revendication libre n’est autorisée.',
    );
  }
  const setupCode = typeof params.setupCode === 'string' ? params.setupCode.trim() : '';
  if (!setupCode || !verifyEnvPasscode(setupCode, envPasscode)) {
    throw new DmuRepoError(
      403,
      'Code de configuration serveur invalide.',
    );
  }
  const motDePasse = params.motDePasse;
  if (typeof motDePasse !== 'string' || motDePasse.length < 8) {
    throw new DmuRepoError(
      400,
      'Le mot de passe administrateur doit contenir au moins 8 caractères.',
    );
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          userId: users.id,
          displayName: users.displayName,
          passwordHash: users.passwordHash,
          assignmentId: userAssignments.id,
          establishmentName: establishments.nom,
        })
        .from(userAssignments)
        .innerJoin(users, eq(userAssignments.userId, users.id))
        .leftJoin(establishments, eq(userAssignments.establishmentId, establishments.id))
        .where(eq(userAssignments.matricule, 'ADM-NAT-01'))
        .limit(1);

      if (!row) {
        throw new DmuRepoError(500, 'Compte administrateur national introuvable.');
      }
      if (row.passwordHash) {
        throw new DmuRepoError(
          409,
          'L’accès Administrateur National a déjà été configuré. Utilisez la connexion habituelle.',
        );
      }

      await tx
        .update(users)
        .set({
          passwordHash: hashPassword(motDePasse),
          accountActivated: true,
          updatedAt: new Date(),
        })
        .where(eq(users.id, row.userId));

      return row;
    });

    const token = await createDbSession({
      userId: result.userId,
      assignmentId: result.assignmentId,
      ipAddress: ip,
      userAgent,
    });

    return {
      claimed: true,
      token,
      session: {
        role: 'admin_national' as ActorRole,
        displayName: result.displayName,
        identifier: 'ADM-NAT-01',
        establishment: result.establishmentName || 'Ministère de la Santé (PDSN)',
      },
    };
  } catch (err) {
    wrapDbError(err, 'Erreur lors de la configuration du compte administrateur.');
  }
}

export async function checkPreregistered(identifiant: string) {
  const q = String(identifiant || '').trim().toUpperCase();
  if (!q) throw new DmuRepoError(400, 'Identifiant requis.');
  try {
    const [pat] = await db
      .select({
        imu: patients.imu,
        accountActivated: patients.accountActivated,
        passwordHash: users.passwordHash,
      })
      .from(patients)
      .leftJoin(users, eq(patients.userId, users.id))
      .where(eq(patients.imu, q))
      .limit(1);

    if (pat) {
      return {
        found: true,
        kind: 'patient' as const,
        identifiant: pat.imu,
        compteActive: Boolean(pat.accountActivated && pat.passwordHash),
      };
    }

    const [stf] = await db
      .select({
        identifiant: userAssignments.matricule,
        role: userAssignments.role,
        accountActivated: users.accountActivated,
        passwordHash: users.passwordHash,
      })
      .from(userAssignments)
      .innerJoin(users, eq(userAssignments.userId, users.id))
      .where(and(eq(userAssignments.matricule, q), eq(userAssignments.actif, true)))
      .limit(1);

    if (stf) {
      const envActive = stf.identifiant === 'ADM-NAT-01' && getEnvAdminPasscode().length > 0;
      return {
        found: true,
        kind: 'staff' as const,
        identifiant: stf.identifiant,
        role: stf.role,
        compteActive: Boolean((stf.accountActivated && stf.passwordHash) || envActive),
      };
    }

    throw new DmuRepoError(
      404,
      'Identifiant introuvable. Votre dossier doit être pré-enregistré par un établissement de santé ou l’administration.',
    );
  } catch (err) {
    wrapDbError(err, 'Erreur lors de la vérification de l’identifiant.');
  }
}

export async function generateAccountInvitation(
  ctx: AuthContext,
  params: {identifiant: string; ttlHours?: number; ipAddress?: string},
) {
  if (!['admin_national', 'admin_etablissement'].includes(ctx.role)) {
    throw new DmuRepoError(
      403,
      'Seul un administrateur peut générer un code d’invitation d’activation.',
    );
  }
  const q = String(params.identifiant || '').trim().toUpperCase();
  if (!q) {
    throw new DmuRepoError(400, 'Identifiant patient ou matricule requis.');
  }
  const ttlHours = Math.min(Math.max(Number(params.ttlHours || DEFAULT_INVITE_TTL_HOURS), 1), 168);

  try {
    const [pat] = await db
      .select({
        id: patients.id,
        imu: patients.imu,
        userId: patients.userId,
        nom: patients.nom,
        prenom: patients.prenom,
        registeredEstablishmentId: patients.registeredEstablishmentId,
        accountActivated: patients.accountActivated,
        passwordHash: users.passwordHash,
      })
      .from(patients)
      .leftJoin(users, eq(patients.userId, users.id))
      .where(eq(patients.imu, q))
      .limit(1);

    let targetUserId: string;
    let targetKind: 'patient' | 'staff';
    let targetEstId: string | null;
    let targetIdentifiant: string;
    let targetPatientId: string | null = null;

    if (pat) {
      if (pat.accountActivated && pat.passwordHash) {
        throw new DmuRepoError(409, 'Ce compte patient est déjà activé.');
      }
      if (
        ctx.role === 'admin_etablissement' &&
        ctx.establishmentId &&
        pat.registeredEstablishmentId &&
        pat.registeredEstablishmentId !== ctx.establishmentId
      ) {
        throw new DmuRepoError(
          403,
          'Un administrateur d’établissement ne peut inviter que les patients de son établissement.',
        );
      }
      targetKind = 'patient';
      targetIdentifiant = pat.imu;
      targetEstId = pat.registeredEstablishmentId || ctx.establishmentId;
      targetPatientId = pat.id;

      if (!pat.userId) {
        const [newUser] = await db
          .insert(users)
          .values({
            displayName: `${pat.prenom} ${pat.nom}`.trim() || pat.imu,
            accountActivated: false,
            status: 'ACTIVE',
          })
          .returning({id: users.id});
        targetUserId = newUser.id;
        await db.insert(userAssignments).values({
          userId: targetUserId,
          role: 'patient',
          establishmentId: targetEstId,
          matricule: pat.imu,
          actif: true,
          grantedByUserId: ctx.userId,
        });
        await db.update(patients).set({userId: targetUserId}).where(eq(patients.id, pat.id));
      } else {
        targetUserId = pat.userId;
      }
    } else {
      const [stf] = await db
        .select({
          userId: users.id,
          identifiant: userAssignments.matricule,
          role: userAssignments.role,
          establishmentId: userAssignments.establishmentId,
          accountActivated: users.accountActivated,
          passwordHash: users.passwordHash,
        })
        .from(userAssignments)
        .innerJoin(users, eq(userAssignments.userId, users.id))
        .where(and(eq(userAssignments.matricule, q), eq(userAssignments.actif, true)))
        .limit(1);

      if (!stf) {
        throw new DmuRepoError(404, 'Identifiant introuvable ou compte suspendu.');
      }
      if (stf.identifiant === 'ADM-NAT-01' && getEnvAdminPasscode().length > 0) {
        throw new DmuRepoError(
          403,
          'L’accès Administrateur National est géré par le secret serveur configuré.',
        );
      }
      if (stf.role === 'admin_national' && ctx.role !== 'admin_national') {
        throw new DmuRepoError(403, 'Action réservée à l’Administrateur National.');
      }
      if (
        ctx.role === 'admin_etablissement' &&
        ctx.establishmentId &&
        stf.establishmentId !== ctx.establishmentId
      ) {
        throw new DmuRepoError(
          403,
          'Un administrateur d’établissement ne peut inviter que le personnel de son établissement.',
        );
      }
      if (stf.accountActivated && stf.passwordHash) {
        throw new DmuRepoError(409, 'Ce compte professionnel est déjà activé.');
      }
      targetKind = 'staff';
      targetIdentifiant = stf.identifiant;
      targetUserId = stf.userId;
      targetEstId = stf.establishmentId;
    }

    const rawCode = generateRawInvitationCode();
    const codeHash = hashInvitationCode(targetIdentifiant, rawCode);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlHours * 3600 * 1000);

    const created = await db.transaction(async (tx) => {
      await tx
        .update(accountInvitations)
        .set({revokedAt: now})
        .where(
          and(
            eq(accountInvitations.identifiant, targetIdentifiant),
            isNull(accountInvitations.revokedAt),
            isNull(accountInvitations.usedAt),
          ),
        );

      const [inv] = await tx
        .insert(accountInvitations)
        .values({
          userId: targetUserId,
          identifiant: targetIdentifiant,
          targetKind,
          establishmentId: targetEstId,
          codeHash,
          issuedByUserId: ctx.userId,
          expiresAt,
        })
        .returning({id: accountInvitations.id});

      await insertAuditLogInTx(tx, {
        patientId: targetPatientId,
        patientImu: targetKind === 'patient' ? targetIdentifiant : '',
        actorUserId: ctx.userId,
        actorName: ctx.displayName,
        actorRole: ROLE_DISPLAY_PUBLIC[ctx.role],
        establishmentId: ctx.establishmentId,
        establishmentName: ctx.establishment,
        mode: 'ADMINISTRATION',
        entityType: 'ACCOUNT_INVITATION',
        entityId: inv.id,
        motif: `Génération d’un code d’invitation à usage unique pour ${targetIdentifiant} (${ttlHours}h)`,
        ipAddress: params.ipAddress,
      });

      return inv;
    });

    // Return plaintext invitation code ONCE to the issuing admin; DB stores salted SHA-256 only
    return {
      invitation: {
        id: created.id,
        identifiant: targetIdentifiant,
        targetKind,
        code: rawCode,
        expiresAt: expiresAt.toISOString(),
        expiresAtMs: expiresAt.getTime(),
        ttlHours,
      },
    };
  } catch (err) {
    wrapDbError(err, 'Impossible de générer le code d’invitation.');
  }
}

export async function activatePreregisteredAccount(params: {
  identifiant: string;
  codeInvitation: string;
  dateNaissance?: string;
  etablissement?: string;
  motDePasse: string;
  ipAddress?: string;
}) {
  const q = String(params.identifiant || '').trim().toUpperCase();
  const codeInvitation = String(params.codeInvitation || '').trim();
  if (!q) {
    throw new DmuRepoError(400, 'Identifiant requis.');
  }
  if (!codeInvitation || normalizeInvitationCode(codeInvitation).length < 8) {
    throw new DmuRepoError(
      400,
      'Un code d’invitation valide, généré par un administrateur, est obligatoire pour activer votre compte.',
    );
  }
  if (typeof params.motDePasse !== 'string' || params.motDePasse.length < 8) {
    throw new DmuRepoError(400, 'Le mot de passe doit contenir au moins 8 caractères.');
  }

  try {
    const now = new Date();
    const [activeInv] = await db
      .select()
      .from(accountInvitations)
      .where(
        and(
          eq(accountInvitations.identifiant, q),
          isNull(accountInvitations.revokedAt),
          isNull(accountInvitations.usedAt),
          gt(accountInvitations.expiresAt, now),
        ),
      )
      .orderBy(desc(accountInvitations.createdAt))
      .limit(1);

    if (!activeInv || activeInv.attemptsCount >= activeInv.maxAttempts) {
      throw new DmuRepoError(
        403,
        'Code d’invitation invalide, expiré ou déjà utilisé. Demandez un nouveau code à votre administrateur.',
      );
    }

    const codeValid = verifyInvitationCodeHash(q, codeInvitation, activeInv.codeHash);
    if (!codeValid) {
      // Persist failed-attempt increment outside rollback tx to block brute force
      const nextAttempts = activeInv.attemptsCount + 1;
      await db
        .update(accountInvitations)
        .set({
          attemptsCount: nextAttempts,
          ...(nextAttempts >= activeInv.maxAttempts ? {revokedAt: new Date()} : {}),
        })
        .where(eq(accountInvitations.id, activeInv.id));
      throw new DmuRepoError(
        403,
        'Code d’invitation invalide, expiré ou déjà utilisé. Demandez un nouveau code à votre administrateur.',
      );
    }

    const [pat] = await db
      .select({
        id: patients.id,
        imu: patients.imu,
        userId: patients.userId,
        dateNaissance: patients.dateNaissance,
        nom: patients.nom,
        prenom: patients.prenom,
        registeredEstablishmentId: patients.registeredEstablishmentId,
        accountActivated: patients.accountActivated,
        passwordHash: users.passwordHash,
      })
      .from(patients)
      .leftJoin(users, eq(patients.userId, users.id))
      .where(eq(patients.imu, q))
      .limit(1);

    if (pat) {
      if (pat.accountActivated && pat.passwordHash) {
        throw new DmuRepoError(
          409,
          'Ce compte patient est déjà activé. Connectez-vous avec votre mot de passe.',
        );
      }
      if (pat.dateNaissance !== String(params.dateNaissance || '').trim()) {
        throw new DmuRepoError(
          403,
          'La date de naissance ne correspond pas au dossier pré-enregistré.',
        );
      }
      await db.transaction(async (tx) => {
        const [consumed] = await tx
          .update(accountInvitations)
          .set({usedAt: new Date()})
          .where(
            and(
              eq(accountInvitations.id, activeInv.id),
              isNull(accountInvitations.usedAt),
              isNull(accountInvitations.revokedAt),
              gt(accountInvitations.expiresAt, new Date()),
            ),
          )
          .returning({id: accountInvitations.id});
        if (!consumed) {
          throw new DmuRepoError(
            403,
            'Ce code d’invitation vient déjà d’être utilisé ou révoqué.',
          );
        }

        let userId = pat.userId;
        if (!userId) {
          const [newUser] = await tx
            .insert(users)
            .values({
              displayName: `${pat.prenom} ${pat.nom}`.trim(),
              passwordHash: hashPassword(params.motDePasse),
              accountActivated: true,
              status: 'ACTIVE',
            })
            .returning({id: users.id});
          userId = newUser.id;
          await tx.insert(userAssignments).values({
            userId,
            role: 'patient',
            establishmentId: pat.registeredEstablishmentId,
            matricule: pat.imu,
            actif: true,
          });
        } else {
          await tx
            .update(users)
            .set({
              passwordHash: hashPassword(params.motDePasse),
              accountActivated: true,
              updatedAt: new Date(),
            })
            .where(eq(users.id, userId));
        }
        await tx
          .update(patients)
          .set({userId, accountActivated: true, updatedAt: new Date()})
          .where(eq(patients.id, pat.id));

        await insertAuditLogInTx(tx, {
          patientId: pat.id,
          patientImu: pat.imu,
          actorUserId: userId,
          actorName: `${pat.prenom} ${pat.nom}`.trim(),
          actorRole: 'Patient',
          establishmentId: pat.registeredEstablishmentId,
          establishmentName: 'Activation par invitation',
          mode: 'ADMINISTRATION',
          entityType: 'ACCOUNT_ACTIVATION',
          entityId: activeInv.id,
          motif: `Activation sécurisée du compte patient ${pat.imu} via code d’invitation à usage unique`,
          ipAddress: params.ipAddress,
        });
      });
      return {activated: true, identifiant: pat.imu, role: 'patient' as ActorRole};
    }

    const [stf] = await db
      .select({
        userId: users.id,
        displayName: users.displayName,
        identifiant: userAssignments.matricule,
        role: userAssignments.role,
        establishmentId: userAssignments.establishmentId,
        establishmentName: establishments.nom,
        accountActivated: users.accountActivated,
        passwordHash: users.passwordHash,
      })
      .from(userAssignments)
      .innerJoin(users, eq(userAssignments.userId, users.id))
      .leftJoin(establishments, eq(userAssignments.establishmentId, establishments.id))
      .where(and(eq(userAssignments.matricule, q), eq(userAssignments.actif, true)))
      .limit(1);

    if (stf) {
      if (stf.identifiant === 'ADM-NAT-01' && getEnvAdminPasscode().length > 0) {
        throw new DmuRepoError(
          403,
          'L’accès Administrateur National est géré par le secret serveur configuré.',
        );
      }
      if (stf.accountActivated && stf.passwordHash) {
        throw new DmuRepoError(
          409,
          'Ce compte professionnel est déjà activé. Connectez-vous avec votre mot de passe.',
        );
      }
      if (
        stf.role !== 'admin_national' &&
        typeof params.etablissement === 'string' &&
        params.etablissement.trim().length > 0 &&
        stf.establishmentName &&
        stf.establishmentName !== params.etablissement.trim()
      ) {
        throw new DmuRepoError(
          403,
          'L’établissement sélectionné ne correspond pas à votre affectation enregistrée.',
        );
      }
      await db.transaction(async (tx) => {
        const [consumed] = await tx
          .update(accountInvitations)
          .set({usedAt: new Date()})
          .where(
            and(
              eq(accountInvitations.id, activeInv.id),
              isNull(accountInvitations.usedAt),
              isNull(accountInvitations.revokedAt),
              gt(accountInvitations.expiresAt, new Date()),
            ),
          )
          .returning({id: accountInvitations.id});
        if (!consumed) {
          throw new DmuRepoError(
            403,
            'Ce code d’invitation vient déjà d’être utilisé ou révoqué.',
          );
        }

        await tx
          .update(users)
          .set({
            passwordHash: hashPassword(params.motDePasse),
            accountActivated: true,
            updatedAt: new Date(),
          })
          .where(eq(users.id, stf.userId));

        await insertAuditLogInTx(tx, {
          patientId: null,
          patientImu: '',
          actorUserId: stf.userId,
          actorName: stf.displayName,
          actorRole: ROLE_DISPLAY_PUBLIC[stf.role as ActorRole],
          establishmentId: stf.establishmentId,
          establishmentName: stf.establishmentName || 'Administration',
          mode: 'ADMINISTRATION',
          entityType: 'ACCOUNT_ACTIVATION',
          entityId: activeInv.id,
          motif: `Activation sécurisée du compte professionnel ${stf.identifiant} via code d’invitation à usage unique`,
          ipAddress: params.ipAddress,
        });
      });
      return {activated: true, identifiant: stf.identifiant, role: stf.role as ActorRole};
    }

    throw new DmuRepoError(404, 'Compte non pré-enregistré.');
  } catch (err) {
    wrapDbError(err, 'Erreur lors de l’activation du compte.');
  }
}

export async function loginWithPassword(params: {
  identifiant: string;
  motDePasse: string;
  etablissement?: string;
  ip?: string;
  userAgent?: string;
}) {
  const q = String(params.identifiant || '').trim().toUpperCase();
  if (!q || typeof params.motDePasse !== 'string' || params.motDePasse.length === 0) {
    throw new DmuRepoError(400, 'Identifiant et mot de passe requis.');
  }
  try {
    const [row] = await db
      .select({
        userId: users.id,
        displayName: users.displayName,
        passwordHash: users.passwordHash,
        accountActivated: users.accountActivated,
        status: users.status,
        lockedUntil: users.lockedUntil,
        failedAttempts: users.failedAttempts,
        assignmentId: userAssignments.id,
        identifiant: userAssignments.matricule,
        role: userAssignments.role,
        assignActif: userAssignments.actif,
        establishmentName: establishments.nom,
      })
      .from(userAssignments)
      .innerJoin(users, eq(userAssignments.userId, users.id))
      .leftJoin(establishments, eq(userAssignments.establishmentId, establishments.id))
      .where(eq(userAssignments.matricule, q))
      .limit(1);

    if (!row) {
      throw new DmuRepoError(401, 'Identifiant ou mot de passe incorrect.');
    }
    if (row.status !== 'ACTIVE' || !row.assignActif) {
      throw new DmuRepoError(403, 'Ce compte a été suspendu par l’administration.');
    }
    if (row.lockedUntil && row.lockedUntil > new Date()) {
      throw new DmuRepoError(
        429,
        'Compte temporairement verrouillé après plusieurs échecs. Réessayez plus tard.',
      );
    }

    const envAdminPass = getEnvAdminPasscode();
    const isEnvAdmin = row.identifiant === 'ADM-NAT-01' && envAdminPass.length > 0;

    if (isEnvAdmin) {
      if (!verifyEnvPasscode(params.motDePasse, envAdminPass)) {
        throw new DmuRepoError(401, 'Identifiant ou mot de passe incorrect.');
      }
    } else {
      if (!row.accountActivated || !row.passwordHash) {
        throw new DmuRepoError(
          403,
          row.role === 'patient'
            ? 'Votre dossier est pré-enregistré mais pas encore activé. Utilisez l’onglet « Activer mon compte ».'
            : 'Votre compte professionnel est pré-enregistré mais pas encore activé. Utilisez l’onglet « Activer mon compte ».',
          {code: 'NOT_ACTIVATED'},
        );
      }
      if (!verifyPassword(params.motDePasse, row.passwordHash)) {
        const nextAttempts = (row.failedAttempts || 0) + 1;
        await db
          .update(users)
          .set({
            failedAttempts: nextAttempts,
            lockedUntil: nextAttempts >= 6 ? new Date(Date.now() + 10 * 60 * 1000) : null,
          })
          .where(eq(users.id, row.userId));
        throw new DmuRepoError(401, 'Identifiant ou mot de passe incorrect.');
      }
    }

    await db
      .update(users)
      .set({failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date()})
      .where(eq(users.id, row.userId));

    const token = await createDbSession({
      userId: row.userId,
      assignmentId: row.assignmentId,
      ipAddress: params.ip,
      userAgent: params.userAgent,
    });

    return {
      token,
      session: {
        role: row.role as ActorRole,
        displayName: row.displayName,
        identifier: row.identifiant,
        establishment: row.establishmentName || params.etablissement || 'CHIC d’Abomey-Calavi',
      },
    };
  } catch (err) {
    wrapDbError(err, 'Erreur lors de la connexion.');
  }
}

// ============================================================================
// Audit Chain Helper (strictly server-side monotonic hash chain)
// ============================================================================
async function insertAuditLogInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    patientId: string | null;
    patientImu: string;
    actorUserId: string | null;
    actorName: string;
    actorRole: string;
    establishmentId: string | null;
    establishmentName: string;
    mode:
      | 'QR_OFFLINE'
      | 'OTP'
      | 'BRIS_DE_GLACE'
      | 'MISE_A_JOUR_QR'
      | 'REVOCATION_OTP'
      | 'REVOCATION_ACCES'
      | 'RESULTAT_LABO'
      | 'DELIVRANCE_PHARMACIE'
      | 'CREATION_PATIENT'
      | 'ADMINISTRATION';
    action?: string;
    entityType?: string;
    entityId?: string;
    motif: string;
    ipAddress?: string;
  },
) {
  const [prevRow] = await tx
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
    acteurNom: params.actorName,
    acteurRole: params.actorRole,
    etablissement: params.establishmentName,
    mode: params.mode,
    motif: params.motif,
    prevHash,
  });

  const [inserted] = await tx
    .insert(auditLogs)
    .values({
      id,
      patientId: params.patientId,
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      actorRole: params.actorRole,
      establishmentId: params.establishmentId,
      establishmentName: params.establishmentName,
      mode: params.mode,
      action: params.action || params.mode,
      entityType: params.entityType || 'PATIENT',
      entityId: params.entityId || params.patientImu || null,
      motif: params.motif,
      ipAddress: params.ipAddress || null,
      prevHash,
      hash,
      createdAt: timestamp,
    })
    .returning();

  return inserted;
}

// ============================================================================
// Role-filtered state loader (matches existing UI DTO shapes exactly)
// ============================================================================
export async function getFilteredState(ctx: AuthContext) {
  try {
    const estRows = await db.select().from(establishments).orderBy(asc(establishments.nom));
    const estNameById = new Map(estRows.map((e) => [e.id, e.nom]));

    const patRows =
      ctx.role === 'patient'
        ? await db.select().from(patients).where(eq(patients.imu, ctx.identifiant))
        : await db.select().from(patients).orderBy(desc(patients.createdAt));

    const patIds = patRows.map((p) => p.id);
    const patImuById = new Map(patRows.map((p) => [p.id, p.imu]));

    const [
      allergiesRows,
      condRows,
      vaxRows,
      histRows,
      txRows,
      contactRows,
      covRows,
    ] =
      patIds.length > 0
        ? await Promise.all([
            db
              .select()
              .from(patientAllergies)
              .where(and(inArray(patientAllergies.patientId, patIds), eq(patientAllergies.statut, 'ACTIVE'))),
            db
              .select()
              .from(patientChronicConditions)
              .where(and(inArray(patientChronicConditions.patientId, patIds), eq(patientChronicConditions.statut, 'ACTIVE'))),
            db.select().from(patientVaccinations).where(inArray(patientVaccinations.patientId, patIds)),
            db.select().from(patientMedicalHistory).where(inArray(patientMedicalHistory.patientId, patIds)),
            db.select().from(patientTreatments).where(inArray(patientTreatments.patientId, patIds)),
            db
              .select()
              .from(patientEmergencyContacts)
              .where(inArray(patientEmergencyContacts.patientId, patIds))
              .orderBy(asc(patientEmergencyContacts.priorityOrder)),
            db.select().from(patientCoverages).where(inArray(patientCoverages.patientId, patIds)),
          ])
        : [[], [], [], [], [], [], []];

    // Active medical access grants for doctor (used to strictly gate clinical data server-side!)
    const doctorGrantedPatientIds = new Set<string>();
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
      for (const g of activeGrants) {
        doctorGrantedPatientIds.add(g.patientId);
      }
    }

    const canSeePatientClinical = (patientId: string) =>
      ctx.role === 'patient' ||
      ctx.role === 'admin_national' ||
      (ctx.role === 'medecin' && doctorGrantedPatientIds.has(patientId));

    const serializedPatients = patRows.map((p) => {
      const clinicalUnlocked = canSeePatientClinical(p.id);
      const canSeeConditions =
        clinicalUnlocked || ctx.role === 'infirmier' || ctx.role === 'pharmacien';
      return {
        imu: p.imu,
        npi: p.npi || undefined,
        nom: p.nom,
        prenom: p.prenom,
        dateNaissance: p.dateNaissance,
        sexe: p.sexe,
        adresse: p.adresse,
        telephone: p.telephone,
        email: p.email || undefined,
        groupeSanguin: p.groupeSanguin,
        photoUrl: p.photoUrl,
        photoHash: p.photoHash,
        allergies: allergiesRows
          .filter((a) => a.patientId === p.id)
          .map((a) => ({substance: a.substance, codeCim10: a.codeCim10, severite: a.severite})),
        pathologies: canSeeConditions
          ? condRows
              .filter((c) => c.patientId === p.id)
              .map((c) => ({libelle: c.libelle, codeCim10: c.codeCim10}))
          : [],
        vaccinations: vaxRows
          .filter((v) => v.patientId === p.id)
          .map((v) => ({vaccin: v.vaccin, date: v.administeredAt, lot: v.lot || undefined})),
        traitementsActifs: canSeeConditions
          ? txRows
              .filter((t) => t.patientId === p.id)
              .map((t) => ({
                medicament: t.medicament,
                posologie: t.posologie,
                statut: t.statut === 'Passé' ? 'Passé' : 'En cours',
              }))
          : [],
        contactsUrgence: contactRows
          .filter((c) => c.patientId === p.id)
          .map((c) => ({nom: c.nom, tel: c.telephone, lien: c.lien})),
        couverture: (() => {
          const cov = covRows.find((c) => c.patientId === p.id);
          return {
            type: (cov?.type || 'Aucune') as 'ARCH' | 'Mutuelle' | 'CNSS' | 'Aucune',
            numero: cov?.numeroAssure || '',
            statut: (cov?.statut === 'Vérification requise' ? 'Vérification requise' : 'Actif') as
              | 'Actif'
              | 'Vérification requise',
          };
        })(),
        antecedentsComplets: clinicalUnlocked
          ? histRows
              .filter((h) => h.patientId === p.id && h.type === 'ANTECEDENT')
              .map((h) => h.libelle)
          : [],
        hospitalisations: clinicalUnlocked
          ? histRows
              .filter((h) => h.patientId === p.id && h.type === 'HOSPITALISATION')
              .map((h) => h.libelle)
          : [],
        chirurgies: clinicalUnlocked
          ? histRows
              .filter((h) => h.patientId === p.id && h.type === 'CHIRURGIE')
              .map((h) => h.libelle)
          : [],
        compteActive: p.accountActivated,
        derniereMaj: p.updatedAt.toISOString(),
      };
    });

    // Staff list (only admin roles)
    let serializedStaff: any[] = [];
    if (ctx.role === 'admin_national' || ctx.role === 'admin_etablissement') {
      const sRows = await db
        .select({
          id: userAssignments.id,
          identifiant: userAssignments.matricule,
          nomComplet: users.displayName,
          email: users.email,
          role: userAssignments.role,
          establishmentId: userAssignments.establishmentId,
          establishmentName: establishments.nom,
          serviceName: services.nom,
          numeroOrdre: userAssignments.numeroOrdre,
          compteActive: users.accountActivated,
          actif: userAssignments.actif,
        })
        .from(userAssignments)
        .innerJoin(users, eq(userAssignments.userId, users.id))
        .leftJoin(establishments, eq(userAssignments.establishmentId, establishments.id))
        .leftJoin(services, eq(userAssignments.serviceId, services.id))
        .orderBy(asc(userAssignments.matricule));

      serializedStaff = sRows
        .filter((s) => s.role !== 'patient')
        .filter((s) =>
          ctx.role === 'admin_etablissement' ? s.establishmentId === ctx.establishmentId : true,
        )
        .map((s) => ({
          id: s.id,
          identifiant: s.identifiant,
          nomComplet: s.nomComplet,
          role: s.role,
          etablissement: s.establishmentName || 'Ministère de la Santé (PDSN)',
          service: s.serviceName || 'Administration',
          numeroOrdre: s.numeroOrdre || undefined,
          email: s.email || undefined,
          compteActive: s.compteActive,
          actif: s.actif,
        }));
    }

    // Episodes, Vitals, Consultations, Prescriptions, Dispensations
    let serializedEpisodes: any[] = [];
    if (ctx.role !== 'laborantin') {
      const epRows =
        ctx.role === 'patient' && patIds[0]
          ? await db
              .select()
              .from(careEpisodes)
              .where(eq(careEpisodes.patientId, patIds[0]))
              .orderBy(desc(careEpisodes.arrivedAt))
          : ctx.role === 'admin_etablissement' && ctx.establishmentId
            ? await db
                .select()
                .from(careEpisodes)
                .where(eq(careEpisodes.establishmentId, ctx.establishmentId))
                .orderBy(desc(careEpisodes.arrivedAt))
            : await db.select().from(careEpisodes).orderBy(desc(careEpisodes.arrivedAt));

      const epIds = epRows.map((e) => e.id);
      const [vitalsRows, consRows] =
        epIds.length > 0
          ? await Promise.all([
              db.select().from(vitalSigns).where(inArray(vitalSigns.episodeId, epIds)),
              db.select().from(consultations).where(inArray(consultations.episodeId, epIds)),
            ])
          : [[], []];

      const consIds = consRows.map((c) => c.id);
      const [rxRows, orderRows, addendaRows] =
        consIds.length > 0
          ? await Promise.all([
              db.select().from(prescriptions).where(inArray(prescriptions.consultationId, consIds)),
              db.select().from(labOrders).where(inArray(labOrders.consultationId, consIds)),
              db
                .select({
                  id: consultationAddenda.id,
                  consultationId: consultationAddenda.consultationId,
                  note: consultationAddenda.note,
                  createdAt: consultationAddenda.createdAt,
                  authorName: users.displayName,
                })
                .from(consultationAddenda)
                .innerJoin(users, eq(consultationAddenda.authorUserId, users.id))
                .where(inArray(consultationAddenda.consultationId, consIds))
                .orderBy(asc(consultationAddenda.createdAt)),
            ])
          : [[], [], []];

      const rxIds = rxRows.map((r) => r.id);
      const [rxItemsRows, dispRows] =
        rxIds.length > 0
          ? await Promise.all([
              db.select().from(prescriptionItems).where(inArray(prescriptionItems.prescriptionId, rxIds)),
              db.select().from(dispensations).where(inArray(dispensations.prescriptionId, rxIds)),
            ])
          : [[], []];

      const canSeeConsultation =
        ctx.role === 'patient' ||
        ctx.role === 'medecin' ||
        ctx.role === 'admin_national' ||
        ctx.role === 'pharmacien';

      serializedEpisodes = epRows
        .map((ep) => {
          const patientImu = patImuById.get(ep.patientId) || '';
          const v = vitalsRows.find((row) => row.episodeId === ep.id);
          const c = consRows.find((row) => row.episodeId === ep.id);
          const rx = c ? rxRows.find((r) => r.consultationId === c.id) : undefined;
          const items = rx ? rxItemsRows.filter((i) => i.prescriptionId === rx.id) : [];
          const disp = rx ? dispRows.find((d) => d.prescriptionId === rx.id) : undefined;
          const orders = c ? orderRows.filter((o) => o.consultationId === c.id) : [];

          if (ctx.role === 'pharmacien' && items.length === 0) {
            return null;
          }

          return {
            id: ep.episodeCode,
            patientImu,
            etablissement: estNameById.get(ep.establishmentId) || 'CHIC d’Abomey-Calavi',
            arriveeAt: ep.arrivedAt.toISOString(),
            priorite: ep.priorite,
            statut: ep.statut,
            motifArrivee: ep.motifArrivee,
            couvertureVerifiee: ep.couvertureVerifiee,
            triPar: ep.triParNom,
            vitals:
              v && ctx.role !== 'pharmacien'
                ? {
                    id: v.id,
                    episodeId: ep.episodeCode,
                    patientImu,
                    infirmierNom: v.infirmierNom,
                    recordedAt: v.recordedAt.toISOString(),
                    saisieDureeSec: v.entryDurationSec,
                    taSystolique: v.taSystolique,
                    taDiastolique: v.taDiastolique,
                    temperature: Number(v.temperature),
                    pouls: v.pouls,
                    spo2: v.spo2,
                    glycemie: Number(v.glycemie),
                    poids: v.poids != null ? Number(v.poids) : undefined,
                    taille: v.taille != null ? Number(v.taille) : undefined,
                    motif: v.motif,
                    alertesCritiques: Array.isArray(v.criticalAlerts) ? v.criticalAlerts : [],
                  }
                : undefined,
            consultation:
              c &&
              canSeeConsultation &&
              (ctx.role !== 'medecin' || doctorGrantedPatientIds.has(ep.patientId))
                ? {
                    id: c.id,
                    episodeId: ep.episodeCode,
                    patientImu,
                    medecinNom: c.medecinNom,
                    recordedAt: c.validatedAt.toISOString(),
                    modeAcces: c.modeAcces,
                    motifBrisDeGlace: c.motifBrisDeGlace || undefined,
                    diagnostic:
                      ctx.role === 'pharmacien'
                        ? 'Confidentiel — réservé au médecin'
                        : c.diagnostic,
                    codeCim10: ctx.role === 'pharmacien' ? '' : c.codeCim10,
                    observations: ctx.role === 'pharmacien' ? '' : c.observations,
                    ficheTransfert:
                      ctx.role === 'pharmacien' ? undefined : c.transferNote || undefined,
                    ordonnance: items.map((i) => ({
                      medicament: i.medicament,
                      posologie: i.posologie,
                      duree: i.duree,
                    })),
                    examensDemandes: orders.map((o) => o.examen),
                    addenda:
                      ctx.role === 'pharmacien'
                        ? []
                        : addendaRows
                            .filter((a) => a.consultationId === c.id)
                            .map((a) => ({
                              id: a.id,
                              note: a.note,
                              authorName: a.authorName,
                              createdAt: a.createdAt.toISOString(),
                            })),
                    delivrancePharmacie: disp
                      ? {
                          delivre: true,
                          pharmacienNom: disp.pharmacienNom,
                          delivreAt: disp.dispensedAt.toISOString(),
                          officine: disp.officine,
                          note: disp.note || undefined,
                        }
                      : undefined,
                  }
                : undefined,
          };
        })
        .filter(Boolean);
    }

    // Lab orders & results
    let serializedLabs: any[] = [];
    if (
      ['patient', 'laborantin', 'medecin', 'admin_etablissement', 'admin_national'].includes(
        ctx.role,
      )
    ) {
      const rawLabOrders =
        ctx.role === 'patient' && patIds[0]
          ? await db
              .select()
              .from(labOrders)
              .where(eq(labOrders.patientId, patIds[0]))
              .orderBy(desc(labOrders.requestedAt))
          : ctx.role === 'admin_etablissement' && ctx.establishmentId
            ? await db
                .select()
                .from(labOrders)
                .where(eq(labOrders.targetEstablishmentId, ctx.establishmentId))
                .orderBy(desc(labOrders.requestedAt))
            : await db.select().from(labOrders).orderBy(desc(labOrders.requestedAt));

      const lOrders =
        ctx.role === 'medecin'
          ? rawLabOrders.filter((o) => doctorGrantedPatientIds.has(o.patientId))
          : rawLabOrders;

      const orderIds = lOrders.map((o) => o.id);
      const epLookup =
        lOrders.length > 0
          ? await db
              .select({id: careEpisodes.id, code: careEpisodes.episodeCode})
              .from(careEpisodes)
          : [];
      const epCodeById = new Map(epLookup.map((e) => [e.id, e.code]));

      const resRows =
        orderIds.length > 0
          ? await db.select().from(labResults).where(inArray(labResults.labOrderId, orderIds))
          : [];

      serializedLabs = lOrders.map((o) => {
        const res = resRows.find((r) => r.labOrderId === o.id);
        return {
          id: o.orderCode,
          episodeId: o.episodeId ? epCodeById.get(o.episodeId) || '' : '',
          patientImu: patImuById.get(o.patientId) || '',
          examen: o.examen,
          categorie: o.categorie,
          statut: o.statut === 'Résultat disponible' ? 'Résultat disponible' : 'Demandé',
          demandePar: o.demandeParNom,
          demandeAt: o.requestedAt.toISOString(),
          resultat: res?.resultat || undefined,
          conclusion: res?.conclusion || undefined,
          laborantinNom: res?.laborantinNom || undefined,
          resultatAt: res?.validatedAt?.toISOString() || undefined,
        };
      });
    }

    // Appointments
    let serializedAppts: any[] = [];
    if (['patient', 'accueil', 'infirmier', 'medecin', 'admin_etablissement', 'admin_national'].includes(ctx.role)) {
      const aRows =
        ctx.role === 'patient' && patIds[0]
          ? await db
              .select()
              .from(appointments)
              .where(eq(appointments.patientId, patIds[0]))
              .orderBy(asc(appointments.scheduledAt))
          : ctx.role === 'admin_etablissement' && ctx.establishmentId
            ? await db
                .select()
                .from(appointments)
                .where(eq(appointments.establishmentId, ctx.establishmentId))
                .orderBy(asc(appointments.scheduledAt))
            : await db.select().from(appointments).orderBy(asc(appointments.scheduledAt));

      serializedAppts = aRows.map((a) => ({
        id: a.appointmentCode,
        patientImu: patImuById.get(a.patientId) || '',
        etablissement: estNameById.get(a.establishmentId) || 'CHIC d’Abomey-Calavi',
        service: a.serviceName,
        medecinNom: a.medecinNom,
        dateHeure: a.scheduledAt.toISOString(),
        motif: a.motif,
        statut: a.statut === 'Absent' ? 'Annulé' : a.statut,
        creePar: a.creeParNom,
      }));
    }

    // Audit Logs
    let serializedAudits: any[] = [];
    if (['patient', 'medecin', 'admin_etablissement', 'admin_national'].includes(ctx.role)) {
      const rawAudRows =
        ctx.role === 'patient' && patIds[0]
          ? await db
              .select()
              .from(auditLogs)
              .where(eq(auditLogs.patientId, patIds[0]))
              .orderBy(asc(auditLogs.seqId))
          : ctx.role === 'admin_etablissement' && ctx.establishmentId
            ? await db
                .select()
                .from(auditLogs)
                .where(eq(auditLogs.establishmentId, ctx.establishmentId))
                .orderBy(asc(auditLogs.seqId))
            : await db.select().from(auditLogs).orderBy(asc(auditLogs.seqId));

      const audRows =
        ctx.role === 'medecin'
          ? rawAudRows.filter(
              (a) =>
                a.actorUserId === ctx.userId ||
                (a.patientId !== null && doctorGrantedPatientIds.has(a.patientId)),
            )
          : rawAudRows;

      serializedAudits = audRows.map((a) => ({
        id: a.id,
        patientImu: a.patientId ? patImuById.get(a.patientId) || '' : '',
        timestamp: a.createdAt.toISOString(),
        acteurNom: a.actorName,
        acteurRole: a.actorRole,
        etablissement: a.establishmentName,
        mode: a.mode === 'REVOCATION_ACCES' ? 'REVOCATION_OTP' : a.mode,
        motif: a.motif,
        prevHash: a.prevHash,
        hash: a.hash,
      }));
    }

    // OTP status metadata for patient ONLY (never hashes, never visible to doctors!)
    let serializedOtps: any[] = [];
    if (ctx.role === 'patient' && patIds[0]) {
      const oRows = await db
        .select()
        .from(otpConsents)
        .where(eq(otpConsents.patientId, patIds[0]))
        .orderBy(desc(otpConsents.createdAt))
        .limit(5);
      serializedOtps = oRows.map((o) => ({
        patientImu: ctx.identifiant,
        code: '••••••', // Never expose stored OTP hash/value after creation response
        createdAt: o.createdAt.getTime(),
        expiresAt: o.expiresAt.getTime(),
        revoked: Boolean(o.revokedAt),
        used: Boolean(o.usedAt),
      }));
    }

    // Active medical access grants (for doctor or patient)
    let serializedGrants: any[] = [];
    if (ctx.role === 'medecin' || (ctx.role === 'patient' && patIds[0])) {
      const now = new Date();
      const gRows =
        ctx.role === 'medecin'
          ? await db
              .select({
                id: medicalAccessGrants.id,
                patientId: medicalAccessGrants.patientId,
                doctorUserId: medicalAccessGrants.doctorUserId,
                doctorName: users.displayName,
                mode: medicalAccessGrants.mode,
                motif: medicalAccessGrants.motif,
                expiresAt: medicalAccessGrants.expiresAt,
              })
              .from(medicalAccessGrants)
              .innerJoin(users, eq(medicalAccessGrants.doctorUserId, users.id))
              .where(
                and(
                  eq(medicalAccessGrants.doctorUserId, ctx.userId),
                  isNull(medicalAccessGrants.revokedAt),
                  gt(medicalAccessGrants.expiresAt, now),
                ),
              )
          : await db
              .select({
                id: medicalAccessGrants.id,
                patientId: medicalAccessGrants.patientId,
                doctorUserId: medicalAccessGrants.doctorUserId,
                doctorName: users.displayName,
                mode: medicalAccessGrants.mode,
                motif: medicalAccessGrants.motif,
                expiresAt: medicalAccessGrants.expiresAt,
              })
              .from(medicalAccessGrants)
              .innerJoin(users, eq(medicalAccessGrants.doctorUserId, users.id))
              .where(
                and(
                  eq(medicalAccessGrants.patientId, patIds[0]),
                  isNull(medicalAccessGrants.revokedAt),
                  gt(medicalAccessGrants.expiresAt, now),
                ),
              );

      serializedGrants = gRows.map((g) => ({
        id: g.id,
        patientImu: patImuById.get(g.patientId) || '',
        doctorUid: g.doctorUserId,
        doctorEmail: g.doctorName,
        mode: g.mode,
        motif: g.motif,
        expiresAtMs: g.expiresAt.getTime(),
      }));
    }

    return {
      patients: serializedPatients,
      staff: serializedStaff,
      episodes: serializedEpisodes,
      labResults: serializedLabs,
      appointments: serializedAppts,
      auditLogs: serializedAudits,
      otps: serializedOtps,
      accessGrants: serializedGrants,
      establishments: estRows.filter((e) => e.actif).map((e) => ({
        id: e.id,
        code: e.code,
        nom: e.nom,
        type: e.type,
        departement: e.departement,
        commune: e.commune,
      })),
    };
  } catch (err) {
    wrapDbError(err, 'Impossible de charger les données médicales.');
  }
}

// ============================================================================
// OTP Consent & Atomic Medical Access Grants (P0 hardened)
// ============================================================================
export async function createPatientOtp(ctx: AuthContext, patientImu: string) {
  if (ctx.role !== 'patient' || patientImu.toUpperCase() !== ctx.identifiant.toUpperCase()) {
    throw new DmuRepoError(
      403,
      'Seul le patient titulaire peut générer son code d’autorisation.',
    );
  }
  try {
    const [pat] = await db
      .select({id: patients.id, imu: patients.imu})
      .from(patients)
      .where(eq(patients.imu, ctx.identifiant))
      .limit(1);
    if (!pat) throw new DmuRepoError(404, 'Dossier patient introuvable.');

    const rawCode = String(crypto.randomInt(100000, 999999));
    const codeHash = hashOtpCode(pat.imu, rawCode);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    await db.transaction(async (tx) => {
      await tx
        .update(otpConsents)
        .set({revokedAt: now})
        .where(and(eq(otpConsents.patientId, pat.id), isNull(otpConsents.revokedAt), isNull(otpConsents.usedAt)));
      await tx.insert(otpConsents).values({
        patientId: pat.id,
        codeHash,
        channel: 'IN_APP',
        expiresAt,
      });
    });

    // Return plaintext OTP ONLY once to the authenticated patient titulaire; DB holds HMAC hash only
    return {
      otp: {
        patientImu: pat.imu,
        code: rawCode,
        createdAt: now.getTime(),
        expiresAt: expiresAt.getTime(),
        revoked: false,
        used: false,
      },
    };
  } catch (err) {
    wrapDbError(err, 'Impossible de générer le code d’autorisation.');
  }
}

export async function revokePatientOtp(ctx: AuthContext, patientImu: string) {
  if (ctx.role !== 'patient' || patientImu.toUpperCase() !== ctx.identifiant.toUpperCase()) {
    throw new DmuRepoError(
      403,
      'Seul le patient titulaire peut révoquer son code d’autorisation.',
    );
  }
  try {
    const [pat] = await db
      .select({id: patients.id, imu: patients.imu})
      .from(patients)
      .where(eq(patients.imu, ctx.identifiant))
      .limit(1);
    if (!pat) throw new DmuRepoError(404, 'Dossier patient introuvable.');

    await db.transaction(async (tx) => {
      await tx
        .update(otpConsents)
        .set({revokedAt: new Date()})
        .where(and(eq(otpConsents.patientId, pat.id), isNull(otpConsents.revokedAt), isNull(otpConsents.usedAt)));

      await insertAuditLogInTx(tx, {
        patientId: pat.id,
        patientImu: pat.imu,
        actorUserId: ctx.userId,
        actorName: ctx.displayName,
        actorRole: 'Patient',
        establishmentId: ctx.establishmentId,
        establishmentName: ctx.establishment,
        mode: 'REVOCATION_OTP',
        motif: 'Révocation manuelle du code OTP par le patient',
      });
    });
    return {ok: true};
  } catch (err) {
    wrapDbError(err, 'Impossible de révoquer le code d’autorisation.');
  }
}

export async function verifyOtpAndGrantAccess(
  ctx: AuthContext,
  params: {patientImu: string; code: string; ipAddress?: string},
) {
  if (ctx.role !== 'medecin') {
    throw new DmuRepoError(403, 'Seul un médecin habilité peut valider un code d’autorisation.');
  }
  const imu = String(params.patientImu || '').trim().toUpperCase();
  const code = String(params.code || '').trim();
  if (!imu || !code) {
    throw new DmuRepoError(400, 'Patient et code d’autorisation requis.');
  }
  try {
    return await db.transaction(async (tx) => {
      const [pat] = await tx
        .select({id: patients.id, imu: patients.imu})
        .from(patients)
        .where(eq(patients.imu, imu))
        .limit(1);
      if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

      const now = new Date();
      const [activeOtp] = await tx
        .select()
        .from(otpConsents)
        .where(
          and(
            eq(otpConsents.patientId, pat.id),
            isNull(otpConsents.revokedAt),
            isNull(otpConsents.usedAt),
            gt(otpConsents.expiresAt, now),
          ),
        )
        .orderBy(desc(otpConsents.createdAt))
        .limit(1);

      if (!activeOtp || activeOtp.attemptsCount >= activeOtp.maxAttempts) {
        throw new DmuRepoError(
          403,
          'Code d’autorisation invalide, expiré ou révoqué par le patient.',
        );
      }

      const providedHash = Buffer.from(hashOtpCode(pat.imu, code), 'hex');
      const expectedHash = Buffer.from(activeOtp.codeHash, 'hex');
      const valid =
        providedHash.length === expectedHash.length &&
        crypto.timingSafeEqual(providedHash, expectedHash);

      if (!valid) {
        await tx
          .update(otpConsents)
          .set({attemptsCount: activeOtp.attemptsCount + 1})
          .where(eq(otpConsents.id, activeOtp.id));
        throw new DmuRepoError(
          403,
          'Code d’autorisation invalide, expiré ou révoqué par le patient.',
        );
      }

      // Atomic conditional consume prevents concurrent OTP reuse race condition
      const [consumed] = await tx
        .update(otpConsents)
        .set({usedAt: now, usedByUserId: ctx.userId})
        .where(
          and(
            eq(otpConsents.id, activeOtp.id),
            isNull(otpConsents.usedAt),
            isNull(otpConsents.revokedAt),
            gt(otpConsents.expiresAt, now),
          ),
        )
        .returning({id: otpConsents.id});

      if (!consumed) {
        throw new DmuRepoError(
          403,
          'Ce code d’autorisation vient déjà d’être utilisé ou révoqué.',
        );
      }

      const aud = await insertAuditLogInTx(tx, {
        patientId: pat.id,
        patientImu: pat.imu,
        actorUserId: ctx.userId,
        actorName: ctx.displayName,
        actorRole: ROLE_DISPLAY_PUBLIC[ctx.role],
        establishmentId: ctx.establishmentId,
        establishmentName: ctx.establishment,
        mode: 'OTP',
        motif: 'Accès complet au dossier autorisé par code OTP patient',
        ipAddress: params.ipAddress,
      });

      const expiresAt = new Date(now.getTime() + ACCESS_GRANT_TTL_MS);
      const [grant] = await tx
        .insert(medicalAccessGrants)
        .values({
          patientId: pat.id,
          doctorUserId: ctx.userId,
          establishmentId: ctx.establishmentId,
          mode: 'OTP',
          otpConsentId: activeOtp.id,
          motif: 'Consentement patient par code OTP',
          auditLogId: aud.id,
          expiresAt,
        })
        .returning();

      await tx.insert(notifications).values({
        patientId: pat.id,
        type: 'ACCES_DOSSIER',
        channel: 'IN_APP',
        title: 'Accès autorisé à votre dossier',
        body: `${ctx.displayName} (${ctx.establishment}) a ouvert votre dossier via votre code OTP.`,
      });

      return {
        valid: true,
        grant: {
          id: grant.id,
          patientImu: pat.imu,
          mode: grant.mode,
          expiresAtMs: expiresAt.getTime(),
        },
      };
    });
  } catch (err) {
    wrapDbError(err, 'Erreur lors de la vérification du code d’autorisation.');
  }
}

export async function activateBreakGlassAccess(
  ctx: AuthContext,
  params: {patientImu: string; motif: string; ipAddress?: string},
) {
  if (ctx.role !== 'medecin') {
    throw new DmuRepoError(403, 'Seul un médecin habilité peut déclencher un bris de glace.');
  }
  const imu = String(params.patientImu || '').trim().toUpperCase();
  const motif = String(params.motif || '').trim();
  if (!imu || motif.length < 10) {
    throw new DmuRepoError(
      400,
      'Un motif clinique d’urgence d’au moins 10 caractères est obligatoire.',
    );
  }
  try {
    return await db.transaction(async (tx) => {
      const [pat] = await tx
        .select({id: patients.id, imu: patients.imu})
        .from(patients)
        .where(eq(patients.imu, imu))
        .limit(1);
      if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

      const now = new Date();
      const aud = await insertAuditLogInTx(tx, {
        patientId: pat.id,
        patientImu: pat.imu,
        actorUserId: ctx.userId,
        actorName: ctx.displayName,
        actorRole: ROLE_DISPLAY_PUBLIC[ctx.role],
        establishmentId: ctx.establishmentId,
        establishmentName: ctx.establishment,
        mode: 'BRIS_DE_GLACE',
        motif: `Bris de glace d’urgence : ${motif}`,
        ipAddress: params.ipAddress,
      });

      const expiresAt = new Date(now.getTime() + ACCESS_GRANT_TTL_MS);
      const [grant] = await tx
        .insert(medicalAccessGrants)
        .values({
          patientId: pat.id,
          doctorUserId: ctx.userId,
          establishmentId: ctx.establishmentId,
          mode: 'BRIS_DE_GLACE',
          motif,
          auditLogId: aud.id,
          expiresAt,
        })
        .returning();

      await tx.insert(notifications).values({
        patientId: pat.id,
        type: 'BRIS_DE_GLACE_ALERTE',
        channel: 'IN_APP',
        title: 'Alerte d’accès d’urgence (Bris de glace)',
        body: `${ctx.displayName} (${ctx.establishment}) a consulté votre dossier en urgence. Motif : ${motif}`,
      });

      return {
        granted: true,
        grant: {
          id: grant.id,
          patientImu: pat.imu,
          mode: grant.mode,
          expiresAtMs: expiresAt.getTime(),
        },
      };
    });
  } catch (err) {
    wrapDbError(err, 'Impossible d’activer l’accès d’urgence.');
  }
}

export async function revokeAccessGrant(ctx: AuthContext, grantId: string) {
  if (ctx.role !== 'patient' && ctx.role !== 'admin_national') {
    throw new DmuRepoError(403, 'Seul le patient titulaire peut révoquer cet accès.');
  }
  try {
    return await db.transaction(async (tx) => {
      const [grant] = await tx
        .select()
        .from(medicalAccessGrants)
        .where(eq(medicalAccessGrants.id, grantId))
        .limit(1);
      if (!grant) throw new DmuRepoError(404, 'Autorisation introuvable.');

      const [pat] = await tx
        .select({id: patients.id, imu: patients.imu})
        .from(patients)
        .where(eq(patients.id, grant.patientId))
        .limit(1);
      if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

      if (ctx.role === 'patient' && pat.imu !== ctx.identifiant) {
        throw new DmuRepoError(403, 'Accès interdit au dossier d’un autre patient.');
      }

      await tx
        .update(medicalAccessGrants)
        .set({revokedAt: new Date(), revokedByUserId: ctx.userId})
        .where(eq(medicalAccessGrants.id, grant.id));

      await insertAuditLogInTx(tx, {
        patientId: pat.id,
        patientImu: pat.imu,
        actorUserId: ctx.userId,
        actorName: ctx.displayName,
        actorRole: ROLE_DISPLAY_PUBLIC[ctx.role],
        establishmentId: ctx.establishmentId,
        establishmentName: ctx.establishment,
        mode: 'REVOCATION_ACCES',
        entityType: 'ACCESS_GRANT',
        entityId: grant.id,
        motif: 'Révocation de l’autorisation médecin par le patient',
      });

      return {ok: true};
    });
  } catch (err) {
    wrapDbError(err, 'Impossible de révoquer cette autorisation.');
  }
}

// ============================================================================
// Protected RBAC Sync Engine (atomic transactions + idempotency)
// ============================================================================
export async function processSyncItems(
  ctx: AuthContext,
  items: any[],
  ipAddress?: string,
) {
  const syncedIds: string[] = [];
  const rejected: Array<{id: string; reason: string}> = [];

  for (const item of items) {
    if (!item || !item.id || !item.type) continue;
    const itemId = String(item.id);
    const payload = item.payload || {};

    try {
      // Idempotency guard
      const [already] = await db
        .select({clientRequestId: syncOperations.clientRequestId})
        .from(syncOperations)
        .where(eq(syncOperations.clientRequestId, itemId))
        .limit(1);
      if (already) {
        syncedIds.push(itemId);
        continue;
      }

      await db.transaction(async (tx) => {
        if (item.type === 'PATIENT_CREATE' && payload.imu) {
          if (!['accueil', 'admin_etablissement', 'admin_national'].includes(ctx.role)) {
            throw new DmuRepoError(403, 'Rôle non autorisé à enregistrer un patient.');
          }
          const imu = String(payload.imu).trim().toUpperCase();
          const [exists] = await tx
            .select({id: patients.id})
            .from(patients)
            .where(eq(patients.imu, imu))
            .limit(1);
          if (exists) {
            throw new DmuRepoError(409, 'Un patient avec cet IMU existe déjà.');
          }
          const estId = ctx.establishmentId || (await ensureEstablishmentByName(ctx.establishment));
          const [newUser] = await tx
            .insert(users)
            .values({
              email: payload.email ? String(payload.email).trim().toLowerCase() : null,
              displayName: `${payload.prenom || ''} ${payload.nom || ''}`.trim() || imu,
              accountActivated: false,
              status: 'ACTIVE',
            })
            .returning({id: users.id});

          await tx.insert(userAssignments).values({
            userId: newUser.id,
            role: 'patient',
            establishmentId: estId,
            matricule: imu,
            actif: true,
          });

          const [createdPat] = await tx
            .insert(patients)
            .values({
              userId: newUser.id,
              imu,
              npi: payload.npi ? String(payload.npi).trim() : null,
              nom: String(payload.nom || '').trim().toUpperCase(),
              prenom: String(payload.prenom || '').trim(),
              dateNaissance: String(payload.dateNaissance || '1990-01-01'),
              sexe: payload.sexe === 'F' ? 'F' : 'M',
              adresse: String(payload.adresse || ''),
              telephone: String(payload.telephone || ''),
              email: payload.email ? String(payload.email).trim().toLowerCase() : null,
              groupeSanguin: payload.groupeSanguin || 'O+',
              photoUrl: String(payload.photoUrl || ''),
              photoHash: String(payload.photoHash || sha256Hex(imu)),
              registeredEstablishmentId: estId,
              accountActivated: false,
              createdByUserId: ctx.userId,
            })
            .returning({id: patients.id});

          if (Array.isArray(payload.contactsUrgence)) {
            for (let i = 0; i < payload.contactsUrgence.slice(0, 5).length; i++) {
              const c = payload.contactsUrgence[i];
              await tx.insert(patientEmergencyContacts).values({
                patientId: createdPat.id,
                priorityOrder: i + 1,
                nom: String(c.nom || ''),
                telephone: String(c.tel || ''),
                lien: String(c.lien || 'Proche'),
              });
            }
          }
          if (payload.couverture) {
            await tx.insert(patientCoverages).values({
              patientId: createdPat.id,
              type: ['ARCH', 'CNSS', 'Mutuelle', 'Aucune'].includes(payload.couverture.type)
                ? payload.couverture.type
                : 'Aucune',
              numeroAssure: String(payload.couverture.numero || ''),
              statut: String(payload.couverture.statut || 'Actif'),
            });
          }
          if (Array.isArray(payload.allergies)) {
            for (const a of payload.allergies) {
              await tx.insert(patientAllergies).values({
                patientId: createdPat.id,
                substance: String(a.substance || ''),
                codeCim10: String(a.codeCim10 || 'Z88.9'),
                severite: a.severite === 'Modérée' ? 'Modérée' : 'Critique',
                recordedByUserId: ctx.userId,
              });
            }
          }
          if (Array.isArray(payload.pathologies)) {
            for (const m of payload.pathologies) {
              await tx.insert(patientChronicConditions).values({
                patientId: createdPat.id,
                libelle: String(m.libelle || ''),
                codeCim10: String(m.codeCim10 || 'R69'),
                recordedByUserId: ctx.userId,
              });
            }
          }

          await insertAuditLogInTx(tx, {
            patientId: createdPat.id,
            patientImu: imu,
            actorUserId: ctx.userId,
            actorName: ctx.displayName,
            actorRole: ROLE_DISPLAY_PUBLIC[ctx.role],
            establishmentId: estId,
            establishmentName: ctx.establishment,
            mode: 'CREATION_PATIENT',
            motif: 'Création du dossier patient unique',
            ipAddress,
          });
        } else if (item.type === 'PATIENT_UPDATE' && payload.imu) {
          const imu = String(payload.imu).trim().toUpperCase();
          const [pat] = await tx.select().from(patients).where(eq(patients.imu, imu)).limit(1);
          if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

          if (ctx.role === 'patient') {
            if (pat.imu !== ctx.identifiant) {
              throw new DmuRepoError(403, 'Accès interdit au dossier d’un autre patient.');
            }
            // Patient may update contact info & emergency contacts ONLY
            await tx
              .update(patients)
              .set({
                telephone: typeof payload.telephone === 'string' ? payload.telephone : pat.telephone,
                adresse: typeof payload.adresse === 'string' ? payload.adresse : pat.adresse,
                updatedAt: new Date(),
              })
              .where(eq(patients.id, pat.id));

            if (Array.isArray(payload.contactsUrgence)) {
              await tx
                .delete(patientEmergencyContacts)
                .where(eq(patientEmergencyContacts.patientId, pat.id));
              for (let i = 0; i < payload.contactsUrgence.slice(0, 5).length; i++) {
                const c = payload.contactsUrgence[i];
                await tx.insert(patientEmergencyContacts).values({
                  patientId: pat.id,
                  priorityOrder: i + 1,
                  nom: String(c.nom || ''),
                  telephone: String(c.tel || ''),
                  lien: String(c.lien || 'Proche'),
                });
              }
            }
          } else if (['accueil', 'admin_etablissement', 'admin_national'].includes(ctx.role)) {
            await tx
              .update(patients)
              .set({
                npi: typeof payload.npi === 'string' ? payload.npi : pat.npi,
                adresse: typeof payload.adresse === 'string' ? payload.adresse : pat.adresse,
                telephone: typeof payload.telephone === 'string' ? payload.telephone : pat.telephone,
                email: typeof payload.email === 'string' ? payload.email : pat.email,
                updatedAt: new Date(),
              })
              .where(eq(patients.id, pat.id));
            if (Array.isArray(payload.contactsUrgence)) {
              await tx
                .delete(patientEmergencyContacts)
                .where(eq(patientEmergencyContacts.patientId, pat.id));
              for (let i = 0; i < payload.contactsUrgence.slice(0, 5).length; i++) {
                const c = payload.contactsUrgence[i];
                await tx.insert(patientEmergencyContacts).values({
                  patientId: pat.id,
                  priorityOrder: i + 1,
                  nom: String(c.nom || ''),
                  telephone: String(c.tel || ''),
                  lien: String(c.lien || 'Proche'),
                });
              }
            }
            if (payload.couverture) {
              await tx.delete(patientCoverages).where(eq(patientCoverages.patientId, pat.id));
              await tx.insert(patientCoverages).values({
                patientId: pat.id,
                type: ['ARCH', 'CNSS', 'Mutuelle', 'Aucune'].includes(payload.couverture.type)
                  ? payload.couverture.type
                  : 'Aucune',
                numeroAssure: String(payload.couverture.numero || ''),
                statut: String(payload.couverture.statut || 'Actif'),
              });
            }
          } else if (ctx.role === 'medecin') {
            // Doctors must hold an active OTP / Bris-de-glace grant to modify clinical fields
            const [grant] = await tx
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
                'Autorisation patient (OTP ou bris de glace justifié) requise pour modifier le dossier clinique.',
              );
            }
            // Replace active clinical lists strictly (never touch admin/identity/password fields!)
            if (Array.isArray(payload.allergies)) {
              await tx
                .update(patientAllergies)
                .set({statut: 'INACTIVE'})
                .where(eq(patientAllergies.patientId, pat.id));
              for (const a of payload.allergies) {
                await tx.insert(patientAllergies).values({
                  patientId: pat.id,
                  substance: String(a.substance || ''),
                  codeCim10: String(a.codeCim10 || 'Z88.9'),
                  severite: a.severite === 'Modérée' ? 'Modérée' : 'Critique',
                  statut: 'ACTIVE',
                  recordedByUserId: ctx.userId,
                });
              }
            }
            if (Array.isArray(payload.pathologies)) {
              await tx
                .update(patientChronicConditions)
                .set({statut: 'RESOLUE'})
                .where(eq(patientChronicConditions.patientId, pat.id));
              for (const m of payload.pathologies) {
                await tx.insert(patientChronicConditions).values({
                  patientId: pat.id,
                  libelle: String(m.libelle || ''),
                  codeCim10: String(m.codeCim10 || 'R69'),
                  statut: 'ACTIVE',
                  recordedByUserId: ctx.userId,
                });
              }
            }
            await tx.update(patients).set({updatedAt: new Date()}).where(eq(patients.id, pat.id));
          } else {
            throw new DmuRepoError(403, 'Rôle non autorisé à modifier ce dossier patient.');
          }
        } else if (item.type === 'STAFF_UPSERT' && payload.identifiant) {
          if (!['admin_etablissement', 'admin_national'].includes(ctx.role)) {
            throw new DmuRepoError(403, 'Administration requise pour gérer le personnel.');
          }
          const allowedRoles = [
            'accueil',
            'infirmier',
            'medecin',
            'laborantin',
            'pharmacien',
            'admin_etablissement',
            'admin_national',
          ];
          if (!allowedRoles.includes(String(payload.role || ''))) {
            throw new DmuRepoError(400, 'Rôle personnel invalide.');
          }
          const matricule = String(payload.identifiant).trim().toUpperCase();
          const estName = String(payload.etablissement || ctx.establishment).trim();
          if (
            ctx.role === 'admin_etablissement' &&
            (estName !== ctx.establishment || payload.role === 'admin_national')
          ) {
            throw new DmuRepoError(
              403,
              'Un administrateur d’établissement ne gère que son propre établissement.',
            );
          }
          const estId = await ensureEstablishmentByName(estName);
          const svcId = await ensureService(
            estId,
            String(payload.service || 'Médecine d’Urgence'),
            payload.role === 'laborantin' || payload.role === 'pharmacien'
              ? 'MEDICO_TECHNIQUE'
              : payload.role === 'accueil' || String(payload.role).startsWith('admin')
                ? 'ADMIN'
                : 'CLINIQUE',
          );

          const [existing] = await tx
            .select({
              id: userAssignments.id,
              userId: userAssignments.userId,
              establishmentId: userAssignments.establishmentId,
            })
            .from(userAssignments)
            .where(eq(userAssignments.matricule, matricule))
            .limit(1);

          if (existing) {
            if (
              ctx.role === 'admin_etablissement' &&
              existing.establishmentId !== ctx.establishmentId
            ) {
              throw new DmuRepoError(403, 'Personnel hors de votre établissement.');
            }
            await tx
              .update(users)
              .set({
                displayName: String(payload.nomComplet || matricule),
                email: payload.email ? String(payload.email).trim().toLowerCase() : null,
                status: payload.actif === false ? 'SUSPENDED' : 'ACTIVE',
                updatedAt: new Date(),
              })
              .where(eq(users.id, existing.userId));
            await tx
              .update(userAssignments)
              .set({
                role: payload.role,
                establishmentId: estId,
                serviceId: svcId,
                numeroOrdre: payload.numeroOrdre || null,
                actif: payload.actif !== false,
                updatedAt: new Date(),
              })
              .where(eq(userAssignments.id, existing.id));
          } else {
            const [createdUser] = await tx
              .insert(users)
              .values({
                displayName: String(payload.nomComplet || matricule),
                email: payload.email ? String(payload.email).trim().toLowerCase() : null,
                accountActivated: false,
                status: payload.actif === false ? 'SUSPENDED' : 'ACTIVE',
              })
              .returning({id: users.id});
            await tx.insert(userAssignments).values({
              userId: createdUser.id,
              role: payload.role,
              establishmentId: estId,
              serviceId: svcId,
              matricule,
              numeroOrdre: payload.numeroOrdre || null,
              actif: payload.actif !== false,
              grantedByUserId: ctx.userId,
            });
          }
        } else if (item.type === 'TRIAGE_EPISODE' && payload.id) {
          if (
            !['accueil', 'infirmier', 'medecin', 'admin_etablissement', 'admin_national'].includes(
              ctx.role,
            )
          ) {
            throw new DmuRepoError(403, 'Rôle non autorisé à créer un épisode de soins.');
          }
          const patImu = String(payload.patientImu || '').trim().toUpperCase();
          const [pat] = await tx
            .select({id: patients.id})
            .from(patients)
            .where(eq(patients.imu, patImu))
            .limit(1);
          if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

          const estId = ctx.establishmentId || (await ensureEstablishmentByName(ctx.establishment));
          await tx
            .insert(careEpisodes)
            .values({
              episodeCode: String(payload.id),
              patientId: pat.id,
              establishmentId: estId,
              priorite: payload.priorite === 'URGENCE_VITALE' ? 'URGENCE_VITALE' : 'CIRCUIT_STANDARD',
              statut: 'ATTENTE_CONSTANTES',
              motifArrivee: String(payload.motifArrivee || ''),
              couvertureVerifiee: Boolean(payload.couvertureVerifiee),
              triagedByUserId: ctx.userId,
              triParNom: ctx.displayName, // Always stamped from authenticated session!
              clientRequestId: itemId,
            })
            .onConflictDoNothing({target: careEpisodes.episodeCode});
        } else if (item.type === 'VITALS' && payload.episodeId) {
          if (!['infirmier', 'medecin'].includes(ctx.role)) {
            throw new DmuRepoError(
              403,
              'Seul un infirmier ou médecin peut saisir les constantes.',
            );
          }
          const [ep] = await tx
            .select()
            .from(careEpisodes)
            .where(eq(careEpisodes.episodeCode, String(payload.episodeId)))
            .limit(1);
          if (!ep || ep.statut === 'CLOTURE') {
            throw new DmuRepoError(409, 'Épisode introuvable ou déjà clôturé.');
          }
          if (
            ctx.role !== 'admin_national' &&
            ctx.establishmentId &&
            ep.establishmentId !== ctx.establishmentId
          ) {
            throw new DmuRepoError(
              403,
              'Vous ne pouvez pas saisir de constantes pour un épisode d’un autre établissement.',
            );
          }

          await tx.insert(vitalSigns).values({
            episodeId: ep.id,
            patientId: ep.patientId,
            recordedByUserId: ctx.userId,
            infirmierNom: ctx.displayName, // Stamped from session!
            taSystolique: Number(payload.taSystolique || 120),
            taDiastolique: Number(payload.taDiastolique || 80),
            temperature: String(payload.temperature ?? 37.0),
            pouls: Number(payload.pouls || 75),
            spo2: Number(payload.spo2 || 98),
            glycemie: String(payload.glycemie ?? 1.0),
            poids: payload.poids != null ? String(payload.poids) : null,
            taille: payload.taille != null ? String(payload.taille) : null,
            motif: String(payload.motif || ''),
            criticalAlerts: Array.isArray(payload.alertesCritiques) ? payload.alertesCritiques : [],
            entryDurationSec: Number(payload.saisieDureeSec || 0),
            clientRequestId: itemId,
          });

          if (ep.statut === 'ATTENTE_CONSTANTES' || ep.statut === 'TRIAGE') {
            await tx
              .update(careEpisodes)
              .set({statut: 'ATTENTE_MEDECIN'})
              .where(eq(careEpisodes.id, ep.id));
          }
        } else if (item.type === 'CONSULTATION' && payload.episodeId) {
          if (ctx.role !== 'medecin') {
            throw new DmuRepoError(403, 'Seul un médecin peut valider une consultation.');
          }
          const [ep] = await tx
            .select()
            .from(careEpisodes)
            .where(eq(careEpisodes.episodeCode, String(payload.episodeId)))
            .limit(1);
          if (!ep) throw new DmuRepoError(404, 'Épisode introuvable.');
          if (ep.statut === 'CLOTURE') {
            throw new DmuRepoError(
              409,
              'Une consultation validée est immuable et ne peut être modifiée.',
            );
          }

          // P0: Enforce active medical_access_grant server-side!
          const [grant] = await tx
            .select()
            .from(medicalAccessGrants)
            .where(
              and(
                eq(medicalAccessGrants.patientId, ep.patientId),
                eq(medicalAccessGrants.doctorUserId, ctx.userId),
                isNull(medicalAccessGrants.revokedAt),
                gt(medicalAccessGrants.expiresAt, new Date()),
              ),
            )
            .orderBy(desc(medicalAccessGrants.grantedAt))
            .limit(1);

          if (!grant) {
            throw new DmuRepoError(
              403,
              'Accès médical verrouillé : validez d’abord le code OTP du patient ou déclenchez un bris de glace justifié.',
            );
          }

          const estId = ctx.establishmentId || ep.establishmentId;
          const [cons] = await tx
            .insert(consultations)
            .values({
              episodeId: ep.id,
              patientId: ep.patientId,
              doctorUserId: ctx.userId,
              medecinNom: ctx.displayName,
              establishmentId: estId,
              accessGrantId: grant.id,
              modeAcces: grant.mode,
              motifBrisDeGlace: grant.mode === 'BRIS_DE_GLACE' ? grant.motif : null,
              diagnostic: String(payload.diagnostic || ''),
              codeCim10: String(payload.codeCim10 || 'R69'),
              observations: String(payload.observations || ''),
              transferNote: payload.ficheTransfert || null,
              statut: 'VALIDATED',
              clientRequestId: itemId,
            })
            .returning({id: consultations.id});

          await tx
            .update(careEpisodes)
            .set({statut: 'CLOTURE', closedAt: new Date()})
            .where(eq(careEpisodes.id, ep.id));

          const rxItems: any[] = Array.isArray(payload.ordonnance) ? payload.ordonnance : [];
          if (rxItems.length > 0) {
            const [rx] = await tx
              .insert(prescriptions)
              .values({
                consultationId: cons.id,
                patientId: ep.patientId,
                prescriberUserId: ctx.userId,
                establishmentId: estId,
                statut: 'ACTIVE',
              })
              .returning({id: prescriptions.id});

            for (const r of rxItems) {
              const [pItem] = await tx
                .insert(prescriptionItems)
                .values({
                  prescriptionId: rx.id,
                  medicament: String(r.medicament || ''),
                  posologie: String(r.posologie || ''),
                  duree: String(r.duree || ''),
                })
                .returning({id: prescriptionItems.id});

              await tx.insert(patientTreatments).values({
                patientId: ep.patientId,
                medicament: String(r.medicament || ''),
                posologie: String(r.posologie || ''),
                statut: 'En cours',
                prescriptionItemId: pItem.id,
                updatedByUserId: ctx.userId,
              });
            }
          }

          const exams: string[] = Array.isArray(payload.examensDemandes)
            ? payload.examensDemandes
            : [];
          for (const exam of exams) {
            const cleanExam = String(exam || '').trim();
            if (!cleanExam) continue;
            await tx.insert(labOrders).values({
              orderCode: `LAB-${Date.now().toString().slice(-6)}-${crypto.randomInt(10, 99)}`,
              episodeId: ep.id,
              consultationId: cons.id,
              patientId: ep.patientId,
              requestedByUserId: ctx.userId,
              demandeParNom: ctx.displayName,
              targetEstablishmentId: estId,
              examen: cleanExam,
              categorie:
                cleanExam.toLowerCase().includes('radio') ||
                cleanExam.toLowerCase().includes('ecg')
                  ? 'Imagerie'
                  : 'Biologie',
              statut: 'Demandé',
            });
          }
        } else if (item.type === 'LAB_RESULT' && payload.id) {
          // P0: Only laborantin may deposit/validate results — doctors CANNOT overwrite!
          if (ctx.role !== 'laborantin') {
            throw new DmuRepoError(
              403,
              'Seul un laborantin peut déposer et valider un résultat d’analyse.',
            );
          }
          const orderCode = String(payload.id);
          const [order] = await tx
            .select()
            .from(labOrders)
            .where(eq(labOrders.orderCode, orderCode))
            .limit(1);

          if (!order) {
            // Standalone lab result creation
            const patImu = String(payload.patientImu || '').trim().toUpperCase();
            const [pat] = await tx
              .select({id: patients.id})
              .from(patients)
              .where(eq(patients.imu, patImu))
              .limit(1);
            if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

            const [newOrder] = await tx
              .insert(labOrders)
              .values({
                orderCode,
                patientId: pat.id,
                requestedByUserId: ctx.userId,
                demandeParNom: ctx.displayName,
                targetEstablishmentId: ctx.establishmentId,
                examen: String(payload.examen || 'Analyse biologique'),
                categorie: ['Biologie', 'Imagerie', 'Analyse diverse'].includes(payload.categorie)
                  ? payload.categorie
                  : 'Biologie',
                statut: payload.statut === 'Résultat disponible' ? 'Résultat disponible' : 'Demandé',
              })
              .returning();

            if (payload.statut === 'Résultat disponible' && payload.resultat) {
              await tx.insert(labResults).values({
                labOrderId: newOrder.id,
                labUserId: ctx.userId,
                laborantinNom: ctx.displayName,
                resultat: String(payload.resultat),
                conclusion: payload.conclusion || null,
                statut: 'VALIDATED',
              });
            }
          } else {
            const [existingResult] = await tx
              .select()
              .from(labResults)
              .where(eq(labResults.labOrderId, order.id))
              .limit(1);
            if (existingResult && existingResult.statut === 'VALIDATED') {
              throw new DmuRepoError(
                409,
                'Ce résultat est déjà validé et verrouillé. Utilisez un addendum.',
              );
            }
            if (payload.statut === 'Résultat disponible') {
              await tx.insert(labResults).values({
                labOrderId: order.id,
                labUserId: ctx.userId,
                laborantinNom: ctx.displayName,
                resultat: String(payload.resultat || ''),
                conclusion: payload.conclusion || null,
                statut: 'VALIDATED',
              });
              await tx
                .update(labOrders)
                .set({statut: 'Résultat disponible'})
                .where(eq(labOrders.id, order.id));
              await tx.insert(notifications).values({
                patientId: order.patientId,
                type: 'RESULTAT_LABO',
                channel: 'IN_APP',
                title: 'Nouveau résultat d’analyse disponible',
                body: `Votre examen « ${order.examen} » a été validé par le laboratoire.`,
              });
            }
          }
        } else if (item.type === 'PHARMACY_DISPENSE' && payload.episodeId) {
          if (ctx.role !== 'pharmacien') {
            throw new DmuRepoError(403, 'Seul un pharmacien peut confirmer la délivrance.');
          }
          const [ep] = await tx
            .select()
            .from(careEpisodes)
            .where(eq(careEpisodes.episodeCode, String(payload.episodeId)))
            .limit(1);
          if (!ep) throw new DmuRepoError(404, 'Épisode introuvable.');
          const [cons] = await tx
            .select()
            .from(consultations)
            .where(eq(consultations.episodeId, ep.id))
            .limit(1);
          if (!cons) throw new DmuRepoError(404, 'Ordonnance introuvable.');
          const [rx] = await tx
            .select()
            .from(prescriptions)
            .where(eq(prescriptions.consultationId, cons.id))
            .limit(1);
          if (!rx) throw new DmuRepoError(404, 'Ordonnance introuvable.');

          // Prevent double-dispensation atomically
          const [claimedRx] = await tx
            .update(prescriptions)
            .set({statut: 'DELIVREE'})
            .where(and(eq(prescriptions.id, rx.id), eq(prescriptions.statut, 'ACTIVE')))
            .returning({id: prescriptions.id});
          if (!claimedRx) {
            throw new DmuRepoError(
              409,
              'Cette ordonnance a déjà été intégralement délivrée ou annulée.',
            );
          }

          await tx.insert(dispensations).values({
            prescriptionId: rx.id,
            pharmacistUserId: ctx.userId,
            pharmacienNom: ctx.displayName,
            establishmentId: ctx.establishmentId,
            officine: String(payload.delivrance?.officine || ctx.establishment),
            statut: 'COMPLETE',
            note: payload.delivrance?.note || null,
            clientRequestId: itemId,
          });
          await tx.insert(notifications).values({
            patientId: ep.patientId,
            type: 'ORDONNANCE_DELIVREE',
            channel: 'IN_APP',
            title: 'Ordonnance délivrée en pharmacie',
            body: `Délivrée par ${ctx.displayName} (${payload.delivrance?.officine || ctx.establishment}).`,
          });
        } else if (item.type === 'APPOINTMENT_CREATE' && payload.id) {
          if (
            !['accueil', 'medecin', 'admin_etablissement', 'admin_national'].includes(ctx.role)
          ) {
            throw new DmuRepoError(403, 'Rôle non autorisé à programmer un rendez-vous.');
          }
          const code = String(payload.id);
          const patImu = String(payload.patientImu || '').trim().toUpperCase();
          const [pat] = await tx
            .select({id: patients.id})
            .from(patients)
            .where(eq(patients.imu, patImu))
            .limit(1);
          if (!pat) throw new DmuRepoError(404, 'Patient introuvable.');

          const estId = ctx.establishmentId || (await ensureEstablishmentByName(String(payload.etablissement || ctx.establishment)));
          const svcId = await ensureService(estId, String(payload.service || 'Médecine d’Urgence'), 'CLINIQUE');

          const [existingAppt] = await tx
            .select({id: appointments.id, establishmentId: appointments.establishmentId})
            .from(appointments)
            .where(eq(appointments.appointmentCode, code))
            .limit(1);
          if (existingAppt) {
            if (
              ctx.role !== 'admin_national' &&
              ctx.establishmentId &&
              existingAppt.establishmentId !== ctx.establishmentId
            ) {
              throw new DmuRepoError(
                403,
                'Impossible de modifier un rendez-vous appartenant à un autre établissement.',
              );
            }
            await tx
              .update(appointments)
              .set({
                statut: ['Planifié', 'Confirmé', 'Honoré', 'Annulé'].includes(payload.statut)
                  ? payload.statut
                  : 'Planifié',
                updatedByUserId: ctx.userId,
                updatedAt: new Date(),
              })
              .where(eq(appointments.id, existingAppt.id));
          } else {
            await tx.insert(appointments).values({
              appointmentCode: code,
              patientId: pat.id,
              establishmentId: estId,
              serviceId: svcId,
              serviceName: String(payload.service || 'Médecine d’Urgence'),
              medecinNom: String(payload.medecinNom || 'Médecin'),
              scheduledAt: payload.dateHeure ? new Date(payload.dateHeure) : new Date(),
              motif: String(payload.motif || ''),
              statut: ['Planifié', 'Confirmé', 'Honoré', 'Annulé'].includes(payload.statut)
                ? payload.statut
                : 'Planifié',
              createdByUserId: ctx.userId,
              creeParNom: ctx.displayName,
              clientRequestId: itemId,
            });
          }
        } else if (item.type === 'AUDIT' && payload.id) {
          // Only non-sensitive QR offline scan acknowledgements may be submitted by staff.
          // Security-critical audit events (OTP, BRIS_DE_GLACE, ADMINISTRATION, etc.) are server-only!
          if (ctx.role === 'patient' || payload.mode !== 'QR_OFFLINE') {
            throw new DmuRepoError(
              403,
              'Seuls les journaux de lecture QR hors-ligne du personnel soignant peuvent être synchronisés.',
            );
          }
          const patImu = String(payload.patientImu || '').trim().toUpperCase();
          const [pat] = patImu
            ? await tx.select({id: patients.id}).from(patients).where(eq(patients.imu, patImu)).limit(1)
            : [];

          await insertAuditLogInTx(tx, {
            patientId: pat?.id || null,
            patientImu: patImu,
            actorUserId: ctx.userId,
            actorName: ctx.displayName,
            actorRole: ROLE_DISPLAY_PUBLIC[ctx.role],
            establishmentId: ctx.establishmentId,
            establishmentName: ctx.establishment,
            mode: 'QR_OFFLINE',
            motif: String(payload.motif || 'Scan QR hors-ligne'),
            ipAddress,
          });
        } else {
          throw new DmuRepoError(400, 'Type de synchronisation inconnu.');
        }

        await tx
          .insert(syncOperations)
          .values({
            clientRequestId: itemId,
            userId: ctx.userId,
            operationType: String(item.type),
            status: 'PROCESSED',
          })
          .onConflictDoNothing();
      });

      syncedIds.push(itemId);
    } catch (err) {
      const reason =
        err instanceof DmuRepoError
          ? err.message
          : 'Erreur interne lors du traitement de cette opération.';
      if (!(err instanceof DmuRepoError)) {
        console.error('[DMU Sync Error]:', item.type, err);
      }
      rejected.push({id: itemId, reason});
    }
  }

  const store = await getFilteredState(ctx);
  return {syncedIds, rejected, store};
}
