export interface RadarMarker {
  anonId: string;
  lat: number;
  lng: number;
  heading: number | null;
  accuracy: number;
  distanceMeters: number;
  lastSeen: number;
}

export interface QueueRadarSnapshot {
  canteenId: string;
  canteenName: string;
  radiusMeters: number;
  center: { lat: number; lng: number };
  activeCount: number;
  crowdLevel: 'faible' | 'moyen' | 'eleve';
  estimatedWaitMinutes: number;
  scansPerMinute: number;
  recentScans10m: number;
  markers: RadarMarker[];
  updatedAt: number;
}

export interface HeartbeatResult {
  ok: boolean;
  anonId?: string;
  insideCircle: boolean;
  rawInside65m?: boolean;
  outsideReason?: 'outside_65m' | 'low_accuracy' | null;
  distanceMeters: number;
  accuracy: number;
  radiusMeters: number;
  snapshot?: QueueRadarSnapshot;
  error?: string;
}

const SESSION_ID_KEY = 'programas_radar_session_id';
const CONSENT_STORAGE_KEY = 'programas_radar_opt_in';
const FIRST_PROMPT_SEEN_KEY = 'programas_first_location_prompt_v1';

export function getRadarSessionId(): string {
  try {
    const existing = localStorage.getItem(SESSION_ID_KEY) || sessionStorage.getItem(SESSION_ID_KEY);
    if (existing && existing.length >= 12) {
      localStorage.setItem(SESSION_ID_KEY, existing);
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `rd_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(SESSION_ID_KEY, generated);
    sessionStorage.setItem(SESSION_ID_KEY, generated);
    return generated;
  } catch {
    return `rd_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  }
}

export function getSavedRadarConsent(): boolean {
  try {
    return (
      localStorage.getItem(CONSENT_STORAGE_KEY) === 'granted' ||
      sessionStorage.getItem(CONSENT_STORAGE_KEY) === 'granted'
    );
  } catch {
    return false;
  }
}

export function hasSeenFirstLocationPrompt(): boolean {
  try {
    return localStorage.getItem(FIRST_PROMPT_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markFirstLocationPromptSeen(): void {
  try {
    localStorage.setItem(FIRST_PROMPT_SEEN_KEY, '1');
  } catch {}
}

export function setSavedRadarConsent(granted: boolean): void {
  try {
    if (granted) {
      localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
      sessionStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
    } else {
      localStorage.removeItem(CONSENT_STORAGE_KEY);
      sessionStorage.removeItem(CONSENT_STORAGE_KEY);
    }
  } catch {}
}

export function haversineDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export async function fetchQueueSnapshot(canteenId: string): Promise<QueueRadarSnapshot | null> {
  try {
    const res = await fetch(`/api/queue/live?canteenId=${encodeURIComponent(canteenId)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as QueueRadarSnapshot;
  } catch {
    return null;
  }
}

export async function fetchAllCanteensRadarSummary(): Promise<QueueRadarSnapshot[]> {
  try {
    const res = await fetch('/api/queue/summary', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.summaries) ? (data.summaries as QueueRadarSnapshot[]) : [];
  } catch {
    return [];
  }
}

export async function sendQueueHeartbeat(params: {
  canteenId: string;
  lat: number;
  lng: number;
  accuracy: number;
  heading?: number | null;
}): Promise<HeartbeatResult> {
  try {
    const res = await fetch('/api/queue/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        canteenId: params.canteenId,
        sessionId: getRadarSessionId(),
        lat: params.lat,
        lng: params.lng,
        accuracy: params.accuracy,
        heading: params.heading ?? null,
      }),
    });
    const data = await res.json();
    return data as HeartbeatResult;
  } catch {
    return {
      ok: false,
      insideCircle: false,
      distanceMeters: 0,
      accuracy: Math.round(params.accuracy),
      radiusMeters: 65,
      error: 'Connexion radar momentanément indisponible.',
    };
  }
}

export function leaveQueueRadarBeacon(canteenId: string): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const payload = JSON.stringify({
        canteenId,
        sessionId: getRadarSessionId(),
      });
      navigator.sendBeacon('/api/queue/leave', new Blob([payload], { type: 'application/json' }));
    }
  } catch {}
}

export async function leaveQueueRadar(canteenId: string): Promise<QueueRadarSnapshot | null> {
  try {
    const res = await fetch('/api/queue/leave', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        canteenId,
        sessionId: getRadarSessionId(),
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data?.snapshot as QueueRadarSnapshot) || null;
  } catch {
    return null;
  }
}

export async function sendTurnstileScanPing(canteenId: string): Promise<void> {
  try {
    await fetch('/api/queue/scan-ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canteenId }),
    });
  } catch {}
}

export function subscribeToQueueRadar(
  canteenId: string,
  onSnapshot: (snapshot: QueueRadarSnapshot) => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;

  const startPollingFallback = () => {
    if (pollTimer) return;
    const runPoll = async () => {
      if (closed) return;
      const snap = await fetchQueueSnapshot(canteenId);
      if (snap && !closed) onSnapshot(snap);
    };
    void runPoll();
    pollTimer = setInterval(runPoll, 7000);
  };

  const stopPollingFallback = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const connectWs = () => {
    if (closed) return;
    // Initial HTTP snapshot immediately for instant paint
    fetchQueueSnapshot(canteenId).then((snap) => {
      if (snap && !closed) onSnapshot(snap);
    });

    if (typeof window === 'undefined' || !window.location.host) {
      startPollingFallback();
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/queue/ws?canteenId=${encodeURIComponent(canteenId)}`;

    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        if (closed) return;
        reconnectAttempts = 0;
        onStatusChange?.(true);
        stopPollingFallback();
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {}
          }
        }, 25000);
      };

      ws.onmessage = (event) => {
        if (closed) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === 'snapshot' && msg.data) {
            onSnapshot(msg.data as QueueRadarSnapshot);
          }
        } catch {}
      };

      ws.onerror = () => {
        onStatusChange?.(false);
        startPollingFallback();
      };

      ws.onclose = () => {
        onStatusChange?.(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        startPollingFallback();
        if (!closed && reconnectAttempts < 6) {
          const delay = Math.min(15000, 1500 * Math.pow(1.6, reconnectAttempts));
          reconnectAttempts += 1;
          reconnectTimer = setTimeout(connectWs, delay);
        }
      };
    } catch {
      onStatusChange?.(false);
      startPollingFallback();
    }
  };

  connectWs();

  return () => {
    closed = true;
    stopPollingFallback();
    if (pingTimer) clearInterval(pingTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (ws) {
      try {
        ws.close(1000, 'Unsubscribe');
      } catch {}
    }
  };
}
