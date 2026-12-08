import { rateLimit } from './rateLimit.ts';
import { verifyAdminAuth, getFcmOAuthToken } from './ticketTransfer.ts';
import { emitLiveEvents } from './liveHub.ts';
import {
  vaultGetDoc,
  vaultListCollection,
  vaultPutDoc,
  vaultDeleteDoc,
} from './crouStore.ts';
import {
  sendWebPushNotification,
  WebPushSubscription,
  VapidConfig,
} from './webPushCrypto.ts';

const PUSH_STATS_CACHE_KEY = 'https://push-cache.internal/v1/stats';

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
    body: '200 F net, zéro souci de jeton ! Wave ou Mobile Money sur Programas et tu manges calé au Resto U 🍽️✨',
    url: '/',
  },
  {
    id: 'bading-radar-calme',
    label: 'Radar + Ticket',
    title: 'Check le Radar et gère ton ticket ! 📍',
    body: "Regarde la queue en direct au Resto U sur Programas, commande ton ticket depuis la classe et fonce manger sans stress 🏃‍♂️💨",
    url: '/#radar',
  },
];

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Sync-Token',
      'Cache-Control': 'no-cache, no-store',
    },
  });
}

function getVapidConfig(env: any): VapidConfig | null {
  const publicKey = String(env?.VAPID_PUBLIC_KEY || '').trim();
  const privateKeyJwk = String(env?.VAPID_PRIVATE_KEY_JWK || '').trim();
  const subject = String(env?.VAPID_SUBJECT || 'mailto:crouk_admin@upgc.ci').trim();
  if (!publicKey || !privateKeyJwk) {
    return null;
  }
  return { publicKey, privateKeyJwk, subject };
}

function parseSubscription(raw: any): WebPushSubscription | null {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const endpoint = typeof obj?.endpoint === 'string' ? obj.endpoint.trim() : '';
  const p256dh = typeof obj?.keys?.p256dh === 'string' ? obj.keys.p256dh.trim() : '';
  const auth = typeof obj?.keys?.auth === 'string' ? obj.keys.auth.trim() : '';
  if (!endpoint.startsWith('https://') || !p256dh || !auth) {
    return null;
  }
  return { endpoint, keys: { p256dh, auth } };
}

function parseFcmToken(raw: any): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim();
  if (clean.length < 24 || clean.length > 512) return null;
  return clean;
}

