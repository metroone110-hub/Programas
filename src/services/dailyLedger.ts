import { doc, getDoc, setDoc, collection, getDocs, runTransaction, onSnapshot } from 'firebase/firestore';
import { auth, db } from './firebase';
import { MealTicket } from '../types';
import {
  fetchDailyLedgerRest,
  saveDailyLedgerRest,
  fetchDailyArchivesRest,
  saveDailyArchiveRest,
  FirestoreQuotaError,
  markFirestoreQuotaExceeded
} from './firestoreRestClient';
import { subscribeLiveEvents } from './liveSync';

export interface DailyLedgerStats {
  date: string; // YYYY-MM-DD
  formattedDate: string; // ex: Dimanche 25 Octobre 2026
  totalTicketsSold: number;
  paidTicketsSold?: number;
  adminGrantedTickets?: number;
  mealsValidated: number;
  ticketsInCirculation: number;
  revenueCollected: number; // in FCFA
  servedTickets: Array<{
    ticketNumber: string;
    studentMatricule: string;
    studentName: string;
    dishName: string;
    validationTime: string;
    price: number;
  }>;
  shiftOpenedAt?: string;
  closedAt?: string;
  updatedAt?: string;
}


async function getAdminLedgerHeaders(): Promise<Record<string, string> | null> {
  const headers: Record<string, string> = {};
  try {
    const adminTok = localStorage.getItem('crou_admin_token');
    if (adminTok) headers['X-Admin-Token'] = adminTok;
  } catch {}
  try {
    const fbTok = await auth.currentUser?.getIdToken?.();
    if (fbTok) headers['Authorization'] = `Bearer ${fbTok}`;
  } catch {}
  return headers['X-Admin-Token'] || headers['Authorization'] ? headers : null;
}

const ACTIVE_DAY_KEY = 'crou_active_day_stats';
const ARCHIVES_KEY = 'crou_daily_archives_ledger';

export function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayFormatted(): string {
  return new Date().toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
}

function createFreshDayStats(dateStr: string): DailyLedgerStats {
  return {
    date: dateStr,
    formattedDate: getTodayFormatted(),
    totalTicketsSold: 0,
    mealsValidated: 0,
    ticketsInCirculation: 0,
    revenueCollected: 0,
    servedTickets: []
  };
}

function normalizeLedgerStats(raw: any, dateStr: string): DailyLedgerStats {
  const served = Array.isArray(raw?.servedTickets) ? raw.servedTickets : [];
  // Déduplication stricte des tickets servis par ticketNumber
  const servedMap = new Map<string, DailyLedgerStats['servedTickets'][number]>();
  for (const item of served) {
    if (item && item.ticketNumber && !servedMap.has(item.ticketNumber)) {
      servedMap.set(item.ticketNumber, item);
    }
  }
  const uniqueServed = Array.from(servedMap.values());

  return {
    date: raw?.date || dateStr,
    formattedDate: raw?.formattedDate || getTodayFormatted(),
    totalTicketsSold: typeof raw?.totalTicketsSold === 'number' ? raw.totalTicketsSold : 0,
    paidTicketsSold: typeof raw?.paidTicketsSold === 'number' ? raw.paidTicketsSold : undefined,
    adminGrantedTickets: typeof raw?.adminGrantedTickets === 'number' ? raw.adminGrantedTickets : undefined,
    mealsValidated: typeof raw?.mealsValidated === 'number' ? Math.max(raw.mealsValidated, uniqueServed.length) : uniqueServed.length,
    ticketsInCirculation: typeof raw?.ticketsInCirculation === 'number' ? Math.max(0, raw.ticketsInCirculation) : 0,
    revenueCollected: typeof raw?.revenueCollected === 'number' ? raw.revenueCollected : 0,
    servedTickets: uniqueServed,
    shiftOpenedAt: raw?.shiftOpenedAt,
    closedAt: raw?.closedAt,
    updatedAt: raw?.updatedAt
  };
}

