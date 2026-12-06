import firebaseConfig from '../../firebase-applet-config.json';
import { UserProfile, MealTicket, Dish } from '../types';
import { getFirebaseIdToken } from './firebaseAuthClient';

const config = firebaseConfig as any;
const BASE_URL = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/${config.firestoreDatabaseId || '(default)'}/documents`;
const API_KEY = config.apiKey;

export class FirestoreQuotaError extends Error {
  status = 429;
  constructor(message = 'Quota quotidien de lecture Firestore atteint (429 RESOURCE_EXHAUSTED).') {
    super(message);
    this.name = 'FirestoreQuotaError';
  }
}

let lastQuotaExceededAt: number | null = null;

export function markFirestoreQuotaExceeded(source = 'firestore'): void {
  lastQuotaExceededAt = Date.now();
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('crou:firestore-quota', { detail: { source, at: lastQuotaExceededAt } }));
    }
  } catch {}
}

export function getLastQuotaExceededAt(): number | null {
  return lastQuotaExceededAt;
}

export function isQuotaExceededResponse(status: number, text = ''): boolean {
  const up = (text || '').toUpperCase();
  return status === 429 || up.includes('RESOURCE_EXHAUSTED') || up.includes('QUOTA EXCEEDED');
}

async function buildRestHeaders(includeJsonContentType: boolean = true): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  try {
    const idToken = await getFirebaseIdToken();
    if (idToken) {
      headers['Authorization'] = `Bearer ${idToken}`;
    }
  } catch {}
  return headers;
}

/**
 * Convertit un champ typé Firestore REST ({ stringValue: 'x' }) en valeur JavaScript pure
 */
export function fromFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const values = val.arrayValue?.values || [];
    return values.map(fromFirestoreRestValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const res: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      res[k] = fromFirestoreRestValue(v);
    }
    return res;
  }
  return val;
}

/**
 * Convertit une valeur JavaScript en format typé Firestore REST
 */
export function toFirestoreRestValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: val.toString() };
    return { doubleValue: val };
  }
  if (typeof val === 'boolean') return { booleanValue: val };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map(toFirestoreRestValue)
      }
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = toFirestoreRestValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreRestDoc(doc: any): any {
  if (!doc || !doc.fields) return null;
  const res: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    res[k] = fromFirestoreRestValue(v);
  }
  return res;
}

export function toFirestoreRestFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreRestValue(v);
    }
  }
  return fields;
}

/**
 * Récupère un étudiant via l'API REST officielle Firestore (HTTPS direct sans WebSocket/WebChannel)
 * Teste le matricule exact, sans zéro initial et avec zéro initial.
 */
export async function fetchStudentRest(matricule: string): Promise<(UserProfile & { passwordHash?: string }) | null> {
  const clean = (matricule || '').trim().toUpperCase();
  if (!clean) return null;

  const unpadded = clean.replace(/^0+/, '');
  const zeroPadded = '0' + unpadded;
  const candidates = Array.from(new Set([clean, unpadded, zeroPadded]));

  for (const cand of candidates) {
    try {
      const url = `${BASE_URL}/students/${encodeURIComponent(cand)}?key=${API_KEY}`;
      const res = await fetch(url, { method: 'GET', cache: 'no-store', headers: await buildRestHeaders(false) });
      if (res.status === 429) {
        markFirestoreQuotaExceeded('student');
        throw new FirestoreQuotaError();
      }
      if (res.ok) {
        const docJson = await res.json();
        const data = fromFirestoreRestDoc(docJson);
        if (data && (data.matricule || data.uid)) {
          return {
            uid: data.uid || cand,
            matricule: data.matricule || cand,
            displayName: data.displayName || `Étudiant (${cand})`,
            email: data.email || `${cand.toLowerCase()}@upgc.ci`,
            role: data.role || 'student',
            balance: typeof data.balance === 'number' ? data.balance : 0,
            savedTickets: Array.isArray(data.savedTickets) ? data.savedTickets : [],
            university: data.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
            campus: data.campus || 'Campus UPGC Korhogo',
            phone: data.phone || '',
            passwordHash: data.passwordHash,
            isBlocked: Boolean(data.isBlocked),
            blockedReason: data.blockedReason || undefined,
            blockedAt: data.blockedAt || undefined,
            pinSalt: data.pinSalt || undefined,
            pinHash: data.pinHash || undefined,
            pinFails: typeof data.pinFails === 'number' ? data.pinFails : 0,
            createdAt: data.createdAt || new Date().toISOString(),
            ...(data.firebaseUid ? { firebaseUid: data.firebaseUid } : {}),
            ...(data.authProvider ? { authProvider: data.authProvider } : {})
          } as any;
        }
      }
    } catch (err) {
      if (err instanceof FirestoreQuotaError) throw err;
      console.warn('REST fetch student attempt failed for cand:', cand, err);
    }
  }

  return null;
}

/**
 * Met à jour uniquement les champs fournis d'un profil étudiant dans Firestore via REST (UpdateMask strict)
 */
export async function patchStudentFieldsRest(matricule: string, fieldsToPatch: Record<string, any>): Promise<boolean> {
  const safeId = (matricule || '').trim().toUpperCase().replace(/[\/\s.#$\[\]]/g, '_');
  if (!safeId) return false;

  const dataToSave: Record<string, any> = {
    matricule: (matricule || '').trim().toUpperCase(),
    lastSync: new Date().toISOString()
  };

  for (const [k, v] of Object.entries(fieldsToPatch)) {
    if (v !== undefined) {
      dataToSave[k] = v;
    }
  }

  const fieldKeys = Object.keys(dataToSave);
  const maskQuery = fieldKeys.map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const url = `${BASE_URL}/students/${encodeURIComponent(safeId)}?${maskQuery}&key=${API_KEY}`;

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({ fields: toFirestoreRestFields(dataToSave) })
    });
    return res.ok;
  } catch (err) {
    console.warn('REST patch student failed:', err);
    return false;
  }
}

/**
 * Sauvegarde ou met à jour un profil étudiant dans Firestore via l'API REST (UPSERT garanti)
 */
export async function saveStudentRest(student: Partial<UserProfile>, passwordHash?: string): Promise<boolean> {
  const rawMat = student.matricule || student.uid;
  if (!rawMat) return false;
  const safeId = rawMat.trim().toUpperCase().replace(/[\/\s.#$\[\]]/g, '_');
  const cleanMat = rawMat.trim().toUpperCase();

  const dataToSave: Record<string, any> = {
    matricule: cleanMat,
    lastSync: new Date().toISOString()
  };

  if (student.uid !== undefined) dataToSave.uid = student.uid || cleanMat;
  if ((student as any).firebaseUid !== undefined) dataToSave.firebaseUid = (student as any).firebaseUid;
  if ((student as any).authProvider !== undefined) dataToSave.authProvider = (student as any).authProvider;
  if ((student as any).lastClaimId !== undefined) dataToSave.lastClaimId = (student as any).lastClaimId;
  if (student.photoURL !== undefined) dataToSave.photoURL = student.photoURL;
  if (student.displayName !== undefined) dataToSave.displayName = student.displayName || `Étudiant (${cleanMat})`;
  if (student.email !== undefined) dataToSave.email = student.email || `${cleanMat.toLowerCase()}@upgc.ci`;
  if (student.role !== undefined) dataToSave.role = student.role || 'student';
  if (typeof student.balance === 'number') dataToSave.balance = student.balance;
  if (Array.isArray(student.savedTickets)) dataToSave.savedTickets = student.savedTickets;
  if (student.university !== undefined) dataToSave.university = student.university;
  if (student.campus !== undefined) dataToSave.campus = student.campus;
  if (student.phone !== undefined) dataToSave.phone = student.phone;
  if (student.isBlocked !== undefined) dataToSave.isBlocked = Boolean(student.isBlocked);
  if (student.blockedReason !== undefined) dataToSave.blockedReason = student.blockedReason;
  if (student.blockedAt !== undefined) dataToSave.blockedAt = student.blockedAt;
  if ((student as any).pinSalt !== undefined) dataToSave.pinSalt = (student as any).pinSalt;
  if ((student as any).pinHash !== undefined) dataToSave.pinHash = (student as any).pinHash;
  if (typeof student.pinFails === 'number') dataToSave.pinFails = student.pinFails;
  if (student.createdAt !== undefined) dataToSave.createdAt = student.createdAt;

  if (passwordHash) {
    dataToSave.passwordHash = passwordHash;
  }

  const fieldKeys = Object.keys(dataToSave);
  const maskQuery = fieldKeys.map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const url = `${BASE_URL}/students/${encodeURIComponent(safeId)}?${maskQuery}&key=${API_KEY}`;

  const payload = {
    fields: toFirestoreRestFields(dataToSave)
  };

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: await buildRestHeaders(true),
      body: JSON.stringify(payload)
    });
    return res.ok;
  } catch (err) {
    console.warn('REST save student failed:', err);
    return false;
  }
}

/**
 * Récupère tous les tickets d'un étudiant via REST structuredQuery
 */
export async function fetchStudentTicketsRest(matricule: string, uid?: string): Promise<MealTicket[]> {
  const clean = (matricule || '').trim().toUpperCase();
  const unpadded = clean.replace(/^0+/, '');
  const zeroPadded = '0' + unpadded;
  const variants = Array.from(new Set([clean, unpadded, zeroPadded, uid].filter(Boolean) as string[]));

  const allTickets: MealTicket[] = [];
  const url = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/${config.firestoreDatabaseId || '(default)'}/documents:runQuery?key=${API_KEY}`;

  const headers = await buildRestHeaders(true);

  if (variants.length > 0) {
    try {
      const queryPayload = {
        structuredQuery: {
          from: [{ collectionId: 'tickets' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'studentMatricule' },
              op: variants.length > 1 ? 'IN' : 'EQUAL',
              value:
                variants.length > 1
                  ? { arrayValue: { values: variants.slice(0, 10).map((v) => ({ stringValue: v })) } }
                  : { stringValue: variants[0] }
            }
          }
        }
      };

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(queryPayload)
      });

      if (res.status === 429) {
        markFirestoreQuotaExceeded('tickets');
        throw new FirestoreQuotaError();
      }
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) {
          rows.forEach(r => {
            if (r.document) {
              const ticket = fromFirestoreRestDoc(r.document) as MealTicket;
              if (ticket && (ticket.ticketNumber || ticket.id)) {
                allTickets.push(ticket);
              }
            }
          });
        }
      }
    } catch (err) {
      if (err instanceof FirestoreQuotaError) throw err;
      console.warn('REST fetch tickets error:', err);
    }
  }

  // Also query by firebaseUid / studentId if uid is present
  if (uid) {
    for (const fieldPath of ['firebaseUid', 'studentId']) {
      try {
        const queryPayload = {
          structuredQuery: {
            from: [{ collectionId: 'tickets' }],
            where: {
              fieldFilter: {
                field: { fieldPath },
                op: 'EQUAL',
                value: { stringValue: uid }
              }
            }
          }
        };

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(queryPayload)
        });

        if (res.status === 429) {
          markFirestoreQuotaExceeded('tickets');
          throw new FirestoreQuotaError();
        }
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            rows.forEach(r => {
              if (r.document) {
                const ticket = fromFirestoreRestDoc(r.document) as MealTicket;
                if (ticket && (ticket.ticketNumber || ticket.id)) {
                  allTickets.push(ticket);
                }
              }
            });
          }
        }
      } catch (err) {
        if (err instanceof FirestoreQuotaError) throw err;
      }
    }
  }

  // Deduplicate by ticketNumber first (preserving 'used' status & latest transfer ownership!)
  const map = new Map<string, MealTicket>();
  allTickets.forEach(t => {
    const key = (t.ticketNumber || t.id || '').trim();
    if (!key) return;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, t);
    } else {
      const isUsed = prev.status === 'used' || t.status === 'used';
      const prevTxAt = prev.transferredAt ? Date.parse(prev.transferredAt) : 0;
      const nextTxAt = t.transferredAt ? Date.parse(t.transferredAt) : 0;
      const newer = nextTxAt >= prevTxAt ? t : prev;
      const older = newer === t ? prev : t;
      map.set(key, {
        ...older,
        ...newer,
        status: isUsed ? 'used' : (newer.status || older.status || 'valid'),
        usedTime: prev.usedTime || t.usedTime
      });
    }
  });
  return Array.from(map.values());
}

