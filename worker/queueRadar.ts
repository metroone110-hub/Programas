import { DurableObject } from 'cloudflare:workers';

export interface CanteenGeoConfig {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  placeId: string;
}

export const CANTEENS_GEO: Record<string, CanteenGeoConfig> = {
  'resto-upgc-1': {
    id: 'resto-upgc-1',
    name: 'Resto U 1 - Campus Principal (UPGC)',
    lat: 9.4265865,
    lng: -5.628873,
    radiusMeters: 65,
    placeId: 'ChIJWXNyhYXJtQ8Rq90w86rC5lA',
  },
  'resto-upgc-2': {
    id: 'resto-upgc-2',
    name: 'Resto U 2 - Cité Universitaire (CROUK)',
    lat: 9.4290636,
    lng: -5.6348941,
    radiusMeters: 65,
    placeId: 'ChIJg0JvrNjJtQ8RywEDvvd7WOw',
  },
  'resto-cocody-1': {
    id: 'resto-cocody-1',
    name: 'Resto U 1 - Campus Cocody (FHB)',
    lat: 5.3456163,
    lng: -3.9862555,
    radiusMeters: 65,
    placeId: 'ChIJ70OV94HswQ8RLEA3OjMOlR0',
  },
  'resto-cocody-2': {
    id: 'resto-cocody-2',
    name: 'Resto U 2 - Bâtiment Central (FHB)',
    lat: 5.3445951,
    lng: -3.9857566,
    radiusMeters: 65,
    placeId: 'ChIJmREziIHswQ8Rm3f9wU2X0R4',
  },
  'resto-abobo-adjame': {
    id: 'resto-abobo-adjame',
    name: 'Resto U Abobo-Adjamé (UNA)',
    lat: 5.3892554,
    lng: -4.0191043,
    radiusMeters: 65,
    placeId: 'ChIJiSKuJdCUwQ8RHO2FWk9VqgI',
  },
};

export interface PresenceEntry {
  anonId: string;
  lat: number;
  lng: number;
  heading: number | null;
  accuracy: number;
  distanceMeters: number;
  joinedAt: number;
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
  markers: Array<{
    anonId: string;
    lat: number;
    lng: number;
    heading: number | null;
    accuracy: number;
    distanceMeters: number;
    lastSeen: number;
  }>;
  updatedAt: number;
}

export interface QueueRadarEnv {
  QUEUE_RADAR?: DurableObjectNamespace<QueueRadarRoom>;
}

const PRESENCE_TTL_MS = 45_000;
const SCAN_WINDOW_MS = 10 * 60_000;
const MAX_GPS_ACCURACY_METERS = 45;
const GEOFENCE_RADIUS_METERS = 65;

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

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

function sanitizeCanteenId(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  return CANTEENS_GEO[trimmed] ? trimmed : 'resto-upgc-1';
}

