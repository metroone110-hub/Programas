import { auth } from './firebase';

export type LiveVersionChannel = 'dishes' | 'canteens' | 'ledger' | 'students' | 'fraud';

export interface LiveVersions {
  dishes: number;
  canteens: number;
  ledger: number;
  students: number;
  fraud: number;
}

export interface LiveEventMessage {
  type: 'event' | 'catchup';
  event: string;
  channel?: LiveVersionChannel | null;
  version?: number;
  versions?: LiveVersions;
  payload?: Record<string, any>;
  ts: number;
}

type ChannelKey = 'public' | 'student' | 'admin';

interface ChannelState {
  key: ChannelKey;
  ws: WebSocket | null;
  connecting: boolean;
  connected: boolean;
  retryCount: number;
  reconnectTimer: number | null;
  pingTimer: number | null;
  authKey: string;
  disabledAuth: boolean;
}

const ADMIN_TOKEN_KEY = 'crou_admin_token';
const SYNC_TOKEN_PREFIX = 'crou_sync_token_';

const listeners = new Map<string, Set<(msg: LiveEventMessage) => void>>();
const statusListeners = new Set<(connected: boolean) => void>();
const recentEventKeys = new Map<string, number>();

let backendProbeDone = false;
let backendLiveSupported = true;
let probePromise: Promise<boolean> | null = null;
let initializedGlobals = false;

let studentMatricule: string | null = null;
let adminChannelRequested = false;

let lastKnownVersions: LiveVersions | null = null;

const channels: Record<ChannelKey, ChannelState> = {
  public: createChannelState('public'),
  student: createChannelState('student'),
  admin: createChannelState('admin'),
};

function createChannelState(key: ChannelKey): ChannelState {
  return {
    key,
    ws: null,
    connecting: false,
    connected: false,
    retryCount: 0,
    reconnectTimer: null,
    pingTimer: null,
    authKey: '',
    disabledAuth: false,
  };
}

