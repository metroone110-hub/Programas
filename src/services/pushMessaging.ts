import { getMessaging, getToken, onMessage, isSupported, MessagePayload } from 'firebase/messaging';
import app, { auth } from './firebase';
import { UserProfile } from '../types';
import { addNotification } from '../utils/notifications';

export const FCM_VAPID_PUBLIC_KEY =
  'BM8McC2JkA1OtEKvaP1nUCLnaP_V-8jW0b5ja3txx7BBCs5AxibFknODtxIRZD5tl9ieID0Nj7TQkxbmhPrOh5Q';

const STORAGE_TOKEN_KEY = 'programas_fcm_token';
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

let foregroundUnsubscribe: (() => void) | null = null;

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

  let savedToken = '';
  try {
    savedToken = localStorage.getItem(STORAGE_TOKEN_KEY) || '';
  } catch {
    savedToken = '';
  }

  return {
    supported: hasApis,
    isIOS,
    isAndroid,
    isStandalone: standalone,
    requiresIosInstall,
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
    hasSavedToken: Boolean(savedToken),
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

async function registerTokenWithServer(token: string, user?: UserProfile | null): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  try {
    const idToken = await auth.currentUser?.getIdToken?.();
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }
  } catch {
    // Guest registration still supported
  }

  const res = await fetch('/api/push/register', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      token,
      uid: user?.uid || auth.currentUser?.uid || '',
      matricule: user?.matricule || '',
      displayName: user?.displayName || '',
      platform: detectPlatform(),
      standalone: isStandalonePwa(),
    }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || 'Impossible d’enregistrer cet appareil pour les notifications.');
  }
}

export function attachForegroundMessageListener(
  onForegroundPush?: (title: string, body: string) => void
): void {
  if (foregroundUnsubscribe) return;

  void isSupported().then((ok) => {
    if (!ok) return;
    try {
      const messaging = getMessaging(app);
      foregroundUnsubscribe = onMessage(messaging, (payload: MessagePayload) => {
        const title = payload.notification?.title || payload.data?.title || 'Programas · Resto U CROU';
        const body =
          payload.notification?.body ||
          payload.data?.body ||
          'Commande ton ticket à 200 F sur Programas !';
        addNotification(title, body, 'info');
        if (onForegroundPush) {
          onForegroundPush(title, body);
        }
      });
    } catch (err) {
      console.warn('Foreground FCM listener note:', err);
    }
  });
}

export async function enableWebPushNotifications(
  user?: UserProfile | null,
  onForegroundPush?: (title: string, body: string) => void
): Promise<{ ok: boolean; token?: string; error?: string }> {
  try {
    const envStatus = getPushEnvironmentStatus();
    if (envStatus.requiresIosInstall) {
      return {
        ok: false,
        error:
          "Sur iPhone, ajoute d'abord Programas sur l'écran d'accueil (Partager → Sur l'écran d'accueil), puis active les alertes depuis l'icône.",
      };
    }

    const supported = await isSupported();
    if (!supported || !('Notification' in window) || !('serviceWorker' in navigator)) {
      return {
        ok: false,
        error: 'Les notifications push ne sont pas supportées sur ce navigateur.',
      };
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        ok: false,
        error:
          permission === 'denied'
            ? "Notifications bloquées dans les réglages du navigateur. Autorise-les dans les paramètres de l'app."
            : "Autorisation non accordée.",
      };
    }

    const registration = await getReadyServiceWorker();
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey: FCM_VAPID_PUBLIC_KEY,
      serviceWorkerRegistration: registration,
    });

    if (!token) {
      return {
        ok: false,
        error: 'Impossible de générer le jeton de notification pour cet appareil.',
      };
    }

    try {
      localStorage.setItem(STORAGE_TOKEN_KEY, token);
    } catch {
      // Ignore storage error
    }

    await registerTokenWithServer(token, user);
    try {
      localStorage.setItem(
        STORAGE_SYNCED_META_KEY,
        JSON.stringify({
          token,
          uid: user?.uid || auth.currentUser?.uid || '',
          matricule: user?.matricule || '',
          syncedAt: Date.now(),
        })
      );
    } catch {}
    attachForegroundMessageListener(onForegroundPush);

    return { ok: true, token };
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
  onForegroundPush?: (title: string, body: string) => void
): Promise<void> {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const supported = await isSupported();
    if (!supported || !('serviceWorker' in navigator)) return;

    const registration = await getReadyServiceWorker();
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey: FCM_VAPID_PUBLIC_KEY,
      serviceWorkerRegistration: registration,
    });

    if (token) {
      const uid = user?.uid || auth.currentUser?.uid || '';
      const matricule = user?.matricule || '';
      let shouldRegister = true;
      try {
        localStorage.setItem(STORAGE_TOKEN_KEY, token);
        const rawMeta = localStorage.getItem(STORAGE_SYNCED_META_KEY);
        if (rawMeta) {
          const meta = JSON.parse(rawMeta);
          if (
            meta?.token === token &&
            (meta?.uid || '') === uid &&
            (meta?.matricule || '') === matricule &&
            Date.now() - Number(meta?.syncedAt || 0) < TOKEN_RESYNC_TTL_MS
          ) {
            shouldRegister = false;
          }
        }
      } catch {
        // Ignore
      }

      if (shouldRegister) {
        await registerTokenWithServer(token, user);
        try {
          localStorage.setItem(
            STORAGE_SYNCED_META_KEY,
            JSON.stringify({ token, uid, matricule, syncedAt: Date.now() })
          );
        } catch {}
      }
    }
    attachForegroundMessageListener(onForegroundPush);
  } catch (err) {
    console.warn('Background push token sync note:', err);
  }
}

export async function disableWebPushNotifications(): Promise<void> {
  let token = '';
  try {
    token = localStorage.getItem(STORAGE_TOKEN_KEY) || '';
    localStorage.removeItem(STORAGE_TOKEN_KEY);
  } catch {
    token = '';
  }

  if (token) {
    await fetch('/api/push/unregister', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }).catch(() => {});
  }
}

export async function sendSelfTestPush(user?: UserProfile | null): Promise<{ ok: boolean; error?: string }> {
  try {
    let token = '';
    try {
      token = localStorage.getItem(STORAGE_TOKEN_KEY) || '';
    } catch {
      token = '';
    }

    if (!token) {
      const enabled = await enableWebPushNotifications(user);
      if (!enabled.ok || !enabled.token) {
        return { ok: false, error: enabled.error };
      }
      token = enabled.token;
    }

    const res = await fetch('/api/push/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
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
  try {
    const fbToken = await auth.currentUser?.getIdToken?.();
    if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;
  } catch {}
  if (!headers['X-Admin-Token'] && !headers['Authorization']) {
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
    if (cached && (res.status === 429 || data?.quotaExceeded)) {
      return {
        ...cached,
        quotaExceeded: true,
        stale: true,
        warning: data?.error || 'Quota quotidien Firestore atteint (429). Affichage des dernières valeurs connues.',
      };
    }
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
