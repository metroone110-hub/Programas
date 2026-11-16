import { rateLimit } from './rateLimit.ts';
import { verifyAdminAuth, getServiceAccountTokenOptional } from './ticketTransfer.ts';
import {
  vaultGetDoc,
  vaultListCollection,
  vaultPutDoc,
  vaultDeleteDoc,
} from './crouStore.ts';

const PUSH_STATS_CACHE_KEY = 'https://push-cache.internal/v1/stats';

const FIREBASE_PROJECT_ID = 'gen-lang-client-0578572037';
const FIREBASE_WEB_API_KEY = 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ';
const APP_BASE_URL = 'https://programas-upgc.metroone110.workers.dev';

export interface BadingTemplate {
  id: string;
  label: string;
  title: string;
  body: string;
  url: string;
}

export const BADING_TEMPLATES: BadingTemplate[] = [
  {
    id: 'bading-midi-boss',
    label: 'Coup de chaud Midi',
    title: 'Yako le rang, viens prendre ton ticket ! 🔥',
    body: 'La marmite du CROU chauffe déjà ! Commande ton ticket à 200 F sur Programas en 2 clics et passe au tourniquet comme un boss 😎🍛',
    url: '/',
  },
  {
    id: 'bading-ventre',
    label: 'Rappel gourmand',
    title: "Ton ventre t'appelle déjà non ? 😋",
    body: 'Ne viens pas négocier devant le guichet hein ! Prends ton ticket sur Programas maintenant et sors ton QR code tranquille 🚀',
    url: '/',
  },
  {
    id: 'bading-zero-monnaie',
    label: 'Zéro galère monnaie',
    title: 'Laisse la monnaie derrière nous ! 💳',
    body: '200 F + 10 F, zéro souci de jeton ! Wave ou Mobile Money sur Programas et tu manges calé au Resto U 🍽️✨',
    url: '/',
  },
  {
    id: 'bading-radar-calme',
    label: 'Radar + Ticket',
    title: "Check le Radar et gère ton ticket ! 📍",
    body: "Regarde la queue en direct au Resto U sur Programas, commande ton ticket depuis la classe et fonce manger sans stress 🏃‍♂️💨",
    url: '/#radar',
  },
];

interface ServiceAccountJson {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  projectId: string;
}

let cachedOAuthToken: CachedToken | null = null;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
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

async function getGoogleServiceAccountAccessToken(env: any): Promise<{ accessToken: string; projectId: string }> {
  const now = Date.now();
  if (cachedOAuthToken && cachedOAuthToken.expiresAtMs - 60_000 > now) {
    return {
      accessToken: cachedOAuthToken.accessToken,
      projectId: cachedOAuthToken.projectId,
    };
  }

  const rawSecret = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawSecret) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON manquant sur Cloudflare Workers.');
  }

  const sa: ServiceAccountJson = typeof rawSecret === 'string' ? JSON.parse(rawSecret) : rawSecret;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Clé de compte de service Firebase invalide.');
  }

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
      scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore',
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

  const projectId = sa.project_id || FIREBASE_PROJECT_ID;
  cachedOAuthToken = {
    accessToken: tokenData.access_token,
    expiresAtMs: now + Number(tokenData.expires_in || 3500) * 1000,
    projectId,
  };

  return { accessToken: tokenData.access_token, projectId };
}

async function sha256DocId(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 20; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `fcm_${hex}`;
}

async function lookupFirebaseUser(idToken: string): Promise<{ uid: string; email: string; emailVerified: boolean } | null> {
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
  };
}

interface StoredTokenDoc {
  docId: string;
  token: string;
  platform: string;
  standalone: boolean;
  uid?: string;
  matricule?: string;
  updatedAt?: string;
}

async function listActivePushTokens(env: any, oauthToken: string): Promise<StoredTokenDoc[]> {
  const rows = await vaultListCollection(env, oauthToken, 'fcm_tokens', 2000);
  const tokens: StoredTokenDoc[] = [];
  for (const row of rows) {
    const d = row.data || {};
    if (d.enabled !== false && typeof d.token === 'string' && d.token.length >= 20) {
      tokens.push({
        docId: row.docId,
        token: d.token,
        platform: String(d.platform || 'web'),
        standalone: Boolean(d.standalone),
        uid: d.uid ? String(d.uid) : undefined,
        matricule: d.matricule ? String(d.matricule) : undefined,
        updatedAt: d.updatedAt ? String(d.updatedAt) : undefined,
      });
    }
  }
  return tokens;
}

