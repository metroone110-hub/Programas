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
  saveDishRest, 
  deleteDishRest 
} from './firestoreRestClient';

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

  // 2. Lecture principale via Worker Cloudflare SQLite (/api/dishes, zéro quota Firestore)
  fetchDishesWithStatus()
    .then((res) => {
      if (unmounted) return;
      if (res.ok) {
        const sorted = [...res.dishes].sort((a, b) => (b.isAvailable ? 1 : 0) - (a.isAvailable ? 1 : 0));
        setLocalCachedDishes(sorted);
        onUpdate(sorted);
        return;
      }

      // Fallback dev local uniquement si /api/dishes indisponible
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
    })
    .catch((err) => {
      console.warn('Initial fetch dishes notice:', err);
    });

  return () => {
    unmounted = true;
    if (unsubscribeSdk) {
      try {
        unsubscribeSdk();
      } catch {}
    }
  };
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

    const restOk = await saveDishRest(finalDish);
    let sdkOk = false;

    if (!restOk) {
      try {
        const dishRef = doc(db, DISHES_COLLECTION, finalDish.id);
        await setDoc(dishRef, finalDish, { merge: true });
        sdkOk = true;
      } catch (sdkErr: any) {
        console.warn('Firestore SDK setDoc dish note:', sdkErr);
      }
    }

    if (!restOk && !sdkOk) {
      return {
        success: false,
        error: 'Authentification Administrateur requise pour publier un plat sur le serveur.'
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
export async function toggleDishAvailabilityInFirestore(dishId: string, isAvailable: boolean): Promise<void> {
  const current = getLocalCachedDishes();
  const updated = current.map(d => d.id === dishId ? { ...d, isAvailable } : d);
  setLocalCachedDishes(updated);

  const targetDish = updated.find(d => d.id === dishId);
  if (targetDish) {
    const ok = await saveDishRest(targetDish).catch(() => false);
    if (ok) return;
  }

  try {
    const dishRef = doc(db, DISHES_COLLECTION, dishId);
    await updateDoc(dishRef, { isAvailable });
  } catch (err) {
    console.warn('Failed to update dish availability fallback:', err);
  }
}

/**
 * Delete a single dish permanently
 */
export async function removeDishFromFirestore(dishId: string): Promise<void> {
  const current = getLocalCachedDishes();
  const updated = current.filter(d => d.id !== dishId);
  setLocalCachedDishes(updated);

  const ok = await deleteDishRest(dishId).catch(() => false);
  if (ok) return;

  try {
    const dishRef = doc(db, DISHES_COLLECTION, dishId);
    await deleteDoc(dishRef);
  } catch (err) {
    console.warn('Failed to delete dish fallback:', err);
  }
}

/**
 * Delete all dishes permanently
 */
export async function clearAllDishesFromFirestore(): Promise<void> {
  setLocalCachedDishes([]);
  try {
    const cloudDishes = await fetchDishesRest().catch(() => []);
    for (const d of cloudDishes) {
      if (d?.id) {
        await deleteDishRest(d.id).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('Failed to clear dishes:', err);
  }
}
