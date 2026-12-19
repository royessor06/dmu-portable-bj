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
  ActorRole,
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
  UserAuthorization,
  VitalsEntry,
} from '../types/dmu';
import {sha256HexClient} from './cryptoDmu';
import {db, handleFirestoreError, OperationType} from './firebase';

const BOOTSTRAPPED_NATIONAL_ADMIN_EMAIL = 'savyroyessor@gmail.com';

export function normalizeEmailId(email: string): string {
  return email.trim().toLowerCase();
}

export function patientDocId(imu: string): string {
  return imu.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
}

export function staffDocId(identifiant: string): string {
  return identifiant.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
}

export function doctorGrantDocId(patientImu: string, doctorUid: string): string {
  const safeImu = patientImu.replace(/[^a-zA-Z0-9_\-]/g, '');
  const safeUid = doctorUid.replace(/[^a-zA-Z0-9_\-]/g, '');
  return `GRANT-${safeImu}-${safeUid}`.slice(0, 128);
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
  if (p.email) docData.email = normalizeEmailId(p.email).slice(0, 160);
  if (p.photoUrl) docData.photoUrl = clampString(p.photoUrl, 256);
  if (includeCreatedAt) {
    docData.createdAt = serverTimestamp();
  }
  return docData;
}

export async function resolveGoogleAuthorization(
  user: User,
): Promise<
  | {authorized: true; authorization: UserAuthorization}
  | {authorized: false; error: string}
> {
  const email = normalizeEmailId(user.email || '');
  if (!email || !user.emailVerified) {
    return {
      authorized: false,
      error: 'Votre compte Google doit disposer d’une adresse e-mail vérifiée.',
    };
  }

  const authRef = doc(db, 'authorizations', email);
  let snap;
  try {
    snap = await getDoc(authRef);
  } catch (err) {
    console.error('Authorization lookup error:', err);
    return {
      authorized: false,
      error:
        'Impossible de vérifier votre habilitation. Vérifiez votre connexion ou contactez l’administration.',
    };
  }

  if (snap.exists()) {
    const data = snap.data();
    if (!data.actif) {
      return {
        authorized: false,
        error:
          'Votre habilitation Google a été suspendue. Contactez l’administrateur de votre établissement.',
      };
    }
    return {
      authorized: true,
      authorization: {
        email: data.email,
        role: data.role as ActorRole,
        identifiant: data.identifiant,
        nomComplet: data.nomComplet,
        etablissement: data.etablissement,
        actif: Boolean(data.actif),
        grantedByUid: data.grantedByUid,
      },
    };
  }

  // Bootstrapped National Admin (sole initial authority allowed by Firestore rules)
  if (email === BOOTSTRAPPED_NATIONAL_ADMIN_EMAIL) {
    const bootstrapped: UserAuthorization = {
      email,
      role: 'admin_national',
      identifiant: 'ADM-NAT-01',
      nomComplet: clampString(user.displayName || 'Administrateur National DMU', 120),
      etablissement: 'Ministère de la Santé — ANSS',
      actif: true,
      grantedByUid: user.uid,
    };
    try {
      await setDoc(authRef, {
        ...bootstrapped,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const adminRef = doc(db, 'admins', user.uid);
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        await setDoc(adminRef, {
          uid: user.uid,
          email,
          createdAt: serverTimestamp(),
        });
      }
      return {authorized: true, authorization: bootstrapped};
    } catch (err) {
      console.error('National admin bootstrap error:', err);
      return {
        authorized: false,
        error: 'Échec de l’initialisation de l’habilitation nationale.',
      };
    }
  }

  return {
    authorized: false,
    error:
      'Compte Google non habilité. Demandez à l’administration de votre établissement de pré-enregistrer votre adresse e-mail professionnelle.',
  };
}

export async function fsUpsertAuthorization(
  adminUid: string,
  authRecord: Omit<UserAuthorization, 'grantedByUid'>,
): Promise<void> {
  const email = normalizeEmailId(authRecord.email);
  if (!/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(email)) {
    return;
  }
  const ref = doc(db, 'authorizations', email);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `authorizations/${email}`);
  }

  const mutableFields = {
    role: authRecord.role,
    identifiant: clampString(authRecord.identifiant, 40),
    nomComplet: clampString(authRecord.nomComplet, 120),
    etablissement: clampString(authRecord.etablissement, 120),
    actif: Boolean(authRecord.actif),
    grantedByUid: adminUid,
    updatedAt: serverTimestamp(),
  };

  try {
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        email,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `authorizations/${email}`);
  }
}