/**
 * Récupère un document ticket exact depuis Firestore via REST (bypass cache local)
 */
export async function fetchTicketRest(ticketIdOrNumber: string): Promise<MealTicket | null> {
  const clean = (ticketIdOrNumber || '').trim();
  if (!clean) return null;
  const url = `${BASE_URL}/tickets/${encodeURIComponent(clean)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, { method: 'GET', cache: 'no-store', headers: await buildRestHeaders(false) });
    if (res.ok) {
      const docJson = await res.json();
      const data = fromFirestoreRestDoc(docJson);
      if (data && (data.ticketNumber || data.id)) {
        return data as MealTicket;
      }
    }
  } catch (err) {
    console.warn('REST fetch ticket failed:', err);
  }
  return null;
}

/**
 * Vérifie si un verrou de scan immuable (ticket_scans/{ticketNumber}) existe côté serveur Firestore
 */
export async function fetchTicketScanLockRest(ticketNumber: string): Promise<any | null> {
  const clean = (ticketNumber || '').trim();
  if (!clean) return null;
  const url = `${BASE_URL}/ticket_scans/${encodeURIComponent(clean)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, { method: 'GET', cache: 'no-store', headers: await buildRestHeaders(false) });
    if (res.ok) {
      const docJson = await res.json();
      return fromFirestoreRestDoc(docJson);
    }
  } catch {}
  return null;
}

