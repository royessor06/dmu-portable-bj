import {inflateRaw} from 'pako';
import type {AuditEventRecord, CareEpisode, PatientRecord, QrPayload, SignedQrArtifact} from '../types/dmu';

const LEGACY_KEYPAIR_STORAGE_KEY = 'dmu_benin_es256_keypair_v1';
const PUBLIC_KEYS_CACHE_KEY = 'dmu_benin_server_jwks_v1';
const SIGNED_QR_CACHE_PREFIX = 'dmu_benin_last_signed_qr_v1:';

// Immediately purge any legacy client-side signing private key left in browser storage
export function purgeLegacyClientSigningKey(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_KEYPAIR_STORAGE_KEY);
    }
  } catch {
    // ignore storage access errors
  }
}
purgeLegacyClientSigningKey();

interface CachedPublicKey {
  kid: string;
  publicJwk: JsonWebKey;
  status?: string;
}

export function cacheServerPublicKeys(keys: CachedPublicKey[]): void {
  try {
    localStorage.setItem(PUBLIC_KEYS_CACHE_KEY, JSON.stringify(keys));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedServerPublicKeys(): CachedPublicKey[] {
  try {
    const raw = localStorage.getItem(PUBLIC_KEYS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function refreshServerPublicKeys(): Promise<CachedPublicKey[]> {
  try {
    const resp = await fetch('/api/qr/public-keys');
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data.keys) && data.keys.length > 0) {
        cacheServerPublicKeys(data.keys);
        return data.keys;
      }
    }
  } catch {
    // remain offline using cached keys
  }
  return getCachedServerPublicKeys();
}

export function saveLastSignedQr(patientImu: string, artifact: SignedQrArtifact): void {
  if (!patientImu || !artifact?.qrString?.startsWith('dmu1:') || !artifact.kid) return;
  try {
    localStorage.setItem(
      `${SIGNED_QR_CACHE_PREFIX}${patientImu.toUpperCase()}`,
      JSON.stringify(artifact),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function loadLastSignedQr(patientImu: string): SignedQrArtifact | null {
  if (!patientImu) return null;
  try {
    const raw = localStorage.getItem(`${SIGNED_QR_CACHE_PREFIX}${patientImu.toUpperCase()}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SignedQrArtifact;
    if (!parsed?.qrString?.startsWith('dmu1:') || !parsed.kid || !parsed.payload) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearCachedSignedQrs(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(SIGNED_QR_CACHE_PREFIX) || k === LEGACY_KEYPAIR_STORAGE_KEY)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}

export async function requestServerSignedQr(
  patientImu: string,
  authHeaders: Record<string, string>,
  isOffline = false,
): Promise<SignedQrArtifact | null> {
  const normalizedImu = patientImu.trim().toUpperCase();
  if (!normalizedImu) return null;

  if (!isOffline && authHeaders.Authorization) {
    try {
      const resp = await fetch('/api/qr/sign', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({patientImu: normalizedImu}),
      });
      if (resp.ok) {
        const artifact = (await resp.json()) as SignedQrArtifact;
        if (artifact?.qrString?.startsWith('dmu1:') && artifact.kid) {
          saveLastSignedQr(normalizedImu, artifact);
          return artifact;
        }
      }
    } catch {
      // offline or unreachable: fall back strictly to the last server-signed QR
    }
  }

  return loadLastSignedQr(normalizedImu);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function utf8ToBytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256HexClient(input: string): Promise<string> {
  const digest = await window.crypto.subtle.digest('SHA-256', toArrayBuffer(utf8ToBytes(input)));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

interface CompactWirePayload {
  v?: number;
  s: string;
  i: number;
  e: number;
  n: string;
  p: string;
  d: string;
  x: 'F' | 'M';
  g: PatientRecord['groupeSanguin'];
  h?: string;
  a?: string[];
  m?: string[];
  t?: string[];
  u?: Array<[string, string, string?]>;
  c?: [string, string];
}

function fromCompactWire(w: CompactWirePayload): QrPayload {
  const isV2 = w.v === 2 || (!w.m && !w.t && !w.c && !w.h);
  return {
    ver: isV2 ? '2.0' : '1.0',
    typ: 'DMU-BENIN-URGENCE',
    iss: 'DMU-PORTABLE-BENIN',
    iat: w.i,
    exp: w.e,
    sub: w.s,
    patient: {
      nom: w.n,
      prenom: w.p,
      date_naissance: w.d,
      sexe: w.x,
      groupe_sanguin: w.g,
      ...(w.h ? {photo_ref: w.h} : {}),
    },
    alertes: {
      allergies: w.a || [],
      ...(w.m && w.m.length > 0 ? {pathologies: w.m} : {}),
      ...(w.t && w.t.length > 0 ? {traitements_actifs: w.t} : {}),
    },
    contacts_urgence: (w.u || []).slice(0, 1).map(([nom, tel, lien]) => ({
      nom,
      tel,
      lien: lien || '',
    })),
    ...(w.c ? {couverture: {type: w.c[0] || 'Aucune', numero: w.c[1] || ''}} : {}),
  };
}

export interface OfflineVerificationResult {
  validSignature: boolean;
  expired: boolean;
  reason: string;
  kid?: string;
  alg?: string;
  payload?: QrPayload;
  rawByteSize: number;
  verifiedOfflineAt: string;
}

export async function verifyQrOffline(rawInput: string): Promise<OfflineVerificationResult> {
  const trimmed = rawInput.trim();
  const rawByteSize = utf8ToBytes(trimmed).length;
  const verifiedOfflineAt = new Date().toISOString();

  if (!trimmed) {
    return {
      validSignature: false,
      expired: false,
      reason: 'Aucune donnée QR fournie.',
      rawByteSize: 0,
      verifiedOfflineAt,
    };
  }

  const token = trimmed.startsWith('dmu1:') ? trimmed.slice(5) : trimmed;
  const parts = token.split('.');
  if (parts.length !== 3) {
    return {
      validSignature: false,
      expired: false,
      reason: 'Format JWS invalide (3 segments attendus : header.payload.signature).',
      rawByteSize,
      verifiedOfflineAt,
    };
  }

  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(bytesToUtf8(base64UrlToBytes(headerB64)));
    if (header.alg !== 'ES256' || typeof header.kid !== 'string' || header.kid.trim().length === 0) {
      return {
        validSignature: false,
        expired: false,
        reason: 'Algorithme ou identifiant de clé (kid) invalide. Seules les cartes officielles ES256 sont acceptées.',
        kid: header.kid,
        alg: header.alg,
        rawByteSize,
        verifiedOfflineAt,
      };
    }
    const payloadBytes = base64UrlToBytes(payloadB64);
    let payloadJson: string;
    if (header.zip === 'DEF') {
      payloadJson = bytesToUtf8(inflateRaw(payloadBytes));
    } else {
      payloadJson = bytesToUtf8(payloadBytes);
    }
    const parsed = JSON.parse(payloadJson);
    const payload: QrPayload =
      parsed && typeof parsed.s === 'string'
        ? fromCompactWire(parsed as CompactWirePayload)
        : (parsed as QrPayload);

    // Match strictly by header.kid against cached/fetched official server public keys
    let matchedJwk: JsonWebKey | null = null;
    let cachedKeys = getCachedServerPublicKeys();
    const findByKid = (list: CachedPublicKey[]) =>
      list.find((k) => k.kid === header.kid)?.publicJwk || null;

    matchedJwk = findByKid(cachedKeys);
    if (!matchedJwk && typeof navigator !== 'undefined' && navigator.onLine) {
      cachedKeys = await refreshServerPublicKeys();
      matchedJwk = findByKid(cachedKeys);
    }
    if (!matchedJwk) {
      return {
        validSignature: false,
        expired: false,
        reason: 'Clé publique serveur introuvable pour ce QR code (connectez-vous une fois pour mettre en cache la clé officielle).',
        kid: header.kid,
        alg: header.alg,
        payload,
        rawByteSize,
        verifiedOfflineAt,
      };
    }

    const publicKey = await window.crypto.subtle.importKey(
      'jwk',
      matchedJwk,
      {name: 'ECDSA', namedCurve: 'P-256'},
      false,
      ['verify'],
    );

    const sigBytes = base64UrlToBytes(sigB64);
    const signingInput = utf8ToBytes(`${headerB64}.${payloadB64}`);
    const isValid = await window.crypto.subtle.verify(
      {name: 'ECDSA', hash: 'SHA-256'},
      publicKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(signingInput),
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const expired = typeof payload.exp === 'number' && payload.exp < nowSec;

    if (!isValid) {
      return {
        validSignature: false,
        expired,
        reason: 'Signature cryptographique ES256 invalide : contenu potentiellement altéré ou clé non reconnue.',
        kid: header.kid,
        alg: header.alg,
        payload,
        rawByteSize,
        verifiedOfflineAt,
      };
    }

    return {
      validSignature: true,
      expired,
      reason: expired
        ? 'Signature ES256 valide, mais la carte a dépassé sa date d’expiration.'
        : 'Signature ES256 authentique vérifiée localement (WebCrypto P-256, 0 appel réseau).',
      kid: header.kid,
      alg: header.alg,
      payload,
      rawByteSize,
      verifiedOfflineAt,
    };
  } catch (err) {
    return {
      validSignature: false,
      expired: false,
      reason: `Décodage impossible : ${err instanceof Error ? err.message : 'données corrompues'}`,
      rawByteSize,
      verifiedOfflineAt,
    };
  }
}

export function buildClientFhirBundle(
  patient: PatientRecord,
  episodes: CareEpisode[],
  auditLogs: AuditEventRecord[],
) {
  const patientEpisodes = episodes.filter((e) => e.patientImu === patient.imu);
  const patientAudits = auditLogs.filter((a) => a.patientImu === patient.imu);

  const entries: unknown[] = [
    {
      fullUrl: `urn:uuid:patient-${patient.imu}`,
      resource: {
        resourceType: 'Patient',
        id: patient.imu,
        identifier: [
          {system: 'https://sante.gouv.bj/imu', value: patient.imu},
          ...(patient.npi ? [{system: 'https://anip.bj/npi', value: patient.npi}] : []),
        ],
        name: [{family: patient.nom, given: [patient.prenom]}],
        gender: patient.sexe === 'F' ? 'female' : 'male',
        birthDate: patient.dateNaissance,
        telecom: [{system: 'phone', value: patient.telephone}],
        extension: [
          {
            url: 'https://dmu.bj/fhir/StructureDefinition/blood-group',
            valueString: patient.groupeSanguin,
          },
        ],
      },
    },
    ...patient.allergies.map((al, idx) => ({
      fullUrl: `urn:uuid:allergy-${patient.imu}-${idx}`,
      resource: {
        resourceType: 'AllergyIntolerance',
        id: `${patient.imu}-alg-${idx}`,
        clinicalStatus: {
          coding: [{system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: 'active'}],
        },
        criticality: al.severite === 'Critique' ? 'high' : 'low',
        code: {
          coding: [{system: 'http://hl7.org/fhir/sid/icd-10', code: al.codeCim10, display: al.substance}],
          text: al.substance,
        },
        patient: {reference: `Patient/${patient.imu}`},
      },
    })),
    ...patient.pathologies.map((cond, idx) => ({
      fullUrl: `urn:uuid:condition-${patient.imu}-${idx}`,
      resource: {
        resourceType: 'Condition',
        id: `${patient.imu}-cond-${idx}`,
        clinicalStatus: {
          coding: [{system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active'}],
        },
        code: {
          coding: [{system: 'http://hl7.org/fhir/sid/icd-10', code: cond.codeCim10, display: cond.libelle}],
          text: cond.libelle,
        },
        subject: {reference: `Patient/${patient.imu}`},
      },
    })),
    ...patient.traitementsActifs.map((med, idx) => ({
      fullUrl: `urn:uuid:med-${patient.imu}-${idx}`,
      resource: {
        resourceType: 'MedicationStatement',
        id: `${patient.imu}-med-${idx}`,
        status: 'active',
        medicationCodeableConcept: {text: med.medicament},
        dosage: [{text: med.posologie}],
        subject: {reference: `Patient/${patient.imu}`},
      },
    })),
  ];

  for (const ep of patientEpisodes) {
    if (ep.vitals) {
      const v = ep.vitals;
      entries.push({
        fullUrl: `urn:uuid:obs-${v.id}`,
        resource: {
          resourceType: 'Observation',
          id: v.id,
          status: 'final',
          category: [
            {coding: [{system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'vital-signs'}]},
          ],
          code: {text: 'Constantes vitales d’urgence'},
          effectiveDateTime: v.recordedAt,
          subject: {reference: `Patient/${patient.imu}`},
          component: [
            {code: {text: 'TA Systolique'}, valueQuantity: {value: v.taSystolique, unit: 'mmHg'}},
            {code: {text: 'TA Diastolique'}, valueQuantity: {value: v.taDiastolique, unit: 'mmHg'}},
            {code: {text: 'Température'}, valueQuantity: {value: v.temperature, unit: '°C'}},
            {code: {text: 'Pouls'}, valueQuantity: {value: v.pouls, unit: 'bpm'}},
            {code: {text: 'SpO2'}, valueQuantity: {value: v.spo2, unit: '%'}},
            {code: {text: 'Glycémie'}, valueQuantity: {value: v.glycemie, unit: 'g/L'}},
          ],
        },
      });
    }
  }

  for (const aud of patientAudits) {
    entries.push({
      fullUrl: `urn:uuid:audit-${aud.id}`,
      resource: {
        resourceType: 'AuditEvent',
        id: aud.id,
        recorded: aud.timestamp,
        outcome: '0',
        action: aud.mode === 'MISE_A_JOUR_QR' ? 'U' : 'R',
        subtype: [{code: aud.mode, display: aud.motif}],
        agent: [{name: aud.acteurNom, role: [{text: aud.acteurRole}]}],
        source: {observer: {display: aud.etablissement}},
        entity: [{what: {reference: `Patient/${patient.imu}`}}],
      },
    });
  }

  return {
    resourceType: 'Bundle',
    id: `dmu-bj-${patient.imu}`,
    type: 'collection',
    timestamp: new Date().toISOString(),
    entry: entries,
  };
}
