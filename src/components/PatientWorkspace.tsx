import {useEffect, useMemo, useState} from 'react';
import QRCode from 'qrcode';
import {
  Bell,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Download,
  FileText,
  FlaskConical,
  Home,
  KeyRound,
  Lock,
  Pill,
  Printer,
  ShieldAlert,
  ShieldCheck,
  User,
  XCircle,
} from 'lucide-react';
import type {
  AppointmentRecord,
  AuditEventRecord,
  CareEpisode,
  LabExamResult,
  OtpConsent,
  PatientRecord,
  SignedQrArtifact,
} from '../types/dmu';
import {QrCodeCanvas} from './QrCodeCanvas';

export type PatientTab =
  | 'accueil'
  | 'dossier'
  | 'ordonnances'
  | 'analyses'
  | 'rdv'
  | 'acces'
  | 'profil';

interface PatientWorkspaceProps {
  patients: PatientRecord[];
  selectedImu: string;
  onSelectImu: (imu: string) => void;
  canSwitchPatient: boolean;
  signedQr: SignedQrArtifact | null;
  activeOtp: OtpConsent | null;
  episodes: CareEpisode[];
  labResults: LabExamResult[];
  appointments: AppointmentRecord[];
  auditLogs: AuditEventRecord[];
  authToken?: string | null;
  isOffline: boolean;
  onUpdatePatientProfile: (updated: PatientRecord, auditReason: string) => Promise<void>;
  onCreateOtp: (imu: string) => Promise<void>;
  onRevokeOtp: (imu: string) => Promise<void>;
}

