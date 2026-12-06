// Service Worker for Programas - CROU Resto U PWA + Web Push (FCM v1)
// v9: Purges stale caches, prevents MIME-poisoned SPA fallback caching, ensures instant standalone PWA boot
const CACHE_NAME = 'crou-resto-u-v27';
const NOTIF_DB_NAME = 'programas_notifications_db';
const NOTIF_STORE_NAME = 'state';
const SYNC_DB_NAME = 'programas_sync_queue_db';
const SYNC_STORE_NAME = 'queue';
const MAX_STORED_NOTIFS = 30;
const ICON_ASSETS = [
  '/manifest.json?v=3',
  '/icon.svg',
  '/pwa-192x192.png?v=3',
  '/pwa-512x512.png?v=3',
  '/pwa-maskable-512x512.png?v=3',
  '/apple-touch-icon.png?v=3'
];

function openNotifDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(NOTIF_DB_NAME, 1);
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

async function idbGet(key) {
  try {
    const db = await openNotifDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(NOTIF_STORE_NAME, 'readonly');
      const store = tx.objectStore(NOTIF_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

async function idbSet(key, value) {
  try {
    const db = await openNotifDb();
    await new Promise((resolve) => {
      const tx = db.transaction(NOTIF_STORE_NAME, 'readwrite');
      const store = tx.objectStore(NOTIF_STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {
    // Ignore IDB errors
  }
}

async function applySwAppBadge(count) {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const targets = [self.navigator, self.registration].filter(Boolean);

  for (const target of targets) {
    try {
      if (safeCount > 0) {
        if (typeof target.setAppBadge === 'function') {
          await target.setAppBadge(safeCount);
          return;
        }
      } else {
        if (typeof target.clearAppBadge === 'function') {
          await target.clearAppBadge();
          return;
        }
        if (typeof target.setAppBadge === 'function') {
          await target.setAppBadge(0);
          return;
        }
      }
    } catch {
      // Try next supported surface
    }
  }
}

async function recordIncomingPushNotification(entry) {
  try {
    const existingItems = (await idbGet('items')) || [];
    const list = Array.isArray(existingItems) ? existingItems : [];
    const alreadyExists = list.some((item) => item && item.id === entry.id);
    const updatedList = alreadyExists
      ? list
      : [entry, ...list].slice(0, MAX_STORED_NOTIFS);

    const prevUnread = Number(await idbGet('unread_count')) || 0;
    const nextUnread = alreadyExists ? Math.max(1, prevUnread) : prevUnread + 1;

    await Promise.all([
      idbSet('items', updatedList),
      idbSet('unread_count', nextUnread),
    ]);
    return nextUnread;
  } catch {
    return 1;
  }
}

async function clearStoredPushBadge() {
  try {
    const existingItems = (await idbGet('items')) || [];
    const list = Array.isArray(existingItems)
      ? existingItems.map((item) => ({ ...item, read: true }))
      : [];
    await Promise.all([
      idbSet('items', list),
      idbSet('unread_count', 0),
    ]);
  } catch {
    // Ignore IDB errors
  }
  await applySwAppBadge(0);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ICON_ASSETS).catch((err) => {
        console.warn('Pre-cache note:', err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Skip cross-origin, non-GET, APIs, WebSockets, downloads, and Google/Firebase domains
  if (url.origin !== self.location.origin) return;
  if (
    req.method !== 'GET' ||
    !url.protocol.startsWith('http') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname.endsWith('.apk') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  // Always Network-First for HTML navigations so the latest index.html + JS hash loads immediately
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          }
          return networkRes;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || Response.error()))
    );
    return;
  }

  // For hashed JS/CSS/WASM/images/icons: cache-first, NEVER cache HTML fallback responses!
  const isCodeAsset = url.pathname.startsWith('/assets/') || /\.(js|mjs|css|wasm)$/i.test(url.pathname);

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((networkRes) => {
        if (!networkRes || networkRes.status !== 200 || networkRes.type !== 'basic') {
          return networkRes;
        }
        const ct = (networkRes.headers.get('content-type') || '').toLowerCase();
        // Guard: never cache an HTML SPA fallback for a JS/CSS asset
        if (isCodeAsset && ct.includes('text/html')) {
          return networkRes;
        }
        const toCache = networkRes.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, toCache)).catch(() => {});
        return networkRes;
      }).catch(() => cached || Response.error());
    })
  );
});

