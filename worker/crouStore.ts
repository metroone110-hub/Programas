import { DurableObject } from 'cloudflare:workers';

export const VAULT_COLLECTIONS = [
  'crou_dishes',
  'students',
  'student_directory',
  'tickets',
  'ticket_scans',
  'payment_claims',
  'jeko_orders',
  'daily_ledgers',
  'daily_archives',
  'fraud_logs',
  'fcm_tokens',
  'app_settings',
  'admins',
  'push_campaigns',
] as const;

const FIRESTORE_PROJECT_ID = 'gen-lang-client-0578572037';
const FIRESTORE_DB_ID = 'ai-studio-croumenurestou-b39ac6a3-5006-4e33-b867-e7ef5f24a19c';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
const VAULT_SINGLETON_NAME = 'programas-upgc-primary-v1';

// Cooldown en mémoire par isolat pour éviter de retenter Firestore 429 à chaque requête
let fsQuotaCooldownUntilMs = 0;

function isQuotaStatus(status: number, errText = ''): boolean {
  const txt = (errText || '').toUpperCase();
  return (
    status === 429 ||
    txt.includes('RESOURCE_EXHAUSTED') ||
    txt.includes('QUOTA EXCEEDED') ||
    txt.includes('QUOTA_EXCEEDED')
  );
}

function fromFsValueLocal(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return (val.arrayValue?.values || []).map(fromFsValueLocal);
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = fromFsValueLocal(v);
    }
    return out;
  }
  return val;
}

function fromFsDocLocal(doc: any): { docId: string; data: Record<string, any> } | null {
  if (!doc || !doc.fields) return null;
  const docId = String(doc.name || '').split('/').pop() || '';
  if (!docId) return null;
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    data[k] = fromFsValueLocal(v);
  }
  return { docId, data };
}

export interface VaultDoc {
  docId: string;
  data: Record<string, any>;
  updatedAt?: string;
}

export interface VaultCommitOp {
  type: 'put' | 'delete';
  col: string;
  docId: string;
  data?: Record<string, any>;
  merge?: boolean;
  ifNotExists?: boolean;
}

export class ConflictError extends Error {
  status = 409;
  alreadyExists = true;
  col?: string;
  docId?: string;
  constructor(message: string, col?: string, docId?: string) {
    super(message);
    this.name = 'ConflictError';
    this.col = col;
    this.docId = docId;
  }
}

function doJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export class ProgramasVault extends DurableObject {
  private schemaReady = false;

  private ensureSchema(): void {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        col TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (col, doc_id)
      );
      CREATE INDEX IF NOT EXISTS idx_docs_col ON docs(col);
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        val TEXT NOT NULL
      );
    `);
    this.schemaReady = true;
  }

  private getRow(col: string, docId: string): VaultDoc | null {
    const rows = this.ctx.storage.sql
      .exec(
        'SELECT doc_id, data_json, updated_at FROM docs WHERE col = ? AND doc_id = ? LIMIT 1',
        col,
        docId
      )
      .toArray();
    if (!rows.length) return null;
    const row: any = rows[0];
    try {
      return {
        docId: String(row.doc_id),
        data: JSON.parse(String(row.data_json || '{}')),
        updatedAt: String(row.updated_at || ''),
      };
    } catch {
      return null;
    }
  }

  private toSqlParam(val: any): string | number | null {
    if (val === null || val === undefined) return null;
    if (typeof val === 'boolean') return val ? 1 : 0;
    if (typeof val === 'number') return val;
    return String(val);
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const sql = this.ctx.storage.sql;

    try {
      if (url.pathname === '/get' && request.method === 'POST') {
        const body: any = await request.json();
        const col = String(body?.col || '').trim();
        const docId = String(body?.docId || '').trim();
        if (!col || !docId) return doJson({ found: false, doc: null });
        const doc = this.getRow(col, docId);
        return doJson({ found: Boolean(doc), doc });
      }

      if (url.pathname === '/list' && request.method === 'POST') {
        const body: any = await request.json();
        const col = String(body?.col || '').trim();
        const lim = Math.max(1, Math.min(5000, Number(body?.limit || 1000)));
        if (!col) return doJson({ docs: [] });
        const rows = sql
          .exec(
            'SELECT doc_id, data_json, updated_at FROM docs WHERE col = ? ORDER BY updated_at DESC LIMIT ?',
            col,
            lim
          )
          .toArray();
        const docs: VaultDoc[] = [];
        for (const r of rows as any[]) {
          try {
            docs.push({
              docId: String(r.doc_id),
              data: JSON.parse(String(r.data_json || '{}')),
              updatedAt: String(r.updated_at || ''),
            });
          } catch {}
        }
        return doJson({ docs });
      }

      if (url.pathname === '/query' && request.method === 'POST') {
        const body: any = await request.json();
        const col = String(body?.col || '').trim();
        const field = String(body?.field || '').trim();
        const lim = Math.max(1, Math.min(2000, Number(body?.limit || 100)));
        const values: any[] = Array.isArray(body?.values)
          ? body.values
          : body?.value !== undefined
          ? [body.value]
          : [];
        if (!col || !field || values.length === 0 || !/^[a-zA-Z0-9_.-]+$/.test(field)) {
          return doJson({ docs: [] });
        }

        const jsonPath = `$.${field}`;
        const sqlParams = values.map((v) => this.toSqlParam(v));
        const placeholders = sqlParams.map(() => '?').join(', ');
        const rows = sql
          .exec(
            `SELECT doc_id, data_json, updated_at FROM docs WHERE col = ? AND json_extract(data_json, ?) IN (${placeholders}) LIMIT ?`,
            col,
            jsonPath,
            ...sqlParams,
            lim
          )
          .toArray();

        const docs: VaultDoc[] = [];
        for (const r of rows as any[]) {
          try {
            docs.push({
              docId: String(r.doc_id),
              data: JSON.parse(String(r.data_json || '{}')),
              updatedAt: String(r.updated_at || ''),
            });
          } catch {}
        }
        return doJson({ docs });
      }

      if (url.pathname === '/put' && request.method === 'POST') {
        const body: any = await request.json();
        const col = String(body?.col || '').trim();
        const docId = String(body?.docId || '').trim();
        const incoming = body?.data && typeof body.data === 'object' ? body.data : {};
        const merge = Boolean(body?.merge);
        const ifNotExists = Boolean(body?.ifNotExists);
        if (!col || !docId) return doJson({ ok: false, error: 'col/docId requis' }, 400);

        const nowIso = new Date().toISOString();
        let conflict = false;
        let savedData: Record<string, any> = incoming;

        this.ctx.storage.transactionSync(() => {
          const existing = this.getRow(col, docId);
          if (ifNotExists && existing) {
            conflict = true;
            return;
          }
          if (merge && existing) {
            savedData = { ...existing.data, ...incoming };
          }
          sql.exec(
            'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
            col,
            docId,
            JSON.stringify(savedData),
            nowIso
          );
        });

        if (conflict) {
          return doJson({ ok: false, alreadyExists: true, col, docId }, 409);
        }
        return doJson({ ok: true, doc: { docId, data: savedData, updatedAt: nowIso } });
      }

      if (url.pathname === '/delete' && request.method === 'POST') {
        const body: any = await request.json();
        const col = String(body?.col || '').trim();
        const docId = String(body?.docId || '').trim();
        if (col && docId) {
          sql.exec('DELETE FROM docs WHERE col = ? AND doc_id = ?', col, docId);
        }
        return doJson({ ok: true });
      }

      if (url.pathname === '/commit' && request.method === 'POST') {
        const body: any = await request.json();
        const ops: VaultCommitOp[] = Array.isArray(body?.ops) ? body.ops : [];
        if (ops.length === 0) return doJson({ ok: true });

        const nowIso = new Date().toISOString();
        let conflictInfo: { col: string; docId: string } | null = null;

        try {
          this.ctx.storage.transactionSync(() => {
            for (const op of ops) {
              if (!op?.col || !op?.docId) continue;
              if (op.type === 'put' && op.ifNotExists) {
                const existing = this.getRow(op.col, op.docId);
                if (existing) {
                  conflictInfo = { col: op.col, docId: op.docId };
                  throw new Error('VAULT_CONFLICT');
                }
              }
            }

            for (const op of ops) {
              if (!op?.col || !op?.docId) continue;
              if (op.type === 'delete') {
                sql.exec('DELETE FROM docs WHERE col = ? AND doc_id = ?', op.col, op.docId);
              } else if (op.type === 'put') {
                let finalData = op.data && typeof op.data === 'object' ? op.data : {};
                if (op.merge) {
                  const existing = this.getRow(op.col, op.docId);
                  if (existing) {
                    finalData = { ...existing.data, ...finalData };
                  }
                }
                sql.exec(
                  'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
                  op.col,
                  op.docId,
                  JSON.stringify(finalData),
                  nowIso
                );
              }
            }
          });
        } catch (txErr: any) {
          if (txErr?.message === 'VAULT_CONFLICT' && conflictInfo) {
            return doJson(
              { ok: false, alreadyExists: true, col: conflictInfo.col, docId: conflictInfo.docId },
              409
            );
          }
          throw txErr;
        }

        return doJson({ ok: true, count: ops.length });
      }

      if (url.pathname === '/import-batch' && request.method === 'POST') {
        const body: any = await request.json();
        const col = String(body?.col || '').trim();
        const docs: Array<{ docId: string; data: Record<string, any> }> = Array.isArray(body?.docs)
          ? body.docs
          : [];
        const overwrite = Boolean(body?.overwrite);
        const markMigrated = Boolean(body?.markMigrated);
        if (!col) return doJson({ ok: false, error: 'col requis' }, 400);

        const nowIso = new Date().toISOString();
        let inserted = 0;

        this.ctx.storage.transactionSync(() => {
          for (const d of docs) {
            if (!d?.docId || !d?.data) continue;
            if (overwrite) {
              sql.exec(
                'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
                col,
                String(d.docId),
                JSON.stringify(d.data),
                nowIso
              );
              inserted += 1;
            } else {
              const existing = this.getRow(col, String(d.docId));
              if (!existing) {
                sql.exec(
                  'INSERT OR IGNORE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
                  col,
                  String(d.docId),
                  JSON.stringify(d.data),
                  nowIso
                );
                inserted += 1;
              }
            }
          }
          if (markMigrated) {
            sql.exec(
              'INSERT OR REPLACE INTO meta (key, val) VALUES (?, ?)',
              `migrated:${col}`,
              nowIso
            );
          }
        });

        return doJson({ ok: true, inserted, totalInput: docs.length });
      }

      if (url.pathname === '/meta-get' && request.method === 'POST') {
        const body: any = await request.json();
        const keys: string[] = Array.isArray(body?.keys)
          ? body.keys
          : body?.key
          ? [String(body.key)]
          : [];
        const values: Record<string, string | null> = {};
        for (const k of keys) {
          const rows = sql.exec('SELECT val FROM meta WHERE key = ? LIMIT 1', String(k)).toArray();
          values[String(k)] = rows.length ? String((rows[0] as any).val) : null;
        }
        return doJson({ values });
      }

      if (url.pathname === '/meta-set' && request.method === 'POST') {
        const body: any = await request.json();
        const key = String(body?.key || '').trim();
        const val = String(body?.val ?? '');
        if (key) {
          sql.exec('INSERT OR REPLACE INTO meta (key, val) VALUES (?, ?)', key, val);
        }
        return doJson({ ok: true });
      }

      if (url.pathname === '/stats' && request.method === 'GET') {
        const countRows = sql
          .exec('SELECT col, COUNT(*) AS cnt FROM docs GROUP BY col')
          .toArray() as any[];
        const counts: Record<string, number> = {};
        let totalDocs = 0;
        for (const r of countRows) {
          const c = Number(r.cnt || 0);
          counts[String(r.col)] = c;
          totalDocs += c;
        }
        const metaRows = sql.exec('SELECT key, val FROM meta').toArray() as any[];
        const meta: Record<string, string> = {};
        for (const r of metaRows) {
          meta[String(r.key)] = String(r.val);
        }
        return doJson({
          ok: true,
          totalDocs,
          databaseSizeBytes: sql.databaseSize,
          counts,
          meta,
        });
      }

      return doJson({ ok: false, error: 'Not found' }, 404);
    } catch (err: any) {
      return doJson({ ok: false, error: err?.message || 'Erreur interne Vault SQLite' }, 500);
    }
  }
}

function getVaultStub(env: any): any {
  if (!env || !env.VAULT) {
    throw new Error('Binding Durable Object VAULT (ProgramasVault) manquant dans wrangler.toml.');
  }
  const id = env.VAULT.idFromName(VAULT_SINGLETON_NAME);
  return env.VAULT.get(id);
}

async function vaultCall<T = any>(env: any, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const stub = getVaultStub(env);
  const res = await stub.fetch(`https://vault.internal${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

