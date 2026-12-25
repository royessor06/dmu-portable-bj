import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {deflateRaw} from 'pako';
import {desc, eq} from 'drizzle-orm';
import {db} from './index.ts';
import {patients, qrCards, signingKeys} from './schema.ts';

const SERVER_KEY_DIR = path.join(process.cwd(), 'data', '.keys');
const SERVER_KEY_FILE = path.join(SERVER_KEY_DIR, 'es256-signing-key.json');

interface ServerKeyRecord {
  kid: string;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}

let cachedKey: ServerKeyRecord | null = null;

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function loadPrivateKeyFromEnv(): ServerKeyRecord | null {
  const raw = process.env['DMU_QR_SIGNING_PRIVATE_JWK'];
  if (!raw || raw.trim().length < 20) return null;
  try {
    const parsed = JSON.parse(raw) as JsonWebKey & {kid?: string};
    if (!parsed.d || !parsed.x || !parsed.y || parsed.crv !== 'P-256') {
      console.error('DMU_QR_SIGNING_PRIVATE_JWK is missing required P-256 JWK fields.');
      return null;
    }
    const publicJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: parsed.x,
      y: parsed.y,
      ext: true,
      key_ops: ['verify'],
    };
    const kid =
      parsed.kid && parsed.kid.trim().length > 0
        ? parsed.kid.trim()
        : `bj-dmu-${sha256Hex(JSON.stringify(publicJwk)).slice(0, 10)}`;
    return {
      kid,
      publicJwk,
      privateJwk: parsed,
    };
  } catch (err) {
    console.error('Failed to parse DMU_QR_SIGNING_PRIVATE_JWK:', err);
    return null;
  }
}

