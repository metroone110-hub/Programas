import { rateLimit } from './rateLimit.ts';

const FIREBASE_PROJECT_ID = 'gen-lang-client-0578572037';
const FIRESTORE_DB_ID = 'ai-studio-croumenurestou-b39ac6a3-5006-4e33-b867-e7ef5f24a19c';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
const FIREBASE_WEB_API_KEY = 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ';
const BOOTSTRAPPED_ADMIN_EMAIL = 'metroone110@gmail.com';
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
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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

async function verifyAdminFromRequest(
  request: Request,
  oauthToken: string
): Promise<{ ok: boolean; email?: string; uid?: string; status?: number; message?: string }> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, message: 'Authentification Firebase Admin requise.' };
  }
  const idToken = authHeader.slice(7).trim();
  const fbUser = await lookupFirebaseUser(idToken);
  if (!fbUser || !fbUser.emailVerified) {
    return { ok: false, status: 403, message: 'Compte Google vérifié requis pour envoyer des notifications.' };
  }
  if (fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL) {
    return { ok: true, email: fbUser.email, uid: fbUser.uid };
  }

  // Check admins/{uid} document in Firestore via Service Account
  const adminDocRes = await fetch(`${FIRESTORE_BASE}/admins/${encodeURIComponent(fbUser.uid)}`, {
    headers: { Authorization: `Bearer ${oauthToken}` },
  });
  if (adminDocRes.ok) {
    return { ok: true, email: fbUser.email, uid: fbUser.uid };
  }

  return { ok: false, status: 403, message: 'Accès réservé aux administrateurs CROU Korhogo.' };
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

