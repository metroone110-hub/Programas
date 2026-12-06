/**
 * CROU Resto U Notifications Service
 * Manages in-app alerts, IndexedDB Service Worker push sync,
 * and native Home Screen icon badging (W3C App Badging API).
 */

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  type: 'info' | 'success' | 'warning';
  timestamp: string;
  timestampMs?: number;
  url?: string;
  read: boolean;
}

export const NOTIFICATIONS_UPDATED_EVENT = 'programas:notifications-updated';
const NOTIFS_STORAGE_KEY = 'crou_user_notifications';
const NOTIF_DB_NAME = 'programas_notifications_db';
const NOTIF_STORE_NAME = 'state';
const MAX_NOTIFS = 30;

function emitNotificationsUpdated(items?: AppNotification[]): void {
  if (typeof window === 'undefined') return;
  try {
    const list = items || getStoredNotifications();
    const unreadCount = list.filter((n) => !n.read).length;
    window.dispatchEvent(
      new CustomEvent(NOTIFICATIONS_UPDATED_EVENT, {
        detail: { items: list, unreadCount },
      })
    );
  } catch {
    // Ignore event dispatch failure
  }
}

export function subscribeToNotificationsChange(
  callback: (unreadCount: number, items: AppNotification[]) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<{ items?: AppNotification[]; unreadCount?: number }>).detail;
    const items = detail?.items || getStoredNotifications();
    const unread =
      typeof detail?.unreadCount === 'number'
        ? detail.unreadCount
        : items.filter((n) => !n.read).length;
    callback(unread, items);
  };
  window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, handler);
  return () => window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, handler);
}

function openNotifDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(NOTIF_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(NOTIF_STORE_NAME)) {
        db.createObjectStore(NOTIF_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB error'));
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openNotifDb();
    return await new Promise<T | undefined>((resolve) => {
      const tx = db.transaction(NOTIF_STORE_NAME, 'readonly');
      const store = tx.objectStore(NOTIF_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await openNotifDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(NOTIF_STORE_NAME, 'readwrite');
      const store = tx.objectStore(NOTIF_STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore IDB errors
  }
}

async function postBadgeToServiceWorker(count: number): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const safeCount = Math.max(0, Math.floor(count || 0));
  const message =
    safeCount > 0
      ? { type: 'PROGRAMAS_SYNC_BADGE', count: safeCount }
      : { type: 'PROGRAMAS_CLEAR_BADGE', count: 0 };

  try {
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage(message);
      return;
    }
    const reg = await navigator.serviceWorker.getRegistration('/');
    reg?.active?.postMessage(message);
  } catch {
    // Ignore SW messaging failures
  }
}

/**
 * Met à jour ou efface le badge numérique rouge sur l'icône Programas
 * (iOS 16.4+ PWA installée sur l'écran d'accueil, Android PWA, Desktop Chrome/Edge).
 */
export async function applyAppIconBadge(count: number): Promise<void> {
  if (typeof navigator === 'undefined') return;
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const nav = navigator as Navigator & {
    setAppBadge?: (contents?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };

  try {
    if (safeCount > 0) {
      if (typeof nav.setAppBadge === 'function') {
        await nav.setAppBadge(safeCount);
      }
    } else {
      if (typeof nav.clearAppBadge === 'function') {
        await nav.clearAppBadge();
      } else if (typeof nav.setAppBadge === 'function') {
        await nav.setAppBadge(0);
      }
    }
  } catch {
    // Ignore on browsers without App Badging support
  }

  void postBadgeToServiceWorker(safeCount);
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!('Notification' in window)) return false;
  try {
    const perm = await Notification.requestPermission();
    return perm === 'granted';
  } catch {
    return false;
  }
}

export function showSystemNotification(title: string, body: string): void {
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, {
        body,
        icon: '/pwa-192x192.png?v=3',
      });
    } catch {
      // Native notification may require ServiceWorkerRegistration on mobile
    }
  }
}

export function getStoredNotifications(): AppNotification[] {
  try {
    const raw = localStorage.getItem(NOTIFS_STORAGE_KEY);
    if (!raw) return getDefaultNotifications();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return getDefaultNotifications();
    return parsed.map((n: AppNotification) =>
      n?.id === 'notif-welcome' ? { ...n, read: true } : n
    );
  } catch {
    return getDefaultNotifications();
  }
}

function saveStoredNotifications(items: AppNotification[]): void {
  try {
    localStorage.setItem(NOTIFS_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_NOTIFS)));
  } catch {
    // Ignore storage quota
  }
}

export function getUnreadNotificationCount(): number {
  return getStoredNotifications().filter((n) => !n.read).length;
}