async function fsReadCollectionBestEffort(
  oauthToken: string,
  col: string,
  limitCount = 1000
): Promise<{
  ok: boolean;
  quotaExceeded?: boolean;
  docs: Array<{ docId: string; data: Record<string, any> }>;
  error?: string;
}> {
  if (!oauthToken) {
    return { ok: false, docs: [], error: 'Token Google absent' };
  }
  if (Date.now() < fsQuotaCooldownUntilMs) {
    return { ok: false, quotaExceeded: true, docs: [], error: 'Cooldown quota Firestore actif' };
  }
  try {
    const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${oauthToken}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: col }],
          limit: limitCount,
        },
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const isQuota = isQuotaStatus(res.status, errText);
      if (isQuota) {
        fsQuotaCooldownUntilMs = Date.now() + 5 * 60_000;
      }
      return {
        ok: false,
        quotaExceeded: isQuota,
        docs: [],
        error: isQuota ? 'Quota Firestore 429' : `HTTP ${res.status}`,
      };
    }
    const rows: any = await res.json();
    const docs: Array<{ docId: string; data: Record<string, any> }> = [];
    if (Array.isArray(rows)) {
      for (const r of rows) {
        if (r?.document) {
          const parsed = fromFsDocLocal(r.document);
          if (parsed) docs.push(parsed);
        }
      }
    }
    return { ok: true, docs };
  } catch (err: any) {
    return { ok: false, docs: [], error: err?.message || 'Erreur réseau Firestore' };
  }
}

