import {useState} from 'react';
import {
  Activity,
  ArrowRight,
  Building2,
  ClipboardCheck,
  FlaskConical,
  KeyRound,
  Pill,
  QrCode,
  ShieldCheck,
  Stethoscope,
  WifiOff,
} from 'lucide-react';

interface LandingPageProps {
  onOpenLogin: () => void;
  onOpenPublicVerify: () => void;
  activeSessionName?: string;
  onResumeSession?: () => void;
}

import heroClinicImg from '../assets/images/hero_dmu_benin_clinic_1796917017124.jpg';

const HERO_IMG = heroClinicImg;

export function LandingPage({
  onOpenLogin,
  onOpenPublicVerify,
  activeSessionName,
  onResumeSession,
}: LandingPageProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-6">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            DMU Portable Bénin
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <a
              href="#parcours"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Parcours de soins
            </a>
            <a
              href="#acteurs"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Acteurs habilités
            </a>
            <a
              href="#confidentialite"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Confidentialité
            </a>
            <button
              type="button"
              onClick={onOpenPublicVerify}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Vérifier une carte
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {onResumeSession && activeSessionName ? (
              <button
                type="button"
                onClick={onResumeSession}
                className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
              >
                Mon espace ({activeSessionName.split(' ')[0]})
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenLogin}
                className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
              >
                Se connecter
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero */}
        <section className="mx-auto max-w-[1280px] px-6 pt-12 pb-12 lg:pt-16">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium text-teal-800 tracking-wide">
                Système National de Santé · République du Bénin
              </p>
              <h1 className="mt-3 font-display text-[clamp(2.15rem,3.6vw,3.25rem)] font-bold leading-[1.08] tracking-tight text-slate-900 text-balance">
                Le dossier médical vital du patient, accessible en urgence même sans connexion.
              </h1>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600">
                Le DMU Portable Bénin relie la carte d’urgence QR du patient à l’ensemble des professionnels de santé autorisés — accueil, infirmiers, médecins, laboratoires et pharmacies — tout en protégeant strictement la vie privée du patient.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                {onResumeSession && activeSessionName ? (
                  <button
                    type="button"
                    onClick={onResumeSession}
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-3 text-sm font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    Reprendre mon espace
                    <ArrowRight className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenLogin}
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-3 text-sm font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    Se connecter / Activer mon compte
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenPublicVerify}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="h-4 w-4 text-teal-700" />
                  Vérifier une carte d’urgence
                </button>
              </div>
              <p className="mt-3 text-xs text-slate-500">
                Accès réservé aux patients et personnels pré-enregistrés par un établissement de santé agréé.
              </p>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-full min-h-[280px] overflow-hidden rounded-2xl border border-slate-200 bg-slate-200">
                {!heroImgFailed ? (
                  <img
                    src={HERO_IMG}
                    alt="Accueil des urgences au Bénin avec lecture d'une carte médicale QR"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full min-h-[320px] flex-col items-center justify-center bg-gradient-to-br from-slate-800 to-teal-900 p-8 text-white">
                    <QrCode className="h-14 w-14 text-teal-300" />
                    <p className="mt-4 text-sm font-medium text-slate-100">
                      DMU Portable Bénin · Continuité des soins
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="mt-10 grid grid-cols-2 gap-4 border-t border-b border-slate-200 py-6 lg:grid-cols-4">
            <div>
              <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">&lt; 5 s</div>
              <div className="mt-1 text-xs text-slate-600">
                Affichage immédiat du groupe sanguin et des allergies critiques à l’arrivée
              </div>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">&lt; 20 s</div>
              <div className="mt-1 text-xs text-slate-600">
                Saisie rapide des constantes vitales avec alerte automatique des seuils critiques
              </div>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">100 %</div>
              <div className="mt-1 text-xs text-slate-600">
                Lecture et vérification de la carte d’urgence possibles même sans internet
              </div>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-slate-900 tabular-nums">8 rôles</div>
              <div className="mt-1 text-xs text-slate-600">
                Chaque acteur n’accède qu’aux informations strictement nécessaires à sa mission
              </div>
            </div>
          </div>
        </section>

        {/* Parcours Hospitalier */}
        <section id="parcours" className="mx-auto max-w-[1280px] px-6 py-12">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 text-balance">
              Un parcours fluide de l’accueil jusqu’à la pharmacie
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              Conçu pour les hôpitaux de zone, centres de santé, CNHU, CHIC et cliniques agréées, même en cas de coupure réseau.
            </p>
          </div>

          <div id="acteurs" className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between text-xs font-mono text-slate-500">
                <span>01 · PATIENT</span>
                <QrCode className="h-4 w-4 text-teal-700" />
              </div>
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Espace Patient &amp; Carte QR
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Consultation de votre dossier médical, ordonnances, analyses et rendez-vous. Contrôle des accès par code temporaire et historique complet de qui a consulté votre dossier.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between text-xs font-mono text-slate-500">
                <span>02 · ACCUEIL &amp; TRI</span>
                <ClipboardCheck className="h-4 w-4 text-teal-700" />
              </div>
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Agent d’accueil &amp; Orientation
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Enregistrement administratif des nouveaux patients, lecture rapide de la carte d’urgence, programmation de rendez-vous et orientation vers les soins, sans accès aux diagnostics médicaux.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between text-xs font-mono text-slate-500">
                <span>03 · INFIRMIER(ÈRE)</span>
                <Activity className="h-4 w-4 text-teal-700" />
              </div>
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Constantes vitales rapides
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Prise de tension, température, pouls, saturation et glycémie en moins de 20 secondes avec signalement immédiat des valeurs critiques au médecin.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between text-xs font-mono text-slate-500">
                <span>04 · MÉDECIN</span>
                <Stethoscope className="h-4 w-4 text-teal-700" />
              </div>
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Consultation, Ordonnance &amp; Urgence
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Accès autorisé par le code du patient ou par procédure d’urgence tracée pour patient inconscient. Alertes automatiques d’allergies médicamenteuses lors de la prescription.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between text-xs font-mono text-slate-500">
                <span>05 · LABORATOIRE</span>
                <FlaskConical className="h-4 w-4 text-teal-700" />
              </div>
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Laborantin &amp; Imagerie
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Réception directe des demandes d’analyses prescrites par les médecins et dépôt des résultats directement dans le dossier du patient.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between text-xs font-mono text-slate-500">
                <span>06 · PHARMACIE &amp; DIRECTION</span>
                <Pill className="h-4 w-4 text-teal-700" />
              </div>
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Délivrance &amp; Administration
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Le pharmacien consulte uniquement l’ordonnance pour confirmer la délivrance des médicaments. L’administration supervise les habilitations du personnel et l’activité de l’établissement.
              </p>
            </div>
          </div>
        </section>

        {/* Confidentialité */}
        <section id="confidentialite" className="border-t border-slate-200 bg-white py-12">
          <div className="mx-auto max-w-[1280px] px-6 grid grid-cols-1 gap-8 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                Sécurité médicale et protection des données personnelles
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                Aucun utilisateur ne peut s’auto-inscrire : tout patient et tout soignant est préalablement enregistré par un établissement de santé habilité ou par l’administration nationale.
              </p>
              <div className="mt-6">
                <button
                  type="button"
                  onClick={onOpenLogin}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors"
                >
                  Accéder à mon espace
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <WifiOff className="h-4 w-4 text-teal-700" />
                  Continuité sans internet
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  En cas de coupure réseau dans le service, les actes saisis restent enregistrés en toute sécurité sur le poste et se synchronisent automatiquement dès le retour de la connexion.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <KeyRound className="h-4 w-4 text-teal-700" />
                  Consentement par code temporaire
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  Le patient génère un code à 6 chiffres valable 15 minutes pour autoriser un médecin à consulter son historique complet, et peut le révoquer à tout instant.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <ShieldCheck className="h-4 w-4 text-teal-700" />
                  Traçabilité transparente
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  Chaque consultation du dossier et chaque accès d’urgence sur patient inconscient est enregistré avec l’identité du professionnel, l’établissement, la date et l’heure.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Building2 className="h-4 w-4 text-teal-700" />
                  Inter-établissements
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  Le patient conserve ses antécédents, allergies et traitements entre le centre d’arrondissement, l’hôpital de zone, le CHIC et le CNHU.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-slate-50 py-8">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-6 text-xs text-slate-500">
          <span>DMU Portable Bénin — Carnet d’Urgence QR &amp; Parcours Hospitalier</span>
          <div className="flex items-center gap-6">
            <button type="button" onClick={onOpenPublicVerify} className="hover:text-slate-800">
              Vérifier une carte d’urgence
            </button>
            <button type="button" onClick={onOpenLogin} className="hover:text-slate-800">
              Se connecter
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