function saveDailyLedgerLocally(stats: DailyLedgerStats): void {
  try {
    localStorage.setItem(ACTIVE_DAY_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota errors
  }
}

function readLocalDailyLedger(): DailyLedgerStats | null {
  try {
    const raw = localStorage.getItem(ACTIVE_DAY_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as DailyLedgerStats;
  } catch {
    return null;
  }
}

/**
 * Récupère le registre du jour directement depuis Cloud Firestore (SDK + REST)
 * pour garantir des chiffres STRICTEMENT IDENTIQUES sur tous les appareils (téléphone, tablette, ordinateur).
 * N'écrase JAMAIS les données cloud par des zéros d'un appareil neuf !
 */
let inFlightLedgerPromise: Promise<DailyLedgerStats> | null = null;
let lastLedgerFetchAt = 0;

export async function getActiveDailyLedger(options?: { force?: boolean }): Promise<DailyLedgerStats> {
  const now = Date.now();
  const localStats = readLocalDailyLedger();
  const todayStr = getTodayDateString();

  if (!options?.force && localStats && localStats.date === todayStr && now - lastLedgerFetchAt < 15000) {
    return normalizeLedgerStats(localStats, todayStr);
  }
  if (inFlightLedgerPromise && !options?.force) {
    return inFlightLedgerPromise;
  }

  const run = async (): Promise<DailyLedgerStats> => {
    // Si un ancien jour non clôturé traîne localement avec de vraies opérations, on l'archive sans écraser aujourd'hui
    if (localStats && localStats.date && localStats.date !== todayStr) {
      if (localStats.totalTicketsSold > 0 || localStats.mealsValidated > 0 || (localStats.servedTickets?.length || 0) > 0) {
        await archivePastDay(localStats);
      }
    }

    let cloudStats: DailyLedgerStats | null = null;
    let cloudQuotaOrNetworkError = false;
    let workerUnavailable = false;

    // 0. Voie serveur Admin (/api/admin/ledger -> Cloudflare SQLite VAULT)
    try {
      const adminHeaders = await getAdminLedgerHeaders();
      if (adminHeaders) {
        const apiRes = await fetch(`/api/admin/ledger?date=${encodeURIComponent(todayStr)}`, {
          headers: adminHeaders,
          cache: 'no-store'
        });
        const ct = apiRes.headers.get('content-type') || '';
        const data: any = ct.includes('application/json') ? await apiRes.json().catch(() => null) : null;

        if (apiRes.status === 429 || data?.quotaExceeded) {
          cloudQuotaOrNetworkError = true;
          markFirestoreQuotaExceeded('ledger');
        } else if (apiRes.status === 404 || !ct.includes('application/json')) {
          workerUnavailable = true;
        } else if (apiRes.ok && data?.success && data?.ledger) {
          cloudStats = normalizeLedgerStats(data.ledger, todayStr);
          saveDailyLedgerLocally(cloudStats);
          lastLedgerFetchAt = Date.now();
          return cloudStats;
        } else {
          // Réponse autoritaire du Worker (401/403/etc.) : ne pas tomber sur Firestore
          if (localStats && localStats.date === todayStr) {
            return normalizeLedgerStats(localStats, todayStr);
          }
          return createFreshDayStats(todayStr);
        }
      }
    } catch {
      workerUnavailable = true;
    }

    // Si l'endpoint serveur a déjà signalé un dépassement de quota (429), ou si le Worker est actif sans auth admin, NE PAS spammer Firestore !
    if (cloudQuotaOrNetworkError || !workerUnavailable) {
      if (localStats && localStats.date === todayStr) {
        return normalizeLedgerStats(localStats, todayStr);
      }
      return createFreshDayStats(todayStr);
    }

    // 1. Fallback dev local sans Worker : Lecture unique Firestore REST (ou SDK)
    try {
      const restDoc = await fetchDailyLedgerRest(todayStr);
      if (restDoc) {
        cloudStats = normalizeLedgerStats(restDoc, todayStr);
      } else if (auth.currentUser && auth.currentUser.emailVerified) {
        const sdkSnap = await getDoc(doc(db, 'daily_ledgers', todayStr)).catch((err: any) => {
          if (String(err?.code || '').includes('resource-exhausted')) {
            cloudQuotaOrNetworkError = true;
            markFirestoreQuotaExceeded('ledger');
          }
          return null;
        });
        if (sdkSnap && sdkSnap.exists()) {
          cloudStats = normalizeLedgerStats(sdkSnap.data() as DailyLedgerStats, todayStr);
        }
      }
    } catch (err: any) {
      if (err instanceof FirestoreQuotaError || String(err?.code || '').includes('resource-exhausted')) {
        cloudQuotaOrNetworkError = true;
        markFirestoreQuotaExceeded('ledger');
      } else {
        console.warn('Firestore getActiveDailyLedger note:', err);
      }
    }

    if (cloudStats) {
      saveDailyLedgerLocally(cloudStats);
      lastLedgerFetchAt = Date.now();
      return cloudStats;
    }

    if (cloudQuotaOrNetworkError) {
      if (localStats && localStats.date === todayStr) {
        return normalizeLedgerStats(localStats, todayStr);
      }
      return createFreshDayStats(todayStr);
    }

    // 2. Fallback si aucun document cloud n'existe encore pour aujourd'hui :
    if (localStats && localStats.date === todayStr && (localStats.totalTicketsSold > 0 || localStats.mealsValidated > 0)) {
      const normalizedLocal = normalizeLedgerStats(localStats, todayStr);
      await syncStatsToFirestore(normalizedLocal);
      lastLedgerFetchAt = Date.now();
      return normalizedLocal;
    }

    const fresh = createFreshDayStats(todayStr);
    saveDailyLedgerLocally(fresh);
    lastLedgerFetchAt = Date.now();
    return fresh;
  };

  inFlightLedgerPromise = run().finally(() => {
    inFlightLedgerPromise = null;
  });
  return inFlightLedgerPromise;
}

/**
 * Synchronise le registre journalier via /api/admin/ledger (Cloudflare SQLite, sans onSnapshot Firestore 429)
 */
export function subscribeToActiveDailyLedger(onUpdate: (stats: DailyLedgerStats) => void): () => void {
  const todayStr = getTodayDateString();
  let stopped = false;

  // Afficher le cache local immédiatement pendant la synchro cloud
  const local = readLocalDailyLedger();
  if (local && local.date === todayStr) {
    onUpdate(normalizeLedgerStats(local, todayStr));
  }

  const refreshNow = () => {
    getActiveDailyLedger({ force: true })
      .then((stats) => {
        if (!stopped) onUpdate(stats);
      })
      .catch(() => {});
  };

  getActiveDailyLedger().then((stats) => {
    if (!stopped) onUpdate(stats);
  }).catch(() => {});

  const unsubLive = subscribeLiveEvents(['ledger:updated', 'sale:new', 'scan:new'], () => {
    refreshNow();
  });

  const intervalId = typeof window !== 'undefined'
    ? window.setInterval(() => {
        if (stopped || (typeof document !== 'undefined' && document.hidden)) return;
        refreshNow();
      }, 60_000)
    : null;

  return () => {
    stopped = true;
    unsubLive();
    if (intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(intervalId);
    }
  };
}

/**
 * Sync stats to Firestore (SDK + REST)
 */
async function syncStatsToFirestore(stats: DailyLedgerStats): Promise<void> {
  const payload = { ...stats, updatedAt: new Date().toISOString() };
  try {
    await saveDailyLedgerRest(payload);
  } catch {}
  try {
    const dayRef = doc(db, 'daily_ledgers', stats.date);
    await setDoc(dayRef, payload, { merge: true });
  } catch (err) {
    console.warn('Firestore ledger sync note:', err);
  }
}

/**
 * Calcule les indicateurs du jour en réconciliant le registre Admin (`daily_ledgers`)
 * et l'ensemble réel des tickets émis aujourd'hui dans la collection `students`.
 */
export function reconcileDailyLedgerWithStudents(
  ledger: DailyLedgerStats,
  students: Array<{ savedTickets?: MealTicket[] }>
): DailyLedgerStats {
  const todayStr = getTodayDateString();
  const todayFr = new Date().toLocaleDateString('fr-FR');
  const seen = new Map<string, MealTicket>();

  for (const stu of students || []) {
    for (const t of stu.savedTickets || []) {
      if (!t || (!t.ticketNumber && !t.id)) continue;
      const key = (t.ticketNumber || t.id).trim();
      const prev = seen.get(key);
      if (!prev) {
        seen.set(key, t);
      } else if (t.status === 'used' && prev.status !== 'used') {
        seen.set(key, t);
      }
    }
  }

  let todaySold = 0;
  let todayValid = 0;
  let todayRevenue = 0;
  let allValidCirculation = 0;

  seen.forEach((t) => {
    if (t.status === 'valid') {
      allValidCirculation += 1;
    }
    if (t.date === todayFr) {
      const isAdminGrant =
        String(t.dishName || '').includes('Attribution Admin') ||
        String((t as any).paymentClaimId || '').startsWith('ADM');
      todaySold += 1;
      if (!isAdminGrant) {
        todayRevenue += t.price || 200;
      }
      if (t.status === 'valid') {
        todayValid += 1;
      }
    }
  });

  if (ledger.date !== todayStr) return ledger;

  const hasNewShift = Boolean(ledger.shiftOpenedAt);
  const totalTicketsSold = hasNewShift ? ledger.totalTicketsSold : Math.max(ledger.totalTicketsSold, todaySold);
  const mealsValidated = Math.max(ledger.mealsValidated, ledger.servedTickets.length);
  const ticketsInCirculation = Math.max(ledger.ticketsInCirculation, allValidCirculation, todayValid);
  const revenueCollected = hasNewShift ? ledger.revenueCollected : Math.max(ledger.revenueCollected, todayRevenue);

  if (
    totalTicketsSold === ledger.totalTicketsSold &&
    mealsValidated === ledger.mealsValidated &&
    ticketsInCirculation === ledger.ticketsInCirculation &&
    revenueCollected === ledger.revenueCollected
  ) {
    return ledger;
  }

  return {
    ...ledger,
    totalTicketsSold,
    mealsValidated,
    ticketsInCirculation,
    revenueCollected
  };
}

/**
 * Enregistrer une vente de tickets via /api/admin/ledger (Admin uniquement — échoue silencieusement côté étudiant).
 */
export async function recordTicketsSaleInLedger(ticketCount: number, pricePerTicket: number = 200): Promise<DailyLedgerStats> {
  const todayStr = getTodayDateString();
  const addedRevenue = ticketCount * pricePerTicket;

  let workerUnavailable = false;
  try {
    const adminHeaders = await getAdminLedgerHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: JSON.stringify({
          action: 'record_sale',
          quantity: ticketCount,
          pricePerTicket
        })
      });
      const ct = apiRes.headers.get('content-type') || '';
      if (apiRes.ok && ct.includes('application/json')) {
        const data: any = await apiRes.json().catch(() => null);
        if (data?.success && data?.ledger) {
          const normalized = normalizeLedgerStats(data.ledger, todayStr);
          saveDailyLedgerLocally(normalized);
          return normalized;
        }
      }
      if (apiRes.status === 404 || !ct.includes('application/json')) {
        workerUnavailable = true;
      } else {
        return readLocalDailyLedger() || createFreshDayStats(todayStr);
      }
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return readLocalDailyLedger() || createFreshDayStats(todayStr);
  }

  try {
    const dayRef = doc(db, 'daily_ledgers', todayStr);
    const txStats = await runTransaction(db, async (tx) => {
      const snap = await tx.get(dayRef);
      const base = snap.exists()
        ? normalizeLedgerStats(snap.data(), todayStr)
        : createFreshDayStats(todayStr);

      const updated: DailyLedgerStats = {
        ...base,
        date: todayStr,
        formattedDate: base.formattedDate || getTodayFormatted(),
        totalTicketsSold: base.totalTicketsSold + ticketCount,
        ticketsInCirculation: base.ticketsInCirculation + ticketCount,
        revenueCollected: base.revenueCollected + addedRevenue,
        updatedAt: new Date().toISOString()
      };

      tx.set(dayRef, updated, { merge: true });
      return updated;
    });

    saveDailyLedgerLocally(txStats);
    saveDailyLedgerRest(txStats).catch(() => {});
    return txStats;
  } catch {
    return createFreshDayStats(todayStr);
  }
}

