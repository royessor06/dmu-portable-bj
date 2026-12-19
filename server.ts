import express, {type NextFunction, type Request, type Response} from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer as createViteServer} from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'dmu-store.json');

type ActorRole =
  | 'patient'
  | 'accueil'
  | 'infirmier'
  | 'medecin'
  | 'laborantin'
  | 'pharmacien'
  | 'admin_etablissement'
  | 'admin_national';

interface ServerSession {
  sid: string;
  identifiant: string;
  role: ActorRole;
  displayName: string;
  etablissement: string;
  exp: number;
}

interface AuthenticatedRequest extends Request {
  authSession?: ServerSession;
}

interface StoreState {
  patients: any[];
  staff: any[];
  episodes: any[];
  labResults: any[];
  appointments: any[];
  auditLogs: any[];
  otps: any[];
}

// Session signing key (env var or in-memory CSPRNG fallback)
const SESSION_SECRET =
  process.env.DMU_SESSION_SECRET && process.env.DMU_SESSION_SECRET.trim().length >= 16
    ? process.env.DMU_SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const activeSessions = new Map<string, ServerSession>();

// Simple in-memory rate limiter for auth & OTP endpoints
const rateLimitBuckets = new Map<string, {count: number; resetAt: number}>();
function checkRateLimit(key: string, maxAttempts = 12, windowMs = 5 * 60 * 1000): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, {count: 1, resetAt: now + windowMs});
    return true;
  }
  if (bucket.count >= maxAttempts) {
    return false;
  }
  bucket.count += 1;
  return true;
}

// Password hashing via Node native scrypt + constant-time verification
function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(plain: string, storedHash?: string): boolean {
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

function verifyEnvPasscode(plain: string, envPasscode: string): boolean {
  const a = crypto.createHash('sha256').update(plain).digest();
  const b = crypto.createHash('sha256').update(envPasscode).digest();
  return crypto.timingSafeEqual(a, b);
}

function getEnvAdminPasscode(): string {
  const raw = process.env.DMU_ADMIN_PASSCODE;
  return typeof raw === 'string' && raw.trim().length >= 6 ? raw.trim() : '';
}

function signSessionToken(session: ServerSession): string {
  const payloadB64 = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): ServerSession | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as ServerSession;
    if (!decoded.sid || !decoded.role || !decoded.identifiant) return null;
    if (typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
      activeSessions.delete(decoded.sid);
      return null;
    }
    const active = activeSessions.get(decoded.sid);
    if (!active || active.exp <= Date.now()) {
      activeSessions.delete(decoded.sid);
      return null;
    }
    return active;
  } catch {
    return null;
  }
}

function createServerSession(params: {
  identifiant: string;
  role: ActorRole;
  displayName: string;
  etablissement: string;
}): {token: string; session: ServerSession} {
  const sid = crypto.randomBytes(24).toString('hex');
  const session: ServerSession = {
    sid,
    identifiant: params.identifiant,
    role: params.role,
    displayName: params.displayName,
    etablissement: params.etablissement,
    exp: Date.now() + SESSION_TTL_MS,
  };
  activeSessions.set(sid, session);
  return {token: signSessionToken(session), session};
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({error: 'Authentification requise.'});
    return;
  }
  const token = authHeader.slice(7).trim();
  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({error: 'Session expirée ou invalide. Veuillez vous reconnecter.'});
    return;
  }
  req.authSession = session;
  next();
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function computeAuditHash(event: any, prevHash: string): string {
  const canonical = JSON.stringify({
    id: event.id,
    patientImu: event.patientImu,
    timestamp: event.timestamp,
    acteurNom: event.acteurNom,
    acteurRole: event.acteurRole,
    etablissement: event.etablissement,
    mode: event.mode,
    motif: event.motif,
    prevHash,
  });
  return sha256Hex(canonical);
}

function stripPasswordHash<T extends Record<string, any>>(record: T): Omit<T, 'motDePasseHash'> {
  const copy = {...record};
  delete copy.motDePasseHash;
  return copy;
}

function filterStoreForSession(store: StoreState, session: ServerSession) {
  const cleanPatients = store.patients.map(stripPasswordHash);
  const cleanStaff = store.staff.map(stripPasswordHash);

  if (session.role === 'patient') {
    const imu = session.identifiant;
    return {
      patients: cleanPatients.filter((p) => p.imu === imu),
      staff: [],
      episodes: store.episodes.filter((e) => e.patientImu === imu),
      labResults: store.labResults.filter((l) => l.patientImu === imu),
      appointments: store.appointments.filter((a) => a.patientImu === imu),
      auditLogs: store.auditLogs.filter((a) => a.patientImu === imu),
      otps: store.otps.filter((o) => o.patientImu === imu),
    };
  }

  if (session.role === 'accueil') {
    // Reception sees administrative/vital identity only — NO clinical diagnostics or full history
    return {
      patients: cleanPatients.map((p) => ({
        ...p,
        antecedentsComplets: [],
        hospitalisations: [],
        chirurgies: [],
      })),
      staff: [],
      episodes: store.episodes.map((e) => {
        const ep = {...e};
        delete ep.consultation;
        return ep;
      }),
      labResults: [],
      appointments: store.appointments,
      auditLogs: [],
      otps: [],
    };
  }

  if (session.role === 'infirmier') {
    return {
      patients: cleanPatients.map((p) => ({
        ...p,
        antecedentsComplets: [],
      })),
      staff: [],
      episodes: store.episodes.map((e) => {
        const ep = {...e};
        delete ep.consultation;
        return ep;
      }),
      labResults: [],
      appointments: store.appointments,
      auditLogs: [],
      otps: [],
    };
  }

  if (session.role === 'laborantin') {
    return {
      patients: cleanPatients.map((p) => ({
        ...p,
        antecedentsComplets: [],
        hospitalisations: [],
        chirurgies: [],
        traitementsActifs: [],
      })),
      staff: [],
      episodes: [],
      labResults: store.labResults,
      appointments: [],
      auditLogs: [],
      otps: [],
    };
  }

  if (session.role === 'pharmacien') {
    // Pharmacist sees ONLY prescriptions and patient allergies — NEVER clinical diagnoses or observations
    return {
      patients: cleanPatients.map((p) => ({
        ...p,
        antecedentsComplets: [],
        hospitalisations: [],
        chirurgies: [],
      })),
      staff: [],
      episodes: store.episodes
        .filter((e) => e.consultation && Array.isArray(e.consultation.ordonnance) && e.consultation.ordonnance.length > 0)
        .map((e) => ({
          ...e,
          vitals: undefined,
          consultation: {
            ...e.consultation,
            diagnostic: 'Confidentiel — réservé au médecin',
            codeCim10: '',
            observations: '',
          },
        })),
      labResults: [],
      appointments: [],
      auditLogs: [],
      otps: [],
    };
  }

  if (session.role === 'medecin') {
    return {
      patients: cleanPatients,
      staff: [],
      episodes: store.episodes,
      labResults: store.labResults,
      appointments: store.appointments,
      auditLogs: store.auditLogs,
      otps: [], // Doctors NEVER receive raw OTP codes
    };
  }

  if (session.role === 'admin_etablissement') {
    const est = session.etablissement;
    return {
      patients: cleanPatients.map((p) => ({
        ...p,
        antecedentsComplets: [],
        hospitalisations: [],
        chirurgies: [],
      })),
      staff: cleanStaff.filter((s) => s.etablissement === est),
      episodes: store.episodes.filter((e) => e.etablissement === est),
      labResults: store.labResults,
      appointments: store.appointments.filter((a) => a.etablissement === est),
      auditLogs: store.auditLogs.filter((a) => a.etablissement === est),
      otps: [],
    };
  }

  // admin_national
  return {
    patients: cleanPatients,
    staff: cleanStaff,
    episodes: store.episodes,
    labResults: store.labResults,
    appointments: store.appointments,
    auditLogs: store.auditLogs,
    otps: [],
  };
}

