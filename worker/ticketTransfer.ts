import { emitLiveEvents } from './liveHub.ts';
import { sendTicketGiftReceivedEmail } from './brevoEmail';
import { hashPasswordPBKDF2, verifyPassword } from './passwordCrypto';
import { rateLimit } from './rateLimit.ts';
import { verifyTurnstileToken, extractTurnstileToken } from './turnstile.ts';
import { signTicketQrPayload, ensureTicketSignedQr } from './ticketCrypto.ts';
import {
  vaultGetDoc,
  vaultPutDoc,
  vaultQueryField,
  vaultQueryIn,
  vaultCommit,
  type VaultCommitOp,
} from './crouStore.ts';

export const FIREBASE_PROJECT_ID = 'gen-lang-client-0578572037';
export const FIRESTORE_DB_ID = 'ai-studio-croumenurestou-b39ac6a3-5006-4e33-b867-e7ef5f24a19c';
export const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
export const FIRESTORE_DB_PATH = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
export const FIREBASE_WEB_API_KEY = 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ';
export const BOOTSTRAPPED_ADMIN_EMAIL = 'metroone110@gmail.com';

interface ServiceAccountJson {
  project_id: string;
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedTransferOAuthToken: CachedToken | null = null;
let cachedFcmOAuthToken: { accessToken: string; projectId: string; expiresAtMs: number } | null = null;
let cachedHmacSecret: string | null = null;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Sync-Token',
      'Cache-Control': 'no-cache, no-store',
    },
  });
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

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function parseServiceAccount(env: any): ServiceAccountJson {
  const rawSecret = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawSecret) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON manquant sur Cloudflare Workers.');
  }
  const sa: ServiceAccountJson = typeof rawSecret === 'string' ? JSON.parse(rawSecret) : rawSecret;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Clé de compte de service Firebase invalide.');
  }
  return sa;
}

export async function getHmacSecret(env: any): Promise<string> {
  if (cachedHmacSecret) return cachedHmacSecret;
  let seed = `${env?.TURNSTILE_SECRET_KEY || ''}:programas-upgc-hmac-fallback`;
  try {
    const sa = parseServiceAccount(env);
    seed = `${sa.client_email}:${sa.private_key_id || ''}:${sa.private_key.slice(0, 128)}:${env?.TURNSTILE_SECRET_KEY || ''}`;
  } catch {}
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  cachedHmacSecret = base64UrlEncode(new Uint8Array(digest));
  return cachedHmacSecret;
}

export async function signSyncToken(env: any, matricule: string, passTag: string): Promise<string> {
  const secret = await getHmacSecret(env);
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const payload = base64UrlEncode(JSON.stringify({ m: matricule.toUpperCase(), p: passTag, exp }));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifySyncToken(
  env: any,
  token: string
): Promise<{ matricule: string; passTag: string } | null> {
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sigB64] = token.split('.');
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
    const decoded = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64)));
    if (!decoded?.m || !decoded?.exp || Date.now() > Number(decoded.exp)) return null;
    return { matricule: String(decoded.m).toUpperCase(), passTag: String(decoded.p || '') };
  } catch {
    return null;
  }
}

export async function signAdminToken(env: any, username: string): Promise<string> {
  const secret = await getHmacSecret(env);
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const payload = base64UrlEncode(JSON.stringify({ role: 'admin', u: username, exp }));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyAdminToken(
  env: any,
  token: string
): Promise<{ username: string } | null> {
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sigB64] = token.split('.');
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
    const decoded = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64)));
    if (decoded?.role !== 'admin' || !decoded?.exp || Date.now() > Number(decoded.exp)) return null;
    return { username: String(decoded.u || 'crouk_admin') };
  } catch {
    return null;
  }
}

export async function verifyAdminAuth(
  request: Request,
  env: any,
  oauthToken: string
): Promise<{ ok: boolean; email?: string; uid?: string; username?: string; status?: number; message?: string }> {
  const adminHeader = (request.headers.get('X-Admin-Token') || '').trim();
  const authHeader = (request.headers.get('Authorization') || '').trim();

  const candidateAdminToken =
    adminHeader || (authHeader.startsWith('Admin ') ? authHeader.slice(6).trim() : '');

  if (candidateAdminToken) {
    const verified = await verifyAdminToken(env, candidateAdminToken);
    if (verified) {
      return { ok: true, username: verified.username, email: 'crouk_admin@upgc.ci' };
    }
  }

  if (authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    const fbUser = await lookupFirebaseUser(idToken);
    if (fbUser && fbUser.emailVerified) {
      const isAllowedAdmin =
        fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL ||
        Boolean(await vaultGetDoc(env, oauthToken, 'admins', fbUser.uid));
      if (isAllowedAdmin) {
        if (String(env?.PASSVOICE_API_KEY || '').trim()) {
          const pvDoc = await vaultGetDoc(env, oauthToken, 'admin_security', 'passvoice_config').catch(() => null);
          if (pvDoc?.data?.enabled && pvDoc?.data?.enrolled) {
            return {
              ok: false,
              status: 401,
              message: 'Double authentification vocale PassVoice requise (X-Admin-Token manquant).',
            };
          }
        }
        return { ok: true, email: fbUser.email, uid: fbUser.uid };
      }
    }
  }

  return {
    ok: false,
    status: 401,
    message: 'Authentification Administrateur CROU requise.'
  };
}

export async function shortPassTag(passHash: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(passHash || ''));
  return base64UrlEncode(new Uint8Array(digest)).slice(0, 16);
}

export async function getServiceAccountToken(env: any): Promise<string> {
  const now = Date.now();
  if (cachedTransferOAuthToken && cachedTransferOAuthToken.expiresAtMs - 60_000 > now) {
    return cachedTransferOAuthToken.accessToken;
  }
  const sa = parseServiceAccount(env);

  const iat = Math.floor(now / 1000);
  const exp = iat + 3500;
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp,
      scope: 'https://www.googleapis.com/auth/datastore',
    })
  );
  const signingInput = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }).toString(),
  });

  const tokenData: any = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(`Échec OAuth2 Google: ${tokenData.error_description || tokenData.error || tokenRes.status}`);
  }

  cachedTransferOAuthToken = {
    accessToken: tokenData.access_token,
    expiresAtMs: now + Number(tokenData.expires_in || 3500) * 1000,
  };
  return tokenData.access_token;
}

export async function getServiceAccountTokenOptional(env: any): Promise<string> {
  try {
    return await getServiceAccountToken(env);
  } catch {
    return '';
  }
}


