import 'dotenv/config';
import express, {type NextFunction, type Request, type Response} from 'express';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer as createViteServer} from 'vite';
import {
  activateBreakGlassAccess,
  activatePreregisteredAccount,
  checkPreregistered,
  claimNationalAdmin,
  createPatientOtp,
  DmuRepoError,
  generateAccountInvitation,
  getBootstrapStatus,
  getFilteredState,
  loginWithPassword,
  processSyncItems,
  resolveFirebaseAuthContext,
  resolvePasswordSession,
  revokeAccessGrant,
  revokeDbSession,
  revokePatientOtp,
  verifyOtpAndGrantAccess,
  type AuthContext,
} from './src/db/dmuRepo.ts';
import {
  addConsultationAddendum,
  addLabResultAddendum,
  addStructuredClinicalEntry,
  createEstablishmentRecord,
  createServiceRecord,
  getMedicalDocumentDownload,
  listEstablishmentsAndServices,
  listMedicalDocuments,
  listNotificationsForUser,
  markNotificationRead,
  uploadMedicalDocument,
  verifyAuditChain,
} from './src/db/p1Repo.ts';
import {getPublicSigningKeys, signPatientQrOnServer} from './src/db/qrSigner.ts';
import {runIdempotentSeed} from './src/db/seed.ts';
import {verifyFirebaseBearerToken} from './src/middleware/auth.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface AuthenticatedRequest extends Request {
  authCtx?: AuthContext;
  rawToken?: string;
}

// In-memory rate limiter for auth & OTP endpoints
const rateLimitBuckets = new Map<string, {count: number; resetAt: number}>();
function checkRateLimit(key: string, maxAttempts = 12, windowMs = 5 * 60 * 1000): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, {count: 1, resetAt: now + windowMs});
    return true;
  }
  if (bucket.count >= maxAttempts) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function sendError(res: Response, err: unknown, fallback = 'Erreur interne du serveur.') {
  if (err instanceof DmuRepoError) {
    res.status(err.status).json({error: err.message, ...(err.code ? {code: err.code} : {})});
    return;
  }
  console.error('[DMU API Error]:', err);
  res.status(500).json({error: fallback});
}

// Unified authentication: accepts DB-persisted password session tokens OR Firebase Google ID tokens
async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({error: 'Authentification requise.'});
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({error: 'Authentification requise.'});
    return;
  }

  // 1. Password session (dmu_...) backed by PostgreSQL sessions table
  if (token.startsWith('dmu_')) {
    const ctx = await resolvePasswordSession(token);
    if (!ctx) {
      res.status(401).json({error: 'Session expirée ou invalide. Veuillez vous reconnecter.'});
      return;
    }
    req.authCtx = ctx;
    req.rawToken = token;
    next();
    return;
  }

  // 2. Firebase Google Sign-In ID token verified server-side, role locked in PostgreSQL
  const decoded = await verifyFirebaseBearerToken(token);
  if (!decoded) {
    res.status(401).json({error: 'Session Google invalide ou expirée.'});
    return;
  }
  const ctx = await resolveFirebaseAuthContext(decoded);
  if (!ctx) {
    res.status(403).json({
      error:
        'Votre compte Google n’est pas encore habilité. Demandez à l’administration ou à l’accueil d’enregistrer votre adresse e-mail.',
    });
    return;
  }
  req.authCtx = ctx;
  req.rawToken = token;
  next();
}