function createInitialData(): StoreState {
  const now = Date.now();
  const patients = [
    {
      imu: 'IMU-BJ-2026-004819',
      npi: '2091847362',
      nom: 'DOSSOU',
      prenom: 'Aminata',
      dateNaissance: '1992-04-14',
      sexe: 'F',
      adresse: 'Quartier Zoca, Abomey-Calavi',
      telephone: '+229 01 97 44 18 20',
      groupeSanguin: 'O+',
      photoUrl: '/src/assets/images/patient_aminata_dossou_1796916342059.jpg',
      photoHash: sha256Hex('IMU-BJ-2026-004819:aminata-photo'),
      allergies: [
        {substance: 'Pénicilline', codeCim10: 'Z88.0', severite: 'Critique'},
        {substance: 'Sulfamides', codeCim10: 'Z88.2', severite: 'Critique'},
      ],
      pathologies: [
        {libelle: 'Drépanocytose SS', codeCim10: 'D57.0'},
        {libelle: 'Hypertension artérielle', codeCim10: 'I10'},
      ],
      vaccinations: [
        {vaccin: 'Antipneumococcique (Pneumo23)', date: '2025-03-18'},
        {vaccin: 'Fièvre jaune (Amaril)', date: '2021-11-05'},
        {vaccin: 'Hépatite B (rappel)', date: '2024-06-12'},
      ],
      traitementsActifs: [
        {medicament: 'Hydroxyurée 500 mg', posologie: '1 gélule/jour', statut: 'En cours'},
        {medicament: 'Amlodipine 5 mg', posologie: '1 comprimé le matin', statut: 'En cours'},
        {medicament: 'Acide folique 5 mg', posologie: '1 comprimé/jour', statut: 'En cours'},
        {medicament: 'Tramadol 50 mg', posologie: 'Cure courte 5 jours', statut: 'Passé'},
      ],
      contactsUrgence: [
        {nom: 'Sébastien Dossou', tel: '+229 01 96 12 30 09', lien: 'Conjoint'},
        {nom: 'Dr. Aline Gbégan', tel: '+229 01 95 88 04 11', lien: 'Médecin traitant'},
      ],
      couverture: {type: 'ARCH', numero: 'ARCH-BJ-883420', statut: 'Actif'},
      antecedentsComplets: [
        '2024-11 : Hospitalisation 4 jours au CNHU-HKM pour crise vaso-occlusive aiguë (hyperhydratation + antalgiques palier II, sans bêtalactamines).',
        '2023-07 : Transfusion de 2 culots globulaires phénotypés O+ au CHIC d’Abomey-Calavi, bonne tolérance.',
        'Suivi trimestriel en hématologie clinique — hémoglobine basale 8,4 g/dL.',
      ],
      hospitalisations: [
        '14/11/2024 – 18/11/2024 · CNHU-HKM Cotonou · Crise vaso-occlusive aiguë',
        '03/07/2023 – 06/07/2023 · CHIC d’Abomey-Calavi · Anémie aiguë (transfusion 2 CGR)',
      ],
      chirurgies: ['2018 : Cholécystectomie laparoscopique sans complication'],
      compteActive: false,
      derniereMaj: new Date(now - 3600 * 1000 * 6).toISOString(),
    },
    {
      imu: 'IMU-BJ-2026-007312',
      npi: '1049283745',
      nom: 'AGBO',
      prenom: 'Koffi',
      dateNaissance: '1970-09-22',
      sexe: 'M',
      adresse: 'Cadjèhoun, Cotonou',
      telephone: '+229 01 66 21 90 45',
      groupeSanguin: 'A+',
      photoUrl: '/src/assets/images/patient_koffi_agbo_1796916340424.jpg',
      photoHash: sha256Hex('IMU-BJ-2026-007312:koffi-photo'),
      allergies: [
        {substance: 'AINS (Ibuprofène)', codeCim10: 'Z88.6', severite: 'Critique'},
      ],
      pathologies: [
        {libelle: 'Diabète de type 2', codeCim10: 'E11'},
        {libelle: 'Insuffisance rénale stade 2', codeCim10: 'N18.2'},
      ],
      vaccinations: [
        {vaccin: 'Tétanos-Diphtérie (Td)', date: '2024-02-10'},
        {vaccin: 'Fièvre jaune', date: '2020-08-19'},
      ],
      traitementsActifs: [
        {medicament: 'Metformine 850 mg', posologie: '1 comprimé matin et soir', statut: 'En cours'},
        {medicament: 'Ramipril 5 mg', posologie: '1 comprimé/jour', statut: 'En cours'},
      ],
      contactsUrgence: [
        {nom: 'Mireille Agbo', tel: '+229 01 97 09 55 18', lien: 'Fille'},
      ],
      couverture: {type: 'CNSS', numero: 'CNSS-229-55019', statut: 'Actif'},
      antecedentsComplets: [
        '2025-08 : Épisode d’hypoglycémie sévère à 0,42 g/L pris en charge à l’Hôpital de Zone de Ouidah.',
        'HbA1c récente : 7,6 % (novembre 2026). Créatininémie : 14 mg/L.',
      ],
      hospitalisations: [
        '12/08/2025 – 13/08/2025 · Hôpital de Zone de Ouidah · Hypoglycémie sévère',
      ],
      chirurgies: ['Aucune intervention chirurgicale déclarée'],
      compteActive: false,
      derniereMaj: new Date(now - 3600 * 1000 * 24).toISOString(),
    },
    {
      imu: 'IMU-BJ-2026-009105',
      npi: '3088129471',
      nom: 'HOUNGBO',
      prenom: 'Nadia',
      dateNaissance: '2002-01-19',
      sexe: 'F',
      adresse: 'Akpakpa, Cotonou',
      telephone: '+229 01 94 77 32 10',
      groupeSanguin: 'B-',
      photoUrl: '/src/assets/images/patient_nadia_houngbo_1796916340682.jpg',
      photoHash: sha256Hex('IMU-BJ-2026-009105:nadia-photo'),
      allergies: [
        {substance: 'Produits de contraste iodés', codeCim10: 'Z88.8', severite: 'Critique'},
      ],
      pathologies: [
        {libelle: 'Asthme persistant modéré', codeCim10: 'J45.0'},
      ],
      vaccinations: [
        {vaccin: 'Grippe saisonnière', date: '2026-10-04'},
      ],
      traitementsActifs: [
        {medicament: 'Salbutamol 100 µg (spray)', posologie: '2 bouffées si crise', statut: 'En cours'},
        {medicament: 'Budésonide 200 µg', posologie: '1 inhalation matin et soir', statut: 'En cours'},
      ],
      contactsUrgence: [
        {nom: 'Sylvain Houngbo', tel: '+229 01 97 82 14 60', lien: 'Père'},
      ],
      couverture: {type: 'Mutuelle', numero: 'MUT-BEN-19402', statut: 'Actif'},
      antecedentsComplets: [
        '2026-02 : Exacerbation asthmatique modérée traitée par nébulisation et corticothérapie courte à la Clinique Sainte-Thérèse.',
        'Groupe Rhésus négatif (B-) nécessitant vigilance transfusionnelle stricte.',
      ],
      hospitalisations: [],
      chirurgies: [],
      compteActive: false,
      derniereMaj: new Date(now - 3600 * 1000 * 48).toISOString(),
    },
  ];

  const staff = [
    {
      id: 'STF-001',
      identifiant: 'ACC-CHIC-01',
      nomComplet: 'Brice Kpadonou',
      role: 'accueil',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Accueil & Tri Urgences',
      compteActive: false,
      actif: true,
    },
    {
      id: 'STF-002',
      identifiant: 'INF-CHIC-04',
      nomComplet: 'Nadège Akpo',
      role: 'infirmier',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Urgences — Constantes',
      numeroOrdre: 'ONIB-229-1402',
      compteActive: false,
      actif: true,
    },
    {
      id: 'STF-003',
      identifiant: 'MED-CHIC-09',
      nomComplet: 'Dr. Rodrigue Zinsou',
      role: 'medecin',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Médecine d’Urgence',
      numeroOrdre: 'ONMB-229-0841',
      compteActive: false,
      actif: true,
    },
    {
      id: 'STF-004',
      identifiant: 'LAB-CHIC-02',
      nomComplet: 'Céline Houndéton',
      role: 'laborantin',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Laboratoire Central & Biologie',
      compteActive: false,
      actif: true,
    },
    {
      id: 'STF-005',
      identifiant: 'PHARM-CHIC-01',
      nomComplet: 'Dr. Marius Soglo',
      role: 'pharmacien',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Pharmacie Hospitalière',
      numeroOrdre: 'ONPB-229-0317',
      compteActive: false,
      actif: true,
    },
    {
      id: 'STF-006',
      identifiant: 'ADM-CHIC-01',
      nomComplet: 'Direction CHIC Calavi',
      role: 'admin_etablissement',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Administration Établissement',
      compteActive: false,
      actif: true,
    },
    {
      id: 'STF-007',
      identifiant: 'ADM-NAT-01',
      nomComplet: 'Coordination Nationale DMU',
      role: 'admin_national',
      etablissement: 'Ministère de la Santé (PDSN)',
      service: 'Supervision Nationale',
      compteActive: false,
      actif: true,
    },
  ];

  const episodes = [
    {
      id: 'EP-2026-1040',
      patientImu: 'IMU-BJ-2026-004819',
      etablissement: 'CNHU-HKM Cotonou',
      arriveeAt: new Date(now - 1000 * 3600 * 24 * 6).toISOString(),
      priorite: 'CIRCUIT_STANDARD',
      statut: 'CLOTURE',
      motifArrivee: 'Contrôle hématologique trimestriel et renouvellement de fond',
      couvertureVerifiee: true,
      triPar: 'Romaric Tognon',
      vitals: {
        id: 'VIT-2026-810',
        episodeId: 'EP-2026-1040',
        patientImu: 'IMU-BJ-2026-004819',
        infirmierNom: 'Inf. Nadège Akpo',
        recordedAt: new Date(now - 1000 * 3600 * 24 * 6 + 600000).toISOString(),
        saisieDureeSec: 15,
        taSystolique: 132,
        taDiastolique: 82,
        temperature: 36.8,
        pouls: 80,
        spo2: 98,
        glycemie: 0.96,
        poids: 61,
        taille: 168,
        motif: 'Suivi trimestriel',
        alertesCritiques: [],
      },
      consultation: {
        id: 'CONS-2026-411',
        episodeId: 'EP-2026-1040',
        patientImu: 'IMU-BJ-2026-004819',
        medecinNom: 'Dr. Rodrigue Zinsou',
        recordedAt: new Date(now - 1000 * 3600 * 24 * 6 + 1800000).toISOString(),
        modeAcces: 'OTP',
        diagnostic: 'Suivi drépanocytose SS stable sous hydroxyurée',
        codeCim10: 'D57.0',
        observations:
          'État général conservé, bonne observance du traitement de fond, hydratation renforcée conseillée.',
        ordonnance: [
          {medicament: 'Hydroxyurée 500 mg', posologie: '1 gélule/jour', duree: '90 jours'},
          {medicament: 'Acide folique 5 mg', posologie: '1 comprimé/jour', duree: '90 jours'},
        ],
        examensDemandes: ['NFS + Réticulocytes'],
        delivrancePharmacie: {
          delivre: true,
          pharmacienNom: 'Dr. Marius Soglo',
          delivreAt: new Date(now - 1000 * 3600 * 24 * 6 + 3600000).toISOString(),
          officine: 'Pharmacie CNHU-HKM',
          note: 'Délivrance complète pour 3 mois',
        },
      },
    },
    {
      id: 'EP-2026-1041',
      patientImu: 'IMU-BJ-2026-004819',
      etablissement: 'CHIC d’Abomey-Calavi',
      arriveeAt: new Date(now - 1000 * 60 * 28).toISOString(),
      priorite: 'URGENCE_VITALE',
      statut: 'ATTENTE_MEDECIN',
      motifArrivee: 'Douleurs ostéo-articulaires intenses et fièvre',
      couvertureVerifiee: true,
      triPar: 'Brice Kpadonou',
      vitals: {
        id: 'VIT-2026-881',
        episodeId: 'EP-2026-1041',
        patientImu: 'IMU-BJ-2026-004819',
        infirmierNom: 'Nadège Akpo',
        recordedAt: new Date(now - 1000 * 60 * 14).toISOString(),
        saisieDureeSec: 16,
        taSystolique: 148,
        taDiastolique: 92,
        temperature: 38.9,
        pouls: 112,
        spo2: 93,
        glycemie: 1.05,
        poids: 61,
        taille: 168,
        motif: 'Suspicion crise vaso-occlusive fébrile',
        alertesCritiques: [],
      },
    },
    {
      id: 'EP-2026-1042',
      patientImu: 'IMU-BJ-2026-007312',
      etablissement: 'CNHU-HKM Cotonou',
      arriveeAt: new Date(now - 1000 * 60 * 11).toISOString(),
      priorite: 'CIRCUIT_STANDARD',
      statut: 'ATTENTE_CONSTANTES',
      motifArrivee: 'Vertiges et sueurs froides depuis ce matin',
      couvertureVerifiee: true,
      triPar: 'Romaric Tognon',
    },
  ];

  const labResults = [
    {
      id: 'LAB-2026-301',
      episodeId: 'EP-2026-1040',
      patientImu: 'IMU-BJ-2026-004819',
      examen: 'NFS + Réticulocytes',
      categorie: 'Biologie',
      statut: 'Résultat disponible',
      demandePar: 'Dr. Rodrigue Zinsou',
      demandeAt: new Date(now - 1000 * 3600 * 24 * 6 + 1800000).toISOString(),
      resultat: 'Hb : 8,6 g/dL · Réticulocytes : 145 G/L · Leucocytes : 7,4 G/L · Plaquettes : 310 G/L',
      conclusion: 'Hémoglobine basale stable sans signe de déglobulisation aiguë.',
      laborantinNom: 'Céline Houndéton',
      resultatAt: new Date(now - 1000 * 3600 * 24 * 5).toISOString(),
    },
    {
      id: 'LAB-2026-302',
      episodeId: 'EP-2026-1041',
      patientImu: 'IMU-BJ-2026-004819',
      examen: 'Goutte épaisse / TDR Paludisme + NFS urgence',
      categorie: 'Biologie',
      statut: 'Demandé',
      demandePar: 'Dr. Rodrigue Zinsou',
      demandeAt: new Date(now - 1000 * 60 * 10).toISOString(),
    },
  ];

  const appointments = [
    {
      id: 'RDV-2026-501',
      patientImu: 'IMU-BJ-2026-004819',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Hématologie Clinique',
      medecinNom: 'Dr. Aline Gbégan',
      dateHeure: new Date(now + 1000 * 3600 * 24 * 7).toISOString(),
      motif: 'Contrôle post-crise et bilan biologique trimestriel',
      statut: 'Confirmé',
      creePar: 'Brice Kpadonou',
    },
    {
      id: 'RDV-2026-502',
      patientImu: 'IMU-BJ-2026-007312',
      etablissement: 'CNHU-HKM Cotonou',
      service: 'Endocrinologie / Diabétologie',
      medecinNom: 'Dr. Rodrigue Zinsou',
      dateHeure: new Date(now + 1000 * 3600 * 24 * 12).toISOString(),
      motif: 'Suivi HbA1c et fonction rénale',
      statut: 'Planifié',
      creePar: 'Romaric Tognon',
    },
  ];

  const rawAudits = [
    {
      id: 'AUD-001',
      patientImu: 'IMU-BJ-2026-004819',
      timestamp: new Date(now - 1000 * 60 * 28).toISOString(),
      acteurNom: 'Brice Kpadonou',
      acteurRole: 'Agent d’accueil',
      etablissement: 'CHIC d’Abomey-Calavi',
      mode: 'QR_OFFLINE',
      motif: 'Lecture carte QR vitale à l’accueil des urgences',
    },
    {
      id: 'AUD-002',
      patientImu: 'IMU-BJ-2026-004819',
      timestamp: new Date(now - 1000 * 60 * 14).toISOString(),
      acteurNom: 'Nadège Akpo',
      acteurRole: 'Infirmier',
      etablissement: 'CHIC d’Abomey-Calavi',
      mode: 'QR_OFFLINE',
      motif: 'Prise de constantes vitales enregistrée au dossier',
    },
    {
      id: 'AUD-003',
      patientImu: 'IMU-BJ-2026-004819',
      timestamp: new Date(now - 1000 * 3600 * 24 * 6 + 1800000).toISOString(),
      acteurNom: 'Dr. Rodrigue Zinsou',
      acteurRole: 'Médecin',
      etablissement: 'CNHU-HKM Cotonou',
      mode: 'OTP',
      motif: 'Consultation du dossier et ajout d’ordonnance avec consentement OTP',
    },
  ];

  const auditLogs: any[] = [];
  let prev = '0000000000000000000000000000000000000000000000000000000000000000';
  for (const ev of rawAudits) {
    const hash = computeAuditHash(ev, prev);
    auditLogs.push({...ev, prevHash: prev, hash});
    prev = hash;
  }

  return {patients, staff, episodes, labResults, appointments, auditLogs, otps: []};
}