/**
 * Enregistrer une validation de repas au tourniquet de manière ATOMIQUE et IDEMPOTENTE
 */
export async function recordMealValidatedInLedger(ticket: MealTicket): Promise<DailyLedgerStats> {
  const todayStr = getTodayDateString();
  const validationRecord = {
    ticketNumber: ticket.ticketNumber,
    studentMatricule: ticket.studentMatricule,
    studentName: ticket.studentName,
    dishName: ticket.dishName,
    validationTime: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
    price: ticket.price || 200
  };

  let workerUnavailable = false;
  try {
    const adminHeaders = await getAdminLedgerHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: JSON.stringify({ action: 'record_validation', ticket })
      });
      const ct = apiRes.headers.get('content-type') || '';
      if (apiRes.ok && ct.includes('application/json')) {
        const data: any = await apiRes.json();
        if (data?.success && data?.ledger) {
          const normalized = normalizeLedgerStats(data.ledger, todayStr);
          saveDailyLedgerLocally(normalized);
          return normalized;
        }
      }
      if (apiRes.status === 404 || !ct.includes('application/json')) {
        workerUnavailable = true;
      } else {
        return readLocalDailyLedger() || createFreshDayStats(todayStr);
      }
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return readLocalDailyLedger() || createFreshDayStats(todayStr);
  }

  try {
    const dayRef = doc(db, 'daily_ledgers', todayStr);
    const txStats = await runTransaction(db, async (tx) => {
      const snap = await tx.get(dayRef);
      const base = snap.exists()
        ? normalizeLedgerStats(snap.data(), todayStr)
        : createFreshDayStats(todayStr);

      // Anti double-comptage idempotent
      if (base.servedTickets.some(s => s.ticketNumber === ticket.ticketNumber)) {
        return base;
      }

      const updated: DailyLedgerStats = {
        ...base,
        date: todayStr,
        formattedDate: base.formattedDate || getTodayFormatted(),
        mealsValidated: base.mealsValidated + 1,
        ticketsInCirculation: Math.max(0, base.ticketsInCirculation - 1),
        servedTickets: [validationRecord, ...base.servedTickets],
        updatedAt: new Date().toISOString()
      };

      tx.set(dayRef, updated, { merge: true });
      return updated;
    });

    saveDailyLedgerLocally(txStats);
    saveDailyLedgerRest(txStats).catch(() => {});
    return txStats;
  } catch (txErr) {
    console.warn('Transaction meal validation fallback REST:', txErr);
    const current = await getActiveDailyLedger();
    if (current.servedTickets.some(s => s.ticketNumber === ticket.ticketNumber)) {
      return current;
    }
    const updated: DailyLedgerStats = {
      ...current,
      mealsValidated: current.mealsValidated + 1,
      ticketsInCirculation: Math.max(0, current.ticketsInCirculation - 1),
      servedTickets: [validationRecord, ...current.servedTickets],
      updatedAt: new Date().toISOString()
    };
    saveDailyLedgerLocally(updated);
    await syncStatsToFirestore(updated);
    return updated;
  }
}

