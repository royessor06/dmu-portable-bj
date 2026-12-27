import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {and, eq} from 'drizzle-orm';
import {db} from './index.ts';
import {ensureActiveSigningKey} from './qrSigner.ts';
import {
  appointments,
  auditLogs,
  careEpisodes,
  consultations,
  dispensations,
  establishments,
  labOrders,
  labResults,
  medicalAccessGrants,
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
  userAssignments,
  users,
  vitalSigns,
} from './schema.ts';

export function getBootstrapNationalAdminEmail(): string {
  return (process.env['DMU_BOOTSTRAP_NATIONAL_ADMIN_EMAIL'] || '').trim().toLowerCase();
}

const PILOT_ESTABLISHMENTS = [
  {
    code: 'CHIC-CALAVI',
    nom: 'CHIC d’Abomey-Calavi',
    type: 'CHIC' as const,
    departement: 'Atlantique',
    commune: 'Abomey-Calavi',
  },
  {
    code: 'CNHU-HKM',
    nom: 'CNHU-HKM Cotonou',
    type: 'CNHU' as const,
    departement: 'Littoral',
    commune: 'Cotonou',
  },
  {
    code: 'HZ-OUIDAH',
    nom: 'Hôpital de Zone de Ouidah',
    type: 'HOPITAL_ZONE' as const,
    departement: 'Atlantique',
    commune: 'Ouidah',
  },
  {
    code: 'CL-STE-THERESE',
    nom: 'Clinique Sainte-Thérèse',
    type: 'CLINIQUE' as const,
    departement: 'Littoral',
    commune: 'Cotonou',
  },
  {
    code: 'MS-PDSN',
    nom: 'Ministère de la Santé (PDSN)',
    type: 'ADMINISTRATION' as const,
    departement: 'Littoral',
    commune: 'Cotonou',
  },
];

const DEFAULT_SERVICES_BY_TYPE: Array<{nom: string; categorie: 'CLINIQUE' | 'MEDICO_TECHNIQUE' | 'ADMIN'}> = [
  {nom: 'Accueil & Tri Urgences', categorie: 'ADMIN'},
  {nom: 'Urgences — Constantes', categorie: 'CLINIQUE'},
  {nom: 'Médecine d’Urgence', categorie: 'CLINIQUE'},
  {nom: 'Hématologie Clinique', categorie: 'CLINIQUE'},
  {nom: 'Endocrinologie / Diabétologie', categorie: 'CLINIQUE'},
  {nom: 'Laboratoire Central & Biologie', categorie: 'MEDICO_TECHNIQUE'},
  {nom: 'Pharmacie Hospitalière', categorie: 'MEDICO_TECHNIQUE'},
  {nom: 'Administration Établissement', categorie: 'ADMIN'},
  {nom: 'Supervision Nationale', categorie: 'ADMIN'},
];

const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function mapRoleLabelToEnum(
  role: string,
):
  | 'patient'
  | 'accueil'
  | 'infirmier'
  | 'medecin'
  | 'laborantin'
  | 'pharmacien'
  | 'admin_etablissement'
  | 'admin_national' {
  switch (role) {
    case 'patient':
    case 'accueil':
    case 'infirmier':
    case 'medecin':
    case 'laborantin':
    case 'pharmacien':
    case 'admin_etablissement':
    case 'admin_national':
      return role;
    default:
      return 'medecin';
  }
}

export async function ensureEstablishmentByName(nom: string): Promise<string> {
  const cleanName = nom.trim() || 'CHIC d’Abomey-Calavi';
  const [existing] = await db
    .select({id: establishments.id})
    .from(establishments)
    .where(eq(establishments.nom, cleanName))
    .limit(1);
  if (existing) return existing.id;

  const code = `EST-${sha256Hex(cleanName).slice(0, 8).toUpperCase()}`;
  const [inserted] = await db
    .insert(establishments)
    .values({
      code,
      nom: cleanName,
      type: cleanName.toLowerCase().includes('ministère')
        ? 'ADMINISTRATION'
        : cleanName.toLowerCase().includes('cnhu')
          ? 'CNHU'
          : cleanName.toLowerCase().includes('chic')
            ? 'CHIC'
            : cleanName.toLowerCase().includes('clinique')
              ? 'CLINIQUE'
              : 'HOPITAL_ZONE',
      departement: 'Atlantique',
      commune: 'Abomey-Calavi',
    })
    .onConflictDoNothing({target: establishments.nom})
    .returning({id: establishments.id});

  if (inserted) return inserted.id;
  const [refetched] = await db
    .select({id: establishments.id})
    .from(establishments)
    .where(eq(establishments.nom, cleanName))
    .limit(1);
  return refetched!.id;
}

