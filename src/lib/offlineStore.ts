import type {
  AppointmentRecord,
  AuditEventRecord,
  CareEpisode,
  LabExamResult,
  OfflineSyncItem,
  OtpConsent,
  PatientRecord,
  StaffAccount,
} from '../types/dmu';

const CACHE_KEY = 'dmu_benin_offline_cache_v2';
const QUEUE_KEY = 'dmu_benin_sync_queue_v2';
const OTP_LOCAL_KEY = 'dmu_benin_local_otps_v2';

export interface LocalStoreCache {
  patients: PatientRecord[];
  staff: StaffAccount[];
  episodes: CareEpisode[];
  labResults: LabExamResult[];
  appointments: AppointmentRecord[];
  auditLogs: AuditEventRecord[];
  otps: OtpConsent[];
}

export function loadLocalCache(): LocalStoreCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as LocalStoreCache) : null;
  } catch {
    return null;
  }
}

export function saveLocalCache(cache: LocalStoreCache): void {
  localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
}

export function loadSyncQueue(): OfflineSyncItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as OfflineSyncItem[]) : [];
  } catch {
    return [];
  }
}

export function saveSyncQueue(queue: OfflineSyncItem[]): void {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export function loadLocalOtps(): OtpConsent[] {
  try {
    const raw = localStorage.getItem(OTP_LOCAL_KEY);
    return raw ? (JSON.parse(raw) as OtpConsent[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalOtps(otps: OtpConsent[]): void {
  localStorage.setItem(OTP_LOCAL_KEY, JSON.stringify(otps));
}

export function clearLocalCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
    localStorage.removeItem(QUEUE_KEY);
    localStorage.removeItem(OTP_LOCAL_KEY);
  } catch {
    // ignore storage errors
  }
}

export function evaluateCriticalVitals(params: {
  taSystolique: number;
  taDiastolique: number;
  temperature: number;
  pouls: number;
  spo2: number;
  glycemie: number;
}): string[] {
  const alerts: string[] = [];
  if (params.taSystolique > 180 || params.taDiastolique > 110) {
    alerts.push(`Poussée hypertensive sévère (${params.taSystolique}/${params.taDiastolique} mmHg)`);
  } else if (params.taSystolique < 90 || params.taDiastolique < 60) {
    alerts.push(`Hypotension artérielle (${params.taSystolique}/${params.taDiastolique} mmHg)`);
  }
  if (params.spo2 < 90) {
    alerts.push(`Hypoxémie critique (SpO₂ ${params.spo2} % < 90 %)`);
  }
  if (params.glycemie > 3.0) {
    alerts.push(`Hyperglycémie majeure (${params.glycemie.toFixed(2)} g/L > 3,00 g/L)`);
  } else if (params.glycemie < 0.5) {
    alerts.push(`Hypoglycémie sévère (${params.glycemie.toFixed(2)} g/L < 0,50 g/L)`);
  }
  if (params.temperature >= 39.5) {
    alerts.push(`Hyperthermie sévère (${params.temperature.toFixed(1)} °C)`);
  } else if (params.temperature <= 35.0) {
    alerts.push(`Hypothermie (${params.temperature.toFixed(1)} °C)`);
  }
  if (params.pouls > 130) {
    alerts.push(`Tachycardie sévère (${params.pouls} bpm)`);
  } else if (params.pouls < 45) {
    alerts.push(`Bradycardie sévère (${params.pouls} bpm)`);
  }
  return alerts;
}
