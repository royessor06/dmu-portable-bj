import {onAuthStateChanged, signOut, type User} from 'firebase/auth';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Activity,
  ArrowLeft,
  Building2,
  FlaskConical,
  Home,
  LogOut,
  Menu,
  Pill,
  QrCode,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Stethoscope,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {AdminWorkspace} from './components/AdminWorkspace';
import {DoctorWorkspace} from './components/DoctorWorkspace';
import {LabWorkspace} from './components/LabWorkspace';
import {LandingPage} from './components/LandingPage';
import {LoginPage, type AuthSession} from './components/LoginPage';
import {NurseWorkspace} from './components/NurseWorkspace';
import {PatientWorkspace} from './components/PatientWorkspace';
import {PharmacyWorkspace} from './components/PharmacyWorkspace';
import {TriageWorkspace} from './components/TriageWorkspace';
import {VerificationFhirWorkspace} from './components/VerificationFhirWorkspace';
import {refreshServerPublicKeys, sha256HexClient, signPatientQr} from './lib/cryptoDmu';
import {
  ensureUserProfileAndSeed,
  fsAppendAuditLog,
  fsCloseConsultation,
  fsCreateAppointment,
  fsCreateEpisode,
  fsCreateOtp,
  fsCreatePatient,
  fsDispensePharmacy,
  fsFlushOfflineQueue,
  fsGrantDoctorAccessAtomic,
  fsRecordVitals,
  fsRevokeOtp,
  fsSaveLabResult,
  fsUpdatePatient,
  fsUpsertStaff,
  subscribeMultiUserWorkspace,
} from './lib/dmuFirestore';
import {auth} from './lib/firebase';
import {
  clearLocalCache,
  loadLocalCache,
  loadLocalOtps,
  loadSyncQueue,
  saveLocalCache,
  saveLocalOtps,
  saveSyncQueue,
} from './lib/offlineStore';
import type {
  ActiveStation,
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
  SignedQrArtifact,
  StaffAccount,
  VitalsEntry,
} from './types/dmu';

const ESTABLISHMENTS = [
  'CHIC d’Abomey-Calavi',
  'CNHU-HKM Cotonou',
  'Hôpital de Zone de Ouidah',
  'Clinique Sainte-Thérèse',
];

const STATION_LABELS: Record<ActiveStation, string> = {
  patient: 'Espace Patient & Carte QR',
  triage: 'Poste Accueil & Tri',
  nurse: 'Poste Infirmier (Constantes)',
  doctor: 'Espace Médecin',
  lab: 'Laboratoire & Analyses',
  pharmacy: 'Pharmacie & Délivrance',
  admin: 'Administration & Habilitations',
  verify: 'Vérifier une carte QR',
};

const ROLE_ALLOWED_STATIONS: Record<ActorRole, ActiveStation[]> = {
  patient: ['patient', 'verify'],
  accueil: ['triage'],
  infirmier: ['nurse', 'triage'],
  medecin: ['doctor', 'nurse', 'verify'],
  laborantin: ['lab'],
  pharmacien: ['pharmacy'],
  admin_etablissement: ['admin', 'verify'],
  admin_national: ['admin', 'verify'],
};

type ViewMode = 'landing' | 'login' | 'public_verify' | 'app';

