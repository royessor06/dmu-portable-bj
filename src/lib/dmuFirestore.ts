import type {User} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  AppointmentRecord,
  AuditEventRecord,
  CareEpisode,
  ConsultationEntry,
  LabExamResult,
  OfflineSyncItem,
  OtpConsent,
  PatientRecord,
  PharmacyDispensation,
  StaffAccount,
  VitalsEntry,
} from '../types/dmu';
import {sha256HexClient} from './cryptoDmu';
import {db, handleFirestoreError, OperationType} from './firebase';

export function patientDocId(uid: string, imu: string): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 12);
  const safeImu = imu.replace(/[^a-zA-Z0-9_\-]/g, '');
  return `${safeUid}-${safeImu}`.slice(0, 128);
}

export function staffDocId(uid: string, identifiant: string): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 12);
  const safeId = identifiant.replace(/[^a-zA-Z0-9_\-]/g, '');
  return `${safeUid}-${safeId}`.slice(0, 128);
}

export function otpDocId(patientImu: string, createdAtMs: number): string {
  const safeImu = patientImu.replace(/[^a-zA-Z0-9_\-]/g, '');
  return `OTP-${safeImu}-${createdAtMs}`.slice(0, 128);
}

function clampString(val: string | undefined, max: number): string {
  return (val || '').trim().slice(0, max);
}

function stripUndefinedDeep<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return obj;
}

function buildSanitizedPatientDoc(uid: string, p: PatientRecord, includeCreatedAt: boolean) {
  const docData: Record<string, unknown> = {
    ownerId: uid,
    imu: clampString(p.imu, 40),
    nom: clampString(p.nom, 80) || 'PATIENT',
    prenom: clampString(p.prenom, 80) || 'DMU',
    dateNaissance: clampString(p.dateNaissance, 16) || '1990-01-01',
    sexe: p.sexe === 'M' ? 'M' : 'F',
    adresse: clampString(p.adresse, 160),
    groupeSanguin: p.groupeSanguin,
    photoHash: clampString(p.photoHash, 128) || '00000000',
    allergies: stripUndefinedDeep((p.allergies || []).slice(0, 20)),
    pathologies: stripUndefinedDeep((p.pathologies || []).slice(0, 20)),
    vaccinations: stripUndefinedDeep((p.vaccinations || []).slice(0, 30)),
    traitementsActifs: stripUndefinedDeep((p.traitementsActifs || []).slice(0, 30)),
    contactsUrgence: stripUndefinedDeep((p.contactsUrgence || []).slice(0, 5)),
    couverture: stripUndefinedDeep(p.couverture || {type: 'ARCH', numero: '', statut: 'Actif'}),
    antecedentsComplets: (p.antecedentsComplets || []).slice(0, 40).map((s) => String(s)),
    hospitalisations: (p.hospitalisations || []).slice(0, 40).map((s) => String(s)),
    chirurgies: (p.chirurgies || []).slice(0, 30).map((s) => String(s)),
    compteActive: Boolean(p.compteActive),
    derniereMaj: clampString(p.derniereMaj || new Date().toISOString(), 40),
    updatedAt: serverTimestamp(),
  };
  if (p.npi) docData.npi = clampString(p.npi, 20);
  if (p.telephone) docData.telephone = clampString(p.telephone, 32);
  if (p.photoUrl) docData.photoUrl = clampString(p.photoUrl, 256);
  if (includeCreatedAt) {
    docData.createdAt = serverTimestamp();
  }
  return docData;
}

