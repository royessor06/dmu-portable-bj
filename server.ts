import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer as createViteServer} from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'dmu-store.json');

interface StoreState {
  patients: any[];
  staff: any[];
  episodes: any[];
  labResults: any[];
  appointments: any[];
  auditLogs: any[];
  otps: any[];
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
      compteActive: true,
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
      compteActive: true,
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
      compteActive: true,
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
      compteActive: true,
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
      compteActive: true,
      actif: true,
    },
    {
      id: 'STF-004',
      identifiant: 'LAB-CHIC-02',
      nomComplet: 'Céline Houndéton',
      role: 'laborantin',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Laboratoire Central & Biologie',
      compteActive: true,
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
      compteActive: true,
      actif: true,
    },
    {
      id: 'STF-006',
      identifiant: 'ADM-CHIC-01',
      nomComplet: 'Direction CHIC Calavi',
      role: 'admin_etablissement',
      etablissement: 'CHIC d’Abomey-Calavi',
      service: 'Administration Établissement',
      compteActive: true,
      actif: true,
    },
    {
      id: 'STF-007',
      identifiant: 'ADM-NAT-01',
      nomComplet: 'Coordination Nationale DMU',
      role: 'admin_national',
      etablissement: 'Ministère de la Santé (PDSN)',
      service: 'Supervision Nationale',
      compteActive: true,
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
        observations: 'État général conservé, bonne observance du traitement de fond, hydratation renforcée conseillée.',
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
      compteActive: true,
      ...p,
    }));
    return {
      patients: hydratedPatients,
      staff: parsed.staff || defaults.staff,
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

async function startServer() {
  const app = express();
  app.use(express.json({limit: '2mb'}));

  let store = loadStore();

  app.get('/api/health', (_req, res) => {
    res.json({status: 'ok', service: 'DMU Portable Bénin'});
  });

  app.get('/api/state', (_req, res) => {
    store = loadStore();
    res.json(store);
  });

  // Pre-registered user verification & account activation (NO self-registration)
  app.post('/api/auth/check-preregistered', (req, res) => {
    const {identifiant} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    store = loadStore();
    const pat = store.patients.find((p) => p.imu.toUpperCase() === q);
    if (pat) {
      res.json({
        found: true,
        kind: 'patient',
        identifiant: pat.imu,
        nomComplet: `${pat.prenom} ${pat.nom}`,
        compteActive: Boolean(pat.compteActive),
        dateNaissance: pat.dateNaissance,
      });
      return;
    }
    const stf = store.staff.find((s) => s.identifiant.toUpperCase() === q && s.actif);
    if (stf) {
      res.json({
        found: true,
        kind: 'staff',
        identifiant: stf.identifiant,
        nomComplet: stf.nomComplet,
        role: stf.role,
        etablissement: stf.etablissement,
        compteActive: Boolean(stf.compteActive),
      });
      return;
    }
    res.status(404).json({
      found: false,
      error: 'Identifiant introuvable. Votre dossier doit être pré-enregistré par un établissement de santé ou l’administration.',
    });
  });

  app.post('/api/auth/activate', (req, res) => {
    const {identifiant, dateNaissance, motDePasse} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    if (!motDePasse || String(motDePasse).length < 6) {
      res.status(400).json({error: 'Le mot de passe doit contenir au moins 6 caractères.'});
      return;
    }
    store = loadStore();
    const pat = store.patients.find((p) => p.imu.toUpperCase() === q);
    if (pat) {
      if (pat.dateNaissance !== String(dateNaissance || '').trim()) {
        res.status(403).json({error: 'La date de naissance ne correspond pas au dossier pré-enregistré.'});
        return;
      }
      pat.compteActive = true;
      saveStore(store);
      res.json({activated: true, role: 'patient', nomComplet: `${pat.prenom} ${pat.nom}`, identifiant: pat.imu});
      return;
    }
    const stf = store.staff.find((s) => s.identifiant.toUpperCase() === q && s.actif);
    if (stf) {
      stf.compteActive = true;
      saveStore(store);
      res.json({
        activated: true,
        role: stf.role,
        nomComplet: stf.nomComplet,
        identifiant: stf.identifiant,
        etablissement: stf.etablissement,
      });
      return;
    }
    res.status(404).json({error: 'Compte non pré-enregistré.'});
  });

  app.post('/api/sync', (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    store = loadStore();
    const syncedIds: string[] = [];

    for (const item of items) {
      if (!item || !item.id || !item.type) continue;

      if ((item.type === 'PATIENT_UPDATE' || item.type === 'PATIENT_CREATE') && item.payload?.imu) {
        const idx = store.patients.findIndex((p) => p.imu === item.payload.imu);
        if (idx >= 0) {
          store.patients[idx] = {...store.patients[idx], ...item.payload};
        } else {
          store.patients.unshift(item.payload);
        }
      } else if (item.type === 'STAFF_UPSERT' && item.payload?.identifiant) {
        const idx = store.staff.findIndex((s) => s.identifiant === item.payload.identifiant);
        if (idx >= 0) {
          store.staff[idx] = {...store.staff[idx], ...item.payload};
        } else {
          store.staff.unshift(item.payload);
        }
      } else if (item.type === 'TRIAGE_EPISODE' && item.payload?.id) {
        const idx = store.episodes.findIndex((e) => e.id === item.payload.id);
        if (idx >= 0) {
          store.episodes[idx] = {...store.episodes[idx], ...item.payload};
        } else {
          store.episodes.unshift(item.payload);
        }
      } else if (item.type === 'VITALS' && item.payload?.episodeId) {
        const idx = store.episodes.findIndex((e) => e.id === item.payload.episodeId);
        if (idx >= 0) {
          store.episodes[idx].vitals = item.payload;
          if (store.episodes[idx].statut === 'ATTENTE_CONSTANTES' || store.episodes[idx].statut === 'TRIAGE') {
            store.episodes[idx].statut = 'ATTENTE_MEDECIN';
          }
        }
      } else if (item.type === 'CONSULTATION' && item.payload?.episodeId) {
        const idx = store.episodes.findIndex((e) => e.id === item.payload.episodeId);
        if (idx >= 0) {
          store.episodes[idx].consultation = item.payload;
          store.episodes[idx].statut = 'CLOTURE';
        }
        // Create pending lab orders for each requested exam
        const exams = Array.isArray(item.payload.examensDemandes) ? item.payload.examensDemandes : [];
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
              categorie: exam.toLowerCase().includes('radio') || exam.toLowerCase().includes('ecg') ? 'Imagerie' : 'Biologie',
              statut: 'Demandé',
              demandePar: item.payload.medecinNom,
              demandeAt: item.payload.recordedAt,
            });
          }
        }
      } else if (item.type === 'LAB_RESULT' && item.payload?.id) {
        const idx = store.labResults.findIndex((l) => l.id === item.payload.id);
        if (idx >= 0) {
          store.labResults[idx] = {...store.labResults[idx], ...item.payload};
        } else {
          store.labResults.unshift(item.payload);
        }
      } else if (item.type === 'PHARMACY_DISPENSE' && item.payload?.episodeId) {
        const idx = store.episodes.findIndex((e) => e.id === item.payload.episodeId);
        if (idx >= 0 && store.episodes[idx].consultation) {
          store.episodes[idx].consultation.delivrancePharmacie = item.payload.delivrance;
        }
      } else if (item.type === 'APPOINTMENT_CREATE' && item.payload?.id) {
        const idx = store.appointments.findIndex((a) => a.id === item.payload.id);
        if (idx >= 0) {
          store.appointments[idx] = {...store.appointments[idx], ...item.payload};
        } else {
          store.appointments.unshift(item.payload);
        }
      } else if (item.type === 'AUDIT' && item.payload?.id) {
        const exists = store.auditLogs.some((a) => a.id === item.payload.id);
        if (!exists) {
          const prevHash =
            store.auditLogs.length > 0
              ? store.auditLogs[store.auditLogs.length - 1].hash
              : '0000000000000000000000000000000000000000000000000000000000000000';
          const hash = computeAuditHash(item.payload, prevHash);
          store.auditLogs.push({...item.payload, prevHash, hash});
        }
      }

      syncedIds.push(item.id);
    }

    saveStore(store);
    res.json({syncedIds, store});
  });

  app.post('/api/otp/create', (req, res) => {
    const {patientImu} = req.body || {};
    if (!patientImu) {
      res.status(400).json({error: 'Numéro DMU requis'});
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

  app.post('/api/otp/revoke', (req, res) => {
    const {patientImu} = req.body || {};
    store = loadStore();
    store.otps = store.otps.map((o) => (o.patientImu === patientImu ? {...o, revoked: true} : o));
    saveStore(store);
    res.json({ok: true});
  });

  app.post('/api/otp/verify', (req, res) => {
    const {patientImu, code} = req.body || {};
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
      res.status(403).json({valid: false, error: 'Code d’autorisation invalide, expiré ou révoqué par le patient.'});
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