export async function getFcmOAuthToken(
  env: any
): Promise<{ accessToken: string; projectId: string } | null> {
  try {
    const now = Date.now();
    if (cachedFcmOAuthToken && cachedFcmOAuthToken.expiresAtMs - 60_000 > now) {
      return {
        accessToken: cachedFcmOAuthToken.accessToken,
        projectId: cachedFcmOAuthToken.projectId,
      };
    }
    const sa = parseServiceAccount(env);
    const projectId = sa.project_id || FIREBASE_PROJECT_ID;
    const iat = Math.floor(now / 1000);
    const exp = iat + 3500;
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = base64UrlEncode(
      JSON.stringify({
        iss: sa.client_email,
        sub: sa.client_email,
        aud: 'https://oauth2.googleapis.com/token',
        iat,
        exp,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
      })
    );
    const signingInput = `${header}.${claim}`;
    const key = await crypto.subtle.importKey(
      'pkcs8',
      pemToArrayBuffer(sa.private_key),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key,
      new TextEncoder().encode(signingInput)
    );
    const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }).toString(),
    });
    const tokenData: any = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData.access_token) {
      return null;
    }
    cachedFcmOAuthToken = {
      accessToken: tokenData.access_token,
      projectId,
      expiresAtMs: now + Number(tokenData.expires_in || 3500) * 1000,
    };
    return { accessToken: tokenData.access_token, projectId };
  } catch {
    return null;
  }
}

export async function lookupFirebaseUser(
  idToken: string
): Promise<{ uid: string; email: string; emailVerified: boolean; displayName: string } | null> {
  if (!idToken) return null;
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  if (!res.ok) return null;
  const data: any = await res.json();
  const user = Array.isArray(data?.users) ? data.users[0] : null;
  if (!user || !user.localId) return null;
  return {
    uid: String(user.localId),
    email: String(user.email || '').toLowerCase(),
    emailVerified: Boolean(user.emailVerified),
    displayName: String(user.displayName || ''),
  };
}

export function fromFsValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return (val.arrayValue?.values || []).map(fromFsValue);
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return val;
}

export function fromFsDoc(doc: any): { docId: string; data: Record<string, any> } | null {
  if (!doc || !doc.fields) return null;
  const docId = String(doc.name || '').split('/').pop() || '';
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    data[k] = fromFsValue(v);
  }
  return { docId, data };
}

export function toFsValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'boolean') return { booleanValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsValue) } };
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFsValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function toFsFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return fields;
}

export function sanitizeMatriculeId(matricule: string): string {
  const cleaned = (matricule || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  return cleaned.slice(0, 120) || 'UNKNOWN';
}

export function canonicalizeEmail(raw?: string): string {
  const lower = String(raw || '').trim().toLowerCase();
  const atIdx = lower.indexOf('@');
  if (atIdx <= 0) return lower;
  let local = lower.slice(0, atIdx);
  let domain = lower.slice(atIdx + 1).trim();
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') {
    local = local.split('+')[0].replace(/\./g, '');
  } else {
    const plusIdx = local.indexOf('+');
    if (plusIdx > 0) local = local.slice(0, plusIdx);
  }
  return `${local}@${domain}`;
}

export async function computeEmailLockId(rawEmail?: string): Promise<string> {
  const canon = canonicalizeEmail(rawEmail);
  if (!canon || !canon.includes('@')) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canon));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `em_${hex.slice(0, 40)}`;
}