function serializeSession(ctx: AuthContext) {
  return {
    role: ctx.role,
    displayName: ctx.displayName,
    identifier: ctx.identifiant,
    establishment: ctx.establishment,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '6mb'}));

  // Idempotent seed on startup (non-blocking so port 3000 binds immediately)
  runIdempotentSeed().catch((err) => {
    console.error('[DMU Seed Warning]: Unable to run initial seed yet:', err);
  });

  app.get('/api/health', (_req, res) => {
    res.json({status: 'ok', service: 'DMU Portable Bénin'});
  });

  // Public ES256 JWKS for offline QR signature verification (public keys ONLY)
  app.get('/api/qr/public-keys', async (_req, res) => {
    try {
      const keys = await getPublicSigningKeys();
      res.json({keys});
    } catch (err) {
      sendError(res, err, 'Impossible de récupérer les clés publiques.');
    }
  });

  // Server-side ES256 QR signing (private key never leaves server)
  app.post('/api/qr/sign', requireAuth, async (req: AuthenticatedRequest, res) => {
    const ctx = req.authCtx!;
    try {
      const requestedImu = String(req.body?.patientImu || '').trim().toUpperCase();
      if (!requestedImu) {
        res.status(400).json({error: 'IMU patient requis.'});
        return;
      }
      if (ctx.role === 'patient' && requestedImu !== ctx.identifiant.toUpperCase()) {
        res.status(403).json({error: 'Accès interdit à la carte d’un autre patient.'});
        return;
      }
      const state = await getFilteredState(ctx);
      const patient = state.patients.find((p) => p.imu.toUpperCase() === requestedImu);
      if (!patient) {
        res.status(404).json({error: 'Dossier patient introuvable.'});
        return;
      }
      const artifact = await signPatientQrOnServer({
        patientImu: patient.imu,
        patientRecord: patient,
      });
      res.json(artifact);
    } catch (err) {
      sendError(res, err, 'Impossible de signer la carte QR.');
    }
  });

  // Public bootstrap metadata (ZERO PII)
  app.get('/api/auth/bootstrap-status', async (_req, res) => {
    try {
      const status = await getBootstrapStatus();
      res.json(status);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/auth/admin-claim', async (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`claim:${ip}`, 8, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de tentatives. Réessayez dans quelques minutes.'});
      return;
    }
    try {
      const result = await claimNationalAdmin(
        {
          motDePasse: req.body?.motDePasse,
          setupCode: req.body?.setupCode,
        },
        ip,
        req.headers['user-agent'],
      );
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/auth/check-preregistered', async (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`check:${ip}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de requêtes. Patientez quelques minutes.'});
      return;
    }
    try {
      const result = await checkPreregistered(req.body?.identifiant);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/invitations', requireAuth, async (req: AuthenticatedRequest, res) => {
    const ctx = req.authCtx!;
    if (!checkRateLimit(`invite:${ctx.identifiant}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de codes générés. Patientez quelques minutes.'});
      return;
    }
    try {
      const result = await generateAccountInvitation(ctx, {
        identifiant: String(req.body?.identifiant || ''),
        ttlHours: req.body?.ttlHours,
        ipAddress: req.ip || undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/auth/activate', async (req, res) => {
    const ip = req.ip || 'local';
    const {identifiant, codeInvitation, dateNaissance, etablissement, motDePasse} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    if (!checkRateLimit(`activate:${ip}:${q}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({error: 'Trop de tentatives d’activation. Réessayez plus tard.'});
      return;
    }
    try {
      const result = await activatePreregisteredAccount({
        identifiant: q,
        codeInvitation: String(codeInvitation || ''),
        dateNaissance,
        etablissement,
        motDePasse,
        ipAddress: ip,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const ip = req.ip || 'local';
    const {identifiant, motDePasse, etablissement} = req.body || {};
    const q = String(identifiant || '').trim().toUpperCase();
    if (!checkRateLimit(`login:${ip}:${q}`, 12, 5 * 60 * 1000)) {
      res.status(429).json({
        error: 'Trop de tentatives de connexion. Patientez 5 minutes avant de réessayer.',
      });
      return;
    }
    try {
      const result = await loginWithPassword({
        identifiant: q,
        motDePasse,
        etablissement,
        ip,
        userAgent: req.headers['user-agent'],
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Resolve Google Sign-In ID token against PostgreSQL user_assignments
  app.post('/api/auth/firebase-session', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({session: serializeSession(req.authCtx!)});
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({session: serializeSession(req.authCtx!)});
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (req.rawToken?.startsWith('dmu_')) {
      await revokeDbSession(req.rawToken);
    }
    res.json({ok: true});
  });

  // Protected role-filtered state endpoint (single PostgreSQL source of truth)
  app.get('/api/state', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const state = await getFilteredState(req.authCtx!);
      res.json(state);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Protected RBAC-enforced atomic sync endpoint
  app.post('/api/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      const result = await processSyncItems(req.authCtx!, items, req.ip || undefined);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  // OTP consent endpoints (hashed in PostgreSQL, never exposed to doctors)
  app.post('/api/otp/create', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await createPatientOtp(req.authCtx!, String(req.body?.patientImu || ''));
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/otp/revoke', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await revokePatientOtp(req.authCtx!, String(req.body?.patientImu || ''));
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/otp/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
    const ctx = req.authCtx!;
    const patientImu = String(req.body?.patientImu || '');
    if (!checkRateLimit(`otp:${ctx.identifiant}:${patientImu}`, 8, 5 * 60 * 1000)) {
      res.status(429).json({
        valid: false,
        error: 'Trop de tentatives de code. Patientez 5 minutes ou demandez un nouveau code au patient.',
      });
      return;
    }
    try {
      const result = await verifyOtpAndGrantAccess(ctx, {
        patientImu,
        code: String(req.body?.code || ''),
        ipAddress: req.ip || undefined,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof DmuRepoError) {
        res.status(err.status).json({valid: false, error: err.message});
        return;
      }
      sendError(res, err);
    }
  });

  // Break-glass emergency access (atomic audit log + 2h grant + patient notification)
  app.post('/api/access-grants/break-glass', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await activateBreakGlassAccess(req.authCtx!, {
        patientImu: String(req.body?.patientImu || ''),
        motif: String(req.body?.motif || ''),
        ipAddress: req.ip || undefined,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/access-grants/revoke', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await revokeAccessGrant(req.authCtx!, String(req.body?.grantId || ''));
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  // ============================================================================
  // P1 Endpoints: Audit integrity, Establishments/Services, Private Docs,
  // Non-destructive Addenda, Notifications & Clinical Record updates
  // ============================================================================
  app.get('/api/audit/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await verifyAuditChain(req.authCtx!);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/establishments', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const items = await listEstablishmentsAndServices(req.authCtx!);
      res.json({establishments: items});
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/establishments', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const created = await createEstablishmentRecord(req.authCtx!, req.body || {});
      res.status(201).json({establishment: created});
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/services', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const created = await createServiceRecord(req.authCtx!, req.body || {});
      res.status(201).json({service: created});
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/documents', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const patientImu = typeof req.query.patientImu === 'string' ? req.query.patientImu : undefined;
      const documents = await listMedicalDocuments(req.authCtx!, patientImu);
      res.json({documents});
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/documents', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const doc = await uploadMedicalDocument(req.authCtx!, {
        patientImu: String(req.body?.patientImu || ''),
        entityType: req.body?.entityType || 'LAB_RESULT',
        entityId: req.body?.entityId,
        filename: String(req.body?.filename || 'document.pdf'),
        mimeType: String(req.body?.mimeType || ''),
        base64Data: String(req.body?.base64Data || ''),
        ipAddress: req.ip || undefined,
      });
      res.status(201).json({document: doc});
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/documents/:id/download', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const {doc, buffer} = await getMedicalDocumentDownload(req.authCtx!, String(req.params.id));
      res.setHeader('Content-Type', doc.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${doc.originalFilename}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post(
    '/api/consultations/:episodeCode/addendum',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await addConsultationAddendum(
          req.authCtx!,
          String(req.params.episodeCode),
          String(req.body?.note || ''),
        );
        res.status(201).json({addendum: result});
      } catch (err) {
        sendError(res, err);
      }
    },
  );

  app.post(
    '/api/lab-results/:orderCode/addendum',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await addLabResultAddendum(req.authCtx!, String(req.params.orderCode), {
          resultat: String(req.body?.resultat || ''),
          conclusion: req.body?.conclusion,
        });
        res.status(201).json({addendum: result});
      } catch (err) {
        sendError(res, err);
      }
    },
  );

  app.get('/api/notifications', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const items = await listNotificationsForUser(req.authCtx!);
      res.json({notifications: items});
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await markNotificationRead(req.authCtx!, String(req.params.id));
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post(
    '/api/patients/:imu/clinical-entry',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await addStructuredClinicalEntry(
          req.authCtx!,
          String(req.params.imu),
          req.body,
        );
        res.status(201).json(result);
      } catch (err) {
        sendError(res, err);
      }
    },
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DMU Portable Bénin server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