async function listActivePushTokens(oauthToken: string): Promise<StoredTokenDoc[]> {
  const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'fcm_tokens' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'enabled' },
            op: 'EQUAL',
            value: { booleanValue: true },
          },
        },
        limit: 1000,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Erreur lecture fcm_tokens (${res.status}): ${errText}`);
  }

  const rows: any[] = await res.json();
  const tokens: StoredTokenDoc[] = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const doc = row?.document;
      const f = doc?.fields;
      const tok = f?.token?.stringValue;
      if (doc?.name && tok) {
        tokens.push({
          docId: String(doc.name).split('/').pop() || '',
          token: tok,
          platform: f.platform?.stringValue || 'web',
          standalone: Boolean(f.standalone?.booleanValue),
          uid: f.uid?.stringValue || undefined,
          matricule: f.matricule?.stringValue || undefined,
          updatedAt: f.updatedAt?.stringValue || undefined,
        });
      }
    }
  }
  return tokens;
}

async function deleteTokenDoc(oauthToken: string, docId: string): Promise<void> {
  if (!docId) return;
  await fetch(`${FIRESTORE_BASE}/fcm_tokens/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${oauthToken}` },
  }).catch(() => {});
}

async function getPushConfig(oauthToken: string): Promise<Record<string, any>> {
  const res = await fetch(`${FIRESTORE_BASE}/app_settings/push_config`, {
    headers: { Authorization: `Bearer ${oauthToken}` },
  });
  if (!res.ok) {
    return { autoDailyEnabled: true };
  }
  const doc: any = await res.json();
  const f = doc?.fields || {};
  return {
    autoDailyEnabled: f.autoDailyEnabled?.booleanValue !== false,
    lastAutoSentDate: f.lastAutoSentDate?.stringValue || '',
    lastBroadcastAt: f.lastBroadcastAt?.stringValue || '',
    lastBroadcastTitle: f.lastBroadcastTitle?.stringValue || '',
    lastBroadcastBody: f.lastBroadcastBody?.stringValue || '',
    lastSentCount: f.lastSentCount?.integerValue ? parseInt(f.lastSentCount.integerValue, 10) : 0,
    lastFailedCount: f.lastFailedCount?.integerValue ? parseInt(f.lastFailedCount.integerValue, 10) : 0,
  };
}

async function updatePushConfig(oauthToken: string, fields: Record<string, any>): Promise<void> {
  const fsFields: Record<string, any> = {};
  const fieldPaths: string[] = [];

  for (const [key, val] of Object.entries(fields)) {
    fieldPaths.push(key);
    if (typeof val === 'boolean') {
      fsFields[key] = { booleanValue: val };
    } else if (typeof val === 'number') {
      fsFields[key] = { integerValue: String(Math.round(val)) };
    } else {
      fsFields[key] = { stringValue: String(val ?? '') };
    }
  }

  const maskParams = fieldPaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join('&');
  await fetch(`${FIRESTORE_BASE}/app_settings/push_config?${maskParams}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({ fields: fsFields }),
  });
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
  oauthToken: string,
  projectId: string,
  payload: { title: string; body: string; url?: string; tag?: string; sentBy?: string; source: 'manual' | 'cron' }
) {
  const devices = await listActivePushTokens(oauthToken);
  let sentCount = 0;
  let failedCount = 0;
  let cleanedCount = 0;

  const batchSize = 15;
  for (let i = 0; i < devices.length; i += batchSize) {
    const chunk = devices.slice(i, i + batchSize);
    const results = await Promise.all(
      chunk.map(async (dev) => {
        const r = await sendSingleFcmV1(oauthToken, projectId, dev.token, {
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
            await deleteTokenDoc(oauthToken, dev.docId);
            cleanedCount += 1;
          }
        }
      })
    );
    void results;
  }

  const nowIso = new Date().toISOString();
  await updatePushConfig(oauthToken, {
    lastBroadcastAt: nowIso,
    lastBroadcastTitle: payload.title,
    lastBroadcastBody: payload.body,
    lastSentCount: sentCount,
    lastFailedCount: failedCount,
  }).catch(() => {});

  // Save campaign audit entry
  const campaignId = `camp_${Date.now()}`;
  await fetch(`${FIRESTORE_BASE}/push_campaigns/${campaignId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({
      fields: {
        id: { stringValue: campaignId },
        title: { stringValue: payload.title },
        body: { stringValue: payload.body },
        url: { stringValue: payload.url || '/' },
        source: { stringValue: payload.source },
        sentBy: { stringValue: payload.sentBy || 'system' },
        totalDevices: { integerValue: String(devices.length) },
        sentCount: { integerValue: String(sentCount) },
        failedCount: { integerValue: String(failedCount) },
        cleanedCount: { integerValue: String(cleanedCount) },
        createdAt: { stringValue: nowIso },
      },
    }),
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
      const rl = await rateLimit(env, request, 'push-register', 30, 60);
      if (!rl.allowed) return rl.response;

      const body: any = await request.json().catch(() => null);
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!token || token.length < 20 || token.length > 512) {
        return jsonResponse({ success: false, error: 'Jeton FCM invalide.' }, 400);
      }

      const authHeader = request.headers.get('Authorization') || '';
      const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const verifiedUser = idToken ? await lookupFirebaseUser(idToken).catch(() => null) : null;

      const { accessToken } = await getGoogleServiceAccountAccessToken(env);
      const docId = await sha256DocId(token);
      const nowIso = new Date().toISOString();

      const platform = ['ios', 'android', 'desktop'].includes(String(body?.platform))
        ? String(body.platform)
        : 'desktop';
      const standalone = Boolean(body?.standalone);
      const uid = verifiedUser?.uid || (typeof body?.uid === 'string' ? body.uid.slice(0, 128) : '');
      const matricule = typeof body?.matricule === 'string' ? body.matricule.slice(0, 64) : '';
      const displayName = typeof body?.displayName === 'string' ? body.displayName.slice(0, 120) : '';

      const fsRes = await fetch(`${FIRESTORE_BASE}/fcm_tokens/${encodeURIComponent(docId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          fields: {
            token: { stringValue: token },
            uid: { stringValue: uid },
            matricule: { stringValue: matricule },
            displayName: { stringValue: displayName },
            platform: { stringValue: platform },
            standalone: { booleanValue: standalone },
            enabled: { booleanValue: true },
            updatedAt: { stringValue: nowIso },
          },
        }),
      });

      if (!fsRes.ok) {
        const errText = await fsRes.text();
        return jsonResponse({ success: false, error: `Erreur sauvegarde jeton: ${errText}` }, 500);
      }

      return jsonResponse({ success: true, docId });
    }

    // 2. Unregister / disable a device FCM token
    if (url.pathname === '/api/push/unregister' && request.method === 'POST') {
      const body: any = await request.json().catch(() => null);
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!token) return jsonResponse({ success: true });

      const { accessToken } = await getGoogleServiceAccountAccessToken(env);
      const docId = await sha256DocId(token);
      await deleteTokenDoc(accessToken, docId);
      return jsonResponse({ success: true });
    }

    // 3. Send a real self-test push to the caller's own device token
    if (url.pathname === '/api/push/test' && request.method === 'POST') {
      const rl = await rateLimit(env, request, 'push-test', 6, 60);
      if (!rl.allowed) return rl.response;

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
          await deleteTokenDoc(accessToken, docId);
        }
        return jsonResponse({ success: false, error: sendRes.error || 'Échec envoi test FCM.' }, 400);
      }

      return jsonResponse({ success: true });
    }

    // 4. Admin Stats & Templates
    if (url.pathname === '/api/push/stats' && request.method === 'GET') {
      const { accessToken } = await getGoogleServiceAccountAccessToken(env);
      const adminCheck = await verifyAdminFromRequest(request, accessToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 403);
      }

      const [devices, config] = await Promise.all([
        listActivePushTokens(accessToken),
        getPushConfig(accessToken),
      ]);

      const iosCount = devices.filter((d) => d.platform === 'ios').length;
      const androidCount = devices.filter((d) => d.platform === 'android').length;
      const desktopCount = devices.filter((d) => d.platform === 'desktop').length;

      return jsonResponse({
        success: true,
        activeDevices: devices.length,
        iosCount,
        androidCount,
        desktopCount,
        ...config,
        templates: BADING_TEMPLATES,
      });
    }

    // 5. Admin Toggle Auto-Daily Reminder
    if (url.pathname === '/api/push/config' && request.method === 'POST') {
      const { accessToken } = await getGoogleServiceAccountAccessToken(env);
      const adminCheck = await verifyAdminFromRequest(request, accessToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 403);
      }

      const body: any = await request.json().catch(() => null);
      const autoDailyEnabled = Boolean(body?.autoDailyEnabled);
      await updatePushConfig(accessToken, { autoDailyEnabled });
      return jsonResponse({ success: true, autoDailyEnabled });
    }

    // 6. Admin Broadcast Push Campaign (FCM HTTP v1)
    if (url.pathname === '/api/push/broadcast' && request.method === 'POST') {
      const rl = await rateLimit(env, request, 'push-broadcast', 10, 60);
      if (!rl.allowed) return rl.response;

      const { accessToken, projectId } = await getGoogleServiceAccountAccessToken(env);
      const adminCheck = await verifyAdminFromRequest(request, accessToken);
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

      const stats = await broadcastToAllDevices(accessToken, projectId, {
        title,
        body: messageBody,
        url: targetUrl,
        tag: `programas-campaign-${Date.now()}`,
        sentBy: adminCheck.email,
        source: 'manual',
      });

      return jsonResponse({ success: true, ...stats });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  } catch (err: any) {
    console.error('Push API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur push.' }, 500);
  }
}

// Daily 10h30 GMT (Korhogo time) motivational push cron handler
export async function handleScheduledPush(env: any): Promise<void> {
  try {
    const { accessToken, projectId } = await getGoogleServiceAccountAccessToken(env);
    const config = await getPushConfig(accessToken);
    if (config.autoDailyEnabled === false) return;

    const todayStr = new Date().toISOString().slice(0, 10);
    if (config.lastAutoSentDate === todayStr) return;

    const dayIndex = Math.floor(Date.now() / 86_400_000) % BADING_TEMPLATES.length;
    const tpl = BADING_TEMPLATES[dayIndex];

    await broadcastToAllDevices(accessToken, projectId, {
      title: tpl.title,
      body: tpl.body,
      url: tpl.url,
      tag: `programas-daily-${todayStr}`,
      sentBy: 'cron-daily',
      source: 'cron',
    });

    await updatePushConfig(accessToken, { lastAutoSentDate: todayStr });
  } catch (err) {
    console.error('Scheduled push error:', err);
  }
}
