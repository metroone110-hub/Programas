import { UserProfile } from '../types';
import { addNotification } from '../utils/notifications';

// Clé publique VAPID Cloudflare Web Push (RFC 8292)
export const CLOUDFLARE_VAPID_PUBLIC_KEY =
  'BPqLhvFVkQ8ePeB8K8BmTm7amquv9a6jvfuyyrNPJUozU_mRZDzVEI_0W0t3g02Q5xeUJRT-ExCD6_Rnq6ajpgo';
export const FCM_VAPID_PUBLIC_KEY = CLOUDFLARE_VAPID_PUBLIC_KEY;

const STORAGE_TOKEN_KEY = 'programas_webpush_sub';
const STORAGE_SYNCED_META_KEY = 'programas_push_synced_meta';
const STORAGE_ADMIN_STATS_KEY = 'programas_push_admin_stats_cache';
const STORAGE_DISMISS_KEY = 'programas_push_banner_dismissed';
const TOKEN_RESYNC_TTL_MS = 12 * 60 * 60 * 1000; // 12 heures

export interface PushEnvironmentStatus {
  supported: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isStandalone: boolean;
  requiresIosInstall: boolean;
  permission: NotificationPermission | 'unsupported';
  hasSavedToken: boolean;
}

export interface BadingTemplate {
  id: string;
  label: string;
  title: string;
  body: string;
  url: string;
}

export interface PushAdminStats {
  activeDevices: number | null;
  iosCount: number | null;
  androidCount: number | null;
  desktopCount: number | null;
  autoDailyEnabled: boolean;
  lastBroadcastAt?: string;
  lastBroadcastTitle?: string;
  lastBroadcastBody?: string;
  lastSentCount?: number;
  lastFailedCount?: number;
  quotaExceeded?: boolean;
  stale?: boolean;
  warning?: string;
  templates: BadingTemplate[];
}

interface SerializedWebPushSub {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

let swMessageListenerAttached = false;
let activeForegroundCallback: ((title: string, body: string) => void) | undefined;
let activeOpenInboxCallback: ((url?: string) => void) | undefined;

function detectPlatform(): 'ios' | 'android' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  return 'desktop';
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    (window.navigator as any)?.standalone === true
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function serializeSubscription(sub: PushSubscription): SerializedWebPushSub | null {
  const json = sub.toJSON?.();
  const endpoint = (json?.endpoint || sub.endpoint || '').trim();
  const p256dh = json?.keys?.p256dh || arrayBufferToBase64Url(sub.getKey?.('p256dh') || null);
  const auth = json?.keys?.auth || arrayBufferToBase64Url(sub.getKey?.('auth') || null);
  if (!endpoint || !p256dh || !auth) return null;
  return { endpoint, keys: { p256dh, auth } };
}

function getSavedSubscription(): SerializedWebPushSub | null {
  try {
    const raw = localStorage.getItem(STORAGE_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.endpoint && parsed?.keys?.p256dh && parsed?.keys?.auth) {
      return parsed as SerializedWebPushSub;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchVapidPublicKey(): Promise<string> {
  try {
    const res = await fetch('/api/push/vapid-public-key', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.success && typeof data.publicKey === 'string' && data.publicKey.length > 40) {
        return data.publicKey.trim();
      }
    }
  } catch {}
  return CLOUDFLARE_VAPID_PUBLIC_KEY;
}

export function getPushEnvironmentStatus(): PushEnvironmentStatus {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      isIOS: false,
      isAndroid: false,
      isStandalone: false,
      requiresIosInstall: false,
      permission: 'unsupported',
      hasSavedToken: false,
    };
  }

  const platform = detectPlatform();
  const isIOS = platform === 'ios';
  const isAndroid = platform === 'android';
  const standalone = isStandalonePwa();
  const hasApis =
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;
  const requiresIosInstall = isIOS && !standalone && !hasApis;

  const savedSub = getSavedSubscription();

  return {
    supported: hasApis,
    isIOS,
    isAndroid,
    isStandalone: standalone,
    requiresIosInstall,
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
    hasSavedToken: Boolean(savedSub),
  };
}

export function isPushBannerDismissed(): boolean {
  try {
    return localStorage.getItem(STORAGE_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissPushBanner(): void {
  try {
    localStorage.setItem(STORAGE_DISMISS_KEY, '1');
  } catch {
    // Ignore storage error
  }
}

async function getReadyServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) {
    await existing.update().catch(() => {});
    return navigator.serviceWorker.ready;
  }
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

async function subscribeBrowserPush(registration: ServiceWorkerRegistration): Promise<SerializedWebPushSub> {
  const vapidPublicKey = await fetchVapidPublicKey();
  const expectedKeyBytes = urlBase64ToUint8Array(vapidPublicKey);

  let existingSub = await registration.pushManager.getSubscription();
  if (existingSub) {
    // Vérifier si l'abonnement existant utilise déjà notre clé VAPID Cloudflare
    const currentAppKey = existingSub.options?.applicationServerKey
      ? arrayBufferToBase64Url(existingSub.options.applicationServerKey)
      : '';
    if (currentAppKey && currentAppKey !== vapidPublicKey) {
      await existingSub.unsubscribe().catch(() => {});
      existingSub = null;
    }
  }

  const sub =
    existingSub ||
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: expectedKeyBytes.buffer as ArrayBuffer,
    }));