async function deleteTokenDoc(env: any, docId: string): Promise<void> {
  if (!docId) return;
  await vaultDeleteDoc(env, 'fcm_tokens', docId).catch(() => {});
}

async function getPushConfig(env: any, oauthToken: string): Promise<Record<string, any>> {
  const doc = await vaultGetDoc(env, oauthToken, 'app_settings', 'push_config');
  if (!doc) {
    return { autoDailyEnabled: true };
  }
  const f = doc.data || {};
  return {
    autoDailyEnabled: f.autoDailyEnabled !== false,
    lastAutoSentDate: String(f.lastAutoSentDate || ''),
    lastBroadcastAt: String(f.lastBroadcastAt || ''),
    lastBroadcastTitle: String(f.lastBroadcastTitle || ''),
    lastBroadcastBody: String(f.lastBroadcastBody || ''),
    lastSentCount: typeof f.lastSentCount === 'number' ? f.lastSentCount : Number(f.lastSentCount || 0),
    lastFailedCount: typeof f.lastFailedCount === 'number' ? f.lastFailedCount : Number(f.lastFailedCount || 0),
    ...(f.lastActiveDevices !== undefined ? { lastActiveDevices: Number(f.lastActiveDevices) } : {}),
    ...(f.lastIosCount !== undefined ? { lastIosCount: Number(f.lastIosCount) } : {}),
    ...(f.lastAndroidCount !== undefined ? { lastAndroidCount: Number(f.lastAndroidCount) } : {}),
    ...(f.lastDesktopCount !== undefined ? { lastDesktopCount: Number(f.lastDesktopCount) } : {}),
  };
}

async function updatePushConfig(env: any, fields: Record<string, any>): Promise<void> {
  await vaultPutDoc(env, 'app_settings', 'push_config', fields, { merge: true });
}

async function sendSingleFcmV1(
  oauthToken: string,
  projectId: string,
  targetToken: string,
  payload: { title: string; body: string; url?: string; tag?: string }
): Promise<{ ok: boolean; stale?: boolean; error?: string }> {
  const targetUrl = payload.url && payload.url.startsWith('/') ? `${APP_BASE_URL}${payload.url}` : `${APP_BASE_URL}/`;
  const tag = payload.tag || 'programas-push';

  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({
      message: {
        token: targetToken,
        notification: {
          title: payload.title,
          body: payload.body,
        },
        webpush: {
          headers: {
            Urgency: 'high',
            TTL: '86400',
          },
          notification: {
            title: payload.title,
            body: payload.body,
            icon: `${APP_BASE_URL}/pwa-192x192.png`,
            badge: `${APP_BASE_URL}/pwa-192x192.png`,
            tag,
          },
          fcm_options: {
            link: targetUrl,
          },
        },
        data: {
          title: payload.title,
          body: payload.body,
          url: payload.url || '/',
          tag,
        },
      },
    }),
  });

  if (res.ok) {
    return { ok: true };
  }

  let errBody: any = null;
  try {
    errBody = await res.json();
  } catch {
    errBody = null;
  }

  const errStatus = errBody?.error?.status || '';
  const fcmCode =
    (Array.isArray(errBody?.error?.details) &&
      errBody.error.details.find((d: any) => d.errorCode)?.errorCode) ||
    '';

  const isStale =
    fcmCode === 'UNREGISTERED' ||
    fcmCode === 'SENDER_ID_MISMATCH' ||
    errStatus === 'NOT_FOUND' ||
    errStatus === 'INVALID_ARGUMENT';

  return {
    ok: false,
    stale: isStale,
    error: errBody?.error?.message || `HTTP ${res.status}`,
  };
}

async function broadcastToAllDevices(
  env: any,
  fcmToken: string,
  projectId: string,
  payload: { title: string; body: string; url?: string; tag?: string; sentBy?: string; source: 'manual' | 'cron' }
) {
  const devices = await listActivePushTokens(env, fcmToken);
  let sentCount = 0;
  let failedCount = 0;
  let cleanedCount = 0;

  const batchSize = 15;
  for (let i = 0; i < devices.length; i += batchSize) {
    const chunk = devices.slice(i, i + batchSize);
    const results = await Promise.all(
      chunk.map(async (dev) => {
        const r = await sendSingleFcmV1(fcmToken, projectId, dev.token, {
          title: payload.title,
          body: payload.body,
          url: payload.url || '/',
          tag: payload.tag || 'programas-promo',
        });
        if (r.ok) {
          sentCount += 1;
        } else {
          failedCount += 1;
          if (r.stale && dev.docId) {
            await deleteTokenDoc(env, dev.docId);
            cleanedCount += 1;
          }
        }
      })
    );
    void results;
  }

  const nowIso = new Date().toISOString();
  await updatePushConfig(env, {
    lastBroadcastAt: nowIso,
    lastBroadcastTitle: payload.title,
    lastBroadcastBody: payload.body,
    lastSentCount: sentCount,
    lastFailedCount: failedCount,
  }).catch(() => {});

  const campaignId = `camp_${Date.now()}`;
  await vaultPutDoc(env, 'push_campaigns', campaignId, {
    id: campaignId,
    title: payload.title,
    body: payload.body,
    url: payload.url || '/',
    source: payload.source,
    sentBy: payload.sentBy || 'system',
    totalDevices: devices.length,
    sentCount,
    failedCount,
    cleanedCount,
    createdAt: nowIso,
  }).catch(() => {});

  return {
    totalDevices: devices.length,
    sentCount,
    failedCount,
    cleanedCount,
  };
}

