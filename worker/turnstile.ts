import { ConflictError, vaultCommit } from './crouStore.ts';

const DEFAULT_TURNSTILE_HOSTNAMES = [
  'programas-upgc.metroone110.workers.dev',
  'programas.metroone110.workers.dev',
];

const ALLOWED_CHALLENGE_ACTIONS = new Set(['recharge', 'login', 'register', 'recovery']);
const POW_DIFFICULTY_BITS = 13;

let cachedTurnstileHmacSecret: string | null = null;

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getTurnstileHmacSecret(env: any): Promise<string> {
  if (cachedTurnstileHmacSecret) return cachedTurnstileHmacSecret;
  let seed = `${env?.TURNSTILE_SECRET_KEY || ''}:programas-upgc-hmac-fallback`;
  try {
    const rawSecret = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (rawSecret) {
      const sa = typeof rawSecret === 'string' ? JSON.parse(rawSecret) : rawSecret;
      if (sa?.client_email && sa?.private_key) {
        seed = `${sa.client_email}:${sa.private_key_id || ''}:${String(sa.private_key).slice(0, 128)}:${env?.TURNSTILE_SECRET_KEY || ''}`;
      }
    }
  } catch {}
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  cachedTurnstileHmacSecret = toBase64Url(new Uint8Array(digest));
  return cachedTurnstileHmacSecret;
}

async function signPayload(secret: string, payloadB64: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return toBase64Url(new Uint8Array(sig));
}

async function verifySignature(secret: string, payloadB64: string, sigB64: string): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  return crypto.subtle.verify(
    'HMAC',
    key,
    fromBase64Url(sigB64),
    new TextEncoder().encode(payloadB64)
  );
}

async function computeClientUaFingerprint(request: Request): Promise<string> {
  const ua = request.headers.get('User-Agent') || 'programas-client';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ua));
  return toBase64Url(new Uint8Array(digest)).slice(0, 16);
}

function extractClientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'unknown'
  );
}

async function computeClientIpHash(request: Request): Promise<string> {
  const ip = extractClientIp(request);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ip:${ip}`));
  return toBase64Url(new Uint8Array(digest)).slice(0, 16);
}

function hasLeadingZeroBits(bytes: Uint8Array, bits: number): boolean {
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (bytes[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((bytes[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

export function isAllowedChallengeOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return (
      host === 'programas-upgc.metroone110.workers.dev' ||
      host === 'programas.metroone110.workers.dev' ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.run.app')
    );
  } catch {
    return false;
  }
}

export async function issuePowChallenge(
  request: Request,
  env: any,
  rawAction: string = 'login'
): Promise<{ challenge: string; difficulty: number; action: string }> {
  const action = ALLOWED_CHALLENGE_ACTIONS.has(String(rawAction || '').trim())
    ? String(rawAction).trim()
    : 'login';
  const secret = await getTurnstileHmacSecret(env);
  const now = Date.now();
  const jtiBytes = new Uint8Array(12);
  crypto.getRandomValues(jtiBytes);
  const payload = {
    t: 'pow_v1',
    a: action,
    fp: await computeClientUaFingerprint(request),
    iph: await computeClientIpHash(request),
    d: POW_DIFFICULTY_BITS,
    iat: now,
    exp: now + 2 * 60 * 1000,
    jti: toBase64Url(jtiBytes),
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigB64 = await signPayload(secret, payloadB64);
  return {
    challenge: `pow_v1.${payloadB64}.${sigB64}`,
    difficulty: POW_DIFFICULTY_BITS,
    action,
  };
}

export async function verifyPowAndIssueFallbackToken(
  request: Request,
  env: any,
  challenge: string,
  powNonce: string,
  requestedAction?: string
): Promise<{ ok: true; token: string } | { ok: false; status: number; message: string }> {
  if (typeof challenge !== 'string' || !challenge.startsWith('pow_v1.')) {
    return { ok: false, status: 400, message: 'Défi de sécurité invalide.' };
  }
  const cleanNonce = String(powNonce || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cleanNonce)) {
    return { ok: false, status: 400, message: 'Preuve de sécurité invalide.' };
  }
  const parts = challenge.split('.');
  if (parts.length !== 3) {
    return { ok: false, status: 400, message: 'Format du défi invalide.' };
  }
  const [, payloadB64, sigB64] = parts;

  try {
    const secret = await getTurnstileHmacSecret(env);
    const sigOk = await verifySignature(secret, payloadB64, sigB64);
    if (!sigOk) {
      return { ok: false, status: 403, message: 'Signature du défi invalide.' };
    }
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadB64)));
    if (!decoded || decoded.t !== 'pow_v1') {
      return { ok: false, status: 403, message: 'Défi invalide.' };
    }
    if (requestedAction && decoded.a !== requestedAction) {
      return { ok: false, status: 403, message: 'Action de défi incompatible.' };
    }
    if (!decoded.exp || Date.now() > Number(decoded.exp)) {
      return { ok: false, status: 403, message: 'Défi expiré. Réessayez.' };
    }
    const [fp, iph] = await Promise.all([
      computeClientUaFingerprint(request),
      computeClientIpHash(request),
    ]);
    if (decoded.fp !== fp || decoded.iph !== iph) {
      return { ok: false, status: 403, message: 'Contexte client modifié. Réessayez.' };
    }

    const diffBits = Math.max(POW_DIFFICULTY_BITS, Number(decoded.d || POW_DIFFICULTY_BITS));
    const powDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${challenge}:${cleanNonce}`))
    );
    if (!hasLeadingZeroBits(powDigest, diffBits)) {
      return { ok: false, status: 403, message: 'Vérification anti-bot incomplète.' };
    }

    const powJti = `pow_${String(decoded.jti || '').trim()}`;
    if (powJti.length < 12) {
      return { ok: false, status: 403, message: 'Identifiant de défi invalide.' };
    }
    try {
      await vaultCommit(env, [
        {
          type: 'put',
          col: 'used_challenges',
          docId: powJti,
          data: { usedAt: Date.now(), exp: Number(decoded.exp) },
          ifNotExists: true,
        },
      ]);
    } catch (err: any) {
      if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
        return { ok: false, status: 403, message: 'Défi déjà utilisé. Réessayez.' };
      }
      throw err;
    }

    const now = Date.now();
    const tokenJtiBytes = new Uint8Array(12);
    crypto.getRandomValues(tokenJtiBytes);
    const tokenPayload = {
      t: 'fbsec',
      a: String(decoded.a || 'login'),
      fp,
      iph,
      iat: now,
      exp: now + 10 * 60 * 1000,
      jti: toBase64Url(tokenJtiBytes),
    };
    const tokenPayloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(tokenPayload)));
    const tokenSigB64 = await signPayload(secret, tokenPayloadB64);
    return { ok: true, token: `fbsec.${tokenPayloadB64}.${tokenSigB64}` };
  } catch {
    return { ok: false, status: 403, message: 'Vérification de sécurité échouée.' };
  }
}

