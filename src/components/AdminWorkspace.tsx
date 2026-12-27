import {useMemo, useState} from 'react';
import {
  BarChart3,
  Building2,
  CheckCircle2,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  ActorRole,
  AuditEventRecord,
  CareEpisode,
  LabExamResult,
  PatientRecord,
  StaffAccount,
} from '../types/dmu';

interface AdminWorkspaceProps {
  role: 'admin_etablissement' | 'admin_national';
  establishments: string[];
  activeEstablishment: string;
  staff: StaffAccount[];
  patients: PatientRecord[];
  episodes: CareEpisode[];
  labResults: LabExamResult[];
  auditLogs: AuditEventRecord[];
  authToken?: string | null;
  onUpsertStaff: (staffMember: StaffAccount, isNew: boolean) => Promise<void>;
}

type AdminTab = 'staff' | 'services' | 'stats' | 'audit';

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

export function AdminWorkspace({
  role,
  establishments,
  activeEstablishment,
  staff,
  patients,
  episodes,
  labResults,
  auditLogs,
  authToken,
  onUpsertStaff,
}: AdminWorkspaceProps) {
  const isNational = role === 'admin_national';
  const [tab, setTab] = useState<AdminTab>('staff');
  const [auditCheck, setAuditCheck] = useState<{
    valid: boolean;
    totalEntries: number;
    latestHash?: string;
    reason?: string | null;
  } | null>(null);
  const [checkingAudit, setCheckingAudit] = useState(false);

  const [dbEsts, setDbEsts] = useState<
    Array<{
      id: string;
      code: string;
      nom: string;
      type: string;
      departement: string;
      commune: string;
      activeStaffCount: number;
      services: Array<{id: string; nom: string; categorie: string}>;
    }>
  >([]);
  const [newEstCode, setNewEstCode] = useState('');
  const [newEstNom, setNewEstNom] = useState('');
  const [newEstCommune, setNewEstCommune] = useState('Cotonou');
  const [newSvcEstId, setNewSvcEstId] = useState('');
  const [newSvcNom, setNewSvcNom] = useState('');
  const [orgMessage, setOrgMessage] = useState<string | null>(null);
  const [orgError, setOrgError] = useState<string | null>(null);

  async function loadEstablishments() {
    if (!authToken) return;
    try {
      const resp = await fetch('/api/establishments', {
        headers: {Authorization: `Bearer ${authToken}`},
      });
      if (resp.ok) {
        const data = await resp.json();
        const list = Array.isArray(data.establishments) ? data.establishments : [];
        setDbEsts(list);
        if (!newSvcEstId && list[0]?.id) setNewSvcEstId(list[0].id);
      }
    } catch {
      // ignore
    }
  }

  async function handleVerifyAuditChain() {
    if (!authToken) return;
    setCheckingAudit(true);
    try {
      const resp = await fetch('/api/audit/verify', {
        headers: {Authorization: `Bearer ${authToken}`},
      });
      if (resp.ok) {
        setAuditCheck(await resp.json());
      }
    } finally {
      setCheckingAudit(false);
    }
  }

  async function handleCreateEstablishment(e: React.FormEvent) {
    e.preventDefault();
    if (!authToken) return;
    setOrgMessage(null);
    setOrgError(null);
    const resp = await fetch('/api/establishments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        code: newEstCode,
        nom: newEstNom,
        commune: newEstCommune,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setOrgError(data.error || 'Création impossible.');
      return;
    }
    setNewEstCode('');
    setNewEstNom('');
    setOrgMessage(`Établissement « ${data.establishment.nom} » créé.`);
    await loadEstablishments();
  }

  async function handleCreateService(e: React.FormEvent) {
    e.preventDefault();
    if (!authToken) return;
    setOrgMessage(null);
    setOrgError(null);
    const resp = await fetch('/api/services', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        establishmentId: newSvcEstId,
        nom: newSvcNom,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setOrgError(data.error || 'Ajout impossible.');
      return;
    }
    setNewSvcNom('');
    setOrgMessage(`Service « ${data.service.nom} » ajouté.`);
    await loadEstablishments();
  }

  const visibleStaff = useMemo(
    () =>
      isNational
        ? staff
        : staff.filter((s) => s.etablissement === activeEstablishment),
    [staff, isNational, activeEstablishment],
  );

  const visibleEpisodes = useMemo(
    () =>
      isNational
        ? episodes
        : episodes.filter((e) => e.etablissement === activeEstablishment),
    [episodes, isNational, activeEstablishment],
  );

  // New staff pre-registration form
  const [nomComplet, setNomComplet] = useState('');
  const [staffRole, setStaffRole] = useState<ActorRole>('medecin');
  const [service, setService] = useState('Médecine générale');
  const [etablissement, setEtablissement] = useState(activeEstablishment);
  const [numeroOrdre, setNumeroOrdre] = useState('');
  const [email, setEmail] = useState('');
  const [createdBanner, setCreatedBanner] = useState<string | null>(null);
  const [inviteIdentifiant, setInviteIdentifiant] = useState('');
  const [generatingInvite, setGeneratingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [issuedInvite, setIssuedInvite] = useState<{
    identifiant: string;
    targetKind: 'patient' | 'staff';
    code: string;
    expiresAt: string;
  } | null>(null);

  async function handleGenerateInvitation(targetIdentifiant: string) {
    if (!authToken) return;
    const cleaned = targetIdentifiant.trim().toUpperCase();
    if (!cleaned) return;
    setGeneratingInvite(true);
    setInviteError(null);
    setIssuedInvite(null);
    try {
      const resp = await fetch('/api/invitations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({identifiant: cleaned, ttlHours: 48}),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.invitation) {
        setInviteError(data.error || 'Impossible de générer le code d’invitation.');
        return;
      }
      setIssuedInvite({
        identifiant: data.invitation.identifiant,
        targetKind: data.invitation.targetKind,
        code: data.invitation.code,
        expiresAt: data.invitation.expiresAt,
      });
      setInviteIdentifiant('');
    } catch {
      setInviteError('Serveur inaccessible lors de la génération du code.');
    } finally {
      setGeneratingInvite(false);
    }
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    if (!nomComplet.trim()) return;
    const prefix =
      staffRole === 'medecin'
        ? 'MED'
        : staffRole === 'infirmier'
        ? 'INF'
        : staffRole === 'accueil'
        ? 'ACC'
        : staffRole === 'laborantin'
        ? 'LAB'
        : staffRole === 'pharmacien'
        ? 'PHARM'
        : 'ADM';
    const identifiant = `${prefix}-BJ-${String(Math.floor(100 + Math.random() * 899))}`;
    const normalizedEmail = email.trim().toLowerCase() || undefined;
    const member: StaffAccount = {
      id: `STF-${Date.now().toString().slice(-5)}`,
      identifiant,
      nomComplet: nomComplet.trim(),
      role: staffRole,
      etablissement: isNational ? etablissement : activeEstablishment,
      service: service.trim() || 'Service général',
      numeroOrdre: numeroOrdre.trim() || undefined,
      email: normalizedEmail,
      compteActive: false,
      actif: true,
    };
    await onUpsertStaff(member, true);
    setCreatedBanner(
      normalizedEmail
        ? `Compte pré-enregistré pour ${member.nomComplet} — Matricule : ${identifiant}. L’adresse ${normalizedEmail} est habilitée pour ce rôle.`
        : `Compte pré-enregistré pour ${member.nomComplet} — Matricule : ${identifiant}. Le professionnel devra activer son mot de passe depuis l’écran de connexion.`,
    );
    setNomComplet('');
    setNumeroOrdre('');
    setEmail('');
  }

  async function toggleStaffActive(member: StaffAccount) {
    await onUpsertStaff({...member, actif: !member.actif}, false);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {isNational
              ? 'Administration Nationale DMU Bénin'
              : `Administration Établissement — ${activeEstablishment}`}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {isNational
              ? 'Supervision nationale des établissements, gestion des habilitations et rapports d’activité.'
              : 'Gestion des comptes du personnel, organisation des services et suivi statistique de l’établissement.'}
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab('staff')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold ${
              tab === 'staff'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Personnel ({visibleStaff.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('services');
              loadEstablishments();
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold ${
              tab === 'services'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            {isNational ? 'Établissements' : 'Services'}
          </button>
          <button
            type="button"
            onClick={() => setTab('stats')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold ${
              tab === 'stats'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            Statistiques
          </button>
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold ${
              tab === 'audit'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Supervision des accès
          </button>
        </div>
      </div>

      {tab === 'staff' && (
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
          {/* Left: Pre-register new staff */}
          <form
            onSubmit={handleCreateStaff}
            className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900">
              Pré-enregistrer un professionnel autorisé
            </h2>
            <p className="text-xs text-slate-500">
              Seuls les comptes créés ici peuvent se connecter à la plateforme.
            </p>

            {createdBanner && (
              <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs font-medium text-teal-900">
                <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" />
                {createdBanner}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nom complet (avec titre)
              </label>
              <input
                type="text"
                required
                value={nomComplet}
                onChange={(e) => setNomComplet(e.target.value)}
                placeholder="Ex : Dr. Pascaline Hounkpatin"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Rôle / Habilitation
              </label>
              <select
                value={staffRole}
                onChange={(e) => setStaffRole(e.target.value as ActorRole)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="medecin">Médecin</option>
                <option value="infirmier">Infirmier(ère)</option>
                <option value="accueil">Agent d’accueil</option>
                <option value="laborantin">Laborantin(e)</option>
                <option value="pharmacien">Pharmacien(ne)</option>
                {isNational && (
                  <option value="admin_etablissement">Administrateur d’établissement</option>
                )}
              </select>
            </div>

            {isNational && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Établissement d’affectation
                </label>
                <select
                  value={etablissement}
                  onChange={(e) => setEtablissement(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                >
                  {establishments.map((est) => (
                    <option key={est} value={est}>
                      {est}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Service hospitalier
              </label>
              <input
                type="text"
                required
                value={service}
                onChange={(e) => setService(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Numéro d’ordre professionnel (si applicable)
              </label>
              <input
                type="text"
                value={numeroOrdre}
                onChange={(e) => setNumeroOrdre(e.target.value)}
                placeholder="Ex : ONMB-229-..."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Adresse e-mail Google professionnelle (optionnel)
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Ex : dr.hounkpatin@gmail.com"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Verrouille la connexion Google de cette adresse uniquement sur le rôle sélectionné.
              </p>
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <UserPlus className="h-4 w-4" />
              Habiliter et créer l’accès
            </button>
          </form>

          {/* Right: Invitations + Staff Table */}
          <div className="xl:col-span-7 space-y-6">
            {authToken && (
              <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Codes d’invitation à usage unique (personnel et patients)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Requis pour activer tout compte pré-enregistré. Stocké haché côté serveur, valable 48 h, usage unique.
                  </p>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleGenerateInvitation(inviteIdentifiant);
                  }}
                  className="flex flex-col sm:flex-row gap-2.5"
                >
                  <input
                    type="text"
                    required
                    value={inviteIdentifiant}
                    onChange={(e) => setInviteIdentifiant(e.target.value)}
                    placeholder="Matricule ou Numéro DMU (ex : IMU-BJ-... ou MED-...)"
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs focus:border-teal-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={generatingInvite}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                  >
                    {generatingInvite ? 'Génération...' : 'Générer un code'}
                  </button>
                </form>
                {inviteError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                    {inviteError}
                  </div>
                )}
                {issuedInvite && (
                  <div className="rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs text-teal-950 space-y-1">
                    <p className="font-semibold">
                      Code d’invitation unique généré pour{' '}
                      <span className="font-mono">{issuedInvite.identifiant}</span> (
                      {issuedInvite.targetKind === 'patient' ? 'Patient' : 'Personnel'}) :
                    </p>
                    <p className="font-mono text-base font-bold tracking-widest text-slate-900 select-all">
                      {issuedInvite.code}
                    </p>
                    <p className="text-[11px] text-teal-800">
                      À remettre directement au titulaire (affiché une seule fois). Expire le{' '}
                      {new Date(issuedInvite.expiresAt).toLocaleString('fr-FR')}.
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <h2 className="text-base font-semibold text-slate-900">
                Comptes professionnels enregistrés
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Matricule</th>
                      <th className="py-2 pr-3">Professionnel</th>
                      <th className="py-2 pr-3">Rôle &amp; Service</th>
                      <th className="py-2 pr-3">Statut</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleStaff.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {s.identifiant}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-semibold text-slate-900">{s.nomComplet}</div>
                          <div className="text-slate-500">{s.etablissement}</div>
                          {s.email && (
                            <div className="font-mono text-[11px] text-teal-700">{s.email}</div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-slate-800">{ROLE_LABELS[s.role]}</div>
                          <div className="text-slate-500">{s.service}</div>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <div
                            className={`font-semibold ${
                              s.actif ? 'text-teal-700' : 'text-red-700'
                            }`}
                          >
                            {s.actif ? 'Habilité' : 'Suspendu'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {s.compteActive ? 'Activé' : 'À activer'}
                          </div>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                          {authToken && s.actif && !s.compteActive && (
                            <button
                              type="button"
                              disabled={generatingInvite}
                              onClick={() => handleGenerateInvitation(s.identifiant)}
                              className="rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 font-medium text-teal-800 hover:bg-teal-100"
                            >
                              Inviter
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleStaffActive(s)}
                            className="rounded-md border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                          >
                            {s.actif ? 'Suspendre' : 'Réactiver'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'services' && (
        <div className="space-y-6">
          {(orgMessage || orgError) && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs font-medium ${
                orgError
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-teal-200 bg-teal-50 text-teal-900'
              }`}
            >
              {orgError || orgMessage}
            </div>
          )}

          {authToken && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {isNational && (
                <form
                  onSubmit={handleCreateEstablishment}
                  className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
                >
                  <h3 className="text-sm font-semibold text-slate-900">
                    Ajouter un établissement sanitaire
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <input
                      type="text"
                      required
                      value={newEstCode}
                      onChange={(e) => setNewEstCode(e.target.value)}
                      placeholder="Code (ex : HZ-PORTO)"
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      required
                      value={newEstNom}
                      onChange={(e) => setNewEstNom(e.target.value)}
                      placeholder="Nom de l’établissement"
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={newEstCommune}
                      onChange={(e) => setNewEstCommune(e.target.value)}
                      placeholder="Commune"
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800"
                  >
                    Créer l’établissement
                  </button>
                </form>
              )}

              <form
                onSubmit={handleCreateService}
                className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
              >
                <h3 className="text-sm font-semibold text-slate-900">
                  Ajouter un service hospitalier
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <select
                    value={newSvcEstId}
                    onChange={(e) => setNewSvcEstId(e.target.value)}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  >
                    {dbEsts.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.nom}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={newSvcNom}
                    onChange={(e) => setNewSvcNom(e.target.value)}
                    placeholder="Nom du service (ex : Pédiatrie)"
                    className="rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Ajouter le service
                </button>
              </form>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {(dbEsts.length > 0
              ? dbEsts.map((e) => ({
                  name: e.nom,
                  staffCount: e.activeStaffCount,
                  services: e.services.map((s) => s.nom),
                  meta: `${e.code} · ${e.commune}`,
                }))
              : (isNational ? establishments : [activeEstablishment]).map((est) => ({
                  name: est,
                  staffCount: staff.filter((s) => s.etablissement === est && s.actif).length,
                  services: Array.from(
                    new Set(staff.filter((s) => s.etablissement === est).map((s) => s.service)),
                  ),
                  meta: 'Établissement actif',
                }))
            ).map((est) => {
              const estEpisodes = episodes.filter((e) => e.etablissement === est.name);
              return (
                <div
                  key={est.name}
                  className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">{est.name}</h3>
                      <p className="font-mono text-[11px] text-slate-500">{est.meta}</p>
                    </div>
                    <UserCheck className="h-4 w-4 text-teal-700 shrink-0" />
                  </div>
                  <div className="text-xs text-slate-600 space-y-1">
                    <p>
                      Personnels habilités :{' '}
                      <strong className="font-mono text-slate-900">{est.staffCount}</strong>
                    </p>
                    <p>
                      Épisodes enregistrés :{' '}
                      <strong className="font-mono text-slate-900">{estEpisodes.length}</strong>
                    </p>
                  </div>
                  <div className="border-t border-slate-100 pt-2 text-xs text-slate-500">
                    Services ({est.services.length}) :{' '}
                    {est.services.join(', ') || 'Urgences, Accueil'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'stats' && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs text-slate-500">Patients pré-enregistrés</span>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {patients.length}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {patients.filter((p) => p.compteActive).length} comptes activés
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs text-slate-500">Passages / Épisodes</span>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {visibleEpisodes.length}
            </div>
            <p className="mt-1 text-xs text-red-700">
              {visibleEpisodes.filter((e) => e.priorite === 'URGENCE_VITALE').length} urgences vitales
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs text-slate-500">Analyses traitées</span>
            <div className="mt-1 font-mono text-2xl font-bold text-teal-700 tabular-nums">
              {labResults.filter((l) => l.statut === 'Résultat disponible').length} /{' '}
              {labResults.length}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <span className="text-xs text-slate-500">Ordonnances délivrées</span>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {
                episodes.filter((e) => e.consultation?.delivrancePharmacie?.delivre)
                  .length
              }
            </div>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">
              Supervision des accès aux dossiers médicaux
            </h2>
            {authToken && (
              <button
                type="button"
                disabled={checkingAudit}
                onClick={handleVerifyAuditChain}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-teal-700" />
                {checkingAudit ? 'Vérification...' : 'Vérifier l’intégrité de la chaîne'}
              </button>
            )}
          </div>
          {auditCheck && (
            <div
              className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
                auditCheck.valid
                  ? 'border-teal-200 bg-teal-50 text-teal-900'
                  : 'border-red-200 bg-red-50 text-red-900'
              }`}
            >
              {auditCheck.valid
                ? `Chaîne intègre : ${auditCheck.totalEntries} entrées vérifiées sans altération.`
                : `Alerte intégrité : ${auditCheck.reason || 'incohérence détectée'}`}
            </div>
          )}
          <div className="divide-y divide-slate-100 text-xs">
            {auditLogs
              .slice()
              .reverse()
              .map((ev) => (
                <div
                  key={ev.id}
                  className="py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <span className="font-semibold text-slate-900">{ev.acteurNom}</span>{' '}
                    <span className="text-slate-500">({ev.acteurRole})</span> — {ev.motif}
                    <p className="text-slate-500 mt-0.5">
                      Dossier {ev.patientImu} · {ev.etablissement}
                    </p>
                  </div>
                  <div className="text-right font-mono text-slate-500 tabular-nums">
                    {new Date(ev.timestamp).toLocaleString('fr-FR', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