/**
 * Vérifie si un paiement DexPay a déjà délivré ses tickets (payment_claims/{paymentId})
 */
export async function fetchPaymentClaimRest(paymentId: string): Promise<any | null> {
  const clean = (paymentId || '').trim();
  if (!clean) return null;
  const url = `${BASE_URL}/payment_claims/${encodeURIComponent(clean)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, { method: 'GET', cache: 'no-store', headers: await buildRestHeaders(false) });
    if (res.ok) {
      const docJson = await res.json();
      return fromFirestoreRestDoc(docJson);
    }
  } catch {}
  return null;
}

export interface AtomicRestWriteSpec {
  collection: string;
  docId: string;
  data?: Record<string, any>;
  updateMask?: string[];
  preconditionExists?: boolean;
  deleteDoc?: boolean;
}

/**
 * Commit atomique serveur via Firestore REST API (:commit)
 * Permet d'exécuter plusieurs écritures avec précondition exists: false en une seule transaction indivisible.
 */
export async function atomicCommitRest(writes: AtomicRestWriteSpec[]): Promise<{ ok: boolean; conflict?: boolean; error?: string }> {
  if (!writes || writes.length === 0) return { ok: false, error: 'Aucune écriture fournie' };

  const dbPath = `projects/${config.projectId}/databases/${config.firestoreDatabaseId || '(default)'}/documents`;
  const url = `https://firestore.googleapis.com/v1/${dbPath}:commit?key=${API_KEY}`;

  const formattedWrites = writes.map(w => {
    const name = `${dbPath}/${w.collection}/${encodeURIComponent(w.docId)}`;
    const writeObj: any = {};

    if (w.deleteDoc) {
      writeObj.delete = name;
    } else {
      writeObj.update = {
        name,
        fields: toFirestoreRestFields(w.data || {})
      };
      if (w.updateMask && w.updateMask.length > 0) {
        writeObj.updateMask = { fieldPaths: w.updateMask };
      }
    }

    if (typeof w.preconditionExists === 'boolean') {
      writeObj.currentDocument = { exists: w.preconditionExists };
    }

    return writeObj;
  });

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({ writes: formattedWrites }),
      cache: 'no-store'
    });

    if (res.ok) {
      return { ok: true };
    }

    const errText = await res.text().catch(() => '');
    const isConflict = res.status === 409 || res.status === 412 || errText.includes('ALREADY_EXISTS') || errText.includes('FAILED_PRECONDITION');
    return { ok: false, conflict: isConflict, error: errText || `HTTP ${res.status}` };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erreur réseau Firestore' };
  }
}