export interface AddNotificationOptions {
  id?: string;
  url?: string;
  timestampMs?: number;
  skipSystemNotification?: boolean;
  unreadCountOverride?: number;
}

export function addNotification(
  title: string,
  message: string,
  type: 'info' | 'success' | 'warning' = 'info',
  opts?: AddNotificationOptions
): AppNotification {
  const notifs = getStoredNotifications();
  const id = opts?.id || 'notif_' + Math.random().toString(36).substring(2, 9);

  const existing = notifs.find((n) => n.id === id);
  if (existing) {
    const unread =
      typeof opts?.unreadCountOverride === 'number'
        ? opts.unreadCountOverride
        : notifs.filter((n) => !n.read).length;
    void applyAppIconBadge(unread);
    emitNotificationsUpdated(notifs);
    return existing;
  }

  const ts = opts?.timestampMs || Date.now();
  const newNotif: AppNotification = {
    id,
    title,
    message,
    type,
    url: opts?.url,
    timestampMs: ts,
    timestamp: new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
    read: false,
  };

  const updated = [newNotif, ...notifs].slice(0, MAX_NOTIFS);
  saveStoredNotifications(updated);

  const nextUnread =
    typeof opts?.unreadCountOverride === 'number'
      ? Math.max(opts.unreadCountOverride, updated.filter((n) => !n.read).length)
      : updated.filter((n) => !n.read).length;

  void applyAppIconBadge(nextUnread);
  emitNotificationsUpdated(updated);

  if (!opts?.skipSystemNotification) {
    showSystemNotification(title, message);
  }
  return newNotif;
}

/**
 * Synchronise les notifications reçues en arrière-plan par le Service Worker (IndexedDB)
 * vers le store local lorsque l'étudiant ouvre Programas.
 */
export async function syncNotificationsFromWorker(): Promise<{
  items: AppNotification[];
  unreadCount: number;
}> {
  const localItems = getStoredNotifications();
  const workerItems = await idbGet<AppNotification[]>('items');
  const workerUnread = await idbGet<number>('unread_count');

  const localMap = new Map<string, AppNotification>();
  for (const item of localItems) {
    if (item && item.id) {
      localMap.set(item.id, item);
    }
  }

  const merged: AppNotification[] = [...localItems];
  if (Array.isArray(workerItems)) {
    for (const wItem of workerItems) {
      if (!wItem || !wItem.id) continue;
      if (!localMap.has(wItem.id)) {
        merged.push({
          ...wItem,
          read: Boolean(wItem.read),
        });
        localMap.set(wItem.id, wItem);
      }
    }
  }

  merged.sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  const sliced = merged.slice(0, MAX_NOTIFS);
  saveStoredNotifications(sliced);

  const computedUnread = sliced.filter((n) => !n.read).length;
  const effectiveUnread =
    typeof workerUnread === 'number' && workerUnread > computedUnread && Array.isArray(workerItems) && workerItems.length === 0
      ? workerUnread
      : computedUnread;

  await applyAppIconBadge(effectiveUnread);
  emitNotificationsUpdated(sliced);
  return { items: sliced, unreadCount: effectiveUnread };
}

export function markNotificationRead(id: string): void {
  const items = getStoredNotifications();
  let changed = false;
  const updated = items.map((item) => {
    if (item.id === id && !item.read) {
      changed = true;
      return { ...item, read: true };
    }
    return item;
  });

  if (changed) {
    saveStoredNotifications(updated);
    const unread = updated.filter((n) => !n.read).length;
    void idbSet('unread_count', unread);
    void applyAppIconBadge(unread);
    emitNotificationsUpdated(updated);
  }
}

export async function markAllNotificationsRead(): Promise<void> {
  const items = getStoredNotifications().map((item) => ({ ...item, read: true }));
  saveStoredNotifications(items);
  await Promise.all([
    idbSet('items', items),
    idbSet('unread_count', 0),
    applyAppIconBadge(0),
  ]);
  emitNotificationsUpdated(items);
}

export async function clearAllNotifications(): Promise<void> {
  saveStoredNotifications([]);
  await Promise.all([
    idbSet('items', []),
    idbSet('unread_count', 0),
    applyAppIconBadge(0),
  ]);
  emitNotificationsUpdated([]);
}

function getDefaultNotifications(): AppNotification[] {
  return [
    {
      id: 'notif-welcome',
      title: 'Bienvenue sur Programas',
      message: 'Vos alertes CROU, rappels tickets et offres Resto U apparaîtront ici.',
      type: 'info',
      timestamp: 'Aujourd’hui',
      read: true,
    },
  ];
}