export async function ensureService(
  establishmentId: string,
  nom: string,
  categorie: 'CLINIQUE' | 'MEDICO_TECHNIQUE' | 'ADMIN' = 'CLINIQUE',
): Promise<string> {
  const cleanNom = nom.trim() || 'Médecine d’Urgence';
  const [existing] = await db
    .select({id: services.id})
    .from(services)
    .where(and(eq(services.establishmentId, establishmentId), eq(services.nom, cleanNom)))
    .limit(1);
  if (existing) return existing.id;

  const [inserted] = await db
    .insert(services)
    .values({establishmentId, nom: cleanNom, categorie})
    .onConflictDoNothing()
    .returning({id: services.id});

  if (inserted) return inserted.id;
  const [refetched] = await db
    .select({id: services.id})
    .from(services)
    .where(and(eq(services.establishmentId, establishmentId), eq(services.nom, cleanNom)))
    .limit(1);
  return refetched!.id;
}

export async function runIdempotentSeed(): Promise<void> {
  // 1. Ensure active server-side ES256 QR signing key exists
  await ensureActiveSigningKey();

  // 2. Seed pilot establishments & default services
  const estMap = new Map<string, string>();
  for (const est of PILOT_ESTABLISHMENTS) {
    await db
      .insert(establishments)
      .values(est)
      .onConflictDoNothing({target: establishments.code});
    const [row] = await db
      .select({id: establishments.id})
      .from(establishments)
      .where(eq(establishments.nom, est.nom))
      .limit(1);
    if (row) {
      estMap.set(est.nom, row.id);
      for (const svc of DEFAULT_SERVICES_BY_TYPE) {
        await db
          .insert(services)
          .values({
            establishmentId: row.id,
            nom: svc.nom,
            categorie: svc.categorie,
          })
          .onConflictDoNothing();
      }
    }
  }

  // 3. Load legacy dmu-store.json read-only (NEVER delete or modify it!)
  const storePath = path.join(process.cwd(), 'data', 'dmu-store.json');
  if (!fs.existsSync(storePath)) {
    return;
  }
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8'));

  // 4. Import staff & user_assignments idempotently
  const staffRows: any[] = Array.isArray(raw.staff) ? raw.staff : [];
  const userByName = new Map<string, string>();
  for (const s of staffRows) {
    const matricule = String(s.identifiant || '').trim().toUpperCase();
    if (!matricule) continue;
    const estId =
      estMap.get(s.etablissement) || (await ensureEstablishmentByName(s.etablissement || 'CHIC d’Abomey-Calavi'));
    const svcId = await ensureService(
      estId,
      s.service || 'Médecine d’Urgence',
      s.role === 'laborantin' || s.role === 'pharmacien'
        ? 'MEDICO_TECHNIQUE'
        : s.role === 'accueil' || s.role.startsWith('admin')
          ? 'ADMIN'
          : 'CLINIQUE',
    );

    const [existingAssign] = await db
      .select({id: userAssignments.id, userId: userAssignments.userId})
      .from(userAssignments)
      .where(eq(userAssignments.matricule, matricule))
      .limit(1);

    const bootstrapAdminEmail = getBootstrapNationalAdminEmail();

    if (existingAssign) {
      userByName.set(String(s.nomComplet || ''), existingAssign.userId);
      // Ensure bootstrap admin email is linked to ADM-NAT-01 if configured via env and not already assigned
      if (matricule === 'ADM-NAT-01' && bootstrapAdminEmail) {
        const [u] = await db
          .select({email: users.email})
          .from(users)
          .where(eq(users.id, existingAssign.userId))
          .limit(1);
        if (u && !u.email) {
          await db
            .update(users)
            .set({email: bootstrapAdminEmail})
            .where(eq(users.id, existingAssign.userId));
        }
      }
      continue;
    }

    const validHash =
      typeof s.motDePasseHash === 'string' && s.motDePasseHash.startsWith('scrypt$')
        ? s.motDePasseHash
        : null;

    const [createdUser] = await db
      .insert(users)
      .values({
        email: matricule === 'ADM-NAT-01' && bootstrapAdminEmail ? bootstrapAdminEmail : null,
        displayName: String(s.nomComplet || matricule),
        passwordHash: validHash,
        accountActivated: Boolean(s.compteActive && validHash),
        status: s.actif === false ? 'SUSPENDED' : 'ACTIVE',
      })
      .returning({id: users.id});

    await db
      .insert(userAssignments)
      .values({
        userId: createdUser.id,
        role: mapRoleLabelToEnum(s.role),
        establishmentId: estId,
        serviceId: svcId,
        matricule,
        numeroOrdre: s.numeroOrdre || null,
        actif: s.actif !== false,
      })
      .onConflictDoNothing({target: userAssignments.matricule});

    userByName.set(String(s.nomComplet || ''), createdUser.id);
  }

  // Ensure bootstrap national admin email (when configured via env) has an active admin_national assignment
  const bootstrapAdminEmail = getBootstrapNationalAdminEmail();
  if (bootstrapAdminEmail) {
    const [adminUserByEmail] = await db
      .select({id: users.id})
      .from(users)
      .where(eq(users.email, bootstrapAdminEmail))
      .limit(1);
    if (!adminUserByEmail) {
      const pdsnId =
        estMap.get('Ministère de la Santé (PDSN)') ||
        (await ensureEstablishmentByName('Ministère de la Santé (PDSN)'));
      const svcId = await ensureService(pdsnId, 'Supervision Nationale', 'ADMIN');
      const [createdAdmin] = await db
        .insert(users)
        .values({
          email: bootstrapAdminEmail,
          displayName: 'Coordination Nationale DMU',
          accountActivated: true,
          status: 'ACTIVE',
        })
        .returning({id: users.id});
      await db
        .insert(userAssignments)
        .values({
          userId: createdAdmin.id,
          role: 'admin_national',
          establishmentId: pdsnId,
          serviceId: svcId,
          matricule: 'ADM-NAT-01',
          actif: true,
        })
        .onConflictDoNothing({target: userAssignments.matricule});
    }
  }

  // 5. Import patients & normalized Module 2/3 tables idempotently
  const patientRows: any[] = Array.isArray(raw.patients) ? raw.patients : [];
  const patientIdByImu = new Map<string, string>();
  const defaultEstId =
    estMap.get('CHIC d’Abomey-Calavi') || (await ensureEstablishmentByName('CHIC d’Abomey-Calavi'));

  for (const p of patientRows) {
    const imu = String(p.imu || '').trim().toUpperCase();
    if (!imu) continue;
    const [existingPat] = await db
      .select({id: patients.id})
      .from(patients)
      .where(eq(patients.imu, imu))
      .limit(1);
    if (existingPat) {
      patientIdByImu.set(imu, existingPat.id);
      continue;
    }

    const validHash =
      typeof p.motDePasseHash === 'string' && p.motDePasseHash.startsWith('scrypt$')
        ? p.motDePasseHash
        : null;

    const [createdUser] = await db
      .insert(users)
      .values({
        email: p.email ? String(p.email).trim().toLowerCase() : null,
        displayName: `${p.prenom || ''} ${p.nom || ''}`.trim() || imu,
        passwordHash: validHash,
        accountActivated: Boolean(p.compteActive && validHash),
        status: 'ACTIVE',
      })
      .returning({id: users.id});

    await db
      .insert(userAssignments)
      .values({
        userId: createdUser.id,
        role: 'patient',
        establishmentId: defaultEstId,
        matricule: imu,
        actif: true,
      })
      .onConflictDoNothing({target: userAssignments.matricule});

    const [insertedPat] = await db
      .insert(patients)
      .values({
        userId: createdUser.id,
        imu,
        npi: p.npi ? String(p.npi).trim() : null,
        nom: String(p.nom || '').trim().toUpperCase(),
        prenom: String(p.prenom || '').trim(),
        dateNaissance: String(p.dateNaissance || '1990-01-01'),
        sexe: p.sexe === 'F' ? 'F' : 'M',
        adresse: String(p.adresse || ''),
        telephone: String(p.telephone || ''),
        email: p.email ? String(p.email).trim().toLowerCase() : null,
        groupeSanguin: p.groupeSanguin || 'O+',
        photoUrl: String(p.photoUrl || ''),
        photoHash: String(p.photoHash || sha256Hex(imu)),
        registeredEstablishmentId: defaultEstId,
        accountActivated: Boolean(p.compteActive && validHash),
      })
      .returning({id: patients.id});

    patientIdByImu.set(imu, insertedPat.id);

    if (Array.isArray(p.contactsUrgence)) {
      for (let i = 0; i < p.contactsUrgence.length; i++) {
        const c = p.contactsUrgence[i];
        await db.insert(patientEmergencyContacts).values({
          patientId: insertedPat.id,
          priorityOrder: i + 1,
          nom: String(c.nom || ''),
          telephone: String(c.tel || c.telephone || ''),
          lien: String(c.lien || 'Proche'),
        });
      }
    }

    if (p.couverture) {
      await db.insert(patientCoverages).values({
        patientId: insertedPat.id,
        type: ['ARCH', 'CNSS', 'Mutuelle', 'Aucune'].includes(p.couverture.type)
          ? p.couverture.type
          : 'Aucune',
        numeroAssure: String(p.couverture.numero || ''),
        statut: String(p.couverture.statut || 'Actif'),
      });
    }

    if (Array.isArray(p.allergies)) {
      for (const a of p.allergies) {
        await db.insert(patientAllergies).values({
          patientId: insertedPat.id,
          substance: String(a.substance || ''),
          codeCim10: String(a.codeCim10 || 'Z88.9'),
          severite: a.severite === 'Modérée' ? 'Modérée' : 'Critique',
          statut: 'ACTIVE',
        });
      }
    }

    if (Array.isArray(p.pathologies)) {
      for (const m of p.pathologies) {
        await db.insert(patientChronicConditions).values({
          patientId: insertedPat.id,
          libelle: String(m.libelle || ''),
          codeCim10: String(m.codeCim10 || 'R69'),
          statut: 'ACTIVE',
        });
      }
    }

    if (Array.isArray(p.vaccinations)) {
      for (const v of p.vaccinations) {
        await db.insert(patientVaccinations).values({
          patientId: insertedPat.id,
          vaccin: String(v.vaccin || ''),
          lot: v.lot || null,
          administeredAt: String(v.date || ''),
        });
      }
    }

    if (Array.isArray(p.antecedentsComplets)) {
      for (const entry of p.antecedentsComplets) {
        await db.insert(patientMedicalHistory).values({
          patientId: insertedPat.id,
          type: 'ANTECEDENT',
          libelle: String(entry),
        });
      }
    }
    if (Array.isArray(p.hospitalisations)) {
      for (const entry of p.hospitalisations) {
        await db.insert(patientMedicalHistory).values({
          patientId: insertedPat.id,
          type: 'HOSPITALISATION',
          libelle: String(entry),
        });
      }
    }
    if (Array.isArray(p.chirurgies)) {
      for (const entry of p.chirurgies) {
        await db.insert(patientMedicalHistory).values({
          patientId: insertedPat.id,
          type: 'CHIRURGIE',
          libelle: String(entry),
        });
      }
    }

    if (Array.isArray(p.traitementsActifs)) {
      for (const t of p.traitementsActifs) {
        await db.insert(patientTreatments).values({
          patientId: insertedPat.id,
          medicament: String(t.medicament || ''),
          posologie: String(t.posologie || ''),
          statut: t.statut === 'Passé' ? 'Passé' : t.statut === 'Arrêté' ? 'Arrêté' : 'En cours',
        });
      }
    }
  }

  // 6. Seed audit_logs first so historical consultations can link to an audit_log_id -> access_grant_id
  const existingAudits = await db.select({id: auditLogs.id}).from(auditLogs).limit(1);
  let lastAuditHash = GENESIS_HASH;
  let lastAuditId: string | null = null;
  if (existingAudits.length === 0 && Array.isArray(raw.auditLogs)) {
    for (const ev of raw.auditLogs) {
      const imu = String(ev.patientImu || '').trim().toUpperCase();
      const patId = patientIdByImu.get(imu) || null;
      const estId = estMap.get(ev.etablissement) || null;
      const actorId = userByName.get(String(ev.acteurNom || '')) || null;
      const modeValue = [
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
      ].includes(ev.mode)
        ? ev.mode
        : 'ADMINISTRATION';

      const canonical = JSON.stringify({
        id: ev.id,
        patientImu: imu,
        timestamp: ev.timestamp,
        acteurNom: ev.acteurNom,
        acteurRole: ev.acteurRole,
        etablissement: ev.etablissement,
        mode: modeValue,
        motif: ev.motif,
        prevHash: lastAuditHash,
      });
      const hash = sha256Hex(canonical);
      const [insertedAud] = await db
        .insert(auditLogs)
        .values({
          patientId: patId,
          actorUserId: actorId,
          actorName: String(ev.acteurNom || 'Système'),
          actorRole: String(ev.acteurRole || 'Système'),
          establishmentId: estId,
          establishmentName: String(ev.etablissement || 'Ministère de la Santé (PDSN)'),
          mode: modeValue,
          action: modeValue,
          entityType: 'PATIENT',
          entityId: imu || null,
          motif: String(ev.motif || 'Migration pilote'),
          prevHash: lastAuditHash,
          hash,
          createdAt: ev.timestamp ? new Date(ev.timestamp) : new Date(),
        })
        .returning({id: auditLogs.id});
      lastAuditHash = hash;
      lastAuditId = insertedAud.id;
    }
  } else {
    const [latest] = await db
      .select({id: auditLogs.id, hash: auditLogs.hash})
      .from(auditLogs)
      .limit(1);
    if (latest) {
      lastAuditId = latest.id;
      lastAuditHash = latest.hash;
    }
  }

  // 7. Import episodes, vitals, consultations, prescriptions, dispensations
  const episodeIdByCode = new Map<string, string>();
  const consultationIdByEpCode = new Map<string, string>();
  const doctorUserId =
    userByName.get('Dr. Rodrigue Zinsou') ||
    (
      await db
        .select({userId: userAssignments.userId})
        .from(userAssignments)
        .where(eq(userAssignments.role, 'medecin'))
        .limit(1)
    )[0]?.userId;

  const epRows: any[] = Array.isArray(raw.episodes) ? raw.episodes : [];
  for (const ep of epRows) {
    const code = String(ep.id || '').trim();
    const imu = String(ep.patientImu || '').trim().toUpperCase();
    const patId = patientIdByImu.get(imu);
    if (!code || !patId) continue;

    const [existingEp] = await db
      .select({id: careEpisodes.id})
      .from(careEpisodes)
      .where(eq(careEpisodes.episodeCode, code))
      .limit(1);
    if (existingEp) {
      episodeIdByCode.set(code, existingEp.id);
      continue;
    }

    const estId = estMap.get(ep.etablissement) || (await ensureEstablishmentByName(ep.etablissement || 'CHIC d’Abomey-Calavi'));
    const [insertedEp] = await db
      .insert(careEpisodes)
      .values({
        episodeCode: code,
        patientId: patId,
        establishmentId: estId,
        priorite: ep.priorite === 'URGENCE_VITALE' ? 'URGENCE_VITALE' : 'CIRCUIT_STANDARD',
        statut: ['TRIAGE', 'ATTENTE_CONSTANTES', 'ATTENTE_MEDECIN', 'EN_CONSULTATION', 'CLOTURE'].includes(ep.statut)
          ? ep.statut
          : 'ATTENTE_CONSTANTES',
        motifArrivee: String(ep.motifArrivee || ''),
        couvertureVerifiee: Boolean(ep.couvertureVerifiee),
        triParNom: String(ep.triPar || 'Agent d’accueil'),
        arrivedAt: ep.arriveeAt ? new Date(ep.arriveeAt) : new Date(),
        closedAt: ep.statut === 'CLOTURE' ? new Date() : null,
      })
      .returning({id: careEpisodes.id});
    episodeIdByCode.set(code, insertedEp.id);

    if (ep.vitals) {
      const v = ep.vitals;
      await db.insert(vitalSigns).values({
        episodeId: insertedEp.id,
        patientId: patId,
        recordedByUserId: userByName.get(String(v.infirmierNom || '').replace(/^Inf\.\s*/i, '')) || null,
        infirmierNom: String(v.infirmierNom || 'Infirmier'),
        taSystolique: Number(v.taSystolique || 120),
        taDiastolique: Number(v.taDiastolique || 80),
        temperature: String(v.temperature ?? 37.0),
        pouls: Number(v.pouls || 75),
        spo2: Number(v.spo2 || 98),
        glycemie: String(v.glycemie ?? 1.0),
        poids: v.poids != null ? String(v.poids) : null,
        taille: v.taille != null ? String(v.taille) : null,
        motif: String(v.motif || ''),
        criticalAlerts: Array.isArray(v.alertesCritiques) ? v.alertesCritiques : [],
        entryDurationSec: Number(v.saisieDureeSec || 0),
        recordedAt: v.recordedAt ? new Date(v.recordedAt) : new Date(),
      });
    }

    if (ep.consultation && doctorUserId && lastAuditId) {
      const c = ep.consultation;
      const [grant] = await db
        .insert(medicalAccessGrants)
        .values({
          patientId: patId,
          doctorUserId,
          establishmentId: estId,
          mode: c.modeAcces === 'BRIS_DE_GLACE' ? 'BRIS_DE_GLACE' : 'OTP',
          motif: c.motifBrisDeGlace || 'Consultation historique migrée (consentement OTP)',
          auditLogId: lastAuditId,
          grantedAt: c.recordedAt ? new Date(c.recordedAt) : new Date(),
          expiresAt: new Date(Date.now() - 1000), // historical grant already closed
        })
        .returning({id: medicalAccessGrants.id});

      const [cons] = await db
        .insert(consultations)
        .values({
          episodeId: insertedEp.id,
          patientId: patId,
          doctorUserId,
          medecinNom: String(c.medecinNom || 'Médecin'),
          establishmentId: estId,
          accessGrantId: grant.id,
          modeAcces: c.modeAcces === 'BRIS_DE_GLACE' ? 'BRIS_DE_GLACE' : 'OTP',
          motifBrisDeGlace: c.motifBrisDeGlace || null,
          diagnostic: String(c.diagnostic || ''),
          codeCim10: String(c.codeCim10 || 'R69'),
          observations: String(c.observations || ''),
          transferNote: c.ficheTransfert || null,
          statut: 'VALIDATED',
          validatedAt: c.recordedAt ? new Date(c.recordedAt) : new Date(),
        })
        .returning({id: consultations.id});

      consultationIdByEpCode.set(code, cons.id);

      const rxItems: any[] = Array.isArray(c.ordonnance) ? c.ordonnance : [];
      if (rxItems.length > 0) {
        const [rx] = await db
          .insert(prescriptions)
          .values({
            consultationId: cons.id,
            patientId: patId,
            prescriberUserId: doctorUserId,
            establishmentId: estId,
            statut: c.delivrancePharmacie?.delivre ? 'DELIVREE' : 'ACTIVE',
            createdAt: c.recordedAt ? new Date(c.recordedAt) : new Date(),
          })
          .returning({id: prescriptions.id});

        for (const item of rxItems) {
          await db.insert(prescriptionItems).values({
            prescriptionId: rx.id,
            medicament: String(item.medicament || ''),
            posologie: String(item.posologie || ''),
            duree: String(item.duree || ''),
          });
        }

        if (c.delivrancePharmacie?.delivre) {
          await db.insert(dispensations).values({
            prescriptionId: rx.id,
            pharmacistUserId: userByName.get(String(c.delivrancePharmacie.pharmacienNom || '')) || null,
            pharmacienNom: String(c.delivrancePharmacie.pharmacienNom || 'Pharmacien'),
            officine: String(c.delivrancePharmacie.officine || 'Pharmacie Hospitalière'),
            statut: 'COMPLETE',
            note: c.delivrancePharmacie.note || null,
            dispensedAt: c.delivrancePharmacie.delivreAt
              ? new Date(c.delivrancePharmacie.delivreAt)
              : new Date(),
          });
        }
      }
    }
  }

  // 8. Import lab_orders & lab_results
  const labRows: any[] = Array.isArray(raw.labResults) ? raw.labResults : [];
  for (const l of labRows) {
    const orderCode = String(l.id || '').trim();
    const imu = String(l.patientImu || '').trim().toUpperCase();
    const patId = patientIdByImu.get(imu);
    if (!orderCode || !patId) continue;

    const [existingOrder] = await db
      .select({id: labOrders.id})
      .from(labOrders)
      .where(eq(labOrders.orderCode, orderCode))
      .limit(1);
    if (existingOrder) continue;

    const [order] = await db
      .insert(labOrders)
      .values({
        orderCode,
        episodeId: episodeIdByCode.get(String(l.episodeId || '')) || null,
        consultationId: consultationIdByEpCode.get(String(l.episodeId || '')) || null,
        patientId: patId,
        demandeParNom: String(l.demandePar || 'Médecin'),
        examen: String(l.examen || ''),
        categorie: ['Biologie', 'Imagerie', 'Analyse diverse'].includes(l.categorie)
          ? l.categorie
          : 'Biologie',
        statut: l.statut === 'Résultat disponible' ? 'Résultat disponible' : 'Demandé',
        requestedAt: l.demandeAt ? new Date(l.demandeAt) : new Date(),
      })
      .returning({id: labOrders.id});

    if (l.statut === 'Résultat disponible' && l.resultat) {
      await db.insert(labResults).values({
        labOrderId: order.id,
        labUserId: userByName.get(String(l.laborantinNom || '')) || null,
        laborantinNom: String(l.laborantinNom || 'Laborantin'),
        resultat: String(l.resultat),
        conclusion: l.conclusion || null,
        statut: 'VALIDATED',
        validatedAt: l.resultatAt ? new Date(l.resultatAt) : new Date(),
      });
    }
  }

  // 9. Import appointments
  const apptRows: any[] = Array.isArray(raw.appointments) ? raw.appointments : [];
  for (const a of apptRows) {
    const apptCode = String(a.id || '').trim();
    const imu = String(a.patientImu || '').trim().toUpperCase();
    const patId = patientIdByImu.get(imu);
    if (!apptCode || !patId) continue;

    const [existingAppt] = await db
      .select({id: appointments.id})
      .from(appointments)
      .where(eq(appointments.appointmentCode, apptCode))
      .limit(1);
    if (existingAppt) continue;

    const estId =
      estMap.get(a.etablissement) ||
      (await ensureEstablishmentByName(a.etablissement || 'CHIC d’Abomey-Calavi'));
    const svcId = await ensureService(estId, a.service || 'Médecine d’Urgence', 'CLINIQUE');

    await db.insert(appointments).values({
      appointmentCode: apptCode,
      patientId: patId,
      establishmentId: estId,
      serviceId: svcId,
      serviceName: String(a.service || 'Médecine d’Urgence'),
      medecinNom: String(a.medecinNom || 'Médecin'),
      scheduledAt: a.dateHeure ? new Date(a.dateHeure) : new Date(),
      motif: String(a.motif || ''),
      statut: ['Planifié', 'Confirmé', 'Honoré', 'Annulé', 'Absent'].includes(a.statut)
        ? a.statut
        : 'Planifié',
      creeParNom: String(a.creePar || 'Accueil'),
    });
  }
}