/**
 * Sauvegarde un ticket individuel dans Firestore via REST (met à jour ticketNumber ET legacy id si différent)
 */
export async function saveTicketRest(ticket: MealTicket): Promise<boolean> {
  if (!ticket || (!ticket.id && !ticket.ticketNumber)) return false;
  const keys = Array.from(new Set([ticket.ticketNumber, ticket.id].filter(Boolean) as string[]));
  const payload = {
    fields: toFirestoreRestFields(ticket)
  };

  let anyOk = false;
  const headers = await buildRestHeaders(true);
  for (const docId of keys) {
    const url = `${BASE_URL}/tickets/${encodeURIComponent(docId)}?key=${API_KEY}`;
    try {
      const res = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(payload)
      });
      if (res.ok) anyOk = true;
    } catch (err) {
      console.warn('REST save ticket failed for', docId, err);
    }
  }
  return anyOk;
}

/**
 * Récupère tous les plats du menu en temps réel via l'API REST officielle Firestore
 * Utilise runQuery pour récupérer immédiatement tous les documents de crou_dishes.
 */
export async function fetchDishesWithStatus(): Promise<{ ok: boolean; quotaExceeded?: boolean; dishes: Dish[] }> {
  // 1. Voie principale : Endpoint Cloudflare Worker /api/dishes (SQLite VAULT + cache Edge 120s)
  let workerUnavailable = false;
  try {
    const apiRes = await fetch('/api/dishes', { method: 'GET', cache: 'no-store' });
    const ct = apiRes.headers.get('content-type') || '';
    if (apiRes.status === 429) {
      markFirestoreQuotaExceeded('dishes');
      return { ok: false, quotaExceeded: true, dishes: [] };
    }
    if (apiRes.status === 404) {
      workerUnavailable = true;
    } else if (ct.includes('application/json')) {
      const data = await apiRes.json();
      if (data?.quotaExceeded) {
        markFirestoreQuotaExceeded('dishes');
        return { ok: false, quotaExceeded: true, dishes: [] };
      }
      if (apiRes.ok && data?.success === true && Array.isArray(data?.dishes)) {
        return { ok: true, dishes: data.dishes };
      }
      if (apiRes.ok && Array.isArray(data?.dishes)) {
        return { ok: true, dishes: data.dishes };
      }
      return { ok: false, dishes: [] };
    } else {
      workerUnavailable = true;
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { ok: false, dishes: [] };
  }

  try {
    const restDishes = await fetchDishesDirectFirestoreRest();
    return { ok: restDishes.length > 0, dishes: restDishes };
  } catch (err) {
    if (err instanceof FirestoreQuotaError) {
      return { ok: false, quotaExceeded: true, dishes: [] };
    }
    return { ok: false, dishes: [] };
  }
}

export async function fetchDishesRest(): Promise<Dish[]> {
  const res = await fetchDishesWithStatus();
  return res.dishes;
}

async function fetchDishesDirectFirestoreRest(): Promise<Dish[]> {

  // 2. Direct Firestore HTTPS REST API
  const url = `${BASE_URL}:runQuery?key=${API_KEY}`;
  const queryPayload = {
    structuredQuery: {
      from: [{ collectionId: 'crou_dishes' }]
    }
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(queryPayload)
    });

    if (res.status === 429) {
      markFirestoreQuotaExceeded('dishes');
      throw new FirestoreQuotaError();
    }

    if (res.ok) {
      const rows = await res.json();
      const dishes: Dish[] = [];
      if (Array.isArray(rows)) {
        rows.forEach((r: any) => {
          if (r.document) {
            const raw = fromFirestoreRestDoc(r.document);
            if (raw && (raw.name || raw.id)) {
              const docName = r.document.name || '';
              const docId = docName.split('/').pop() || raw.id;
              const rawMeal = (raw.mealType || '').toString().toLowerCase();
              const normalizedMeal = (rawMeal === 'diner' || rawMeal === 'soir') ? 'diner' : 'dejeuner';
              const rawCat = (raw.category || '').toString();
              const normalizedCat = (rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson') ? rawCat : 'plat_principal';

              dishes.push({
                id: raw.id || docId,
                name: raw.name || 'Plat CROU',
                description: raw.description || '',
                category: normalizedCat as any,
                price: typeof raw.price === 'number' ? raw.price : 200,
                regularPrice: typeof raw.regularPrice === 'number' ? raw.regularPrice : 500,
                mealType: normalizedMeal,
                imageUrl: raw.imageUrl || '',
                isAvailable: raw.isAvailable !== false,
                canteenId: raw.canteenId || 'all',
                tags: Array.isArray(raw.tags) ? raw.tags : ['Distribution Officielle', 'Resto U'],
                rating: typeof raw.rating === 'number' ? raw.rating : 5.0,
                ratingCount: typeof raw.ratingCount === 'number' ? raw.ratingCount : 1
              });
            }
          }
        });
      }
      return dishes;
    }
  } catch (err) {
    if (err instanceof FirestoreQuotaError) throw err;
    console.warn('REST fetch dishes error:', err);
  }
  return [];
}

