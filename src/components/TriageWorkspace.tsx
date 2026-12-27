import {useEffect, useRef, useState} from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  CalendarPlus,
  Camera,
  CameraOff,
  CheckCircle2,
  QrCode,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UserPlus,
} from 'lucide-react';
import {
  requestServerSignedQr,
  sha256HexClient,
  verifyQrOffline,
  type OfflineVerificationResult,
} from '../lib/cryptoDmu';
import type {
  AppointmentRecord,
  BloodGroup,
  CareEpisode,
  EpisodePriority,
  PatientRecord,
} from '../types/dmu';

interface TriageWorkspaceProps {
  patients: PatientRecord[];
  appointments: AppointmentRecord[];
  establishment: string;
  actorName: string;
  authToken?: string | null;
  isOffline: boolean;
  onCreateEpisode: (episode: CareEpisode, auditActor: string) => Promise<void>;
  onRegisterPatient: (patient: PatientRecord, isNew: boolean) => Promise<void>;
  onCreateAppointment: (appointment: AppointmentRecord) => Promise<void>;
  onGoToNurse?: (episodeId: string) => void;
}

type AccueilTab = 'triage' | 'enregistrement' | 'rdv';

const BLOOD_GROUPS: BloodGroup[] = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];

export function TriageWorkspace({
  patients,
  appointments,
  establishment,
  actorName,
  authToken,
  isOffline,
  onCreateEpisode,
  onRegisterPatient,
  onCreateAppointment,
  onGoToNurse,
}: TriageWorkspaceProps) {
  const [tab, setTab] = useState<AccueilTab>('triage');
  const [verification, setVerification] = useState<OfflineVerificationResult | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<PatientRecord[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<PatientRecord | null>(null);

  // Camera state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Triage form
  const [priority, setPriority] = useState<EpisodePriority>('URGENCE_VITALE');
  const [motifArrivee, setMotifArrivee] = useState('');
  const [triPar] = useState(actorName || 'Agent d’accueil');
  const [couvertureVerifiee, setCouvertureVerifiee] = useState(true);
  const [dispatchedEpisodeId, setDispatchedEpisodeId] = useState<string | null>(null);

  // New Patient Pre-Registration form
  const [newNom, setNewNom] = useState('');
  const [newPrenom, setNewPrenom] = useState('');
  const [newSexe, setNewSexe] = useState<'F' | 'M'>('F');
  const [newDateNaissance, setNewDateNaissance] = useState('1995-05-12');
  const [newNpi, setNewNpi] = useState('');
  const [newAdresse, setNewAdresse] = useState('');
  const [newTelephone, setNewTelephone] = useState('');
  const [newBloodGroup, setNewBloodGroup] = useState<BloodGroup>('O+');
  const [newContactNom, setNewContactNom] = useState('');
  const [newContactTel, setNewContactTel] = useState('');
  const [newCoverageType, setNewCoverageType] = useState<'ARCH' | 'Mutuelle' | 'CNSS' | 'Aucune'>('ARCH');
  const [newCoverageNum, setNewCoverageNum] = useState('');
  const [createdImuBanner, setCreatedImuBanner] = useState<string | null>(null);

  // Appointment scheduling form
  const [rdvPatientImu, setRdvPatientImu] = useState(patients[0]?.imu || '');
  const [rdvService, setRdvService] = useState('Médecine générale');
  const [rdvMedecin, setRdvMedecin] = useState('Dr. Rodrigue Zinsou');
  const [rdvDate, setRdvDate] = useState(() => {
    const d = new Date(Date.now() + 86400000 * 3);
    return d.toISOString().slice(0, 16);
  });
  const [rdvMotif, setRdvMotif] = useState('');
  const [rdvSaved, setRdvSaved] = useState(false);

  useEffect(() => {
    if (!rdvPatientImu && patients[0]) {
      setRdvPatientImu(patients[0].imu);
    }
  }, [patients, rdvPatientImu]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  async function runOfflineVerify(rawToken: string) {
    const res = await verifyQrOffline(rawToken);
    setVerification(res);
    setDispatchedEpisodeId(null);

    if (res.payload?.sub) {
      const matched = patients.find((p) => p.imu === res.payload?.sub);
      if (matched) {
        setSelectedPatient(matched);
      } else {
        setSelectedPatient({
          imu: res.payload.sub,
          nom: res.payload.patient.nom,
          prenom: res.payload.patient.prenom,
          dateNaissance: res.payload.patient.date_naissance,
          sexe: res.payload.patient.sexe,
          adresse: '',
          telephone: res.payload.contacts_urgence[0]?.tel || '',
          groupeSanguin: res.payload.patient.groupe_sanguin,
          photoUrl: '',
          photoHash: res.payload.patient.photo_ref || '',
          allergies: res.payload.alertes.allergies.map((s) => ({
            substance: s,
            codeCim10: '',
            severite: 'Critique',
          })),
          pathologies: (res.payload.alertes.pathologies || []).map((s) => ({
            libelle: s,
            codeCim10: '',
          })),
          vaccinations: [],
          traitementsActifs: (res.payload.alertes.traitements_actifs || []).map((s) => ({
            medicament: s,
            posologie: 'Actif',
          })),
          contactsUrgence: res.payload.contacts_urgence,
          couverture: {
            type: (res.payload.couverture?.type as 'ARCH' | 'Mutuelle' | 'CNSS' | 'Aucune') || 'Aucune',
            numero: res.payload.couverture?.numero || '',
            statut: res.payload.couverture ? 'Actif' : 'Vérification requise',
          },
          antecedentsComplets: [],
          hospitalisations: [],
          chirurgies: [],
          compteActive: false,
          derniereMaj: new Date().toISOString(),
        });
      }
    }
  }

  async function handleSimulateCardScan(p: PatientRecord) {
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const signed = await requestServerSignedQr(p.imu, headers, isOffline);
    if (!signed) {
      setVerification({
        validSignature: false,
        expired: false,
        reason:
          'Aucune carte signée par le serveur n’est disponible hors ligne pour ce patient. Connectez-vous pour signer le QR code.',
        rawByteSize: 0,
        verifiedOfflineAt: new Date().toISOString(),
      });
      return;
    }
    await runOfflineVerify(signed.qrString);
  }

  function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code?.data) {
          await runOfflineVerify(code.data);
        } else {
          setVerification({
            validSignature: false,
            expired: false,
            reason: 'Aucun QR Code médical détecté dans cette image.',
            rawByteSize: 0,
            verifiedOfflineAt: new Date().toISOString(),
          });
        }
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  async function startCamera() {
    setCameraError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: 'environment'},
      });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => undefined);
        }
      }, 60);
    } catch {
      setCameraError(
        'Caméra indisponible dans ce navigateur. Importez une image de carte ou sélectionnez un patient ci-dessous.',
      );
    }
  }

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  useEffect(() => {
    if (!cameraActive) return;
    let rafId = 0;
    const scanFrame = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = jsQR(imgData.data, imgData.width, imgData.height);
          if (decoded?.data) {
            runOfflineVerify(decoded.data);
            stopCamera();
            return;
          }
        }
      }
      rafId = requestAnimationFrame(scanFrame);
    };
    rafId = requestAnimationFrame(scanFrame);
    return () => cancelAnimationFrame(rafId);
  }, [cameraActive]);

  function handleSearch() {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      setSearchResults([]);
      return;
    }
    const matches = patients.filter(
      (p) =>
        p.imu.toLowerCase().includes(q) ||
        (p.npi && p.npi.toLowerCase().includes(q)) ||
        p.telephone.toLowerCase().includes(q) ||
        `${p.prenom} ${p.nom}`.toLowerCase().includes(q),
    );
    setSearchResults(matches);
  }

  async function handleDispatchToNurse(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPatient) return;
    const episodeId = `EP-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    const newEp: CareEpisode = {
      id: episodeId,
      patientImu: selectedPatient.imu,
      etablissement: establishment,
      arriveeAt: new Date().toISOString(),
      priorite: priority,
      statut: 'ATTENTE_CONSTANTES',
      motifArrivee: motifArrivee.trim() || 'Admission aux urgences',
      couvertureVerifiee,
      triPar,
    };
    await onCreateEpisode(newEp, triPar);
    setDispatchedEpisodeId(episodeId);
    setMotifArrivee('');
  }

  async function handleCreateNewPatient(e: React.FormEvent) {
    e.preventDefault();
    if (!newNom.trim() || !newPrenom.trim()) return;
    const generatedImu = `IMU-BJ-2026-${String(Math.floor(100000 + Math.random() * 899999))}`;
    const photoHash = await sha256HexClient(`${generatedImu}:${newNom}`);
    const newPatient: PatientRecord = {
      imu: generatedImu,
      npi: newNpi.trim() || undefined,
      nom: newNom.trim().toUpperCase(),
      prenom: newPrenom.trim(),
      dateNaissance: newDateNaissance,
      sexe: newSexe,
      adresse: newAdresse.trim() || 'Cotonou',
      telephone: newTelephone.trim(),
      groupeSanguin: newBloodGroup,
      photoUrl: '',
      photoHash,
      allergies: [],
      pathologies: [],
      vaccinations: [],
      traitementsActifs: [],
      contactsUrgence: newContactNom.trim()
        ? [{nom: newContactNom.trim(), tel: newContactTel.trim(), lien: 'Contact urgence'}]
        : [],
      couverture: {
        type: newCoverageType,
        numero: newCoverageNum.trim() || 'En cours',
        statut: 'Actif',
      },
      antecedentsComplets: [],
      hospitalisations: [],
      chirurgies: [],
      compteActive: false,
      derniereMaj: new Date().toISOString(),
    };
    await onRegisterPatient(newPatient, true);
    setCreatedImuBanner(
      `Dossier créé pour ${newPatient.prenom} ${newPatient.nom} — Numéro DMU attribué : ${generatedImu}. Le patient peut maintenant activer son accès.`,
    );
    setNewNom('');
    setNewPrenom('');
    setNewNpi('');
    setNewAdresse('');
    setNewTelephone('');
    setNewContactNom('');
    setNewContactTel('');
    setNewCoverageNum('');
  }

  async function handleCreateRdvSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rdvPatientImu || !rdvMotif.trim()) return;
    const newRdv: AppointmentRecord = {
      id: `RDV-2026-${Math.floor(100 + Math.random() * 899)}`,
      patientImu: rdvPatientImu,
      etablissement: establishment,
      service: rdvService,
      medecinNom: rdvMedecin,
      dateHeure: new Date(rdvDate).toISOString(),
      motif: rdvMotif.trim(),
      statut: 'Confirmé',
      creePar: triPar,
    };
    await onCreateAppointment(newRdv);
    setRdvMotif('');
    setRdvSaved(true);
    window.setTimeout(() => setRdvSaved(false), 3000);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Poste Accueil &amp; Tri des Urgences
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Enregistrement administratif des patients, lecture des cartes d’urgence et programmation de rendez-vous (sans accès aux diagnostics médicaux).
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab('triage')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              tab === 'triage'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Accueil &amp; Orientation QR
          </button>
          <button
            type="button"
            onClick={() => setTab('enregistrement')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              tab === 'enregistrement'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Nouveau patient (Pré-enregistrement)
          </button>
          <button
            type="button"
            onClick={() => setTab('rdv')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              tab === 'rdv'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Rendez-vous ({appointments.length})
          </button>
        </div>
      </div>

      {tab === 'triage' && (
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
          {/* Left: Scanner + Search */}
          <div className="xl:col-span-5 space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-slate-900">
                  Lecture Carte QR d’Urgence
                </h2>
                <div className="flex items-center gap-2">
                  {!cameraActive ? (
                    <button
                      type="button"
                      onClick={startCamera}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Caméra
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 whitespace-nowrap shrink-0"
                    >
                      <CameraOff className="h-3.5 w-3.5" />
                      Arrêter
                    </button>
                  )}

                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0">
                    <Upload className="h-3.5 w-3.5" />
                    Image QR
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {cameraError && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  {cameraError}
                </div>
              )}

              {cameraActive && (
                <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
                  <video ref={videoRef} className="w-full h-52 object-cover" muted playsInline />
                  <canvas ref={canvasRef} className="hidden" />
                </div>
              )}

              <div>
                <span className="block text-xs font-medium text-slate-600 mb-2">
                  Patients enregistrés (simulation lecture carte)
                </span>
                <div className="flex flex-wrap gap-2">
                  {patients.map((p) => (
                    <button
                      key={p.imu}
                      type="button"
                      onClick={() => handleSimulateCardScan(p)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-teal-600 hover:bg-teal-50 transition-colors"
                    >
                      <QrCode className="h-3.5 w-3.5 text-teal-700" />
                      {p.prenom} {p.nom} ({p.groupeSanguin})
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Rechercher un patient (Nom, Numéro DMU, NPI, Tél.)
                </h2>
                <span className="text-xs text-slate-500">
                  {isOffline ? 'Mode hors-ligne' : 'Base synchronisée'}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
                  placeholder="Ex : Aminata, IMU-BJ-2026-004819..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSearch}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Search className="h-3.5 w-3.5" />
                  Rechercher
                </button>
              </div>
              {searchResults.length > 0 && (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {searchResults.map((p) => (
                    <button
                      key={p.imu}
                      type="button"
                      onClick={() => {
                        setSelectedPatient(p);
                        setVerification(null);
                        setDispatchedEpisodeId(null);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 text-left text-xs hover:bg-slate-50"
                    >
                      <div>
                        <span className="font-semibold text-slate-900">
                          {p.nom} {p.prenom}
                        </span>
                        <span className="ml-2 font-mono text-slate-500">{p.imu}</span>
                      </div>
                      <span className="font-mono font-bold text-red-700">{p.groupeSanguin}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Vital Emergency Banner (NO medical diagnostics exposed) + Orientation */}
          <div className="xl:col-span-7 space-y-6">
            {verification && (
              <div
                className={`rounded-xl border p-4 flex items-center gap-3 ${
                  verification.validSignature
                    ? 'border-teal-200 bg-teal-50/80 text-teal-950'
                    : 'border-red-300 bg-red-50 text-red-950'
                }`}
              >
                {verification.validSignature ? (
                  <ShieldCheck className="h-5 w-5 text-teal-700 shrink-0" />
                ) : (
                  <ShieldAlert className="h-5 w-5 text-red-700 shrink-0" />
                )}
                <div>
                  <p className="text-sm font-semibold">
                    {verification.validSignature
                      ? 'Carte d’urgence authentique — lisible hors-ligne'
                      : 'Carte non reconnue ou illisible'}
                  </p>
                </div>
              </div>
            )}

            {selectedPatient ? (
              <>
                <div className="rounded-xl border border-red-200 bg-red-50 p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-red-200 pb-4">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-red-800">
                        <AlertTriangle className="h-4 w-4 text-red-700" />
                        INFORMATIONS VITALES D’ACCUEIL
                      </div>
                      <h2 className="mt-1 text-xl font-bold text-slate-900">
                        {selectedPatient.nom} {selectedPatient.prenom}
                      </h2>
                      <p className="text-xs text-slate-700 font-mono tabular-nums">
                        {selectedPatient.imu} · Né(e) le {selectedPatient.dateNaissance} ·{' '}
                        {selectedPatient.adresse || 'Adresse non renseignée'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-red-700 px-4 py-2 text-center text-white">
                      <span className="block text-[10px] uppercase tracking-wider text-red-100">
                        Groupe sanguin
                      </span>
                      <span className="font-mono text-2xl font-bold tabular-nums">
                        {selectedPatient.groupeSanguin}
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 text-sm">
                    <div>
                      <span className="block text-xs font-semibold text-red-900">
                        Allergies vitales signalées
                      </span>
                      <p className="mt-1 font-semibold text-red-800">
                        {selectedPatient.allergies.length > 0
                          ? selectedPatient.allergies.map((a) => a.substance).join(', ')
                          : 'Aucune allergie connue'}
                      </p>
                    </div>
                    <div>
                      <span className="block text-xs font-semibold text-red-900">
                        Couverture &amp; Contact d’urgence
                      </span>
                      <p className="mt-1 text-xs text-slate-800">
                        {selectedPatient.couverture.type !== 'Aucune'
                          ? `${selectedPatient.couverture.type}${selectedPatient.couverture.numero ? ` (${selectedPatient.couverture.numero})` : ''} · `
                          : ''}
                        {selectedPatient.contactsUrgence[0]?.nom || '—'} (
                        {selectedPatient.contactsUrgence[0]?.tel || '—'})
                      </p>
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={handleDispatchToNurse}
                  className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
                >
                  <h3 className="text-base font-semibold text-slate-900">
                    Admission &amp; Orientation vers les constantes
                  </h3>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Priorité d’accueil
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setPriority('URGENCE_VITALE')}
                          className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                            priority === 'URGENCE_VITALE'
                              ? 'border-red-700 bg-red-700 text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          Urgence vitale
                        </button>
                        <button
                          type="button"
                          onClick={() => setPriority('CIRCUIT_STANDARD')}
                          className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                            priority === 'CIRCUIT_STANDARD'
                              ? 'border-slate-900 bg-slate-900 text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          Circuit standard
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Agent d’accueil
                      </label>
                      <input
                        type="text"
                        readOnly
                        value={triPar}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Motif d’arrivée décrit à l’accueil
                    </label>
                    <input
                      type="text"
                      required
                      value={motifArrivee}
                      onChange={(e) => setMotifArrivee(e.target.value)}
                      placeholder="Ex : Douleurs intenses, fièvre élevée, accident de voie publique..."
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={couvertureVerifiee}
                      onChange={(e) => setCouvertureVerifiee(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                    Identité et prise en charge ({selectedPatient.couverture.type}) vérifiées à l’accueil
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                    <span className="text-xs text-slate-500">
                      {isOffline
                        ? 'Enregistrement local immédiat (synchronisation différée)'
                        : `Établissement : ${establishment}`}
                    </span>
                    <button
                      type="submit"
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      <UserPlus className="h-4 w-4" />
                      Enregistrer l’arrivée &amp; Orienter
                    </button>
                  </div>

                  {dispatchedEpisodeId && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs text-teal-900">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <CheckCircle2 className="h-4 w-4 text-teal-700" />
                        Patient admis et transmis au poste infirmier.
                      </span>
                      {onGoToNurse && (
                        <button
                          type="button"
                          onClick={() => onGoToNurse(dispatchedEpisodeId)}
                          className="font-semibold text-teal-800 underline hover:text-teal-950"
                        >
                          Ouvrir le Poste Infirmier →
                        </button>
                      )}
                    </div>
                  )}
                </form>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <QrCode className="mx-auto h-10 w-10 text-slate-400" />
                <h3 className="mt-3 text-base font-semibold text-slate-900">
                  En attente d’un patient à accueillir
                </h3>
                <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                  Scannez une carte d’urgence ou recherchez un patient par son nom ou son numéro DMU pour préparer son admission.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'enregistrement' && (
        <form
          onSubmit={handleCreateNewPatient}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-6 max-w-4xl"
        >
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Créer un dossier patient dans le système (Pré-enregistrement)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Un numéro DMU unique sera attribué au patient afin qu’il puisse ensuite activer son compte personnel.
            </p>
          </div>

          {createdImuBanner && (
            <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-4 text-xs font-medium text-teal-900">
              <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" />
              {createdImuBanner}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Nom de famille</label>
              <input
                type="text"
                required
                value={newNom}
                onChange={(e) => setNewNom(e.target.value)}
                placeholder="Ex : TOSSOU"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Prénom(s)</label>
              <input
                type="text"
                required
                value={newPrenom}
                onChange={(e) => setNewPrenom(e.target.value)}
                placeholder="Ex : Rachidatou"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Sexe</label>
              <select
                value={newSexe}
                onChange={(e) => setNewSexe(e.target.value as 'F' | 'M')}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="F">Féminin</option>
                <option value="M">Masculin</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Date de naissance
              </label>
              <input
                type="date"
                required
                value={newDateNaissance}
                onChange={(e) => setNewDateNaissance(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                NPI ANIP (optionnel)
              </label>
              <input
                type="text"
                value={newNpi}
                onChange={(e) => setNewNpi(e.target.value)}
                placeholder="Ex : 2094817263"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Groupe sanguin
              </label>
              <select
                value={newBloodGroup}
                onChange={(e) => setNewBloodGroup(e.target.value as BloodGroup)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
              >
                {BLOOD_GROUPS.map((bg) => (
                  <option key={bg} value={bg}>
                    {bg}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Téléphone</label>
              <input
                type="text"
                required
                value={newTelephone}
                onChange={(e) => setNewTelephone(e.target.value)}
                placeholder="+229 01 97 ..."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Adresse de résidence
              </label>
              <input
                type="text"
                required
                value={newAdresse}
                onChange={(e) => setNewAdresse(e.target.value)}
                placeholder="Quartier, Commune (ex : Fidjrossè, Cotonou)"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4 border-t border-slate-100 pt-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Contact d’urgence (Nom)
              </label>
              <input
                type="text"
                value={newContactNom}
                onChange={(e) => setNewContactNom(e.target.value)}
                placeholder="Ex : Éric Tossou"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Téléphone d’urgence
              </label>
              <input
                type="text"
                value={newContactTel}
                onChange={(e) => setNewContactTel(e.target.value)}
                placeholder="+229 01 ..."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Couverture</label>
              <select
                value={newCoverageType}
                onChange={(e) =>
                  setNewCoverageType(e.target.value as 'ARCH' | 'Mutuelle' | 'CNSS' | 'Aucune')
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="ARCH">ARCH</option>
                <option value="CNSS">CNSS</option>
                <option value="Mutuelle">Mutuelle</option>
                <option value="Aucune">Aucune</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                N° d’assuré
              </label>
              <input
                type="text"
                value={newCoverageNum}
                onChange={(e) => setNewCoverageNum(e.target.value)}
                placeholder="ARCH-BJ-..."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end border-t border-slate-200 pt-4">
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <UserPlus className="h-4 w-4" />
              Créer le dossier patient
            </button>
          </div>
        </form>
      )}

      {tab === 'rdv' && (
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
          <form
            onSubmit={handleCreateRdvSubmit}
            className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900">
              Programmer un rendez-vous
            </h2>

            {rdvSaved && (
              <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs font-medium text-teal-900">
                Rendez-vous enregistré dans le dossier du patient.
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Patient</label>
              <select
                value={rdvPatientImu}
                onChange={(e) => setRdvPatientImu(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                {patients.map((p) => (
                  <option key={p.imu} value={p.imu}>
                    {p.prenom} {p.nom} ({p.imu})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Service</label>
              <input
                type="text"
                required
                value={rdvService}
                onChange={(e) => setRdvService(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Médecin</label>
              <input
                type="text"
                required
                value={rdvMedecin}
                onChange={(e) => setRdvMedecin(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Date &amp; heure</label>
              <input
                type="datetime-local"
                required
                value={rdvDate}
                onChange={(e) => setRdvDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Motif</label>
              <input
                type="text"
                required
                value={rdvMotif}
                onChange={(e) => setRdvMotif(e.target.value)}
                placeholder="Ex : Consultation de contrôle"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <CalendarPlus className="h-4 w-4" />
              Enregistrer le rendez-vous
            </button>
          </form>

          <div className="xl:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              Rendez-vous programmés ({appointments.length})
            </h2>
            <div className="divide-y divide-slate-100">
              {appointments.map((rdv) => {
                const pat = patients.find((p) => p.imu === rdv.patientImu);
                return (
                  <div key={rdv.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900 text-sm">
                        {pat ? `${pat.prenom} ${pat.nom}` : rdv.patientImu}
                      </p>
                      <p className="text-slate-600">
                        {rdv.service} · {rdv.medecinNom} · {rdv.motif}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {new Date(rdv.dateHeure).toLocaleString('fr-FR', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                      <span className="text-teal-700 font-medium">{rdv.statut}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
