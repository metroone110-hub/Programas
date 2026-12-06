import { DurableObject } from 'cloudflare:workers';
import {
  lookupFirebaseUser,
  verifyAdminToken,
  verifySyncToken,
  shortPassTag,
  resolveStudentDocByMatriculeAdmin,
} from './ticketTransfer.ts';
import { vaultGetDoc, vaultQueryField } from './crouStore.ts';

const LIVE_HUB_SINGLETON = 'programas-live-hub-v1';
const BOOTSTRAPPED_ADMIN_EMAIL = 'metroone110@gmail.com';

export type LiveScope = 'public' | 'student' | 'admin';

export interface LiveVersions {
  dishes: number;
  canteens: number;
  ledger: number;
  students: number;
  fraud: number;
}

const DEFAULT_VERSIONS: LiveVersions = {
  dishes: 1,
  canteens: 1,
  ledger: 1,
  students: 1,
  fraud: 1,
};

export interface LiveBroadcastPayload {
  scope: LiveScope;
  matricule?: string;
  event: string;
  versionChannel?: keyof LiveVersions;
  payload?: Record<string, any>;
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache',
      'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
    },
  });
}

export interface TurnstileP2pSession {
  sessionCode: string;
  canteenId: string;
  canteenName: string;
  createdAt: number;
  expiresAt: number;
}

export class ProgramasLiveHub extends DurableObject {
  private p2pSessionsCache: Map<string, TurnstileP2pSession> | null = null;

  private async getP2pSessions(): Promise<Map<string, TurnstileP2pSession>> {
    if (!this.p2pSessionsCache) {
      const stored = await this.ctx.storage.get<Record<string, TurnstileP2pSession>>('p2p_sessions');
      this.p2pSessionsCache = new Map(Object.entries(stored || {}));
    }
    const now = Date.now();
    let changed = false;
    for (const [code, sess] of this.p2pSessionsCache.entries()) {
      if (!sess || sess.expiresAt <= now) {
        this.p2pSessionsCache.delete(code);
        changed = true;
      }
    }
    if (changed) {
      await this.ctx.storage.put('p2p_sessions', Object.fromEntries(this.p2pSessionsCache.entries()));
    }
    return this.p2pSessionsCache;
  }

  private async saveP2pSessions(map: Map<string, TurnstileP2pSession>): Promise<void> {
    this.p2pSessionsCache = map;
    await this.ctx.storage.put('p2p_sessions', Object.fromEntries(map.entries()));
  }
  private versionsCache: LiveVersions | null = null;

  private async getVersions(): Promise<LiveVersions> {
    if (this.versionsCache) return this.versionsCache;
    const stored = await this.ctx.storage.get<LiveVersions>('versions');
    this.versionsCache = {
      dishes: Number(stored?.dishes || 1),
      canteens: Number(stored?.canteens || 1),
      ledger: Number(stored?.ledger || 1),
      students: Number(stored?.students || 1),
      fraud: Number(stored?.fraud || 1),
    };
    return this.versionsCache;
  }