async function sha256DocId(prefix: string, key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 20; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${prefix}${hex}`;
}

interface StoredPushDevice {
  docId: string;
  provider: 'cloudflare_webpush' | 'fcm_v1';
  subscription?: WebPushSubscription;
  fcmToken?: string;
  platform: string;
  standalone: boolean;
  uid?: string;
  matricule?: string;
  updatedAt?: string;
}

async function listActivePushDevices(env: any): Promise<StoredPushDevice[]> {
  const rows = await vaultListCollection(env, '', 'fcm_tokens', 25000);
  const devices: StoredPushDevice[] = [];
  for (const row of rows) {
    const d = row.data || {};
    if (d.enabled === false) continue;
    const fcmToken = parseFcmToken(d.fcmToken);
    if (fcmToken) {
      devices.push({
        docId: row.docId,
        provider: 'fcm_v1',
        fcmToken,
        platform: String(d.platform || 'android'),
        standalone: true,
        uid: d.uid ? String(d.uid) : undefined,
        matricule: d.matricule ? String(d.matricule) : undefined,
        updatedAt: d.updatedAt ? String(d.updatedAt) : undefined,
      });
      continue;
    }
    const sub = parseSubscription(d.subscription);
    if (sub) {
      devices.push({
        docId: row.docId,
        provider: 'cloudflare_webpush',
        subscription: sub,
        platform: String(d.platform || 'desktop'),
        standalone: Boolean(d.standalone),
        uid: d.uid ? String(d.uid) : undefined,
        matricule: d.matricule ? String(d.matricule) : undefined,
        updatedAt: d.updatedAt ? String(d.updatedAt) : undefined,
      });
    }
  }
  return devices;
}

async function deleteDeviceDoc(env: any, docId: string): Promise<void> {
  if (!docId) return;
  await vaultDeleteDoc(env, 'fcm_tokens', docId).catch(() => {});
}

async function sendFcmV1Notification(
  fcmToken: string,
  msg: {
    notifId: string;
    timestamp: number;
    title: string;
    body: string;
    url: string;
    tag: string;
  },
  fcmAuth: { accessToken: string; projectId: string }
): Promise<{ ok: boolean; stale?: boolean; error?: string }> {
  try {
    const endpoint = `https://fcm.googleapis.com/v1/projects/${fcmAuth.projectId}/messages:send`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${fcmAuth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: fcmToken,
          notification: {
            title: msg.title,
            body: msg.body,
          },
          data: {
            notifId: msg.notifId,
            title: msg.title,
            body: msg.body,
            url: msg.url || '/',
            tag: msg.tag || 'programas-campaign',
            timestamp: String(msg.timestamp),
          },
          android: {
            priority: 'HIGH',
            notification: {
              channel_id: 'programas_crou_alerts',
              sound: 'default',
              color: '#EA580C',
              tag: msg.tag || 'programas-campaign',
            },
          },
        },
      }),
    });
    if (res.ok) {
      return { ok: true };
    }
    const errText = await res.text().catch(() => '');
    const stale =
      res.status === 404 ||
      errText.includes('UNREGISTERED') ||
      errText.includes('INVALID_ARGUMENT');
    return {
      ok: false,
      stale,
      error: `FCM HTTP ${res.status}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erreur FCM v1' };
  }
}

async function getPushConfig(env: any): Promise<Record<string, any>> {
  const doc = await vaultGetDoc(env, '', 'app_settings', 'push_config');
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
  await vaultPutDoc(
    env,
    'app_settings',
    'push_config',
    {
      ...fields,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
}

async function broadcastToAllDevices(
  env: any,
  msg: {
    title: string;
    body: string;
    url?: string;
    tag?: string;
    sentBy?: string;
    source?: 'manual' | 'cron';
  }
): Promise<{
  totalDevices: number;
  sentCount: number;
  failedCount: number;
  cleanedCount: number;
  fcmSentCount: number;
}> {
  const vapid = getVapidConfig(env);
  const fcmAuth = await getFcmOAuthToken(env);
  const devices = await listActivePushDevices(env);
  let sentCount = 0;
  let fcmSentCount = 0;
  let failedCount = 0;
  let cleanedCount = 0;

  const dispatchTs = Date.now();
  const notifId = `push_${dispatchTs}_${Math.random().toString(36).slice(2, 7)}`;

  const payload = {
    notification: {
      title: msg.title,
      body: msg.body,
      icon: '/pwa-192x192.png?v=3',
    },
    data: {
      notifId,
      timestamp: dispatchTs,
      title: msg.title,
      body: msg.body,
      url: msg.url || '/',
      tag: msg.tag || 'programas-campaign',
    },
  };

  const BATCH_SIZE = 20;
  for (let i = 0; i < devices.length; i += BATCH_SIZE) {
    const batch = devices.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (dev) => {
        if (dev.provider === 'fcm_v1' && dev.fcmToken) {
          if (!fcmAuth) {
            return { dev, res: { ok: false, error: 'FCM SA absent' } as { ok: boolean; stale?: boolean; error?: string } };
          }
          const res = await sendFcmV1Notification(
            dev.fcmToken,
            {
              notifId,
              timestamp: dispatchTs,
              title: msg.title,
              body: msg.body,
              url: msg.url || '/',
              tag: msg.tag || 'programas-campaign',
            },
            fcmAuth
          );
          return { dev, res };
        }
        if (dev.subscription && vapid) {
          const res = await sendWebPushNotification(dev.subscription, payload, vapid);
          return { dev, res };
        }
        return { dev, res: { ok: false, error: 'Canal indisponible' } as { ok: boolean; stale?: boolean; error?: string } };
      })
    );

    for (const { dev, res } of results) {
      if (res.ok) {
        sentCount++;
        if (dev.provider === 'fcm_v1') fcmSentCount++;
      } else {
        failedCount++;
        if (res.stale) {
          await deleteDeviceDoc(env, dev.docId);
          cleanedCount++;
        }
      }
    }
  }

  const nowIso = new Date().toISOString();
  const campaignId = `camp_${dispatchTs}`;
  await vaultPutDoc(env, 'push_campaigns', campaignId, {
    id: campaignId,
    notifId,
    title: msg.title,
    body: msg.body,
    url: msg.url || '/',
    source: msg.source || 'manual',
    sentBy: msg.sentBy || 'admin',
    totalDevices: devices.length,
    sentCount,
    fcmSentCount,
    failedCount,
    cleanedCount,
    timestampMs: dispatchTs,
    createdAt: nowIso,
  }).catch(() => {});

  await emitLiveEvents(env, [
    {
      scope: 'public',
      event: 'push:new',
      payload: {
        id: campaignId,
        notifId,
        title: msg.title,
        body: msg.body,
        url: msg.url || '/',
        source: msg.source || 'manual',
        timestampMs: dispatchTs,
        createdAt: nowIso,
      },
    },
  ]).catch(() => {});

  await updatePushConfig(env, {
    lastBroadcastAt: nowIso,
    lastBroadcastTitle: msg.title,
    lastBroadcastBody: msg.body,
    lastSentCount: sentCount,
    lastFailedCount: failedCount,
  }).catch(() => {});

  return {
    totalDevices: devices.length,
    sentCount,
    failedCount,
    cleanedCount,
    fcmSentCount,
  };
}

export async function handlePushRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/push')) return null;

  if (request.method === 'OPTIONS') {
    return jsonResponse(null, 204);
  }

  try {
    // 0. Public VAPID key endpoint for browser PushManager.subscribe()
    if (url.pathname === '/api/push/vapid-public-key' && request.method === 'GET') {
      const publicKey = String(env?.VAPID_PUBLIC_KEY || '').trim();
      if (!publicKey) {
        return jsonResponse({ success: false, error: 'Clé VAPID non configurée sur Cloudflare.' }, 503);
      }
      return jsonResponse({ success: true, publicKey }, 200);
    }

    // 0b. Public/Student Notification Inbox (latest admin broadcasts & CROU campaigns)
    if (url.pathname === '/api/push/inbox' && request.method === 'GET') {
      const rows = await vaultListCollection(env, '', 'push_campaigns', 80);
      const list = rows
        .map((r) => {
          const d = r.data || {};
          const title = String(d.title || '').trim();
          const body = String(d.body || '').trim();
          if (!title || !body) return null;
          const createdAt = String(d.createdAt || '');
          const parsedMs = createdAt ? Date.parse(createdAt) : 0;
          const tsMs =
            typeof d.timestampMs === 'number' && d.timestampMs > 0
              ? d.timestampMs
              : Number.isFinite(parsedMs) && parsedMs > 0
                ? parsedMs
                : 0;
          return {
            id: String(d.notifId || d.id || r.docId),
            campaignId: String(d.id || r.docId),
            title,
            body,
            url: String(d.url || '/'),
            source: String(d.source || 'manual'),
            createdAt,
            timestampMs: tsMs,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0))
        .slice(0, 30);
      return jsonResponse({ success: true, notifications: list }, 200);
    }

    // 1. Register or refresh a Web Push subscription OR Native Android/iOS FCM V1 token
    if (url.pathname === '/api/push/register' && request.method === 'POST') {
      const blocked = await rateLimit(env, request, 'pushRegister');
      if (blocked) return blocked;

      const body: any = await request.json().catch(() => null);
      const nowIso = new Date().toISOString();
      const uid = typeof body?.uid === 'string' ? body.uid.slice(0, 128) : '';
      const matricule = typeof body?.matricule === 'string' ? body.matricule.slice(0, 64) : '';
      const displayName = typeof body?.displayName === 'string' ? body.displayName.slice(0, 120) : '';

      const fcmToken = parseFcmToken(body?.fcmToken || (typeof body?.token === 'string' ? body.token : null));
      if (fcmToken) {
        const docId = await sha256DocId('fcm_', fcmToken);
        const platform = body?.platform === 'ios' ? 'ios' : 'android';
        await vaultPutDoc(env, 'fcm_tokens', docId, {
          fcmToken,
          uid,
          matricule,
          displayName,
          platform,
          standalone: true,
          enabled: true,
          provider: 'fcm_v1',
          updatedAt: nowIso,
        });
        try {
          await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
        } catch {}
        return jsonResponse({ success: true, docId, provider: 'fcm_v1' });
      }

      const subscription = parseSubscription(body?.subscription || body?.token);
      if (!subscription) {
        return jsonResponse({ success: false, error: 'Abonnement Web Push ou jeton FCM invalide.' }, 400);
      }

      const docId = await sha256DocId('wp_', subscription.endpoint);
      const platform = ['ios', 'android', 'desktop'].includes(String(body?.platform))
        ? String(body.platform)
        : 'desktop';
      const standalone = Boolean(body?.standalone);

      await vaultPutDoc(env, 'fcm_tokens', docId, {
        endpoint: subscription.endpoint,
        subscription,
        uid,
        matricule,
        displayName,
        platform,
        standalone,
        enabled: true,
        provider: 'cloudflare_webpush',
        updatedAt: nowIso,
      });

      try {
        await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
      } catch {}

      return jsonResponse({ success: true, docId, provider: 'cloudflare_webpush' });
    }

    // 2. Unregister / disable a Web Push subscription or FCM token
    if (url.pathname === '/api/push/unregister' && request.method === 'POST') {
      const body: any = await request.json().catch(() => null);
      const fcmToken = parseFcmToken(body?.fcmToken);
      if (fcmToken) {
        const docId = await sha256DocId('fcm_', fcmToken);
        await deleteDeviceDoc(env, docId);
        try {
          await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
        } catch {}
        return jsonResponse({ success: true });
      }

      const subscription = parseSubscription(body?.subscription || body?.token);
      const endpoint =
        subscription?.endpoint ||
        (typeof body?.endpoint === 'string' ? body.endpoint.trim() : '');

      if (!endpoint) return jsonResponse({ success: true });

      const docId = await sha256DocId('wp_', endpoint);
      await deleteDeviceDoc(env, docId);
      try {
        await (caches as any).default?.delete(PUSH_STATS_CACHE_KEY);
      } catch {}

      return jsonResponse({ success: true });
    }

    // 3. Send a real self-test Push (FCM V1 or Web Push) to the caller's own device
    if (url.pathname === '/api/push/test' && request.method === 'POST') {
      const blocked = await rateLimit(env, request, 'pushTest');
      if (blocked) return blocked;

      const body: any = await request.json().catch(() => null);
      const testTs = Date.now();
      const fcmToken = parseFcmToken(body?.fcmToken);
      if (fcmToken) {
        const fcmAuth = await getFcmOAuthToken(env);
        if (!fcmAuth) {
          return jsonResponse({ success: false, error: 'FCM HTTP v1 non initialisé sur le serveur.' }, 503);
        }
        const res = await sendFcmV1Notification(
          fcmToken,
          {
            notifId: `test_${testTs}`,
            timestamp: testTs,
            title: 'Programas activé ! C’est carré 🔥',
            body: "Tu recevras maintenant les alertes du CROU même quand l'appli est fermée. Yako le rang ! 😎🍛",
            url: '/',
            tag: 'programas-test',
          },
          fcmAuth
        );
        if (!res.ok) {
          if (res.stale) {
            const docId = await sha256DocId('fcm_', fcmToken);
            await deleteDeviceDoc(env, docId);
          }
          return jsonResponse({ success: false, error: res.error || 'Échec test FCM v1.' }, 400);
        }
        return jsonResponse({ success: true, provider: 'fcm_v1' });
      }

      const subscription = parseSubscription(body?.subscription || body?.token);
      if (!subscription) {
        return jsonResponse({ success: false, error: 'Abonnement Push manquant pour le test.' }, 400);
      }

      const vapid = getVapidConfig(env);
      if (!vapid) {
        return jsonResponse({ success: false, error: 'Clés VAPID non configurées.' }, 503);
      }

      const sendRes = await sendWebPushNotification(
        subscription,
        {
          notification: {
            title: 'Programas activé ! C’est carré 🔥',
            body: "Tu recevras maintenant les alertes du CROU même quand l'appli est fermée. Yako le rang ! 😎🍛",
            icon: '/pwa-192x192.png?v=3',
          },
          data: {
            notifId: `test_${testTs}`,
            timestamp: testTs,
            title: 'Programas activé ! C’est carré 🔥',
            body: "Tu recevras maintenant les alertes du CROU même quand l'appli est fermée. Yako le rang ! 😎🍛",
            url: '/',
            tag: 'programas-test',
          },
        },
        vapid
      );

      if (!sendRes.ok) {
        if (sendRes.stale) {
          const docId = await sha256DocId('wp_', subscription.endpoint);
          await deleteDeviceDoc(env, docId);
        }
        return jsonResponse({ success: false, error: sendRes.error || 'Échec envoi test Web Push.' }, 400);
      }

      return jsonResponse({ success: true, provider: 'cloudflare_webpush' });
    }

    // 4. Admin Stats & Templates (Cloudflare SQLite + Edge cache 120s)
    if (url.pathname === '/api/push/stats' && request.method === 'GET') {
      const adminCheck = await verifyAdminAuth(request, env, '');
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
        listActivePushDevices(env),
        getPushConfig(env),
      ]);

      const iosCount = devices.filter((d) => d.platform === 'ios').length;
      const androidCount = devices.filter((d) => d.platform === 'android').length;
      const fcmAndroidCount = devices.filter((d) => d.provider === 'fcm_v1').length;
      const desktopCount = devices.filter((d) => d.platform === 'desktop').length;

      const payload = {
        success: true,
        provider: 'fcm_v1_and_webpush',
        activeDevices: devices.length,
        iosCount,
        androidCount,
        fcmAndroidCount,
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
      const adminCheck = await verifyAdminAuth(request, env, '');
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

    // 6. Admin Broadcast Push Campaign (FCM HTTP V1 + Cloudflare Web Push VAPID + Inbox Feed)
    if (url.pathname === '/api/push/broadcast' && request.method === 'POST') {
      const blocked = await rateLimit(env, request, 'pushBroadcast');
      if (blocked) return blocked;

      const adminCheck = await verifyAdminAuth(request, env, '');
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

      const stats = await broadcastToAllDevices(env, {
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

export async function handleScheduledPush(env: any): Promise<void> {
  try {
    const config = await getPushConfig(env);
    if (config.autoDailyEnabled === false) return;

    const todayStr = new Date().toISOString().slice(0, 10);
    if (config.lastAutoSentDate === todayStr) return;

    const dayIndex = Math.floor(Date.now() / 86_400_000) % BADING_TEMPLATES.length;
    const tpl = BADING_TEMPLATES[dayIndex];

    await broadcastToAllDevices(env, {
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