async function computeAnonKey(rawId: string): Promise<string> {
  const data = new TextEncoder().encode(`programas-radar-v1:${rawId}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = Array.from(new Uint8Array(digest));
  return bytes
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class QueueRadarRoom extends DurableObject {
  private presence: Map<string, PresenceEntry> | null = null;
  private scanTimestamps: number[] | null = null;
  private canteenIdCache: string | null = null;

  private async ensureLoaded(fallbackCanteenId?: string): Promise<void> {
    if (!this.presence) {
      const saved = await this.ctx.storage.get<Record<string, PresenceEntry>>('presence');
      this.presence = new Map(Object.entries(saved || {}));
    }
    if (!this.scanTimestamps) {
      const savedScans = await this.ctx.storage.get<number[]>('scans');
      this.scanTimestamps = Array.isArray(savedScans) ? savedScans : [];
    }
    if (!this.canteenIdCache) {
      const savedId = await this.ctx.storage.get<string>('canteenId');
      this.canteenIdCache = savedId || (fallbackCanteenId ? sanitizeCanteenId(fallbackCanteenId) : 'resto-upgc-1');
    } else if (fallbackCanteenId) {
      const clean = sanitizeCanteenId(fallbackCanteenId);
      if (this.canteenIdCache !== clean) {
        this.canteenIdCache = clean;
        await this.ctx.storage.put('canteenId', clean);
      }
    }
  }

  private async persist(): Promise<void> {
    if (this.presence) {
      await this.ctx.storage.put('presence', Object.fromEntries(this.presence.entries()));
    }
    if (this.scanTimestamps) {
      await this.ctx.storage.put('scans', this.scanTimestamps);
    }
    if (this.canteenIdCache) {
      await this.ctx.storage.put('canteenId', this.canteenIdCache);
    }
  }

  private pruneExpired(now = Date.now()): boolean {
    let changed = false;
    if (this.presence) {
      for (const [key, entry] of this.presence.entries()) {
        if (now - entry.lastSeen > PRESENCE_TTL_MS) {
          this.presence.delete(key);
          changed = true;
        }
      }
    }
    if (this.scanTimestamps) {
      const filtered = this.scanTimestamps.filter((ts) => now - ts <= SCAN_WINDOW_MS);
      if (filtered.length !== this.scanTimestamps.length) {
        this.scanTimestamps = filtered;
        changed = true;
      }
    }
    return changed;
  }

  private async scheduleNextAlarm(now = Date.now()): Promise<void> {
    if (!this.presence || this.presence.size === 0) return;
    let oldestLastSeen = now;
    for (const entry of this.presence.values()) {
      if (entry.lastSeen < oldestLastSeen) oldestLastSeen = entry.lastSeen;
    }
    const nextExpiry = oldestLastSeen + PRESENCE_TTL_MS + 1000;
    await this.ctx.storage.setAlarm(Math.max(now + 2000, nextExpiry));
  }

  private buildSnapshot(now = Date.now()): QueueRadarSnapshot {
    const cid = sanitizeCanteenId(this.canteenIdCache);
    const geo = CANTEENS_GEO[cid];
    const markers = Array.from(this.presence?.values() || [])
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((e) => ({
        anonId: e.anonId,
        lat: Number(e.lat.toFixed(6)),
        lng: Number(e.lng.toFixed(6)),
        heading: typeof e.heading === 'number' && Number.isFinite(e.heading) ? Math.round(e.heading) : null,
        accuracy: Math.round(e.accuracy),
        distanceMeters: Math.round(e.distanceMeters),
        lastSeen: e.lastSeen,
      }));

    const activeCount = markers.length;
    const recentScans10m = (this.scanTimestamps || []).filter((ts) => now - ts <= SCAN_WINDOW_MS).length;
    const scansPerMinute = Number((recentScans10m / 10).toFixed(1));

    let crowdLevel: 'faible' | 'moyen' | 'eleve' = 'faible';
    if (activeCount >= 23) crowdLevel = 'eleve';
    else if (activeCount >= 9) crowdLevel = 'moyen';

    // Si des scans réels de tourniquet ont lieu, on utilise la vraie cadence (sinon 2.2 étudiants/min par défaut)
    const effectiveRate = scansPerMinute >= 0.5 ? scansPerMinute : 2.2;
    const estimatedWaitMinutes = activeCount === 0 ? 0 : Math.max(1, Math.ceil(activeCount / effectiveRate));

    return {
      canteenId: geo.id,
      canteenName: geo.name,
      radiusMeters: GEOFENCE_RADIUS_METERS,
      center: { lat: geo.lat, lng: geo.lng },
      activeCount,
      crowdLevel,
      estimatedWaitMinutes,
      scansPerMinute,
      recentScans10m,
      markers,
      updatedAt: now,
    };
  }

  private broadcastSnapshot(snapshot: QueueRadarSnapshot): void {
    const payload = JSON.stringify({ type: 'snapshot', data: snapshot });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        try {
          ws.close(1011, 'Send error');
        } catch {}
      }
    }
  }

  async alarm(): Promise<void> {
    await this.ensureLoaded();
    const now = Date.now();
    const changed = this.pruneExpired(now);
    if (changed) {
      await this.persist();
      this.broadcastSnapshot(this.buildSnapshot(now));
    }
    await this.scheduleNextAlarm(now);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    try {
      const parsed = JSON.parse(message);
      if (parsed && parsed.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
    } catch {}
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {}
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {}
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const canteenId = sanitizeCanteenId(url.searchParams.get('canteenId'));
    await this.ensureLoaded(canteenId);
    const now = Date.now();
    const pruned = this.pruneExpired(now);
    if (pruned) {
      await this.persist();
    }

    // 1. WebSocket upgrade
    if (url.pathname.endsWith('/ws')) {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      const snapshot = this.buildSnapshot(now);
      server.send(JSON.stringify({ type: 'snapshot', data: snapshot }));
      return new Response(null, { status: 101, webSocket: client });
    }

    // 2. Live HTTP snapshot
    if (url.pathname.endsWith('/live') && request.method === 'GET') {
      return jsonResponse(this.buildSnapshot(now));
    }

    // 3. GPS Heartbeat (strictly opt-in from student)
    if (url.pathname.endsWith('/heartbeat') && request.method === 'POST') {
      try {
        const body = (await request.json()) as {
          canteenId?: string;
          sessionId?: string;
          lat?: number;
          lng?: number;
          accuracy?: number;
          heading?: number | null;
        };

        const cid = sanitizeCanteenId(body.canteenId || canteenId);
        this.canteenIdCache = cid;
        const geo = CANTEENS_GEO[cid];

        const lat = Number(body.lat);
        const lng = Number(body.lng);
        const accuracy = Number(body.accuracy);
        const heading =
          body.heading !== undefined && body.heading !== null && Number.isFinite(Number(body.heading))
            ? Number(body.heading)
            : null;

        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          return jsonResponse({ ok: false, error: 'Coordonnées GPS invalides.' }, 400);
        }

        const safeAccuracy = Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 999;
        const rawSession = typeof body.sessionId === 'string' && body.sessionId.trim().length >= 8
          ? body.sessionId.trim()
          : request.headers.get('cf-connecting-ip') || 'anon';
        const anonId = await computeAnonKey(rawSession);

        const distanceMeters = haversineDistanceMeters(lat, lng, geo.lat, geo.lng);
        const insideCircle = distanceMeters <= GEOFENCE_RADIUS_METERS;
        const accurateEnough = safeAccuracy <= MAX_GPS_ACCURACY_METERS;

        let changed = false;
        let outsideReason: string | null = null;

        if (insideCircle && accurateEnough) {
          const prev = this.presence?.get(anonId);
          this.presence?.set(anonId, {
            anonId,
            lat,
            lng,
            heading,
            accuracy: safeAccuracy,
            distanceMeters,
            joinedAt: prev?.joinedAt || now,
            lastSeen: now,
          });
          changed = true;
        } else {
          if (this.presence?.has(anonId)) {
            this.presence.delete(anonId);
            changed = true;
          }
          if (!insideCircle) {
            outsideReason = 'outside_65m';
          } else if (!accurateEnough) {
            outsideReason = 'low_accuracy';
          }
        }

        if (changed) {
          await this.persist();
          await this.scheduleNextAlarm(now);
        }

        const snapshot = this.buildSnapshot(now);
        if (changed) {
          this.broadcastSnapshot(snapshot);
        }

        return jsonResponse({
          ok: true,
          anonId,
          insideCircle: insideCircle && accurateEnough,
          rawInside65m: insideCircle,
          outsideReason,
          distanceMeters: Math.round(distanceMeters),
          accuracy: Math.round(safeAccuracy),
          radiusMeters: GEOFENCE_RADIUS_METERS,
          snapshot,
        });
      } catch {
        return jsonResponse({ ok: false, error: 'Payload GPS invalide.' }, 400);
      }
    }

    // 4. Opt-out / Leave queue radar immediately
    if (url.pathname.endsWith('/leave') && request.method === 'POST') {
      try {
        const body = (await request.json()) as { sessionId?: string };
        const rawSession = typeof body?.sessionId === 'string' && body.sessionId.trim().length >= 8
          ? body.sessionId.trim()
          : '';
        if (rawSession) {
          const anonId = await computeAnonKey(rawSession);
          if (this.presence?.delete(anonId)) {
            await this.persist();
            const snapshot = this.buildSnapshot(now);
            this.broadcastSnapshot(snapshot);
            return jsonResponse({ ok: true, removed: true, snapshot });
          }
        }
        return jsonResponse({ ok: true, removed: false, snapshot: this.buildSnapshot(now) });
      } catch {
        return jsonResponse({ ok: false, error: 'Requête invalide.' }, 400);
      }
    }

    // 5. Real Turnstile QR Scan Ping (feeds real scan throughput)
    if (url.pathname.endsWith('/scan-ping') && request.method === 'POST') {
      this.scanTimestamps = (this.scanTimestamps || []).filter((ts) => now - ts <= SCAN_WINDOW_MS);
      this.scanTimestamps.push(now);
      await this.persist();
      const snapshot = this.buildSnapshot(now);
      this.broadcastSnapshot(snapshot);
      return jsonResponse({ ok: true, snapshot });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  }
}

export async function handleQueueRadarRequest(request: Request, env: QueueRadarEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/queue')) return null;

  if (!env.QUEUE_RADAR) {
    return jsonResponse({ error: 'QUEUE_RADAR Durable Object non configuré.' }, 503);
  }

  // Global summary across all CROU canteens
  if (url.pathname === '/api/queue/summary' && request.method === 'GET') {
    const canteenIds = Object.keys(CANTEENS_GEO);
    const summaries = await Promise.all(
      canteenIds.map(async (cid) => {
        try {
          const stub = env.QUEUE_RADAR!.get(env.QUEUE_RADAR!.idFromName(cid));
          const res = await stub.fetch(new Request(`https://queue.internal/live?canteenId=${encodeURIComponent(cid)}`));
          if (res.ok) {
            return (await res.json()) as QueueRadarSnapshot;
          }
        } catch {}
        const g = CANTEENS_GEO[cid];
        return {
          canteenId: g.id,
          canteenName: g.name,
          radiusMeters: GEOFENCE_RADIUS_METERS,
          center: { lat: g.lat, lng: g.lng },
          activeCount: 0,
          crowdLevel: 'faible',
          estimatedWaitMinutes: 0,
          scansPerMinute: 0,
          recentScans10m: 0,
          markers: [],
          updatedAt: Date.now(),
        } as QueueRadarSnapshot;
      })
    );
    return jsonResponse({ summaries, updatedAt: Date.now() });
  }

  // Forward to the specific canteen Durable Object room
  let canteenId = url.searchParams.get('canteenId');
  let bodyClone: string | null = null;
  if (!canteenId && request.method === 'POST') {
    try {
      bodyClone = await request.text();
      const parsed = JSON.parse(bodyClone || '{}');
      if (parsed && typeof parsed.canteenId === 'string') {
        canteenId = parsed.canteenId;
      }
    } catch {}
  }

  const cid = sanitizeCanteenId(canteenId);
  const stub = env.QUEUE_RADAR.get(env.QUEUE_RADAR.idFromName(cid));

  const targetUrl = new URL(request.url);
  targetUrl.searchParams.set('canteenId', cid);

  if (bodyClone !== null) {
    return stub.fetch(
      new Request(targetUrl.toString(), {
        method: request.method,
        headers: request.headers,
        body: bodyClone,
      })
    );
  }

  return stub.fetch(new Request(targetUrl.toString(), request));
}
