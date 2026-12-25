import {useCallback, useEffect, useState} from 'react';
import {signInWithPopup, signOut} from 'firebase/auth';
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {resolveGoogleAuthorization} from '../lib/dmuFirestore';
import {auth, googleProvider} from '../lib/firebase';
import type {ActiveStation, ActorRole} from '../types/dmu';

export interface AuthSession {
  role: ActorRole;
  displayName: string;
  identifier: string;
  establishment: string;
  defaultStation: ActiveStation;
  authMode: 'firebase' | 'preregistered';
  uid?: string;
}

interface DirectoryEntry {
  kind: 'patient' | 'staff';
  identifiant: string;
  roleLabel: string;
  etablissement?: string;
  compteActive: boolean;
}

interface BootstrapStatus {
  envAdminConfigured: boolean;
  adminClaimed: boolean;
  needsFirstRunAdminSetup: boolean;
  directory: DirectoryEntry[];
}

interface LoginPageProps {
  establishments: string[];
  isOffline: boolean;
  onBackToHome: () => void;
  onOpenPublicVerify?: () => void;
  onAuthenticated: (session: AuthSession, authToken: string | null) => void;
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

export function LoginPage({
  establishments,
  isOffline,
  onBackToHome,
  onOpenPublicVerify,
  onAuthenticated,
}: LoginPageProps) {
  const [mode, setMode] = useState<'login' | 'activate'>('login');
  const [identifiant, setIdentifiant] = useState('');
  const [password, setPassword] = useState('');
  const [dateNaissance, setDateNaissance] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [establishment, setEstablishment] = useState(establishments[0]);

  // First-run National Admin inline setup (when DMU_ADMIN_PASSCODE env var is not set)
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');
  const [claimingAdmin, setClaimingAdmin] = useState(false);

  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const fetchBootstrapStatus = useCallback(async () => {
    if (isOffline) return;
    try {
      const resp = await fetch('/api/auth/bootstrap-status');
      if (resp.ok) {
        const data = (await resp.json()) as BootstrapStatus;
        setBootstrap(data);
      }
    } catch {
      // Server unreachable
    }
  }, [isOffline]);

  useEffect(() => {
    fetchBootstrapStatus();
  }, [fetchBootstrapStatus]);

  const isPatientIdentifier = identifiant.trim().toUpperCase().startsWith('IMU-');

  async function handleFirstRunAdminClaim(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (adminPassword.length < 8) {
      setError('Le mot de passe Administrateur National doit contenir au moins 8 caractères.');
      return;
    }
    if (adminPassword !== adminConfirm) {
      setError('Les deux mots de passe administrateur ne correspondent pas.');
      return;
    }
    setClaimingAdmin(true);
    try {
      const resp = await fetch('/api/auth/admin-claim', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({motDePasse: adminPassword}),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Configuration initiale impossible.');
        return;
      }
      setAdminPassword('');
      setAdminConfirm('');
      const role = data.session.role as ActorRole;
      onAuthenticated(
        {
          role,
          displayName: data.session.displayName,
          identifier: data.session.identifier,
          establishment: data.session.establishment,
          defaultStation: ROLE_TO_STATION[role],
          authMode: 'preregistered',
        },
        data.token,
      );
    } catch {
      setError('Serveur inaccessible. Vérifiez votre connexion réseau.');
    } finally {
      setClaimingAdmin(false);
    }
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!identifiant.trim() || !password) {
      setError('Veuillez saisir votre identifiant et votre mot de passe.');
      return;
    }
    if (isOffline) {
      setError('Une connexion réseau est requise pour ouvrir une nouvelle session sécurisée.');
      return;
    }
    setChecking(true);
    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifiant: identifiant.trim(),
          motDePasse: password,
          etablissement: establishment,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (data.code === 'NOT_ACTIVATED') {
          setMode('activate');
        }
        setError(data.error || 'Identifiant ou mot de passe incorrect.');
        return;
      }
      setPassword('');
      const role = data.session.role as ActorRole;
      onAuthenticated(
        {
          role,
          displayName: data.session.displayName,
          identifier: data.session.identifier,
          establishment: data.session.establishment,
          defaultStation: ROLE_TO_STATION[role],
          authMode: 'preregistered',
        },
        data.token,
      );
    } catch {
      setError('Impossible de joindre le serveur d’authentification.');
    } finally {
      setChecking(false);
    }
  }

  async function handleActivateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!identifiant.trim()) {
      setError('Veuillez saisir votre identifiant pré-enregistré.');
      return;
    }
    if (isPatientIdentifier && !dateNaissance) {
      setError('Veuillez saisir votre date de naissance pour confirmer votre identité.');
      return;
    }
    if (newPassword.length < 8) {
      setError('Le mot de passe doit contenir au moins 8 caractères.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    if (isOffline) {
      setError('Une connexion réseau est requise pour activer votre accès.');
      return;
    }

    setChecking(true);
    try {
      const resp = await fetch('/api/auth/activate', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifiant: identifiant.trim(),
          dateNaissance: dateNaissance.trim(),
          etablissement: establishment,
          motDePasse: newPassword,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Activation impossible. Vérifiez vos informations.');
        return;
      }
      setNewPassword('');
      setConfirmPassword('');
      setDateNaissance('');
      setPassword('');
      setSuccessMsg(
        `Accès activé pour ${data.identifiant}. Vous pouvez maintenant vous connecter avec le mot de passe que vous venez de définir.`,
      );
      setMode('login');
      await fetchBootstrapStatus();
    } catch {
      setError('Impossible de joindre le serveur pour l’activation.');
    } finally {
      setChecking(false);
    }
  }

  async function handleGoogleLogin() {
    setError(null);
    setSuccessMsg(null);
    if (isOffline) {
      setError('Connexion réseau requise pour l’authentification Google.');
      return;
    }
    setLoadingGoogle(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const idToken = await cred.user.getIdToken();
      const resp = await fetch('/api/auth/firebase-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.session) {
        await signOut(auth).catch(() => {});
        setError(
          data.error ||
            'Votre compte Google n’est pas encore habilité. Demandez à l’administration d’enregistrer votre adresse e-mail.',
        );
        return;
      }
      const role = data.session.role as ActorRole;
      onAuthenticated(
        {
          role,
          displayName: data.session.displayName,
          identifier: data.session.identifier,
          establishment: data.session.establishment,
          defaultStation: ROLE_TO_STATION[role],
          authMode: 'firebase',
          uid: cred.user.uid,
        },
        idToken,
      );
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

  function prefillDirectoryEntry(entry: DirectoryEntry) {
    setError(null);
    setSuccessMsg(null);
    setIdentifiant(entry.identifiant);
    setPassword('');
    setNewPassword('');
    setConfirmPassword('');
    if (entry.etablissement && establishments.includes(entry.etablissement)) {
      setEstablishment(entry.etablissement);
    }
    setMode(entry.compteActive ? 'login' : 'activate');
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={onBackToHome}
            aria-label="Retour à l’accueil"
            title="Retour à l’accueil"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 sm:px-3 sm:py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            <span className="hidden sm:inline">Retour à l’accueil</span>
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
          {/* Left: Business Rule Explanation + Non-PII Pre-registered Identifier Directory */}
          <div className="lg:col-span-5 space-y-6">
            <div className="rounded-2xl bg-slate-900 p-7 text-white space-y-4">
              <p className="text-xs font-medium text-teal-300">
                Accès contrôlé par l’établissement
              </p>
              <h1 className="font-display text-2xl font-bold tracking-tight">
                Connexion au DMU Portable Bénin
              </h1>
              <p className="text-sm leading-relaxed text-slate-300">
                Un utilisateur ne s’inscrit jamais lui-même. Chaque patient et chaque professionnel est préalablement enregistré par un établissement de santé autorisé ou par l’administration nationale, puis active son mot de passe personnel.
              </p>
              <div className="space-y-2.5 border-t border-white/15 pt-4 text-xs text-slate-300">
                <div className="flex items-center gap-2.5">
                  <UserCheck className="h-4 w-4 text-teal-400 shrink-0" />
                  <span>Patients : activent leur accès avec leur numéro DMU et date de naissance</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-teal-400 shrink-0" />
                  <span>Soignants : habilités par leur établissement avec rôle verrouillé</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <Lock className="h-4 w-4 text-teal-400 shrink-0" />
                  <span>Mots de passe personnels protégés côté serveur, sessions temporaires</span>
                </div>
              </div>
            </div>

            {/* Non-PII Pre-registered Identifiers (only pre-fills identifier, never bypasses password) */}
            {bootstrap && bootstrap.directory.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Identifiants pré-enregistrés
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cliquez sur un identifiant pour le pré-remplir, puis activez votre mot de passe personnel ou connectez-vous.
                  </p>
                </div>

                <div className="space-y-1.5">
                  {bootstrap.directory.map((entry) => (
                    <button
                      key={entry.identifiant}
                      type="button"
                      onClick={() => prefillDirectoryEntry(entry)}
                      className="w-full flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-teal-600 hover:bg-teal-50/50 transition-colors"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-mono font-semibold text-slate-900">
                          {entry.identifiant}
                        </span>
                        <span className="ml-2 text-slate-500">{entry.roleLabel}</span>
                      </div>
                      <span
                        className={`shrink-0 ml-2 font-medium ${
                          entry.compteActive ? 'text-teal-700' : 'text-amber-700'
                        }`}
                      >
                        {entry.compteActive ? 'Actif' : 'À activer'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right: First-run National Admin Setup (if unclaimed) + Login / Activate */}
          <div className="lg:col-span-7 space-y-6">
            {bootstrap?.needsFirstRunAdminSetup && (
              <form
                onSubmit={handleFirstRunAdminClaim}
                className="rounded-2xl border-2 border-teal-600 bg-teal-50/60 p-6 space-y-4"
              >
                <div className="flex items-start gap-3">
                  <ShieldAlert className="h-5 w-5 text-teal-800 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Initialisation unique — Administrateur National (ADM-NAT-01)
                    </h2>
                    <p className="text-xs text-slate-700 mt-0.5">
                      Aucun mot de passe administrateur n’est encore configuré. Définissez le mot de passe principal pour prendre en main l’administration nationale. Cette étape est verrouillée après validation.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Mot de passe Administrateur (8 car. min.)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="Définir un mot de passe robuste"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Confirmer le mot de passe
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={adminConfirm}
                      onChange={(e) => setAdminConfirm(e.target.value)}
                      placeholder="Ressaisir le mot de passe"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={claimingAdmin}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 transition-colors"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {claimingAdmin
                    ? 'Initialisation...'
                    : 'Définir le mot de passe Administrateur National et entrer'}
                </button>
              </form>
            )}

            <div className="rounded-2xl border border-slate-200 bg-white p-7 space-y-6">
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
                      Mot de passe personnel
                    </label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Saisissez votre mot de passe"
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
                    Votre dossier doit avoir été préalablement enregistré par un établissement de santé ou l’administration avant de pouvoir définir votre mot de passe personnel.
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
                      placeholder="Ex : IMU-BJ-2026-004819 ou MED-CHIC-09"
                      className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 font-mono text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  {isPatientIdentifier ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Date de naissance (vérification d’identité patient)
                      </label>
                      <input
                        type="date"
                        required
                        value={dateNaissance}
                        onChange={(e) => setDateNaissance(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 font-mono text-sm focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Établissement d’affectation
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
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Définir votre mot de passe (8 car. min.)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Minimum 8 caractères"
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
                        minLength={8}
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

              {/* Locked Google Sign-In: role is strictly determined by admin authorization in Firestore */}
              <div className="border-t border-slate-200 pt-5 space-y-2.5">
                <div className="space-y-0.5">
                  <p className="text-xs font-semibold text-slate-800">
                    Connexion multi-postes avec compte Google pré-habilité
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Votre rôle et votre établissement sont vérifiés automatiquement auprès de l’administration. Aucun choix libre de rôle n’est autorisé.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loadingGoogle}
                  onClick={handleGoogleLogin}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 transition-colors"
                >
                  <ShieldCheck className="h-4 w-4 text-teal-700" />
                  {loadingGoogle
                    ? 'Vérification de votre habilitation...'
                    : 'Se connecter avec mon compte Google habilité'}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="mx-auto mt-8 w-full max-w-[1040px] flex items-center justify-center gap-2 text-xs text-slate-400">
          <Activity className="h-3.5 w-3.5" />
          <span>DMU Portable Bénin · Aucune auto-inscription · Accès strictement vérifié</span>
        </div>
      </div>
    </div>
  );
}
