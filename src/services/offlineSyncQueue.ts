import { getFirebaseIdToken } from './firebaseAuthClient';

export type OfflineSyncJobType = 'dish_rating' | 'profile_update';

export interface OfflineSyncJob {
  id: string;
  type: OfflineSyncJobType;
  endpoint: '/api/dishes/rate' | '/api/student/update-profile';
  payload: Record<string, unknown>;
  createdAt: number;
  label: string;
}

const SYNC_DB_NAME = 'programas_sync_queue_db';
const SYNC_STORE_NAME = 'queue';
const BG_SYNC_TAG = 'programas-bg-sync';
export const OFFLINE_SYNC_UPDATED_EVENT = 'programas:sync-queue-updated';

let flushingPromise: Promise<{ syncedCount: number; remainingCount: number }> | null = null;

function openSyncDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(SYNC_DB_NAME, 1);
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

async function emitSyncQueueChange(count?: number): Promise<void> {
  if (typeof window === 'undefined') return;
  const resolvedCount = typeof count === 'number' ? count : await getPendingSyncCount();
  try {
    window.dispatchEvent(
      new CustomEvent(OFFLINE_SYNC_UPDATED_EVENT, {
        detail: { count: resolvedCount },
      })
    );
  } catch {
    // Ignore CustomEvent failures
  }
}

export async function listOfflineSyncJobs(): Promise<OfflineSyncJob[]> {
  try {
    const db = await openSyncDb();
    const list = await new Promise<OfflineSyncJob[]>((resolve) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readonly');
      const store = tx.objectStore(SYNC_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    });
    return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  } catch {
    return [];
  }
}

export async function getPendingSyncCount(): Promise<number> {
  const list = await listOfflineSyncJobs();
  return list.length;
}

async function putSyncJob(job: OfflineSyncJob): Promise<void> {
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SYNC_STORE_NAME);
      store.put(job);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore IDB put failure
  }
}

async function deleteSyncJob(id: string): Promise<void> {
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(SYNC_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SYNC_STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore IDB delete failure
  }
}

async function registerNativeBackgroundSync(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    if (reg?.sync && typeof reg.sync.register === 'function') {
      await reg.sync.register(BG_SYNC_TAG);
    }
  } catch {
    // Background Sync API not supported (iOS Safari); fallback online listener handles flush
  }
}

export async function enqueueOfflineAction(params: {
  id?: string;
  type: OfflineSyncJobType;
  endpoint: '/api/dishes/rate' | '/api/student/update-profile';
  payload: Record<string, unknown>;
  label: string;
}): Promise<number> {
  const job: OfflineSyncJob = {
    id: params.id || `${params.type}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type: params.type,
    endpoint: params.endpoint,
    payload: params.payload,
    createdAt: Date.now(),
    label: params.label,
  };
  await putSyncJob(job);
  const nextCount = await getPendingSyncCount();
  await emitSyncQueueChange(nextCount);
  void registerNativeBackgroundSync();
  return nextCount;
}

export async function flushOfflineSyncQueue(): Promise<{
  syncedCount: number;
  remainingCount: number;
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, remainingCount: await getPendingSyncCount() };
  }
  if (flushingPromise) return flushingPromise;

  flushingPromise = (async () => {
    const jobs = await listOfflineSyncJobs();
    if (jobs.length === 0) {
      return { syncedCount: 0, remainingCount: 0 };
    }

    const fbToken = await getFirebaseIdToken().catch(() => null);
    let syncedCount = 0;

    for (const job of jobs) {
      if (!job.endpoint.startsWith('/api/')) {
        await deleteSyncJob(job.id);
        continue;
      }

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (fbToken) {
          headers['Authorization'] = `Bearer ${fbToken}`;
        }

        const res = await fetch(job.endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(job.payload || {}),
        });

        if (res.ok) {
          await deleteSyncJob(job.id);
          syncedCount += 1;
        } else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          // Permanent validation/auth rejection — discard cleanly to avoid dead-letter loop
          await deleteSyncJob(job.id);
        } else {
          // Server busy/5xx — stop and keep remaining jobs for retry
          break;
        }
      } catch {
        // Offline again — stop and preserve order
        break;
      }
    }

    const remainingCount = await getPendingSyncCount();
    await emitSyncQueueChange(remainingCount);
    return { syncedCount, remainingCount };
  })().finally(() => {
    flushingPromise = null;
  });

  return flushingPromise;
}

export function subscribeOfflineSyncQueue(
  onUpdate: (info: { pendingCount: number; justSyncedCount?: number }) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const refreshCount = () => {
    void getPendingSyncCount().then((pendingCount) => {
      onUpdate({ pendingCount });
    });
  };

  const handleQueueEvent = (e: Event) => {
    const count = (e as CustomEvent<{ count?: number }>).detail?.count;
    if (typeof count === 'number') {
      onUpdate({ pendingCount: count });
    } else {
      refreshCount();
    }
  };

  const runFlush = () => {
    void flushOfflineSyncQueue().then((res) => {
      onUpdate({
        pendingCount: res.remainingCount,
        ...(res.syncedCount > 0 ? { justSyncedCount: res.syncedCount } : {}),
      });
    });
  };

  const handleSwMessage = (event: MessageEvent) => {
    const msg = event.data;
    if (msg?.type === 'PROGRAMAS_SYNC_COMPLETED') {
      void getPendingSyncCount().then((pendingCount) => {
        onUpdate({
          pendingCount,
          justSyncedCount: Number(msg.syncedCount || 0) || undefined,
        });
      });
    }
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      runFlush();
    }
  };

  window.addEventListener(OFFLINE_SYNC_UPDATED_EVENT, handleQueueEvent);
  window.addEventListener('online', runFlush);
  document.addEventListener('visibilitychange', handleVisibility);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
  }

  refreshCount();
  if (navigator.onLine !== false) {
    runFlush();
  }

  return () => {
    window.removeEventListener(OFFLINE_SYNC_UPDATED_EVENT, handleQueueEvent);
    window.removeEventListener('online', runFlush);
    document.removeEventListener('visibilitychange', handleVisibility);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    }
  };
}