export async function ensureUserProfileAndSeed(
  user: User,
  role: ActorRole,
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

  // Only National Admin seeds shared multi-user national pilot records if not yet seeded
  if (role === 'admin_national' && starterPatients.length > 0) {
    const firstPatientRef = doc(db, 'patients', patientDocId(starterPatients[0].imu));
    let firstSnap;
    try {
      firstSnap = await getDoc(firstPatientRef);
    } catch {
      return;
    }
    if (!firstSnap.exists()) {
      const batch = writeBatch(db);
      for (const p of starterPatients.slice(0, 3)) {
        const pid = patientDocId(p.imu);
        batch.set(doc(db, 'patients', pid), {
          ...buildSanitizedPatientDoc(user.uid, p, true),
          etablissement: clampString(establishment, 120),
        });
      }
      for (const stf of starterStaff.slice(0, 8)) {
        const sid = staffDocId(stf.identifiant);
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
        if (stf.email) staffDoc.email = normalizeEmailId(stf.email).slice(0, 160);
        batch.set(doc(db, 'staffMembers', sid), staffDoc);
      }
      for (const ep of starterEpisodes.slice(0, 3)) {
        const pid = patientDocId(ep.patientImu);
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
        const pid = patientDocId(lab.patientImu);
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
        const pid = patientDocId(rdv.patientImu);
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
        const pid = patientDocId(aud.patientImu);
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
  }
}

export function subscribeMultiUserWorkspace(
  role: ActorRole,
  identifier: string,
  establishment: string,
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

  // 1. Patients (role-scoped)
  const qPatients =
    role === 'patient'
      ? query(collection(db, 'patients'), where('imu', '==', identifier), limit(5))
      : role === 'admin_etablissement'
      ? query(collection(db, 'patients'), where('etablissement', '==', establishment), limit(50))
      : query(collection(db, 'patients'), limit(50));

  unsubs.push(
    onSnapshot(
      qPatients,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          const hideClinical = role === 'accueil' || role === 'pharmacien';
          return {
            imu: data.imu,
            npi: data.npi,
            nom: data.nom,
            prenom: data.prenom,
            dateNaissance: data.dateNaissance,
            sexe: data.sexe,
            adresse: data.adresse || '',
            telephone: data.telephone || '',
            email: data.email || undefined,
            groupeSanguin: data.groupeSanguin,
            photoUrl: data.photoUrl || '',
            photoHash: data.photoHash,
            allergies: role === 'accueil' ? [] : data.allergies || [],
            pathologies: hideClinical ? [] : data.pathologies || [],
            vaccinations: hideClinical ? [] : data.vaccinations || [],
            traitementsActifs: role === 'accueil' ? [] : data.traitementsActifs || [],
            contactsUrgence: data.contactsUrgence || [],
            couverture: data.couverture,
            antecedentsComplets: hideClinical ? [] : data.antecedentsComplets || [],
            hospitalisations: hideClinical ? [] : data.hospitalisations || [],
            chirurgies: hideClinical ? [] : data.chirurgies || [],
            compteActive: Boolean(data.compteActive),
            derniereMaj: data.derniereMaj,
          } as PatientRecord;
        });
        callbacks.onPatients(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'patients'),
    ),
  );

  // 2. StaffMembers (admins only)
  if (role === 'admin_national' || role === 'admin_etablissement') {
    const qStaff =
      role === 'admin_etablissement'
        ? query(collection(db, 'staffMembers'), where('etablissement', '==', establishment), limit(50))
        : query(collection(db, 'staffMembers'), limit(50));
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
              email: data.email || undefined,
              compteActive: Boolean(data.compteActive),
              actif: Boolean(data.actif),
            } as StaffAccount;
          });
          callbacks.onStaff(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'staffMembers'),
      ),
    );
  } else {
    callbacks.onStaff([]);
  }

  // 3. Episodes
  if (role !== 'laborantin') {
    const qEpisodes =
      role === 'patient'
        ? query(collection(db, 'episodes'), where('patientImu', '==', identifier), limit(50))
        : role === 'admin_etablissement'
        ? query(collection(db, 'episodes'), where('etablissement', '==', establishment), limit(50))
        : query(collection(db, 'episodes'), limit(50));

    unsubs.push(
      onSnapshot(
        qEpisodes,
        (snap) => {
          const list = snap.docs.map((d) => {
            const data = d.data();
            let consultation = data.consultation as ConsultationEntry | undefined;
            if (role === 'accueil' || role === 'infirmier') {
              consultation = undefined;
            } else if (role === 'pharmacien' && consultation) {
              consultation = {
                ...consultation,
                diagnostic: 'Confidentiel (réservé au médecin)',
                observations: '',
              };
            }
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
              vitals: role === 'accueil' || role === 'pharmacien' ? undefined : data.vitals,
              consultation,
            } as CareEpisode;
          });
          callbacks.onEpisodes(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'episodes'),
      ),
    );
  } else {
    callbacks.onEpisodes([]);
  }

  // 4. Lab Results
  if (
    role === 'patient' ||
    role === 'medecin' ||
    role === 'laborantin' ||
    role === 'admin_etablissement' ||
    role === 'admin_national'
  ) {
    const qLabs =
      role === 'patient'
        ? query(collection(db, 'labResults'), where('patientImu', '==', identifier), limit(50))
        : query(collection(db, 'labResults'), limit(50));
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
  } else {
    callbacks.onLabResults([]);
  }

  // 5. Appointments
  if (role !== 'laborantin' && role !== 'pharmacien') {
    const qAppointments =
      role === 'patient'
        ? query(collection(db, 'appointments'), where('patientImu', '==', identifier), limit(50))
        : role === 'admin_etablissement'
        ? query(collection(db, 'appointments'), where('etablissement', '==', establishment), limit(50))
        : query(collection(db, 'appointments'), limit(50));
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
  } else {
    callbacks.onAppointments([]);
  }

  // 6. OTP Consents
  if (role === 'patient' || role === 'medecin' || role === 'admin_national') {
    const qOtps =
      role === 'patient'
        ? query(collection(db, 'otpConsents'), where('patientImu', '==', identifier), limit(30))
        : query(collection(db, 'otpConsents'), limit(50));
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
  } else {
    callbacks.onOtps([]);
  }

  // 7. Audit Logs
  if (
    role === 'patient' ||
    role === 'medecin' ||
    role === 'admin_etablissement' ||
    role === 'admin_national'
  ) {
    const qAudits =
      role === 'patient'
        ? query(collection(db, 'auditLogs'), where('patientImu', '==', identifier), limit(50))
        : role === 'admin_etablissement'
        ? query(collection(db, 'auditLogs'), where('etablissement', '==', establishment), limit(50))
        : query(collection(db, 'auditLogs'), limit(50));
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
  } else {
    callbacks.onAudits([]);
  }

  return () => {
    for (const u of unsubs) u();
  };
}