async function verifyFallbackChallengeToken(
  token: string,
  request: Request,
  env: any,
  expectedAction: string = 'recharge'
): Promise<boolean> {
  if (typeof token !== 'string' || !token.startsWith('fbsec.')) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [, payloadB64, sigB64] = parts;
  try {
    const secret = await getTurnstileHmacSecret(env);
    const ok = await verifySignature(secret, payloadB64, sigB64);
    if (!ok) return false;
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadB64)));
    if (!decoded || decoded.t !== 'fbsec') return false;
    if (expectedAction && decoded.a !== expectedAction) return false;
    if (!decoded.exp || Date.now() > Number(decoded.exp)) return false;
    const [fp, iph] = await Promise.all([
      computeClientUaFingerprint(request),
      computeClientIpHash(request),
    ]);
    if (decoded.fp !== fp) return false;
    if (decoded.iph && decoded.iph !== iph) return false;
    const jti = String(decoded.jti || '').trim();
    if (!jti || jti.length < 8) return false;
    try {
      await vaultCommit(env, [
        {
          type: 'put',
          col: 'used_challenges',
          docId: jti,
          data: { usedAt: Date.now(), exp: Number(decoded.exp) },
          ifNotExists: true,
        },
      ]);
    } catch (err: any) {
      if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
        return false;
      }
      throw err;
    }
    return true;
  } catch {
    return false;
  }
}

export function extractTurnstileToken(body: any, request?: Request): string {
  const fromBody =
    body?.['cf-turnstile-response'] || body?.turnstileToken || body?.token || '';
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim();
  const fromHeader = request?.headers?.get('X-Turnstile-Token') || '';
  return fromHeader.trim();
}

export async function verifyTurnstileToken(
  token: string,
  request: Request,
  env: any,
  expectedAction: string = 'recharge'
): Promise<{
  ok: boolean;
  status?: number;
  message?: string;
  mode?: string;
  codes?: string[];
  result?: any;
}> {
  if (typeof token === 'string' && token.startsWith('fbsec.')) {
    const fallbackOk = await verifyFallbackChallengeToken(token, request, env, expectedAction);
    if (fallbackOk) {
      return { ok: true, mode: 'fallback_hmac' };
    }
    return {
      ok: false,
      status: 403,
      message: 'Jeton de sécurité expiré. Touchez Actualiser et réessayez.',
    };
  }

  const secret = env && (env.TURNSTILE_SECRET_KEY || env.TURNSTILE_SECRET);
  if (!secret) {
    return {
      ok: false,
      status: 500,
      message: 'Configuration sécurité serveur incomplète (TURNSTILE_SECRET_KEY manquant).',
    };
  }

  const actionLabel =
    expectedAction === 'recharge' ? 'avant le paiement.' : 'avant de continuer.';

  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return {
      ok: false,
      status: 403,
      message: `Vérification de sécurité Turnstile requise ${actionLabel}`,
    };
  }

  const remoteIp =
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim();

  const params = new URLSearchParams();
  params.append('secret', secret);
  params.append('response', token);
  if (remoteIp) params.append('remoteip', remoteIp);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: controller.signal,
    });
    const result: any = await verifyRes.json();
    if (!result || result.success !== true) {
      return {
        ok: false,
        status: 403,
        message: 'Vérification Cloudflare Turnstile échouée ou expirée. Veuillez réessayer.',
        codes: (result && result['error-codes']) || [],
      };
    }
    if (expectedAction && result.action !== expectedAction) {
      return {
        ok: false,
        status: 403,
        message: 'Action Turnstile invalide pour cette opération.',
      };
    }
    const allowedHostnames =
      env && env.TURNSTILE_HOSTNAMES
        ? String(env.TURNSTILE_HOSTNAMES)
            .split(',')
            .map((h: string) => h.trim())
            .filter(Boolean)
        : DEFAULT_TURNSTILE_HOSTNAMES;
    const hostAllowed =
      Boolean(result.hostname) &&
      (allowedHostnames.includes(result.hostname) ||
        String(result.hostname).endsWith('.programas-upgc.metroone110.workers.dev'));
    if (!hostAllowed) {
      return {
        ok: false,
        status: 403,
        message: `Origine Turnstile non autorisée (${result.hostname}).`,
      };
    }
    return { ok: true, result };
  } catch {
    return {
      ok: false,
      status: 403,
      message: 'Impossible de contacter le service de vérification Turnstile.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