/**
 * Archive a past day into the permanent historical ledger (/api/admin/ledger -> Cloudflare SQLite)
 */
export async function archivePastDay(pastDayStats: DailyLedgerStats): Promise<void> {
  const closedRecord: DailyLedgerStats = {
    ...normalizeLedgerStats(pastDayStats, pastDayStats.date),
    closedAt: new Date().toISOString()
  };

  try {
    const rawArchives = localStorage.getItem(ARCHIVES_KEY);
    const archives: DailyLedgerStats[] = rawArchives ? JSON.parse(rawArchives) : [];
    const filtered = archives.filter(a => a.date !== closedRecord.date);
    filtered.unshift(closedRecord);
    localStorage.setItem(ARCHIVES_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore
  }

  let workerUnavailable = false;
  try {
    const adminHeaders = await getAdminLedgerHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: JSON.stringify({ action: 'archive_today' })
      });
      const ct = apiRes.headers.get('content-type') || '';
      if (apiRes.ok && ct.includes('application/json')) {
        const data: any = await apiRes.json().catch(() => null);
        if (data?.ledger) {
          saveDailyLedgerLocally(normalizeLedgerStats(data.ledger, getTodayDateString()));
        }
        return;
      }
      if (apiRes.status === 404 || !ct.includes('application/json')) {
        workerUnavailable = true;
      } else {
        return;
      }
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) return;

  try {
    await saveDailyArchiveRest(closedRecord);
  } catch {}

  try {
    const archiveRef = doc(db, 'daily_archives', closedRecord.date);
    await setDoc(archiveRef, closedRecord, { merge: true });
  } catch (err) {
    console.warn('Firestore archive note:', err);
  }
}

