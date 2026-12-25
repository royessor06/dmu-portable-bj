import {useEffect, useMemo, useState} from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  CheckCircle2,
  FileText,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Lock,
  Pill,
  Plus,
  Search,
  ShieldAlert,
  Stethoscope,
  Trash2,
  Unlock,
} from 'lucide-react';
import type {
  AppointmentRecord,
  CareEpisode,
  ConsultationEntry,
  LabExamResult,
  PatientRecord,
  PrescriptionItem,
} from '../types/dmu';

type DoctorTab =
  | 'dashboard'
  | 'search'
  | 'consultations'
  | 'ordonnances'
  | 'analyses'
  | 'rdv'
  | 'stats';

interface DoctorWorkspaceProps {
  episodes: CareEpisode[];
  patients: PatientRecord[];
  labResults: LabExamResult[];
  appointments: AppointmentRecord[];
  selectedEpisodeId: string | null;
  onSelectEpisode: (episodeId: string) => void;
  establishment: string;
  doctorName: string;
  isOffline: boolean;
  onVerifyOtp: (patientImu: string, code: string) => Promise<{valid: boolean; error?: string}>;
  onLogBreakGlass: (patientImu: string, doctorName: string, reason: string) => Promise<void>;
  onSaveConsultation: (
    consultation: ConsultationEntry,
    updatedPatient: PatientRecord,
  ) => Promise<void>;
}

const DIAGNOSTIC_PRESETS = [
  {label: 'Crise vaso-occlusive drépanocytaire', code: 'D57.0'},
  {label: 'Accès palustre simple à P. falciparum', code: 'B50.9'},
  {label: 'Poussée hypertensive', code: 'I10'},
  {label: 'Hypoglycémie sévère', code: 'E16.2'},
  {label: 'Exacerbation aiguë d’asthme', code: 'J45.9'},
];

const LAB_EXAM_OPTIONS = [
  'NFS + Réticulocytes',
  'Goutte épaisse / TDR Paludisme',
  'Ionogramme + Créatininémie',
  'ECG 12 dérivations',
  'Radiographie thoracique',
  'Glycémie veineuse + HbA1c',
];

