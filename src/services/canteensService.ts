import { Canteen } from '../types';
import { INITIAL_CANTEENS } from '../data/mockData';
import { auth } from './firebase';
import { subscribeLiveEvents } from './liveSync';

const LOCAL_CANTEENS_KEY = 'crou_canteens_live_v1';

function mergeCanteensWithDefaults(remoteList: Partial<Canteen>[]): Canteen[] {
  const remoteMap = new Map<string, Partial<Canteen>>();
  for (const item of remoteList) {
    if (item && item.id) {
      remoteMap.set(item.id, item);
    }
  }

  const merged = INITIAL_CANTEENS.map((base) => {
    const override = remoteMap.get(base.id);
    if (!override) return base;
    return {
      ...base,
      status:
        override.status === 'ferme' || override.status === 'bientot_ouvert' || override.status === 'ouvert'
          ? override.status
          : base.status,
      crowdLevel:
        override.crowdLevel === 'moyen' || override.crowdLevel === 'eleve' || override.crowdLevel === 'faible'
          ? override.crowdLevel
          : base.crowdLevel,
      waitingTimeMinutes:
        typeof override.waitingTimeMinutes === 'number'
          ? override.waitingTimeMinutes
          : base.waitingTimeMinutes,
      openingHoursDejeuner: override.openingHoursDejeuner || base.openingHoursDejeuner,
      openingHoursDiner: override.openingHoursDiner || base.openingHoursDiner,
      name: override.name || base.name,
      address: override.address || base.address,
    };
  });

  // Also include any dynamically added extra canteens stored in backend
  for (const [id, extra] of remoteMap.entries()) {
    if (!INITIAL_CANTEENS.some((c) => c.id === id) && extra.name) {
      merged.push(extra as Canteen);
    }
  }

  return merged;
}

export function getCachedCanteens(): Canteen[] {
  try {
    const raw = localStorage.getItem(LOCAL_CANTEENS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return mergeCanteensWithDefaults(parsed);
      }
    }
  } catch {}
  return INITIAL_CANTEENS;
}

function setCachedCanteens(canteens: Canteen[]): void {
  try {
    localStorage.setItem(LOCAL_CANTEENS_KEY, JSON.stringify(canteens));
  } catch {}
}

export async function fetchCanteensWithStatus(): Promise<{ ok: boolean; canteens: Canteen[] }> {
  try {
    const res = await fetch('/api/canteens', { method: 'GET', cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return { ok: false, canteens: getCachedCanteens() };
    }
    const data: any = await res.json().catch(() => null);
    if (data?.success && Array.isArray(data?.canteens)) {
      const merged = mergeCanteensWithDefaults(data.canteens);
      setCachedCanteens(merged);
      return { ok: true, canteens: merged };
    }
  } catch {}
  return { ok: false, canteens: getCachedCanteens() };
}

export function subscribeToCanteens(onUpdate: (canteens: Canteen[]) => void): () => void {
  let stopped = false;

  onUpdate(getCachedCanteens());

  const refresh = () => {
    fetchCanteensWithStatus()
      .then((res) => {
        if (!stopped && res.ok) {
          onUpdate(res.canteens);
        }
      })
      .catch(() => {});
  };

  refresh();

  const unsubLive = subscribeLiveEvents(['canteens:updated'], () => {
    refresh();
  });

  const intervalId =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (!stopped && (typeof document === 'undefined' || !document.hidden)) {
            refresh();
          }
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

async function getAdminHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const tok = localStorage.getItem('crou_admin_token');
    if (tok) headers['X-Admin-Token'] = tok;
  } catch {}
  try {
    const fbTok = await auth.currentUser?.getIdToken?.();
    if (fbTok) headers['Authorization'] = `Bearer ${fbTok}`;
  } catch {}
  return headers;
}

export async function saveCanteenAdmin(
  canteen: Canteen
): Promise<{ success: boolean; canteen?: Canteen; error?: string }> {
  let workerUnavailable = false;
  try {
    const headers = await getAdminHeaders();
    const res = await fetch('/api/admin/canteens', {
      method: 'POST',
      headers,
      body: JSON.stringify(canteen),
    });
    const ct = res.headers.get('content-type') || '';
    if (res.status === 404 || !ct.includes('application/json')) {
      workerUnavailable = true;
    } else {
      const data: any = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const merged = mergeCanteensWithDefaults([
          ...getCachedCanteens().filter((c) => c.id !== canteen.id),
          data.canteen || canteen,
        ]);
        setCachedCanteens(merged);
        return { success: true, canteen: (data.canteen || canteen) as Canteen };
      }
      return {
        success: false,
        error: String(data?.error || 'Authentification administrateur requise pour modifier le restaurant.'),
      };
    }
  } catch {
    workerUnavailable = true;
  }

  if (workerUnavailable) {
    const merged = mergeCanteensWithDefaults([
      ...getCachedCanteens().filter((c) => c.id !== canteen.id),
      canteen,
    ]);
    setCachedCanteens(merged);
    return { success: true, canteen };
  }

  return { success: false, error: 'Impossible de sauvegarder l’état du restaurant.' };
}
