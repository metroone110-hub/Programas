import { MonthlySpendingSummary, MealTicket, PaymentReceipt, UserProfile } from '../types';
import { getFirebaseIdToken } from './firebaseAuthClient';

const SYNC_TOKEN_PREFIX = 'crou_sync_token_';
const VERIFIED_RECEIPTS_PREFIX = 'crou_verified_receipts_v1_';

function getStoredSyncToken(matricule?: string): string {
  if (!matricule) return '';
  try {
    return localStorage.getItem(`${SYNC_TOKEN_PREFIX}${matricule.trim().toUpperCase()}`) || '';
  } catch {
    return '';
  }
}

function getAbidjanCurrentMonthKey(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Abidjan',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  return `${y}-${m}`;
}

function getAbidjanMonthLabel(d: Date = new Date()): string {
  const raw = d.toLocaleDateString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    month: 'long',
    year: 'numeric',
  });
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Ce mois';
}

function getReceiptsStorageKey(matricule?: string): string {
  return `${VERIFIED_RECEIPTS_PREFIX}${String(matricule || 'anon').trim().toUpperCase()}`;
}

function readCachedVerifiedReceipts(matricule?: string): PaymentReceipt[] {
  if (!matricule) return [];
  try {
    const raw = localStorage.getItem(getReceiptsStorageKey(matricule));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedVerifiedReceipts(matricule: string | undefined, receipts: PaymentReceipt[]) {
  if (!matricule) return;
  try {
    if (receipts.length === 0) {
      localStorage.removeItem(getReceiptsStorageKey(matricule));
    } else {
      localStorage.setItem(getReceiptsStorageKey(matricule), JSON.stringify(receipts.slice(0, 60)));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function saveVerifiedCheckoutReceipt(matricule: string | undefined, receipt: PaymentReceipt) {
  if (!matricule || !receipt?.id) return;
  const current = readCachedVerifiedReceipts(matricule);
  const deduped = [receipt, ...current.filter((r) => r.id !== receipt.id)];
  writeCachedVerifiedReceipts(matricule, deduped);
}

function emptySummary(): MonthlySpendingSummary {
  return {
    monthKey: getAbidjanCurrentMonthKey(),
    monthLabel: getAbidjanMonthLabel(),
    totalSpentFcfa: 0,
    ticketsBoughtCount: 0,
    mealsTakenCount: 0,
    subsidiesSavedFcfa: 0,
    ordersCount: 0,
  };
}

export function buildLocalReceiptsFallback(user: UserProfile): {
  receipts: PaymentReceipt[];
  summary: MonthlySpendingSummary;
} {
  // Never synthesize receipts from savedTickets (admin grants, gifts, or starter tickets).
  // Only return genuinely verified checkout receipts previously synced from the server.
  const cached = readCachedVerifiedReceipts(user.matricule);
  if (cached.length === 0) {
    return {
      receipts: [],
      summary: emptySummary(),
    };
  }

  const currentMonthKey = getAbidjanCurrentMonthKey();
  let totalSpentFcfa = 0;
  let ticketsBoughtCount = 0;
  let ordersCount = 0;
  for (const r of cached) {
    const mk = getAbidjanCurrentMonthKey(new Date(r.createdAtIso || Date.now()));
    if (mk === currentMonthKey) {
      totalSpentFcfa += Number(r.amountFcfa || 0);
      ticketsBoughtCount += Number(r.ticketCount || 0);
      ordersCount += 1;
    }
  }

  return {
    receipts: cached,
    summary: {
      monthKey: currentMonthKey,
      monthLabel: getAbidjanMonthLabel(),
      totalSpentFcfa,
      ticketsBoughtCount,
      mealsTakenCount: 0,
      subsidiesSavedFcfa: ticketsBoughtCount * 300,
      ordersCount,
    },
  };
}

export async function fetchStudentReceiptsAndSummary(user: UserProfile): Promise<{
  receipts: PaymentReceipt[];
  summary: MonthlySpendingSummary;
}> {
  const fallback = buildLocalReceiptsFallback(user);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const fbToken = await getFirebaseIdToken().catch(() => null);
    if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;
    const syncToken = getStoredSyncToken(user.matricule);

    const res = await fetch('/api/student/receipts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ syncToken }),
    });
    if (!res.ok) return fallback;
    const data: any = await res.json().catch(() => null);
    if (!data?.success || !Array.isArray(data.receipts) || !data.summary) {
      return fallback;
    }
    writeCachedVerifiedReceipts(user.matricule, data.receipts);
    return {
      receipts: data.receipts,
      summary: data.summary,
    };
  } catch {
    return fallback;
  }
}

export function buildReceiptFromCheckout(params: {
  reference: string;
  paymentId: string;
  amountFcfa: number;
  baseAmountFcfa: number;
  feesAmountFcfa: number;
  paymentMethod: string;
  user: UserProfile;
  tickets: MealTicket[];
  items?: Array<{ dishName: string; quantity: number; canteenName?: string }>;
}): PaymentReceipt {
  const now = new Date();
  const items =
    params.items && params.items.length > 0
      ? params.items.map((it) => ({
          dishName: it.dishName,
          quantity: it.quantity,
          unitPriceFcfa: 200,
        }))
      : [
          {
            dishName: params.tickets[0]?.dishName || 'Ticket Repas CROU',
            quantity: Math.max(1, params.tickets.length),
            unitPriceFcfa: 200,
          },
        ];

  const receipt: PaymentReceipt = {
    id: params.paymentId || params.reference,
    reference: params.reference || params.paymentId,
    paymentId: params.paymentId || params.reference,
    studentName: params.user.displayName || 'Étudiant UPGC',
    studentMatricule: params.user.matricule || params.user.uid,
    amountFcfa: params.amountFcfa,
    baseAmountFcfa: params.baseAmountFcfa,
    feesAmountFcfa: params.feesAmountFcfa,
    ticketCount: Math.max(1, params.tickets.length || items.reduce((s, i) => s + i.quantity, 0)),
    paymentMethod: params.paymentMethod || 'Wave',
    canteenName:
      params.tickets[0]?.canteenName ||
      params.items?.[0]?.canteenName ||
      'Restaurant Universitaire 1 - Campus UPGC',
    items,
    ticketNumbers: params.tickets.map((t) => t.ticketNumber),
    createdAtIso: now.toISOString(),
    displayDate: now.toLocaleDateString('fr-FR', { timeZone: 'Africa/Abidjan' }),
    displayTime: now.toLocaleTimeString('fr-FR', {
      timeZone: 'Africa/Abidjan',
      hour: '2-digit',
      minute: '2-digit',
    }),
    status: 'paid',
  };

  saveVerifiedCheckoutReceipt(params.user.matricule, receipt);
  return receipt;
}
