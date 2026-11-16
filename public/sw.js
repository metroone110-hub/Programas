// Service Worker for Programas - CROU Resto U PWA + Web Push (FCM v1)
const CACHE_NAME = 'crou-resto-u-v5';
const CORE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(CORE_ASSETS).catch((err) => {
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

  // Skip non-GET requests, non-http, API endpoints, and Google Maps/Firebase Push requests
  if (
    req.method !== 'GET' ||
    !url.protocol.startsWith('http') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname.endsWith('.apk') ||
    url.hostname.endsWith('googleapis.com') ||
    url.hostname.endsWith('gstatic.com') ||
    url.hostname.endsWith('google.com')
  ) {
    return;
  }

  // Network-first strategy with cache fallback for HTML pages
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html') || caches.match('/'))
    );
    return;
  }

  // Cache-first only for immutable versioned assets, images, fonts, styles and scripts
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((networkRes) => {
        if (!networkRes || networkRes.status !== 200 || networkRes.type !== 'basic') {
          return networkRes;
        }
        const toCache = networkRes.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(req, toCache);
        });
        return networkRes;
      }).catch(() => {
        return cached;
      });
    })
  );
});

// Background Push Notification handler (Firebase Cloud Messaging HTTP v1 / Web Push)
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

  const options = {
    body,
    icon: notif.icon || '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    renotify: true,
    vibrate: [120, 60, 120],
    data: {
      url: targetUrl,
      tag
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.focus();
          if (targetUrl && targetUrl !== '/' && 'navigate' in client) {
            return client.navigate(targetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