export async function handlePushRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/push')) return null;

  if (request.method === 'OPTIONS') {
    return jsonResponse(null, 204);
  }

  try {
    // 1. Register or refresh a device FCM token
    if (url.pathname === '/api/push/register' && request.method === 'POST') {
      const blocked = await rateLimit(env, request, 'pushRegister');
      if (blocked) return blocked;

      const body: any = await request.json().catch(() => null);
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!token || token.length < 20 || token.length > 512) {
        return jsonResponse({ success: false, error: 'Jeton FCM invalide.' }, 400);
      }

      const authHeader = request.headers.get('Authorization') || '';
      const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const verifiedUser = idToken ? await lookupFirebaseUser(idToken).catch(() => null) : null;

      const docId = await sha256DocId(token);
      const nowIso = new Date().toISOString();

      const platform = ['ios', 'android', 'desktop'].includes(String(body?.platform))
        ? String(body.platform)
        : 'desktop';
      const standalone = Boolean(body?.standalone);
      const uid = verifiedUser?.uid || (typeof body?.uid === 'string' ? body.uid.slice(0, 128) : '');
      const matricule = typeof body?.matricule === 'string' ? body.matricule.slice(0, 64) : '';
      const displayName = typeof body?.displayName === 'string' ? body.displayName.slice(0, 120) : '';

      await vaultPutDoc(env, 'fcm_tokens', docId, {
        token,
        uid,
        matricule,
        displayName,
        platform,
        standalone,
        enabled: true,
        updatedAt: nowIso,
      });

      try {
        await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
      } catch {}

      return jsonResponse({ success: true, docId });
    }

    // 2. Unregister / disable a device FCM token
    if (url.pathname === '/api/push/unregister' && request.method === 'POST') {
      const body: any = await request.json().catch(() => null);
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!token) return jsonResponse({ success: true });

      const docId = await sha256DocId(token);
      await deleteTokenDoc(env, docId);
      try {
        await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
      } catch {}
      return jsonResponse({ success: true });
    }

    // 3. Send a real self-test push to the caller's own device token
    if (url.pathname === '/api/push/test' && request.method === 'POST') {
      const blocked = await rateLimit(env, request, 'pushTest');
      if (blocked) return blocked;

      const body: any = await request.json().catch(() => null);
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!token || token.length < 20) {
        return jsonResponse({ success: false, error: 'Jeton FCM manquant pour le test.' }, 400);
      }

      const { accessToken, projectId } = await getGoogleServiceAccountAccessToken(env);
      const sendRes = await sendSingleFcmV1(accessToken, projectId, token, {
        title: 'Programas activé ! C’est carré 🔥',
        body: "Tu recevras maintenant les alertes du CROU même quand l'appli est fermée. Yako le rang ! 😎🍛",
        url: '/',
        tag: 'programas-test',
      });

      if (!sendRes.ok) {
        if (sendRes.stale) {
          const docId = await sha256DocId(token);
          await deleteTokenDoc(env, docId);
        }
        return jsonResponse({ success: false, error: sendRes.error || 'Échec envoi test FCM.' }, 400);
      }

      return jsonResponse({ success: true });
    }

    // 4. Admin Stats & Templates (Cloudflare SQLite + Edge cache 120s)
    if (url.pathname === '/api/push/stats' && request.method === 'GET') {
      const oauthToken = await getServiceAccountTokenOptional(env);
      const adminCheck = await verifyAdminAuth(request, env, oauthToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 403);
      }

      const edgeCache = typeof caches !== 'undefined' ? (caches as any).default : null;
      const forceRefresh = url.searchParams.get('force') === '1';
      if (edgeCache && !forceRefresh) {
        const cached = await edgeCache.match(PUSH_STATS_CACHE_KEY);
        if (cached) {
          const cachedJson = await cached.json().catch(() => null);
          if (cachedJson && cachedJson.success) {
            return jsonResponse(cachedJson, 200);
          }
        }
      }

      const [devices, config] = await Promise.all([
        listActivePushTokens(env, oauthToken),
        getPushConfig(env, oauthToken),
      ]);

      const iosCount = devices.filter((d) => d.platform === 'ios').length;
      const androidCount = devices.filter((d) => d.platform === 'android').length;
      const desktopCount = devices.filter((d) => d.platform === 'desktop').length;

      const payload = {
        success: true,
        activeDevices: devices.length,
        iosCount,
        androidCount,
        desktopCount,
        ...config,
        templates: BADING_TEMPLATES,
      };

      if (edgeCache) {
        await edgeCache
          .put(
            PUSH_STATS_CACHE_KEY,
            new Response(JSON.stringify(payload), {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'Cache-Control': 'public, max-age=120',
              },
            })
          )
          .catch(() => {});
      }

      if (
        config.lastActiveDevices !== devices.length ||
        config.lastIosCount !== iosCount ||
        config.lastAndroidCount !== androidCount
      ) {
        updatePushConfig(env, {
          lastActiveDevices: devices.length,
          lastIosCount: iosCount,
          lastAndroidCount: androidCount,
          lastDesktopCount: desktopCount,
        }).catch(() => {});
      }

      return jsonResponse(payload, 200);
    }

    // 5. Admin Toggle Auto-Daily Reminder
    if (url.pathname === '/api/push/config' && request.method === 'POST') {
      const oauthToken = await getServiceAccountTokenOptional(env);
      const adminCheck = await verifyAdminAuth(request, env, oauthToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 403);
      }

      const body: any = await request.json().catch(() => null);
      const autoDailyEnabled = Boolean(body?.autoDailyEnabled);
      await updatePushConfig(env, { autoDailyEnabled });
      try {
        await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
      } catch {}
      return jsonResponse({ success: true, autoDailyEnabled });
    }

    // 6. Admin Broadcast Push Campaign (FCM HTTP v1)
    if (url.pathname === '/api/push/broadcast' && request.method === 'POST') {
      const blocked = await rateLimit(env, request, 'pushBroadcast');
      if (blocked) return blocked;

      const { accessToken, projectId } = await getGoogleServiceAccountAccessToken(env);
      const adminCheck = await verifyAdminAuth(request, env, accessToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 403);
      }

      const body: any = await request.json().catch(() => null);
      const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 120) : '';
      const messageBody = typeof body?.body === 'string' ? body.body.trim().slice(0, 320) : '';
      const targetUrl = typeof body?.url === 'string' && body.url.startsWith('/') ? body.url : '/';

      if (!title || !messageBody) {
        return jsonResponse({ success: false, error: 'Titre et message requis.' }, 400);
      }

      const stats = await broadcastToAllDevices(env, accessToken, projectId, {
        title,
        body: messageBody,
        url: targetUrl,
        tag: `programas-campaign-${Date.now()}`,
        sentBy: adminCheck.email,
        source: 'manual',
      });
      try {
        await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
      } catch {}

      return jsonResponse({ success: true, ...stats });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  } catch (err: any) {
    console.error('Push API error:', err);
    return jsonResponse(
      { success: false, error: err?.message || 'Erreur serveur push.' },
      500
    );
  }
}

// Daily 10h30 GMT (Korhogo time) motivational push cron handler
export async function handleScheduledPush(env: any): Promise<void> {
  try {
    const { accessToken, projectId } = await getGoogleServiceAccountAccessToken(env);
    const config = await getPushConfig(env, accessToken);
    if (config.autoDailyEnabled === false) return;

    const todayStr = new Date().toISOString().slice(0, 10);
    if (config.lastAutoSentDate === todayStr) return;

    const dayIndex = Math.floor(Date.now() / 86_400_000) % BADING_TEMPLATES.length;
    const tpl = BADING_TEMPLATES[dayIndex];

    await broadcastToAllDevices(env, accessToken, projectId, {
      title: tpl.title,
      body: tpl.body,
      url: tpl.url,
      tag: `programas-daily-${todayStr}`,
      sentBy: 'cron-daily',
      source: 'cron',
    });

    await updatePushConfig(env, { lastAutoSentDate: todayStr });
  } catch (err) {
    console.error('Scheduled push error:', err);
  }
}