  private async bumpVersion(channel?: keyof LiveVersions): Promise<LiveVersions> {
    const cur = await this.getVersions();
    if (!channel) return cur;
    const next: LiveVersions = {
      ...cur,
      [channel]: Number(cur[channel] || 1) + 1,
    };
    this.versionsCache = next;
    await this.ctx.storage.put('versions', next);
    return next;
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      const txt = typeof message === 'string' ? message : new TextDecoder().decode(message);
      if (txt === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        return;
      }
      const parsed = JSON.parse(txt);
      if (parsed?.type === 'ping') {
        const versions = await this.getVersions();
        ws.send(JSON.stringify({ type: 'pong', versions, ts: Date.now() }));
      }
    } catch {}
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code || 1000, reason || 'Closed');
    } catch {}
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {}
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/versions' && request.method === 'GET') {
      const versions = await this.getVersions();
      return jsonResp({ ok: true, versions, ts: Date.now() });
    }

    if (url.pathname === '/broadcast' && request.method === 'POST') {
      const body: LiveBroadcastPayload = await request.json().catch(() => ({} as any));
      const scope = body?.scope;
      const event = String(body?.event || '').trim();
      if (!scope || !event) return jsonResp({ ok: false }, 400);

      const versions = await this.bumpVersion(body.versionChannel);
      const packet = JSON.stringify({
        type: 'event',
        event,
        channel: body.versionChannel || null,
        version: body.versionChannel ? versions[body.versionChannel] : undefined,
        versions,
        payload: body.payload || {},
        ts: Date.now(),
      });

      const targetTag =
        scope === 'student' && body.matricule
          ? `student:${String(body.matricule).trim().toUpperCase()}`
          : scope === 'admin'
          ? 'admin'
          : 'public';

      let delivered = 0;
      const sockets = this.ctx.getWebSockets(targetTag);
      for (const ws of sockets) {
        try {
          ws.send(packet);
          delivered++;
        } catch {
          try {
            ws.close(1011, 'Send failed');
          } catch {}
        }
      }
      return jsonResp({ ok: true, delivered, versions });
    }

    if (url.pathname === '/p2p/register' && request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const sessionCode = String(body?.sessionCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!sessionCode) return jsonResp({ ok: false, error: 'Code P2P invalide' }, 400);
      const map = await this.getP2pSessions();
      const now = Date.now();
      map.set(sessionCode, {
        sessionCode,
        canteenId: String(body?.canteenId || 'resto-upgc-1').trim(),
        canteenName: String(body?.canteenName || 'Resto U UPGC Korhogo').trim(),
        createdAt: now,
        expiresAt: now + 95000,
      });
      await this.saveP2pSessions(map);
      return jsonResp({ ok: true, sessionCode, count: map.size });
    }

    if (url.pathname === '/p2p/unregister' && request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const sessionCode = String(body?.sessionCode || '').trim().toUpperCase();
      const map = await this.getP2pSessions();
      if (sessionCode) map.delete(sessionCode);
      await this.saveP2pSessions(map);
      return jsonResp({ ok: true, count: map.size });
    }

    if (url.pathname === '/p2p/active' && request.method === 'GET') {
      const map = await this.getP2pSessions();
      const sessions = Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
      return jsonResp({ ok: true, sessions });
    }

    if (url.pathname === '/ws') {
      const upgrade = request.headers.get('Upgrade');
      if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
        return jsonResp({ error: 'WebSocket upgrade required' }, 426);
      }

      const scope = (url.searchParams.get('scope') || 'public') as LiveScope;
      const matricule = String(url.searchParams.get('matricule') || '').trim().toUpperCase();
      const tags: string[] = ['public'];
      if (scope === 'admin') {
        tags.push('admin');
      } else if (scope === 'student' && matricule) {
        tags.push(`student:${matricule}`);
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, tags);

      const versions = await this.getVersions();
      try {
        server.send(
          JSON.stringify({
            type: 'hello',
            scope,
            matricule: matricule || undefined,
            versions,
            ts: Date.now(),
          })
        );
      } catch {}

      return new Response(null, { status: 101, webSocket: client });
    }

    return jsonResp({ error: 'Not found' }, 404);
  }
}

function getLiveHubStub(env: any): any | null {
  if (!env || !env.LIVE_HUB) return null;
  const id = env.LIVE_HUB.idFromName(LIVE_HUB_SINGLETON);
  return env.LIVE_HUB.get(id);
}

export async function emitLiveEvent(env: any, msg: LiveBroadcastPayload): Promise<void> {
  try {
    const stub = getLiveHubStub(env);
    if (!stub) return;
    await stub.fetch('https://livehub.internal/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
    });
  } catch (err) {
    console.warn('emitLiveEvent notice:', err);
  }
}

export async function callLiveHubP2p(
  env: any,
  path: '/p2p/register' | '/p2p/unregister' | '/p2p/active',
  method: 'GET' | 'POST',
  body?: unknown
): Promise<any> {
  const stub = getLiveHubStub(env);
  if (!stub) return null;
  const res = await stub.fetch('https://livehub.internal' + path, {
    method,
    ...(method === 'POST'
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }
      : {}),
  });
  return res.json().catch(() => null);
}

export async function emitLiveEvents(env: any, msgs: LiveBroadcastPayload[]): Promise<void> {
  if (!msgs || msgs.length === 0) return;
  await Promise.allSettled(msgs.map((m) => emitLiveEvent(env, m)));
}

