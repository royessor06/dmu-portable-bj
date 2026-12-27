export type BloodGroup = 'O+' | 'O-' | 'A+' | 'A-' | 'B+' | 'B-' | 'AB+' | 'AB-';

export type ActorRole =
  | 'patient'
  | 'accueil'
  | 'infirmier'
  | 'medecin'
  | 'laborantin'
  | 'pharmacien'
  | 'admin_etablissement'
  | 'admin_national';

export interface AllergyItem {
  substance: string;
  codeCim10: string;
  severite: 'Critique' | 'Modérée';
}

export interface PathologyItem {
  libelle: string;
  codeCim10: string;
}

export interface ActiveTreatment {
  medicament: string;
  posologie: string;
  statut?: 'En cours' | 'Passé';
}

export interface EmergencyContact {
  nom: string;
  tel: string;
  lien: string;
}

export interface CoverageInfo {
  type: 'ARCH' | 'Mutuelle' | 'CNSS' | 'Aucune';
  numero: string;
  statut: 'Actif' | 'Vérification requise';
}

export interface VaccinationItem {
  vaccin: string;
  date: string;
  lot?: string;
}

export interface PatientRecord {
  imu: string;
  npi?: string;
  nom: string;
  prenom: string;
  dateNaissance: string;
  sexe: 'F' | 'M';
  adresse: string;
  telephone: string;
  groupeSanguin: BloodGroup;
  photoUrl: string;
  photoHash: string;
  allergies: AllergyItem[];
  pathologies: PathologyItem[];
  vaccinations: VaccinationItem[];
  traitementsActifs: ActiveTreatment[];
  contactsUrgence: EmergencyContact[];
  couverture: CoverageInfo;
  antecedentsComplets: string[];
  hospitalisations: string[];
  chirurgies: string[];
  compteActive: boolean;
  email?: string;
  derniereMaj: string;
}

export interface StaffAccount {
  id: string;
  identifiant: string;
  nomComplet: string;
  role: ActorRole;
  etablissement: string;
  service: string;
  numeroOrdre?: string;
  email?: string;
  compteActive: boolean;
  actif: boolean;
}

export interface UserAuthorization {
  email: string;
  role: ActorRole;
  identifiant: string;
  nomComplet: string;
  etablissement: string;
  actif: boolean;
  grantedByUid?: string;
}

export interface AccessGrantRecord {
  id: string;
  patientImu: string;
  doctorUid: string;
  doctorEmail: string;
  mode: 'OTP' | 'BRIS_DE_GLACE';
  motif: string;
  expiresAtMs: number;
}

export interface QrPayload {
  ver: '2.0' | '1.0';
  typ: 'DMU-BENIN-URGENCE';
  iss: string;
  iat: number;
  exp: number;
  sub: string;
  patient: {
    nom: string;
    prenom: string;
    date_naissance: string;
    sexe: 'F' | 'M';
    groupe_sanguin: BloodGroup;
    photo_ref?: string;
  };
  alertes: {
    allergies: string[];
    pathologies?: string[];
    traitements_actifs?: string[];
  };
  contacts_urgence: EmergencyContact[];
  couverture?: {
    type: string;
    numero: string;
  };
}

export interface SignedQrArtifact {
  payload: QrPayload;
  jws: string;
  qrString: string;
  byteSize: number;
  compressedBytes: number;
  kid: string;
}

export interface VitalsEntry {
  id: string;
  episodeId: string;
  patientImu: string;
  infirmierNom: string;
  recordedAt: string;
  saisieDureeSec: number;
  taSystolique: number;
  taDiastolique: number;
  temperature: number;
  pouls: number;
  spo2: number;
  glycemie: number;
  poids?: number;
  taille?: number;
  motif: string;
  alertesCritiques: string[];
}

export interface PrescriptionItem {
  medicament: string;
  posologie: string;
  duree: string;
}

export interface PharmacyDispensation {
  delivre: boolean;
  pharmacienNom?: string;
  delivreAt?: string;
  officine?: string;
  note?: string;
}

export interface LabExamResult {
  id: string;
  episodeId: string;
  patientImu: string;
  examen: string;
  categorie: 'Biologie' | 'Imagerie' | 'Analyse diverse';
  statut: 'Demandé' | 'Résultat disponible';
  demandePar: string;
  demandeAt: string;
  resultat?: string;
  conclusion?: string;
  laborantinNom?: string;
  resultatAt?: string;
}

export interface ConsultationEntry {
  id: string;
  episodeId: string;
  patientImu: string;
  medecinNom: string;
  recordedAt: string;
  modeAcces: 'OTP' | 'BRIS_DE_GLACE';
  motifBrisDeGlace?: string;
  diagnostic: string;
  codeCim10: string;
  observations: string;
  ordonnance: PrescriptionItem[];
  examensDemandes: string[];
  ficheTransfert?: string;
  delivrancePharmacie?: PharmacyDispensation;
}

export type EpisodePriority = 'URGENCE_VITALE' | 'CIRCUIT_STANDARD';
export type EpisodeStatus =
  | 'TRIAGE'
  | 'ATTENTE_CONSTANTES'
  | 'ATTENTE_MEDECIN'
  | 'EN_CONSULTATION'
  | 'CLOTURE';

export interface CareEpisode {
  id: string;
  patientImu: string;
  etablissement: string;
  arriveeAt: string;
  priorite: EpisodePriority;
  statut: EpisodeStatus;
  motifArrivee: string;
  couvertureVerifiee: boolean;
  triPar: string;
  vitals?: VitalsEntry;
  consultation?: ConsultationEntry;
}

export interface AppointmentRecord {
  id: string;
  patientImu: string;
  etablissement: string;
  service: string;
  medecinNom: string;
  dateHeure: string;
  motif: string;
  statut: 'Planifié' | 'Confirmé' | 'Honoré' | 'Annulé';
  creePar: string;
}

export interface OtpConsent {
  patientImu: string;
  code: string;
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
  used: boolean;
}

export interface AuditEventRecord {
  id: string;
  patientImu: string;
  timestamp: string;
  acteurNom: string;
  acteurRole: string;
  etablissement: string;
  mode:
    | 'QR_OFFLINE'
    | 'OTP'
    | 'BRIS_DE_GLACE'
    | 'MISE_A_JOUR_QR'
    | 'REVOCATION_OTP'
    | 'RESULTAT_LABO'
    | 'DELIVRANCE_PHARMACIE'
    | 'CREATION_PATIENT'
    | 'ADMINISTRATION';
  motif: string;
  prevHash: string;
  hash: string;
}

export interface OfflineSyncItem {
  id: string;
  type:
    | 'TRIAGE_EPISODE'
    | 'VITALS'
    | 'CONSULTATION'
    | 'AUDIT'
    | 'PATIENT_UPDATE'
    | 'PATIENT_CREATE'
    | 'LAB_RESULT'
    | 'PHARMACY_DISPENSE'
    | 'APPOINTMENT_CREATE'
    | 'STAFF_UPSERT';
  payload: unknown;
  createdAt: string;
  etablissement: string;
  status: 'PENDING' | 'SYNCED';
}

export type ActiveStation =
  | 'patient'
  | 'triage'
  | 'nurse'
  | 'doctor'
  | 'lab'
  | 'pharmacy'
  | 'admin'
  | 'verify';