function getStoredAdminToken(): string {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function getStoredSyncToken(matricule: string | null): string {
  if (!matricule) return '';
  try {
    return localStorage.getItem(`${SYNC_TOKEN_PREFIX}${matricule.trim().toUpperCase()}`) || '';
  } catch {
    return '';
  }
}

async function getFirebaseIdTokenSafe(): Promise<string> {
  try {
    if (auth.currentUser) {
      return await auth.currentUser.getIdToken();
    }
  } catch {}
  return '';
}

export function isLiveConnected(): boolean {
  return channels.public.connected || channels.student.connected || channels.admin.connected;
}

function notifyStatusChange(): void {
  const connected = isLiveConnected();
  statusListeners.forEach((cb) => {
    try {
      cb(connected);
    } catch {}
  });
}

function emitToSubscribers(msg: LiveEventMessage): void {
  const dedupKey = `${msg.event}:${msg.channel || ''}:${msg.version || ''}:${msg.payload ? JSON.stringify(msg.payload) : ''}`;
  const now = Date.now();
  const prevAt = recentEventKeys.get(dedupKey);
  if (prevAt && now - prevAt < 350) {
    return;
  }
  recentEventKeys.set(dedupKey, now);
  if (recentEventKeys.size > 120) {
    for (const [k, t] of recentEventKeys.entries()) {
      if (now - t > 5000) recentEventKeys.delete(k);
    }
  }

  const exact = listeners.get(msg.event);
  if (exact) {
    exact.forEach((fn) => {
      try {
        fn(msg);
      } catch {}
    });
  }
  const wildcard = listeners.get('*');
  if (wildcard) {
    wildcard.forEach((fn) => {
      try {
        fn(msg);
      } catch {}
    });
  }
}

function applyServerVersions(versions?: Partial<LiveVersions> | null): void {
  if (!versions || typeof versions !== 'object') return;
  const next: LiveVersions = {
    dishes: Number(versions.dishes || 1),
    canteens: Number(versions.canteens || 1),
    ledger: Number(versions.ledger || 1),
    students: Number(versions.students || 1),
    fraud: Number(versions.fraud || 1),
  };

  if (!lastKnownVersions) {
    lastKnownVersions = next;
    return;
  }

  const prev = lastKnownVersions;
  lastKnownVersions = next;
  const ts = Date.now();

  if (next.dishes > prev.dishes) {
    emitToSubscribers({ type: 'catchup', event: 'dishes:updated', channel: 'dishes', version: next.dishes, versions: next, ts });
  }
  if (next.canteens > prev.canteens) {
    emitToSubscribers({ type: 'catchup', event: 'canteens:updated', channel: 'canteens', version: next.canteens, versions: next, ts });
  }
  if (next.ledger > prev.ledger) {
    emitToSubscribers({ type: 'catchup', event: 'ledger:updated', channel: 'ledger', version: next.ledger, versions: next, ts });
  }
  if (next.students > prev.students) {
    emitToSubscribers({ type: 'catchup', event: 'students:updated', channel: 'students', version: next.students, versions: next, ts });
  }
  if (next.fraud > prev.fraud) {
    emitToSubscribers({ type: 'catchup', event: 'fraud:new', channel: 'fraud', version: next.fraud, versions: next, ts });
  }
}

async function probeLiveBackend(): Promise<boolean> {
  if (backendProbeDone) return backendLiveSupported;
  if (probePromise) return probePromise;

  probePromise = (async () => {
    try {
      const res = await fetch('/api/live/versions', { method: 'GET', cache: 'no-store' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) {
        backendLiveSupported = false;
        backendProbeDone = true;
        return false;
      }
      const data: any = await res.json().catch(() => null);
      if (!data || !data.ok) {
        backendLiveSupported = false;
        backendProbeDone = true;
        return false;
      }
      if (data.versions) {
        applyServerVersions(data.versions);
      }
      backendLiveSupported = true;
      backendProbeDone = true;
      return true;
    } catch {
      backendProbeDone = true;
      backendLiveSupported = false;
      return false;
    } finally {
      probePromise = null;
    }
  })();

  return probePromise;
}

export async function checkLiveVersionsNow(triggerStudentCatchup = false): Promise<void> {
  if (typeof window === 'undefined' || !navigator.onLine) return;
  const supported = await probeLiveBackend();
  if (!supported) return;
  try {
    const res = await fetch('/api/live/versions', { method: 'GET', cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data: any = await res.json().catch(() => null);
      if (data?.versions) {
        applyServerVersions(data.versions);
      }
    }
  } catch {}
  if (triggerStudentCatchup && studentMatricule) {
    emitToSubscribers({ type: 'catchup', event: 'student:catchup', ts: Date.now() });
  }
}

function clearChannelTimers(ch: ChannelState): void {
  if (ch.reconnectTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(ch.reconnectTimer);
    ch.reconnectTimer = null;
  }
  if (ch.pingTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(ch.pingTimer);
    ch.pingTimer = null;
  }
}

function closeChannel(ch: ChannelState): void {
  clearChannelTimers(ch);
  ch.connecting = false;
  const wasConnected = ch.connected;
  ch.connected = false;
  if (ch.ws) {
    try {
      ch.ws.onopen = null;
      ch.ws.onmessage = null;
      ch.ws.onerror = null;
      ch.ws.onclose = null;
      ch.ws.close(1000, 'Reconfigure');
    } catch {}
    ch.ws = null;
  }
  if (wasConnected) {
    notifyStatusChange();
  }
}

function buildWsUrl(pathAndQuery: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${pathAndQuery}`;
}

function scheduleReconnect(ch: ChannelState): void {
  if (typeof window === 'undefined') return;
  if (ch.reconnectTimer !== null) return;
  if (!backendLiveSupported || ch.disabledAuth) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const delay = Math.min(30_000, 1200 * Math.pow(2, Math.min(ch.retryCount, 5)));
  ch.retryCount += 1;
  ch.reconnectTimer = window.setTimeout(() => {
    ch.reconnectTimer = null;
    void syncChannels();
  }, delay);
}

async function openChannel(ch: ChannelState, wsUrl: string, authKey: string): Promise<void> {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
  if (ch.connecting || (ch.connected && ch.authKey === authKey && ch.ws?.readyState === WebSocket.OPEN)) {
    return;
  }

  closeChannel(ch);
  ch.connecting = true;
  ch.authKey = authKey;

  try {
    const ws = new WebSocket(wsUrl);
    ch.ws = ws;

    ws.onopen = () => {
      if (ch.ws !== ws) return;
      ch.connecting = false;
      ch.connected = true;
      ch.retryCount = 0;
      notifyStatusChange();

      // Reconcile immediately upon reconnect in case events occurred offline
      void checkLiveVersionsNow(ch.key === 'student');

      if (ch.pingTimer !== null) window.clearInterval(ch.pingTimer);
      ch.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {}
        }
      }, 25_000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || '{}'));
        if (msg?.versions) {
          applyServerVersions(msg.versions);
        }
        if (msg?.type === 'event' && msg?.event) {
          emitToSubscribers({
            type: 'event',
            event: String(msg.event),
            channel: msg.channel || null,
            version: typeof msg.version === 'number' ? msg.version : undefined,
            versions: msg.versions,
            payload: msg.payload || {},
            ts: Number(msg.ts || Date.now()),
          });
        }
      } catch {}
    };

    ws.onerror = () => {
      // onclose handles cleanup & backoff cleanly
    };

    ws.onclose = (closeEv) => {
      if (ch.ws !== ws) return;
      clearChannelTimers(ch);
      ch.ws = null;
      ch.connecting = false;
      const wasConnected = ch.connected;
      ch.connected = false;
      if (wasConnected) {
        notifyStatusChange();
      }
      // 1008/4401 indicates auth rejection - stop retrying until credentials change
      if (closeEv.code === 1008 || closeEv.code === 4401) {
        ch.disabledAuth = true;
        return;
      }
      void syncChannelsWithFallback(ch);
    };
  } catch {
    ch.connecting = false;
    ch.connected = false;
    scheduleReconnect(ch);
  }
}

async function syncChannelsWithFallback(closedCh: ChannelState): Promise<void> {
  // If an authenticated channel dropped, keep public channel covered cleanly
  if (closedCh.key !== 'public' && !channels.public.connected && listeners.size > 0) {
    void syncChannels();
  }
  scheduleReconnect(closedCh);
}

async function syncChannels(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const supported = await probeLiveBackend();
  if (!supported) return;

  const fbTok = await getFirebaseIdTokenSafe();

  // 1. Student channel
  const cleanMat = studentMatricule ? studentMatricule.trim().toUpperCase() : '';
  const syncTok = cleanMat ? getStoredSyncToken(cleanMat) : '';
  if (cleanMat && (syncTok || fbTok)) {
    const authKey = `${cleanMat}:${syncTok.slice(0, 12)}:${fbTok.slice(0, 12)}`;
    if (channels.student.authKey !== authKey) {
      channels.student.disabledAuth = false;
    }
    if (!channels.student.disabledAuth) {
      const qs = new URLSearchParams({ scope: 'student', matricule: cleanMat });
      if (syncTok) qs.set('syncToken', syncTok);
      if (fbTok) qs.set('fbToken', fbTok);
      void openChannel(channels.student, buildWsUrl(`/api/live/ws?${qs.toString()}`), authKey);
    }
  } else {
    closeChannel(channels.student);
  }

  // 2. Admin channel
  const adminTok = adminChannelRequested ? getStoredAdminToken() : '';
  if (adminChannelRequested && (adminTok || fbTok)) {
    const authKey = `admin:${adminTok.slice(0, 12)}:${fbTok.slice(0, 12)}`;
    if (channels.admin.authKey !== authKey) {
      channels.admin.disabledAuth = false;
    }
    if (!channels.admin.disabledAuth) {
      const qs = new URLSearchParams({ scope: 'admin' });
      if (adminTok) qs.set('adminToken', adminTok);
      if (fbTok) qs.set('fbToken', fbTok);
      void openChannel(channels.admin, buildWsUrl(`/api/live/ws?${qs.toString()}`), authKey);
    }
  } else {
    closeChannel(channels.admin);
  }

  // 3. Public channel (automatically covered by student/admin sockets because ProgramasLiveHub always adds tag 'public')
  const hasAuthenticatedSocket =
    channels.student.connected ||
    channels.student.connecting ||
    channels.admin.connected ||
    channels.admin.connecting;

  if (!hasAuthenticatedSocket && (listeners.size > 0 || statusListeners.size > 0)) {
    void openChannel(channels.public, buildWsUrl('/api/live/ws?scope=public'), 'public');
  } else if (channels.student.connected || channels.admin.connected) {
    closeChannel(channels.public);
  }
}

function ensureGlobalListeners(): void {
  if (initializedGlobals || typeof window === 'undefined') return;
  initializedGlobals = true;

  const onVisibleOrOnline = () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    void checkLiveVersionsNow(true);
    void syncChannels();
  };

  window.addEventListener('online', onVisibleOrOnline);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibleOrOnline);
  }
}

export function setLiveStudentContext(matricule: string | null): void {
  ensureGlobalListeners();
  const next = matricule ? matricule.trim().toUpperCase() : null;
  if (next !== studentMatricule) {
    studentMatricule = next;
    channels.student.disabledAuth = false;
  }
  void syncChannels();
}

export function setLiveAdminActive(active: boolean): void {
  ensureGlobalListeners();
  adminChannelRequested = Boolean(active);
  if (active) {
    channels.admin.disabledAuth = false;
  }
  void syncChannels();
}

export function subscribeLiveEvents(
  events: string[],
  handler: (msg: LiveEventMessage) => void
): () => void {
  ensureGlobalListeners();
  for (const ev of events) {
    let set = listeners.get(ev);
    if (!set) {
      set = new Set();
      listeners.set(ev, set);
    }
    set.add(handler);
  }

  void syncChannels();

  return () => {
    for (const ev of events) {
      const set = listeners.get(ev);
      if (set) {
        set.delete(handler);
        if (set.size === 0) listeners.delete(ev);
      }
    }
  };
}

export function subscribeLiveStatus(cb: (connected: boolean) => void): () => void {
  ensureGlobalListeners();
  statusListeners.add(cb);
  try {
    cb(isLiveConnected());
  } catch {}
  void syncChannels();

  return () => {
    statusListeners.delete(cb);
  };
}
