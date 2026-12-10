import {useEffect, useMemo, useState} from 'react';
import {Activity, AlertTriangle, CheckCircle2, Clock, RotateCcw, Save} from 'lucide-react';
import {evaluateCriticalVitals} from '../lib/offlineStore';
import type {CareEpisode, PatientRecord, VitalsEntry} from '../types/dmu';

interface NurseWorkspaceProps {
  episodes: CareEpisode[];
  patients: PatientRecord[];
  selectedEpisodeId: string | null;
  onSelectEpisode: (episodeId: string) => void;
  isOffline: boolean;
  onSaveVitals: (vitals: VitalsEntry) => Promise<void>;
  onGoToDoctor?: (episodeId: string) => void;
}

export function NurseWorkspace({
  episodes,
  patients,
  selectedEpisodeId,
  onSelectEpisode,
  isOffline,
  onSaveVitals,
  onGoToDoctor,
}: NurseWorkspaceProps) {
  const activeEpisodes = useMemo(
    () => episodes.filter((e) => e.statut !== 'CLOTURE'),
    [episodes],
  );

  const selectedEpisode =
    activeEpisodes.find((e) => e.id === selectedEpisodeId) || activeEpisodes[0] || null;

  const patient = selectedEpisode
    ? patients.find((p) => p.imu === selectedEpisode.patientImu) || null
    : null;

  const [infirmierNom, setInfirmierNom] = useState('Inf. Nadège Akpo');
  const [taSys, setTaSys] = useState('126');
  const [taDia, setTaDia] = useState('80');
  const [temp, setTemp] = useState('37.1');
  const [pouls, setPouls] = useState('84');
  const [spo2, setSpo2] = useState('98');
  const [glycemie, setGlycemie] = useState('1.02');
  const [poids, setPoids] = useState('65');
  const [taille, setTaille] = useState('170');
  const [motif, setMotif] = useState('');

  // Live stopwatch for < 20s target
  const [timerStartedAt, setTimerStartedAt] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedEpisode) return;
    setSavedBanner(null);
    setTimerStartedAt(null);
    setElapsedSec(0);
    if (selectedEpisode.vitals) {
      setTaSys(String(selectedEpisode.vitals.taSystolique));
      setTaDia(String(selectedEpisode.vitals.taDiastolique));
      setTemp(String(selectedEpisode.vitals.temperature));
      setPouls(String(selectedEpisode.vitals.pouls));
      setSpo2(String(selectedEpisode.vitals.spo2));
      setGlycemie(String(selectedEpisode.vitals.glycemie));
      setPoids(selectedEpisode.vitals.poids ? String(selectedEpisode.vitals.poids) : '');
      setTaille(selectedEpisode.vitals.taille ? String(selectedEpisode.vitals.taille) : '');
      setMotif(selectedEpisode.vitals.motif);
    } else {
      setTaSys('126');
      setTaDia('80');
      setTemp('37.1');
      setPouls('84');
      setSpo2('98');
      setGlycemie('1.02');
      setMotif(selectedEpisode.motifArrivee);
    }
  }, [selectedEpisode?.id]);

  useEffect(() => {
    if (timerStartedAt === null) return;
    const id = window.setInterval(() => {
      setElapsedSec(Math.round((Date.now() - timerStartedAt) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [timerStartedAt]);

  function touchTimer() {
    if (timerStartedAt === null) {
      setTimerStartedAt(Date.now());
    }
  }

  const liveCriticalAlerts = useMemo(() => {
    return evaluateCriticalVitals({
      taSystolique: Number(taSys) || 0,
      taDiastolique: Number(taDia) || 0,
      temperature: Number(temp) || 0,
      pouls: Number(pouls) || 0,
      spo2: Number(spo2) || 0,
      glycemie: Number(glycemie) || 0,
    });
  }, [taSys, taDia, temp, pouls, spo2, glycemie]);

  function applyCriticalPreset() {
    touchTimer();
    setTaSys('194');
    setTaDia('116');
    setTemp('39.7');
    setPouls('136');
    setSpo2('87');
    setGlycemie('0.44');
    setMotif('Détresse respiratoire + poussée hypertensive + hypoglycémie');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEpisode || !patient) return;
    const duration =
      timerStartedAt !== null ? Math.max(1, Math.round((Date.now() - timerStartedAt) / 1000)) : 12;

    const entry: VitalsEntry = {
      id: `VIT-${Date.now().toString().slice(-6)}`,
      episodeId: selectedEpisode.id,
      patientImu: patient.imu,
      infirmierNom,
      recordedAt: new Date().toISOString(),
      saisieDureeSec: duration,
      taSystolique: Number(taSys),
      taDiastolique: Number(taDia),
      temperature: Number(temp),
      pouls: Number(pouls),
      spo2: Number(spo2),
      glycemie: Number(glycemie),
      poids: poids ? Number(poids) : undefined,
      taille: taille ? Number(taille) : undefined,
      motif: motif.trim() || selectedEpisode.motifArrivee,
      alertesCritiques: liveCriticalAlerts,
    };

    await onSaveVitals(entry);
    setTimerStartedAt(null);
    setSavedBanner(
      `Constantes enregistrées en ${duration} s${isOffline ? ' (stockage local hors-ligne)' : ''}.`,
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Poste Infirmier — Saisie Rapide des Constantes
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Interface haute lisibilité (&lt; 20 secondes), détection automatique des seuils critiques et sauvegarde hors-ligne.
          </p>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2">
          <Clock className="h-4 w-4 text-slate-500" />
          <span className="text-xs text-slate-600">Chrono saisie :</span>
          <span
            className={`font-mono text-base font-bold tabular-nums ${
              elapsedSec > 20 ? 'text-amber-600' : 'text-teal-700'
            }`}
          >
            {String(elapsedSec).padStart(2, '0')} s
          </span>
          <span className="text-xs text-slate-400">/ 20 s</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
        {/* Left: File active */}
        <div className="xl:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              File d’attente ({activeEpisodes.length})
            </h2>
            <span className="text-xs text-slate-500">Tri → Infirmier</span>
          </div>

          {activeEpisodes.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              Aucun patient en file d’attente. Orientez un patient depuis le Poste Tri.
            </p>
          ) : (
            <div className="space-y-2">
              {activeEpisodes.map((ep) => {
                const p = patients.find((pat) => pat.imu === ep.patientImu);
                const active = selectedEpisode?.id === ep.id;
                const isUrgent = ep.priorite === 'URGENCE_VITALE';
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
                      <span
                        className={`font-mono text-xs font-bold ${
                          isUrgent ? 'text-red-700' : 'text-slate-600'
                        }`}
                      >
                        {p?.groupeSanguin || '—'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 line-clamp-1">{ep.motifArrivee}</p>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                      <span>{isUrgent ? 'URGENCE VITALE' : 'Circuit standard'}</span>
                      <span>{ep.vitals ? 'Constantes saisies' : 'En attente'}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Fast Vitals Entry */}
        <div className="xl:col-span-8 space-y-6">
          {selectedEpisode && patient ? (
            <form
              onSubmit={handleSubmit}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-6"
            >
              {/* Patient Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                    <span>{selectedEpisode.id}</span>
                    <span>·</span>
                    <span>{patient.imu}</span>
                    <span>·</span>
                    <span>{selectedEpisode.etablissement}</span>
                  </div>
                  <h2 className="mt-1 text-xl font-bold text-slate-900">
                    {patient.nom} {patient.prenom}{' '}
                    <span className="font-mono text-red-700">({patient.groupeSanguin})</span>
                  </h2>
                  {patient.allergies.length > 0 && (
                    <p className="mt-0.5 text-xs font-semibold text-red-700">
                      Allergies : {patient.allergies.map((a) => a.substance).join(', ')}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={applyCriticalPreset}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100 whitespace-nowrap shrink-0"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Simuler seuils critiques
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTimerStartedAt(Date.now());
                      setElapsedSec(0);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                    title="Réinitialiser le chronomètre"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Critical Threshold Live Alert */}
              {liveCriticalAlerts.length > 0 && (
                <div className="rounded-xl border border-red-300 bg-red-50 p-4">
                  <div className="flex items-center gap-2 text-sm font-bold text-red-900">
                    <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
                    Alerte seuils critiques détectée ({liveCriticalAlerts.length})
                  </div>
                  <ul className="mt-2 space-y-1 text-xs font-medium text-red-800">
                    {liveCriticalAlerts.map((al, i) => (
                      <li key={i}>• {al}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* High-contrast Tabular Numeric Inputs */}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <label className="block text-xs font-medium text-slate-600">
                    TA Systolique (mmHg)
                  </label>
                  <input
                    type="number"
                    required
                    value={taSys}
                    onFocus={touchTimer}
                    onChange={(e) => {
                      touchTimer();
                      setTaSys(e.target.value);
                    }}
                    className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 font-mono text-2xl font-bold tabular-nums focus:outline-none ${
                      Number(taSys) > 180 || Number(taSys) < 90
                        ? 'border-red-500 text-red-700'
                        : 'border-slate-200 text-slate-900 focus:border-teal-600'
                    }`}
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">Critique &gt; 180</span>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <label className="block text-xs font-medium text-slate-600">
                    TA Diastolique (mmHg)
                  </label>
                  <input
                    type="number"
                    required
                    value={taDia}
                    onFocus={touchTimer}
                    onChange={(e) => {
                      touchTimer();
                      setTaDia(e.target.value);
                    }}
                    className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 font-mono text-2xl font-bold tabular-nums focus:outline-none ${
                      Number(taDia) > 110 || Number(taDia) < 60
                        ? 'border-red-500 text-red-700'
                        : 'border-slate-200 text-slate-900 focus:border-teal-600'
                    }`}
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">Critique &gt; 110</span>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <label className="block text-xs font-medium text-slate-600">SpO₂ (%)</label>
                  <input
                    type="number"
                    required
                    min={40}
                    max={100}
                    value={spo2}
                    onFocus={touchTimer}
                    onChange={(e) => {
                      touchTimer();
                      setSpo2(e.target.value);
                    }}
                    className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 font-mono text-2xl font-bold tabular-nums focus:outline-none ${
                      Number(spo2) < 90
                        ? 'border-red-500 text-red-700'
                        : 'border-slate-200 text-slate-900 focus:border-teal-600'
                    }`}
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">Critique &lt; 90 %</span>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <label className="block text-xs font-medium text-slate-600">Pouls (bpm)</label>
                  <input
                    type="number"
                    required
                    value={pouls}
                    onFocus={touchTimer}
                    onChange={(e) => {
                      touchTimer();
                      setPouls(e.target.value);
                    }}
                    className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 font-mono text-2xl font-bold tabular-nums focus:outline-none ${
                      Number(pouls) > 130 || Number(pouls) < 45
                        ? 'border-red-500 text-red-700'
                        : 'border-slate-200 text-slate-900 focus:border-teal-600'
                    }`}
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">45 – 130 bpm</span>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <label className="block text-xs font-medium text-slate-600">
                    Température (°C)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    required
                    value={temp}
                    onFocus={touchTimer}
                    onChange={(e) => {
                      touchTimer();
                      setTemp(e.target.value);
                    }}
                    className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 font-mono text-2xl font-bold tabular-nums focus:outline-none ${
                      Number(temp) >= 39.5 || Number(temp) <= 35.0
                        ? 'border-red-500 text-red-700'
                        : 'border-slate-200 text-slate-900 focus:border-teal-600'
                    }`}
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">Critique ≥ 39,5 °C</span>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <label className="block text-xs font-medium text-slate-600">
                    Glycémie cap. (g/L)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={glycemie}
                    onFocus={touchTimer}
                    onChange={(e) => {
                      touchTimer();
                      setGlycemie(e.target.value);
                    }}
                    className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 font-mono text-2xl font-bold tabular-nums focus:outline-none ${
                      Number(glycemie) > 3.0 || Number(glycemie) < 0.5
                        ? 'border-red-500 text-red-700'
                        : 'border-slate-200 text-slate-900 focus:border-teal-600'
                    }`}
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">&lt; 0,5 ou &gt; 3,0 g/L</span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Poids (kg)</label>
                  <input
                    type="number"
                    value={poids}
                    onChange={(e) => setPoids(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm tabular-nums focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Taille (cm)</label>
                  <input
                    type="number"
                    value={taille}
                    onChange={(e) => setTaille(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm tabular-nums focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Infirmier(ère) responsable
                  </label>
                  <input
                    type="text"
                    value={infirmierNom}
                    onChange={(e) => setInfirmierNom(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Observations / Motif clinique
                </label>
                <input
                  type="text"
                  value={motif}
                  onChange={(e) => setMotif(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <Activity className="h-4 w-4 text-teal-700" />
                  {isOffline
                    ? 'Enregistrement hors-ligne sécurisé (synchronisation dès retour réseau)'
                    : 'Transmission directe vers le poste Médecin'}
                </span>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Save className="h-4 w-4" />
                  Valider les constantes
                </button>
              </div>

              {savedBanner && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs text-teal-900">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-4 w-4 text-teal-700" />
                    {savedBanner}
                  </span>
                  {onGoToDoctor ? (
                    <button
                      type="button"
                      onClick={() => onGoToDoctor(selectedEpisode.id)}
                      className="font-semibold text-teal-800 underline hover:text-teal-950"
                    >
                      Ouvrir l’Espace Médecin →
                    </button>
                  ) : (
                    <span className="font-medium text-teal-800">
                      Transmis dans la file du médecin de garde
                    </span>
                  )}
                </div>
              )}
            </form>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
              Sélectionnez un épisode dans la file d’attente à gauche pour saisir les constantes.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