export async function ensureUserProfileAndSeed(
  user: User,
  establishment: string,
  starterPatients: PatientRecord[],
  starterStaff: StaffAccount[],
  starterEpisodes: CareEpisode[],
  starterLabResults: LabExamResult[],
  starterAppointments: AppointmentRecord[],
  starterAudits: AuditEventRecord[],
): Promise<void> {
  const userRef = doc(db, 'users', user.uid);
  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
  }

  if (!snap.exists()) {
    try {
      await setDoc(userRef, {
        uid: user.uid,
        displayName: clampString(user.displayName || user.email || 'Utilisateur DMU', 120),
        activeEstablishment: clampString(establishment, 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${user.uid}`);
    }

    if (starterPatients.length > 0) {
      const batch = writeBatch(db);
      for (const p of starterPatients.slice(0, 3)) {
        const pid = patientDocId(user.uid, p.imu);
        batch.set(doc(db, 'patients', pid), buildSanitizedPatientDoc(user.uid, p, true));
      }
      for (const stf of starterStaff.slice(0, 7)) {
        const sid = staffDocId(user.uid, stf.identifiant);
        const staffDoc: Record<string, unknown> = {
          ownerId: user.uid,
          identifiant: clampString(stf.identifiant, 40),
          nomComplet: clampString(stf.nomComplet, 120),
          role: stf.role,
          etablissement: clampString(stf.etablissement, 120),
          service: clampString(stf.service, 120),
          compteActive: Boolean(stf.compteActive),
          actif: Boolean(stf.actif),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (stf.numeroOrdre) staffDoc.numeroOrdre = clampString(stf.numeroOrdre, 60);
        batch.set(doc(db, 'staffMembers', sid), staffDoc);
      }
      for (const ep of starterEpisodes.slice(0, 3)) {
        const pid = patientDocId(user.uid, ep.patientImu);
        const epData: Record<string, unknown> = {
          ownerId: user.uid,
          patientId: pid,
          patientImu: clampString(ep.patientImu, 40),
          etablissement: clampString(ep.etablissement, 120),
          arriveeAt: clampString(ep.arriveeAt, 40),
          priorite: ep.priorite,
          statut: ep.statut,
          motifArrivee: clampString(ep.motifArrivee, 300),
          couvertureVerifiee: Boolean(ep.couvertureVerifiee),
          triPar: clampString(ep.triPar, 100),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (ep.vitals) epData.vitals = stripUndefinedDeep(ep.vitals);
        if (ep.consultation) epData.consultation = stripUndefinedDeep(ep.consultation);
        batch.set(doc(db, 'episodes', ep.id), epData);
      }
      for (const lab of starterLabResults.slice(0, 2)) {
        const pid = patientDocId(user.uid, lab.patientImu);
        const labDoc: Record<string, unknown> = {
          ownerId: user.uid,
          patientId: pid,
          patientImu: clampString(lab.patientImu, 40),
          episodeId: clampString(lab.episodeId, 128),
          examen: clampString(lab.examen, 160),
          categorie: lab.categorie,
          statut: lab.statut,
          demandePar: clampString(lab.demandePar, 120),
          demandeAt: clampString(lab.demandeAt, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (lab.resultat) labDoc.resultat = clampString(lab.resultat, 600);
        if (lab.conclusion) labDoc.conclusion = clampString(lab.conclusion, 400);
        if (lab.laborantinNom) labDoc.laborantinNom = clampString(lab.laborantinNom, 120);
        if (lab.resultatAt) labDoc.resultatAt = clampString(lab.resultatAt, 40);
        batch.set(doc(db, 'labResults', lab.id), labDoc);
      }
      for (const rdv of starterAppointments.slice(0, 2)) {
        const pid = patientDocId(user.uid, rdv.patientImu);
        batch.set(doc(db, 'appointments', rdv.id), {
          ownerId: user.uid,
          patientId: pid,
          patientImu: clampString(rdv.patientImu, 40),
          etablissement: clampString(rdv.etablissement, 120),
          service: clampString(rdv.service, 120),
          medecinNom: clampString(rdv.medecinNom, 120),
          dateHeure: clampString(rdv.dateHeure, 40),
          motif: clampString(rdv.motif, 300),
          statut: rdv.statut,
          creePar: clampString(rdv.creePar, 120),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      for (const aud of starterAudits.slice(0, 3)) {
        const pid = patientDocId(user.uid, aud.patientImu);
        const prev = aud.prevHash.padEnd(64, '0').slice(0, 64);
        const hash = aud.hash.padEnd(64, '0').slice(0, 64);
        batch.set(doc(db, 'auditLogs', aud.id), {
          ownerId: user.uid,
          patientId: pid,
          patientImu: clampString(aud.patientImu, 40),
          timestamp: clampString(aud.timestamp, 40),
          acteurNom: clampString(aud.acteurNom, 100),
          acteurRole: aud.acteurRole,
          etablissement: clampString(aud.etablissement, 120),
          mode: aud.mode,
          motif: clampString(aud.motif, 400),
          prevHash: prev,
          hash,
          createdAt: serverTimestamp(),
        });
      }
      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'batch-seed-pilot-data');
      }
    }
  } else {
    try {
      await updateDoc(userRef, {
        activeEstablishment: clampString(establishment, 120),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  }
}

export function subscribeUserWorkspace(
  uid: string,
  callbacks: {
    onPatients: (patients: PatientRecord[]) => void;
    onStaff: (staff: StaffAccount[]) => void;
    onEpisodes: (episodes: CareEpisode[]) => void;
    onLabResults: (labs: LabExamResult[]) => void;
    onAppointments: (appointments: AppointmentRecord[]) => void;
    onOtps: (otps: OtpConsent[]) => void;
    onAudits: (audits: AuditEventRecord[]) => void;
  },
): () => void {
  const unsubs: Unsubscribe[] = [];

  const qPatients = query(collection(db, 'patients'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qPatients,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            imu: data.imu,
            npi: data.npi,
            nom: data.nom,
            prenom: data.prenom,
            dateNaissance: data.dateNaissance,
            sexe: data.sexe,
            adresse: data.adresse || '',
            telephone: data.telephone || '',
            groupeSanguin: data.groupeSanguin,
            photoUrl: data.photoUrl || '',
            photoHash: data.photoHash,
            allergies: data.allergies || [],
            pathologies: data.pathologies || [],
            vaccinations: data.vaccinations || [],
            traitementsActifs: data.traitementsActifs || [],
            contactsUrgence: data.contactsUrgence || [],
            couverture: data.couverture,
            antecedentsComplets: data.antecedentsComplets || [],
            hospitalisations: data.hospitalisations || [],
            chirurgies: data.chirurgies || [],
            compteActive: Boolean(data.compteActive),
            derniereMaj: data.derniereMaj,
          } as PatientRecord;
        });
        callbacks.onPatients(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'patients'),
    ),
  );

  const qStaff = query(collection(db, 'staffMembers'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qStaff,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            identifiant: data.identifiant,
            nomComplet: data.nomComplet,
            role: data.role,
            etablissement: data.etablissement,
            service: data.service,
            numeroOrdre: data.numeroOrdre,
            compteActive: Boolean(data.compteActive),
            actif: Boolean(data.actif),
          } as StaffAccount;
        });
        callbacks.onStaff(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'staffMembers'),
    ),
  );

  const qEpisodes = query(collection(db, 'episodes'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qEpisodes,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            patientImu: data.patientImu,
            etablissement: data.etablissement,
            arriveeAt: data.arriveeAt,
            priorite: data.priorite,
            statut: data.statut,
            motifArrivee: data.motifArrivee,
            couvertureVerifiee: data.couvertureVerifiee,
            triPar: data.triPar,
            vitals: data.vitals,
            consultation: data.consultation,
          } as CareEpisode;
        });
        callbacks.onEpisodes(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'episodes'),
    ),
  );

  const qLabs = query(collection(db, 'labResults'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qLabs,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            episodeId: data.episodeId,
            patientImu: data.patientImu,
            examen: data.examen,
            categorie: data.categorie,
            statut: data.statut,
            demandePar: data.demandePar,
            demandeAt: data.demandeAt,
            resultat: data.resultat,
            conclusion: data.conclusion,
            laborantinNom: data.laborantinNom,
            resultatAt: data.resultatAt,
          } as LabExamResult;
        });
        callbacks.onLabResults(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'labResults'),
    ),
  );

  const qAppointments = query(collection(db, 'appointments'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qAppointments,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            patientImu: data.patientImu,
            etablissement: data.etablissement,
            service: data.service,
            medecinNom: data.medecinNom,
            dateHeure: data.dateHeure,
            motif: data.motif,
            statut: data.statut,
            creePar: data.creePar,
          } as AppointmentRecord;
        });
        callbacks.onAppointments(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'appointments'),
    ),
  );

  const qOtps = query(collection(db, 'otpConsents'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qOtps,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            patientImu: data.patientImu,
            code: data.code,
            createdAt: data.createdAtMs,
            expiresAt: data.expiresAtMs,
            revoked: data.revoked,
            used: data.used,
          } as OtpConsent;
        });
        callbacks.onOtps(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'otpConsents'),
    ),
  );

  const qAudits = query(collection(db, 'auditLogs'), where('ownerId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      qAudits,
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              patientImu: data.patientImu,
              timestamp: data.timestamp,
              acteurNom: data.acteurNom,
              acteurRole: data.acteurRole,
              etablissement: data.etablissement,
              mode: data.mode,
              motif: data.motif,
              prevHash: data.prevHash,
              hash: data.hash,
            } as AuditEventRecord;
          })
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        callbacks.onAudits(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs'),
    ),
  );

  return () => {
    for (const u of unsubs) u();
  };
}

export async function fsCreatePatient(uid: string, patient: PatientRecord): Promise<void> {
  const pid = patientDocId(uid, patient.imu);
  const ref = doc(db, 'patients', pid);
  const payload = buildSanitizedPatientDoc(uid, patient, true);
  try {
    await setDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `patients/${pid}`);
  }
}

export async function fsUpdatePatient(uid: string, patient: PatientRecord): Promise<void> {
  const pid = patientDocId(uid, patient.imu);
  const ref = doc(db, 'patients', pid);
  const payload = buildSanitizedPatientDoc(uid, patient, false);
  delete payload.ownerId;
  delete payload.imu;
  try {
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `patients/${pid}`);
  }
}

export async function fsUpsertStaff(uid: string, staff: StaffAccount): Promise<void> {
  const sid = staffDocId(uid, staff.identifiant);
  const ref = doc(db, 'staffMembers', sid);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `staffMembers/${sid}`);
  }

  const baseData: Record<string, unknown> = {
    nomComplet: clampString(staff.nomComplet, 120),
    role: staff.role,
    etablissement: clampString(staff.etablissement, 120),
    service: clampString(staff.service, 120),
    compteActive: Boolean(staff.compteActive),
    actif: Boolean(staff.actif),
    updatedAt: serverTimestamp(),
  };
  if (staff.numeroOrdre) {
    baseData.numeroOrdre = clampString(staff.numeroOrdre, 60);
  }

  try {
    if (snap.exists()) {
      await updateDoc(ref, baseData);
    } else {
      await setDoc(ref, {
        ownerId: uid,
        identifiant: clampString(staff.identifiant, 40),
        ...baseData,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `staffMembers/${sid}`);
  }
}

export async function fsCreateEpisode(uid: string, episode: CareEpisode): Promise<void> {
  const pid = patientDocId(uid, episode.patientImu);
  const ref = doc(db, 'episodes', episode.id);
  try {
    await setDoc(ref, {
      ownerId: uid,
      patientId: pid,
      patientImu: clampString(episode.patientImu, 40),
      etablissement: clampString(episode.etablissement, 120),
      arriveeAt: clampString(episode.arriveeAt, 40),
      priorite: episode.priorite,
      statut: episode.statut,
      motifArrivee: clampString(episode.motifArrivee, 300),
      couvertureVerifiee: Boolean(episode.couvertureVerifiee),
      triPar: clampString(episode.triPar, 100),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `episodes/${episode.id}`);
  }
}

export async function fsRecordVitals(
  episodeId: string,
  vitals: VitalsEntry,
  nextStatus: CareEpisode['statut'],
): Promise<void> {
  const ref = doc(db, 'episodes', episodeId);
  try {
    await updateDoc(ref, {
      vitals: stripUndefinedDeep(vitals),
      statut: nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `episodes/${episodeId}`);
  }
}

export async function fsCloseConsultation(
  uid: string,
  episodeId: string,
  consultation: ConsultationEntry,
): Promise<void> {
  const ref = doc(db, 'episodes', episodeId);
  try {
    await updateDoc(ref, {
      consultation: stripUndefinedDeep(consultation),
      statut: 'CLOTURE',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `episodes/${episodeId}`);
  }

  // Also create pending lab orders in Firestore
  const pid = patientDocId(uid, consultation.patientImu);
  for (const exam of consultation.examensDemandes || []) {
    const labId = `LAB-${episodeId.replace(/[^a-zA-Z0-9_\-]/g, '')}-${exam
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 12)}`.slice(0, 128);
    try {
      const labRef = doc(db, 'labResults', labId);
      const existingLab = await getDoc(labRef);
      if (!existingLab.exists()) {
        await setDoc(labRef, {
          ownerId: uid,
          patientId: pid,
          patientImu: clampString(consultation.patientImu, 40),
          episodeId: clampString(episodeId, 128),
          examen: clampString(exam, 160),
          categorie:
            exam.toLowerCase().includes('radio') || exam.toLowerCase().includes('ecg')
              ? 'Imagerie'
              : 'Biologie',
          statut: 'Demandé',
          demandePar: clampString(consultation.medecinNom, 120),
          demandeAt: clampString(consultation.recordedAt, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `labResults/${labId}`);
    }
  }
}

export async function fsDispensePharmacy(
  episode: CareEpisode,
  delivrance: PharmacyDispensation,
): Promise<void> {
  if (!episode.consultation) return;
  const ref = doc(db, 'episodes', episode.id);
  const updatedConsultation = stripUndefinedDeep({
    ...episode.consultation,
    delivrancePharmacie: delivrance,
  });
  try {
    await updateDoc(ref, {
      consultation: updatedConsultation,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `episodes/${episode.id}`);
  }
}

export async function fsSaveLabResult(uid: string, lab: LabExamResult): Promise<void> {
  const ref = doc(db, 'labResults', lab.id);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `labResults/${lab.id}`);
  }

  try {
    if (snap.exists()) {
      await updateDoc(ref, {
        statut: lab.statut,
        resultat: clampString(lab.resultat, 600),
        conclusion: clampString(lab.conclusion, 400),
        laborantinNom: clampString(lab.laborantinNom, 120),
        resultatAt: clampString(lab.resultatAt, 40),
        updatedAt: serverTimestamp(),
      });
    } else {
      const pid = patientDocId(uid, lab.patientImu);
      const payload: Record<string, unknown> = {
        ownerId: uid,
        patientId: pid,
        patientImu: clampString(lab.patientImu, 40),
        episodeId: clampString(lab.episodeId, 128),
        examen: clampString(lab.examen, 160),
        categorie: lab.categorie,
        statut: lab.statut,
        demandePar: clampString(lab.demandePar, 120),
        demandeAt: clampString(lab.demandeAt, 40),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (lab.resultat) payload.resultat = clampString(lab.resultat, 600);
      if (lab.conclusion) payload.conclusion = clampString(lab.conclusion, 400);
      if (lab.laborantinNom) payload.laborantinNom = clampString(lab.laborantinNom, 120);
      if (lab.resultatAt) payload.resultatAt = clampString(lab.resultatAt, 40);
      await setDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `labResults/${lab.id}`);
  }
}

export async function fsCreateAppointment(uid: string, rdv: AppointmentRecord): Promise<void> {
  const pid = patientDocId(uid, rdv.patientImu);
  const ref = doc(db, 'appointments', rdv.id);
  try {
    await setDoc(ref, {
      ownerId: uid,
      patientId: pid,
      patientImu: clampString(rdv.patientImu, 40),
      etablissement: clampString(rdv.etablissement, 120),
      service: clampString(rdv.service, 120),
      medecinNom: clampString(rdv.medecinNom, 120),
      dateHeure: clampString(rdv.dateHeure, 40),
      motif: clampString(rdv.motif, 300),
      statut: rdv.statut,
      creePar: clampString(rdv.creePar, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `appointments/${rdv.id}`);
  }
}

export async function fsCreateOtp(uid: string, otp: OtpConsent): Promise<void> {
  const pid = patientDocId(uid, otp.patientImu);
  const oid = otpDocId(otp.patientImu, otp.createdAt);
  try {
    await setDoc(doc(db, 'otpConsents', oid), {
      ownerId: uid,
      patientId: pid,
      patientImu: clampString(otp.patientImu, 40),
      code: otp.code,
      createdAtMs: otp.createdAt,
      expiresAtMs: otp.expiresAt,
      revoked: false,
      used: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `otpConsents/${oid}`);
  }
}

export async function fsRevokeOtp(otp: OtpConsent): Promise<void> {
  const oid = otpDocId(otp.patientImu, otp.createdAt);
  try {
    await updateDoc(doc(db, 'otpConsents', oid), {
      revoked: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `otpConsents/${oid}`);
  }
}

export async function fsConsumeOtp(otp: OtpConsent): Promise<void> {
  const oid = otpDocId(otp.patientImu, otp.createdAt);
  try {
    await updateDoc(doc(db, 'otpConsents', oid), {
      used: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `otpConsents/${oid}`);
  }
}

export async function fsAppendAuditLog(uid: string, audit: AuditEventRecord): Promise<void> {
  const pid = patientDocId(uid, audit.patientImu);
  const safeHash =
    audit.hash.length === 64
      ? audit.hash
      : await sha256HexClient(`${audit.id}:${audit.timestamp}`);
  const safePrev =
    audit.prevHash.length === 64
      ? audit.prevHash
      : '0000000000000000000000000000000000000000000000000000000000000000';
  try {
    await setDoc(doc(db, 'auditLogs', audit.id), {
      ownerId: uid,
      patientId: pid,
      patientImu: clampString(audit.patientImu, 40),
      timestamp: clampString(audit.timestamp, 40),
      acteurNom: clampString(audit.acteurNom, 100),
      acteurRole: audit.acteurRole,
      etablissement: clampString(audit.etablissement, 120),
      mode: audit.mode,
      motif: clampString(audit.motif, 400),
      prevHash: safePrev,
      hash: safeHash,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `auditLogs/${audit.id}`);
  }
}

export async function fsFlushOfflineQueue(
  uid: string,
  items: OfflineSyncItem[],
  episodesList?: CareEpisode[],
): Promise<string[]> {
  const syncedIds: string[] = [];
  for (const item of items) {
    if (item.type === 'PATIENT_CREATE') {
      await fsCreatePatient(uid, item.payload as PatientRecord);
    } else if (item.type === 'PATIENT_UPDATE') {
      await fsUpdatePatient(uid, item.payload as PatientRecord);
    } else if (item.type === 'STAFF_UPSERT') {
      await fsUpsertStaff(uid, item.payload as StaffAccount);
    } else if (item.type === 'TRIAGE_EPISODE') {
      await fsCreateEpisode(uid, item.payload as CareEpisode);
    } else if (item.type === 'VITALS') {
      const v = item.payload as VitalsEntry;
      await fsRecordVitals(v.episodeId, v, 'ATTENTE_MEDECIN');
    } else if (item.type === 'CONSULTATION') {
      const c = item.payload as ConsultationEntry;
      await fsCloseConsultation(uid, c.episodeId, c);
    } else if (item.type === 'LAB_RESULT') {
      await fsSaveLabResult(uid, item.payload as LabExamResult);
    } else if (item.type === 'APPOINTMENT_CREATE') {
      await fsCreateAppointment(uid, item.payload as AppointmentRecord);
    } else if (item.type === 'PHARMACY_DISPENSE') {
      const p = item.payload as {episodeId: string; delivrance: PharmacyDispensation};
      const ep = episodesList?.find((e) => e.id === p.episodeId);
      if (ep) {
        await fsDispensePharmacy(ep, p.delivrance);
      }
    } else if (item.type === 'AUDIT') {
      await fsAppendAuditLog(uid, item.payload as AuditEventRecord);
    }
    syncedIds.push(item.id);
  }
  return syncedIds;
}