export function normMatAlphaNum(m?: string): string {
  return String(m || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
}

export function normMat(m?: string): string {
  return (m || '').trim().replace(/^0+/, '').toUpperCase();
}

export function matriculeVariants(raw: string): string[] {
  const clean = (raw || '').trim().toUpperCase();
  if (!clean) return [];
  const unpadded = clean.replace(/^0+/, '');
  const zeroPadded = unpadded ? `0${unpadded}` : clean;
  return Array.from(new Set([clean, sanitizeMatriculeId(clean), unpadded, zeroPadded].filter(Boolean)));
}

export function isRealFbUid(val: unknown, mat?: string): val is string {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (s.length < 16) return false;
  if (s.startsWith('stu_') || s.startsWith('FB-') || s.startsWith('admin_')) return false;
  if (mat && normMat(s) === normMat(mat)) return false;
  return true;
}

export class FirestoreHttpError extends Error {
  status: number;
  isQuotaExceeded: boolean;
  detail: string;
  constructor(status: number, message: string, detail = '', isQuotaExceeded = false) {
    super(message);
    this.name = 'FirestoreHttpError';
    this.status = status;
    this.detail = detail;
    this.isQuotaExceeded = isQuotaExceeded;
  }
}

export function isFirestoreQuotaError(status: number, errText = ''): boolean {
  const txt = (errText || '').toUpperCase();
  return status === 429 || txt.includes('RESOURCE_EXHAUSTED') || txt.includes('QUOTA EXCEEDED') || txt.includes('QUOTA_EXCEEDED');
}

export async function getDocAdmin(
  oauthToken: string,
  collection: string,
  docId: string
): Promise<{ docId: string; data: Record<string, any> } | null> {
  if (!docId) return null;
  const res = await fetch(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(docId)}`, {
    headers: { Authorization: `Bearer ${oauthToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const isQuota = isFirestoreQuotaError(res.status, errText);
    throw new FirestoreHttpError(
      isQuota ? 429 : res.status,
      isQuota
        ? 'Quota quotidien de lecture Firestore dépassé (429 RESOURCE_EXHAUSTED).'
        : `Erreur lecture Firestore ${collection}/${docId} (${res.status})`,
      errText.slice(0, 300),
      isQuota
    );
  }
  const json: any = await res.json();
  return fromFsDoc(json);
}

export async function runQueryAdmin(
  oauthToken: string,
  collectionId: string,
  fieldPath: string,
  value: string,
  limitCount = 50
): Promise<Array<{ docId: string; data: Record<string, any> }>> {
  const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value: { stringValue: value },
          },
        },
        limit: limitCount,
      },
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const isQuota = isFirestoreQuotaError(res.status, errText);
    throw new FirestoreHttpError(
      isQuota ? 429 : res.status,
      isQuota
        ? 'Quota quotidien de lecture Firestore dépassé (429 RESOURCE_EXHAUSTED).'
        : `Erreur requête Firestore ${collectionId} (${res.status})`,
      errText.slice(0, 300),
      isQuota
    );
  }
  const rows: any = await res.json();
  if (!Array.isArray(rows)) return [];
  const out: Array<{ docId: string; data: Record<string, any> }> = [];
  for (const r of rows) {
    if (r?.document) {
      const parsed = fromFsDoc(r.document);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

export async function runQueryInAdmin(
  oauthToken: string,
  collectionId: string,
  fieldPath: string,
  values: string[],
  limitCount = 100
): Promise<Array<{ docId: string; data: Record<string, any> }>> {
  const cleanVals = Array.from(new Set(values.map((v) => String(v || '').trim()).filter(Boolean))).slice(0, 10);
  if (cleanVals.length === 0) return [];
  if (cleanVals.length === 1) {
    return runQueryAdmin(oauthToken, collectionId, fieldPath, cleanVals[0], limitCount);
  }
  const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'IN',
            value: {
              arrayValue: {
                values: cleanVals.map((v) => ({ stringValue: v })),
              },
            },
          },
        },
        limit: limitCount,
      },
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const isQuota = isFirestoreQuotaError(res.status, errText);
    throw new FirestoreHttpError(
      isQuota ? 429 : res.status,
      isQuota
        ? 'Quota quotidien de lecture Firestore dépassé (429 RESOURCE_EXHAUSTED).'
        : `Erreur requête IN Firestore ${collectionId} (${res.status})`,
      errText.slice(0, 300),
      isQuota
    );
  }
  const rows: any = await res.json();
  if (!Array.isArray(rows)) return [];
  const out: Array<{ docId: string; data: Record<string, any> }> = [];
  for (const r of rows) {
    if (r?.document) {
      const parsed = fromFsDoc(r.document);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

export function deduplicateTicketsServer(tickets: any[]): any[] {
  const canonicalMap = new Map<string, any>();
  const aliasToCanonical = new Map<string, string>();
  for (const t of tickets || []) {
    if (!t || (!t.ticketNumber && !t.id)) continue;
    const tNum = t.ticketNumber ? String(t.ticketNumber).trim() : '';
    const tId = t.id ? String(t.id).trim() : '';
    let canonicalKey = (tNum && aliasToCanonical.get(tNum)) || (tId && aliasToCanonical.get(tId));
    if (!canonicalKey) canonicalKey = tNum || tId;
    if (tNum) aliasToCanonical.set(tNum, canonicalKey);
    if (tId) aliasToCanonical.set(tId, canonicalKey);

    const prev = canonicalMap.get(canonicalKey);
    if (!prev) {
      canonicalMap.set(canonicalKey, t);
    } else {
      const isUsed = prev.status === 'used' || t.status === 'used';
      const prevTxAt = prev.transferredAt ? Date.parse(prev.transferredAt) : 0;
      const nextTxAt = t.transferredAt ? Date.parse(t.transferredAt) : 0;
      const newer = nextTxAt >= prevTxAt ? t : prev;
      const older = newer === t ? prev : t;
      canonicalMap.set(canonicalKey, {
        ...older,
        ...newer,
        status: isUsed ? 'used' : (newer.status || older.status || 'valid'),
        usedTime: prev.usedTime || t.usedTime,
      });
    }
  }
  return Array.from(canonicalMap.values());
}

function getTicketRecencyMs(t: any): number {
  const candidates = [t?.usedAtIso, t?.transferredAt, t?.purchaseIso];
  for (const c of candidates) {
    if (typeof c === 'string' && c) {
      const parsed = Date.parse(c);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  const dateStr = String(t?.date || '').trim();
  const frMatch = dateStr.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (frMatch) {
    const parsedFr = Date.parse(`${frMatch[3]}-${frMatch[2]}-${frMatch[1]}T12:00:00Z`);
    if (Number.isFinite(parsedFr)) return parsedFr;
  }
  return 0;
}

/**
 * Protège chaque document `students/{docId}` contre la limite Firestore (1 Mo) :
 * - Conserve 100 % des tickets valides (`status === 'valid'`).
 * - Conserve au maximum les 80 tickets utilisés/annulés les plus récents sur le profil.
 * - L'historique intégral reste stocké individuellement dans la collection `tickets/`.
 */
export function compactStudentProfileTickets(tickets: any[], maxUsedOnProfile = 80): any[] {
  const deduped = deduplicateTicketsServer(tickets || []);
  const active: any[] = [];
  const archived: any[] = [];
  for (const t of deduped) {
    if (!t) continue;
    if (t.status === 'used' || t.status === 'cancelled') {
      archived.push(t);
    } else {
      active.push(t);
    }
  }
  if (archived.length <= maxUsedOnProfile) {
    return deduplicateTicketsServer([...active, ...archived]);
  }
  archived.sort((a, b) => getTicketRecencyMs(b) - getTicketRecencyMs(a));
  return deduplicateTicketsServer([...active, ...archived.slice(0, maxUsedOnProfile)]);
}

const ALLOWED_TICKET_KEYS = [
  'id',
  'ticketNumber',
  'firebaseUid',
  'studentId',
  'studentName',
  'studentMatricule',
  'studentDocId',
  'paymentClaimId',
  'canteenId',
  'canteenName',
  'dishName',
  'mealType',
  'date',
  'price',
  'status',
  'qrCodeData',
  'purchaseTime',
  'purchaseIso',
  'usedTime',
  'usedAtIso',
  'paymentMethod',
  'qrSignature',
  'qrVersion',
  'transferredFrom',
  'transferredFromPhoto',
  'transferredTo',
  'transferredAt',
];

export function sanitizePhotoUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 1024) return s;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= 120000) return s;
  return '';
}

export function sanitizeMealTicketForFirestore(raw: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const k of ALLOWED_TICKET_KEYS) {
    if (raw[k] !== undefined && raw[k] !== null) {
      clean[k] = raw[k];
    }
  }
  if (clean.transferredFromPhoto !== undefined) {
    const safePhoto = sanitizePhotoUrl(clean.transferredFromPhoto);
    if (safePhoto) {
      clean.transferredFromPhoto = safePhoto;
    } else {
      delete clean.transferredFromPhoto;
    }
  }
  clean.id = String(clean.id || clean.ticketNumber || `tkt_${Date.now()}`);
  clean.ticketNumber = String(clean.ticketNumber || clean.id);
  clean.price = 200;
  clean.status = clean.status === 'used' || clean.status === 'cancelled' ? clean.status : 'valid';
  return clean;
}