/**
 * Sauvegarde un plat dans Firestore via REST (garantie instantanée tous appareils)
 */
function getStoredAdminTokenHeader(): Record<string, string> {
  try {
    const tok = localStorage.getItem('crou_admin_token');
    return tok ? { 'X-Admin-Token': tok } : {};
  } catch {
    return {};
  }
}

export async function saveDishRestDetailed(dish: Dish): Promise<{ ok: boolean; error?: string }> {
  if (!dish || !dish.id) return { ok: false, error: 'Plat invalide.' };
  const docId = dish.id.trim();

  const baseHeaders = await buildRestHeaders(true);
  const apiHeaders = { ...baseHeaders, ...getStoredAdminTokenHeader() };

  // 1. Voie principale : Worker /api/dishes (SQLite VAULT, authentifié par X-Admin-Token ou Firebase Admin Bearer)
  let workerUnavailable = false;
  try {
    const apiRes = await fetch('/api/dishes', {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify(dish)
    });
    if (apiRes.ok) {
      return { ok: true };
    }
    const ct = apiRes.headers.get('content-type') || '';
    if (apiRes.status === 404 || !ct.includes('application/json')) {
      workerUnavailable = true;
    } else {
      const errData: any = await apiRes.json().catch(() => null);
      return { ok: false, error: String(errData?.error || 'Session Administrateur requise.') };
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { ok: false, error: 'Erreur serveur lors de la sauvegarde.' };
  }

  const headers = baseHeaders;

  // 2. Fallback dev local sans Worker : Direct Firestore HTTPS REST API
  const url = `${BASE_URL}/crou_dishes/${encodeURIComponent(docId)}?key=${API_KEY}`;

  const cleanMeal = ((dish.mealType as string) === 'diner' || (dish.mealType as string) === 'soir') ? 'diner' : 'dejeuner';
  const cleanCat = (dish.category === 'entree' || dish.category === 'dessert' || dish.category === 'boisson') ? dish.category : 'plat_principal';

  const payload = {
    fields: toFirestoreRestFields({
      id: docId,
      name: dish.name,
      description: dish.description || '',
      category: cleanCat,
      price: dish.price || 200,
      regularPrice: dish.regularPrice || 500,
      mealType: cleanMeal,
      imageUrl: dish.imageUrl || '',
      isAvailable: dish.isAvailable !== false,
      canteenId: dish.canteenId || 'all',
      tags: dish.tags || ['Distribution Officielle', 'Resto U'],
      rating: dish.rating || 5.0,
      ratingCount: dish.ratingCount || 1,
      updatedAt: new Date().toISOString()
    })
  };

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(payload)
    });
    return { ok: res.ok };
  } catch (err: any) {
    console.warn('REST save dish error:', err);
    return { ok: false, error: err?.message || 'Erreur réseau.' };
  }
}

