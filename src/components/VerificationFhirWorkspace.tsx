import {useEffect, useRef, useState} from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Wrench,
} from 'lucide-react';
import {
  signPatientQr,
  verifyQrOffline,
  type OfflineVerificationResult,
} from '../lib/cryptoDmu';
import type {AuditEventRecord, CareEpisode, PatientRecord} from '../types/dmu';

interface VerificationFhirWorkspaceProps {
  patients: PatientRecord[];
  episodes?: CareEpisode[];
  auditLogs?: AuditEventRecord[];
  isOffline?: boolean;
}

export function VerificationFhirWorkspace({patients}: VerificationFhirWorkspaceProps) {
  const [verifyResult, setVerifyResult] = useState<OfflineVerificationResult | null>(null);
  const [testedPatientName, setTestedPatientName] = useState<string | null>(null);

  // Camera scanning state
  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  async function startCamera(mode: 'environment' | 'user' = facingMode) {
    setCameraError(null);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'L’accès à la caméra n’est pas supporté par ce navigateur. Utilisez l’import d’image ci-dessous.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: mode},
      });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => undefined);
        }
      }, 60);
    } catch {
      setCameraError(
        'Caméra indisponible ou permission refusée. Autorisez la caméra dans le navigateur ou importez une photo de la carte.',
      );
      setCameraActive(false);
    }
  }

  async function toggleFacingMode() {
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
    if (cameraActive) {
      await startCamera(nextMode);
    }
  }

  useEffect(() => {
    if (!cameraActive) return;
    let rafId = 0;
    const scanFrame = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = jsQR(imgData.data, imgData.width, imgData.height);
          if (decoded?.data) {
            setTestedPatientName(null);
            verifyQrOffline(decoded.data).then((res) => {
              setVerifyResult(res);
            });
            stopCamera();
            return;
          }
        }
      }
      rafId = requestAnimationFrame(scanFrame);
    };
    rafId = requestAnimationFrame(scanFrame);
    return () => cancelAnimationFrame(rafId);
  }, [cameraActive]);

  async function handleVerifyPatientCard(p: PatientRecord, tamper = false) {
    stopCamera();
    const signed = await signPatientQr(p);
    let token = signed.qrString;
    if (tamper) {
      const raw = token.slice(5);
      const [h, pay, sig] = raw.split('.');
      const flipped = pay[5] === 'A' ? 'B' : 'A';
      token = `dmu1:${h}.${pay.slice(0, 5)}${flipped}${pay.slice(6)}.${sig}`;
    }
    setTestedPatientName(`${p.prenom} ${p.nom}`);
    const res = await verifyQrOffline(token);
    setVerifyResult(res);
  }

  function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    stopCamera();
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code?.data) {
          setTestedPatientName(null);
          setVerifyResult(await verifyQrOffline(code.data));
        } else {
          setVerifyResult({
            validSignature: false,
            expired: false,
            reason: 'Aucun QR Code médical détecté dans l’image sélectionnée.',
            rawByteSize: 0,
            verifiedOfflineAt: new Date().toISOString(),
          });
        }
      }
      URL.revokeObjectURL(url);
      e.target.value = '';
    };
    img.src = url;
  }

  function handleReset() {
    setVerifyResult(null);
    setTestedPatientName(null);
    setCameraError(null);
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Vérification d’une Carte d’Urgence DMU
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Scannez la carte QR avec votre caméra ou importez une photo pour vérifier son authenticité et afficher les alertes vitales, même hors connexion.
          </p>
        </div>

        {verifyResult && (
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Nouvelle vérification
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-12 items-start">
        <div className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Scanner ou importer une carte
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Placez le QR Code de la carte imprimée ou du téléphone devant la caméra, ou chargez une image.
            </p>
          </div>

          {/* Live Camera Scanner */}
          {!cameraActive ? (
            <button
              type="button"
              onClick={() => startCamera()}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 transition-colors"
            >
              <Camera className="h-4 w-4" />
              Scanner avec la caméra
            </button>
          ) : (
            <div className="space-y-3">
              <div className="relative overflow-hidden rounded-xl border border-slate-300 bg-slate-950 aspect-[4/3]">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="h-full w-full object-cover"
                />
                <canvas ref={canvasRef} className="hidden" />
                {/* Viewfinder targeting guide */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="relative h-44 w-44">
                    <span className="absolute top-0 left-0 h-6 w-6 border-t-2 border-l-2 border-teal-400" />
                    <span className="absolute top-0 right-0 h-6 w-6 border-t-2 border-r-2 border-teal-400" />
                    <span className="absolute bottom-0 left-0 h-6 w-6 border-b-2 border-l-2 border-teal-400" />
                    <span className="absolute bottom-0 right-0 h-6 w-6 border-b-2 border-r-2 border-teal-400" />
                  </div>
                </div>
                <div className="absolute bottom-2 inset-x-0 text-center">
                  <span className="inline-block rounded bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-white">
                    Centrez le QR Code dans le cadre
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={toggleFacingMode}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Changer caméra
                </button>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 hover:bg-red-100"
                >
                  <CameraOff className="h-3.5 w-3.5" />
                  Arrêter la caméra
                </button>
              </div>
            </div>
          )}

          {cameraError && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              {cameraError}
            </div>
          )}

          {/* File Upload Fallback */}
          <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3.5 text-xs font-semibold text-slate-700 hover:border-teal-600 hover:bg-teal-50/40 transition-colors">
            <Upload className="h-4 w-4 text-teal-700" />
            Importer une image de carte QR (.png / .jpg)
            <input
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              className="hidden"
            />
          </label>

          {patients.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-4">
              <span className="block text-xs font-medium text-slate-600">
                Vérifier une carte d’exemple :
              </span>
              <div className="flex flex-wrap gap-2">
                {patients.map((p) => (
                  <button
                    key={p.imu}
                    type="button"
                    onClick={() => handleVerifyPatientCard(p, false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-teal-600 hover:bg-teal-50"
                  >
                    <QrCode className="h-3.5 w-3.5 text-teal-700" />
                    {p.prenom} {p.nom}
                  </button>
                ))}
              </div>
              {patients[0] && (
                <button
                  type="button"
                  onClick={() => handleVerifyPatientCard(patients[0], true)}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  Simuler une carte falsifiée
                </button>
              )}
            </div>
          )}
        </div>

        <div className="xl:col-span-7">
          {verifyResult ? (
            <div className="space-y-5">
              <div
                className={`rounded-xl border p-5 ${
                  verifyResult.validSignature && !verifyResult.expired
                    ? 'border-teal-200 bg-teal-50 text-teal-950'
                    : 'border-red-300 bg-red-50 text-red-950'
                }`}
              >
                <div className="flex items-center gap-2.5 text-base font-bold">
                  {verifyResult.validSignature && !verifyResult.expired ? (
                    <ShieldCheck className="h-5 w-5 text-teal-700 shrink-0" />
                  ) : (
                    <ShieldAlert className="h-5 w-5 text-red-700 shrink-0" />
                  )}
                  {verifyResult.validSignature && !verifyResult.expired
                    ? 'Carte médicale authentique et valide'
                    : 'Alerte : carte falsifiée, invalide ou expirée'}
                </div>
                <p className="mt-1.5 text-xs">
                  {verifyResult.validSignature
                    ? `L’authenticité de la carte${testedPatientName ? ` de ${testedPatientName}` : ''} a été confirmée hors-ligne sur cet appareil.`
                    : verifyResult.reason ||
                      'Le contenu de cette carte a été modifié ou ne provient pas d’un établissement de santé habilité.'}
                </p>
              </div>

              {verifyResult.validSignature && verifyResult.payload && (
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                    <div>
                      <p className="text-xs font-mono text-slate-500">
                        {verifyResult.payload.sub} · Né(e) le{' '}
                        {verifyResult.payload.patient.date_naissance}
                      </p>
                      <h3 className="mt-1 text-xl font-bold text-slate-900">
                        {verifyResult.payload.patient.nom} {verifyResult.payload.patient.prenom}
                      </h3>
                    </div>
                    <div className="rounded-lg bg-red-700 px-4 py-2 text-center text-white">
                      <span className="block text-[10px] uppercase tracking-wider text-red-100">
                        Groupe sanguin
                      </span>
                      <span className="font-mono text-2xl font-bold tabular-nums">
                        {verifyResult.payload.patient.groupe_sanguin}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-sm">
                    <div className="rounded-lg border border-red-200 bg-red-50/70 p-4">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-red-900">
                        <AlertTriangle className="h-3.5 w-3.5 text-red-700" />
                        Allergies signalées
                      </div>
                      <p className="mt-1.5 font-semibold text-red-800">
                        {verifyResult.payload.alertes.allergies.length > 0
                          ? verifyResult.payload.alertes.allergies.join(', ')
                          : 'Aucune allergie déclarée'}
                      </p>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <span className="block text-xs font-semibold text-slate-700">
                        Pathologies chroniques
                      </span>
                      <p className="mt-1.5 font-medium text-slate-900">
                        {verifyResult.payload.alertes.pathologies.length > 0
                          ? verifyResult.payload.alertes.pathologies.join(', ')
                          : 'Aucune'}
                      </p>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <span className="block text-xs font-semibold text-slate-700">
                        Traitements actifs
                      </span>
                      <p className="mt-1.5 text-slate-800">
                        {verifyResult.payload.alertes.traitements_actifs.length > 0
                          ? verifyResult.payload.alertes.traitements_actifs.join(', ')
                          : 'Aucun traitement enregistré'}
                      </p>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <span className="block text-xs font-semibold text-slate-700">
                        Personne à prévenir &amp; Couverture
                      </span>
                      <p className="mt-1.5 text-slate-800">
                        {verifyResult.payload.contacts_urgence[0]
                          ? `${verifyResult.payload.contacts_urgence[0].nom} (${verifyResult.payload.contacts_urgence[0].tel})`
                          : 'Non renseigné'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Couverture : {verifyResult.payload.couverture.type}{' '}
                        {verifyResult.payload.couverture.numero}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center">
              <Camera className="mx-auto h-10 w-10 text-slate-400" />
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                Prêt pour le scannage d’une carte
              </h3>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                Activez la caméra à gauche pour scanner directement une carte d’urgence DMU, importez une image ou choisissez un exemple de carte.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