  const serialized = serializeSubscription(sub);
  if (!serialized) {
    throw new Error("Impossible d'extraire les clés d'abonnement Web Push du navigateur.");
  }
  return serialized;
}

async function registerSubscriptionWithServer(
  subscription: SerializedWebPushSub,
  user?: UserProfile | null
): Promise<void> {
  const res = await fetch('/api/push/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription,
      uid: user?.uid || '',
      matricule: user?.matricule || '',
      displayName: user?.displayName || '',
      platform: detectPlatform(),
      standalone: isStandalonePwa(),
    }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || "Impossible d'enregistrer cet appareil sur Cloudflare.");
  }
}

export function attachForegroundMessageListener(
  onMessageReceived?: (title: string, body: string) => void,
  onOpenNotifications?: (url?: string) => void
): void {
  activeForegroundCallback = onMessageReceived;
  if (onOpenNotifications) {
    activeOpenInboxCallback = onOpenNotifications;
  }
  if (swMessageListenerAttached || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  swMessageListenerAttached = true;
  navigator.serviceWorker.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg?.type === 'PROGRAMAS_PUSH_RECEIVED') {
      const title = String(msg.title || 'Programas · Resto U CROU');
      const body = String(msg.body || '');
      if (body) {
        addNotification(title, body, 'info', {
          id: typeof msg.id === 'string' ? msg.id : undefined,
          url: typeof msg.url === 'string' ? msg.url : undefined,
          timestampMs: typeof msg.timestamp === 'number' ? msg.timestamp : undefined,
          skipSystemNotification: true,
          unreadCountOverride: typeof msg.unreadCount === 'number' ? msg.unreadCount : undefined,
        });
      }
      if (activeForegroundCallback) {
        activeForegroundCallback(title, body);
      }
    } else if (msg?.type === 'PROGRAMAS_OPEN_NOTIFICATIONS') {
      activeOpenInboxCallback?.(typeof msg.url === 'string' ? msg.url : undefined);
    }
  });
}

export async function enableWebPushNotifications(
  user?: UserProfile | null,
  onForegroundPush?: (title: string, body: string) => void,
  onOpenNotifications?: (url?: string) => void
): Promise<{ ok: boolean; token?: string; error?: string; requiresIosInstall?: boolean }> {
  try {
    const env = getPushEnvironmentStatus();
    if (env.requiresIosInstall) {
      return {
        ok: false,
        requiresIosInstall: true,
        error: "Sur iPhone, ajoutez d'abord Programas sur l'écran d'accueil (Partager → Sur l'écran d'accueil) puis ouvrez l'app pour activer les notifications.",
      };
    }

    if (!env.supported) {
      return {
        ok: false,
        error: "Ce navigateur ne prend pas encore en charge les notifications Web Push.",
      };
    }

    let permission = Notification.permission;
    if (permission !== 'granted') {
      permission = await Notification.requestPermission();
    }

    if (permission !== 'granted') {
      return {
        ok: false,
        error: "Autorisation refusée. Activez les notifications pour Programas dans les réglages du navigateur.",
      };
    }

    const registration = await getReadyServiceWorker();
    const subscription = await subscribeBrowserPush(registration);

    try {
      localStorage.setItem(STORAGE_TOKEN_KEY, JSON.stringify(subscription));
    } catch {}

    await registerSubscriptionWithServer(subscription, user);
    try {
      localStorage.setItem(
        STORAGE_SYNCED_META_KEY,
        JSON.stringify({
          endpoint: subscription.endpoint,
          uid: user?.uid || '',
          matricule: user?.matricule || '',
          syncedAt: Date.now(),
        })
      );
    } catch {}

    attachForegroundMessageListener(onForegroundPush, onOpenNotifications);
    return { ok: true, token: subscription.endpoint };
  } catch (err: any) {
    console.error('enableWebPushNotifications error:', err);
    return {
      ok: false,
      error: err?.message || "Erreur lors de l'activation des notifications.",
    };
  }
}