function loadOrCreateServerKeyFile(): ServerKeyRecord {
  if (!fs.existsSync(SERVER_KEY_DIR)) {
    fs.mkdirSync(SERVER_KEY_DIR, {recursive: true, mode: 0o700});
  }
  if (fs.existsSync(SERVER_KEY_FILE)) {
    const existing = JSON.parse(fs.readFileSync(SERVER_KEY_FILE, 'utf-8')) as ServerKeyRecord;
    if (existing.kid && existing.publicJwk && existing.privateJwk) {
      return existing;
    }
  }
  const {publicKey, privateKey} = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const publicJwk = publicKey.export({format: 'jwk'}) as JsonWebKey;
  const privateJwk = privateKey.export({format: 'jwk'}) as JsonWebKey;
  const kid = `bj-dmu-${sha256Hex(JSON.stringify({x: publicJwk.x, y: publicJwk.y})).slice(0, 10)}`;
  const record: ServerKeyRecord = {kid, publicJwk, privateJwk};
  fs.writeFileSync(SERVER_KEY_FILE, JSON.stringify(record, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  return record;
}

export async function ensureActiveSigningKey(): Promise<ServerKeyRecord> {
  if (cachedKey) return cachedKey;

  const key = loadPrivateKeyFromEnv() || loadOrCreateServerKeyFile();
  const privateKeyRef = process.env['DMU_QR_SIGNING_PRIVATE_JWK']
    ? 'env:DMU_QR_SIGNING_PRIVATE_JWK'
    : 'server-keystore:es256-signing-key.json';

  await db
    .insert(signingKeys)
    .values({
      kid: key.kid,
      publicJwk: key.publicJwk,
      privateKeyRef,
      status: 'ACTIVE',
    })
    .onConflictDoNothing({target: signingKeys.kid});

  cachedKey = key;
  return key;
}

export async function getPublicSigningKeys(): Promise<Array<{kid: string; publicJwk: JsonWebKey; status: string}>> {
  await ensureActiveSigningKey();
  const rows = await db
    .select({
      kid: signingKeys.kid,
      publicJwk: signingKeys.publicJwk,
      status: signingKeys.status,
    })
    .from(signingKeys)
    .orderBy(desc(signingKeys.createdAt));

  return rows.filter((r) => r.status !== 'REVOKED');
}

function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

export async function signPatientQrOnServer(params: {
  patientImu: string;
  patientRecord: {
    imu: string;
    nom: string;
    prenom: string;
    dateNaissance: string;
    sexe: 'F' | 'M';
    groupeSanguin: string;
    photoHash: string;
    allergies: Array<{substance: string; codeCim10: string}>;
    pathologies: Array<{libelle: string; codeCim10: string}>;
    traitementsActifs: Array<{medicament: string; posologie: string; statut?: string}>;
    contactsUrgence: Array<{nom: string; tel: string; lien: string}>;
    couverture: {type: string; numero: string};
  };
}) {
  const activeKey = await ensureActiveSigningKey();
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + 365 * 24 * 3600;
  const p = params.patientRecord;

  const payload = {
    ver: '1.0' as const,
    typ: 'DMU-BENIN-URGENCE' as const,
    iss: 'DMU-PORTABLE-BENIN',
    iat: nowSec,
    exp: expSec,
    sub: p.imu,
    patient: {
      nom: p.nom,
      prenom: p.prenom,
      date_naissance: p.dateNaissance,
      sexe: p.sexe,
      groupe_sanguin: p.groupeSanguin,
      photo_ref: p.photoHash.slice(0, 16),
    },
    alertes: {
      allergies: p.allergies.map((a) => `${a.substance} (${a.codeCim10})`),
      pathologies: p.pathologies.map((m) => `${m.libelle} (${m.codeCim10})`),
      traitements_actifs: p.traitementsActifs
        .filter((t) => !t.statut || t.statut === 'En cours')
        .map((t) => `${t.medicament} — ${t.posologie}`),
    },
    contacts_urgence: p.contactsUrgence,
    couverture: {
      type: p.couverture.type,
      numero: p.couverture.numero,
    },
  };

  const wire = {
    s: payload.sub,
    i: payload.iat,
    e: payload.exp,
    n: payload.patient.nom,
    p: payload.patient.prenom,
    d: payload.patient.date_naissance,
    x: payload.patient.sexe,
    g: payload.patient.groupe_sanguin,
    h: payload.patient.photo_ref.slice(0, 8),
    a: payload.alertes.allergies,
    m: payload.alertes.pathologies,
    t: payload.alertes.traitements_actifs,
    u: payload.contacts_urgence.slice(0, 2).map((c) => [c.nom, c.tel, c.lien]),
    c: [payload.couverture.type, payload.couverture.numero],
  };

  const header = {alg: 'ES256', zip: 'DEF', kid: activeKey.kid};
  const encodedHeader = toBase64Url(Buffer.from(JSON.stringify(header), 'utf-8'));
  const compressed = deflateRaw(new TextEncoder().encode(JSON.stringify(wire)), {level: 9});
  const encodedPayload = toBase64Url(compressed);
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const privateKeyObj = crypto.createPrivateKey({
    key: activeKey.privateJwk as crypto.JsonWebKey,
    format: 'jwk',
  });
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf-8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });
  const encodedSig = toBase64Url(sig);
  const jws = `${signingInput}.${encodedSig}`;
  const qrString = `dmu1:${jws}`;

  // Record issuance metadata in qr_cards (non-blocking if patient row lookup succeeds)
  const [patRow] = await db
    .select({id: patients.id})
    .from(patients)
    .where(eq(patients.imu, params.patientImu))
    .limit(1);

  if (patRow) {
    await db.insert(qrCards).values({
      patientId: patRow.id,
      version: 1,
      kid: activeKey.kid,
      payloadHash: sha256Hex(jws),
      expiresAt: new Date(expSec * 1000),
    });
  }

  return {
    payload,
    jws,
    qrString,
    byteSize: Buffer.byteLength(qrString, 'utf-8'),
    compressedBytes: compressed.length,
    kid: activeKey.kid,
  };
}