export function DoctorWorkspace({
  episodes,
  patients,
  labResults,
  appointments,
  selectedEpisodeId,
  onSelectEpisode,
  establishment,
  doctorName,
  isOffline,
  onVerifyOtp,
  onLogBreakGlass,
  onSaveConsultation,
}: DoctorWorkspaceProps) {
  const [tab, setTab] = useState<DoctorTab>('consultations');
  const [searchQuery, setSearchQuery] = useState('');

  const orderedEpisodes = useMemo(
    () =>
      episodes.slice().sort((a, b) => {
        if (a.statut === 'CLOTURE' && b.statut !== 'CLOTURE') return 1;
        if (a.statut !== 'CLOTURE' && b.statut === 'CLOTURE') return -1;
        return new Date(b.arriveeAt).getTime() - new Date(a.arriveeAt).getTime();
      }),
    [episodes],
  );

  const selectedEpisode =
    orderedEpisodes.find((e) => e.id === selectedEpisodeId) || orderedEpisodes[0] || null;
  const patient = selectedEpisode
    ? patients.find((p) => p.imu === selectedEpisode.patientImu) || null
    : null;

  const [medecinNom, setMedecinNom] = useState(doctorName || 'Dr. Rodrigue Zinsou');
  const [unlockedMode, setUnlockedMode] = useState<'LOCKED' | 'OTP' | 'BRIS_DE_GLACE'>('LOCKED');
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [showBreakGlassModal, setShowBreakGlassModal] = useState(false);
  const [breakGlassReason, setBreakGlassReason] = useState('');

  // Consultation form
  const [diagnostic, setDiagnostic] = useState('');
  const [codeCim10, setCodeCim10] = useState('');
  const [observations, setObservations] = useState('');
  const [ordonnance, setOrdonnance] = useState<PrescriptionItem[]>([]);
  const [newMed, setNewMed] = useState('');
  const [newPoso, setNewPoso] = useState('');
  const [newDuree, setNewDuree] = useState('5 jours');
  const [examens, setExamens] = useState<string[]>([]);
  const [ficheTransfert, setFicheTransfert] = useState('');
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const isValidatedConsultation = Boolean(selectedEpisode?.consultation);

  useEffect(() => {
    setUnlockedMode('LOCKED');
    setOtpCode('');
    setOtpError(null);
    setShowBreakGlassModal(false);
    setBreakGlassReason('');
    setSavedMessage(null);
    if (selectedEpisode?.consultation) {
      setDiagnostic(selectedEpisode.consultation.diagnostic);
      setCodeCim10(selectedEpisode.consultation.codeCim10);
      setObservations(selectedEpisode.consultation.observations || '');
      setOrdonnance(selectedEpisode.consultation.ordonnance);
      setExamens(selectedEpisode.consultation.examensDemandes);
      setFicheTransfert(selectedEpisode.consultation.ficheTransfert || '');
    } else {
      setDiagnostic('');
      setCodeCim10('');
      setObservations('');
      setOrdonnance([]);
      setExamens([]);
      setFicheTransfert('');
    }
  }, [selectedEpisode?.id]);

  const allergyConflict = useMemo(() => {
    if (!patient) return null;
    const medText = `${newMed} ${ordonnance.map((o) => o.medicament).join(' ')}`.toLowerCase();
    for (const al of patient.allergies) {
      const sub = al.substance.toLowerCase();
      if (sub.includes('pénicilline') || sub.includes('penicilline')) {
        if (
          medText.includes('amoxicilline') ||
          medText.includes('pénicilline') ||
          medText.includes('augmentin') ||
          medText.includes('ampicilline')
        ) {
          return `Contre-indication majeure : patient allergique à la ${al.substance}.`;
        }
      }
      if (sub.includes('ains') || sub.includes('ibuprofène')) {
        if (
          medText.includes('ibuprofène') ||
          medText.includes('diclofénac') ||
          medText.includes('kétoprofène')
        ) {
          return `Contre-indication : allergie documentée aux ${al.substance}.`;
        }
      }
      if (medText.includes(sub)) {
        return `Allergie détectée : ${al.substance}.`;
      }
    }
    return null;
  }, [patient, newMed, ordonnance]);

  async function handleOtpSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!patient) return;
    setOtpError(null);
    const res = await onVerifyOtp(patient.imu, otpCode);
    if (res.valid) {
      setUnlockedMode('OTP');
    } else {
      setOtpError(res.error || 'Code d’autorisation invalide.');
    }
  }

  async function handleBreakGlassConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!patient || breakGlassReason.trim().length < 8) return;
    await onLogBreakGlass(patient.imu, medecinNom, breakGlassReason.trim());
    setUnlockedMode('BRIS_DE_GLACE');
    setShowBreakGlassModal(false);
  }

  async function handleSaveConsultationSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEpisode || !patient || isValidatedConsultation || unlockedMode === 'LOCKED') return;

    const entry: ConsultationEntry = {
      id: `CONS-${Date.now().toString().slice(-6)}`,
      episodeId: selectedEpisode.id,
      patientImu: patient.imu,
      medecinNom,
      recordedAt: new Date().toISOString(),
      modeAcces: unlockedMode === 'BRIS_DE_GLACE' ? 'BRIS_DE_GLACE' : 'OTP',
      motifBrisDeGlace: unlockedMode === 'BRIS_DE_GLACE' ? breakGlassReason.trim() : undefined,
      diagnostic: diagnostic.trim(),
      codeCim10: codeCim10.trim() || 'R69',
      observations: observations.trim(),
      ordonnance,
      examensDemandes: examens,
      ficheTransfert: ficheTransfert.trim() || undefined,
    };

    const dateLabel = new Date().toISOString().slice(0, 10);
    const summaryLine = `${dateLabel} (${establishment}) : ${entry.diagnostic} — ${medecinNom}`;

    const mergedTreatments = [...patient.traitementsActifs];
    for (const item of ordonnance) {
      if (
        !mergedTreatments.some(
          (t) => t.medicament.toLowerCase() === item.medicament.toLowerCase(),
        )
      ) {
        mergedTreatments.push({
          medicament: item.medicament,
          posologie: `${item.posologie} (${item.duree})`,
          statut: 'En cours',
        });
      }
    }

    const updatedPatient: PatientRecord = {
      ...patient,
      traitementsActifs: mergedTreatments,
      antecedentsComplets: [summaryLine, ...patient.antecedentsComplets],
      derniereMaj: new Date().toISOString(),
    };

    await onSaveConsultation(entry, updatedPatient);
    setSavedMessage(
      `Consultation validée, ordonnance enregistrée et carte d’urgence du patient mise à jour${
        isOffline ? ' (synchronisation différée)' : ''
      }.`,
    );
  }

  const waitingCount = episodes.filter((e) => e.statut !== 'CLOTURE').length;
  const closedConsultations = episodes.filter((e) => Boolean(e.consultation));
  const urgentCount = episodes.filter((e) => e.priorite === 'URGENCE_VITALE').length;

  const filteredPatients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return patients;
    return patients.filter(
      (p) =>
        p.imu.toLowerCase().includes(q) ||
        `${p.prenom} ${p.nom}`.toLowerCase().includes(q) ||
        (p.npi && p.npi.includes(q)) ||
        p.telephone.includes(q),
    );
  }, [patients, searchQuery]);

  const navTabs: Array<{id: DoctorTab; label: string; icon: typeof Stethoscope}> = [
    {id: 'dashboard', label: 'Tableau de bord', icon: LayoutDashboard},
    {id: 'search', label: 'Rechercher patient', icon: Search},
    {id: 'consultations', label: 'Consultations', icon: Stethoscope},
    {id: 'ordonnances', label: 'Ordonnances', icon: Pill},
    {id: 'analyses', label: 'Analyses', icon: FlaskConical},
    {id: 'rdv', label: 'Rendez-vous', icon: Calendar},
    {id: 'stats', label: 'Statistiques', icon: BarChart3},
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Espace Médecin — {medecinNom}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Consultations médicales, prescriptions sécurisées et accès au dossier patient sous consentement ou urgence vitale.
          </p>
        </div>
      </div>

      {/* Sub-navigation bar */}
      <div className="flex flex-wrap gap-1.5 rounded-xl bg-slate-100 p-1">
        {navTabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                active
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'dashboard' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <span className="text-xs text-slate-500">Patients en attente</span>
              <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                {waitingCount}
              </div>
            </div>
            <div className="rounded-xl border border-red-200 bg-red-50/70 p-5">
              <span className="text-xs text-red-900">Urgences vitales</span>
              <div className="mt-1 font-mono text-2xl font-bold text-red-700 tabular-nums">
                {urgentCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <span className="text-xs text-slate-500">Consultations validées</span>
              <div className="mt-1 font-mono text-2xl font-bold text-teal-700 tabular-nums">
                {closedConsultations.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <span className="text-xs text-slate-500">Résultats labo disponibles</span>
              <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                {labResults.filter((l) => l.statut === 'Résultat disponible').length}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">
              File active des patients à consulter
            </h2>
            <div className="divide-y divide-slate-100">
              {orderedEpisodes.map((ep) => {
                const pat = patients.find((p) => p.imu === ep.patientImu);
                return (
                  <div
                    key={ep.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-4"
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {pat ? `${pat.nom} ${pat.prenom}` : ep.patientImu}{' '}
                        <span className="font-mono text-xs text-red-700">
                          ({pat?.groupeSanguin})
                        </span>
                      </p>
                      <p className="text-xs text-slate-600">{ep.motifArrivee}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectEpisode(ep.id);
                        setTab('consultations');
                      }}
                      className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                    >
                      {ep.consultation ? 'Consulter la fiche' : 'Prendre en charge'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {tab === 'search' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex flex-wrap gap-3">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Rechercher par nom, prénom, numéro DMU, NPI ou téléphone..."
              className="flex-1 min-w-[240px] rounded-lg border border-slate-200 px-3.5 py-2 text-sm focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div className="divide-y divide-slate-100">
            {filteredPatients.map((pat) => {
              const latestEp = orderedEpisodes.find((e) => e.patientImu === pat.imu);
              return (
                <div
                  key={pat.imu}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-4"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {pat.prenom} {pat.nom}{' '}
                      <span className="font-mono text-xs text-red-700">
                        ({pat.groupeSanguin})
                      </span>
                    </p>
                    <p className="text-xs text-slate-500 font-mono">
                      {pat.imu} · Né(e) le {pat.dateNaissance} · {pat.telephone}
                    </p>
                  </div>
                  {latestEp ? (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectEpisode(latestEp.id);
                        setTab('consultations');
                      }}
                      className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Ouvrir le dossier
                    </button>
                  ) : (
                    <span className="text-xs text-slate-400">Pas de passage récent</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'consultations' && (
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
          {/* Left: Episodes list */}
          <div className="xl:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Dossiers du service ({orderedEpisodes.length})
            </h2>
            <div className="space-y-2">
              {orderedEpisodes.map((ep) => {
                const p = patients.find((pat) => pat.imu === ep.patientImu);
                const active = selectedEpisode?.id === ep.id;
                return (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => onSelectEpisode(ep.id)}
                    className={`w-full rounded-lg border p-3.5 text-left transition-colors ${
                      active
                        ? 'border-teal-700 bg-teal-50/60'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {p ? `${p.nom} ${p.prenom}` : ep.patientImu}
                      </span>
                      <span className="font-mono text-xs font-bold text-red-700">
                        {p?.groupeSanguin || '—'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 line-clamp-1">{ep.motifArrivee}</p>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                      <span>{ep.consultation ? 'Consultation validée' : 'À consulter'}</span>
                      <span className="font-mono">
                        {ep.vitals
                          ? `TA ${ep.vitals.taSystolique}/${ep.vitals.taDiastolique}`
                          : 'Sans constantes'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Clinical Header + OTP/Break-Glass + Consultation */}
          <div className="xl:col-span-8 space-y-6">
            {selectedEpisode && patient ? (
              <>
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                    <div>
                      <div className="text-xs font-mono text-slate-500 tabular-nums">
                        {patient.imu} · {selectedEpisode.etablissement}
                      </div>
                      <h2 className="mt-1 text-xl font-bold text-slate-900">
                        {patient.nom} {patient.prenom}{' '}
                        <span className="font-mono text-red-700">({patient.groupeSanguin})</span>
                      </h2>
                      <p className="mt-1 text-xs text-slate-700">
                        Allergies :{' '}
                        <strong className="text-red-700">
                          {patient.allergies.length > 0
                            ? patient.allergies.map((a) => a.substance).join(', ')
                            : 'Aucune'}
                        </strong>
                        {unlockedMode !== 'LOCKED' && (
                          <>
                            {' '}
                            · Pathologies :{' '}
                            <strong>
                              {patient.pathologies.map((p) => p.libelle).join(', ') || 'Aucune'}
                            </strong>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="text-right">
                      <label className="block text-[11px] text-slate-500">
                        Médecin consultant
                      </label>
                      <input
                        type="text"
                        readOnly
                        value={medecinNom}
                        className="mt-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  {selectedEpisode.vitals ? (
                    <div>
                      <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
                        <span>
                          Constantes prises par {selectedEpisode.vitals.infirmierNom}
                        </span>
                        <span className="font-mono tabular-nums">
                          {new Date(selectedEpisode.vitals.recordedAt).toLocaleTimeString(
                            'fr-FR',
                            {hour: '2-digit', minute: '2-digit'},
                          )}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                        {[
                          {
                            label: 'TA',
                            val: `${selectedEpisode.vitals.taSystolique}/${selectedEpisode.vitals.taDiastolique}`,
                            unit: 'mmHg',
                            crit:
                              selectedEpisode.vitals.taSystolique > 180 ||
                              selectedEpisode.vitals.taDiastolique > 110,
                          },
                          {
                            label: 'SpO₂',
                            val: `${selectedEpisode.vitals.spo2}`,
                            unit: '%',
                            crit: selectedEpisode.vitals.spo2 < 90,
                          },
                          {
                            label: 'Pouls',
                            val: `${selectedEpisode.vitals.pouls}`,
                            unit: 'bpm',
                            crit:
                              selectedEpisode.vitals.pouls > 130 ||
                              selectedEpisode.vitals.pouls < 45,
                          },
                          {
                            label: 'Temp.',
                            val: selectedEpisode.vitals.temperature.toFixed(1),
                            unit: '°C',
                            crit: selectedEpisode.vitals.temperature >= 39.5,
                          },
                          {
                            label: 'Glycémie',
                            val: selectedEpisode.vitals.glycemie.toFixed(2),
                            unit: 'g/L',
                            crit:
                              selectedEpisode.vitals.glycemie > 3.0 ||
                              selectedEpisode.vitals.glycemie < 0.5,
                          },
                          {
                            label: 'Poids',
                            val: selectedEpisode.vitals.poids
                              ? `${selectedEpisode.vitals.poids}`
                              : '—',
                            unit: 'kg',
                            crit: false,
                          },
                        ].map((m) => (
                          <div
                            key={m.label}
                            className={`rounded-lg border p-2.5 ${
                              m.crit
                                ? 'border-red-300 bg-red-50 text-red-900'
                                : 'border-slate-200 bg-slate-50 text-slate-900'
                            }`}
                          >
                            <span className="block text-[11px] opacity-75">{m.label}</span>
                            <span className="font-mono text-base font-bold tabular-nums">
                              {m.val}
                            </span>{' '}
                            <span className="text-[10px] opacity-75">{m.unit}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                      Constantes infirmières non encore saisies pour cet épisode.
                    </p>
                  )}
                </div>

                {/* OTP / Break-Glass Gate */}
                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  {unlockedMode === 'LOCKED' ? (
                    <div className="space-y-4">
                      <div className="flex items-start gap-3">
                        <Lock className="h-5 w-5 text-slate-700 mt-0.5 shrink-0" />
                        <div>
                          <h3 className="text-base font-semibold text-slate-900">
                            Historique médical complet protégé
                          </h3>
                          <p className="text-xs text-slate-600 mt-0.5">
                            Demandez le code temporaire à 6 chiffres au patient, ou déclenchez un accès d’urgence (bris de glace) si le patient est inconscient.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 pt-2">
                        <form
                          onSubmit={handleOtpSubmit}
                          className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3"
                        >
                          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                            <KeyRound className="h-3.5 w-3.5 text-teal-700" />
                            Code d’autorisation du patient
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              maxLength={6}
                              value={otpCode}
                              onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                              placeholder="Code à 6 chiffres"
                              className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono text-sm tracking-widest tabular-nums focus:border-teal-600 focus:outline-none"
                            />
                            <button
                              type="submit"
                              className="rounded-md bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                            >
                              Déverrouiller
                            </button>
                          </div>
                          {otpError && <p className="text-xs text-red-700">{otpError}</p>}
                        </form>

                        <div className="rounded-lg border border-red-200 bg-red-50/70 p-4 flex flex-col justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-red-900">
                              <ShieldAlert className="h-3.5 w-3.5 text-red-700" />
                              Urgence — Patient inconscient
                            </div>
                            <p className="mt-1 text-xs text-red-800">
                              Justification médicale obligatoire. L’accès est tracé et visible par le patient.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowBreakGlassModal(true)}
                            className="w-full rounded-md border border-red-300 bg-red-700 px-3 py-2 text-xs font-semibold text-white hover:bg-red-800 transition-colors"
                          >
                            Activer le bris de glace
                          </button>
                        </div>
                      </div>

                      {showBreakGlassModal && (
                        <form
                          onSubmit={handleBreakGlassConfirm}
                          className="rounded-lg border border-red-300 bg-red-50 p-4 space-y-3"
                        >
                          <label className="block text-xs font-semibold text-red-900">
                            Justification clinique obligatoire (min. 8 caractères)
                          </label>
                          <input
                            type="text"
                            required
                            minLength={8}
                            value={breakGlassReason}
                            onChange={(e) => setBreakGlassReason(e.target.value)}
                            placeholder="Ex : Patient inconscient à l’arrivée, urgence vitale."
                            className="w-full rounded-md border border-red-200 bg-white px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setShowBreakGlassModal(false)}
                              className="rounded-md px-3 py-1.5 text-xs text-slate-700 hover:bg-white"
                            >
                              Annuler
                            </button>
                            <button
                              type="submit"
                              className="rounded-md bg-red-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
                            >
                              Confirmer l’accès d’urgence
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                          <Unlock className="h-4 w-4 text-teal-700" />
                          Historique complet déverrouillé (
                          {unlockedMode === 'OTP' ? 'Accord patient' : 'Accès d’urgence tracé'})
                        </span>
                        {unlockedMode === 'BRIS_DE_GLACE' && (
                          <span className="text-xs font-medium text-red-700">
                            Motif : {breakGlassReason}
                          </span>
                        )}
                      </div>
                      <ul className="space-y-2 text-xs text-slate-700">
                        {patient.antecedentsComplets.map((line, i) => (
                          <li
                            key={i}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                          >
                            {line}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* Consultation & Prescription Form */}
                <form
                  onSubmit={handleSaveConsultationSubmit}
                  className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                      <Stethoscope className="h-4 w-4 text-teal-700" />
                      Consultation, Diagnostic &amp; Ordonnance
                    </h3>
                    {isValidatedConsultation && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700">
                        <Lock className="h-3.5 w-3.5" />
                        Consultation validée (non supprimable)
                      </span>
                    )}
                  </div>

                  {!isValidatedConsultation && (
                    <div>
                      <span className="block text-xs font-medium text-slate-600 mb-1.5">
                        Diagnostics fréquents
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {DIAGNOSTIC_PRESETS.map((preset) => (
                          <button
                            key={preset.code}
                            type="button"
                            onClick={() => {
                              setDiagnostic(preset.label);
                              setCodeCim10(preset.code);
                            }}
                            className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:border-teal-600 hover:bg-teal-50"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Diagnostic médical
                      </label>
                      <input
                        type="text"
                        required
                        disabled={isValidatedConsultation}
                        value={diagnostic}
                        onChange={(e) => setDiagnostic(e.target.value)}
                        placeholder="Ex : Crise vaso-occlusive drépanocytaire"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Code CIM-10
                      </label>
                      <input
                        type="text"
                        disabled={isValidatedConsultation}
                        value={codeCim10}
                        onChange={(e) => setCodeCim10(e.target.value)}
                        placeholder="D57.0"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm disabled:bg-slate-50 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Observations cliniques
                    </label>
                    <textarea
                      rows={2}
                      disabled={isValidatedConsultation}
                      value={observations}
                      onChange={(e) => setObservations(e.target.value)}
                      placeholder="Examen clinique, conduite à tenir, surveillance..."
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50 focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  {allergyConflict && (
                    <div className="flex items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-900">
                      <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
                      {allergyConflict}
                    </div>
                  )}

                  {/* Ordonnance */}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Ordonnance (transmise à la pharmacie et au dossier du patient)
                    </label>
                    {ordonnance.length > 0 && (
                      <div className="space-y-1.5 mb-2.5">
                        {ordonnance.map((o, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                          >
                            <span>
                              <strong>{o.medicament}</strong> — {o.posologie} ({o.duree})
                            </span>
                            {!isValidatedConsultation && (
                              <button
                                type="button"
                                onClick={() =>
                                  setOrdonnance(ordonnance.filter((_, i) => i !== idx))
                                }
                                className="text-slate-400 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {!isValidatedConsultation && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <input
                          type="text"
                          value={newMed}
                          onChange={(e) => setNewMed(e.target.value)}
                          placeholder="Médicament"
                          className="sm:col-span-5 rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={newPoso}
                          onChange={(e) => setNewPoso(e.target.value)}
                          placeholder="Posologie"
                          className="sm:col-span-4 rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={newDuree}
                          onChange={(e) => setNewDuree(e.target.value)}
                          placeholder="Durée"
                          className="sm:col-span-2 rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (!newMed.trim()) return;
                            setOrdonnance([
                              ...ordonnance,
                              {
                                medicament: newMed.trim(),
                                posologie: newPoso.trim() || 'Selon prescription',
                                duree: newDuree.trim() || '5 jours',
                              },
                            ]);
                            setNewMed('');
                            setNewPoso('');
                          }}
                          className="sm:col-span-1 inline-flex items-center justify-center rounded-lg bg-slate-900 px-3 py-2 text-white hover:bg-slate-800"
                          aria-label="Ajouter médicament"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Examens & Transfert */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Examens demandés au laboratoire
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {LAB_EXAM_OPTIONS.map((ex) => {
                          const checked = examens.includes(ex);
                          return (
                            <button
                              key={ex}
                              type="button"
                              disabled={isValidatedConsultation}
                              onClick={() =>
                                setExamens(
                                  checked ? examens.filter((x) => x !== ex) : [...examens, ex],
                                )
                              }
                              className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                                checked
                                  ? 'border-teal-700 bg-teal-700 text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {ex}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 mb-1.5">
                        <FileText className="h-3.5 w-3.5 text-slate-500" />
                        Note de transfert inter-établissements (optionnel)
                      </label>
                      <textarea
                        rows={3}
                        disabled={isValidatedConsultation}
                        value={ficheTransfert}
                        onChange={(e) => setFicheTransfert(e.target.value)}
                        placeholder="Ex : Orientation vers le service spécialisé..."
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs disabled:bg-slate-50 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  {!isValidatedConsultation && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                      <span className="text-xs text-slate-500">
                        {unlockedMode === 'LOCKED'
                          ? 'Déverrouillez d’abord le dossier via OTP patient ou bris de glace justifié.'
                          : 'Une consultation validée devient permanente et met à jour la carte du patient.'}
                      </span>
                      <button
                        type="submit"
                        disabled={unlockedMode === 'LOCKED'}
                        className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Valider la consultation
                      </button>
                    </div>
                  )}

                  {savedMessage && (
                    <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs font-medium text-teal-900">
                      <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" />
                      {savedMessage}
                    </div>
                  )}
                </form>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
                Sélectionnez un patient dans la liste à gauche.
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'ordonnances' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Ordonnances émises ({closedConsultations.length})
          </h2>
          <div className="space-y-3">
            {closedConsultations.map((ep) => {
              const pat = patients.find((p) => p.imu === ep.patientImu);
              const c = ep.consultation!;
              return (
                <div key={ep.id} className="rounded-lg border border-slate-200 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {pat ? `${pat.prenom} ${pat.nom}` : ep.patientImu} — {c.diagnostic}
                    </span>
                    <span
                      className={
                        c.delivrancePharmacie?.delivre
                          ? 'font-semibold text-teal-700'
                          : 'text-amber-700'
                      }
                    >
                      {c.delivrancePharmacie?.delivre ? 'Délivrée' : 'Non délivrée'}
                    </span>
                  </div>
                  <ul className="space-y-1 text-slate-700">
                    {c.ordonnance.map((o, idx) => (
                      <li key={idx}>
                        <strong>{o.medicament}</strong> — {o.posologie} ({o.duree})
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'analyses' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Demandes et résultats d’analyses ({labResults.length})
          </h2>
          <div className="divide-y divide-slate-100">
            {labResults.map((lab) => {
              const pat = patients.find((p) => p.imu === lab.patientImu);
              return (
                <div key={lab.id} className="py-3.5 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {lab.examen} — {pat ? `${pat.prenom} ${pat.nom}` : lab.patientImu}
                    </span>
                    <span
                      className={
                        lab.statut === 'Résultat disponible'
                          ? 'font-semibold text-teal-700'
                          : 'text-amber-700'
                      }
                    >
                      {lab.statut}
                    </span>
                  </div>
                  {lab.resultat && <p className="text-slate-800 font-medium">{lab.resultat}</p>}
                  {lab.conclusion && <p className="text-slate-600">{lab.conclusion}</p>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'rdv' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Rendez-vous du service ({appointments.length})
          </h2>
          <div className="divide-y divide-slate-100">
            {appointments.map((rdv) => {
              const pat = patients.find((p) => p.imu === rdv.patientImu);
              return (
                <div key={rdv.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {pat ? `${pat.prenom} ${pat.nom}` : rdv.patientImu}
                    </p>
                    <p className="text-slate-600">
                      {rdv.service} · {rdv.motif}
                    </p>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <p className="font-semibold text-slate-900">
                      {new Date(rdv.dateHeure).toLocaleString('fr-FR', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>
                    <span className="text-teal-700">{rdv.statut}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'stats' && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Activité clinique</h2>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-2 border-b border-slate-100">
                <span className="text-slate-600">Total passages suivis</span>
                <span className="font-mono font-bold text-slate-900">{episodes.length}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-slate-100">
                <span className="text-slate-600">Urgences vitales traitées</span>
                <span className="font-mono font-bold text-red-700">{urgentCount}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-slate-100">
                <span className="text-slate-600">Consultations clôturées</span>
                <span className="font-mono font-bold text-teal-700">
                  {closedConsultations.length}
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-slate-600">Examens demandés</span>
                <span className="font-mono font-bold text-slate-900">{labResults.length}</span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Diagnostics récents</h2>
            <ul className="space-y-2 text-xs">
              {closedConsultations.map((ep) => (
                <li
                  key={ep.id}
                  className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2"
                >
                  <span className="font-medium text-slate-900">
                    {ep.consultation?.diagnostic}
                  </span>
                  <span className="font-mono text-slate-500">
                    {ep.consultation?.codeCim10}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
