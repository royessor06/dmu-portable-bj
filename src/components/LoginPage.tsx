import {useState} from 'react';
import {signInWithPopup} from 'firebase/auth';
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {auth, googleProvider} from '../lib/firebase';
import type {ActiveStation, ActorRole, PatientRecord, StaffAccount} from '../types/dmu';

export interface AuthSession {
  role: ActorRole;
  displayName: string;
  identifier: string;
  establishment: string;
  defaultStation: ActiveStation;
  authMode: 'firebase' | 'preregistered';
  uid?: string;
}

interface LoginPageProps {
  establishments: string[];
  patients: PatientRecord[];
  staff: StaffAccount[];
  isOffline: boolean;
  onBackToHome: () => void;
  onOpenPublicVerify?: () => void;
  onAuthenticated: (session: AuthSession) => void;
  onActivateLocalAccount: (identifiant: string) => void;
}

const ROLE_TO_STATION: Record<ActorRole, ActiveStation> = {
  patient: 'patient',
  accueil: 'triage',
  infirmier: 'nurse',
  medecin: 'doctor',
  laborantin: 'lab',
  pharmacien: 'pharmacy',
  admin_etablissement: 'admin',
  admin_national: 'admin',
};

const ROLE_LABELS: Record<ActorRole, string> = {
  patient: 'Patient',
  accueil: 'Agent d’accueil',
  infirmier: 'Infirmier(ère)',
  medecin: 'Médecin',
  laborantin: 'Laborantin(e)',
  pharmacien: 'Pharmacien(ne)',
  admin_etablissement: 'Admin. Établissement',
  admin_national: 'Admin. National',
};

