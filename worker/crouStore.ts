import { DurableObject } from 'cloudflare:workers';

export const VAULT_COLLECTIONS = [
  'crou_dishes',
  'students',
  'student_directory',
  'email_directory',
  'tickets',
  'ticket_scans',
  'payment_claims',
  'dexpay_orders',
  'jeko_orders',
  'daily_ledgers',
  'daily_archives',
  'fraud_logs',
  'fcm_tokens',
  'app_settings',
  'admins',
  'push_campaigns',
  'canteens',
  'vault_backups',
  'mystery_seasons',
  'mystery_season_vaults',
  'mystery_season_votes',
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
      CREATE INDEX IF NOT EXISTS idx_docs_col_updated ON docs(col, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_docs_fbuid ON docs(col, json_extract(data_json, '$.firebaseUid'));
      CREATE INDEX IF NOT EXISTS idx_docs_student_mat ON docs(col, json_extract(data_json, '$.studentMatricule'));
      CREATE INDEX IF NOT EXISTS idx_docs_matricule ON docs(col, json_extract(data_json, '$.matricule'));
      CREATE INDEX IF NOT EXISTS idx_docs_tx_to ON docs(col, json_extract(data_json, '$.transferredTo'));
      CREATE INDEX IF NOT EXISTS idx_docs_email ON docs(col, json_extract(data_json, '$.email'));
      CREATE INDEX IF NOT EXISTS idx_docs_season_id ON docs(col, json_extract(data_json, '$.seasonId'));
      CREATE INDEX IF NOT EXISTS idx_docs_claimed_at ON docs(col, json_extract(data_json, '$.claimedAt'));
      CREATE INDEX IF NOT EXISTS idx_docs_scanned_at ON docs(col, json_extract(data_json, '$.scannedAt'));
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        val TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_sale_keys (
        sale_key TEXT PRIMARY KEY,
        date_str TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_scan_keys (
        date_str TEXT NOT NULL,
        ticket_serial TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (date_str, ticket_serial)
      );
    `);
    this.schemaReady = true;
  }

  private canonicalizeEmailLocal(raw?: string): string {
    const lower = String(raw || '').trim().toLowerCase();
    const atIdx = lower.indexOf('@');
    if (atIdx <= 0) return lower;
    let local = lower.slice(0, atIdx);
    let domain = lower.slice(atIdx + 1).trim();
    if (domain === 'googlemail.com') domain = 'gmail.com';
    if (domain === 'gmail.com') {
      local = local.split('+')[0].replace(/\./g, '');
    } else {
      const plusIdx = local.indexOf('+');
      if (plusIdx > 0) local = local.slice(0, plusIdx);
    }
    return `${local}@${domain}`;
  }

  private normMatAlphaNumLocal(m?: string): string {
    return String(m || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .replace(/^0+/, '');
  }

  private normalizePhoneTailLocal(raw: string, length = 10): string {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    return digits.length > length ? digits.slice(-length) : digits;
  }

  private escapeSqlLike(raw: string): string {
    return String(raw || '').replace(/[\\%_]/g, '\\$&');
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
        const lim = Math.max(1, Math.min(25000, Number(body?.limit || 1000)));
        const offset = Math.max(0, Math.floor(Number(body?.offset || 0)));
        if (!col) return doJson({ docs: [] });
        const rows = sql
          .exec(
            'SELECT doc_id, data_json, updated_at FROM docs WHERE col = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?',
            col,
            lim,
            offset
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
        const lim = Math.max(1, Math.min(5000, Number(body?.limit || 100)));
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

      if (url.pathname === '/find-student-by-email' && request.method === 'POST') {
        const body: any = await request.json();
        const canonEmail = this.canonicalizeEmailLocal(String(body?.canonicalEmail || ''));
        const excludeDocId = String(body?.excludeDocId || '').trim();
        if (!canonEmail || !canonEmail.includes('@')) return doJson({ doc: null });

        // Fast exact-lowercase check via email index first
        const exactRows = sql
          .exec(
            "SELECT doc_id, data_json, updated_at FROM docs WHERE col = 'students' AND LOWER(json_extract(data_json, '$.email')) = ? LIMIT 10",
            canonEmail
          )
          .toArray() as any[];
        for (const r of exactRows) {
          if (excludeDocId && String(r.doc_id) === excludeDocId) continue;
          try {
            return doJson({
              doc: {
                docId: String(r.doc_id),
                data: JSON.parse(String(r.data_json || '{}')),
                updatedAt: String(r.updated_at || ''),
              },
            });
          } catch {}
        }

        // Fallback canonical match inside SQLite without transferring all students
        const domain = canonEmail.split('@')[1] || '';
        const domainLike = domain === 'gmail.com' ? '%@%mail.com' : `%@${this.escapeSqlLike(domain)}`;
        const candidateRows = sql
          .exec(
            "SELECT doc_id, json_extract(data_json, '$.email') AS em FROM docs WHERE col = 'students' AND LOWER(json_extract(data_json, '$.email')) LIKE ? ESCAPE '\\'",
            domainLike
          )
          .toArray() as any[];
        for (const r of candidateRows) {
          const docId = String(r.doc_id || '');
          if (excludeDocId && docId === excludeDocId) continue;
          if (this.canonicalizeEmailLocal(String(r.em || '')) === canonEmail) {
            const full = this.getRow('students', docId);
            if (full) return doJson({ doc: full });
          }
        }
        return doJson({ doc: null });
      }

      if (url.pathname === '/find-student-by-alpha-mat' && request.method === 'POST') {
        const body: any = await request.json();
        const targetAlpha = this.normMatAlphaNumLocal(String(body?.alphaMat || ''));
        if (!targetAlpha) return doJson({ doc: null });

        const rows = sql
          .exec(
            "SELECT col, doc_id, json_extract(data_json, '$.matricule') AS mat FROM docs WHERE col IN ('students', 'student_directory')"
          )
          .toArray() as any[];
        for (const r of rows) {
          const matNorm = this.normMatAlphaNumLocal(String(r.mat || r.doc_id || ''));
          if (matNorm === targetAlpha) {
            const full = this.getRow(String(r.col), String(r.doc_id));
            if (full) return doJson({ doc: full });
          }
        }
        return doJson({ doc: null });
      }

      if (url.pathname === '/find-student-by-ticket' && request.method === 'POST') {
        const body: any = await request.json();
        const serial = String(body?.ticketSerial || '').trim().toUpperCase();
        if (!serial) return doJson({ doc: null, ticket: null });

        const likePattern = `%${this.escapeSqlLike(serial)}%`;
        const rows = sql
          .exec(
            "SELECT doc_id, data_json, updated_at FROM docs WHERE col = 'students' AND UPPER(data_json) LIKE ? ESCAPE '\\' LIMIT 20",
            likePattern
          )
          .toArray() as any[];
        for (const r of rows) {
          try {
            const data = JSON.parse(String(r.data_json || '{}'));
            const list = Array.isArray(data.savedTickets) ? data.savedTickets : [];
            const match = list.find(
              (t: any) =>
                String(t?.ticketNumber || '').trim().toUpperCase() === serial ||
                String(t?.id || '').trim().toUpperCase() === serial
            );
            if (match) {
              return doJson({
                doc: {
                  docId: String(r.doc_id),
                  data,
                  updatedAt: String(r.updated_at || ''),
                },
                ticket: match,
              });
            }
          } catch {}
        }
        return doJson({ doc: null, ticket: null });
      }

      if (url.pathname === '/find-student-by-phone' && request.method === 'POST') {
        const body: any = await request.json();
        const tail10 = String(body?.tail10 || '').trim();
        const tail8 = String(body?.tail8 || '').trim();
        const explicitMat = String(body?.explicitMatricule || '').trim().toUpperCase();

        if (explicitMat) {
          const byMatRows = sql
            .exec(
              "SELECT doc_id, data_json, updated_at FROM docs WHERE col = 'students' AND (UPPER(doc_id) = ? OR UPPER(json_extract(data_json, '$.matricule')) = ?) LIMIT 3",
              explicitMat,
              explicitMat
            )
            .toArray() as any[];
          for (const r of byMatRows) {
            try {
              const data = JSON.parse(String(r.data_json || '{}'));
              const sp = String(data?.phone || '');
              const phoneOk =
                (tail10.length === 10 && this.normalizePhoneTailLocal(sp, 10) === tail10) ||
                (tail8.length === 8 && this.normalizePhoneTailLocal(sp, 8) === tail8);
              return doJson({
                found: true,
                phoneMismatch: !phoneOk,
                doc: phoneOk
                  ? { docId: String(r.doc_id), data, updatedAt: String(r.updated_at || '') }
                  : null,
              });
            } catch {}
          }
          return doJson({ found: false, phoneMismatch: false, doc: null });
        }

        const rows = sql
          .exec(
            "SELECT doc_id, json_extract(data_json, '$.phone') AS ph FROM docs WHERE col = 'students' AND json_extract(data_json, '$.phone') IS NOT NULL"
          )
          .toArray() as any[];

        let matchDocId10 = '';
        let matchDocId8 = '';
        for (const r of rows) {
          const ph = String(r.ph || '');
          if (!ph) continue;
          if (!matchDocId10 && tail10.length === 10 && this.normalizePhoneTailLocal(ph, 10) === tail10) {
            matchDocId10 = String(r.doc_id);
            break;
          }
          if (!matchDocId8 && tail8.length === 8 && this.normalizePhoneTailLocal(ph, 8) === tail8) {
            matchDocId8 = String(r.doc_id);
          }
        }

        const targetDocId = matchDocId10 || matchDocId8;
        if (!targetDocId) return doJson({ found: false, phoneMismatch: false, doc: null });
        const full = this.getRow('students', targetDocId);
        return doJson({ found: Boolean(full), phoneMismatch: false, doc: full });
      }

      if (url.pathname === '/list-students-summary' && request.method === 'POST') {
        const body: any = await request.json();
        const lim = Math.max(1, Math.min(25000, Number(body?.limit || 25000)));
        const offset = Math.max(0, Math.floor(Number(body?.offset || 0)));
        const query = String(body?.query || '').trim().toLowerCase();
        const includeTodayDateFr = String(body?.includeTodayDateFr || '').trim();
        const includeTicketsMode = body?.includeTicketsMode === 'none' ? 'none' : 'active';

        const rows = sql
          .exec("SELECT doc_id, data_json, updated_at FROM docs WHERE col = 'students' ORDER BY updated_at DESC")
          .toArray() as any[];

        const byMat = new Map<string, any>();
        const getActivityTs = (s: Record<string, any>) =>
          Math.max(
            Date.parse(String(s?.lastSync || '')) || 0,
            Date.parse(String(s?.lastLogin || '')) || 0,
            Date.parse(String(s?.createdAt || '')) || 0
          );

        for (const r of rows) {
          let data: Record<string, any>;
          try {
            data = JSON.parse(String(r.data_json || '{}'));
          } catch {
            continue;
          }
          const docId = String(r.doc_id);
          const mat = String(data.matricule || docId).trim().toUpperCase();
          const rawTickets: any[] = Array.isArray(data.savedTickets) ? data.savedTickets : [];

          const ticketMap = new Map<string, any>();
          for (const t of rawTickets) {
            if (!t || (!t.ticketNumber && !t.id)) continue;
            const k = String(t.ticketNumber || t.id).trim().toUpperCase();
            const prevT = ticketMap.get(k);
            if (!prevT) {
              ticketMap.set(k, t);
            } else if (t.status === 'used' && prevT.status !== 'used') {
              ticketMap.set(k, { ...prevT, ...t, status: 'used' });
            }
          }

          const dedupTickets = Array.from(ticketMap.values());
          const cleanPhoto =
            typeof data.photoURL === 'string' &&
            (data.photoURL.startsWith('http://') ||
              data.photoURL.startsWith('https://') ||
              (data.photoURL.startsWith('data:image/') && data.photoURL.length <= 24000))
              ? data.photoURL
              : undefined;

          const entry: Record<string, any> = {
            uid: data.uid || docId,
            ...(data.firebaseUid ? { firebaseUid: data.firebaseUid } : {}),
            ...(data.authProvider ? { authProvider: data.authProvider } : {}),
            matricule: mat,
            displayName: String(data.displayName || `Étudiant ${docId}`),
            email: String(data.email || ''),
            phone: String(data.phone || ''),
            campus: String(data.campus || 'Campus UPGC Korhogo'),
            ...(data.nfcTagId ? { nfcTagId: String(data.nfcTagId) } : {}),
            ...(data.nfcUpdatedAt ? { nfcUpdatedAt: String(data.nfcUpdatedAt) } : {}),
            ...(data.nfcP2pEnabled !== undefined ? { nfcP2pEnabled: Boolean(data.nfcP2pEnabled) } : {}),
            ...(data.nfcP2pUpdatedAt ? { nfcP2pUpdatedAt: String(data.nfcP2pUpdatedAt) } : {}),
            ...(cleanPhoto ? { photoURL: cleanPhoto } : {}),
            university: String(data.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
            role: data.role || 'student',
            balance: Number(data.balance || 0),
            isBlocked: Boolean(data.isBlocked),
            ...(data.blockedReason ? { blockedReason: data.blockedReason } : {}),
            ...(data.blockedAt ? { blockedAt: data.blockedAt } : {}),
            pinFails: Number(data.pinFails || 0),
            pinHash: data.pinHash ? 'SET' : undefined,
            pinSalt: data.pinSalt ? 'SET' : undefined,
            createdAt: data.createdAt || undefined,
            lastLogin: data.lastLogin || undefined,
            lastSync: data.lastSync || r.updated_at || undefined,
            _rawTickets: dedupTickets,
          };

          const prev = byMat.get(mat);
          if (!prev) {
            byMat.set(mat, entry);
          } else {
            const combined = new Map<string, any>();
            for (const t of [...(prev._rawTickets || []), ...dedupTickets]) {
              const k = String(t.ticketNumber || t.id).trim().toUpperCase();
              const ex = combined.get(k);
              if (!ex || (t.status === 'used' && ex.status !== 'used')) {
                combined.set(k, t);
              }
            }
            const newer = getActivityTs(entry) >= getActivityTs(prev) ? entry : prev;
            const older = newer === entry ? prev : entry;
            byMat.set(mat, {
              ...older,
              ...newer,
              photoURL: newer.photoURL || older.photoURL,
              _rawTickets: Array.from(combined.values()),
            });
          }
        }

        let totalBlocked = 0;
        let totalValidTicketsInAccounts = 0;
        const normalizedAll: any[] = [];

        for (const item of byMat.values()) {
          const allT: any[] = item._rawTickets || [];
          delete item._rawTickets;
          let validCnt = 0;
          let usedCnt = 0;
          const keptTickets: any[] = [];
          for (const t of allT) {
            if (t?.status === 'used') {
              usedCnt += 1;
              if (
                includeTicketsMode === 'active' &&
                includeTodayDateFr &&
                String(t?.date || '') === includeTodayDateFr
              ) {
                keptTickets.push(t);
              }
            } else if (t?.status !== 'cancelled') {
              validCnt += 1;
              if (includeTicketsMode === 'active') {
                keptTickets.push(t);
              }
            }
          }
          if (item.isBlocked) totalBlocked += 1;
          totalValidTicketsInAccounts += validCnt;

          item.ticketCounts = { valid: validCnt, used: usedCnt, total: allT.length };
          item.savedTickets = keptTickets;
          normalizedAll.push(item);
        }

        normalizedAll.sort((a, b) => getActivityTs(b) - getActivityTs(a));

        const filtered = query
          ? normalizedAll.filter(
              (s) =>
                String(s.matricule || '').toLowerCase().includes(query) ||
                String(s.displayName || '').toLowerCase().includes(query) ||
                String(s.email || '').toLowerCase().includes(query)
            )
          : normalizedAll;

        const sliced = filtered.slice(offset, offset + lim);
        return doJson({
          ok: true,
          students: sliced,
          totalStudents: normalizedAll.length,
          matchedCount: filtered.length,
          totalBlocked,
          totalValidTicketsInAccounts,
        });
      }

      if (url.pathname === '/daily-report-metrics' && request.method === 'POST') {
        const body: any = await request.json();
        const todayIso = String(body?.todayIso || '').trim();
        const todayFr = String(body?.todayFr || '').trim();
        if (!todayIso) return doJson({ ok: false, error: 'todayIso requis' }, 400);

        const isoLike = `${this.escapeSqlLike(todayIso)}%`;
        const frLike = todayFr ? `${this.escapeSqlLike(todayFr)}%` : isoLike;

        const stuRow = sql
          .exec("SELECT COUNT(*) AS cnt FROM docs WHERE col = 'students'")
          .toArray()[0] as any;
        const totalStudents = Number(stuRow?.cnt || 0);

        const claimRows = sql
          .exec(
            "SELECT data_json FROM docs WHERE col = 'payment_claims' AND json_extract(data_json, '$.claimedAt') LIKE ? ESCAPE '\\'",
            isoLike
          )
          .toArray() as any[];

        let ticketsSoldToday = 0;
        let revenueTodayFcfa = 0;
        for (const r of claimRows) {
          try {
            const d = JSON.parse(String(r.data_json || '{}'));
            const issued = Array.isArray(d.issuedTicketNumbers) ? d.issuedTicketNumbers.length : 0;
            ticketsSoldToday += issued;
            revenueTodayFcfa += issued * 200;
          } catch {}
        }

        const scanRow = sql
          .exec(
            "SELECT COUNT(*) AS cnt FROM docs WHERE col = 'ticket_scans' AND (json_extract(data_json, '$.scannedAt') LIKE ? ESCAPE '\\' OR json_extract(data_json, '$.usedAt') LIKE ? ESCAPE '\\' OR json_extract(data_json, '$.timestamp') LIKE ? ESCAPE '\\')",
            isoLike,
            isoLike,
            isoLike
          )
          .toArray()[0] as any;
        const ticketsScannedToday = Number(scanRow?.cnt || 0);

        const fraudRow = sql
          .exec(
            "SELECT COUNT(*) AS cnt FROM docs WHERE col = 'fraud_logs' AND (json_extract(data_json, '$.timestamp') LIKE ? ESCAPE '\\' OR json_extract(data_json, '$.timestamp') LIKE ? ESCAPE '\\' OR json_extract(data_json, '$.createdAt') LIKE ? ESCAPE '\\')",
            isoLike,
            frLike,
            isoLike
          )
          .toArray()[0] as any;
        const fraudAlertsToday = Number(fraudRow?.cnt || 0);

        return doJson({
          ok: true,
          totalStudents,
          ticketsSoldToday,
          revenueTodayFcfa,
          ticketsScannedToday,
          fraudAlertsToday,
        });
      }

      if (url.pathname === '/mystery-vote-counts' && request.method === 'POST') {
        const body: any = await request.json();
        const seasonId = String(body?.seasonId || '').trim();
        if (!seasonId) return doJson({ counts: [0, 0, 0] });

        const rows = sql
          .exec(
            "SELECT CAST(json_extract(data_json, '$.slotIndex') AS INTEGER) AS slot_idx, COUNT(*) AS cnt FROM docs WHERE col = 'mystery_season_votes' AND json_extract(data_json, '$.seasonId') = ? GROUP BY slot_idx",
            seasonId
          )
          .toArray() as any[];

        const counts = [0, 0, 0];
        for (const r of rows) {
          const slot = Number(r.slot_idx);
          if (slot === 0 || slot === 1 || slot === 2) {
            counts[slot] = Number(r.cnt || 0);
          }
        }
        return doJson({ counts });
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

      if (url.pathname === '/ledger-sale-atomic' && request.method === 'POST') {
        const body: any = await request.json();
        const dateStr = String(body?.dateStr || '').trim();
        const formattedDate = String(body?.formattedDate || dateStr).trim();
        const saleKey = String(body?.saleKey || '').trim();
        const quantity = Math.max(1, Math.min(500, Math.floor(Number(body?.quantity || 1))));
        const unitPrice = Math.max(0, Math.round(Number(body?.unitPrice ?? 200)));
        const isAdminGrant = Boolean(body?.isAdminGrant);
        if (!dateStr) return doJson({ ok: false, error: 'dateStr requis' }, 400);

        const nowIso = new Date().toISOString();
        let duplicate = false;
        let savedLedger: Record<string, any> = {};

        this.ctx.storage.transactionSync(() => {
          if (saleKey) {
            const seenSale = sql
              .exec('SELECT sale_key FROM ledger_sale_keys WHERE sale_key = ? LIMIT 1', saleKey)
              .toArray();
            if (seenSale.length > 0) {
              duplicate = true;
              const cur = this.getRow('daily_ledgers', dateStr);
              savedLedger = cur?.data || {};
              return;
            }
            sql.exec(
              'INSERT INTO ledger_sale_keys (sale_key, date_str, created_at) VALUES (?, ?, ?)',
              saleKey,
              dateStr,
              nowIso
            );
          }

          const existing = this.getRow('daily_ledgers', dateStr);
          const prev = existing?.data || {};
          const prevServed = Array.isArray(prev.servedTickets) ? prev.servedTickets : [];
          const prevPaid = Number(
            prev.paidTicketsSold !== undefined ? prev.paidTicketsSold : prev.totalTicketsSold || 0
          );
          const prevGranted = Number(prev.adminGrantedTickets || 0);

          savedLedger = {
            date: dateStr,
            formattedDate: prev.formattedDate || formattedDate,
            shiftOpenedAt: prev.shiftOpenedAt || null,
            totalTicketsSold: Number(prev.totalTicketsSold || 0) + quantity,
            paidTicketsSold: prevPaid + (isAdminGrant ? 0 : quantity),
            adminGrantedTickets: prevGranted + (isAdminGrant ? quantity : 0),
            mealsValidated: Number(prev.mealsValidated || 0),
            ticketsInCirculation: Number(prev.ticketsInCirculation || 0) + quantity,
            revenueCollected: Number(prev.revenueCollected || 0) + (isAdminGrant ? 0 : quantity * unitPrice),
            servedTickets: prevServed,
            updatedAt: nowIso,
          };

          sql.exec(
            'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
            'daily_ledgers',
            dateStr,
            JSON.stringify(savedLedger),
            nowIso
          );
        });

        return doJson({ ok: true, duplicate, ledger: savedLedger });
      }

      if (url.pathname === '/ledger-scan-atomic' && request.method === 'POST') {
        const body: any = await request.json();
        const dateStr = String(body?.dateStr || '').trim();
        const formattedDate = String(body?.formattedDate || dateStr).trim();
        const ticket = body?.ticket && typeof body.ticket === 'object' ? body.ticket : {};
        const serial = String(ticket.ticketNumber || ticket.id || '').trim().toUpperCase();
        const displayTime = String(body?.displayTime || ticket.usedTime || '').trim();
        if (!dateStr || !serial) return doJson({ ok: false, error: 'dateStr/serial requis' }, 400);

        const nowIso = new Date().toISOString();
        let duplicate = false;
        let savedLedger: Record<string, any> = {};

        this.ctx.storage.transactionSync(() => {
          const seenScan = sql
            .exec(
              'SELECT ticket_serial FROM ledger_scan_keys WHERE date_str = ? AND ticket_serial = ? LIMIT 1',
              dateStr,
              serial
            )
            .toArray();
          const existing = this.getRow('daily_ledgers', dateStr);
          const prev = existing?.data || {};
          const prevServed: any[] = Array.isArray(prev.servedTickets) ? prev.servedTickets : [];

          if (seenScan.length > 0 || prevServed.some((s) => String(s?.ticketNumber || '').toUpperCase() === serial)) {
            duplicate = true;
            if (seenScan.length === 0) {
              sql.exec(
                'INSERT OR IGNORE INTO ledger_scan_keys (date_str, ticket_serial, created_at) VALUES (?, ?, ?)',
                dateStr,
                serial,
                nowIso
              );
            }
            savedLedger = prev;
            return;
          }

          sql.exec(
            'INSERT INTO ledger_scan_keys (date_str, ticket_serial, created_at) VALUES (?, ?, ?)',
            dateStr,
            serial,
            nowIso
          );

          const nextServed = [
            {
              ticketNumber: serial,
              studentMatricule: String(ticket.studentMatricule || ''),
              studentName: String(ticket.studentName || 'Étudiant UPGC'),
              dishName: String(ticket.dishName || 'Ticket Repas CROU'),
              validationTime: displayTime || nowIso.slice(11, 19),
              price: Number(ticket.price ?? 200),
            },
            ...prevServed,
          ].slice(0, 500);

          savedLedger = {
            date: dateStr,
            formattedDate: prev.formattedDate || formattedDate,
            shiftOpenedAt: prev.shiftOpenedAt || null,
            totalTicketsSold: Number(prev.totalTicketsSold || 0),
            paidTicketsSold: Number(
              prev.paidTicketsSold !== undefined ? prev.paidTicketsSold : prev.totalTicketsSold || 0
            ),
            adminGrantedTickets: Number(prev.adminGrantedTickets || 0),
            mealsValidated: Math.max(Number(prev.mealsValidated || 0) + 1, nextServed.length),
            ticketsInCirculation: Math.max(0, Number(prev.ticketsInCirculation || 0) - 1),
            revenueCollected: Number(prev.revenueCollected || 0),
            servedTickets: nextServed,
            updatedAt: nowIso,
          };

          sql.exec(
            'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
            'daily_ledgers',
            dateStr,
            JSON.stringify(savedLedger),
            nowIso
          );
        });

        return doJson({ ok: true, duplicate, ledger: savedLedger });
      }

      if (url.pathname === '/ledger-archive-atomic' && request.method === 'POST') {
        const body: any = await request.json();
        const dateStr = String(body?.dateStr || '').trim();
        const formattedDate = String(body?.formattedDate || dateStr).trim();
        if (!dateStr) return doJson({ ok: false, error: 'dateStr requis' }, 400);

        const nowIso = new Date().toISOString();
        let archived: Record<string, any> = {};
        let fresh: Record<string, any> = {};

        this.ctx.storage.transactionSync(() => {
          const curDoc = this.getRow('daily_ledgers', dateStr);
          const current = curDoc?.data || {
            date: dateStr,
            formattedDate,
            totalTicketsSold: 0,
            paidTicketsSold: 0,
            adminGrantedTickets: 0,
            mealsValidated: 0,
            ticketsInCirculation: 0,
            revenueCollected: 0,
            servedTickets: [],
          };
          archived = { ...current, closedAt: nowIso };
          fresh = {
            date: dateStr,
            formattedDate,
            shiftOpenedAt: nowIso,
            totalTicketsSold: 0,
            paidTicketsSold: 0,
            adminGrantedTickets: 0,
            mealsValidated: 0,
            ticketsInCirculation: 0,
            revenueCollected: 0,
            servedTickets: [],
            updatedAt: nowIso,
          };
          sql.exec(
            'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
            'daily_archives',
            `${dateStr}_${Date.now()}`,
            JSON.stringify(archived),
            nowIso
          );
          sql.exec(
            'INSERT OR REPLACE INTO docs (col, doc_id, data_json, updated_at) VALUES (?, ?, ?, ?)',
            'daily_ledgers',
            dateStr,
            JSON.stringify(fresh),
            nowIso
          );
          sql.exec('DELETE FROM ledger_scan_keys WHERE date_str = ?', dateStr);
        });

        return doJson({ ok: true, ledger: fresh, archived });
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

export async function vaultLedgerSaleAtomic(
  env: any,
  params: {
    dateStr: string;
    formattedDate: string;
    saleKey?: string;
    quantity: number;
    unitPrice?: number;
    isAdminGrant?: boolean;
  }
): Promise<{ ledger: Record<string, any>; duplicate: boolean } | null> {
  try {
    const { data } = await vaultCall<{ ok?: boolean; duplicate?: boolean; ledger?: Record<string, any> }>(
      env,
      '/ledger-sale-atomic',
      params
    );
    if (!data?.ok || !data.ledger) return null;
    return { ledger: data.ledger, duplicate: Boolean(data.duplicate) };
  } catch {
    return null;
  }
}

export async function vaultLedgerScanAtomic(
  env: any,
  params: {
    dateStr: string;
    formattedDate: string;
    ticket: Record<string, any>;
    displayTime?: string;
  }
): Promise<{ ledger: Record<string, any>; duplicate: boolean } | null> {
  try {
    const { data } = await vaultCall<{ ok?: boolean; duplicate?: boolean; ledger?: Record<string, any> }>(
      env,
      '/ledger-scan-atomic',
      params
    );
    if (!data?.ok || !data.ledger) return null;
    return { ledger: data.ledger, duplicate: Boolean(data.duplicate) };
  } catch {
    return null;
  }
}

export async function vaultLedgerArchiveAtomic(
  env: any,
  params: { dateStr: string; formattedDate: string }
): Promise<{ ledger: Record<string, any>; archived: Record<string, any> } | null> {
  try {
    const { data } = await vaultCall<{
      ok?: boolean;
      ledger?: Record<string, any>;
      archived?: Record<string, any>;
    }>(env, '/ledger-archive-atomic', params);
    if (!data?.ok || !data.ledger) return null;
    return { ledger: data.ledger, archived: data.archived || {} };
  } catch {
    return null;
  }
}

export async function vaultFindStudentByCanonicalEmail(
  env: any,
  oauthToken: string,
  canonicalEmail: string,
  excludeDocId?: string
): Promise<VaultDoc | null> {
  await ensureCollectionMigrated(env, oauthToken, 'students').catch(() => {});
  const { data } = await vaultCall<{ doc?: VaultDoc | null }>(env, '/find-student-by-email', {
    canonicalEmail,
    excludeDocId,
  });
  return data?.doc || null;
}

export async function vaultFindStudentByAlphaMatricule(
  env: any,
  oauthToken: string,
  alphaMat: string
): Promise<VaultDoc | null> {
  await ensureCollectionMigrated(env, oauthToken, 'students').catch(() => {});
  const { data } = await vaultCall<{ doc?: VaultDoc | null }>(env, '/find-student-by-alpha-mat', {
    alphaMat,
  });
  return data?.doc || null;
}

export async function vaultFindStudentByTicketSerial(
  env: any,
  oauthToken: string,
  ticketSerial: string
): Promise<{ doc: VaultDoc | null; ticket: Record<string, any> | null }> {
  await ensureCollectionMigrated(env, oauthToken, 'students').catch(() => {});
  const { data } = await vaultCall<{ doc?: VaultDoc | null; ticket?: Record<string, any> | null }>(
    env,
    '/find-student-by-ticket',
    { ticketSerial }
  );
  return { doc: data?.doc || null, ticket: data?.ticket || null };
}

export async function vaultFindStudentByPhone(
  env: any,
  tail10: string,
  tail8: string,
  explicitMatricule?: string
): Promise<{ found: boolean; phoneMismatch: boolean; doc: VaultDoc | null }> {
  const { data } = await vaultCall<{ found?: boolean; phoneMismatch?: boolean; doc?: VaultDoc | null }>(
    env,
    '/find-student-by-phone',
    { tail10, tail8, explicitMatricule }
  );
  return {
    found: Boolean(data?.found),
    phoneMismatch: Boolean(data?.phoneMismatch),
    doc: data?.doc || null,
  };
}

export async function vaultListStudentsSummary(
  env: any,
  oauthToken: string,
  options?: {
    limit?: number;
    offset?: number;
    query?: string;
    includeTodayDateFr?: string;
    includeTicketsMode?: 'active' | 'none';
  }
): Promise<{
  students: Record<string, any>[];
  totalStudents: number;
  matchedCount: number;
  totalBlocked: number;
  totalValidTicketsInAccounts: number;
}> {
  await ensureCollectionMigrated(env, oauthToken, 'students').catch(() => {});
  const { data } = await vaultCall<{
    students?: Record<string, any>[];
    totalStudents?: number;
    matchedCount?: number;
    totalBlocked?: number;
    totalValidTicketsInAccounts?: number;
  }>(env, '/list-students-summary', options || {});
  return {
    students: Array.isArray(data?.students) ? data.students : [],
    totalStudents: Number(data?.totalStudents || 0),
    matchedCount: Number(data?.matchedCount || 0),
    totalBlocked: Number(data?.totalBlocked || 0),
    totalValidTicketsInAccounts: Number(data?.totalValidTicketsInAccounts || 0),
  };
}

export async function vaultGetDailyReportMetrics(
  env: any,
  todayIso: string,
  todayFr: string
): Promise<{
  totalStudents: number;
  ticketsSoldToday: number;
  revenueTodayFcfa: number;
  ticketsScannedToday: number;
  fraudAlertsToday: number;
}> {
  const { data } = await vaultCall<{
    totalStudents?: number;
    ticketsSoldToday?: number;
    revenueTodayFcfa?: number;
    ticketsScannedToday?: number;
    fraudAlertsToday?: number;
  }>(env, '/daily-report-metrics', { todayIso, todayFr });
  return {
    totalStudents: Number(data?.totalStudents || 0),
    ticketsSoldToday: Number(data?.ticketsSoldToday || 0),
    revenueTodayFcfa: Number(data?.revenueTodayFcfa || 0),
    ticketsScannedToday: Number(data?.ticketsScannedToday || 0),
    fraudAlertsToday: Number(data?.fraudAlertsToday || 0),
  };
}

export async function vaultGetMysteryVoteCounts(
  env: any,
  seasonId: string
): Promise<[number, number, number]> {
  const { data } = await vaultCall<{ counts?: number[] }>(env, '/mystery-vote-counts', { seasonId });
  const c = Array.isArray(data?.counts) ? data.counts : [0, 0, 0];
  return [Number(c[0] || 0), Number(c[1] || 0), Number(c[2] || 0)];
}