export async function resolveStudentDocByMatriculeAdmin(
  env: any,
  oauthToken: string,
  matriculeRaw: string
): Promise<{
  studentDoc: { docId: string; data: Record<string, any> } | null;
  dirDoc: { docId: string; data: Record<string, any> } | null;
}> {
  const variants = matriculeVariants(matriculeRaw);
  let dirDoc: { docId: string; data: Record<string, any> } | null = null;
  for (const cand of variants) {
    dirDoc = await vaultGetDoc(env, oauthToken, 'student_directory', cand);
    if (dirDoc) break;
  }

  let studentDoc: { docId: string; data: Record<string, any> } | null = null;
  for (const cand of variants) {
    studentDoc = await vaultGetDoc(env, oauthToken, 'students', cand);
    if (studentDoc) break;
  }
  if (!studentDoc && variants.length > 0) {
    const byMat = await vaultQueryIn(env, oauthToken, 'students', 'matricule', variants, 3);
    if (byMat.length > 0) {
      studentDoc = byMat[0];
    }
  }
  if (!studentDoc && dirDoc?.data?.firebaseUid) {
    const byFbUid = await vaultQueryField(
      env,
      oauthToken,
      'students',
      'firebaseUid',
      String(dirDoc.data.firebaseUid),
      2
    );
    if (byFbUid.length > 0) {
      studentDoc = byFbUid[0];
    }
  }
  return { studentDoc, dirDoc };
}

export async function collectAndReconcileStudentTickets(params: {
  env: any;
  oauthToken: string;
  studentDoc: { docId: string; data: Record<string, any> } | null;
  canonicalMatricule: string;
  fbUid?: string | null;
}): Promise<any[]> {
  const { env, oauthToken, studentDoc, canonicalMatricule, fbUid } = params;
  const matNorm = normMat(canonicalMatricule);
  const variants = matriculeVariants(canonicalMatricule);

  const docTickets: any[] = Array.isArray(studentDoc?.data?.savedTickets)
    ? studentDoc!.data.savedTickets
    : [];

  const cloudOutSet = new Set<string>(
    Array.isArray(studentDoc?.data?.transferredOutSerials)
      ? studentDoc!.data.transferredOutSerials.map((s: any) => String(s || '').toUpperCase())
      : []
  );

  // Récupérer en parallèle depuis `tickets` dans Cloudflare SQLite par firebaseUid, matricule (IN), destinataire (IN)
  const queryPromises: Promise<Array<{ docId: string; data: Record<string, any> }>>[] = [];
  if (fbUid) {
    queryPromises.push(vaultQueryField(env, oauthToken, 'tickets', 'firebaseUid', fbUid, 1000));
  }
  if (variants.length > 0) {
    queryPromises.push(vaultQueryIn(env, oauthToken, 'tickets', 'studentMatricule', variants, 1000));
    queryPromises.push(vaultQueryIn(env, oauthToken, 'tickets', 'transferredTo', variants, 1000));
  }

  const queryResults = await Promise.all(queryPromises);
  const collectionTickets: any[] = [];
  const collectionDocMap = new Map<string, { docId: string; data: Record<string, any> }>();

  for (const rows of queryResults) {
    for (const r of rows) {
      const serial = String(r.data.ticketNumber || r.docId || '').trim().toUpperCase();
      if (!serial) continue;
      collectionTickets.push(r.data);
      const prev = collectionDocMap.get(serial);
      const prevTx = prev?.data?.transferredAt ? Date.parse(prev.data.transferredAt) : 0;
      const curTx = r.data.transferredAt ? Date.parse(r.data.transferredAt) : 0;
      if (!prev || curTx >= prevTx) {
        collectionDocMap.set(serial, r);
      }
    }
  }

  const allCandidates = deduplicateTicketsServer([...docTickets, ...collectionTickets]);
  const lastOutAt = studentDoc?.data?.lastTransferAt ? Date.parse(studentDoc.data.lastTransferAt) : 0;

  const belongsToStudent = (t: any): boolean => {
    if (!t) return false;
    const serial = String(t.ticketNumber || '').trim().toUpperCase();
    const tOwnerMat = normMat(t.studentMatricule);
    const tToMat = normMat(t.transferredTo);

    if (tOwnerMat && matNorm && tOwnerMat !== matNorm && !tOwnerMat.startsWith('FB-')) {
      return false;
    }

    if (serial && cloudOutSet.has(serial)) {
      const txAt = t.transferredAt ? Date.parse(t.transferredAt) : 0;
      const returnedToMe = tToMat === matNorm && (!lastOutAt || txAt > lastOutAt);
      if (!returnedToMe) return false;
    }

    if (tToMat && matNorm && tToMat !== matNorm && tOwnerMat !== matNorm) {
      return false;
    }

    return true;
  };

  const filtered = allCandidates.filter(belongsToStudent);

  // Vérifier les verrous `ticket_scans` et auto-réparer `firebaseUid` sur les tickets reçus
  const scanCheckPromises = filtered.map(async (t) => {
    const serial = String(t.ticketNumber || '').trim().toUpperCase();
    if (!serial) return t;
    let updated = { ...t };
    if (updated.status === 'valid') {
      const scan = await vaultGetDoc(env, oauthToken, 'ticket_scans', serial);
      if (scan) {
        updated.status = 'used';
        updated.usedTime = scan.data.scannedTime || updated.usedTime || 'Scanné';
      } else {
        updated = await ensureTicketSignedQr(env, updated);
      }
    }
    return updated;
  });

  const verifiedList = deduplicateTicketsServer(await Promise.all(scanCheckPromises));

  // Auto-réparation dans Cloudflare SQLite + garantie qu'aucun ticket historique n'est perdu lors du compactage profil
  const repairOps: VaultCommitOp[] = [];
  for (const t of verifiedList) {
    const serial = String(t.ticketNumber || '').trim().toUpperCase();
    if (!serial) continue;
    const colDoc = collectionDocMap.get(serial);
    if (!colDoc) {
      // Sauvegarder dans `tickets/{serial}` tout ticket présent uniquement sur le document profil avant compactage
      const ticketData = sanitizeMealTicketForFirestore({
        ...t,
        ticketNumber: serial,
        ...(fbUid && isRealFbUid(fbUid, canonicalMatricule) && !isRealFbUid(t.firebaseUid, canonicalMatricule)
          ? { firebaseUid: fbUid, studentId: fbUid }
          : {}),
      });
      repairOps.push({
        type: 'put',
        col: 'tickets',
        docId: serial,
        data: ticketData,
        merge: true,
      });
    } else if (fbUid && isRealFbUid(fbUid, canonicalMatricule) && !isRealFbUid(colDoc.data.firebaseUid, canonicalMatricule)) {
      repairOps.push({
        type: 'put',
        col: 'tickets',
        docId: colDoc.docId,
        data: { firebaseUid: fbUid, studentId: fbUid },
        merge: true,
      });
      t.firebaseUid = fbUid;
      t.studentId = fbUid;
    }
  }

  const compactedForProfile = compactStudentProfileTickets(verifiedList);
  if (studentDoc) {
    const existingKeys = docTickets
      .map((x: any) => `${String(x?.ticketNumber || '')}:${String(x?.status || '')}:${String(x?.transferredAt || '')}:${String(x?.qrVersion || '')}`)
      .sort()
      .join('|');
    const verifiedKeys = compactedForProfile
      .map((x: any) => `${String(x?.ticketNumber || '')}:${String(x?.status || '')}:${String(x?.transferredAt || '')}:${String(x?.qrVersion || '')}`)
      .sort()
      .join('|');
    if (existingKeys !== verifiedKeys) {
      repairOps.push({
        type: 'put',
        col: 'students',
        docId: studentDoc.docId,
        data: {
          savedTickets: compactedForProfile,
          lastSync: new Date().toISOString(),
        },
        merge: true,
      });
    }
  }

  if (repairOps.length > 0) {
    vaultCommit(env, repairOps.slice(0, 150)).catch(() => {});
  }

  return verifiedList;
}