export async function fsCreatePatient(
  uid: string,
  patient: PatientRecord,
  establishment?: string,
): Promise<void> {
  const pid = patientDocId(patient.imu);
  const ref = doc(db, 'patients', pid);
  const payload = buildSanitizedPatientDoc(uid, patient, true);
  if (establishment) {
    payload.etablissement = clampString(establishment, 120);
  }
  try {
    await setDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `patients/${pid}`);
  }
}

export async function fsUpdatePatient(
  role: ActorRole,
  patient: PatientRecord,
  establishment?: string,
): Promise<void> {
  const pid = patientDocId(patient.imu);
  const ref = doc(db, 'patients', pid);
  const derniereMaj = clampString(patient.derniereMaj || new Date().toISOString(), 40);

  let patch: Record<string, unknown>;
  if (role === 'patient') {
    patch = {
      telephone: clampString(patient.telephone, 32),
      adresse: clampString(patient.adresse, 160),
      contactsUrgence: stripUndefinedDeep((patient.contactsUrgence || []).slice(0, 5)),
      derniereMaj,
      updatedAt: serverTimestamp(),
    };
  } else if (role === 'accueil' || role === 'admin_etablissement') {
    patch = {
      nom: clampString(patient.nom, 80) || 'PATIENT',
      prenom: clampString(patient.prenom, 80) || 'DMU',
      dateNaissance: clampString(patient.dateNaissance, 16) || '1990-01-01',
      sexe: patient.sexe === 'M' ? 'M' : 'F',
      adresse: clampString(patient.adresse, 160),
      telephone: clampString(patient.telephone, 32),
      contactsUrgence: stripUndefinedDeep((patient.contactsUrgence || []).slice(0, 5)),
      couverture: stripUndefinedDeep(patient.couverture || {type: 'ARCH', numero: '', statut: 'Actif'}),
      compteActive: Boolean(patient.compteActive),
      derniereMaj,
      updatedAt: serverTimestamp(),
    };
    if (patient.npi) patch.npi = clampString(patient.npi, 20);
    if (patient.email) patch.email = normalizeEmailId(patient.email).slice(0, 160);
    if (establishment) patch.etablissement = clampString(establishment, 120);
  } else if (role === 'medecin') {
    patch = {
      allergies: stripUndefinedDeep((patient.allergies || []).slice(0, 20)),
      pathologies: stripUndefinedDeep((patient.pathologies || []).slice(0, 20)),
      vaccinations: stripUndefinedDeep((patient.vaccinations || []).slice(0, 30)),
      traitementsActifs: stripUndefinedDeep((patient.traitementsActifs || []).slice(0, 30)),
      antecedentsComplets: (patient.antecedentsComplets || []).slice(0, 40).map((s) => String(s)),
      hospitalisations: (patient.hospitalisations || []).slice(0, 40).map((s) => String(s)),
      chirurgies: (patient.chirurgies || []).slice(0, 30).map((s) => String(s)),
      derniereMaj,
      updatedAt: serverTimestamp(),
    };
  } else {
    patch = buildSanitizedPatientDoc('admin', patient, false);
    delete patch.ownerId;
    delete patch.imu;
    if (establishment) patch.etablissement = clampString(establishment, 120);
  }

  try {
    await updateDoc(ref, patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `patients/${pid}`);
  }
}