export default function App() {
  // Security: session and Bearer token are held strictly in React memory (never localStorage)
  const [session, setSession] = useState<AuthSession | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('landing');
  const [verifyOrigin, setVerifyOrigin] = useState<'landing' | 'login'>('landing');
  const [station, setStation] = useState<ActiveStation>('patient');
  const [stationHistory, setStationHistory] = useState<ActiveStation[]>([]);
  const [establishment, setEstablishment] = useState(ESTABLISHMENTS[0]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navigateView = useCallback(
    (nextView: ViewMode, nextStation?: ActiveStation) => {
      setViewMode(nextView);
      const resolvedStation = nextStation || station;
      if (nextStation) {
        setStation(nextStation);
      }
      if (typeof window !== 'undefined' && window.history?.pushState) {
        try {
          window.history.pushState(
            {viewMode: nextView, station: resolvedStation},
            '',
          );
        } catch {
          // ignore history errors in restricted contexts
        }
      }
    },
    [station],
  );

  const switchStation = useCallback(
    (nextStation: ActiveStation) => {
      if (nextStation === station) {
        setMobileMenuOpen(false);
        return;
      }
      setStationHistory((prev) => [...prev.slice(-8), station]);
      setStation(nextStation);
      setMobileMenuOpen(false);
      if (typeof window !== 'undefined' && window.history?.pushState) {
        try {
          window.history.pushState({viewMode: 'app', station: nextStation}, '');
        } catch {
          // ignore
        }
      }
    },
    [station],
  );

  const handleStationBack = useCallback(() => {
    if (stationHistory.length > 0) {
      const prevStation = stationHistory[stationHistory.length - 1];
      setStationHistory((prev) => prev.slice(0, -1));
      setStation(prevStation);
      return;
    }
    if (session && station !== session.defaultStation) {
      setStation(session.defaultStation);
    }
  }, [stationHistory, session, station]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.history.replaceState({viewMode, station}, '');
    } catch {
      // ignore
    }
    const onPopState = (ev: PopStateEvent) => {
      const state = ev.state as {viewMode?: ViewMode; station?: ActiveStation} | null;
      if (!state?.viewMode) return;
      if (state.viewMode === 'app' && !session) {
        setViewMode('landing');
        return;
      }
      setViewMode(state.viewMode);
      if (state.station) {
        setStation(state.station);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [session]);

  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [staff, setStaff] = useState<StaffAccount[]>([]);
  const [episodes, setEpisodes] = useState<CareEpisode[]>([]);
  const [labResults, setLabResults] = useState<LabExamResult[]>([]);
  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEventRecord[]>([]);
  const [otps, setOtps] = useState<OtpConsent[]>(() => loadLocalOtps());
  const [syncQueue, setSyncQueue] = useState<OfflineSyncItem[]>(() => loadSyncQueue());

  const [selectedImu, setSelectedImu] = useState('IMU-BJ-2026-004819');
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const [signedQr, setSignedQr] = useState<SignedQrArtifact | null>(null);

  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(false);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const seededUidRef = useRef<string | null>(null);

  const isOffline = simulatedOffline || browserOffline;
  // Both password and Google Sign-In sessions now share the single PostgreSQL API (zero split-brain)
  const isFirebaseActive = false;

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  useEffect(() => {
    const onOnline = () => setBrowserOffline(false);
    const onOffline = () => setBrowserOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const buildAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  }, [authToken]);

  const resetSessionOnExpiry = useCallback(() => {
    setAuthToken(null);
    setSession(null);
    setPatients([]);
    setStaff([]);
    setEpisodes([]);
    setLabResults([]);
    setAppointments([]);
    setAuditLogs([]);
    setOtps([]);
    clearLocalCache();
    setViewMode('login');
  }, []);

  // Load role-filtered state from unified PostgreSQL backend for BOTH password and Google sessions
  useEffect(() => {
    if (!session || !authToken) return;
    let cancelled = false;
    async function loadAuthedState() {
      setLoading(true);
      const cached = loadLocalCache();
      if (cached && isOffline) {
        setPatients(cached.patients || []);
        setStaff(cached.staff || []);
        setEpisodes(cached.episodes || []);
        setLabResults(cached.labResults || []);
        setAppointments(cached.appointments || []);
        setAuditLogs(cached.auditLogs || []);
        if (cached.otps?.length) setOtps(cached.otps);
        setLoading(false);
        return;
      }
      try {
        const res = await fetch('/api/state', {
          headers: {Authorization: `Bearer ${authToken}`},
        });
        if (cancelled) return;
        if (res.status === 401) {
          resetSessionOnExpiry();
          return;
        }
        if (res.ok) {
          const data = await res.json();
          const nextPatients: PatientRecord[] = data.patients || [];
          setPatients(nextPatients);
          setStaff(data.staff || []);
          setEpisodes(data.episodes || []);
          setLabResults(data.labResults || []);
          setAppointments(data.appointments || []);
          setAuditLogs(data.auditLogs || []);
          setOtps(Array.isArray(data.otps) ? data.otps : []);
          if (Array.isArray(data.otps)) {
            saveLocalOtps(data.otps);
          }
          saveLocalCache({
            patients: nextPatients,
            staff: data.staff || [],
            episodes: data.episodes || [],
            labResults: data.labResults || [],
            appointments: data.appointments || [],
            auditLogs: data.auditLogs || [],
            otps: data.otps || [],
          });
          if (session?.role === 'patient') {
            setSelectedImu(session.identifier);
          } else if (nextPatients[0]) {
            setSelectedImu(nextPatients[0].imu);
          }
          if (data.episodes?.[0]) {
            setSelectedEpisodeId(data.episodes[0].id);
          }
        }
      } catch {
        if (cached && !cancelled) {
          setPatients(cached.patients || []);
          setStaff(cached.staff || []);
          setEpisodes(cached.episodes || []);
          setLabResults(cached.labResults || []);
          setAppointments(cached.appointments || []);
          setAuditLogs(cached.auditLogs || []);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadAuthedState();
    return () => {
      cancelled = true;
    };
  }, [session?.authMode, session?.identifier, session?.role, authToken, isOffline, resetSessionOnExpiry]);

  // Keep server-side public ES256 JWKS cached locally for offline QR verification
  useEffect(() => {
    if (isOffline) return;
    refreshServerPublicKeys();
  }, [isOffline]);

  // Legacy Firestore live listener disabled now that PostgreSQL is the single source of truth
  useEffect(() => {
    if (!isFirebaseActive || !session || !authReady || !firebaseUser) return;
    let cancelled = false;
    let unsubWorkspace: (() => void) | null = null;
    const activeSession = session;

    async function connectFirestore() {
      if (!firebaseUser) return;
      setLoading(true);
      if (seededUidRef.current !== firebaseUser.uid) {
        seededUidRef.current = firebaseUser.uid;
        await ensureUserProfileAndSeed(
          firebaseUser,
          activeSession.role,
          activeSession.establishment,
          [],
          [],
          [],
          [],
          [],
          [],
        );
      }
      if (cancelled) return;
      unsubWorkspace = subscribeMultiUserWorkspace(
        activeSession.role,
        activeSession.identifier,
        activeSession.establishment,
        {
          onPatients: (list) => {
            setPatients(list);
            if (activeSession.role === 'patient') {
              setSelectedImu(activeSession.identifier);
            } else if (list[0]) {
              setSelectedImu((prev) => (list.some((p) => p.imu === prev) ? prev : list[0].imu));
            }
            setLoading(false);
          },
          onStaff: (list) => setStaff(list),
          onEpisodes: (list) => setEpisodes(list),
          onLabResults: (list) => setLabResults(list),
          onAppointments: (list) => setAppointments(list),
          onOtps: (list) => setOtps(list),
          onAudits: (list) => setAuditLogs(list),
        },
      );
    }

    connectFirestore().catch((err) => {
      console.error('Firestore workspace connection error:', err);
      setLoading(false);
    });

    return () => {
      cancelled = true;
      if (unsubWorkspace) unsubWorkspace();
    };
  }, [session?.authMode, session?.role, session?.identifier, session?.establishment, authReady, firebaseUser?.uid]);

  // Persist local offline cache only while an authenticated session is active
  useEffect(() => {
    if (!session || patients.length === 0) return;
    saveLocalCache({
      patients,
      staff,
      episodes,
      labResults,
      appointments,
      auditLogs,
      otps,
    });
  }, [session, patients, staff, episodes, labResults, appointments, auditLogs, otps]);

  useEffect(() => {
    if (!session) return;
    saveSyncQueue(syncQueue);
  }, [session, syncQueue]);

  useEffect(() => {
    if (!session) return;
    saveLocalOtps(otps);
  }, [session, otps]);

  const activePatient = useMemo(
    () => patients.find((p) => p.imu === selectedImu) || patients[0] || null,
    [patients, selectedImu],
  );

  useEffect(() => {
    if (!activePatient) return;
    let cancelled = false;
    async function generateQr() {
      if (!isOffline && authToken) {
        try {
          const resp = await fetch('/api/qr/sign', {
            method: 'POST',
            headers: buildAuthHeaders(),
            body: JSON.stringify({patientImu: activePatient!.imu}),
          });
          if (resp.ok) {
            const artifact = (await resp.json()) as SignedQrArtifact;
            if (!cancelled) setSignedQr(artifact);
            return;
          }
        } catch {
          // fall back to local signing when offline
        }
      }
      const localArtifact = await signPatientQr(activePatient!);
      if (!cancelled) setSignedQr(localArtifact);
    }
    generateQr();
    return () => {
      cancelled = true;
    };
  }, [activePatient, isOffline, authToken, buildAuthHeaders]);

  const flushSyncQueue = useCallback(async () => {
    if (isOffline || syncQueue.length === 0 || !session) return;
    setSyncing(true);
    try {
      if (isFirebaseActive && firebaseUser) {
        const syncedIds = await fsFlushOfflineQueue(
          firebaseUser.uid,
          session.role,
          establishment,
          syncQueue,
          episodes,
        );
        const syncedSet = new Set<string>(syncedIds);
        setSyncQueue((prev) => prev.filter((item) => !syncedSet.has(item.id)));
        return;
      }
      if (!authToken) return;
      const resp = await fetch('/api/sync', {
        method: 'POST',
        headers: buildAuthHeaders(),
        body: JSON.stringify({items: syncQueue}),
      });
      if (resp.status === 401) {
        resetSessionOnExpiry();
        return;
      }
      if (resp.ok) {
        const data = await resp.json();
        const syncedSet = new Set<string>(data.syncedIds || []);
        setSyncQueue((prev) => prev.filter((item) => !syncedSet.has(item.id)));
        if (data.store) {
          setPatients(data.store.patients || []);
          setStaff(data.store.staff || []);
          setEpisodes(data.store.episodes || []);
          setLabResults(data.store.labResults || []);
          setAppointments(data.store.appointments || []);
          setAuditLogs(data.store.auditLogs || []);
        }
      }
    } catch {
      // Remain queued until connection returns
    } finally {
      setSyncing(false);
    }
  }, [
    isOffline,
    syncQueue,
    session,
    isFirebaseActive,
    firebaseUser,
    establishment,
    episodes,
    authToken,
    buildAuthHeaders,
    resetSessionOnExpiry,
  ]);

  useEffect(() => {
    if (!isOffline && syncQueue.length > 0) {
      flushSyncQueue();
    }
  }, [isOffline, syncQueue.length, flushSyncQueue]);

  async function appendAuditEvent(params: {
    patientImu: string;
    acteurNom: string;
    acteurRole: string;
    mode: AuditEventRecord['mode'];
    motif: string;
  }): Promise<{event: AuditEventRecord; syncItem: OfflineSyncItem}> {
    const prevHash =
      auditLogs.length > 0
        ? auditLogs[auditLogs.length - 1].hash
        : '0000000000000000000000000000000000000000000000000000000000000000';
    const id = `AUD-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const timestamp = new Date().toISOString();
    const canonical = JSON.stringify({
      id,
      patientImu: params.patientImu,
      timestamp,
      acteurNom: params.acteurNom,
      acteurRole: params.acteurRole,
      etablissement: establishment,
      mode: params.mode,
      motif: params.motif,
      prevHash,
    });
    const hash = await sha256HexClient(canonical);
    const event: AuditEventRecord = {
      id,
      patientImu: params.patientImu,
      timestamp,
      acteurNom: params.acteurNom,
      acteurRole: params.acteurRole,
      etablissement: establishment,
      mode: params.mode,
      motif: params.motif,
      prevHash,
      hash,
    };
    setAuditLogs((prev) => [...prev, event]);
    return {
      event,
      syncItem: {
        id: `SYNC-AUD-${Date.now()}-${Math.floor(Math.random() * 90 + 10)}`,
        type: 'AUDIT',
        payload: event,
        createdAt: timestamp,
        etablissement: establishment,
        status: 'PENDING',
      },
    };
  }

  async function pushOrQueue(items: OfflineSyncItem[]) {
    if (isOffline) {
      setSyncQueue((prev) => [...prev, ...items]);
      return;
    }
    if (isFirebaseActive && firebaseUser && session) {
      await fsFlushOfflineQueue(firebaseUser.uid, session.role, establishment, items, episodes);
      return;
    }
    if (!authToken) {
      setSyncQueue((prev) => [...prev, ...items]);
      return;
    }
    try {
      const resp = await fetch('/api/sync', {
        method: 'POST',
        headers: buildAuthHeaders(),
        body: JSON.stringify({items}),
      });
      if (resp.status === 401) {
        resetSessionOnExpiry();
        return;
      }
      if (resp.ok) {
        const data = await resp.json();
        if (data.store) {
          setPatients(data.store.patients || []);
          setStaff(data.store.staff || []);
          setEpisodes(data.store.episodes || []);
          setLabResults(data.store.labResults || []);
          setAppointments(data.store.appointments || []);
          setAuditLogs(data.store.auditLogs || []);
        }
        return;
      }
      setSyncQueue((prev) => [...prev, ...items]);
    } catch {
      setSyncQueue((prev) => [...prev, ...items]);
    }
  }

  async function handleUpdatePatientProfile(updated: PatientRecord, auditReason: string) {
    setPatients((prev) => prev.map((p) => (p.imu === updated.imu ? updated : p)));
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: updated.imu,
      acteurNom: `${updated.prenom} ${updated.nom}`,
      acteurRole: 'Patient',
      mode: 'MISE_A_JOUR_QR',
      motif: auditReason,
    });
    if (!isOffline && isFirebaseActive && firebaseUser && session) {
      await fsUpdatePatient(session.role, updated, establishment);
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-PAT-${Date.now()}`,
        type: 'PATIENT_UPDATE',
        payload: updated,
        createdAt: new Date().toISOString(),
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleRegisterPatient(patientRecord: PatientRecord, isNew: boolean) {
    setPatients((prev) => {
      const exists = prev.some((p) => p.imu === patientRecord.imu);
      return exists
        ? prev.map((p) => (p.imu === patientRecord.imu ? patientRecord : p))
        : [patientRecord, ...prev];
    });
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: patientRecord.imu,
      acteurNom: session?.displayName || 'Agent d’accueil',
      acteurRole: 'Agent d’accueil',
      mode: 'CREATION_PATIENT',
      motif: isNew
        ? 'Pré-enregistrement administratif d’un nouveau patient'
        : 'Mise à jour des informations administratives',
    });
    if (!isOffline && isFirebaseActive && firebaseUser && session) {
      if (isNew) {
        await fsCreatePatient(firebaseUser.uid, patientRecord, establishment);
      } else {
        await fsUpdatePatient(session.role, patientRecord, establishment);
      }
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-PAT-${Date.now()}`,
        type: isNew ? 'PATIENT_CREATE' : 'PATIENT_UPDATE',
        payload: patientRecord,
        createdAt: patientRecord.derniereMaj,
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleCreateAppointment(rdv: AppointmentRecord) {
    setAppointments((prev) => [rdv, ...prev]);
    if (!isOffline && isFirebaseActive && firebaseUser) {
      await fsCreateAppointment(firebaseUser.uid, rdv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-RDV-${Date.now()}`,
        type: 'APPOINTMENT_CREATE',
        payload: rdv,
        createdAt: new Date().toISOString(),
        etablissement: establishment,
        status: 'PENDING',
      },
    ]);
  }

  async function handleCreateOtp(patientImu: string) {
    const now = Date.now();
    const randomCode = String(Math.floor(100000 + Math.random() * 900000));
    if (!isOffline && isFirebaseActive && firebaseUser) {
      const prevActives = otps.filter(
        (o) => o.patientImu === patientImu && !o.revoked && !o.used,
      );
      for (const old of prevActives) {
        await fsRevokeOtp(old);
      }
      const newOtp: OtpConsent = {
        patientImu,
        code: randomCode,
        createdAt: now,
        expiresAt: now + 15 * 60 * 1000,
        revoked: false,
        used: false,
      };
      await fsCreateOtp(firebaseUser.uid, newOtp);
      return;
    }

    if (!isOffline && authToken) {
      try {
        const resp = await fetch('/api/otp/create', {
          method: 'POST',
          headers: buildAuthHeaders(),
          body: JSON.stringify({patientImu}),
        });
        if (resp.status === 401) {
          resetSessionOnExpiry();
          return;
        }
        if (resp.ok) {
          const {otp} = await resp.json();
          setOtps((prev) => [
            ...prev.map((o) => (o.patientImu === patientImu ? {...o, revoked: true} : o)),
            otp,
          ]);
          return;
        }
      } catch {
        // fallback offline
      }
    }
    const localOtp: OtpConsent = {
      patientImu,
      code: randomCode,
      createdAt: now,
      expiresAt: now + 15 * 60 * 1000,
      revoked: false,
      used: false,
    };
    setOtps((prev) => [
      ...prev.map((o) => (o.patientImu === patientImu ? {...o, revoked: true} : o)),
      localOtp,
    ]);
  }

  async function handleRevokeOtp(patientImu: string) {
    const targets = otps.filter((o) => o.patientImu === patientImu && !o.revoked && !o.used);
    setOtps((prev) => prev.map((o) => (o.patientImu === patientImu ? {...o, revoked: true} : o)));

    const pat = patients.find((p) => p.imu === patientImu);
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu,
      acteurNom: pat ? `${pat.prenom} ${pat.nom}` : patientImu,
      acteurRole: 'Patient',
      mode: 'REVOCATION_OTP',
      motif: 'Révocation manuelle du code d’autorisation par le patient',
    });

    if (!isOffline && isFirebaseActive && firebaseUser) {
      for (const t of targets) {
        await fsRevokeOtp(t);
      }
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }

    if (!isOffline && authToken) {
      try {
        await fetch('/api/otp/revoke', {
          method: 'POST',
          headers: buildAuthHeaders(),
          body: JSON.stringify({patientImu}),
        });
      } catch {
        // already revoked locally
      }
    }
    await pushOrQueue([auditItem]);
  }

  async function handleVerifyOtp(
    patientImu: string,
    code: string,
  ): Promise<{valid: boolean; error?: string}> {
    const trimmed = code.trim();
    if (!isOffline && isFirebaseActive && firebaseUser) {
      const now = Date.now();
      const match = otps.find(
        (o) =>
          o.patientImu === patientImu &&
          o.code === trimmed &&
          !o.revoked &&
          !o.used &&
          o.expiresAt > now,
      );
      if (!match) {
        return {
          valid: false,
          error: 'Code d’autorisation invalide, expiré ou annulé par le patient.',
        };
      }
      const motif = 'Consultation du dossier autorisée par le patient (OTP)';
      const {event: auditEv} = await appendAuditEvent({
        patientImu,
        acteurNom: session?.displayName || 'Médecin consultant',
        acteurRole: 'Médecin',
        mode: 'OTP',
        motif,
      });
      await fsGrantDoctorAccessAtomic({
        uid: firebaseUser.uid,
        doctorEmail: firebaseUser.email || session?.identifier || 'medecin@dmu.bj',
        patientImu,
        mode: 'OTP',
        motif,
        auditEvent: auditEv,
        consumedOtp: match,
      });
      return {valid: true};
    }

    if (!isOffline && authToken) {
      try {
        const resp = await fetch('/api/otp/verify', {
          method: 'POST',
          headers: buildAuthHeaders(),
          body: JSON.stringify({patientImu, code: trimmed}),
        });
        if (resp.status === 401) {
          resetSessionOnExpiry();
          return {valid: false, error: 'Session expirée. Veuillez vous reconnecter.'};
        }
        const data = await resp.json();
        if (resp.ok && data.valid) {
          setOtps((prev) =>
            prev.map((o) =>
              o.patientImu === patientImu && o.code === trimmed ? {...o, used: true} : o,
            ),
          );
          const {syncItem: auditItem} = await appendAuditEvent({
            patientImu,
            acteurNom: session?.displayName || 'Médecin consultant',
            acteurRole: 'Médecin',
            mode: 'OTP',
            motif: 'Consultation du dossier autorisée par le patient',
          });
          await pushOrQueue([auditItem]);
          return {valid: true};
        }
        return {valid: false, error: data.error};
      } catch {
        // fall through to local OTP check
      }
    }

    const now = Date.now();
    const match = otps.find(
      (o) =>
        o.patientImu === patientImu &&
        o.code === trimmed &&
        !o.revoked &&
        !o.used &&
        o.expiresAt > now,
    );
    if (!match) {
      return {
        valid: false,
        error: 'Code d’autorisation invalide, expiré ou annulé par le patient.',
      };
    }
    setOtps((prev) =>
      prev.map((o) =>
        o.patientImu === patientImu && o.code === trimmed ? {...o, used: true} : o,
      ),
    );
    const {syncItem: auditItem} = await appendAuditEvent({
      patientImu,
      acteurNom: session?.displayName || 'Médecin consultant',
      acteurRole: 'Médecin',
      mode: 'OTP',
      motif: 'Consultation du dossier autorisée par le patient (hors-ligne)',
    });
    await pushOrQueue([auditItem]);
    return {valid: true};
  }

  async function handleCreateEpisode(episode: CareEpisode, auditActor: string) {
    setEpisodes((prev) => [episode, ...prev]);
    setSelectedEpisodeId(episode.id);
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: episode.patientImu,
      acteurNom: auditActor,
      acteurRole: 'Agent d’accueil',
      mode: 'QR_OFFLINE',
      motif: `Accueil et orientation (${episode.priorite === 'URGENCE_VITALE' ? 'Urgence vitale' : 'Circuit standard'})`,
    });
    if (!isOffline && isFirebaseActive && firebaseUser) {
      await fsCreateEpisode(firebaseUser.uid, episode);
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-EP-${Date.now()}`,
        type: 'TRIAGE_EPISODE',
        payload: episode,
        createdAt: episode.arriveeAt,
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleSaveVitals(vitals: VitalsEntry) {
    setEpisodes((prev) =>
      prev.map((ep) =>
        ep.id === vitals.episodeId
          ? {
              ...ep,
              vitals,
              statut:
                ep.statut === 'ATTENTE_CONSTANTES' || ep.statut === 'TRIAGE'
                  ? 'ATTENTE_MEDECIN'
                  : ep.statut,
            }
          : ep,
      ),
    );
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: vitals.patientImu,
      acteurNom: vitals.infirmierNom,
      acteurRole: 'Infirmier',
      mode: 'QR_OFFLINE',
      motif: `Constantes vitales saisies (TA ${vitals.taSystolique}/${vitals.taDiastolique}, SpO₂ ${vitals.spo2}%)`,
    });
    if (!isOffline && isFirebaseActive && firebaseUser) {
      await fsRecordVitals(vitals.episodeId, vitals, 'ATTENTE_MEDECIN');
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-VIT-${Date.now()}`,
        type: 'VITALS',
        payload: vitals,
        createdAt: vitals.recordedAt,
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleLogBreakGlass(patientImu: string, doctorName: string, reason: string) {
    if (!isOffline && authToken) {
      try {
        const resp = await fetch('/api/access-grants/break-glass', {
          method: 'POST',
          headers: buildAuthHeaders(),
          body: JSON.stringify({patientImu, motif: reason}),
        });
        if (resp.status === 401) {
          resetSessionOnExpiry();
          return;
        }
        if (resp.ok) {
          const stateResp = await fetch('/api/state', {headers: buildAuthHeaders()});
          if (stateResp.ok) {
            const data = await stateResp.json();
            if (Array.isArray(data.auditLogs)) setAuditLogs(data.auditLogs);
          }
          return;
        }
      } catch {
        // fallback queued audit when temporarily unreachable
      }
    }
    const {syncItem: auditItem} = await appendAuditEvent({
      patientImu,
      acteurNom: doctorName,
      acteurRole: 'Médecin',
      mode: 'BRIS_DE_GLACE',
      motif: reason,
    });
    await pushOrQueue([auditItem]);
  }

  async function handleSaveConsultation(
    consultation: ConsultationEntry,
    updatedPatient: PatientRecord,
  ) {
    setEpisodes((prev) =>
      prev.map((ep) =>
        ep.id === consultation.episodeId ? {...ep, consultation, statut: 'CLOTURE'} : ep,
      ),
    );
    setPatients((prev) =>
      prev.map((p) => (p.imu === updatedPatient.imu ? updatedPatient : p)),
    );
    // Immediately create local pending lab orders for requested exams
    if (consultation.examensDemandes.length > 0) {
      setLabResults((prev) => {
        const next = [...prev];
        for (const exam of consultation.examensDemandes) {
          if (
            !next.some(
              (l) => l.episodeId === consultation.episodeId && l.examen === exam,
            )
          ) {
            next.unshift({
              id: `LAB-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
              episodeId: consultation.episodeId,
              patientImu: consultation.patientImu,
              examen: exam,
              categorie:
                exam.toLowerCase().includes('radio') || exam.toLowerCase().includes('ecg')
                  ? 'Imagerie'
                  : 'Biologie',
              statut: 'Demandé',
              demandePar: consultation.medecinNom,
              demandeAt: consultation.recordedAt,
            });
          }
        }
        return next;
      });
    }

    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: updatedPatient.imu,
      acteurNom: consultation.medecinNom,
      acteurRole: 'Médecin',
      mode: 'MISE_A_JOUR_QR',
      motif: `Consultation médicale enregistrée (${consultation.diagnostic})`,
    });
    if (!isOffline && isFirebaseActive && firebaseUser && session) {
      await fsCloseConsultation(firebaseUser.uid, consultation.episodeId, consultation);
      await fsUpdatePatient(session.role, updatedPatient, establishment);
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-CONS-${Date.now()}`,
        type: 'CONSULTATION',
        payload: consultation,
        createdAt: consultation.recordedAt,
        etablissement: establishment,
        status: 'PENDING',
      },
      {
        id: `SYNC-PAT-${Date.now() + 1}`,
        type: 'PATIENT_UPDATE',
        payload: updatedPatient,
        createdAt: updatedPatient.derniereMaj,
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleSubmitLabResult(updatedLab: LabExamResult) {
    setLabResults((prev) => prev.map((l) => (l.id === updatedLab.id ? updatedLab : l)));
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: updatedLab.patientImu,
      acteurNom: updatedLab.laborantinNom || 'Laboratoire',
      acteurRole: 'Laborantin',
      mode: 'RESULTAT_LABO',
      motif: `Résultat déposé pour l’examen : ${updatedLab.examen}`,
    });
    if (!isOffline && isFirebaseActive && firebaseUser) {
      await fsSaveLabResult(firebaseUser.uid, updatedLab);
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-LAB-${Date.now()}`,
        type: 'LAB_RESULT',
        payload: updatedLab,
        createdAt: updatedLab.resultatAt || new Date().toISOString(),
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleDispensePharmacy(
    episodeId: string,
    delivrance: PharmacyDispensation,
  ) {
    const ep = episodes.find((e) => e.id === episodeId);
    if (!ep || !ep.consultation) return;
    setEpisodes((prev) =>
      prev.map((e) =>
        e.id === episodeId && e.consultation
          ? {...e, consultation: {...e.consultation, delivrancePharmacie: delivrance}}
          : e,
      ),
    );
    const {event: auditEv, syncItem: auditItem} = await appendAuditEvent({
      patientImu: ep.patientImu,
      acteurNom: delivrance.pharmacienNom || 'Pharmacien',
      acteurRole: 'Pharmacien',
      mode: 'DELIVRANCE_PHARMACIE',
      motif: `Délivrance de l’ordonnance confirmée (${delivrance.officine})`,
    });
    if (!isOffline && isFirebaseActive && firebaseUser) {
      await fsDispensePharmacy(ep, delivrance);
      await fsAppendAuditLog(firebaseUser.uid, auditEv);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-PHARM-${Date.now()}`,
        type: 'PHARMACY_DISPENSE',
        payload: {episodeId, delivrance},
        createdAt: delivrance.delivreAt || new Date().toISOString(),
        etablissement: establishment,
        status: 'PENDING',
      },
      auditItem,
    ]);
  }

  async function handleUpsertStaff(staffMember: StaffAccount, _isNew: boolean) {
    setStaff((prev) => {
      const exists = prev.some((s) => s.identifiant === staffMember.identifiant);
      return exists
        ? prev.map((s) => (s.identifiant === staffMember.identifiant ? staffMember : s))
        : [staffMember, ...prev];
    });
    if (!isOffline && isFirebaseActive && firebaseUser) {
      await fsUpsertStaff(firebaseUser.uid, staffMember);
      return;
    }
    await pushOrQueue([
      {
        id: `SYNC-STF-${Date.now()}`,
        type: 'STAFF_UPSERT',
        payload: staffMember,
        createdAt: new Date().toISOString(),
        etablissement: establishment,
        status: 'PENDING',
      },
    ]);
  }

  const activeOtpForSelected = useMemo(() => {
    const matches = otps.filter((o) => o.patientImu === selectedImu);
    return matches.length > 0 ? matches[matches.length - 1] : null;
  }, [otps, selectedImu]);

  const waitingNurseCount = episodes.filter(
    (e) => e.statut === 'ATTENTE_CONSTANTES' || e.statut === 'TRIAGE',
  ).length;
  const waitingDoctorCount = episodes.filter(
    (e) => e.statut === 'ATTENTE_MEDECIN' || e.statut === 'EN_CONSULTATION',
  ).length;
  const pendingLabCount = labResults.filter((l) => l.statut === 'Demandé').length;
  const pendingPharmacyCount = episodes.filter(
    (e) =>
      Boolean(e.consultation && e.consultation.ordonnance.length > 0) &&
      !e.consultation?.delivrancePharmacie?.delivre,
  ).length;

  const allNavItems: Array<{
    id: ActiveStation;
    label: string;
    icon: typeof QrCode;
    count?: number;
  }> = [
    {id: 'patient', label: 'Mon Espace Patient', icon: QrCode},
    {id: 'triage', label: 'Accueil & Tri', icon: ScanLine},
    {id: 'nurse', label: 'Poste Infirmier', icon: Activity, count: waitingNurseCount},
    {id: 'doctor', label: 'Espace Médecin', icon: Stethoscope, count: waitingDoctorCount},
    {id: 'lab', label: 'Laboratoire', icon: FlaskConical, count: pendingLabCount},
    {id: 'pharmacy', label: 'Pharmacie', icon: Pill, count: pendingPharmacyCount},
    {id: 'admin', label: 'Administration', icon: Building2},
    {id: 'verify', label: 'Vérifier une carte', icon: ShieldCheck},
  ];

  const navItems = useMemo(() => {
    if (!session) return [];
    const allowed = new Set(ROLE_ALLOWED_STATIONS[session.role]);
    return allNavItems.filter((item) => allowed.has(item.id));
  }, [session, waitingNurseCount, waitingDoctorCount, pendingLabCount, pendingPharmacyCount]);

  function handleAuthenticated(nextSession: AuthSession, token: string | null) {
    setAuthToken(token);
    setSession(nextSession);
    setEstablishment(nextSession.establishment);
    setStationHistory([]);
    if (nextSession.role === 'patient') {
      setSelectedImu(nextSession.identifier);
    }
    navigateView('app', nextSession.defaultStation);
  }

  async function handleLogout() {
    if (session?.authMode === 'preregistered' && authToken && !isOffline) {
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: {Authorization: `Bearer ${authToken}`},
        });
      } catch {
        // ignore network error on logout
      }
    }
    if (session?.authMode === 'firebase') {
      try {
        await signOut(auth);
      } catch {
        // ignore
      }
    }
    seededUidRef.current = null;
    setAuthToken(null);
    setSession(null);
    setStationHistory([]);
    setPatients([]);
    setStaff([]);
    setEpisodes([]);
    setLabResults([]);
    setAppointments([]);
    setAuditLogs([]);
    setOtps([]);
    setSyncQueue([]);
    clearLocalCache();
    navigateView('landing');
  }

  if (viewMode === 'landing') {
    return (
      <LandingPage
        onOpenLogin={() => navigateView('login')}
        onOpenPublicVerify={() => {
          setVerifyOrigin('landing');
          navigateView('public_verify');
        }}
        activeSessionName={session?.displayName}
        onResumeSession={
          session ? () => navigateView('app', session.defaultStation) : undefined
        }
      />
    );
  }

  if (viewMode === 'login') {
    return (
      <LoginPage
        establishments={ESTABLISHMENTS}
        isOffline={isOffline}
        onBackToHome={() => navigateView('landing')}
        onOpenPublicVerify={() => {
          setVerifyOrigin('login');
          navigateView('public_verify');
        }}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (viewMode === 'public_verify') {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
          <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6">
            <button
              type="button"
              onClick={() => navigateView(verifyOrigin)}
              aria-label={verifyOrigin === 'login' ? 'Retour à la connexion' : 'Retour à l’accueil'}
              title={verifyOrigin === 'login' ? 'Retour à la connexion' : 'Retour à l’accueil'}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 sm:px-3 sm:py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              <span className="hidden sm:inline">
                {verifyOrigin === 'login' ? 'Retour à la connexion' : 'Retour à l’accueil'}
              </span>
            </button>
            <span className="font-display text-sm font-bold text-slate-900 whitespace-nowrap">
              DMU Portable Bénin
            </span>
            {session ? (
              <button
                type="button"
                onClick={() => navigateView('app', session.defaultStation)}
                className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
              >
                Mon espace
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigateView('login')}
                className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
              >
                Se connecter
              </button>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-[1280px] p-6 sm:p-8">
          <VerificationFhirWorkspace patients={patients} />
        </main>
      </div>
    );
  }

  const canGoBackStation =
    stationHistory.length > 0 || (session !== null && station !== session.defaultStation);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 border-r border-slate-200 bg-white flex flex-col justify-between transition-transform duration-150 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5">
            <button
              type="button"
              onClick={() => navigateView('landing')}
              className="font-display text-base font-bold tracking-tight text-slate-900 hover:text-teal-800 transition-colors whitespace-nowrap"
              title="Retour à l’accueil du site"
            >
              DMU Portable Bénin
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden rounded-md p-1 text-slate-500 hover:bg-slate-100"
              aria-label="Fermer le menu"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = station === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchStation(item.id)}
                  className={`w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums ${
                        active ? 'text-teal-100' : 'text-slate-500'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Connectivity + Account Info */}
        <div className="border-t border-slate-200 p-4 space-y-3 bg-slate-50/70">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700">Connexion réseau</span>
            <span className={`font-semibold ${isOffline ? 'text-amber-700' : 'text-teal-700'}`}>
              {isOffline ? 'Hors-ligne' : 'En ligne'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setSimulatedOffline((v) => !v)}
            className={`w-full inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
              isOffline
                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {isOffline ? (
              <>
                <WifiOff className="h-3.5 w-3.5" />
                Rétablir le réseau
              </>
            ) : (
              <>
                <Wifi className="h-3.5 w-3.5 text-teal-700" />
                Simuler coupure réseau
              </>
            )}
          </button>

          {syncQueue.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span>En attente de synchronisation :</span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {syncQueue.length}
                </span>
              </div>
              <button
                type="button"
                disabled={isOffline || syncing}
                onClick={flushSyncQueue}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Synchronisation...' : 'Synchroniser maintenant'}
              </button>
            </div>
          )}

          {session && (
            <div className="border-t border-slate-200 pt-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-slate-900">
                    {session.displayName}
                  </p>
                  <p className="truncate font-mono text-[10px] text-slate-500">
                    {session.identifier}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => navigateView('landing')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Home className="h-3.5 w-3.5" />
                  Accueil
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[11px] font-semibold text-red-800 hover:bg-red-100"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Déconnexion
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-30 bg-slate-900/30 lg:hidden"
        />
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden rounded-md p-1.5 text-slate-600 hover:bg-slate-100"
              aria-label="Ouvrir la navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            {canGoBackStation && (
              <button
                type="button"
                onClick={handleStationBack}
                aria-label="Retour"
                title="Retour"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5 sm:px-2.5 sm:py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                <span className="hidden sm:inline">Retour</span>
              </button>
            )}
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="hidden sm:inline text-slate-500 whitespace-nowrap">
                DMU Portable Bénin
              </span>
              <span className="hidden sm:inline text-slate-300">/</span>
              <span className="font-semibold text-slate-900 truncate">
                {STATION_LABELS[station]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <select
              aria-label="Établissement actif"
              value={establishment}
              onChange={(e) => setEstablishment(e.target.value)}
              disabled={session?.role !== 'admin_national'}
              className="hidden md:block rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 disabled:opacity-70 focus:border-teal-600 focus:outline-none"
            >
              {ESTABLISHMENTS.map((est) => (
                <option key={est} value={est}>
                  {est}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setSimulatedOffline((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                isOffline
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {isOffline ? (
                <WifiOff className="h-3.5 w-3.5" />
              ) : (
                <Wifi className="h-3.5 w-3.5 text-teal-700" />
              )}
              <span>{isOffline ? 'Mode hors-ligne' : 'Réseau actif'}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 mx-auto w-full max-w-[1320px] p-4 sm:p-8">
          {loading && patients.length === 0 ? (
            <div className="space-y-4 py-8">
              <div className="h-8 w-72 rounded bg-slate-200 animate-pulse" />
              <div className="h-64 w-full rounded-xl bg-slate-200 animate-pulse" />
            </div>
          ) : (
            <>
              {station === 'patient' && (
                <PatientWorkspace
                  patients={patients}
                  selectedImu={selectedImu}
                  onSelectImu={setSelectedImu}
                  canSwitchPatient={session?.role === 'admin_national'}
                  signedQr={signedQr}
                  activeOtp={activeOtpForSelected}
                  episodes={episodes}
                  labResults={labResults}
                  appointments={appointments}
                  auditLogs={auditLogs}
                  authToken={authToken}
                  isOffline={isOffline}
                  onUpdatePatientProfile={handleUpdatePatientProfile}
                  onCreateOtp={handleCreateOtp}
                  onRevokeOtp={handleRevokeOtp}
                />
              )}

              {station === 'triage' && (
                <TriageWorkspace
                  patients={patients}
                  appointments={appointments}
                  establishment={establishment}
                  actorName={session?.displayName || 'Agent d’accueil'}
                  isOffline={isOffline}
                  onCreateEpisode={handleCreateEpisode}
                  onRegisterPatient={handleRegisterPatient}
                  onCreateAppointment={handleCreateAppointment}
                  onGoToNurse={
                    session?.role === 'infirmier' || session?.role === 'medecin'
                      ? (epId) => {
                          setSelectedEpisodeId(epId);
                          switchStation('nurse');
                        }
                      : undefined
                  }
                />
              )}

              {station === 'nurse' && (
                <NurseWorkspace
                  episodes={episodes}
                  patients={patients}
                  selectedEpisodeId={selectedEpisodeId}
                  actorName={session?.displayName || 'Infirmier de garde'}
                  onSelectEpisode={setSelectedEpisodeId}
                  isOffline={isOffline}
                  onSaveVitals={handleSaveVitals}
                  onGoToDoctor={
                    session?.role === 'medecin'
                      ? (epId) => {
                          setSelectedEpisodeId(epId);
                          switchStation('doctor');
                        }
                      : undefined
                  }
                />
              )}

              {station === 'doctor' && (
                <DoctorWorkspace
                  episodes={episodes}
                  patients={patients}
                  labResults={labResults}
                  appointments={appointments}
                  selectedEpisodeId={selectedEpisodeId}
                  onSelectEpisode={setSelectedEpisodeId}
                  establishment={establishment}
                  doctorName={session?.displayName || 'Dr. Rodrigue Zinsou'}
                  isOffline={isOffline}
                  onVerifyOtp={handleVerifyOtp}
                  onLogBreakGlass={handleLogBreakGlass}
                  onSaveConsultation={handleSaveConsultation}
                />
              )}

              {station === 'lab' && (
                <LabWorkspace
                  labResults={labResults}
                  patients={patients}
                  actorName={session?.displayName || 'Laborantin'}
                  authToken={authToken}
                  isOffline={isOffline}
                  onSubmitLabResult={handleSubmitLabResult}
                  onRefreshState={async () => {
                    if (!authToken) return;
                    const r = await fetch('/api/state', {headers: buildAuthHeaders()});
                    if (r.ok) {
                      const d = await r.json();
                      setLabResults(d.labResults || []);
                      setAuditLogs(d.auditLogs || []);
                    }
                  }}
                />
              )}

              {station === 'pharmacy' && (
                <PharmacyWorkspace
                  episodes={episodes}
                  patients={patients}
                  actorName={session?.displayName || 'Dr. Marius Soglo'}
                  establishment={establishment}
                  isOffline={isOffline}
                  onDispensePharmacy={handleDispensePharmacy}
                />
              )}

              {station === 'admin' && (
                <AdminWorkspace
                  role={
                    session?.role === 'admin_national'
                      ? 'admin_national'
                      : 'admin_etablissement'
                  }
                  establishments={ESTABLISHMENTS}
                  activeEstablishment={establishment}
                  staff={staff}
                  patients={patients}
                  episodes={episodes}
                  labResults={labResults}
                  auditLogs={auditLogs}
                  authToken={authToken}
                  onUpsertStaff={handleUpsertStaff}
                />
              )}

              {station === 'verify' && (
                <VerificationFhirWorkspace patients={patients} />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