async function fsReadSingleDocBestEffort(
  oauthToken: string,
  col: string,
  docId: string
): Promise<{ docId: string; data: Record<string, any> } | null> {
  if (!oauthToken || !docId || Date.now() < fsQuotaCooldownUntilMs) return null;
  try {
    const res = await fetch(`${FIRESTORE_BASE}/${col}/${encodeURIComponent(docId)}`, {
      headers: { Authorization: `Bearer ${oauthToken}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (isQuotaStatus(res.status, errText)) {
        fsQuotaCooldownUntilMs = Date.now() + 5 * 60_000;
      }
      return null;
    }
    const json: any = await res.json();
    return fromFsDocLocal(json);
  } catch {
    return null;
  }
}

export async function ensureCollectionMigrated(
  env: any,
  oauthToken: string,
  col: string
): Promise<{ migrated: boolean; quotaPending?: boolean }> {
  const { data: metaRes } = await vaultCall<{ values?: Record<string, string | null> }>(env, '/meta-get', {
    key: `migrated:${col}`,
  });
  if (metaRes?.values?.[`migrated:${col}`]) {
    return { migrated: true };
  }

  if (!oauthToken) {
    return { migrated: false };
  }

  const fsRes = await fsReadCollectionBestEffort(oauthToken, col, 1000);
  if (!fsRes.ok) {
    return { migrated: false, quotaPending: Boolean(fsRes.quotaExceeded) };
  }

  await vaultCall(env, '/import-batch', {
    col,
    docs: fsRes.docs,
    overwrite: false,
    markMigrated: true,
  });

  return { migrated: true };
}

export async function vaultGetDoc(
  env: any,
  oauthToken: string,
  col: string,
  docId: string
): Promise<VaultDoc | null> {
  if (!docId) return null;
  const { data } = await vaultCall<{ found?: boolean; doc?: VaultDoc | null }>(env, '/get', { col, docId });
  if (data?.found && data.doc) {
    return data.doc;
  }

  // Si absent dans SQLite et la collection n'a pas encore été migrée complètement, tenter une lecture ponctuelle best-effort depuis Firestore
  const { data: metaRes } = await vaultCall<{ values?: Record<string, string | null> }>(env, '/meta-get', {
    key: `migrated:${col}`,
  });
  if (!metaRes?.values?.[`migrated:${col}`] && oauthToken) {
    const legacy = await fsReadSingleDocBestEffort(oauthToken, col, docId);
    if (legacy) {
      await vaultCall(env, '/import-batch', {
        col,
        docs: [legacy],
        overwrite: false,
        markMigrated: false,
      });
      return legacy;
    }
  }

  return null;
}

export async function vaultListCollection(
  env: any,
  oauthToken: string,
  col: string,
  limit = 1000
): Promise<VaultDoc[]> {
  await ensureCollectionMigrated(env, oauthToken, col).catch(() => {});
  const { data } = await vaultCall<{ docs?: VaultDoc[] }>(env, '/list', { col, limit });
  return Array.isArray(data?.docs) ? data.docs : [];
}

export async function vaultQueryField(
  env: any,
  oauthToken: string,
  col: string,
  field: string,
  value: string | number | boolean,
  limit = 100
): Promise<VaultDoc[]> {
  await ensureCollectionMigrated(env, oauthToken, col).catch(() => {});
  const { data } = await vaultCall<{ docs?: VaultDoc[] }>(env, '/query', {
    col,
    field,
    value,
    limit,
  });
  return Array.isArray(data?.docs) ? data.docs : [];
}

export async function vaultQueryIn(
  env: any,
  oauthToken: string,
  col: string,
  field: string,
  values: Array<string | number>,
  limit = 100
): Promise<VaultDoc[]> {
  const cleanVals = Array.from(new Set(values.map((v) => String(v || '').trim()).filter(Boolean))).slice(0, 20);
  if (cleanVals.length === 0) return [];
  await ensureCollectionMigrated(env, oauthToken, col).catch(() => {});
  const { data } = await vaultCall<{ docs?: VaultDoc[] }>(env, '/query', {
    col,
    field,
    values: cleanVals,
    limit,
  });
  return Array.isArray(data?.docs) ? data.docs : [];
}

export async function vaultPutDoc(
  env: any,
  col: string,
  docId: string,
  docData: Record<string, any>,
  options?: { merge?: boolean; ifNotExists?: boolean }
): Promise<VaultDoc> {
  const { status, data } = await vaultCall<{
    ok?: boolean;
    alreadyExists?: boolean;
    doc?: VaultDoc;
    error?: string;
  }>(env, '/put', {
    col,
    docId,
    data: docData,
    merge: Boolean(options?.merge),
    ifNotExists: Boolean(options?.ifNotExists),
  });
  if (status === 409 || data?.alreadyExists) {
    throw new ConflictError(`Document ${col}/${docId} existe déjà.`, col, docId);
  }
  if (!data?.ok || !data.doc) {
    throw new Error(data?.error || `Erreur écriture Vault ${col}/${docId}`);
  }
  return data.doc;
}

export async function vaultDeleteDoc(env: any, col: string, docId: string): Promise<void> {
  await vaultCall(env, '/delete', { col, docId });
}

export async function vaultCommit(env: any, ops: VaultCommitOp[]): Promise<void> {
  if (!ops || ops.length === 0) return;
  const { status, data } = await vaultCall<{
    ok?: boolean;
    alreadyExists?: boolean;
    col?: string;
    docId?: string;
    error?: string;
  }>(env, '/commit', { ops });
  if (status === 409 || data?.alreadyExists) {
    throw new ConflictError(
      `Conflit atomique sur ${data?.col || ''}/${data?.docId || ''}`,
      data?.col,
      data?.docId
    );
  }
  if (!data?.ok) {
    throw new Error(data?.error || 'Erreur transaction Vault SQLite');
  }
}

export async function getVaultStorageStatus(env: any): Promise<{
  engine: 'cloudflare_sqlite';
  freeTierLimits: { storageGb: number; dailyRowReads: number };
  totalDocs: number;
  databaseSizeBytes: number;
  counts: Record<string, number>;
  migratedCollections: string[];
  pendingCollections: string[];
}> {
  const { data } = await vaultCall<{
    ok?: boolean;
    totalDocs?: number;
    databaseSizeBytes?: number;
    counts?: Record<string, number>;
    meta?: Record<string, string>;
  }>(env, '/stats');
  const meta = data?.meta || {};
  const migratedCollections: string[] = [];
  const pendingCollections: string[] = [];
  for (const col of VAULT_COLLECTIONS) {
    if (meta[`migrated:${col}`]) migratedCollections.push(col);
    else pendingCollections.push(col);
  }
  return {
    engine: 'cloudflare_sqlite',
    freeTierLimits: { storageGb: 5, dailyRowReads: 5000000 },
    totalDocs: Number(data?.totalDocs || 0),
    databaseSizeBytes: Number(data?.databaseSizeBytes || 0),
    counts: data?.counts || {},
    migratedCollections,
    pendingCollections,
  };
}

export async function migrateAllFirestoreCollectionsToVault(
  env: any,
  oauthToken: string,
  options?: { force?: boolean }
): Promise<{
  success: boolean;
  totalImported: number;
  quotaPending: boolean;
  collections: Record<string, { count: number; status: 'imported' | 'already_migrated' | 'quota_429' | 'error'; error?: string }>;
  status: Awaited<ReturnType<typeof getVaultStorageStatus>>;
}> {
  if (options?.force) {
    fsQuotaCooldownUntilMs = 0;
  }

  const { data: metaRes } = await vaultCall<{ values?: Record<string, string | null> }>(env, '/meta-get', {
    keys: VAULT_COLLECTIONS.map((c) => `migrated:${c}`),
  });
  const metaMap = metaRes?.values || {};

  const collections: Record<
    string,
    { count: number; status: 'imported' | 'already_migrated' | 'quota_429' | 'error'; error?: string }
  > = {};
  let totalImported = 0;
  let quotaPending = false;

  for (const col of VAULT_COLLECTIONS) {
    if (!options?.force && metaMap[`migrated:${col}`]) {
      collections[col] = { count: 0, status: 'already_migrated' };
      continue;
    }

    const fsRes = await fsReadCollectionBestEffort(oauthToken, col, 1000);
    if (!fsRes.ok) {
      if (fsRes.quotaExceeded) {
        quotaPending = true;
        collections[col] = { count: 0, status: 'quota_429', error: fsRes.error };
      } else {
        collections[col] = { count: 0, status: 'error', error: fsRes.error };
      }
      continue;
    }

    const { data: importRes } = await vaultCall<{ inserted?: number }>(env, '/import-batch', {
      col,
      docs: fsRes.docs,
      overwrite: false,
      markMigrated: true,
    });
    const inserted = Number(importRes?.inserted ?? fsRes.docs.length);
    totalImported += inserted;
    collections[col] = { count: fsRes.docs.length, status: 'imported' };
  }

  const status = await getVaultStorageStatus(env);
  return {
    success: true,
    totalImported,
    quotaPending,
    collections,
    status,
  };
}