async function handleTransferPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'validate');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const serialKey = String(body?.ticketNumber || body?.ticketIdOrNumber || '').trim().toUpperCase();
    const ticketIdKey = String(body?.ticketId || '').trim();
    const senderMatriculeInput = String(body?.senderMatricule || '').trim().toUpperCase();
    const recipientMatriculeInput = String(body?.recipientMatricule || '').trim().toUpperCase();
    const senderDisplayNameInput = String(body?.senderDisplayName || '').trim();
    const syncTokenInput = String(body?.syncToken || '').trim();
    const fallbackTicket = body?.ticket && typeof body.ticket === 'object' ? body.ticket : null;

    if (!serialKey) {
      return jsonResponse({ success: false, error: 'Numéro de ticket manquant.' }, 400);
    }
    if (!recipientMatriculeInput || recipientMatriculeInput.length < 4) {
      return jsonResponse({ success: false, error: 'Matricule bénéficiaire invalide.' }, 400);
    }

    let fbUser: { uid: string; email: string; emailVerified: boolean; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      const idToken = authHeader.slice(7).trim();
      const looked = await lookupFirebaseUser(idToken);
      if (looked && (looked.emailVerified || looked.uid.startsWith('mat_'))) {
        fbUser = looked;
      }
    }

    const verifiedSync = syncTokenInput ? await verifySyncToken(env, syncTokenInput) : null;
    if ((!fbUser || !fbUser.uid) && !verifiedSync) {
      return jsonResponse(
        {
          success: false,
          needsFirebaseAuth: true,
          error: 'Session requise sur cet appareil pour effectuer ce transfert. Reconnectez-vous puis réessayez.',
        },
        401
      );
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    let isAdminUser = false;
    if (fbUser && fbUser.emailVerified) {
      isAdminUser =
        fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL ||
        Boolean(await vaultGetDoc(env, oauthToken, 'admins', fbUser.uid));
    }

    // 1. Résoudre le profil réel de l'expéditeur (Firebase UID ou syncToken Matricule)
    let senderDoc: { docId: string; data: Record<string, any> } | null = null;
    if (fbUser) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 3);
      if (byUid.length > 0) {
        senderDoc =
          byUid.find((d) => normMat(d.data.matricule || d.docId) === normMat(senderMatriculeInput)) ||
          byUid[0];
      }
      if (!senderDoc && senderMatriculeInput) {
        for (const cand of matriculeVariants(senderMatriculeInput)) {
          const candidateDoc = await vaultGetDoc(env, oauthToken, 'students', cand);
          if (candidateDoc) {
            const docFbUid = String(candidateDoc.data.firebaseUid || '');
            const docEmail = String(candidateDoc.data.email || '').toLowerCase();
            if (
              isAdminUser ||
              docFbUid === fbUser.uid ||
              (!docFbUid && fbUser.emailVerified && fbUser.email && docEmail === fbUser.email)
            ) {
              senderDoc = candidateDoc;
              break;
            }
          }
        }
      }
      if (!senderDoc && fbUser.emailVerified && fbUser.email) {
        const byEmail = await vaultQueryField(env, oauthToken, 'students', 'email', fbUser.email, 3);
        if (byEmail.length > 0) {
          const cand = byEmail[0];
          const docFbUid = String(cand.data.firebaseUid || '');
          if (isAdminUser || !docFbUid || docFbUid === fbUser.uid) {
            senderDoc = cand;
          }
        }
      }
    } else if (verifiedSync) {
      const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, verifiedSync.matricule);
      if (resolved.studentDoc) {
        const currentPassHash = String(resolved.studentDoc.data.passwordHash || '').trim();
        const currentTag = await shortPassTag(currentPassHash);
        if (verifiedSync.passTag !== currentTag) {
          return jsonResponse({ success: false, needsFirebaseAuth: true, error: 'Session expirée — reconnexion requise.' }, 401);
        }
        senderDoc = resolved.studentDoc;
      }
    }

    const effectiveCallerUid =
      fbUser?.uid ||
      String(senderDoc?.data?.firebaseUid || senderDoc?.data?.uid || verifiedSync?.matricule || senderMatriculeInput);

    const senderMat = String(
      senderDoc?.data?.matricule ||
        verifiedSync?.matricule ||
        senderMatriculeInput ||
        (fbUser ? `FB-${fbUser.uid.slice(0, 8).toUpperCase()}` : '')
    )
      .trim()
      .toUpperCase();

    if (normMat(senderMat) === normMat(recipientMatriculeInput)) {
      return jsonResponse(
        { success: false, error: 'Vous ne pouvez pas vous transférer un ticket à vous-même.' },
        400
      );
    }

    // 2. Vérifier le verrou anti-double scan & l'état du ticket dans `tickets/`
    const [scanLock, cloudTicketBySerial, cloudTicketById] = await Promise.all([
      vaultGetDoc(env, oauthToken, 'ticket_scans', serialKey),
      vaultGetDoc(env, oauthToken, 'tickets', serialKey),
      ticketIdKey && ticketIdKey !== serialKey
        ? vaultGetDoc(env, oauthToken, 'tickets', ticketIdKey)
        : Promise.resolve(null),
    ]);

    if (scanLock) {
      return jsonResponse(
        {
          success: false,
          error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été scanné et consommé à ${scanLock.data.scannedTime || 'ce service'}.`,
        },
        409
      );
    }

    const existingCloudTicket = cloudTicketBySerial || cloudTicketById;
    if (existingCloudTicket) {
      if (existingCloudTicket.data.status === 'used') {
        return jsonResponse(
          {
            success: false,
            error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été consommé à ${existingCloudTicket.data.usedTime || 'ce service'}.`,
          },
          409
        );
      }
      const tFbUid = String(existingCloudTicket.data.firebaseUid || '');
      const tMat = String(existingCloudTicket.data.studentMatricule || '');
      const ownedByCaller =
        (effectiveCallerUid && tFbUid === effectiveCallerUid) ||
        (senderMat && normMat(tMat) === normMat(senderMat)) ||
        (senderMatriculeInput && normMat(tMat) === normMat(senderMatriculeInput));
      if (!ownedByCaller && !isAdminUser) {
        return jsonResponse(
          { success: false, error: 'Ce ticket a déjà été transféré à un autre étudiant.' },
          409
        );
      }
    }

    // 3. Extraire le ticket exact depuis `senderDoc.savedTickets` ou `tickets/`
    const senderTickets = deduplicateTicketsServer(
      Array.isArray(senderDoc?.data?.savedTickets) ? senderDoc!.data.savedTickets : []
    );
    let chosenTicket = senderTickets.find(
      (t) =>
        (String(t.ticketNumber || '').toUpperCase() === serialKey ||
          (ticketIdKey && t.id === ticketIdKey)) &&
        t.status === 'valid'
    );

    if (!chosenTicket && existingCloudTicket && existingCloudTicket.data.status === 'valid') {
      const tFbUid = String(existingCloudTicket.data.firebaseUid || '');
      const tMat = String(existingCloudTicket.data.studentMatricule || '');
      if ((effectiveCallerUid && tFbUid === effectiveCallerUid) || normMat(tMat) === normMat(senderMat) || isAdminUser) {
        chosenTicket = existingCloudTicket.data;
      }
    }

    const prevOutSerials: string[] = Array.isArray(senderDoc?.data?.transferredOutSerials)
      ? senderDoc!.data.transferredOutSerials.map((s: any) => String(s || '').toUpperCase())
      : [];
    if (prevOutSerials.includes(serialKey) && !isAdminUser) {
      return jsonResponse(
        {
          success: false,
          error: 'Ce ticket a déjà été transféré depuis votre compte.',
        },
        409
      );
    }

    if (!chosenTicket && fallbackTicket && String(fallbackTicket.ticketNumber || '').toUpperCase() === serialKey) {
      const fbMat = String(fallbackTicket.studentMatricule || '');
      const fbTktUid = String(fallbackTicket.firebaseUid || '');
      const claimId = String(fallbackTicket.paymentClaimId || '').trim();
      let hasValidClaim = false;
      if (!isAdminUser && claimId) {
        const claimDoc = await vaultGetDoc(env, oauthToken, 'payment_claims', claimId);
        if (claimDoc) {
          const cUid = String(claimDoc.data.firebaseUid || '');
          const cMat = String(claimDoc.data.studentMatricule || '');
          const issuedList: string[] = Array.isArray(claimDoc.data.issuedTicketNumbers)
            ? claimDoc.data.issuedTicketNumbers.map((x: any) => String(x || '').toUpperCase())
            : [];
          const matchesClaimOwner = (effectiveCallerUid && cUid === effectiveCallerUid) || (senderMat && normMat(cMat) === normMat(senderMat));
          const matchesClaimSerial = issuedList.length === 0 || issuedList.includes(serialKey);
          hasValidClaim = matchesClaimOwner && matchesClaimSerial;
        }
      }
      if (
        !existingCloudTicket &&
        fallbackTicket.status === 'valid' &&
        (isAdminUser || hasValidClaim) &&
        (isAdminUser || (effectiveCallerUid && fbTktUid === effectiveCallerUid) || normMat(fbMat) === normMat(senderMat))
      ) {
        chosenTicket = fallbackTicket;
      }
    }

    if (!chosenTicket) {
      return jsonResponse(
        {
          success: false,
          error: "Ce ticket n'est plus disponible dans votre compte ou a déjà été transféré.",
        },
        409
      );
    }

    // 4. Résoudre le destinataire de façon exhaustive
    const { studentDoc: recipientStudent, dirDoc: recipientDir } =
      await resolveStudentDocByMatriculeAdmin(env, oauthToken, recipientMatriculeInput);

    const resolvedRecipientMat = String(
      recipientStudent?.data?.matricule || recipientDir?.data?.matricule || recipientMatriculeInput
    )
      .trim()
      .toUpperCase();
    const resolvedRecipientName = String(
      recipientStudent?.data?.displayName ||
        recipientDir?.data?.displayName ||
        `Étudiant (${resolvedRecipientMat})`
    );

    const stuFbUid = recipientStudent?.data?.firebaseUid;
    const dirFbUid = recipientDir?.data?.firebaseUid;
    const resolvedRecipientUid = String(
      (isRealFbUid(stuFbUid, resolvedRecipientMat) ? stuFbUid : null) ||
        (isRealFbUid(dirFbUid, resolvedRecipientMat) ? dirFbUid : null) ||
        stuFbUid ||
        dirFbUid ||
        recipientStudent?.data?.uid ||
        resolvedRecipientMat
    );

    const nowIso = new Date().toISOString();
    const signedTxQr = await signTicketQrPayload(env, {
      tkt: chosenTicket.ticketNumber || serialKey,
      mat: resolvedRecipientMat,
      cnt: chosenTicket.canteenId || 'resto-upgc-1',
      dish: chosenTicket.dishName || 'Ticket Repas CROU',
      date: chosenTicket.date || new Date().toLocaleDateString('fr-FR'),
      prc: 200,
      ts: Date.now(),
    });
    const newQrData = signedTxQr.qrCodeData;

    const senderDisplayName = String(
      senderDoc?.data?.displayName || senderDisplayNameInput || fbUser?.displayName || senderMat || 'Un camarade'
    );
    const senderPhoto = sanitizePhotoUrl(senderDoc?.data?.photoURL);
    const recipientPhotoURL = sanitizePhotoUrl(
      recipientStudent?.data?.photoURL || recipientDir?.data?.photoURL
    );

    const transferredTicket = sanitizeMealTicketForFirestore({
      ...chosenTicket,
      ticketNumber: chosenTicket.ticketNumber || serialKey,
      firebaseUid: resolvedRecipientUid,
      studentId: resolvedRecipientUid,
      studentName: resolvedRecipientName,
      studentMatricule: resolvedRecipientMat,
      qrCodeData: newQrData,
      qrSignature: signedTxQr.qrSignature,
      qrVersion: signedTxQr.qrVersion,
      transferredFrom: senderDisplayName,
      ...(senderPhoto ? { transferredFromPhoto: senderPhoto } : {}),
      transferredTo: resolvedRecipientMat,
      transferredAt: nowIso,
    });

    const nextSenderTickets = senderTickets.filter(
      (t) =>
        String(t.ticketNumber || '').toUpperCase() !== serialKey &&
        (!chosenTicket.id || t.id !== chosenTicket.id)
    );
    const prevOut: string[] = Array.isArray(senderDoc?.data?.transferredOutSerials)
      ? senderDoc!.data.transferredOutSerials
      : [];
    const nextTransferredOut = Array.from(new Set([serialKey, ...prevOut])).slice(0, 150);

    // 5. Commit atomique Cloudflare SQLite
    const ops: VaultCommitOp[] = [];

    if (senderDoc) {
      const senderUpdateData: Record<string, any> = {
        savedTickets: compactStudentProfileTickets(nextSenderTickets),
        transferredOutSerials: nextTransferredOut,
        lastTransferAt: nowIso,
      };
      if (!senderDoc.data.firebaseUid && fbUser?.uid) {
        senderUpdateData.firebaseUid = fbUser.uid;
      }
      ops.push({
        type: 'put',
        col: 'students',
        docId: senderDoc.docId,
        data: senderUpdateData,
        merge: true,
      });
    }

    ops.push({
      type: 'put',
      col: 'tickets',
      docId: serialKey,
      data: transferredTicket,
    });

    if (cloudTicketById && cloudTicketById.docId && cloudTicketById.docId !== serialKey) {
      ops.push({
        type: 'delete',
        col: 'tickets',
        docId: cloudTicketById.docId,
      });
    }

    if (recipientStudent && recipientStudent.docId !== senderDoc?.docId) {
      const prevRecTickets = Array.isArray(recipientStudent.data.savedTickets)
        ? recipientStudent.data.savedTickets
        : [];
      const nextRecTickets = compactStudentProfileTickets([transferredTicket, ...prevRecTickets]);
      const prevRecOut: string[] = Array.isArray(recipientStudent.data.transferredOutSerials)
        ? recipientStudent.data.transferredOutSerials
        : [];
      const nextRecOut = prevRecOut.filter((s) => String(s || '').toUpperCase() !== serialKey);
      ops.push({
        type: 'put',
        col: 'students',
        docId: recipientStudent.docId,
        data: {
          savedTickets: nextRecTickets,
          transferredOutSerials: nextRecOut,
          lastReceivedAt: nowIso,
        },
        merge: true,
      });
    } else if (!recipientStudent && recipientDir && resolvedRecipientMat !== senderMat) {
      const newRecipDocId = sanitizeMatriculeId(resolvedRecipientMat);
      ops.push({
        type: 'put',
        col: 'students',
        docId: newRecipDocId,
        data: {
          uid: resolvedRecipientUid,
          ...(isRealFbUid(resolvedRecipientUid, resolvedRecipientMat) ? { firebaseUid: resolvedRecipientUid } : {}),
          matricule: resolvedRecipientMat,
          displayName: resolvedRecipientName,
          campus: recipientDir.data.campus || 'Campus UPGC Korhogo',
          university: 'Université Peleforo Gbon Coulibaly (UPGC)',
          role: 'student',
          balance: 0,
          savedTickets: [transferredTicket],
          lastReceivedAt: nowIso,
          createdAt: nowIso,
        },
      });
    }

    await vaultCommit(env, ops);
    await emitLiveEvents(env, [
      {
        scope: 'student',
        matricule: senderMat,
        event: 'ticket:transferred',
        payload: { ticketNumber: serialKey, direction: 'out', toMatricule: resolvedRecipientMat },
      },
      {
        scope: 'student',
        matricule: resolvedRecipientMat,
        event: 'ticket:received',
        payload: {
          ticketNumber: serialKey,
          senderMatricule: senderMat,
          senderName: String(senderDoc?.data?.displayName || body?.senderName || 'Un camarade UPGC'),
        },
      },
      {
        scope: 'admin',
        event: 'students:updated',
        versionChannel: 'students',
        payload: { ticketNumber: serialKey },
      },
    ]);

    const recipientEmail = String(recipientStudent?.data?.email || recipientDir?.data?.email || '').trim();
    if (recipientEmail) {
      await sendTicketGiftReceivedEmail(env, {
        toEmail: recipientEmail,
        toName: resolvedRecipientName || 'Étudiant UPGC',
        senderName: String(senderDoc?.data?.displayName || body?.senderName || 'Un camarade UPGC'),
        senderMatricule: senderMat,
        ticketNumber: serialKey,
      }).catch(() => {});
    }

    return jsonResponse({
      success: true,
      senderMatricule: senderMat,
      savedTickets: nextSenderTickets,
      transferredTicket,
      recipientName: resolvedRecipientName,
      recipientMatricule: resolvedRecipientMat,
      ...(recipientPhotoURL ? { recipientPhotoURL } : {}),
    });
  } catch (err: any) {
    console.error('Ticket transfer API error:', err);
    return jsonResponse(
      {
        success: false,
        error: err?.message || 'Erreur serveur lors du transfert du ticket.',
      },
      500
    );
  }
}

