import {useEffect, useState} from 'react';
import {CheckCircle2, FlaskConical, Send} from 'lucide-react';
import type {LabExamResult, PatientRecord} from '../types/dmu';

interface LabWorkspaceProps {
  labResults: LabExamResult[];
  patients: PatientRecord[];
  actorName: string;
  isOffline: boolean;
  onSubmitLabResult: (updated: LabExamResult) => Promise<void>;
}

export function LabWorkspace({
  labResults,
  patients,
  actorName,
  isOffline,
  onSubmitLabResult,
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

  const [resultat, setResultat] = useState('');
  const [conclusion, setConclusion] = useState('');
  const [laborantinNom, setLaborantinNom] = useState(actorName || 'Céline Houndéton');
  const [savedBanner, setSavedBanner] = useState(false);

  useEffect(() => {
    setSavedBanner(false);
    if (selected) {
      setResultat(selected.resultat || '');
      setConclusion(selected.conclusion || '');
    }
  }, [selected?.id]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !resultat.trim()) return;
    await onSubmitLabResult({
      ...selected,
      statut: 'Résultat disponible',
      resultat: resultat.trim(),
      conclusion: conclusion.trim() || undefined,
      laborantinNom: laborantinNom.trim() || 'Laboratoire Central',
      resultatAt: new Date().toISOString(),
    });
    setSavedBanner(true);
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
            Réception des demandes d’analyses prescrites par les médecins et dépôt des résultats dans le dossier du patient.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs">
          Analyses en attente :{' '}
          <span className="font-mono font-bold text-amber-700 tabular-nums">{pendingCount}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
        {/* Left: Exam Requests Queue */}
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

        {/* Right: Result Entry Form */}
        <div className="xl:col-span-7">
          {selected ? (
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
                    value={laborantinNom}
                    onChange={(e) => setLaborantinNom(e.target.value)}
                    className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Résultats biologiques / compte-rendu d’examen
                </label>
                <textarea
                  rows={4}
                  required
                  value={resultat}
                  onChange={(e) => setResultat(e.target.value)}
                  placeholder="Ex : TDR Paludisme : Négatif · Hb : 8,9 g/dL · GB : 11,2 G/L · Plaquettes : 285 G/L"
                  className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Conclusion / Interprétation du laboratoire
                </label>
                <input
                  type="text"
                  value={conclusion}
                  onChange={(e) => setConclusion(e.target.value)}
                  placeholder="Ex : Absence de paludisme, hyperleucocytose modérée à corréler à la clinique."
                  className="w-full rounded-lg border border-slate-200 px-3.5 py-2 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                <span className="text-xs text-slate-500">
                  {isOffline
                    ? 'Enregistrement local en attente de synchronisation'
                    : 'Le résultat est immédiatement visible par le médecin et le patient'}
                </span>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                >
                  <Send className="h-4 w-4" />
                  Valider &amp; Déposer le résultat
                </button>
              </div>

              {savedBanner && (
                <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs font-medium text-teal-900">
                  <CheckCircle2 className="h-4 w-4 text-teal-700 shrink-0" />
                  Résultat validé et déposé dans le dossier du patient.
                </div>
              )}
            </form>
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
