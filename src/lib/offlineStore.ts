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

// Legacy plaintext localStorage keys (purged immediately, never written again)
const LEGACY_CACHE_KEY = 'dmu_benin_offline_cache_v2';
const LEGACY_QUEUE_KEY = 'dmu_benin_sync_queue_v2';
const LEGACY_OTP_LOCAL_KEY = 'dmu_benin_local_otps_v2';

// Encrypted IndexedDB store (AES-256-GCM, key derived in memory only)
const IDB_NAME = 'dmu_benin_encrypted_offline_v1';
const IDB_STORE = 'vault';
const IDB_CACHE_RECORD = 'cache';
const IDB_QUEUE_RECORD = 'queue';
const IDB_OTPS_RECORD = 'otps';

const PBKDF2_ITERATIONS = 150_000;

interface EncryptedEnvelope {
  v: 1;
  alg: 'AES-GCM-256';
  salt: string; // base64
  iv: string; // base64
  ciphertext: string; // base64
  savedAt: string;
}

export interface LocalStoreCache {
  patients: PatientRecord[];
  staff: StaffAccount[];
  episodes: CareEpisode[];
  labResults: LabExamResult[];
  appointments: AppointmentRecord[];
  auditLogs: AuditEventRecord[];
  otps: OtpConsent[];
}

// Secret is kept strictly in JS memory — NEVER persisted to localStorage or IndexedDB
let activeSessionSecret: string | null = null;
const memoryFallback = new Map<string, EncryptedEnvelope>();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function purgeLegacyPlaintextStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_CACHE_KEY);
      window.localStorage.removeItem(LEGACY_QUEUE_KEY);
      window.localStorage.removeItem(LEGACY_OTP_LOCAL_KEY);
    }
  } catch {
    // ignore storage access errors
  }
}

// Run immediately on module load so any old plaintext records are removed
purgeLegacyPlaintextStorage();

export function setOfflineEncryptionSecret(secret: string | null): void {
  activeSessionSecret = secret && secret.length >= 16 ? secret : null;
}

function hasWebCrypto(): boolean {
  return typeof window !== 'undefined' && Boolean(window.crypto?.subtle);
}

async function deriveAesKey(secret: string, salt: Uint8Array): Promise<CryptoKey> {
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(secret)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    {name: 'AES-GCM', length: 256},
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptJson(data: unknown, secret: string): Promise<EncryptedEnvelope> {
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(secret, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = await window.crypto.subtle.encrypt(
    {name: 'AES-GCM', iv: toArrayBuffer(iv)},
    key,
    toArrayBuffer(plaintext),
  );
  return {
    v: 1,
    alg: 'AES-GCM-256',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    savedAt: new Date().toISOString(),
  };
}

async function decryptJson<T>(envelope: EncryptedEnvelope, secret: string): Promise<T | null> {
  if (!envelope || envelope.v !== 1 || envelope.alg !== 'AES-GCM-256') return null;
  try {
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    const key = await deriveAesKey(secret, salt);
    const plaintext = await window.crypto.subtle.decrypt(
      {name: 'AES-GCM', iv: toArrayBuffer(iv)},
      key,
      toArrayBuffer(ciphertext),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
  } catch {
    return null;
  }
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, value: EncryptedEnvelope): Promise<void> {
  memoryFallback.set(key, value);
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbGet(key: string): Promise<EncryptedEnvelope | null> {
  const db = await openVaultDb();
  if (!db) return memoryFallback.get(key) || null;
  return new Promise<EncryptedEnvelope | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as EncryptedEnvelope) || memoryFallback.get(key) || null);
      };
      req.onerror = () => {
        db.close();
        resolve(memoryFallback.get(key) || null);
      };
    } catch {
      db.close();
      resolve(memoryFallback.get(key) || null);
    }
  });
}

async function idbClearAll(): Promise<void> {
  memoryFallback.clear();
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function saveLocalCache(cache: LocalStoreCache): Promise<void> {
  if (!activeSessionSecret || !hasWebCrypto()) return;
  try {
    const envelope = await encryptJson(cache, activeSessionSecret);
    await idbPut(IDB_CACHE_RECORD, envelope);
  } catch {
    // never fall back to plaintext localStorage
  }
}

export async function loadLocalCache(): Promise<LocalStoreCache | null> {
  if (!activeSessionSecret || !hasWebCrypto()) return null;
  const envelope = await idbGet(IDB_CACHE_RECORD);
  if (!envelope) return null;
  return decryptJson<LocalStoreCache>(envelope, activeSessionSecret);
}

export async function saveSyncQueue(queue: OfflineSyncItem[]): Promise<void> {
  if (!activeSessionSecret || !hasWebCrypto()) return;
  try {
    const envelope = await encryptJson(queue, activeSessionSecret);
    await idbPut(IDB_QUEUE_RECORD, envelope);
  } catch {
    // never fall back to plaintext localStorage
  }
}

export async function loadSyncQueue(): Promise<OfflineSyncItem[]> {
  if (!activeSessionSecret || !hasWebCrypto()) return [];
  const envelope = await idbGet(IDB_QUEUE_RECORD);
  if (!envelope) return [];
  return (await decryptJson<OfflineSyncItem[]>(envelope, activeSessionSecret)) || [];
}

export async function saveLocalOtps(otps: OtpConsent[]): Promise<void> {
  if (!activeSessionSecret || !hasWebCrypto()) return;
  try {
    const envelope = await encryptJson(otps, activeSessionSecret);
    await idbPut(IDB_OTPS_RECORD, envelope);
  } catch {
    // never fall back to plaintext localStorage
  }
}

export async function loadLocalOtps(): Promise<OtpConsent[]> {
  if (!activeSessionSecret || !hasWebCrypto()) return [];
  const envelope = await idbGet(IDB_OTPS_RECORD);
  if (!envelope) return [];
  return (await decryptJson<OtpConsent[]>(envelope, activeSessionSecret)) || [];
}

export function clearLocalCache(): void {
  activeSessionSecret = null;
  purgeLegacyPlaintextStorage();
  void idbClearAll();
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