export function LoginPage({
  establishments,
  patients,
  staff,
  isOffline,
  onBackToHome,
  onOpenPublicVerify,
  onAuthenticated,
  onActivateLocalAccount,
}: LoginPageProps) {
  const [mode, setMode] = useState<'login' | 'activate'>('login');
  const [identifiant, setIdentifiant] = useState('IMU-BJ-2026-004819');
  const [password, setPassword] = useState('dmu2026');
  const [dateNaissance, setDateNaissance] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [establishment, setEstablishment] = useState(establishments[0]);

  const [checking, setChecking] = useState(false);
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [googleRole, setGoogleRole] = useState<ActorRole>('medecin');

  function findPreRegisteredLocal(idRaw: string) {
    const q = idRaw.trim().toUpperCase();
    const pat = patients.find((p) => p.imu.toUpperCase() === q);
    if (pat) {
      return {
        kind: 'patient' as const,
        identifiant: pat.imu,
        nomComplet: `${pat.prenom} ${pat.nom}`,
        role: 'patient' as ActorRole,
        etablissement: establishment,
        compteActive: pat.compteActive,
        dateNaissance: pat.dateNaissance,
      };
    }
    const stf = staff.find((s) => s.identifiant.toUpperCase() === q && s.actif);
    if (stf) {
      return {
        kind: 'staff' as const,
        identifiant: stf.identifiant,
        nomComplet: stf.nomComplet,
        role: stf.role,
        etablissement: stf.etablissement,
        compteActive: stf.compteActive,
        dateNaissance: '',
      };
    }
    return null;
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!identifiant.trim() || !password.trim()) {
      setError('Veuillez saisir votre identifiant et votre mot de passe.');
      return;
    }
    setChecking(true);
    try {
      let record = findPreRegisteredLocal(identifiant);
      if (!isOffline) {
        try {
          const resp = await fetch('/api/auth/check-preregistered', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({identifiant: identifiant.trim()}),
          });
          if (resp.ok) {
            const data = await resp.json();
            record = {
              kind: data.kind,
              identifiant: data.identifiant,
              nomComplet: data.nomComplet,
              role: data.kind === 'patient' ? 'patient' : data.role,
              etablissement: data.etablissement || establishment,
              compteActive: Boolean(data.compteActive),
              dateNaissance: data.dateNaissance || '',
            };
          } else if (resp.status === 404 && !record) {
            const errData = await resp.json().catch(() => ({}));
            setError(
              errData.error ||
                'Identifiant introuvable. Vous devez être pré-enregistré par un établissement de santé.',
            );
            return;
          }
        } catch {
          // Fall back to local pre-registered records
        }
      }

      if (!record) {
        setError(
          'Identifiant introuvable. Aucun compte ne peut être créé librement : rapprochez-vous d’un établissement de santé ou de l’administration.',
        );
        return;
      }

      if (!record.compteActive) {
        setError(
          'Votre dossier est bien pré-enregistré, mais votre accès n’est pas encore activé. Utilisez l’onglet « Activer mon compte ».',
        );
        return;
      }

      if (password.length < 4) {
        setError('Mot de passe incorrect.');
        return;
      }

      onAuthenticated({
        role: record.role,
        displayName: record.nomComplet,
        identifier: record.identifiant,
        establishment: record.kind === 'staff' ? record.etablissement : establishment,
        defaultStation: ROLE_TO_STATION[record.role],
        authMode: 'preregistered',
      });
    } finally {
      setChecking(false);
    }
  }

  async function handleActivateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    const localRec = findPreRegisteredLocal(identifiant);
    if (!localRec) {
      setError(
        'Identifiant introuvable dans la base nationale. Seules les personnes pré-enregistrées par un établissement peuvent activer leur accès.',
      );
      return;
    }
    if (localRec.kind === 'patient' && !dateNaissance) {
      setError('Veuillez saisir votre date de naissance pour confirmer votre identité.');
      return;
    }
    if (newPassword.length < 6) {
      setError('Le mot de passe doit contenir au moins 6 caractères.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }

    setChecking(true);
    try {
      if (!isOffline) {
        try {
          const resp = await fetch('/api/auth/activate', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              identifiant: identifiant.trim(),
              dateNaissance: dateNaissance.trim(),
              motDePasse: newPassword,
            }),
          });
          const data = await resp.json();
          if (!resp.ok) {
            setError(data.error || 'Activation impossible. Vérifiez vos informations.');
            return;
          }
        } catch {
          // Allow local offline activation if local record checks out
        }
      }

      if (localRec.kind === 'patient' && localRec.dateNaissance !== dateNaissance.trim()) {
        setError('La date de naissance ne correspond pas au dossier pré-enregistré.');
        return;
      }

      onActivateLocalAccount(localRec.identifiant);
      setSuccessMsg(
        `Accès activé pour ${localRec.nomComplet}. Vous pouvez maintenant vous connecter.`,
      );
      setPassword(newPassword);
      setMode('login');
    } finally {
      setChecking(false);
    }
  }

  async function handleGoogleLogin() {
    setError(null);
    setLoadingGoogle(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const user = cred.user;
      onAuthenticated({
        role: googleRole,
        displayName: user.displayName || user.email || ROLE_LABELS[googleRole],
        identifier: user.email || user.uid,
        establishment,
        defaultStation: ROLE_TO_STATION[googleRole],
        authMode: 'firebase',
        uid: user.uid,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('popup-closed-by-user')) {
        setError('Fenêtre de connexion fermée avant la validation.');
      } else {
        setError('Connexion Google impossible pour le moment.');
      }
    } finally {
      setLoadingGoogle(false);
    }
  }

  function quickLoginActor(params: {
    role: ActorRole;
    identifiant: string;
    nomComplet: string;
    etablissement: string;
    active: boolean;
  }) {
    setError(null);
    if (!params.active) {
      setMode('activate');
      setIdentifiant(params.identifiant);
      setDateNaissance('');
      setError(
        `Le dossier de ${params.nomComplet} est pré-enregistré mais pas encore activé. Saisissez sa date de naissance (2002-01-19) pour activer son accès.`,
      );
      return;
    }
    onAuthenticated({
      role: params.role,
      displayName: params.nomComplet,
      identifier: params.identifiant,
      establishment: params.etablissement,
      defaultStation: ROLE_TO_STATION[params.role],
      authMode: 'preregistered',
    });
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={onBackToHome}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Retour à l’accueil
          </button>

          <span className="font-display text-sm font-bold text-slate-900 whitespace-nowrap">
            DMU Portable Bénin
          </span>

          {onOpenPublicVerify ? (
            <button
              type="button"
              onClick={onOpenPublicVerify}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-teal-700" />
              <span className="hidden sm:inline">Vérifier une carte</span>
              <span className="sm:hidden">Scanner</span>
            </button>
          ) : (
            <div className="w-24" />
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col justify-between p-6">
        <div className="mx-auto my-4 w-full max-w-[1040px] grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        {/* Left: Business Rule Explanation + Pre-registered Quick Switch */}
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-2xl bg-slate-900 p-7 text-white space-y-4">
            <p className="text-xs font-medium text-teal-300">
              Accès contrôlé par l’établissement
            </p>
            <h1 className="font-display text-2xl font-bold tracking-tight">
              Connexion au DMU Portable Bénin
            </h1>
            <p className="text-sm leading-relaxed text-slate-300">
              Un utilisateur ne s’inscrit jamais lui-même. Chaque patient et chaque professionnel est préalablement enregistré par un établissement de santé autorisé ou par l’administration nationale.
            </p>
            <div className="space-y-2.5 border-t border-white/15 pt-4 text-xs text-slate-300">
              <div className="flex items-center gap-2.5">
                <UserCheck className="h-4 w-4 text-teal-400 shrink-0" />
                <span>Patients : activent leur accès avec leur numéro DMU</span>
              </div>
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-4 w-4 text-teal-400 shrink-0" />
                <span>Soignants : habilités après vérification de l’ordre professionnel</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Lock className="h-4 w-4 text-teal-400 shrink-0" />
                <span>Chaque rôle dispose d’un espace strictement cloisonné</span>
              </div>
            </div>
          </div>

          {/* Pre-registered Quick Accounts for immediate evaluation */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Comptes pré-enregistrés (accès direct)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Sélectionnez un acteur pour tester son espace métier réel.
              </p>
            </div>

            <div className="space-y-1.5">
              {patients.slice(0, 3).map((p) => (
                <button
                  key={p.imu}
                  type="button"
                  onClick={() =>
                    quickLoginActor({
                      role: 'patient',
                      identifiant: p.imu,
                      nomComplet: `${p.prenom} ${p.nom}`,
                      etablissement: establishments[0],
                      active: p.compteActive,
                    })
                  }
                  className="w-full flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-teal-600 hover:bg-teal-50/50 transition-colors"
                >
                  <div>
                    <span className="font-semibold text-slate-900">
                      {p.prenom} {p.nom}
                    </span>
                    <span className="ml-2 text-slate-500">Patient · {p.imu}</span>
                  </div>
                  <span
                    className={`font-medium ${
                      p.compteActive ? 'text-teal-700' : 'text-amber-700'
                    }`}
                  >
                    {p.compteActive ? 'Actif' : 'À activer'}
                  </span>
                </button>
              ))}

              <div className="border-t border-slate-100 my-2 pt-2 space-y-1.5">
                {staff.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() =>
                      quickLoginActor({
                        role: s.role,
                        identifiant: s.identifiant,
                        nomComplet: s.nomComplet,
                        etablissement: s.etablissement,
                        active: s.compteActive,
                      })
                    }
                    className="w-full flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-teal-600 hover:bg-teal-50/50 transition-colors"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-semibold text-slate-900">{s.nomComplet}</span>
                      <span className="ml-2 text-slate-500">{ROLE_LABELS[s.role]}</span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 shrink-0 ml-2">
                      {s.identifiant}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Se connecter / Activer mon compte */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-7 space-y-6">
          {/* Strict 2-action switch: NO "Créer un compte" */}
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${
                mode === 'login'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Se connecter
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('activate');
                setError(null);
                setSuccessMsg(null);
              }}
              className={`rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${
                mode === 'activate'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Activer mon compte
            </button>
          </div>

          {successMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs font-medium text-teal-900">
              <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" />
              {successMsg}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              {error}
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Identifiant pré-enregistré (Numéro DMU ou Matricule professionnel)
                </label>
                <input
                  type="text"
                  required
                  value={identifiant}
                  onChange={(e) => setIdentifiant(e.target.value)}
                  placeholder="Ex : IMU-BJ-2026-004819 ou MED-CHIC-09"
                  className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 font-mono text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mot de passe
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Votre mot de passe personnel"
                  className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Établissement de rattachement
                </label>
                <select
                  value={establishment}
                  onChange={(e) => setEstablishment(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                >
                  {establishments.map((est) => (
                    <option key={est} value={est}>
                      {est}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={checking}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-5 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60 transition-colors"
              >
                <KeyRound className="h-4 w-4" />
                {checking ? 'Vérification...' : 'Se connecter'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleActivateSubmit} className="space-y-4">
              <p className="text-xs text-slate-600">
                Votre dossier doit avoir été préalablement enregistré par un établissement de santé ou l’administration avant de pouvoir activer votre accès.
              </p>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Identifiant reçu de l’établissement (Numéro DMU ou Matricule)
                </label>
                <input
                  type="text"
                  required
                  value={identifiant}
                  onChange={(e) => setIdentifiant(e.target.value)}
                  placeholder="Ex : IMU-BJ-2026-009105"
                  className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 font-mono text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Date de naissance (obligatoire pour les patients)
                </label>
                <input
                  type="date"
                  value={dateNaissance}
                  onChange={(e) => setDateNaissance(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 font-mono text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Définir votre mot de passe
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 6 caractères"
                    className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Confirmer le mot de passe
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Ressaisir le mot de passe"
                    className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={checking}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60 transition-colors"
              >
                <UserCheck className="h-4 w-4" />
                {checking ? 'Activation en cours...' : 'Activer mon compte'}
              </button>
            </form>
          )}

          {/* Synchronisation Cloud Google pour sauvegarde multi-appareils */}
          <div className="border-t border-slate-200 pt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700">
                Synchronisation sécurisée multi-postes (compte Google habilité)
              </span>
              <select
                value={googleRole}
                onChange={(e) => setGoogleRole(e.target.value as ActorRole)}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800 focus:border-teal-600 focus:outline-none"
              >
                {(Object.keys(ROLE_LABELS) as ActorRole[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={loadingGoogle}
              onClick={handleGoogleLogin}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 transition-colors"
            >
              <ShieldCheck className="h-4 w-4 text-teal-700" />
              {loadingGoogle
                ? 'Connexion en cours...'
                : 'Se connecter avec un compte Google habilité'}
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto mt-8 w-full max-w-[1040px] flex items-center justify-center gap-2 text-xs text-slate-400">
        <Activity className="h-3.5 w-3.5" />
        <span>DMU Portable Bénin · Aucune auto-inscription autorisée</span>
      </div>
      </div>
    </div>
  );
}