async function handleMatriculeLoginPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'login'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    const passwordInput = String(body?.password || '').trim();

    if (!matriculeInput || !passwordInput) {
      return jsonResponse({ success: false, error: 'Matricule et mot de passe requis.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, matriculeInput);

    if (!studentDoc) {
      return jsonResponse(
        {
          success: false,
          notFoundInCloud: true,
          error: `Aucun compte étudiant trouvé avec le matricule ${matriculeInput}.`,
        },
        404
      );
    }

    if (studentDoc.data.isBlocked) {
      return jsonResponse(
        {
          success: false,
          isBlocked: true,
          error:
            studentDoc.data.blockedReason ||
            '⚠️ Compte verrouillé pour sécurité. Présentez votre carte d’étudiant à l’administration CROU Korhogo.',
        },
        403
      );
    }

    const targetPass = String(studentDoc.data.passwordHash || '').trim();
    if (!targetPass) {
      return jsonResponse(
        {
          success: false,
          requiresGoogleAuth: Boolean(studentDoc.data.firebaseUid),
          needsVaultPasswordSetup: true,
          error:
            "Ce compte utilisait Google ou n'a pas encore de mot de passe direct Programas. Cliquez sur « Activer / Mot de passe oublié » pour définir votre mot de passe et accéder à vos tickets.",
        },
        401
      );
    }

    const verifyRes = await verifyPassword(passwordInput, targetPass);
    if (!verifyRes.matches) {
      return jsonResponse(
        {
          success: false,
          error: "Mot de passe incorrect pour ce matricule. En cas d'oubli, cliquez sur « Activer / Mot de passe oublié ».",
        },
        401
      );
    }

    let activePassHash = targetPass;
    if (verifyRes.needsRehash) {
      activePassHash = await hashPasswordPBKDF2(passwordInput);
      await vaultPutDoc(env, 'students', studentDoc.docId, { passwordHash: activePassHash }, { merge: true });
    }

    const canonicalMat = String(studentDoc.data.matricule || matriculeInput).trim().toUpperCase();
    const mergedTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(studentDoc.data.firebaseUid, canonicalMat)
        ? String(studentDoc.data.firebaseUid)
        : null,
    });

    const pTag = await shortPassTag(activePassHash);
    const syncToken = await signSyncToken(env, canonicalMat, pTag);

    const safeUser: Record<string, any> = {
      ...studentDoc.data,
      matricule: canonicalMat,
      uid: studentDoc.data.uid || canonicalMat,
      role: studentDoc.data.role || 'student',
      savedTickets: mergedTickets,
    };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      user: safeUser,
    });
  } catch (err: any) {
    console.error('Matricule login API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleTicketSyncPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'ticketView');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => ({}));
    const requestedMat = String(body?.matricule || '').trim().toUpperCase();
    const syncTokenInput = String(body?.syncToken || '').trim();
    const authHeader = request.headers.get('Authorization') || '';

    const oauthToken = await getServiceAccountTokenOptional(env);

    // Mode 1 : Jeton Firebase Auth vérifié (Google ou E-mail vérifié)
    if (authHeader.startsWith('Bearer ')) {
      const idToken = authHeader.slice(7).trim();
      const fbUser = await lookupFirebaseUser(idToken);
      if (!fbUser || !fbUser.emailVerified) {
        return jsonResponse({ success: false, needsFirebaseAuth: true, error: 'Session expirée. Veuillez vous reconnecter.' }, 401);
      }

      const isAdminUser =
        fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL ||
        Boolean(await vaultGetDoc(env, oauthToken, 'admins', fbUser.uid));

      let studentDoc: { docId: string; data: Record<string, any> } | null = null;
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 3);
      if (byUid.length > 0) {
        studentDoc =
          (requestedMat && byUid.find((d) => normMat(d.data.matricule || d.docId) === normMat(requestedMat))) ||
          byUid[0];
      }

      if (!studentDoc && requestedMat) {
        const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, requestedMat);
        const cand = resolved.studentDoc;
        if (cand) {
          const docFbUid = String(cand.data.firebaseUid || '');
          const docEmail = String(cand.data.email || '').toLowerCase();
          if (
            isAdminUser ||
            docFbUid === fbUser.uid ||
            (!docFbUid && fbUser.email && docEmail === fbUser.email)
          ) {
            studentDoc = cand;
          }
        }
      }

      if (!studentDoc && fbUser.email) {
        const byEmail = await vaultQueryField(env, oauthToken, 'students', 'email', fbUser.email, 3);
        if (byEmail.length > 0) {
          const cand = byEmail[0];
          const docFbUid = String(cand.data.firebaseUid || '');
          if (isAdminUser || !docFbUid || docFbUid === fbUser.uid) {
            studentDoc = cand;
          }
        }
      }

      const canonicalMat = String(
        studentDoc?.data?.matricule || requestedMat || `FB-${fbUser.uid.slice(0, 8).toUpperCase()}`
      )
        .trim()
        .toUpperCase();

      const savedTickets = await collectAndReconcileStudentTickets({
        env,
        oauthToken,
        studentDoc,
        canonicalMatricule: canonicalMat,
        fbUid: fbUser.uid,
      });

      return jsonResponse({
        success: true,
        docId: studentDoc?.docId || null,
        matricule: canonicalMat,
        firebaseUid: fbUser.uid,
        photoURL: sanitizePhotoUrl(studentDoc?.data?.photoURL) || null,
        savedTickets,
        isBlocked: Boolean(studentDoc?.data?.isBlocked),
        blockedReason: studentDoc?.data?.blockedReason || null,
        pinSalt: studentDoc?.data?.pinSalt || null,
        pinHash: studentDoc?.data?.pinHash || null,
        pinFails: typeof studentDoc?.data?.pinFails === 'number' ? studentDoc.data.pinFails : 0,
      });
    }

    // Mode 2 : Session Matricule sécurisée par `syncToken` HMAC
    if (syncTokenInput) {
      const verified = await verifySyncToken(env, syncTokenInput);
      if (!verified) {
        return jsonResponse({ success: false, error: 'Jeton de synchronisation expiré.' }, 401);
      }

      const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, verified.matricule);
      if (!studentDoc) {
        return jsonResponse({ success: false, error: 'Compte introuvable.' }, 404);
      }

      const currentPassHash = String(studentDoc.data.passwordHash || '').trim();
      const currentTag = await shortPassTag(currentPassHash);
      if (verified.passTag !== currentTag) {
        return jsonResponse({ success: false, error: 'Mot de passe modifié — reconnexion requise.' }, 401);
      }

      const canonicalMat = String(studentDoc.data.matricule || verified.matricule).trim().toUpperCase();
      const savedTickets = await collectAndReconcileStudentTickets({
        env,
        oauthToken,
        studentDoc,
        canonicalMatricule: canonicalMat,
        fbUid: isRealFbUid(studentDoc.data.firebaseUid, canonicalMat)
          ? String(studentDoc.data.firebaseUid)
          : null,
      });

      return jsonResponse({
        success: true,
        docId: studentDoc.docId,
        matricule: canonicalMat,
        photoURL: sanitizePhotoUrl(studentDoc?.data?.photoURL) || null,
        savedTickets,
        isBlocked: Boolean(studentDoc.data.isBlocked),
        blockedReason: studentDoc.data.blockedReason || null,
        pinSalt: studentDoc.data.pinSalt || null,
        pinHash: studentDoc.data.pinHash || null,
        pinFails: typeof studentDoc.data.pinFails === 'number' ? studentDoc.data.pinFails : 0,
      });
    }

    return jsonResponse({ success: false, needsFirebaseAuth: true, error: 'Authentification requise.' }, 401);
  } catch (err: any) {
    console.error('Ticket sync API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

export async function handleTicketTransferRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname !== '/api/tickets/transfer' &&
    url.pathname !== '/api/tickets/sync' &&
    url.pathname !== '/api/student/matricule-login'
  ) {
    return null;
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      },
    });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
  }

  if (url.pathname === '/api/tickets/transfer') return handleTransferPost(request, env);
  if (url.pathname === '/api/tickets/sync') return handleTicketSyncPost(request, env);
  if (url.pathname === '/api/student/matricule-login') return handleMatriculeLoginPost(request, env);
  return null;
}