export async function saveDishRest(dish: Dish): Promise<boolean> {
  const res = await saveDishRestDetailed(dish);
  return res.ok;
}

/**
 * Supprime un plat de Firestore via REST
 */
export async function deleteDishRestDetailed(dishId: string): Promise<{ ok: boolean; error?: string }> {
  if (!dishId) return { ok: false, error: 'Identifiant plat manquant.' };
  const headers = await buildRestHeaders(false);
  const apiHeaders = { ...headers, ...getStoredAdminTokenHeader() };

  // 1. Voie principale : Worker /api/dishes/:id (SQLite VAULT)
  let workerUnavailable = false;
  try {
    const apiRes = await fetch(`/api/dishes/${encodeURIComponent(dishId.trim())}`, {
      method: 'DELETE',
      headers: apiHeaders
    });
    if (apiRes.ok) return { ok: true };
    const ct = apiRes.headers.get('content-type') || '';
    if (apiRes.status === 404 || !ct.includes('application/json')) {
      workerUnavailable = true;
    } else {
      const errData: any = await apiRes.json().catch(() => null);
      return { ok: false, error: String(errData?.error || 'Session Administrateur requise.') };
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { ok: false, error: 'Erreur serveur lors de la suppression.' };
  }

  // 2. Fallback dev local sans Worker : Direct Firestore REST
  const url = `${BASE_URL}/crou_dishes/${encodeURIComponent(dishId.trim())}?key=${API_KEY}`;

  try {
    const res = await fetch(url, { method: 'DELETE', headers });
    return { ok: res.ok };
  } catch (err: any) {
    console.warn('REST delete dish error:', err);
    return { ok: false, error: err?.message || 'Erreur réseau.' };
  }
}

export async function deleteDishRest(dishId: string): Promise<boolean> {
  const res = await deleteDishRestDetailed(dishId);
  return res.ok;
}

/**
 * Récupère le registre journalier actif depuis Firestore via REST
 */
export async function fetchDailyLedgerRest(dateStr: string): Promise<any | null> {
  if (!dateStr) return null;
  const url = `${BASE_URL}/daily_ledgers/${encodeURIComponent(dateStr)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, { method: 'GET', cache: 'no-store', headers: await buildRestHeaders(false) });
    if (res.status === 429) {
      markFirestoreQuotaExceeded('ledger');
      throw new FirestoreQuotaError();
    }
    if (res.ok) {
      const docJson = await res.json();
      const data = fromFirestoreRestDoc(docJson);
      if (data && data.date) {
        return {
          ...data,
          totalTicketsSold: typeof data.totalTicketsSold === 'number' ? data.totalTicketsSold : 0,
          mealsValidated: typeof data.mealsValidated === 'number' ? data.mealsValidated : 0,
          ticketsInCirculation: typeof data.ticketsInCirculation === 'number' ? data.ticketsInCirculation : 0,
          revenueCollected: typeof data.revenueCollected === 'number' ? data.revenueCollected : 0,
          servedTickets: Array.isArray(data.servedTickets) ? data.servedTickets : []
        };
      }
    }
  } catch (err) {
    if (err instanceof FirestoreQuotaError) throw err;
    console.warn('REST fetch daily ledger failed:', err);
  }
  return null;
}

/**
 * Sauvegarde le registre journalier dans Firestore via REST
 */
export async function saveDailyLedgerRest(stats: any): Promise<boolean> {
  if (!stats || !stats.date) return false;
  const url = `${BASE_URL}/daily_ledgers/${encodeURIComponent(stats.date)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({ fields: toFirestoreRestFields(stats) })
    });
    return res.ok;
  } catch (err) {
    console.warn('REST save daily ledger failed:', err);
    return false;
  }
}

