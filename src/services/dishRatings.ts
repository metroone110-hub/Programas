import { DishRatingSummary, UserProfile } from '../types';
import { getFirebaseIdToken } from './firebaseAuthClient';
import { enqueueOfflineAction } from './offlineSyncQueue';

const RATINGS_CACHE_KEY = 'crou_dish_ratings_cache';
const RATED_TICKETS_KEY = 'crou_rated_tickets_v1';
const RATED_DISHES_DAY_KEY = 'crou_rated_dishes_day_v1';
const SYNC_TOKEN_PREFIX = 'crou_sync_token_';

export function normalizeDishRatingKey(dishName?: string, dishId?: string): string {
  const cleanName = String(dishName || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return cleanName || String(dishId || '').trim() || 'plat-crou';
}

export function getCachedDishRatings(): Record<string, DishRatingSummary> {
  try {
    const raw = localStorage.getItem(RATINGS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function fetchDishRatings(): Promise<Record<string, DishRatingSummary>> {
  try {
    const res = await fetch('/api/dishes/ratings', { method: 'GET', cache: 'no-store' });
    if (!res.ok) return getCachedDishRatings();
    const data: any = await res.json().catch(() => null);
    if (data?.success && data?.ratings && typeof data.ratings === 'object') {
      try {
        localStorage.setItem(RATINGS_CACHE_KEY, JSON.stringify(data.ratings));
      } catch {}
      return data.ratings;
    }
    return getCachedDishRatings();
  } catch {
    return getCachedDishRatings();
  }
}

export function findRatingForDish(
  ratings: Record<string, DishRatingSummary>,
  dishName?: string,
  dishId?: string
): DishRatingSummary | null {
  if (dishId && ratings[dishId]) return ratings[dishId];
  const key = normalizeDishRatingKey(dishName, dishId);
  return ratings[key] || null;
}

export function hasRatedTicketLocally(ticketNumber?: string): boolean {
  if (!ticketNumber) return false;
  try {
    const raw = localStorage.getItem(RATED_TICKETS_KEY);
    if (!raw) return false;
    const arr = JSON.parse(raw);
    return Array.isArray(arr) && arr.includes(ticketNumber.toUpperCase());
  } catch {
    return false;
  }
}

export function markTicketRatedLocally(ticketNumber?: string): void {
  if (!ticketNumber) return;
  try {
    const raw = localStorage.getItem(RATED_TICKETS_KEY);
    const arr: string[] = raw ? JSON.parse(raw) : [];
    const upper = ticketNumber.toUpperCase();
    if (!arr.includes(upper)) {
      arr.unshift(upper);
      localStorage.setItem(RATED_TICKETS_KEY, JSON.stringify(arr.slice(0, 120)));
    }
  } catch {}
}

export function getTodayDishVoteLocally(dishName: string, dishId?: string): 'up' | 'down' | null {
  try {
    const raw = localStorage.getItem(RATED_DISHES_DAY_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw);
    const today = new Date().toISOString().slice(0, 10);
    const key = `${today}:${normalizeDishRatingKey(dishName, dishId)}`;
    const val = map?.[key];
    return val === 'up' || val === 'down' ? val : null;
  } catch {
    return null;
  }
}

function saveTodayDishVoteLocally(dishName: string, dishId: string | undefined, vote: 'up' | 'down') {
  try {
    const raw = localStorage.getItem(RATED_DISHES_DAY_KEY);
    const map = raw ? JSON.parse(raw) : {};
    const today = new Date().toISOString().slice(0, 10);
    const key = `${today}:${normalizeDishRatingKey(dishName, dishId)}`;
    map[key] = vote;
    localStorage.setItem(RATED_DISHES_DAY_KEY, JSON.stringify(map));
  } catch {}
}

export async function submitDishRating(params: {
  dishId?: string;
  dishName: string;
  ticketNumber?: string;
  vote: 'up' | 'down';
  user: UserProfile | null;
}): Promise<{ success: boolean; queuedOffline?: boolean; summary?: DishRatingSummary; error?: string }> {
  if (!params.user) {
    return { success: false, error: 'Connectez-vous pour donner votre avis.' };
  }

  const mat = params.user.matricule?.trim().toUpperCase();
  const syncToken = mat ? localStorage.getItem(`${SYNC_TOKEN_PREFIX}${mat}`) || '' : '';
  const bodyPayload = {
    dishId: params.dishId,
    dishName: params.dishName,
    ticketNumber: params.ticketNumber,
    vote: params.vote,
    syncToken,
  };

  const buildOptimisticSummary = (): DishRatingSummary => {
    const key = normalizeDishRatingKey(params.dishName, params.dishId);
    const existing = getCachedDishRatings()[key] || (params.dishId ? getCachedDishRatings()[params.dishId] : undefined);
    const up = (existing?.upCount || 0) + (params.vote === 'up' ? 1 : 0);
    const down = (existing?.downCount || 0) + (params.vote === 'down' ? 1 : 0);
    const total = up + down;
    return {
      dishKey: key,
      ...(params.dishId ? { dishId: params.dishId } : {}),
      dishName: params.dishName,
      upCount: up,
      downCount: down,
      totalVotes: total,
      satisfactionPercent: total > 0 ? Math.round((up / total) * 100) : 100,
    };
  };

  const queueForBackgroundSync = async () => {
    const key = normalizeDishRatingKey(params.dishName, params.dishId);
    await enqueueOfflineAction({
      id: params.ticketNumber
        ? `rating_${params.ticketNumber.toUpperCase()}`
        : `rating_${mat || 'guest'}_${key}_${new Date().toISOString().slice(0, 10)}`,
      type: 'dish_rating',
      endpoint: '/api/dishes/rate',
      payload: bodyPayload,
      label: `Avis sur ${params.dishName}`,
    });
    if (params.ticketNumber) {
      markTicketRatedLocally(params.ticketNumber);
    }
    saveTodayDishVoteLocally(params.dishName, params.dishId, params.vote);
    return {
      success: true,
      queuedOffline: true,
      summary: buildOptimisticSummary(),
    };
  };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return queueForBackgroundSync();
  }

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const fbToken = await getFirebaseIdToken().catch(() => null);
    if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;

    const res = await fetch('/api/dishes/rate', {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
    });
    const data: any = await res.json().catch(() => null);
    if (res.status >= 500) {
      return queueForBackgroundSync();
    }
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'Impossible d’enregistrer votre avis.' };
    }
    if (params.ticketNumber) {
      markTicketRatedLocally(params.ticketNumber);
    }
    saveTodayDishVoteLocally(params.dishName, params.dishId, params.vote);
    return { success: true, summary: data.summary };
  } catch {
    return queueForBackgroundSync();
  }
}