function loadStore(): StoreState {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, {recursive: true});
  }
  if (!fs.existsSync(STORE_FILE)) {
    const init = createInitialData();
    fs.writeFileSync(STORE_FILE, JSON.stringify(init, null, 2), 'utf-8');
    return init;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
    const defaults = createInitialData();
    const rawPatients = Array.isArray(parsed.patients) ? parsed.patients : defaults.patients;
    const hydratedPatients = rawPatients.map((p: any) => ({
      adresse: '',
      vaccinations: [],
      hospitalisations: [],
      chirurgies: [],
      ...p,
      // Ensure accounts without a real scrypt hash require activation
      compteActive: Boolean(p.compteActive && p.motDePasseHash),
    }));
    const rawStaff = Array.isArray(parsed.staff) ? parsed.staff : defaults.staff;
    const hydratedStaff = rawStaff.map((s: any) => ({
      ...s,
      compteActive: Boolean(s.compteActive && s.motDePasseHash),
    }));
    return {
      patients: hydratedPatients,
      staff: hydratedStaff,
      episodes: parsed.episodes || defaults.episodes,
      labResults: parsed.labResults || defaults.labResults,
      appointments: parsed.appointments || defaults.appointments,
      auditLogs: parsed.auditLogs || defaults.auditLogs,
      otps: parsed.otps || [],
    };
  } catch {
    const init = createInitialData();
    fs.writeFileSync(STORE_FILE, JSON.stringify(init, null, 2), 'utf-8');
    return init;
  }
}