export async function handleLiveHubRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/live')) return null;

  const stub = getLiveHubStub(env);
  if (!stub) {
    return jsonResp({ ok: false, error: 'LiveHub binding non configuré.' }, 503);
  }

  if (url.pathname === '/api/live/versions' && request.method === 'GET') {
    return stub.fetch('https://livehub.internal/versions');
  }

  if (url.pathname === '/api/live/ws') {
    const upgrade = request.headers.get('Upgrade');
    if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
      return jsonResp({ error: 'WebSocket requis.' }, 426);
    }

    const scopeParam = String(url.searchParams.get('scope') || 'public').trim().toLowerCase();
    let verifiedScope: LiveScope = 'public';
    let verifiedMatricule = '';

    if (scopeParam === 'admin') {
      const adminToken = String(url.searchParams.get('adminToken') || '').trim();
      const fbToken = String(url.searchParams.get('fbToken') || '').trim();
      let isAdmin = false;

      if (adminToken) {
        const verified = await verifyAdminToken(env, adminToken);
        if (verified) isAdmin = true;
      }
      if (!isAdmin && fbToken) {
        const fbUser = await lookupFirebaseUser(fbToken);
        if (fbUser && fbUser.emailVerified) {
          if (fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL) {
            isAdmin = true;
          } else {
            const adminDoc = await vaultGetDoc(env, '', 'admins', fbUser.uid);
            if (adminDoc) isAdmin = true;
          }
        }
      }
      if (!isAdmin) {
        return jsonResp({ error: 'Authentification Admin requise pour /api/live/ws.' }, 401);
      }
      verifiedScope = 'admin';
    } else if (scopeParam === 'student') {
      const syncToken = String(url.searchParams.get('syncToken') || '').trim();
      const fbToken = String(url.searchParams.get('fbToken') || '').trim();
      const requestedMat = String(url.searchParams.get('matricule') || '').trim().toUpperCase();

      if (syncToken) {
        const verifiedSync = await verifySyncToken(env, syncToken);
        if (verifiedSync?.matricule) {
          const resolved = await resolveStudentDocByMatriculeAdmin(env, '', verifiedSync.matricule);
          let passOk = true;
          if (resolved.studentDoc) {
            const currentTag = await shortPassTag(String(resolved.studentDoc.data?.passwordHash || '').trim());
            if (verifiedSync.passTag !== currentTag) {
              passOk = false;
            }
          }
          if (passOk) {
            verifiedScope = 'student';
            verifiedMatricule = String(resolved.studentDoc?.data?.matricule || verifiedSync.matricule).trim().toUpperCase();
          }
        }
      }

      if (!verifiedMatricule && fbToken) {
        const fbUser = await lookupFirebaseUser(fbToken);
        if (fbUser?.uid && (fbUser.emailVerified || fbUser.uid.startsWith('mat_'))) {
          const byUid = await vaultQueryField(env, '', 'students', 'firebaseUid', fbUser.uid, 2);
          let resolvedMat = String(byUid[0]?.data?.matricule || '').trim().toUpperCase();
          if (!resolvedMat && fbUser.emailVerified && fbUser.email) {
            const byEmail = await vaultQueryField(env, '', 'students', 'email', fbUser.email, 2);
            const emailDoc = byEmail[0];
            if (emailDoc && (!emailDoc.data?.firebaseUid || emailDoc.data.firebaseUid === fbUser.uid)) {
              resolvedMat = String(emailDoc.data?.matricule || '').trim().toUpperCase();
            }
          }
          if (!resolvedMat) {
            resolvedMat = `FB-${fbUser.uid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}`;
          }
          if (resolvedMat && (!requestedMat || requestedMat === resolvedMat)) {
            verifiedScope = 'student';
            verifiedMatricule = resolvedMat;
          }
        }
      }

      if (!verifiedMatricule) {
        return jsonResp({ error: 'Authentification étudiant requise pour canal privé.' }, 401);
      }
    }

    const internalUrl = new URL('https://livehub.internal/ws');
    internalUrl.searchParams.set('scope', verifiedScope);
    if (verifiedMatricule) internalUrl.searchParams.set('matricule', verifiedMatricule);

    return stub.fetch(new Request(internalUrl.toString(), request));
  }

  return jsonResp({ error: 'Route LiveHub inconnue.' }, 404);
}