/**
 * Récupère toutes les archives quotidiennes via REST
 */
export async function fetchDailyArchivesRest(): Promise<any[]> {
  const url = `${BASE_URL}:runQuery?key=${API_KEY}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'daily_archives' }]
        }
      })
    });
    if (res.status === 429) {
      markFirestoreQuotaExceeded('archives');
      throw new FirestoreQuotaError();
    }
    if (res.ok) {
      const rows = await res.json();
      const list: any[] = [];
      if (Array.isArray(rows)) {
        rows.forEach((r: any) => {
          if (r.document) {
            const raw = fromFirestoreRestDoc(r.document);
            if (raw && raw.date) {
              list.push({
                ...raw,
                totalTicketsSold: typeof raw.totalTicketsSold === 'number' ? raw.totalTicketsSold : 0,
                mealsValidated: typeof raw.mealsValidated === 'number' ? raw.mealsValidated : 0,
                ticketsInCirculation: typeof raw.ticketsInCirculation === 'number' ? raw.ticketsInCirculation : 0,
                revenueCollected: typeof raw.revenueCollected === 'number' ? raw.revenueCollected : 0,
                servedTickets: Array.isArray(raw.servedTickets) ? raw.servedTickets : []
              });
            }
          }
        });
      }
      return list;
    }
  } catch (err) {
    if (err instanceof FirestoreQuotaError) throw err;
    console.warn('REST fetch daily archives failed:', err);
  }
  return [];
}

/**
 * Sauvegarde une archive quotidienne dans Firestore via REST
 */
export async function saveDailyArchiveRest(pastDayStats: any): Promise<boolean> {
  if (!pastDayStats || !pastDayStats.date) return false;
  const url = `${BASE_URL}/daily_archives/${encodeURIComponent(pastDayStats.date)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({ fields: toFirestoreRestFields(pastDayStats) })
    });
    return res.ok;
  } catch (err) {
    console.warn('REST save daily archive failed:', err);
    return false;
  }
}

