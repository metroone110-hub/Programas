import { 
  collection, 
  doc, 
  getDocs, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  onSnapshot 
} from 'firebase/firestore';
import { auth, db, OperationType, handleFirestoreError } from './firebase';
import { Dish } from '../types';
import { compressImage } from '../utils/imageCompressor';
import { 
  fetchDishesRest,
  fetchDishesWithStatus,
  saveDishRestDetailed, 
  deleteDishRest,
  deleteDishRestDetailed
} from './firestoreRestClient';
import { subscribeLiveEvents } from './liveSync';

const DISHES_COLLECTION = 'crou_dishes';
const LOCAL_DISHES_KEY = 'crou_published_dishes';

// STRICT RULE: No hardcoded default dishes. The administration has 100% control over the menu.
export const DEFAULT_UPGC_DISHES: Dish[] = [];

/**
 * Get cached dishes from localStorage.
 */
export function getLocalCachedDishes(): Dish[] {
  try {
    const raw = localStorage.getItem(LOCAL_DISHES_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch {}
  return [];
}

/**
 * Save dishes to local cache
 */
export function setLocalCachedDishes(dishes: Dish[]): void {
  try {
    localStorage.setItem(LOCAL_DISHES_KEY, JSON.stringify(dishes));
  } catch {}
}

/**
 * Real-time dual-channel synchronization to dishes in Firestore across ALL connected devices.
 */
export function subscribeToDishes(onUpdate: (dishes: Dish[]) => void): () => void {
  // 1. Rendu immédiat depuis le cache local
  const initialCache = getLocalCachedDishes();
  if (initialCache.length > 0) {
    onUpdate(initialCache);
  }

  let unsubscribeSdk: (() => void) | null = null;
  let unmounted = false;

  const refreshWorkerDishes = async () => {
    if (unmounted) return false;
    try {
      const res = await fetchDishesWithStatus();
      if (unmounted) return false;
      if (res.ok) {
        const sorted = [...res.dishes].sort((a, b) => (b.isAvailable ? 1 : 0) - (a.isAvailable ? 1 : 0));
        const current = getLocalCachedDishes();
        if (JSON.stringify(sorted) !== JSON.stringify(current) || sorted.length === 0) {
          setLocalCachedDishes(sorted);
          onUpdate(sorted);
        }
        return true;
      }
    } catch (err) {
      console.warn('Dishes refresh notice:', err);
    }
    return false;
  };

  // 2. Lecture principale via Worker Cloudflare SQLite (/api/dishes) + fallback Firestore local
  refreshWorkerDishes().then((ok) => {
    if (unmounted || ok) return;
    try {
      const dishesCol = collection(db, DISHES_COLLECTION);
      unsubscribeSdk = onSnapshot(
        dishesCol,
        (snapshot) => {
          if (snapshot.empty) return;
          const fetchedDishes: Dish[] = [];
          snapshot.forEach((docSnap) => {
            fetchedDishes.push({
              id: docSnap.id,
              ...(docSnap.data() as Omit<Dish, 'id'>)
            });
          });
          fetchedDishes.sort((a, b) => (b.isAvailable ? 1 : 0) - (a.isAvailable ? 1 : 0));
          setLocalCachedDishes(fetchedDishes);
          onUpdate(fetchedDishes);
        },
        () => {}
      );
    } catch {}
  });

  // 3. Mise à jour instantanée en temps réel via WebSocket LiveHub
  const unsubLive = subscribeLiveEvents(['dishes:updated'], () => {
    void refreshWorkerDishes();
  });

  // 4. Filet de sécurité léger toutes les 60s quand l'onglet est visible
  const intervalId =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (!unmounted && (typeof document === 'undefined' || !document.hidden)) {
            void refreshWorkerDishes();
          }
        }, 60_000)
      : null;

  const onPullRefresh = () => {
    void refreshWorkerDishes();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('crou:pull-refresh', onPullRefresh);
  }

  return () => {
    unmounted = true;
    unsubLive();
    if (intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(intervalId);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('crou:pull-refresh', onPullRefresh);
    }
    if (unsubscribeSdk) {
      try {
        unsubscribeSdk();
      } catch {}
    }
  };
}

/**
 * Force an immediate fetch of dishes from Worker/Firestore.
 */
export async function refreshDishesFromServer(): Promise<Dish[]> {
  try {
    const res = await fetchDishesWithStatus();
    if (res.ok) {
      const sorted = [...res.dishes].sort((a, b) => (b.isAvailable ? 1 : 0) - (a.isAvailable ? 1 : 0));
      setLocalCachedDishes(sorted);
      return sorted;
    }
    const fallback = await fetchDishesRest();
    if (fallback) {
      fallback.sort((a, b) => (b.isAvailable ? 1 : 0) - (a.isAvailable ? 1 : 0));
      setLocalCachedDishes(fallback);
      return fallback;
    }
  } catch (err) {
    console.warn('Force refresh dishes notice:', err);
  }
  return getLocalCachedDishes();
}

