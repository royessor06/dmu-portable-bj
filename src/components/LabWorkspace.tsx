import {useEffect, useRef, useState} from 'react';
import {CheckCircle2, FileUp, FlaskConical, Lock, Plus, Send} from 'lucide-react';
import type {LabExamResult, PatientRecord} from '../types/dmu';

interface LabWorkspaceProps {
  labResults: LabExamResult[];
  patients: PatientRecord[];
  actorName: string;
  authToken?: string | null;
  isOffline: boolean;
  onSubmitLabResult: (updated: LabExamResult) => Promise<void>;
  onRefreshState?: () => Promise<void>;
}

export function LabWorkspace({
  labResults,
  patients,
  actorName,
  authToken,
  isOffline,
  onSubmitLabResult,
  onRefreshState,
}: LabWorkspaceProps) {
  const orderedLabs = labResults
    .slice()
    .sort((a, b) => {
      if (a.statut === 'Demandé' && b.statut !== 'Demandé') return -1;
      if (a.statut !== 'Demandé' && b.statut === 'Demandé') return 1;
      return new Date(b.demandeAt).getTime() - new Date(a.demandeAt).getTime();
    });

  const [selectedId, setSelectedId] = useState<string>(orderedLabs[0]?.id || '');
  const selected = orderedLabs.find((l) => l.id === selectedId) || orderedLabs[0] || null;
  const patient = selected
    ? patients.find((p) => p.imu === selected.patientImu) || null
    : null;

  const isLocked = selected?.statut === 'Résultat disponible';

  const [resultat, setResultat] = useState('');
  const [conclusion, setConclusion] = useState('');
  const [addendumText, setAddendumText] = useState('');
  const [addendumConclusion, setAddendumConclusion] = useState('');
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSavedBanner(null);
    setErrorBanner(null);
    setAddendumText('');
    setAddendumConclusion('');
    if (selected) {
      setResultat(selected.resultat || '');
      setConclusion(selected.conclusion || '');
    }
  }, [selected?.id]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !resultat.trim() || isLocked) return;
    setErrorBanner(null);
    await onSubmitLabResult({
      ...selected,
      statut: 'Résultat disponible',
      resultat: resultat.trim(),
      conclusion: conclusion.trim() || undefined,
      laborantinNom: actorName,
      resultatAt: new Date().toISOString(),
    });
    setSavedBanner('Résultat validé, verrouillé et déposé dans le dossier du patient.');
  }

  async function handleAddendum(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !addendumText.trim() || !authToken || isOffline) return;
    setErrorBanner(null);
    try {
      const resp = await fetch(`/api/lab-results/${encodeURIComponent(selected.id)}/addendum`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          resultat: addendumText.trim(),
          conclusion: addendumConclusion.trim() || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorBanner(data.error || 'Impossible d’ajouter cet addendum.');
        return;
      }
      setAddendumText('');
      setAddendumConclusion('');
      setSavedBanner('Addendum rectificatif enregistré. Le résultat initial reste intact.');
      if (onRefreshState) await onRefreshState();
    } catch {
      setErrorBanner('Connexion au serveur impossible pour enregistrer l’addendum.');
    }
  }

  async function handleUploadFile(ev: React.ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    if (!file || !selected || !authToken || isOffline) return;
    if (file.size > 3 * 1024 * 1024) {
      setErrorBanner('Fichier trop volumineux (limite maximale : 3 Mo).');
      return;
    }
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
      setErrorBanner('Format non accepté. Utilisez PDF, JPEG ou PNG.');
      return;
    }
    setUploading(true);
    setErrorBanner(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const resp = await fetch('/api/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          patientImu: selected.patientImu,
          entityType: 'LAB_RESULT',
          filename: file.name,
          mimeType: file.type,
          base64Data,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorBanner(data.error || 'Échec du dépôt sécurisé de la pièce jointe.');
        return;
      }
      setSavedBanner(`Pièce jointe « ${data.document.filename} » déposée de manière privée et chiffrée (SHA-256).`);
    } catch {
      setErrorBanner('Impossible de téléverser ce document.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  const pendingCount = labResults.filter((l) => l.statut === 'Demandé').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Laboratoire &amp; Imagerie Médicale
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Validation immuable des résultats, dépôts de comptes-rendus PDF/images privés et addendums tracés.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs">
          Analyses en attente :{' '}
          <span className="font-mono font-bold text-amber-700 tabular-nums">{pendingCount}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
        <div className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Demandes d’analyses ({orderedLabs.length})
          </h2>

          {orderedLabs.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              Aucune demande d’analyse enregistrée.
            </p>
          ) : (
            <div className="space-y-2">
              {orderedLabs.map((lab) => {
                const pat = patients.find((p) => p.imu === lab.patientImu);
                const active = selected?.id === lab.id;
                return (
                  <button
                    key={lab.id}
                    type="button"
                    onClick={() => setSelectedId(lab.id)}
                    className={`w-full rounded-lg border p-3.5 text-left transition-colors ${
                      active
                        ? 'border-teal-700 bg-teal-50/60'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {lab.examen}
                      </span>
                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          lab.statut === 'Demandé' ? 'text-amber-700' : 'text-teal-700'
                        }`}
                      >
                        {lab.statut}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {pat ? `${pat.prenom} ${pat.nom}` : lab.patientImu} · {lab.categorie}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-400">
                      Prescrit par {lab.demandePar} ·{' '}
                      {new Date(lab.demandeAt).toLocaleDateString('fr-FR')}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="xl:col-span-7 space-y-5">
          {selected ? (
            <>
              <form
                onSubmit={handleSave}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <FlaskConical className="h-4 w-4 text-teal-700" />
                      <span>{selected.categorie}</span>
                      <span>·</span>
                      <span className="font-mono">{selected.patientImu}</span>
                    </div>
                    <h2 className="mt-1 text-xl font-bold text-slate-900">{selected.examen}</h2>
                    <p className="mt-1 text-xs text-slate-600">
                      Patient :{' '}
                      <strong>
                        {patient ? `${patient.prenom} ${patient.nom}` : selected.patientImu}
                      </strong>{' '}
                      · Demandé par {selected.demandePar}
                    </p>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Laborantin(e)</label>
                    <input
                      type="text"
                      readOnly
                      value={actorName}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 focus:outline-none"
                    />
                  </div>
                </div>

                {isLocked && (
                  <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                    <Lock className="h-4 w-4 text-slate-500 shrink-0" />
                    Ce résultat est validé et verrouillé pour garantir la traçabilité médicale. Pour toute précision complémentaire, déposez un addendum ci-dessous.
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Résultats biologiques / compte-rendu d’examen
                  </label>
                  <textarea
                    rows={4}
                    required
                    readOnly={isLocked}
                    value={resultat}
                    onChange={(e) => setResultat(e.target.value)}
                    placeholder="Ex : TDR Paludisme : Négatif · Hb : 8,9 g/dL · GB : 11,2 G/L · Plaquettes : 285 G/L"
                    className={`w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none ${
                      isLocked ? 'bg-slate-50 text-slate-700' : ''
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Conclusion / Interprétation du laboratoire
                  </label>
                  <input
                    type="text"
                    readOnly={isLocked}
                    value={conclusion}
                    onChange={(e) => setConclusion(e.target.value)}
                    placeholder="Ex : Absence de paludisme, hyperleucocytose modérée à corréler à la clinique."
                    className={`w-full rounded-lg border border-slate-200 px-3.5 py-2 text-sm focus:border-teal-600 focus:outline-none ${
                      isLocked ? 'bg-slate-50 text-slate-700' : ''
                    }`}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                  <div className="flex items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/pdf,image/jpeg,image/png"
                      onChange={handleUploadFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={isOffline || !authToken || uploading}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      {uploading ? 'Dépôt...' : 'Joindre PDF / Image'}
                    </button>
                  </div>

                  {!isLocked && (
                    <button
                      type="submit"
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                    >
                      <Send className="h-4 w-4" />
                      Valider &amp; Verrouiller
                    </button>
                  )}
                </div>

                {errorBanner && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800">
                    {errorBanner}
                  </div>
                )}

                {savedBanner && (
                  <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs font-medium text-teal-900">
                    <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" />
                    {savedBanner}
                  </div>
                )}
              </form>

              {isLocked && !selected.id.includes('-ADD-') && (
                <form
                  onSubmit={handleAddendum}
                  className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Plus className="h-4 w-4 text-teal-700" />
                    Déposer un addendum (sans modifier le résultat initial)
                  </div>
                  <textarea
                    rows={2}
                    required
                    value={addendumText}
                    onChange={(e) => setAddendumText(e.target.value)}
                    placeholder="Précision ou correction biologique..."
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={addendumConclusion}
                    onChange={(e) => setAddendumConclusion(e.target.value)}
                    placeholder="Conclusion complémentaire (optionnel)"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isOffline || !authToken}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    Enregistrer l’addendum
                  </button>
                </form>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
              Sélectionnez une demande d’analyse à gauche.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