// Background Push Notification handler (Web Push + App Badging API)
self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { notification: { body: event.data.text() } };
      } catch {
        payload = {};
      }
    }
  }

  const notif = payload.notification || {};
  const data = payload.data || {};
  const title = notif.title || data.title || 'Programas · Resto U CROU';
  const body =
    notif.body ||
    data.body ||
    'La marmite chauffe déjà ! Prends ton ticket à 200 F sur Programas 🔥';
  const targetUrl =
    (payload.fcmOptions && payload.fcmOptions.link) ||
    data.url ||
    '/';
  const tag = data.tag || 'programas-push';
  const timestampMs = Number(data.timestamp) || Date.now();
  const notifId =
    data.notifId ||
    `push_${timestampMs}_${Math.random().toString(36).slice(2, 7)}`;

  const formattedTime = new Date(timestampMs).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const options = {
    body,
    icon: notif.icon || '/pwa-192x192.png?v=3',
    badge: '/pwa-192x192.png?v=3',
    tag,
    renotify: true,
    vibrate: [120, 60, 120],
    data: {
      url: targetUrl,
      tag,
      notifId,
      timestamp: timestampMs,
    },
  };

  event.waitUntil(
    (async () => {
      const nextUnread = await recordIncomingPushNotification({
        id: notifId,
        title,
        message: body,
        type: 'info',
        url: targetUrl,
        timestampMs,
        timestamp: formattedTime,
        read: false,
      });

      await applySwAppBadge(nextUnread);
      await self.registration.showNotification(title, options);

      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientList) {
        client.postMessage({
          type: 'PROGRAMAS_PUSH_RECEIVED',
          id: notifId,
          title,
          body,
          url: targetUrl,
          timestamp: timestampMs,
          unreadCount: nextUnread,
        });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const targetUrl = notifData.url || '/';
  const notifId = notifData.notifId || '';

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          await client.focus();
          client.postMessage({
            type: 'PROGRAMAS_OPEN_NOTIFICATIONS',
            id: notifId,
            url: targetUrl,
          });
          return client;
        }
      }
      if (self.clients.openWindow) {
        const dest = new URL(targetUrl, self.location.origin);
        dest.searchParams.set('open_notifs', '1');
        return self.clients.openWindow(dest.toString());
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'PROGRAMAS_CLEAR_BADGE') {
    event.waitUntil(clearStoredPushBadge());
  } else if (msg.type === 'PROGRAMAS_SYNC_BADGE') {
    const nextCount = Math.max(0, Number(msg.count) || 0);
    event.waitUntil(
      Promise.all([
        idbSet('unread_count', nextCount),
        applySwAppBadge(nextCount),
      ])
    );
  }
});

// Background Sync Queue (IndexedDB shared between client & Service Worker)
function openSyncDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(SYNC_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SYNC_STORE_NAME)) {
        db.createObjectStore(SYNC_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB error'));
  });
}

async function readQueuedSyncJobs() {
  try {
    const db = await openSyncDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readonly');
      const store = tx.objectStore(SYNC_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function deleteQueuedSyncJob(id) {
  try {
    const db = await openSyncDb();
    await new Promise((resolve) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SYNC_STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {
    // Ignore IDB delete failures
  }
}

async function replayOfflineSyncQueueInSw() {
  const jobs = await readQueuedSyncJobs();
  if (!jobs.length) return;
  jobs.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));

  let syncedCount = 0;
  let hasRetryableFailure = false;

  for (const job of jobs) {
    if (!job || !job.id || !job.endpoint || !String(job.endpoint).startsWith('/api/')) {
      if (job?.id) await deleteQueuedSyncJob(job.id);
      continue;
    }

    try {
      const res = await fetch(job.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(job.payload || {}),
      });
      if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)) {
        await deleteQueuedSyncJob(job.id);
        if (res.ok) syncedCount += 1;
      } else {
        hasRetryableFailure = true;
      }
    } catch {
      hasRetryableFailure = true;
    }
  }

  if (syncedCount > 0) {
    const clientList = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of clientList) {
      client.postMessage({
        type: 'PROGRAMAS_SYNC_COMPLETED',
        syncedCount,
      });
    }
  }

  if (hasRetryableFailure) {
    throw new Error('Retryable offline sync error');
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'programas-bg-sync') {
    event.waitUntil(replayOfflineSyncQueueInSw());
  }
});

