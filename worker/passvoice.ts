// worker/passvoice.ts — Double Authentification Vocale PassVoice (Biométrie, Multi-tons & Anti-Deepfake)
import { rateLimit } from './rateLimit.ts';
import { vaultCommit, vaultGetDoc, vaultPutDoc } from './crouStore.ts';
import {
  getHmacSecret,
  getServiceAccountTokenOptional,
  jsonResponse,
  signAdminToken,
  verifyAdminAuth,
} from './ticketTransfer.ts';

const DEFAULT_PASSVOICE_URL = 'https://passvoice.ai.studio';
const PASSVOICE_CONFIG_COL = 'admin_security';
const PASSVOICE_CONFIG_DOC = 'passvoice_config';
const PASSVOICE_USED_COL = 'passvoice_2fa_used';
const PENDING_2FA_TTL_MS = 5 * 60 * 1000;
const MAX_WAV_BYTES = 5 * 1024 * 1024;

export interface PassvoiceConfigDoc {
  enabled: boolean;
  externalUserId: string;
  enrolled: boolean;
  samplesCount?: number;
  tonesTrained?: number;
  lastEnrolledAt?: string;
  lastVerifiedAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface PendingPassvoicePayload {
  purpose: 'passvoice_2fa';
  u: string;
  email: string;
  uid: string;
  authMethod: 'password' | 'passkey' | 'google';
  externalUserId: string;
  jti: string;
  exp: number;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecodeToBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function sanitizeExternalUserId(raw: unknown, fallback = 'crouk_admin'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._@-]/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function resolvePassvoiceBaseUrl(env: any): string {
  const raw = String(env?.PASSVOICE_API_URL || DEFAULT_PASSVOICE_URL).trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') {
      return DEFAULT_PASSVOICE_URL;
    }
    const host = parsed.hostname.toLowerCase();
    const isAllowedHost =
      host === 'passvoice.ai.studio' ||
      host.endsWith('.passvoice.ai.studio') ||
      host.endsWith('.run.app') ||
      host.endsWith('.workers.dev');
    if (!isAllowedHost) {
      return DEFAULT_PASSVOICE_URL;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_PASSVOICE_URL;
  }
}

export function getPassvoiceApiKey(env: any): string {
  return String(env?.PASSVOICE_API_KEY || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

export async function getPassvoiceConfig(
  env: any,
  oauthToken: string
): Promise<PassvoiceConfigDoc> {
  try {
    const doc = await vaultGetDoc(env, oauthToken, PASSVOICE_CONFIG_COL, PASSVOICE_CONFIG_DOC);
    if (doc?.data) {
      return {
        enabled: Boolean(doc.data.enabled),
        externalUserId: sanitizeExternalUserId(doc.data.externalUserId, 'crouk_admin'),
        enrolled: Boolean(doc.data.enrolled),
        samplesCount: typeof doc.data.samplesCount === 'number' ? doc.data.samplesCount : undefined,
        tonesTrained: typeof doc.data.tonesTrained === 'number' ? doc.data.tonesTrained : undefined,
        lastEnrolledAt: doc.data.lastEnrolledAt ? String(doc.data.lastEnrolledAt) : undefined,
        lastVerifiedAt: doc.data.lastVerifiedAt ? String(doc.data.lastVerifiedAt) : undefined,
        updatedAt: doc.data.updatedAt ? String(doc.data.updatedAt) : undefined,
        updatedBy: doc.data.updatedBy ? String(doc.data.updatedBy) : undefined,
      };
    }
  } catch (err) {
    console.warn('getPassvoiceConfig note:', err);
  }
  return {
    enabled: false,
    externalUserId: 'crouk_admin',
    enrolled: false,
  };
}

export async function isPassvoice2faEnforced(
  env: any,
  oauthToken: string
): Promise<{ enforced: boolean; externalUserId: string; config: PassvoiceConfigDoc }> {
  const apiKey = getPassvoiceApiKey(env);
  const config = await getPassvoiceConfig(env, oauthToken);
  const enforced = Boolean(apiKey && config.enabled && config.enrolled);
  return {
    enforced,
    externalUserId: config.externalUserId || 'crouk_admin',
    config,
  };
}

export async function signPendingPassvoiceToken(
  env: any,
  params: {
    username: string;
    email?: string;
    uid?: string;
    authMethod: 'password' | 'passkey' | 'google';
    externalUserId: string;
  }
): Promise<string> {
  const secret = await getHmacSecret(env);
  const payloadObj: PendingPassvoicePayload = {
    purpose: 'passvoice_2fa',
    u: String(params.username || 'crouk_admin').trim(),
    email: String(params.email || 'crouk_admin@upgc.ci').trim(),
    uid: String(params.uid || 'admin_crouk_korhogo').trim(),
    authMethod: params.authMethod,
    externalUserId: sanitizeExternalUserId(params.externalUserId, 'crouk_admin'),
    jti: crypto.randomUUID(),
    exp: Date.now() + PENDING_2FA_TTL_MS,
  };
  const payloadB64 = base64UrlEncode(JSON.stringify(payloadObj));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyPendingPassvoiceToken(
  env: any,
  token: string
): Promise<PendingPassvoicePayload | null> {
  const clean = String(token || '').trim();
  if (!clean || !clean.includes('.')) return null;
  const [payloadB64, sigB64] = clean.split('.');
  if (!payloadB64 || !sigB64) return null;
  try {
    const secret = await getHmacSecret(env);
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlDecodeToBytes(sigB64),
      new TextEncoder().encode(payloadB64)
    );
    if (!ok) return null;
    const decoded = JSON.parse(
      new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64))
    ) as PendingPassvoicePayload;
    if (
      decoded?.purpose !== 'passvoice_2fa' ||
      !decoded?.jti ||
      !decoded?.exp ||
      Date.now() > Number(decoded.exp)
    ) {
      return null;
    }
    const usedDoc = await vaultGetDoc(env, '', PASSVOICE_USED_COL, decoded.jti);
    if (usedDoc) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function buildAdminProfileResponse(params?: {
  email?: string;
  uid?: string;
}): Record<string, any> {
  return {
    uid: params?.uid || 'admin_crouk_korhogo',
    email: params?.email || 'crouk_admin@upgc.ci',
    displayName: 'Direction CROU Korhogo (UPGC)',
    role: 'admin',
    balance: 100000,
    savedTickets: [],
    campus: 'Direction CROUK - UPGC Korhogo',
    university: 'Université Peleforo Gbon Coulibaly (UPGC)',
    createdAt: new Date().toISOString(),
  };
}

function isRemoteStatusEnrolled(statusData: any): boolean {
  if (!statusData || typeof statusData !== 'object') return false;
  if (
    statusData.enrolled === true ||
    statusData.isEnrolled === true ||
    statusData.hasVoiceprint === true ||
    statusData.hasProfile === true ||
    statusData.registered === true ||
    statusData.ready === true
  ) {
    return true;
  }
  const sampleCount = Number(
    statusData.samplesCount ?? statusData.sampleCount ?? statusData.samples ?? 0
  );
  return Number.isFinite(sampleCount) && sampleCount > 0;
}

async function callPassvoiceJson(
  env: any,
  endpoint: string,
  options: { method: 'GET' | 'POST'; body?: unknown }
): Promise<{ ok: boolean; status: number; data: any }> {
  const apiKey = getPassvoiceApiKey(env);
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      data: { error: 'Clé API PassVoice non configurée côté serveur (PASSVOICE_API_KEY).' },
    };
  }
  const baseUrl = resolvePassvoiceBaseUrl(env);
  const headers: Record<string, string> = {
    'X-API-Key': apiKey,
  };
  if (options.method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}/api/v1/voice${endpoint}`, {
    method: options.method,
    headers,
    ...(options.method === 'POST' && options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: `Réponse PassVoice invalide (${res.status}).` };
    }
  }
  return { ok: res.ok, status: res.status, data };
}

async function callPassvoiceForm(
  env: any,
  endpoint: string,
  formData: FormData
): Promise<{ ok: boolean; status: number; data: any }> {
  const apiKey = getPassvoiceApiKey(env);
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      data: { error: 'Clé API PassVoice non configurée côté serveur (PASSVOICE_API_KEY).' },
    };
  }
  const baseUrl = resolvePassvoiceBaseUrl(env);
  const res = await fetch(`${baseUrl}/api/v1/voice${endpoint}`, {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
    },
    body: formData,
  });
  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: `Réponse PassVoice invalide (${res.status}).` };
    }
  }
  return { ok: res.ok, status: res.status, data };
}

function validateWavFile(file: unknown): file is File | Blob {
  if (!file || typeof file === 'string') return false;
  const f = file as Blob;
  return typeof f.size === 'number' && f.size >= 128 && f.size <= MAX_WAV_BYTES;
}

// 1. Étape 2FA Login : demander un défi vocal aléatoire
export async function handlePassvoiceLoginChallengePost(
  request: Request,
  env: any
): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const pendingToken = String(body?.pending2faToken || '').trim();
    const pending = await verifyPendingPassvoiceToken(env, pendingToken);
    if (!pending) {
      return jsonResponse(
        {
          success: false,
          error: 'Session de double authentification expirée. Reconnectez-vous.',
        },
        401
      );
    }

    const upstream = await callPassvoiceJson(env, '/challenge', {
      method: 'POST',
      body: { externalUserId: pending.externalUserId },
    });

    if (!upstream.ok || !upstream.data?.challengeId || !upstream.data?.phrase) {
      return jsonResponse(
        {
          success: false,
          error:
            upstream.data?.error ||
            'Impossible de générer un défi vocal PassVoice pour le moment.',
        },
        upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502
      );
    }

    return jsonResponse({
      success: true,
      challengeId: String(upstream.data.challengeId),
      phrase: String(upstream.data.phrase),
      expiresInSeconds: Number(upstream.data.expiresInSeconds || 30),
      externalUserId: pending.externalUserId,
    });
  } catch (err: any) {
    return jsonResponse(
      { success: false, error: err?.message || 'Erreur génération défi PassVoice.' },
      500
    );
  }
}

// 2. Étape 2FA Login : vérifier l'échantillon WAV + jeton d'attestation -> délivrer adminToken
export async function handlePassvoiceLoginVerifyPost(
  request: Request,
  env: any
): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const incomingForm = await request.formData().catch(() => null);
    if (!incomingForm) {
      return jsonResponse({ success: false, error: 'Données audio multipart requises.' }, 400);
    }

    const pendingToken = String(incomingForm.get('pending2faToken') || '').trim();
    const challengeId = String(incomingForm.get('challengeId') || '').trim();
    const reactionLatencyRaw = incomingForm.get('reactionLatencyMs');
    const audioFile = incomingForm.get('audio');

    const pending = await verifyPendingPassvoiceToken(env, pendingToken);
    if (!pending) {
      return jsonResponse(
        {
          success: false,
          error: 'Session de double authentification expirée. Reconnectez-vous.',
        },
        401
      );
    }
    if (!challengeId) {
      return jsonResponse({ success: false, error: 'Identifiant du défi vocal manquant.' }, 400);
    }
    if (!validateWavFile(audioFile)) {
      return jsonResponse(
        { success: false, error: 'Enregistrement vocal WAV invalide ou vide.' },
        400
      );
    }

    const forwardForm = new FormData();
    forwardForm.append('externalUserId', pending.externalUserId);
    forwardForm.append('challengeId', challengeId);
    forwardForm.append('audio', audioFile, 'verify.wav');
    if (reactionLatencyRaw !== null && reactionLatencyRaw !== undefined) {
      const latencyNum = Number(reactionLatencyRaw);
      if (Number.isFinite(latencyNum) && latencyNum >= 0) {
        forwardForm.append('reactionLatencyMs', String(Math.round(latencyNum)));
      }
    }

    const verifyUpstream = await callPassvoiceForm(env, '/verify', forwardForm);
    if (!verifyUpstream.ok) {
      return jsonResponse(
        {
          success: false,
          verified: false,
          error:
            verifyUpstream.data?.error ||
            verifyUpstream.data?.reason ||
            'Échec de vérification PassVoice.',
        },
        verifyUpstream.status >= 400 && verifyUpstream.status < 600 ? verifyUpstream.status : 502
      );
    }

    const vData = verifyUpstream.data || {};
    if (!vData.verified) {
      return jsonResponse(
        {
          success: false,
          verified: false,
          score: typeof vData.score === 'number' ? vData.score : undefined,
          reason: vData.reason || 'Empreinte vocale non reconnue ou suspecte.',
          error: vData.reason || 'Empreinte vocale non reconnue ou suspecte.',
        },
        401
      );
    }

    // Défense en profondeur : validation du jeton cryptographique PassVoice si présent
    if (vData.attestationToken) {
      const attCheck = await callPassvoiceJson(env, '/token/verify', {
        method: 'POST',
        body: {
          attestationToken: String(vData.attestationToken),
          expectedExternalUserId: pending.externalUserId,
        },
      });
      if (
        !attCheck.ok ||
        attCheck.data?.valid === false ||
        attCheck.data?.verified === false
      ) {
        return jsonResponse(
          {
            success: false,
            verified: false,
            error:
              attCheck.data?.error ||
              "Jeton d'attestation PassVoice invalide ou falsifié.",
          },
          401
        );
      }
    }

    // Consommer le pending2faToken de façon atomique (anti-rejeu)
    try {
      await vaultCommit(env, [
        {
          type: 'put',
          col: PASSVOICE_USED_COL,
          docId: pending.jti,
          data: { usedAt: Date.now(), username: pending.u },
          ifNotExists: true,
        },
      ]);
    } catch {
      return jsonResponse(
        {
          success: false,
          error: 'Ce jeton de double authentification a déjà été utilisé.',
        },
        401
      );
    }

    const nowIso = new Date().toISOString();
    const currentConfig = await getPassvoiceConfig(env, '');
    await vaultPutDoc(
      env,
      PASSVOICE_CONFIG_COL,
      PASSVOICE_CONFIG_DOC,
      {
        ...currentConfig,
        lastVerifiedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    const adminToken = await signAdminToken(env, pending.u);
    return jsonResponse({
      success: true,
      verified: true,
      score: typeof vData.score === 'number' ? vData.score : undefined,
      antiDeepfake: vData.antiDeepfake ?? vData.liveness ?? undefined,
      authMethod: `${pending.authMethod}+passvoice`,
      adminToken,
      user: buildAdminProfileResponse({ email: pending.email, uid: pending.uid }),
    });
  } catch (err: any) {
    return jsonResponse(
      { success: false, error: err?.message || 'Erreur vérification vocale PassVoice.' },
      500
    );
  }
}

// 3. Admin Config & Status (nécessite session Admin complète)
export async function handlePassvoiceAdminConfigGet(
  request: Request,
  env: any
): Promise<Response> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const authCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!authCheck.ok) {
    return jsonResponse({ success: false, error: authCheck.message }, authCheck.status || 401);
  }

  const reqUrl = new URL(request.url);
  const config = await getPassvoiceConfig(env, oauthToken);
  const queryExternalId = reqUrl.searchParams.get('externalUserId');
  const targetExternalId = queryExternalId
    ? sanitizeExternalUserId(queryExternalId, config.externalUserId)
    : config.externalUserId;

  const apiKey = getPassvoiceApiKey(env);
  const serverConfigured = Boolean(apiKey);
  const baseUrl = resolvePassvoiceBaseUrl(env);

  let remoteStatus: any = null;
  let remoteError: string | null = null;
  let remoteEnrolled = config.enrolled;

  if (serverConfigured) {
    const statusRes = await callPassvoiceJson(
      env,
      `/status?externalUserId=${encodeURIComponent(targetExternalId)}`,
      { method: 'GET' }
    );
    if (statusRes.ok) {
      remoteStatus = statusRes.data;
      remoteEnrolled = isRemoteStatusEnrolled(statusRes.data);
      if (
        !queryExternalId &&
        remoteEnrolled !== config.enrolled &&
        remoteEnrolled === true
      ) {
        await vaultPutDoc(
          env,
          PASSVOICE_CONFIG_COL,
          PASSVOICE_CONFIG_DOC,
          { ...config, enrolled: true, updatedAt: new Date().toISOString() },
          { merge: true }
        );
      }
    } else {
      remoteError = statusRes.data?.error || `Statut PassVoice indisponible (${statusRes.status}).`;
    }
  }

  return jsonResponse({
    success: true,
    serverConfigured,
    baseUrl,
    config: {
      ...config,
      enrolled: queryExternalId ? config.enrolled : remoteEnrolled || config.enrolled,
    },
    targetExternalUserId: targetExternalId,
    remoteStatus,
    remoteEnrolled,
    ...(remoteError ? { remoteError } : {}),
  });
}

// 4. Admin Enroll (3 échantillons WAV 16 kHz)
export async function handlePassvoiceAdminEnrollPost(
  request: Request,
  env: any
): Promise<Response> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const authCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!authCheck.ok) {
    return jsonResponse({ success: false, error: authCheck.message }, authCheck.status || 401);
  }
  if (!getPassvoiceApiKey(env)) {
    return jsonResponse(
      {
        success: false,
        error: 'Clé PASSVOICE_API_KEY manquante dans les secrets Cloudflare Worker.',
      },
      503
    );
  }

  try {
    const incomingForm = await request.formData().catch(() => null);
    if (!incomingForm) {
      return jsonResponse({ success: false, error: 'Données audio multipart requises.' }, 400);
    }

    const currentConfig = await getPassvoiceConfig(env, oauthToken);
    const externalUserId = sanitizeExternalUserId(
      incomingForm.get('externalUserId'),
      currentConfig.externalUserId
    );
    const displayName = String(
      incomingForm.get('displayName') || 'Direction CROU Korhogo (Admin)'
    ).trim();
    const autoEnable = String(incomingForm.get('autoEnable') ?? 'true') !== 'false';

    const samples: Array<File | Blob> = [];
    for (let i = 0; i < 3; i++) {
      const f = incomingForm.get(`sample${i}`);
      if (validateWavFile(f)) samples.push(f);
    }
    if (samples.length < 3) {
      return jsonResponse(
        {
          success: false,
          error: '3 enregistrements vocaux WAV valides sont requis pour l’enrôlement.',
        },
        400
      );
    }

    const forwardForm = new FormData();
    forwardForm.append('externalUserId', externalUserId);
    forwardForm.append('displayName', displayName);
    samples.forEach((blob, idx) => {
      forwardForm.append(`sample${idx}`, blob, `enroll-${idx}.wav`);
    });

    const enrollRes = await callPassvoiceForm(env, '/enroll', forwardForm);
    if (!enrollRes.ok) {
      return jsonResponse(
        {
          success: false,
          error: enrollRes.data?.error || 'Échec de l’enrôlement vocal sur PassVoice.',
        },
        enrollRes.status >= 400 && enrollRes.status < 600 ? enrollRes.status : 502
      );
    }

    const nowIso = new Date().toISOString();
    const nextConfig: PassvoiceConfigDoc = {
      ...currentConfig,
      externalUserId,
      enrolled: true,
      enabled: autoEnable ? true : currentConfig.enabled,
      samplesCount: samples.length,
      lastEnrolledAt: nowIso,
      updatedAt: nowIso,
      updatedBy: authCheck.email || authCheck.username || 'admin',
    };
    await vaultPutDoc(env, PASSVOICE_CONFIG_COL, PASSVOICE_CONFIG_DOC, nextConfig);

    return jsonResponse({
      success: true,
      config: nextConfig,
      passvoice: enrollRes.data,
      message: autoEnable
        ? 'Empreinte vocale enregistrée et double authentification PassVoice activée !'
        : 'Empreinte vocale enregistrée sur PassVoice !',
    });
  } catch (err: any) {
    return jsonResponse(
      { success: false, error: err?.message || 'Erreur enrôlement PassVoice.' },
      500
    );
  }
}

// 5. Admin Train Multi-tons (jusqu'à 4 échantillons)
export async function handlePassvoiceAdminTrainPost(
  request: Request,
  env: any
): Promise<Response> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const authCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!authCheck.ok) {
    return jsonResponse({ success: false, error: authCheck.message }, authCheck.status || 401);
  }
  if (!getPassvoiceApiKey(env)) {
    return jsonResponse(
      { success: false, error: 'Clé PASSVOICE_API_KEY manquante côté serveur.' },
      503
    );
  }

  try {
    const incomingForm = await request.formData().catch(() => null);
    if (!incomingForm) {
      return jsonResponse({ success: false, error: 'Données audio multipart requises.' }, 400);
    }

    const currentConfig = await getPassvoiceConfig(env, oauthToken);
    const externalUserId = sanitizeExternalUserId(
      incomingForm.get('externalUserId'),
      currentConfig.externalUserId
    );

    const forwardForm = new FormData();
    forwardForm.append('externalUserId', externalUserId);
    let count = 0;
    for (let i = 0; i < 4; i++) {
      const f = incomingForm.get(`sample${i}`);
      if (validateWavFile(f)) {
        const toneLabel = String(incomingForm.get(`toneLabel${i}`) || `Ton ${i + 1}`).trim();
        forwardForm.append(`sample${count}`, f, `tone-${count}.wav`);
        forwardForm.append(`toneLabel${count}`, toneLabel);
        count++;
      }
    }
    if (count === 0) {
      return jsonResponse(
        { success: false, error: 'Au moins un échantillon WAV est requis.' },
        400
      );
    }

    const trainRes = await callPassvoiceForm(env, '/train', forwardForm);
    if (!trainRes.ok) {
      return jsonResponse(
        { success: false, error: trainRes.data?.error || 'Échec entraînement multi-tons.' },
        trainRes.status >= 400 && trainRes.status < 600 ? trainRes.status : 502
      );
    }

    const nowIso = new Date().toISOString();
    const nextConfig: PassvoiceConfigDoc = {
      ...currentConfig,
      externalUserId,
      tonesTrained: (currentConfig.tonesTrained || 0) + count,
      updatedAt: nowIso,
      updatedBy: authCheck.email || authCheck.username || 'admin',
    };
    await vaultPutDoc(env, PASSVOICE_CONFIG_COL, PASSVOICE_CONFIG_DOC, nextConfig);

    return jsonResponse({
      success: true,
      config: nextConfig,
      passvoice: trainRes.data,
      message: `${count} ton(s) vocal(aux) ajouté(s) au profil PassVoice.`,
    });
  } catch (err: any) {
    return jsonResponse(
      { success: false, error: err?.message || 'Erreur entraînement PassVoice.' },
      500
    );
  }
}

// 6. Admin Test en direct depuis le Dashboard (avant d'activer la 2FA)
export async function handlePassvoiceAdminTestChallengePost(
  request: Request,
  env: any
): Promise<Response> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const authCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!authCheck.ok) {
    return jsonResponse({ success: false, error: authCheck.message }, authCheck.status || 401);
  }

  const body: any = await request.json().catch(() => ({}));
  const currentConfig = await getPassvoiceConfig(env, oauthToken);
  const externalUserId = sanitizeExternalUserId(
    body?.externalUserId,
    currentConfig.externalUserId
  );

  const upstream = await callPassvoiceJson(env, '/challenge', {
    method: 'POST',
    body: { externalUserId },
  });
  if (!upstream.ok || !upstream.data?.challengeId || !upstream.data?.phrase) {
    return jsonResponse(
      {
        success: false,
        error: upstream.data?.error || 'Impossible de générer le défi test PassVoice.',
      },
      upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502
    );
  }
  return jsonResponse({
    success: true,
    challengeId: String(upstream.data.challengeId),
    phrase: String(upstream.data.phrase),
    expiresInSeconds: Number(upstream.data.expiresInSeconds || 30),
    externalUserId,
  });
}

export async function handlePassvoiceAdminTestVerifyPost(
  request: Request,
  env: any
): Promise<Response> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const authCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!authCheck.ok) {
    return jsonResponse({ success: false, error: authCheck.message }, authCheck.status || 401);
  }

  const incomingForm = await request.formData().catch(() => null);
  if (!incomingForm) {
    return jsonResponse({ success: false, error: 'Données audio multipart requises.' }, 400);
  }

  const currentConfig = await getPassvoiceConfig(env, oauthToken);
  const externalUserId = sanitizeExternalUserId(
    incomingForm.get('externalUserId'),
    currentConfig.externalUserId
  );
  const challengeId = String(incomingForm.get('challengeId') || '').trim();
  const audioFile = incomingForm.get('audio');
  const reactionLatencyRaw = incomingForm.get('reactionLatencyMs');

  if (!challengeId || !validateWavFile(audioFile)) {
    return jsonResponse({ success: false, error: 'Défi ou fichier audio WAV invalide.' }, 400);
  }

  const forwardForm = new FormData();
  forwardForm.append('externalUserId', externalUserId);
  forwardForm.append('challengeId', challengeId);
  forwardForm.append('audio', audioFile, 'verify.wav');
  if (reactionLatencyRaw !== null && reactionLatencyRaw !== undefined) {
    const latencyNum = Number(reactionLatencyRaw);
    if (Number.isFinite(latencyNum) && latencyNum >= 0) {
      forwardForm.append('reactionLatencyMs', String(Math.round(latencyNum)));
    }
  }

  const verifyUpstream = await callPassvoiceForm(env, '/verify', forwardForm);
  if (!verifyUpstream.ok) {
    return jsonResponse(
      {
        success: false,
        verified: false,
        error: verifyUpstream.data?.error || 'Erreur test PassVoice.',
      },
      verifyUpstream.status >= 400 && verifyUpstream.status < 600 ? verifyUpstream.status : 502
    );
  }

  const vData = verifyUpstream.data || {};
  if (vData.verified) {
    await vaultPutDoc(
      env,
      PASSVOICE_CONFIG_COL,
      PASSVOICE_CONFIG_DOC,
      { ...currentConfig, externalUserId, enrolled: true, lastVerifiedAt: new Date().toISOString() },
      { merge: true }
    );
  }

  return jsonResponse({
    success: true,
    verified: Boolean(vData.verified),
    score: typeof vData.score === 'number' ? vData.score : undefined,
    reason: vData.reason || undefined,
    antiDeepfake: vData.antiDeepfake ?? vData.liveness ?? undefined,
  });
}

// 7. Admin Settings : activer/désactiver 2FA ou lier un externalUserId existant
export async function handlePassvoiceAdminSettingsPost(
  request: Request,
  env: any
): Promise<Response> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const authCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!authCheck.ok) {
    return jsonResponse({ success: false, error: authCheck.message }, authCheck.status || 401);
  }

  const body: any = await request.json().catch(() => null);
  const currentConfig = await getPassvoiceConfig(env, oauthToken);
  const externalUserId = sanitizeExternalUserId(
    body?.externalUserId,
    currentConfig.externalUserId
  );
  const nextEnabled =
    typeof body?.enabled === 'boolean' ? body.enabled : currentConfig.enabled;

  const apiKey = getPassvoiceApiKey(env);
  let enrolled = currentConfig.enrolled && externalUserId === currentConfig.externalUserId;

  if (apiKey && (nextEnabled || externalUserId !== currentConfig.externalUserId || body?.syncStatus)) {
    const statusRes = await callPassvoiceJson(
      env,
      `/status?externalUserId=${encodeURIComponent(externalUserId)}`,
      { method: 'GET' }
    );
    if (statusRes.ok) {
      enrolled = isRemoteStatusEnrolled(statusRes.data);
    } else if (nextEnabled) {
      return jsonResponse(
        {
          success: false,
          error:
            statusRes.data?.error ||
            'Impossible de vérifier le profil vocal sur PassVoice avant activation.',
        },
        statusRes.status >= 400 && statusRes.status < 600 ? statusRes.status : 502
      );
    }
  }

  if (nextEnabled) {
    if (!apiKey) {
      return jsonResponse(
        {
          success: false,
          error: 'Configurez d’abord PASSVOICE_API_KEY sur Cloudflare Workers.',
        },
        503
      );
    }
    if (!enrolled) {
      return jsonResponse(
        {
          success: false,
          error: `Aucune empreinte vocale trouvée sur PassVoice pour « ${externalUserId} ». Enregistrez d’abord votre voix ci-dessus.`,
        },
        400
      );
    }
  }

  const nowIso = new Date().toISOString();
  const nextConfig: PassvoiceConfigDoc = {
    ...currentConfig,
    externalUserId,
    enrolled,
    enabled: nextEnabled,
    updatedAt: nowIso,
    updatedBy: authCheck.email || authCheck.username || 'admin',
  };
  await vaultPutDoc(env, PASSVOICE_CONFIG_COL, PASSVOICE_CONFIG_DOC, nextConfig);

  return jsonResponse({
    success: true,
    config: nextConfig,
    message: nextEnabled
      ? `Double authentification vocale PassVoice activée (${externalUserId}).`
      : 'Double authentification vocale PassVoice désactivée.',
  });
}