export async function syncSavedPushTokenOnBoot(
  user?: UserProfile | null,
  onForegroundPush?: (title: string, body: string) => void,
  onOpenNotifications?: (url?: string) => void
): Promise<void> {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;

    const registration = await getReadyServiceWorker();
    const subscription = await subscribeBrowserPush(registration);

    const uid = user?.uid || '';
    const matricule = user?.matricule || '';
    let shouldRegister = true;

    try {
      localStorage.setItem(STORAGE_TOKEN_KEY, JSON.stringify(subscription));
      const rawMeta = localStorage.getItem(STORAGE_SYNCED_META_KEY);
      if (rawMeta) {
        const meta = JSON.parse(rawMeta);
        if (
          meta?.endpoint === subscription.endpoint &&
          (meta?.uid || '') === uid &&
          (meta?.matricule || '') === matricule &&
          Date.now() - Number(meta?.syncedAt || 0) < TOKEN_RESYNC_TTL_MS
        ) {
          shouldRegister = false;
        }
      }
    } catch {}

    if (shouldRegister) {
      await registerSubscriptionWithServer(subscription, user);
      try {
        localStorage.setItem(
          STORAGE_SYNCED_META_KEY,
          JSON.stringify({
            endpoint: subscription.endpoint,
            uid,
            matricule,
            syncedAt: Date.now(),
          })
        );
      } catch {}
    }

    attachForegroundMessageListener(onForegroundPush, onOpenNotifications);
  } catch (err) {
    console.warn('Background push sync note:', err);
  }
}

export async function disableWebPushNotifications(): Promise<void> {
  const savedSub = getSavedSubscription();
  try {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    localStorage.removeItem(STORAGE_SYNCED_META_KEY);
  } catch {}

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const currentSub = await reg?.pushManager?.getSubscription();
      if (currentSub) {
        await currentSub.unsubscribe().catch(() => {});
      }
    }
  } catch {}

  if (savedSub?.endpoint) {
    await fetch('/api/push/unregister', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: savedSub, endpoint: savedSub.endpoint }),
    }).catch(() => {});
  }
}

export async function sendSelfTestPush(user?: UserProfile | null): Promise<{ ok: boolean; error?: string }> {
  try {
    let sub = getSavedSubscription();
    if (!sub) {
      const enabled = await enableWebPushNotifications(user);
      if (!enabled.ok) {
        return { ok: false, error: enabled.error };
      }
      sub = getSavedSubscription();
    }
    if (!sub) {
      return { ok: false, error: "Aucun abonnement Web Push actif sur cet appareil." };
    }

    const res = await fetch('/api/push/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return { ok: false, error: data.error || 'Échec du test de notification.' };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erreur réseau lors du test.' };
  }
}

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  try {
    const adminToken = localStorage.getItem('crou_admin_token');
    if (adminToken) headers['X-Admin-Token'] = adminToken;
  } catch {}
  if (!headers['X-Admin-Token']) {
    throw new Error('Connectez-vous en tant qu’administrateur CROU pour gérer les notifications.');
  }
  return headers;
}

export function getCachedPushAdminStats(): PushAdminStats | null {
  try {
    const raw = localStorage.getItem(STORAGE_ADMIN_STATS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PushAdminStats;
  } catch {
    return null;
  }
}

export async function getPushAdminStats(force = false): Promise<PushAdminStats> {
  const authHeaders = await getAdminAuthHeaders();
  const cached = getCachedPushAdminStats();
  const url = force ? '/api/push/stats?force=1' : '/api/push/stats';
  const res = await fetch(url, {
    headers: authHeaders,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Impossible de charger les statistiques Push.');
  }

  const merged: PushAdminStats = {
    ...data,
    activeDevices:
      typeof data.activeDevices === 'number'
        ? data.activeDevices
        : cached?.activeDevices ?? null,
    iosCount: typeof data.iosCount === 'number' ? data.iosCount : cached?.iosCount ?? null,
    androidCount:
      typeof data.androidCount === 'number' ? data.androidCount : cached?.androidCount ?? null,
    desktopCount:
      typeof data.desktopCount === 'number' ? data.desktopCount : cached?.desktopCount ?? null,
  };

  if (!data.stale && typeof data.activeDevices === 'number') {
    try {
      localStorage.setItem(STORAGE_ADMIN_STATS_KEY, JSON.stringify(merged));
    } catch {}
  }

  return merged;
}

export async function updatePushAutoDailyConfig(autoDailyEnabled: boolean): Promise<void> {
  const authHeaders = await getAdminAuthHeaders();
  const res = await fetch('/api/push/config', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify({ autoDailyEnabled }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Erreur mise à jour programmation.');
  }
}

export async function broadcastPushNotification(payload: {
  title: string;
  body: string;
  url?: string;
}): Promise<{ totalDevices: number; sentCount: number; failedCount: number; cleanedCount: number }> {
  const authHeaders = await getAdminAuthHeaders();
  const res = await fetch('/api/push/broadcast', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Échec de l'envoi groupé.");
  }
  return data;
}