/**
 * Sauvegarde un log de fraude dans Firestore via REST
 */
export async function saveFraudLogRest(log: any): Promise<boolean> {
  if (!log || !log.id) return false;
  const url = `${BASE_URL}/fraud_logs/${encodeURIComponent(log.id)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({ fields: toFirestoreRestFields(log) })
    });
    return res.ok;
  } catch (err) {
    console.warn('REST save fraud log failed:', err);
    return false;
  }
}

/**
 * Récupère les logs de fraude depuis Firestore via REST
 */
export async function fetchFraudLogsRest(): Promise<any[]> {
  const url = `${BASE_URL}:runQuery?key=${API_KEY}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'fraud_logs' }]
        }
      })
    });
    if (res.status === 429) {
      markFirestoreQuotaExceeded('fraud_logs');
      throw new FirestoreQuotaError();
    }
    if (res.ok) {
      const rows = await res.json();
      const logs: any[] = [];
      if (Array.isArray(rows)) {
        rows.forEach((r: any) => {
          if (r.document) {
            const raw = fromFirestoreRestDoc(r.document);
            if (raw && raw.id) logs.push(raw);
          }
        });
      }
      return logs;
    }
  } catch (err) {
    if (err instanceof FirestoreQuotaError) throw err;
    console.warn('REST fetch fraud logs failed:', err);
  }
  return [];
}

/**
 * Annuaire public non-PII (student_directory/{matricule}) pour vérifier les destinataires de transferts
 */
export async function fetchStudentDirectoryRest(matricule: string): Promise<{
  matricule: string;
  displayName: string;
  campus?: string;
  photoURL?: string;
  firebaseUid: string;
} | null> {
  const clean = (matricule || '').trim().toUpperCase();
  if (!clean) return null;
  const unpadded = clean.replace(/^0+/, '');
  const zeroPadded = '0' + unpadded;
  const candidates = Array.from(new Set([clean, unpadded, zeroPadded]));
  const headers = await buildRestHeaders(false);

  for (const cand of candidates) {
    try {
      const url = `${BASE_URL}/student_directory/${encodeURIComponent(cand)}?key=${API_KEY}`;
      const res = await fetch(url, { method: 'GET', cache: 'no-store', headers });
      if (res.ok) {
        const docJson = await res.json();
        const data = fromFirestoreRestDoc(docJson);
        if (data && data.matricule && data.firebaseUid) {
          return data;
        }
      }
    } catch {}
  }
  return null;
}

export async function saveStudentDirectoryRest(entry: {
  matricule: string;
  displayName: string;
  campus?: string;
  photoURL?: string;
  firebaseUid: string;
}): Promise<boolean> {
  const clean = (entry.matricule || '').trim().toUpperCase().replace(/[\/\s.#$\[\]]/g, '_');
  if (!clean || !entry.firebaseUid) return false;
  const url = `${BASE_URL}/student_directory/${encodeURIComponent(clean)}?key=${API_KEY}`;
  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: await buildRestHeaders(true),
      body: JSON.stringify({
        fields: toFirestoreRestFields({
          matricule: entry.matricule.trim().toUpperCase(),
          displayName: entry.displayName || `Étudiant ${clean}`,
          campus: entry.campus || 'Campus UPGC Korhogo',
          ...(entry.photoURL !== undefined ? { photoURL: entry.photoURL } : {}),
          firebaseUid: entry.firebaseUid,
          updatedAt: new Date().toISOString()
        })
      })
    });
    return res.ok;
  } catch {
    return false;
  }
}