/**
 * Publish a new dish from Administration to Cloudflare SQLite (/api/dishes).
 */
export async function publishDishToFirestore(dish: Dish): Promise<{ success: boolean; error?: string }> {
  try {
    const finalDish: Dish = { ...dish };
    
    // Auto-compress high-res phone camera photos to lightweight JPEG (~30-50KB)
    if (finalDish.imageUrl && finalDish.imageUrl.length > 30000) {
      try {
        finalDish.imageUrl = await compressImage(finalDish.imageUrl, 550, 550, 0.68);
      } catch (compErr) {
        console.warn('Image compression note:', compErr);
      }
    }

    if (!finalDish.canteenId || finalDish.canteenId === 'resto-upgc-1' || finalDish.canteenId === 'resto-upgc-2') {
      finalDish.canteenId = 'all';
    }

    const restRes = await saveDishRestDetailed(finalDish);
    let sdkOk = false;

    if (!restRes.ok) {
      try {
        const dishRef = doc(db, DISHES_COLLECTION, finalDish.id);
        await setDoc(dishRef, finalDish, { merge: true });
        sdkOk = true;
      } catch (sdkErr: any) {
        console.warn('Firestore SDK setDoc dish note:', sdkErr);
      }
    }

    if (!restRes.ok && !sdkOk) {
      return {
        success: false,
        error: restRes.error || 'Authentification Administrateur requise pour publier un plat sur le serveur.'
      };
    }

    const current = getLocalCachedDishes();
    const updated = [finalDish, ...current.filter(d => d.id !== finalDish.id)];
    setLocalCachedDishes(updated);

    return { success: true };
  } catch (err: any) {
    console.error('Failed to sync dish:', err);
    return { success: false, error: err?.message || 'Erreur lors de la publication du plat.' };
  }
}

/**
 * Toggle dish availability in Cloudflare SQLite
 */
export async function toggleDishAvailabilityInFirestore(
  dishId: string,
  isAvailable: boolean,
  dishSnapshot?: Dish
): Promise<{ success: boolean; error?: string }> {
  const previous = getLocalCachedDishes();
  const existing = previous.find(d => d.id === dishId) || dishSnapshot;
  const updated = previous.map(d => d.id === dishId ? { ...d, isAvailable } : d);
  setLocalCachedDishes(updated);

  const targetDish = updated.find(d => d.id === dishId) || (existing ? { ...existing, isAvailable } : undefined);
  let restRes: { ok: boolean; error?: string } = { ok: false };
  if (targetDish) {
    restRes = await saveDishRestDetailed(targetDish);
    if (restRes.ok) return { success: true };
  }

  try {
    const dishRef = doc(db, DISHES_COLLECTION, dishId);
    await updateDoc(dishRef, { isAvailable });
    return { success: true };
  } catch (err: any) {
    setLocalCachedDishes(previous);
    return {
      success: false,
      error: restRes.error || err?.message || 'Impossible de modifier ce plat.'
    };
  }
}

/**
 * Delete a single dish permanently
 */
export async function removeDishFromFirestore(dishId: string): Promise<{ success: boolean; error?: string }> {
  const previous = getLocalCachedDishes();
  const updated = previous.filter(d => d.id !== dishId);
  setLocalCachedDishes(updated);

  const restRes = await deleteDishRestDetailed(dishId);
  if (restRes.ok) return { success: true };

  try {
    const dishRef = doc(db, DISHES_COLLECTION, dishId);
    await deleteDoc(dishRef);
    return { success: true };
  } catch (err: any) {
    setLocalCachedDishes(previous);
    return {
      success: false,
      error: restRes.error || err?.message || 'Impossible de supprimer ce plat.'
    };
  }
}

/**
 * Delete all dishes permanently
 */
export async function clearAllDishesFromFirestore(): Promise<{ success: boolean; error?: string }> {
  const previous = getLocalCachedDishes();
  setLocalCachedDishes([]);
  try {
    const cloudDishes = await fetchDishesRest().catch(() => []);
    for (const d of cloudDishes) {
      if (d?.id) {
        const res = await deleteDishRestDetailed(d.id);
        if (!res.ok) {
          setLocalCachedDishes(previous);
          return { success: false, error: res.error || 'Suppression partielle refusée.' };
        }
      }
    }
    return { success: true };
  } catch (err: any) {
    setLocalCachedDishes(previous);
    return { success: false, error: err?.message || 'Erreur lors de la réinitialisation.' };
  }
}