function formatRemaining(expiresAt: number, now: number): string {
  const diff = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const mins = Math.floor(diff / 60);
  const secs = diff % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatAuditHumanMessage(ev: AuditEventRecord): string {
  const dateStr = new Date(ev.timestamp).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeStr = new Date(ev.timestamp).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (ev.mode === 'BRIS_DE_GLACE') {
    return `Accès d’urgence (bris de glace) effectué par ${ev.acteurNom} (${ev.etablissement}) le ${dateStr} à ${timeStr} — Motif : ${ev.motif}`;
  }
  if (ev.mode === 'OTP') {
    return `Votre dossier médical a été consulté par ${ev.acteurNom} (${ev.etablissement}) le ${dateStr} à ${timeStr} avec votre code d’autorisation.`;
  }
  if (ev.mode === 'RESULTAT_LABO') {
    return `Un résultat d’analyse a été déposé par ${ev.acteurNom} (${ev.etablissement}) le ${dateStr} à ${timeStr}.`;
  }
  if (ev.mode === 'DELIVRANCE_PHARMACIE') {
    return `Vos médicaments ont été délivrés par ${ev.acteurNom} (${ev.etablissement}) le ${dateStr} à ${timeStr}.`;
  }
  if (ev.mode === 'REVOCATION_OTP') {
    return `Vous avez annulé votre code d’autorisation temporaire le ${dateStr} à ${timeStr}.`;
  }
  if (ev.mode === 'MISE_A_JOUR_QR') {
    return `Votre fiche vitale et votre carte d’urgence ont été mises à jour le ${dateStr} à ${timeStr} (${ev.acteurNom}).`;
  }
  return `${ev.motif} — ${ev.acteurNom} (${ev.etablissement}) le ${dateStr} à ${timeStr}.`;
}

export function PatientWorkspace({
  patients,
  selectedImu,
  onSelectImu,
  canSwitchPatient,
  signedQr,
  activeOtp,
  episodes,
  labResults,
  appointments,
  auditLogs,
  authToken,
  isOffline,
  onUpdatePatientProfile,
  onCreateOtp,
  onRevokeOtp,
}: PatientWorkspaceProps) {
  const patient = patients.find((p) => p.imu === selectedImu) || patients[0];
  const [tab, setTab] = useState<PatientTab>('accueil');
  const [imgFailed, setImgFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [activeGrants, setActiveGrants] = useState<
    Array<{id: string; doctorEmail: string; mode: string; motif: string; expiresAtMs: number}>
  >([]);
  const [docs, setDocs] = useState<
    Array<{id: string; filename: string; mimeType: string; sizeBytes: number; uploadedAt: string}>
  >([]);
  const [notifs, setNotifs] = useState<
    Array<{id: string; title: string; body: string; sentAt: string; readAt: string | null}>
  >([]);

  useEffect(() => {
    if (!authToken || isOffline || tab !== 'acces') return;
    let cancelled = false;
    async function loadPrivacyData() {
      const headers = {Authorization: `Bearer ${authToken}`};
      try {
        const [stateR, docsR, notifsR] = await Promise.all([
          fetch('/api/state', {headers}),
          fetch(`/api/documents?patientImu=${encodeURIComponent(patient?.imu || '')}`, {headers}),
          fetch('/api/notifications', {headers}),
        ]);
        if (cancelled) return;
        if (stateR.ok) {
          const st = await stateR.json();
          setActiveGrants(Array.isArray(st.accessGrants) ? st.accessGrants : []);
        }
        if (docsR.ok) {
          const d = await docsR.json();
          setDocs(Array.isArray(d.documents) ? d.documents : []);
        }
        if (notifsR.ok) {
          const n = await notifsR.json();
          setNotifs(Array.isArray(n.notifications) ? n.notifications : []);
        }
      } catch {
        // ignore offline errors
      }
    }
    loadPrivacyData();
    return () => {
      cancelled = true;
    };
  }, [authToken, isOffline, tab, patient?.imu]);

  async function handleRevokeGrant(grantId: string) {
    if (!authToken) return;
    const resp = await fetch('/api/access-grants/revoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({grantId}),
    });
    if (resp.ok) {
      setActiveGrants((prev) => prev.filter((g) => g.id !== grantId));
    }
  }

  async function handleDownloadDoc(docId: string, filename: string) {
    if (!authToken) return;
    const resp = await fetch(`/api/documents/${encodeURIComponent(docId)}/download`, {
      headers: {Authorization: `Bearer ${authToken}`},
    });
    if (!resp.ok) return;
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Editable administrative profile fields ONLY (medical history is strictly read-only)
  const [telephone, setTelephone] = useState(patient?.telephone || '');
  const [adresse, setAdresse] = useState(patient?.adresse || '');
  const [urgenceNom, setUrgenceNom] = useState(patient?.contactsUrgence[0]?.nom || '');
  const [urgenceTel, setUrgenceTel] = useState(patient?.contactsUrgence[0]?.tel || '');
  const [urgenceLien, setUrgenceLien] = useState(patient?.contactsUrgence[0]?.lien || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    setProfileSaved(false);
    if (patient) {
      setTelephone(patient.telephone || '');
      setAdresse(patient.adresse || '');
      setUrgenceNom(patient.contactsUrgence[0]?.nom || '');
      setUrgenceTel(patient.contactsUrgence[0]?.tel || '');
      setUrgenceLien(patient.contactsUrgence[0]?.lien || '');
    }
  }, [patient]);

  useEffect(() => {
    if (!activeOtp || activeOtp.revoked || activeOtp.used) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeOtp]);

  const patientEpisodes = useMemo(
    () =>
      episodes
        .filter((e) => e.patientImu === patient?.imu)
        .slice()
        .sort((a, b) => new Date(b.arriveeAt).getTime() - new Date(a.arriveeAt).getTime()),
    [episodes, patient?.imu],
  );

  const consultations = useMemo(
    () => patientEpisodes.filter((e) => Boolean(e.consultation)),
    [patientEpisodes],
  );

  const patientLabs = useMemo(
    () =>
      labResults
        .filter((l) => l.patientImu === patient?.imu)
        .slice()
        .sort((a, b) => new Date(b.demandeAt).getTime() - new Date(a.demandeAt).getTime()),
    [labResults, patient?.imu],
  );

  const patientAppointments = useMemo(
    () =>
      appointments
        .filter((r) => r.patientImu === patient?.imu)
        .slice()
        .sort((a, b) => new Date(a.dateHeure).getTime() - new Date(b.dateHeure).getTime()),
    [appointments, patient?.imu],
  );

  const patientAudits = useMemo(
    () =>
      auditLogs
        .filter((a) => a.patientImu === patient?.imu)
        .slice()
        .reverse(),
    [auditLogs, patient?.imu],
  );

  if (!patient) return null;

  const otpValid = Boolean(
    activeOtp && !activeOtp.revoked && !activeOtp.used && activeOtp.expiresAt > now,
  );

  const lastConsultation = consultations[0];
  const nextAppointment = patientAppointments.find((r) => r.statut !== 'Annulé');

  async function handleDownloadQrPng() {
    if (!signedQr) return;
    const url = await QRCode.toDataURL(signedQr.qrString, {
      width: 420,
      margin: 2,
      errorCorrectionLevel: 'L',
    });
    const a = document.createElement('a');
    a.href = url;
    a.download = `Carte-DMU-${patient.imu}.png`;
    a.click();
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileSaved(false);
    try {
      const updatedContacts = [...patient.contactsUrgence];
      if (urgenceNom.trim() && urgenceTel.trim()) {
        updatedContacts[0] = {
          nom: urgenceNom.trim(),
          tel: urgenceTel.trim(),
          lien: urgenceLien.trim() || 'Proche',
        };
      }
      await onUpdatePatientProfile(
        {
          ...patient,
          telephone: telephone.trim(),
          adresse: adresse.trim(),
          contactsUrgence: updatedContacts,
          derniereMaj: new Date().toISOString(),
        },
        'Mise à jour des coordonnées personnelles par le patient',
      );
      setProfileSaved(true);
    } finally {
      setSavingProfile(false);
    }
  }

  const tabs: Array<{id: PatientTab; label: string; icon: typeof Home; badge?: number}> = [
    {id: 'accueil', label: 'Accueil & Carte', icon: Home},
    {id: 'dossier', label: 'Mon dossier médical', icon: ClipboardList},
    {id: 'ordonnances', label: 'Mes ordonnances', icon: Pill, badge: consultations.length},
    {id: 'analyses', label: 'Mes analyses', icon: FlaskConical, badge: patientLabs.length},
    {id: 'rdv', label: 'Mes rendez-vous', icon: Calendar, badge: patientAppointments.length},
    {id: 'acces', label: 'Accès & Notifications', icon: Bell, badge: patientAudits.length},
    {id: 'profil', label: 'Mon profil', icon: User},
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Espace Patient — {patient.prenom} {patient.nom}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Numéro DMU : <span className="font-mono font-medium text-slate-900">{patient.imu}</span> · Groupe sanguin{' '}
            <span className="font-mono font-bold text-red-700">{patient.groupeSanguin}</span>
          </p>
        </div>

        {canSwitchPatient && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-100 p-1">
            {patients.map((p) => {
              const active = p.imu === patient.imu;
              return (
                <button
                  key={p.imu}
                  type="button"
                  onClick={() => onSelectImu(p.imu)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {p.prenom} {p.nom}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Patient Workspace Layout: Left Section Nav + Main Content */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        <nav className="lg:col-span-3 rounded-xl border border-slate-200 bg-white p-2.5 space-y-1">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t.label}</span>
                </span>
                {typeof t.badge === 'number' && t.badge > 0 && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? 'text-teal-100' : 'text-slate-400'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="lg:col-span-9 space-y-6">
          {tab === 'accueil' && (
            <>
              {/* Quick Medical Summary Cards */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs text-slate-500">Groupe sanguin</span>
                  <div className="mt-1 font-mono text-2xl font-bold text-red-700 tabular-nums">
                    {patient.groupeSanguin}
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    Couverture : {patient.couverture.type} ({patient.couverture.statut})
                  </p>
                </div>

                <div className="rounded-xl border border-red-200 bg-red-50/70 p-4">
                  <span className="text-xs font-medium text-red-900">Allergies signalées</span>
                  <div className="mt-1 text-sm font-bold text-red-900">
                    {patient.allergies.length > 0
                      ? patient.allergies.map((a) => a.substance).join(', ')
                      : 'Aucune connue'}
                  </div>
                  <p className="mt-1 text-xs text-red-700">Visible sur votre carte d’urgence</p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs text-slate-500">Dernière consultation</span>
                  <div className="mt-1 text-sm font-semibold text-slate-900 line-clamp-1">
                    {lastConsultation?.consultation?.diagnostic || 'Aucune enregistrée'}
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {lastConsultation
                      ? `${lastConsultation.consultation?.medecinNom} · ${new Date(
                          lastConsultation.arriveeAt,
                        ).toLocaleDateString('fr-FR')}`
                      : '—'}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <span className="text-xs text-slate-500">Prochain rendez-vous</span>
                  <div className="mt-1 text-sm font-semibold text-slate-900 line-clamp-1">
                    {nextAppointment ? nextAppointment.service : 'Aucun rendez-vous prévu'}
                  </div>
                  <p className="mt-1 text-xs text-slate-600 tabular-nums">
                    {nextAppointment
                      ? `${new Date(nextAppointment.dateHeure).toLocaleDateString('fr-FR')} · ${
                          nextAppointment.etablissement
                        }`
                      : '—'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 items-start">
                {/* Printable Emergency Card */}
                <div className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Ma carte d’urgence QR
                      </h2>
                      <p className="text-xs text-slate-500">
                        À présenter aux urgences pour une lecture immédiate, même sans internet.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        Imprimer
                      </button>
                      <button
                        type="button"
                        disabled={!signedQr}
                        onClick={handleDownloadQrPng}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Télécharger
                      </button>
                    </div>
                  </div>

                  <div
                    id="printable-bank-card"
                    className="mx-auto w-full max-w-[420px] rounded-xl border border-slate-300 bg-gradient-to-br from-slate-900 via-slate-900 to-teal-950 p-4 text-white shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-white/15 pb-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {!imgFailed && patient.photoUrl ? (
                          <img
                            src={patient.photoUrl}
                            alt={`${patient.prenom} ${patient.nom}`}
                            referrerPolicy="no-referrer"
                            onError={() => setImgFailed(true)}
                            className="h-11 w-11 rounded-lg object-cover border border-white/25 shrink-0"
                          />
                        ) : (
                          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-teal-800 text-sm font-bold text-white shrink-0">
                            {patient.prenom[0]}
                            {patient.nom[0]}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium text-teal-300 tracking-wide">
                            CARTE D’URGENCE MÉDICALE · BÉNIN
                          </p>
                          <p className="truncate text-sm font-bold text-white">
                            {patient.nom} {patient.prenom}
                          </p>
                          <p className="text-[11px] font-mono text-slate-300 tabular-nums">
                            {patient.imu}
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="block text-[10px] text-slate-300">Groupe</span>
                        <span className="font-mono text-xl font-bold text-red-400 tabular-nums">
                          {patient.groupeSanguin}
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-12 gap-3 items-center">
                      <div className="col-span-8 space-y-1.5 text-[11px] leading-snug">
                        <div>
                          <span className="text-red-300 font-semibold">Allergies : </span>
                          <span className="text-white">
                            {patient.allergies.length > 0
                              ? patient.allergies.map((a) => a.substance).join(', ')
                              : 'Aucune déclarée'}
                          </span>
                        </div>
                        <div>
                          <span className="text-teal-300 font-semibold">Pathologies : </span>
                          <span className="text-slate-100">
                            {patient.pathologies.length > 0
                              ? patient.pathologies.map((p) => p.libelle).join(', ')
                              : 'Aucune'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-300 font-semibold">Secours : </span>
                          <span className="font-mono text-slate-100 tabular-nums">
                            {patient.contactsUrgence[0]?.tel || '—'}
                          </span>
                        </div>
                        <div className="pt-0.5 text-[10px] text-slate-300 font-mono tabular-nums">
                          {patient.couverture.type} · {patient.couverture.numero}
                        </div>
                      </div>

                      <div className="col-span-4 flex justify-end">
                        <div className="rounded-lg bg-white p-1.5">
                          {signedQr ? (
                            <QrCodeCanvas value={signedQr.qrString} size={92} />
                          ) : (
                            <div className="flex h-[92px] w-[92px] items-center justify-center rounded bg-slate-100 p-1.5 text-center text-[9px] leading-tight text-slate-600">
                              QR signé indisponible hors ligne
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* OTP Consent Generator */}
                <div className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Autoriser un médecin (Code temporaire)
                      </h2>
                      <p className="mt-1 text-xs text-slate-600">
                        Donnez ce code à 6 chiffres uniquement au médecin qui vous consulte pour lui ouvrir votre dossier complet pendant 15 minutes.
                      </p>
                    </div>
                    <KeyRound className="h-5 w-5 text-teal-700 shrink-0" />
                  </div>

                  {otpValid && activeOtp ? (
                    <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                          <span className="text-xs font-medium text-teal-800">
                            Code à communiquer au médecin
                          </span>
                          <div className="mt-1 font-mono text-3xl font-bold tracking-[0.22em] text-slate-900 tabular-nums">
                            {activeOtp.code}
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="block text-xs text-teal-800">Expire dans</span>
                          <span className="font-mono text-lg font-semibold text-teal-900 tabular-nums">
                            {formatRemaining(activeOtp.expiresAt, now)}
                          </span>
                        </div>
                      </div>
                      <div className="mt-4 flex items-center justify-between gap-3 border-t border-teal-200/80 pt-3">
                        <span className="text-xs text-teal-800">
                          Usage unique · {isOffline ? 'Enregistré hors-ligne' : 'Actif'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRevokeOtp(patient.imu)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Annuler ce code
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <span className="text-xs text-slate-600">
                        {activeOtp?.revoked
                          ? 'Dernier code annulé par vos soins.'
                          : activeOtp?.used
                          ? 'Dernier code déjà utilisé lors d’une consultation.'
                          : 'Aucun code d’autorisation actif.'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onCreateOtp(patient.imu)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Générer un code d’accès
                      </button>
                    </div>
                  )}

                  {lastConsultation?.consultation && (
                    <div className="border-t border-slate-100 pt-4">
                      <h3 className="text-xs font-semibold text-slate-700">
                        Dernière ordonnance active
                      </h3>
                      <ul className="mt-2 space-y-1 text-xs text-slate-700">
                        {lastConsultation.consultation.ordonnance.map((o, idx) => (
                          <li key={idx}>
                            <strong>{o.medicament}</strong> — {o.posologie} ({o.duree})
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {tab === 'dossier' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Mon dossier médical (lecture seule)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Les informations médicales sont validées par les médecins et ne peuvent être ni modifiées ni supprimées par le patient.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <Lock className="h-3.5 w-3.5 text-teal-700" />
                  Dossier certifié
                </span>
              </div>

              <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                <div>
                  <h3 className="text-xs font-semibold text-slate-600 mb-2">Allergies</h3>
                  <ul className="space-y-2">
                    {patient.allergies.length === 0 ? (
                      <li className="text-xs text-slate-500">Aucune allergie enregistrée.</li>
                    ) : (
                      patient.allergies.map((a, i) => (
                        <li
                          key={i}
                          className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50/70 px-3 py-2 text-xs"
                        >
                          <span className="font-semibold text-red-900">{a.substance}</span>
                          <span className="text-red-700">{a.severite}</span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-600 mb-2">
                    Maladies chroniques
                  </h3>
                  <ul className="space-y-2">
                    {patient.pathologies.length === 0 ? (
                      <li className="text-xs text-slate-500">Aucune maladie chronique.</li>
                    ) : (
                      patient.pathologies.map((p, i) => (
                        <li
                          key={i}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-900"
                        >
                          {p.libelle}
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-600 mb-2">
                    Traitements (en cours et passés)
                  </h3>
                  <ul className="space-y-1.5 text-xs">
                    {patient.traitementsActifs.map((t, i) => (
                      <li
                        key={i}
                        className="flex items-center justify-between border-b border-slate-100 pb-1.5 last:border-0"
                      >
                        <span>
                          <strong className="text-slate-900">{t.medicament}</strong> — {t.posologie}
                        </span>
                        <span className="text-slate-500">{t.statut || 'En cours'}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-600 mb-2">Vaccinations</h3>
                  <ul className="space-y-1.5 text-xs">
                    {patient.vaccinations.length === 0 ? (
                      <li className="text-slate-500">Aucune vaccination enregistrée.</li>
                    ) : (
                      patient.vaccinations.map((v, i) => (
                        <li
                          key={i}
                          className="flex items-center justify-between border-b border-slate-100 pb-1.5 last:border-0"
                        >
                          <span className="font-medium text-slate-900">{v.vaccin}</span>
                          <span className="font-mono text-slate-500 tabular-nums">{v.date}</span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 md:grid-cols-2 border-t border-slate-200 pt-5">
                <div>
                  <h3 className="text-xs font-semibold text-slate-600 mb-2">Hospitalisations</h3>
                  <ul className="space-y-1.5 text-xs text-slate-700">
                    {patient.hospitalisations.length === 0 ? (
                      <li className="text-slate-500">Aucune hospitalisation enregistrée.</li>
                    ) : (
                      patient.hospitalisations.map((h, i) => (
                        <li key={i} className="rounded-lg bg-slate-50 px-3 py-2">
                          {h}
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-600 mb-2">Chirurgies</h3>
                  <ul className="space-y-1.5 text-xs text-slate-700">
                    {patient.chirurgies.length === 0 ? (
                      <li className="text-slate-500">Aucune chirurgie enregistrée.</li>
                    ) : (
                      patient.chirurgies.map((c, i) => (
                        <li key={i} className="rounded-lg bg-slate-50 px-3 py-2">
                          {c}
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-5">
                <h3 className="text-xs font-semibold text-slate-600 mb-2">
                  Historique des consultations et observations
                </h3>
                <div className="space-y-2.5">
                  {consultations.map((ep) => (
                    <div
                      key={ep.id}
                      className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500">
                        <span>
                          {ep.etablissement} · {ep.consultation?.medecinNom}
                        </span>
                        <span className="font-mono tabular-nums">
                          {new Date(ep.arriveeAt).toLocaleDateString('fr-FR')}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-semibold text-slate-900">
                        {ep.consultation?.diagnostic}
                      </p>
                      {ep.consultation?.observations && (
                        <p className="mt-1 text-slate-700">{ep.consultation.observations}</p>
                      )}
                    </div>
                  ))}
                  {patient.antecedentsComplets.map((line, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-700"
                    >
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'ordonnances' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Mes ordonnances</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Prescriptions médicales et suivi de délivrance en pharmacie.
                </p>
              </div>

              {consultations.length === 0 ? (
                <p className="text-sm text-slate-500 py-4">Aucune ordonnance enregistrée.</p>
              ) : (
                <div className="space-y-4">
                  {consultations.map((ep) => {
                    const c = ep.consultation!;
                    const deliv = c.delivrancePharmacie;
                    return (
                      <div
                        key={ep.id}
                        className="rounded-xl border border-slate-200 p-5 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              Prescription de {c.medecinNom}
                            </p>
                            <p className="text-xs text-slate-500">
                              {ep.etablissement} ·{' '}
                              {new Date(c.recordedAt).toLocaleDateString('fr-FR')}
                            </p>
                          </div>
                          {deliv?.delivre ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700">
                              <CheckCircle2 className="h-4 w-4" />
                              Délivrée en pharmacie
                            </span>
                          ) : (
                            <span className="text-xs font-medium text-amber-700">
                              En attente de délivrance
                            </span>
                          )}
                        </div>

                        <ul className="space-y-1.5 text-xs text-slate-800">
                          {c.ordonnance.map((o, idx) => (
                            <li key={idx} className="flex items-center justify-between gap-4">
                              <span>
                                <strong>{o.medicament}</strong> — {o.posologie}
                              </span>
                              <span className="text-slate-500 whitespace-nowrap">{o.duree}</span>
                            </li>
                          ))}
                        </ul>

                        {deliv?.delivre && (
                          <p className="text-xs text-slate-500 border-t border-slate-100 pt-2">
                            Délivré par {deliv.pharmacienNom} ({deliv.officine}) le{' '}
                            {deliv.delivreAt
                              ? new Date(deliv.delivreAt).toLocaleDateString('fr-FR')
                              : '—'}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'analyses' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Mes analyses &amp; examens médicaux
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Examens prescrits et résultats validés par le laboratoire.
                </p>
              </div>

              {patientLabs.length === 0 ? (
                <p className="text-sm text-slate-500 py-4">Aucun examen enregistré.</p>
              ) : (
                <div className="space-y-3">
                  {patientLabs.map((lab) => (
                    <div
                      key={lab.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-sm font-semibold text-slate-900">
                            {lab.examen}
                          </span>
                          <span className="ml-2 text-xs text-slate-500">· {lab.categorie}</span>
                        </div>
                        <span
                          className={`text-xs font-semibold ${
                            lab.statut === 'Résultat disponible'
                              ? 'text-teal-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {lab.statut}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500">
                        Demandé par {lab.demandePar} le{' '}
                        {new Date(lab.demandeAt).toLocaleDateString('fr-FR')}
                      </p>
                      {lab.resultat && (
                        <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-1">
                          <p className="font-medium text-slate-900">{lab.resultat}</p>
                          {lab.conclusion && (
                            <p className="text-slate-600">Conclusion : {lab.conclusion}</p>
                          )}
                          <p className="text-slate-400">
                            Validé par {lab.laborantinNom} le{' '}
                            {lab.resultatAt
                              ? new Date(lab.resultatAt).toLocaleDateString('fr-FR')
                              : ''}
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'rdv' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Mes rendez-vous</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Consultations programmées par l’accueil ou votre médecin.
                </p>
              </div>

              {patientAppointments.length === 0 ? (
                <p className="text-sm text-slate-500 py-4">Aucun rendez-vous programmé.</p>
              ) : (
                <div className="space-y-3">
                  {patientAppointments.map((rdv) => (
                    <div
                      key={rdv.id}
                      className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 p-4"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {rdv.service} — {rdv.medecinNom}
                        </p>
                        <p className="text-xs text-slate-600 mt-0.5">{rdv.motif}</p>
                        <p className="text-xs text-slate-500 mt-1">{rdv.etablissement}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                          {new Date(rdv.dateHeure).toLocaleString('fr-FR', {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                        <span className="mt-1 inline-block text-xs font-medium text-teal-700">
                          {rdv.statut}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'acces' && (
            <div className="space-y-6">
              {activeGrants.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-5 space-y-3">
                  <div className="text-sm font-semibold text-amber-900">
                    Autorisations médecin actuellement actives ({activeGrants.length})
                  </div>
                  <div className="space-y-2">
                    {activeGrants.map((g) => (
                      <div
                        key={g.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-white px-3.5 py-2.5 text-xs"
                      >
                        <div>
                          <p className="font-semibold text-slate-900">
                            {g.doctorEmail} · {g.mode === 'BRIS_DE_GLACE' ? 'Urgence (Bris de glace)' : 'Consentement OTP'}
                          </p>
                          <p className="text-slate-500">
                            Expire à {new Date(g.expiresAtMs).toLocaleTimeString('fr-FR', {hour: '2-digit', minute: '2-digit'})} — {g.motif}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRevokeGrant(g.id)}
                          className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-800 hover:bg-red-100"
                        >
                          Révoquer
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {notifs.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Bell className="h-4 w-4 text-teal-700" />
                    Alertes et notifications récentes
                  </div>
                  <div className="divide-y divide-slate-100 text-xs">
                    {notifs.slice(0, 8).map((n) => (
                      <div key={n.id} className="py-2.5">
                        <p className="font-semibold text-slate-900">{n.title}</p>
                        <p className="text-slate-600 mt-0.5">{n.body}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {docs.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <FileText className="h-4 w-4 text-teal-700" />
                    Pièces jointes médicales privées ({docs.length})
                  </div>
                  <div className="divide-y divide-slate-100 text-xs">
                    {docs.map((d) => (
                      <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div>
                          <p className="font-semibold text-slate-900">{d.filename}</p>
                          <p className="text-slate-500">
                            {Math.round(d.sizeBytes / 1024)} Ko ·{' '}
                            {new Date(d.uploadedAt).toLocaleDateString('fr-FR')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDownloadDoc(d.id, d.filename)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Télécharger
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      Accès &amp; Historique de confidentialité
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Consultez à tout moment qui a ouvert votre dossier médical, dans quel établissement et pourquoi.
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700">
                    <ShieldCheck className="h-4 w-4" />
                    Journal protégé et complet
                  </span>
                </div>

                {patientAudits.length === 0 ? (
                  <p className="text-sm text-slate-500 py-4">Aucun accès enregistré.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {patientAudits.map((ev) => {
                      const isBreakGlass = ev.mode === 'BRIS_DE_GLACE';
                      return (
                        <div key={ev.id} className="py-3.5 flex items-start gap-3">
                          {isBreakGlass ? (
                            <ShieldAlert className="h-4 w-4 text-red-600 mt-0.5 shrink-0" />
                          ) : (
                            <FileText className="h-4 w-4 text-teal-700 mt-0.5 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p
                              className={`text-xs leading-relaxed ${
                                isBreakGlass
                                  ? 'font-semibold text-red-900'
                                  : 'text-slate-800'
                              }`}
                            >
                              {formatAuditHumanMessage(ev)}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'profil' && (
            <form
              onSubmit={handleSaveProfile}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="border-b border-slate-200 pb-4">
                <h2 className="text-base font-semibold text-slate-900">
                  Mon profil &amp; coordonnées
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Vous pouvez mettre à jour votre téléphone, votre adresse et votre contact d’urgence. Votre identité civile et vos données médicales restent protégées.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-xs">
                <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
                  <span className="text-slate-500">Nom complet</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-900">
                    {patient.prenom} {patient.nom}
                  </p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
                  <span className="text-slate-500">Date de naissance &amp; Numéro DMU</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {patient.dateNaissance} · {patient.imu}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Téléphone personnel
                  </label>
                  <input
                    type="text"
                    value={telephone}
                    onChange={(e) => setTelephone(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Adresse de résidence
                  </label>
                  <input
                    type="text"
                    value={adresse}
                    onChange={(e) => setAdresse(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="border-t border-slate-100 pt-4">
                <h3 className="text-xs font-semibold text-slate-700 mb-3">
                  Personne à contacter en cas d’urgence
                </h3>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Nom et prénom</label>
                    <input
                      type="text"
                      value={urgenceNom}
                      onChange={(e) => setUrgenceNom(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Téléphone</label>
                    <input
                      type="text"
                      value={urgenceTel}
                      onChange={(e) => setUrgenceTel(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Lien</label>
                    <input
                      type="text"
                      value={urgenceLien}
                      onChange={(e) => setUrgenceLien(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-slate-200 pt-4">
                {profileSaved ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700">
                    <CheckCircle2 className="h-4 w-4" />
                    Coordonnées enregistrées et carte mise à jour.
                  </span>
                ) : (
                  <span className="text-xs text-slate-500">
                    Couverture : {patient.couverture.type} ({patient.couverture.numero})
                  </span>
                )}
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="rounded-lg bg-teal-700 px-5 py-2.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  {savingProfile ? 'Enregistrement...' : 'Enregistrer mes coordonnées'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