export async function fsUpsertStaff(uid: string, staff: StaffAccount): Promise<void> {
  const sid = staffDocId(staff.identifiant);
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
  if (staff.email) {
    baseData.email = normalizeEmailId(staff.email).slice(0, 160);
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

  // Keep Google RBAC authorization in sync whenever a professional email is linked
  if (staff.email && staff.email.includes('@')) {
    await fsUpsertAuthorization(uid, {
      email: staff.email,
      role: staff.role,
      identifiant: staff.identifiant,
      nomComplet: staff.nomComplet,
      etablissement: staff.etablissement,
      actif: staff.actif,
    });
  }
}

export async function fsCreateEpisode(uid: string, episode: CareEpisode): Promise<void> {
  const pid = patientDocId(episode.patientImu);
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

export async function fsGrantDoctorAccessAtomic(params: {
  uid: string;
  doctorEmail: string;
  patientImu: string;
  mode: 'OTP' | 'BRIS_DE_GLACE';
  motif: string;
  auditEvent: AuditEventRecord;
  consumedOtp?: OtpConsent;
}): Promise<void> {
  const pid = patientDocId(params.patientImu);
  const grantId = doctorGrantDocId(params.patientImu, params.uid);
  const grantRef = doc(db, 'accessGrants', grantId);
  const auditRef = doc(db, 'auditLogs', params.auditEvent.id);

  let existingGrant;
  try {
    existingGrant = await getDoc(grantRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `accessGrants/${grantId}`);
  }

  const safeHash =
    params.auditEvent.hash.length === 64
      ? params.auditEvent.hash
      : await sha256HexClient(`${params.auditEvent.id}:${params.auditEvent.timestamp}`);
  const safePrev =
    params.auditEvent.prevHash.length === 64
      ? params.auditEvent.prevHash
      : '0000000000000000000000000000000000000000000000000000000000000000';

  const batch = writeBatch(db);
  batch.set(auditRef, {
    ownerId: params.uid,
    patientId: pid,
    patientImu: clampString(params.auditEvent.patientImu, 40),
    timestamp: clampString(params.auditEvent.timestamp, 40),
    acteurNom: clampString(params.auditEvent.acteurNom, 100),
    acteurRole: params.auditEvent.acteurRole,
    etablissement: clampString(params.auditEvent.etablissement, 120),
    mode: params.auditEvent.mode,
    motif: clampString(params.auditEvent.motif, 400),
    prevHash: safePrev,
    hash: safeHash,
    createdAt: serverTimestamp(),
  });

  const expiresAtMs = Date.now() + 2 * 60 * 60 * 1000; // 2 hours
  if (existingGrant.exists()) {
    batch.update(grantRef, {
      mode: params.mode,
      motif: clampString(params.motif, 300) || 'Accès médical autorisé',
      auditLogId: params.auditEvent.id,
      expiresAtMs,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(grantRef, {
      ownerId: params.uid,
      patientId: pid,
      patientImu: clampString(params.patientImu, 40),
      doctorUid: params.uid,
      doctorEmail: normalizeEmailId(params.doctorEmail).slice(0, 160),
      mode: params.mode,
      motif: clampString(params.motif, 300) || 'Accès médical autorisé',
      auditLogId: params.auditEvent.id,
      expiresAtMs,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  if (params.consumedOtp) {
    const oid = otpDocId(params.consumedOtp.patientImu, params.consumedOtp.createdAt);
    batch.update(doc(db, 'otpConsents', oid), {
      used: true,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `accessGrants/${grantId}`);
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

  const pid = patientDocId(consultation.patientImu);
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
      const pid = patientDocId(lab.patientImu);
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
  const pid = patientDocId(rdv.patientImu);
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
  const pid = patientDocId(otp.patientImu);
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

export async function fsAppendAuditLog(uid: string, audit: AuditEventRecord): Promise<void> {
  const pid = patientDocId(audit.patientImu);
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
  role: ActorRole,
  establishment: string,
  items: OfflineSyncItem[],
  episodesList?: CareEpisode[],
): Promise<string[]> {
  const syncedIds: string[] = [];
  for (const item of items) {
    if (item.type === 'PATIENT_CREATE') {
      await fsCreatePatient(uid, item.payload as PatientRecord, establishment);
    } else if (item.type === 'PATIENT_UPDATE') {
      await fsUpdatePatient(role, item.payload as PatientRecord, establishment);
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
