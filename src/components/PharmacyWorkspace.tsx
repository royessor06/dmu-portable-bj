import {useMemo, useState} from 'react';
import {AlertTriangle, CheckCircle2, Lock, Pill} from 'lucide-react';
import type {CareEpisode, PatientRecord, PharmacyDispensation} from '../types/dmu';

interface PharmacyWorkspaceProps {
  episodes: CareEpisode[];
  patients: PatientRecord[];
  actorName: string;
  establishment: string;
  isOffline: boolean;
  onDispensePharmacy: (episodeId: string, delivrance: PharmacyDispensation) => Promise<void>;
}

export function PharmacyWorkspace({
  episodes,
  patients,
  actorName,
  establishment,
  isOffline,
  onDispensePharmacy,
}: PharmacyWorkspaceProps) {
  // Pharmacist sees ONLY episodes with a prescription (strictly NO diagnosis or medical history)
  const prescriptionEpisodes = useMemo(
    () =>
      episodes
        .filter((e) => Boolean(e.consultation && e.consultation.ordonnance.length > 0))
        .slice()
        .sort((a, b) => {
          const aDone = Boolean(a.consultation?.delivrancePharmacie?.delivre);
          const bDone = Boolean(b.consultation?.delivrancePharmacie?.delivre);
          if (aDone !== bDone) return aDone ? 1 : -1;
          return new Date(b.arriveeAt).getTime() - new Date(a.arriveeAt).getTime();
        }),
    [episodes],
  );

  const [selectedId, setSelectedId] = useState<string>(prescriptionEpisodes[0]?.id || '');
  const selected =
    prescriptionEpisodes.find((e) => e.id === selectedId) || prescriptionEpisodes[0] || null;
  const patient = selected
    ? patients.find((p) => p.imu === selected.patientImu) || null
    : null;

  const [pharmacienNom, setPharmacienNom] = useState(actorName || 'Dr. Marius Soglo');
  const [officine, setOfficine] = useState(`Pharmacie — ${establishment}`);
  const [note, setNote] = useState('');
  const [savedBanner, setSavedBanner] = useState(false);

  async function handleConfirmDispense(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    await onDispensePharmacy(selected.id, {
      delivre: true,
      pharmacienNom: pharmacienNom.trim() || 'Pharmacien de garde',
      delivreAt: new Date().toISOString(),
      officine: officine.trim() || establishment,
      note: note.trim() || 'Délivrance complète confirmée',
    });
    setNote('');
    setSavedBanner(true);
    window.setTimeout(() => setSavedBanner(false), 3000);
  }

  const pendingCount = prescriptionEpisodes.filter(
    (e) => !e.consultation?.delivrancePharmacie?.delivre,
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pharmacie — Délivrance des Ordonnances
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Consultation restreinte aux ordonnances prescrites et aux alertes d’allergies médicamenteuses, sans accès aux diagnostics médicaux.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs">
          Ordonnances à délivrer :{' '}
          <span className="font-mono font-bold text-amber-700 tabular-nums">{pendingCount}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
        {/* Left: Prescription list */}
        <div className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Ordonnances enregistrées ({prescriptionEpisodes.length})
          </h2>

          {prescriptionEpisodes.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              Aucune ordonnance disponible pour le moment.
            </p>
          ) : (
            <div className="space-y-2">
              {prescriptionEpisodes.map((ep) => {
                const pat = patients.find((p) => p.imu === ep.patientImu);
                const c = ep.consultation!;
                const done = Boolean(c.delivrancePharmacie?.delivre);
                const active = selected?.id === ep.id;
                return (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(ep.id);
                      setSavedBanner(false);
                    }}
                    className={`w-full rounded-lg border p-3.5 text-left transition-colors ${
                      active
                        ? 'border-teal-700 bg-teal-50/60'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {pat ? `${pat.prenom} ${pat.nom}` : ep.patientImu}
                      </span>
                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          done ? 'text-teal-700' : 'text-amber-700'
                        }`}
                      >
                        {done ? 'Délivrée' : 'À délivrer'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {c.ordonnance.length} médicament(s) · Prescrit par {c.medecinNom}
                    </p>
                    <p className="mt-1 text-[11px] font-mono text-slate-400">
                      {ep.patientImu} · {new Date(c.recordedAt).toLocaleDateString('fr-FR')}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Strict Prescription View (NO diagnosis) */}
        <div className="xl:col-span-7">
          {selected && selected.consultation ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Pill className="h-4 w-4 text-teal-700" />
                    <span>Ordonnance sécurisée</span>
                    <span>·</span>
                    <span className="font-mono">{selected.patientImu}</span>
                  </div>
                  <h2 className="mt-1 text-xl font-bold text-slate-900">
                    {patient ? `${patient.prenom} ${patient.nom}` : selected.patientImu}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Prescripteur : <strong>{selected.consultation.medecinNom}</strong> ·{' '}
                    {selected.etablissement}
                  </p>
                </div>

                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <Lock className="h-3.5 w-3.5 text-teal-700" />
                  Accès limité à l’ordonnance
                </span>
              </div>

              {patient && patient.allergies.length > 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-900">
                  <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
                  Vigilance allergie : {patient.allergies.map((a) => a.substance).join(', ')}
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold text-slate-600 mb-2">
                  Médicaments prescrits
                </h3>
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {selected.consultation.ordonnance.map((item, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">{item.medicament}</p>
                        <p className="text-xs text-slate-600">{item.posologie}</p>
                      </div>
                      <span className="font-mono text-xs font-medium text-slate-700 whitespace-nowrap">
                        {item.duree}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {selected.consultation.delivrancePharmacie?.delivre ? (
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-xs text-teal-950 space-y-1">
                  <div className="flex items-center gap-2 font-bold text-sm">
                    <CheckCircle2 className="h-4 w-4 text-teal-700" />
                    Délivrance confirmée
                  </div>
                  <p>
                    Par {selected.consultation.delivrancePharmacie.pharmacienNom} (
                    {selected.consultation.delivrancePharmacie.officine}) le{' '}
                    {selected.consultation.delivrancePharmacie.delivreAt
                      ? new Date(
                          selected.consultation.delivrancePharmacie.delivreAt,
                        ).toLocaleString('fr-FR')
                      : '—'}
                  </p>
                  {selected.consultation.delivrancePharmacie.note && (
                    <p className="text-teal-800">
                      Observation : {selected.consultation.delivrancePharmacie.note}
                    </p>
                  )}
                </div>
              ) : (
                <form
                  onSubmit={handleConfirmDispense}
                  className="border-t border-slate-200 pt-5 space-y-4"
                >
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Pharmacien responsable
                      </label>
                      <input
                        type="text"
                        required
                        value={pharmacienNom}
                        onChange={(e) => setPharmacienNom(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Officine / Pharmacie
                      </label>
                      <input
                        type="text"
                        required
                        value={officine}
                        onChange={(e) => setOfficine(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Note de délivrance (optionnel)
                    </label>
                    <input
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Ex : Délivrance complète, conseils de prise expliqués au patient."
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-slate-500">
                      {isOffline
                        ? 'Enregistrement local différé'
                        : 'Traçabilité immédiate dans le dossier patient'}
                    </span>
                    <button
                      type="submit"
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Confirmer la délivrance
                    </button>
                  </div>
                </form>
              )}

              {savedBanner && (
                <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs font-medium text-teal-900">
                  <CheckCircle2 className="h-4 w-4 text-teal-700" />
                  Délivrance enregistrée et visible par le patient.
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
              Sélectionnez une ordonnance à gauche.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