/**
 * Get all historical archives of past days (/api/admin/ledger -> Cloudflare SQLite + Local)
 */
export async function getAllDailyArchives(): Promise<DailyLedgerStats[]> {
  const archivesMap: Record<string, DailyLedgerStats> = {};

  try {
    const raw = localStorage.getItem(ARCHIVES_KEY);
    if (raw) {
      const list: DailyLedgerStats[] = JSON.parse(raw);
      list.forEach(a => {
        if (a && a.date) archivesMap[a.date] = normalizeLedgerStats(a, a.date);
      });
    }
  } catch {
    // Ignore
  }

  // Server Admin endpoint first
  let quotaHit = false;
  let workerUnavailable = false;
  try {
    const adminHeaders = await getAdminLedgerHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/ledger?archives=1', {
        headers: adminHeaders,
        cache: 'no-store'
      });
      const ct = apiRes.headers.get('content-type') || '';
      const data: any = ct.includes('application/json') ? await apiRes.json().catch(() => null) : null;
      if (apiRes.status === 429 || data?.quotaExceeded) {
        quotaHit = true;
        markFirestoreQuotaExceeded('archives');
      } else if (apiRes.status === 404 || !ct.includes('application/json')) {
        workerUnavailable = true;
      } else if (apiRes.ok && data?.success && Array.isArray(data?.archives)) {
        data.archives.forEach((a: any) => {
          if (a && a.date) archivesMap[a.date] = normalizeLedgerStats(a, a.date);
        });
        const sortedApi = Object.values(archivesMap).sort((a, b) => b.date.localeCompare(a.date));
        try {
          localStorage.setItem(ARCHIVES_KEY, JSON.stringify(sortedApi));
        } catch {}
        return sortedApi;
      }
    }
  } catch {
    workerUnavailable = true;
  }

  if (!quotaHit && workerUnavailable) {
    try {
      const restArchives = await fetchDailyArchivesRest();
      restArchives.forEach((data: any) => {
        if (data && data.date) {
          archivesMap[data.date] = normalizeLedgerStats(data, data.date);
        }
      });
    } catch {
      if (auth.currentUser && auth.currentUser.emailVerified) {
        try {
          const sdkSnap = await getDocs(collection(db, 'daily_archives'));
          sdkSnap.forEach(d => {
            const data = d.data() as DailyLedgerStats;
            if (data && data.date) {
              archivesMap[data.date] = normalizeLedgerStats(data, data.date);
            }
          });
        } catch {}
      }
    }
  }

  const sorted = Object.values(archivesMap).sort((a, b) => b.date.localeCompare(a.date));
  try {
    localStorage.setItem(ARCHIVES_KEY, JSON.stringify(sorted));
  } catch {}
  return sorted;
}

/**
 * Immutable Audit Protection:
 * Vendor/cashier tampering is strictly prevented by locking the active sales ledger.
 * No reset or deletion of recorded sales is permitted.
 */
export function isLedgerAuditLocked(): boolean {
  return true;
}