function saveStore(state: StoreState): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, {recursive: true});
  }
  fs.writeFileSync(STORE_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

const ROLE_DISPLAY_PUBLIC: Record<string, string> = {
  patient: 'Patient',
  accueil: 'Agent d’accueil',
  infirmier: 'Infirmier(ère)',
  medecin: 'Médecin',
  laborantin: 'Laborantin(e)',
  pharmacien: 'Pharmacien(ne)',
  admin_etablissement: 'Admin. Établissement',
  admin_national: 'Admin. National',
};

async function startServer() {
  const app = express();
  app.use(express.json({limit: '2mb'}));

  let store = loadStore();

  app.get('/api/health', (_req, res) => {
    res.json({status: 'ok', service: 'DMU Portable Bénin'});
  });

  // Public bootstrap metadata (strictly ZERO PII — no patient names, DOBs, or clinical info)
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    store = loadStore();
    const envAdminConfigured = getEnvAdminPasscode().length > 0;
    const natAdmin = store.staff.find((s) => s.identifiant === 'ADM-NAT-01');
    const adminClaimed = Boolean(natAdmin?.motDePasseHash);

    const directory = [
      ...store.patients.slice(0, 3).map((p, idx) => ({
        kind: 'patient' as const,
        identifiant: p.imu,
        roleLabel: `Patient pré-enregistré #${idx + 1}`,
        compteActive: Boolean(p.compteActive && p.motDePasseHash),
      })),
      ...store.staff.filter((s) => s.actif).map((s) => ({
        kind: 'staff' as const,
        identifiant: s.identifiant,
        roleLabel: ROLE_DISPLAY_PUBLIC[s.role] || s.role,
        etablissement: s.etablissement,
        compteActive: Boolean(
          (s.compteActive && s.motDePasseHash) ||
            (s.identifiant === 'ADM-NAT-01' && envAdminConfigured),
        ),
      })),
    ];

    res.json({
      envAdminConfigured,
      adminClaimed,
      needsFirstRunAdminSetup: !envAdminConfigured && !adminClaimed,
      directory,
    });
  });

  // One-time atomic first-run setup for National Admin when DMU_ADMIN_PASSCODE env var is unset
  app.post('/api/auth/admin-claim', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`claim:${ip}`, 8, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de tentatives. Réessayez dans quelques minutes.'});
      return;
    }
    if (getEnvAdminPasscode().length > 0) {
      res.status(403).json({
        error: 'Le mot de passe Administrateur National est déjà défini par la configuration serveur.',
      });
      return;
    }
    const {motDePasse} = req.body || {};
    if (typeof motDePasse !== 'string' || motDePasse.length < 8) {
      res.status(400).json({error: 'Le mot de passe administrateur doit contenir au moins 8 caractères.'});
      return;
    }
    store = loadStore();
    const natAdmin = store.staff.find((s) => s.identifiant === 'ADM-NAT-01');
    if (!natAdmin) {
      res.status(500).json({error: 'Compte administrateur national introuvable.'});
      return;
    }
    if (natAdmin.motDePasseHash) {
      res.status(409).json({
        error: 'L’accès Administrateur National a déjà été configuré. Utilisez la connexion habituelle.',
      });
      return;
    }
    natAdmin.motDePasseHash = hashPassword(motDePasse);
    natAdmin.compteActive = true;
    saveStore(store);

    const {token, session} = createServerSession({
      identifiant: natAdmin.identifiant,
      role: 'admin_national',
      displayName: natAdmin.nomComplet,
      etablissement: natAdmin.etablissement,
    });
    res.json({
      claimed: true,
      token,
      session: {
        role: session.role,
        displayName: session.displayName,
        identifier: session.identifiant,
        establishment: session.etablissement,
      },
    });
  });

  // Pre-registered lookup (NO PII leaked — only existence, kind, and activation status)
  app.post('/api/auth/check-preregistered', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`check:${ip}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de requêtes. Patientez quelques minutes.'});
      return;
    }
    const {identifiant} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    store = loadStore();
    const pat = store.patients.find((p) => p.imu.toUpperCase() === q);
    if (pat) {
      res.json({
        found: true,
        kind: 'patient',
        identifiant: pat.imu,
        compteActive: Boolean(pat.compteActive && pat.motDePasseHash),
      });
      return;
    }
    const stf = store.staff.find((s) => s.identifiant.toUpperCase() === q && s.actif);
    if (stf) {
      const envActive = stf.identifiant === 'ADM-NAT-01' && getEnvAdminPasscode().length > 0;
      res.json({
        found: true,
        kind: 'staff',
        identifiant: stf.identifiant,
        role: stf.role,
        compteActive: Boolean((stf.compteActive && stf.motDePasseHash) || envActive),
      });
      return;
    }
    res.status(404).json({
      found: false,
      error:
        'Identifiant introuvable. Votre dossier doit être pré-enregistré par un établissement de santé ou l’administration.',
    });
  });

  // First-time account activation for pre-registered users (hashes password with scrypt and locks activation)
  app.post('/api/auth/activate', (req, res) => {
    const ip = req.ip || 'local';
    const {identifiant, dateNaissance, etablissement, motDePasse} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    if (!checkRateLimit(`activate:${ip}:${q}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de tentatives d’activation. Réessayez plus tard.'});
      return;
    }
    if (typeof motDePasse !== 'string' || motDePasse.length < 8) {
      res.status(400).json({error: 'Le mot de passe doit contenir au moins 8 caractères.'});
      return;
    }
    store = loadStore();

    const pat = store.patients.find((p) => p.imu.toUpperCase() === q);
    if (pat) {
      if (pat.compteActive && pat.motDePasseHash) {
        res.status(409).json({
          error: 'Ce compte patient est déjà activé. Connectez-vous avec votre mot de passe.',
        });
        return;
      }
      if (pat.dateNaissance !== String(dateNaissance || '').trim()) {
        res.status(403).json({
          error: 'La date de naissance ne correspond pas au dossier pré-enregistré.',
        });
        return;
      }
      pat.motDePasseHash = hashPassword(motDePasse);
      pat.compteActive = true;
      saveStore(store);
      res.json({activated: true, identifiant: pat.imu, role: 'patient'});
      return;
    }

    const stf = store.staff.find((s) => s.identifiant.toUpperCase() === q && s.actif);
    if (stf) {
      if (stf.identifiant === 'ADM-NAT-01' && getEnvAdminPasscode().length > 0) {
        res.status(403).json({
          error: 'L’accès Administrateur National est géré par le secret serveur configuré.',
        });
        return;
      }
      if (stf.compteActive && stf.motDePasseHash) {
        res.status(409).json({
          error: 'Ce compte professionnel est déjà activé. Connectez-vous avec votre mot de passe.',
        });
        return;
      }
      if (
        stf.role !== 'admin_national' &&
        typeof etablissement === 'string' &&
        etablissement.trim().length > 0 &&
        stf.etablissement !== etablissement.trim()
      ) {
        res.status(403).json({
          error: 'L’établissement sélectionné ne correspond pas à votre affectation enregistrée.',
        });
        return;
      }
      stf.motDePasseHash = hashPassword(motDePasse);
      stf.compteActive = true;
      saveStore(store);
      res.json({activated: true, identifiant: stf.identifiant, role: stf.role});
      return;
    }

    res.status(404).json({error: 'Compte non pré-enregistré.'});
  });

  // Server-side scrypt password login -> issues HMAC-signed Bearer token
  app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'local';
    const {identifiant, motDePasse, etablissement} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    if (!checkRateLimit(`login:${ip}:${q}`, 12, 5 * 60 * 1000)) {
      res.status(429).json({
        error: 'Trop de tentatives de connexion. Patientez 5 minutes avant de réessayer.',
      });
      return;
    }
    if (!q || typeof motDePasse !== 'string' || motDePasse.length === 0) {
      res.status(400).json({error: 'Identifiant et mot de passe requis.'});
      return;
    }

    store = loadStore();

    // Check patient accounts
    const pat = store.patients.find((p) => p.imu.toUpperCase() === q);
    if (pat) {
      if (!pat.compteActive || !pat.motDePasseHash) {
        res.status(403).json({
          code: 'NOT_ACTIVATED',
          error:
            'Votre dossier est pré-enregistré mais pas encore activé. Utilisez l’onglet « Activer mon compte ».',
        });
        return;
      }
      if (!verifyPassword(motDePasse, pat.motDePasseHash)) {
        res.status(401).json({error: 'Identifiant ou mot de passe incorrect.'});
        return;
      }
      const {token, session} = createServerSession({
        identifiant: pat.imu,
        role: 'patient',
        displayName: `${pat.prenom} ${pat.nom}`,
        etablissement:
          typeof etablissement === 'string' && etablissement.trim()
            ? etablissement.trim()
            : 'CHIC d’Abomey-Calavi',
      });
      res.json({
        token,
        session: {
          role: session.role,
          displayName: session.displayName,
          identifier: session.identifiant,
          establishment: session.etablissement,
        },
      });
      return;
    }

    // Check staff accounts
    const stf = store.staff.find((s) => s.identifiant.toUpperCase() === q);
    if (stf) {
      if (!stf.actif) {
        res.status(403).json({
          error: 'Ce compte professionnel a été suspendu par l’administration.',
        });
        return;
      }
      const envAdminPass = getEnvAdminPasscode();
      const isEnvAdmin = stf.identifiant === 'ADM-NAT-01' && envAdminPass.length > 0;

      if (isEnvAdmin) {
        // Configured process.env passcode always overrides any claimed fallback hash
        if (!verifyEnvPasscode(motDePasse, envAdminPass)) {
          res.status(401).json({error: 'Identifiant ou mot de passe incorrect.'});
          return;
        }
      } else {
        if (!stf.compteActive || !stf.motDePasseHash) {
          res.status(403).json({
            code: 'NOT_ACTIVATED',
            error:
              'Votre compte professionnel est pré-enregistré mais pas encore activé. Utilisez l’onglet « Activer mon compte ».',
          });
          return;
        }
        if (!verifyPassword(motDePasse, stf.motDePasseHash)) {
          res.status(401).json({error: 'Identifiant ou mot de passe incorrect.'});
          return;
        }
      }

      const {token, session} = createServerSession({
        identifiant: stf.identifiant,
        role: stf.role as ActorRole,
        displayName: stf.nomComplet,
        etablissement: stf.etablissement,
      });
      res.json({
        token,
        session: {
          role: session.role,
          displayName: session.displayName,
          identifier: session.identifiant,
          establishment: session.etablissement,
        },
      });
      return;
    }

    res.status(401).json({error: 'Identifiant ou mot de passe incorrect.'});
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const s = req.authSession!;
    res.json({
      session: {
        role: s.role,
        displayName: s.displayName,
        identifier: s.identifiant,
        establishment: s.etablissement,
      },
    });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.authSession?.sid) {
      activeSessions.delete(req.authSession.sid);
    }
    res.json({ok: true});
  });

  // Protected role-filtered state endpoint
  app.get('/api/state', requireAuth, (req: AuthenticatedRequest, res) => {
    store = loadStore();
    res.json(filterStoreForSession(store, req.authSession!));
  });

  // Protected RBAC-enforced sync endpoint
  app.post('/api/sync', requireAuth, (req: AuthenticatedRequest, res) => {
    const session = req.authSession!;
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    store = loadStore();
    const syncedIds: string[] = [];
    const rejected: Array<{id: string; reason: string}> = [];

    for (const item of items) {
      if (!item || !item.id || !item.type) continue;

      if (item.type === 'PATIENT_CREATE' && item.payload?.imu) {
        if (!['accueil', 'admin_etablissement', 'admin_national'].includes(session.role)) {
          rejected.push({id: item.id, reason: 'Rôle non autorisé à enregistrer un patient.'});
          continue;
        }
        const idx = store.patients.findIndex((p) => p.imu === item.payload.imu);
        const sanitized = stripPasswordHash(item.payload);
        if (idx >= 0) {
          rejected.push({id: item.id, reason: 'Un patient avec cet IMU existe déjà.'});
          continue;
        }
        store.patients.unshift({...sanitized, compteActive: false});
        syncedIds.push(item.id);
        continue;
      }

      if (item.type === 'PATIENT_UPDATE' && item.payload?.imu) {
        const idx = store.patients.findIndex((p) => p.imu === item.payload.imu);
        if (idx < 0) {
          rejected.push({id: item.id, reason: 'Patient introuvable.'});
          continue;
        }
        const existing = store.patients[idx];
        const incoming = stripPasswordHash(item.payload);

        if (session.role === 'patient') {
          if (existing.imu !== session.identifiant) {
            rejected.push({id: item.id, reason: 'Accès interdit au dossier d’un autre patient.'});
            continue;
          }
          // Patient can ONLY update contact/address fields — never medical history
          store.patients[idx] = {
            ...existing,
            telephone: incoming.telephone ?? existing.telephone,
            adresse: incoming.adresse ?? existing.adresse,
            contactsUrgence: Array.isArray(incoming.contactsUrgence)
              ? incoming.contactsUrgence.slice(0, 5)
              : existing.contactsUrgence,
            derniereMaj: new Date().toISOString(),
          };
          syncedIds.push(item.id);
          continue;
        }

        if (session.role === 'accueil') {
          store.patients[idx] = {
            ...existing,
            npi: incoming.npi ?? existing.npi,
            adresse: incoming.adresse ?? existing.adresse,
            telephone: incoming.telephone ?? existing.telephone,
            contactsUrgence: Array.isArray(incoming.contactsUrgence)
              ? incoming.contactsUrgence.slice(0, 5)
              : existing.contactsUrgence,
            couverture: incoming.couverture ?? existing.couverture,
            derniereMaj: new Date().toISOString(),
          };
          syncedIds.push(item.id);
          continue;
        }

        if (['medecin', 'admin_etablissement', 'admin_national'].includes(session.role)) {
          store.patients[idx] = {
            ...existing,
            ...incoming,
            imu: existing.imu,
            motDePasseHash: existing.motDePasseHash,
            compteActive: existing.compteActive,
            derniereMaj: new Date().toISOString(),
          };
          syncedIds.push(item.id);
          continue;
        }

        rejected.push({id: item.id, reason: 'Rôle non autorisé à modifier ce dossier patient.'});
        continue;
      }

      if (item.type === 'STAFF_UPSERT' && item.payload?.identifiant) {
        if (!['admin_etablissement', 'admin_national'].includes(session.role)) {
          rejected.push({id: item.id, reason: 'Administration requise pour gérer le personnel.'});
          continue;
        }
        const incoming = stripPasswordHash(item.payload);
        if (
          session.role === 'admin_etablissement' &&
          (incoming.etablissement !== session.etablissement || incoming.role === 'admin_national')
        ) {
          rejected.push({
            id: item.id,
            reason: 'Un administrateur d’établissement ne gère que son propre établissement.',
          });
          continue;
        }
        const idx = store.staff.findIndex((s) => s.identifiant === incoming.identifiant);
        if (idx >= 0) {
          const prev = store.staff[idx];
          if (session.role === 'admin_etablissement' && prev.etablissement !== session.etablissement) {
            rejected.push({id: item.id, reason: 'Personnel hors de votre établissement.'});
            continue;
          }
          store.staff[idx] = {
            ...prev,
            ...incoming,
            identifiant: prev.identifiant,
            motDePasseHash: prev.motDePasseHash,
            compteActive: Boolean(prev.motDePasseHash && prev.compteActive),
          };
        } else {
          store.staff.unshift({
            ...incoming,
            compteActive: false, // New staff must activate their own password
          });
        }
        syncedIds.push(item.id);
        continue;
      }

      if (item.type === 'TRIAGE_EPISODE' && item.payload?.id) {
        if (!['accueil', 'infirmier', 'medecin', 'admin_etablissement', 'admin_national'].includes(session.role)) {
          rejected.push({id: item.id, reason: 'Rôle non autorisé à créer un épisode de soins.'});
          continue;
        }
        const idx = store.episodes.findIndex((e) => e.id === item.payload.id);
        if (idx < 0) {
          store.episodes.unshift({
            ...item.payload,
            consultation: undefined, // Never allow injecting a consultation during triage creation
          });
        }
        syncedIds.push(item.id);
        continue;
      }

      if (item.type === 'VITALS' && item.payload?.episodeId) {
        if (!['infirmier', 'medecin'].includes(session.role)) {
          rejected.push({id: item.id, reason: 'Seul un infirmier ou médecin peut saisir les constantes.'});
          continue;
        }
        const idx = store.episodes.findIndex((e) => e.id === item.payload.episodeId);
        if (idx >= 0 && store.episodes[idx].statut !== 'CLOTURE') {
          store.episodes[idx].vitals = item.payload;
          if (
            store.episodes[idx].statut === 'ATTENTE_CONSTANTES' ||
            store.episodes[idx].statut === 'TRIAGE'
          ) {
            store.episodes[idx].statut = 'ATTENTE_MEDECIN';
          }
          syncedIds.push(item.id);
        } else {
          rejected.push({id: item.id, reason: 'Épisode introuvable ou déjà clôturé.'});
        }
        continue;
      }

      if (item.type === 'CONSULTATION' && item.payload?.episodeId) {
        if (session.role !== 'medecin') {
          rejected.push({id: item.id, reason: 'Seul un médecin peut valider une consultation.'});
          continue;
        }
        const idx = store.episodes.findIndex((e) => e.id === item.payload.episodeId);
        if (idx < 0) {
          rejected.push({id: item.id, reason: 'Épisode introuvable.'});
          continue;
        }
        if (store.episodes[idx].statut === 'CLOTURE' || store.episodes[idx].consultation) {
          rejected.push({
            id: item.id,
            reason: 'Une consultation validée est immuable et ne peut être modifiée.',
          });
          continue;
        }
        store.episodes[idx].consultation = {
          ...item.payload,
          medecinNom: session.displayName,
        };
        store.episodes[idx].statut = 'CLOTURE';

        const exams = Array.isArray(item.payload.examensDemandes)
          ? item.payload.examensDemandes
          : [];
        for (const exam of exams) {
          const existsLab = store.labResults.some(
            (l) => l.episodeId === item.payload.episodeId && l.examen === exam,
          );
          if (!existsLab) {
            store.labResults.unshift({
              id: `LAB-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
              episodeId: item.payload.episodeId,
              patientImu: item.payload.patientImu,
              examen: exam,
              categorie:
                exam.toLowerCase().includes('radio') || exam.toLowerCase().includes('ecg')
                  ? 'Imagerie'
                  : 'Biologie',
              statut: 'Demandé',
              demandePar: session.displayName,
              demandeAt: item.payload.recordedAt,
            });
          }
        }
        syncedIds.push(item.id);
        continue;
      }

      if (item.type === 'LAB_RESULT' && item.payload?.id) {
        if (!['laborantin', 'medecin'].includes(session.role)) {
          rejected.push({id: item.id, reason: 'Seul un laborantin peut déposer un résultat d’analyse.'});
          continue;
        }
        const idx = store.labResults.findIndex((l) => l.id === item.payload.id);
        if (idx >= 0) {
          store.labResults[idx] = {
            ...store.labResults[idx],
            statut: item.payload.statut,
            resultat: item.payload.resultat,
            conclusion: item.payload.conclusion,
            laborantinNom: session.displayName,
            resultatAt: item.payload.resultatAt || new Date().toISOString(),
          };
        } else {
          store.labResults.unshift(item.payload);
        }
        syncedIds.push(item.id);
        continue;
      }

      if (item.type === 'PHARMACY_DISPENSE' && item.payload?.episodeId) {
        if (session.role !== 'pharmacien') {
          rejected.push({id: item.id, reason: 'Seul un pharmacien peut confirmer la délivrance.'});
          continue;
        }
        const idx = store.episodes.findIndex((e) => e.id === item.payload.episodeId);
        if (idx >= 0 && store.episodes[idx].consultation) {
          store.episodes[idx].consultation.delivrancePharmacie = {
            ...item.payload.delivrance,
            delivre: true,
            pharmacienNom: session.displayName,
            delivreAt: new Date().toISOString(),
          };
          syncedIds.push(item.id);
        } else {
          rejected.push({id: item.id, reason: 'Ordonnance introuvable.'});
        }
        continue;
      }

      if (item.type === 'APPOINTMENT_CREATE' && item.payload?.id) {
        if (!['accueil', 'medecin', 'admin_etablissement', 'admin_national'].includes(session.role)) {
          rejected.push({id: item.id, reason: 'Rôle non autorisé à programmer un rendez-vous.'});
          continue;
        }
        const idx = store.appointments.findIndex((a) => a.id === item.payload.id);
        if (idx >= 0) {
          store.appointments[idx] = {...store.appointments[idx], ...item.payload};
        } else {
          store.appointments.unshift({...item.payload, creePar: session.displayName});
        }
        syncedIds.push(item.id);
        continue;
      }

      if (item.type === 'AUDIT' && item.payload?.id) {
        const exists = store.auditLogs.some((a) => a.id === item.payload.id);
        if (!exists) {
          const prevHash =
            store.auditLogs.length > 0
              ? store.auditLogs[store.auditLogs.length - 1].hash
              : '0000000000000000000000000000000000000000000000000000000000000000';
          const stamped = {
            ...item.payload,
            acteurNom: session.displayName,
            acteurRole: ROLE_DISPLAY_PUBLIC[session.role] || session.role,
            etablissement: session.etablissement,
          };
          const hash = computeAuditHash(stamped, prevHash);
          store.auditLogs.push({...stamped, prevHash, hash});
        }
        syncedIds.push(item.id);
        continue;
      }

      rejected.push({id: item.id, reason: 'Type de synchronisation inconnu.'});
    }

    saveStore(store);
    res.json({syncedIds, rejected, store: filterStoreForSession(store, session)});
  });

  app.post('/api/otp/create', requireAuth, (req: AuthenticatedRequest, res) => {
    const session = req.authSession!;
    const {patientImu} = req.body || {};
    if (session.role !== 'patient' || patientImu !== session.identifiant) {
      res.status(403).json({error: 'Seul le patient titulaire peut générer son code d’autorisation.'});
      return;
    }
    store = loadStore();
    const now = Date.now();
    store.otps = store.otps.map((o) => (o.patientImu === patientImu ? {...o, revoked: true} : o));
    const code = String(crypto.randomInt(100000, 999999));
    const otp = {
      patientImu,
      code,
      createdAt: now,
      expiresAt: now + 15 * 60 * 1000,
      revoked: false,
      used: false,
    };
    store.otps.push(otp);
    saveStore(store);
    res.json({otp});
  });

  app.post('/api/otp/revoke', requireAuth, (req: AuthenticatedRequest, res) => {
    const session = req.authSession!;
    const {patientImu} = req.body || {};
    if (session.role !== 'patient' || patientImu !== session.identifiant) {
      res.status(403).json({error: 'Seul le patient titulaire peut révoquer son code d’autorisation.'});
      return;
    }
    store = loadStore();
    store.otps = store.otps.map((o) => (o.patientImu === patientImu ? {...o, revoked: true} : o));
    saveStore(store);
    res.json({ok: true});
  });

  app.post('/api/otp/verify', requireAuth, (req: AuthenticatedRequest, res) => {
    const session = req.authSession!;
    if (session.role !== 'medecin') {
      res.status(403).json({error: 'Seul un médecin habilité peut valider un code d’autorisation.'});
      return;
    }
    const {patientImu, code} = req.body || {};
    if (!checkRateLimit(`otp:${session.identifiant}:${patientImu}`, 8, 5 * 60 * 1000)) {
      res.status(429).json({
        valid: false,
        error: 'Trop de tentatives de code. Patientez 5 minutes ou demandez un nouveau code au patient.',
      });
      return;
    }
    store = loadStore();
    const now = Date.now();
    const match = store.otps.find(
      (o) =>
        o.patientImu === patientImu &&
        o.code === String(code || '').trim() &&
        !o.revoked &&
        !o.used &&
        o.expiresAt > now,
    );
    if (!match) {
      res.status(403).json({
        valid: false,
        error: 'Code d’autorisation invalide, expiré ou révoqué par le patient.',
      });
      return;
    }
    match.used = true;
    saveStore(store);
    res.json({valid: true});
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DMU Portable Bénin server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
