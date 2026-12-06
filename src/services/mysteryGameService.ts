import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  limit,
  setDoc,
  updateDoc,
  writeBatch
} from 'firebase/firestore';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError
} from './firebase';
import { subscribeLiveEvents } from './liveSync';
import {
  MealType,
  MysterySeason,
  MysterySeasonAdminStats,
  MysterySeasonVault,
  MysterySeasonVote,
  MysteryRevealedCard
} from '../types';

const SEASONS_COLLECTION = 'mystery_seasons';
const VAULT_SUBCOLLECTION = 'admin_vault';
const VAULT_DOC_ID = 'secret';
const VOTES_SUBCOLLECTION = 'votes';

const ADMIN_TOKEN_KEY = 'crou_admin_token';
const SYNC_TOKEN_PREFIX = 'crou_sync_token_';
const USER_PROFILE_KEY = 'crou_user_profile';
const LOCAL_ADMIN_REFRESH_EVENT = 'crou-mystery-admin-refresh';
const LOCAL_VOTE_REFRESH_EVENT = 'crou-mystery-vote-refresh';

/**
 * Mélange cryptographique aléatoire (Fisher–Yates avec crypto.getRandomValues)
 * garantissant une permutation équiprobable des 3 plats cachés derrière les cartes 01, 02, 03.
 */
export function shuffleHiddenDishesCryptographic(
  dishes: [string, string, string]
): [string, string, string] {
  const arr = [...dishes] as [string, string, string];
  const randomBuffer = new Uint32Array(arr.length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBuffer);
  } else {
    for (let i = 0; i < randomBuffer.length; i++) {
      randomBuffer[i] = Math.floor(Math.random() * 0xffffffff);
    }
  }

  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomBuffer[i] % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildSafeSeasonId(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  let rand = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    rand = buf[0].toString(36).slice(0, 6);
  } else {
    rand = Math.random().toString(36).slice(2, 8);
  }
  return `season_${y}${m}${d}_${rand}`;
}

function notifyWindowEvent(name: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name));
  }
}

function readStoredAdminToken(): string {
  try {
    return (localStorage.getItem(ADMIN_TOKEN_KEY) || '').trim();
  } catch {
    return '';
  }
}

function readStoredMatricule(explicitMatricule?: string): string {
  if (explicitMatricule && explicitMatricule.trim()) {
    return explicitMatricule.trim().toUpperCase();
  }
  try {
    const raw = localStorage.getItem(USER_PROFILE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return String(parsed?.matricule || '').trim().toUpperCase();
  } catch {
    return '';
  }
}

function readStoredSyncToken(explicitMatricule?: string): string {
  try {
    const mat = readStoredMatricule(explicitMatricule);
    if (!mat) return '';
    return (localStorage.getItem(`${SYNC_TOKEN_PREFIX}${mat}`) || '').trim();
  } catch {
    return '';
  }
}

async function getFirebaseIdTokenSafe(): Promise<string> {
  try {
    await (auth as any).authStateReady?.();
  } catch {}
  try {
    if (auth.currentUser) {
      return (await auth.currentUser.getIdToken()) || '';
    }
  } catch {}
  return '';
}

async function buildWorkerAdminHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const adminTok = readStoredAdminToken();
  if (adminTok) {
    headers['X-Admin-Token'] = adminTok;
  }
  const fbTok = await getFirebaseIdTokenSafe();
  if (fbTok) {
    headers['Authorization'] = `Bearer ${fbTok}`;
  }
  return headers;
}

async function buildWorkerStudentHeaders(explicitMatricule?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const syncTok = readStoredSyncToken(explicitMatricule);
  if (syncTok) {
    headers['X-Sync-Token'] = syncTok;
  }
  const fbTok = await getFirebaseIdTokenSafe();
  if (fbTok) {
    headers['Authorization'] = `Bearer ${fbTok}`;
  }
  return headers;
}

type WorkerJsonOutcome<T = any> =
  | { workerAvailable: true; ok: boolean; status: number; data: T }
  | { workerAvailable: false };

async function fetchWorkerJson<T = any>(
  url: string,
  init: RequestInit = {}
): Promise<WorkerJsonOutcome<T>> {
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...init
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      return { workerAvailable: false };
    }
    const data = (await res.json()) as T;
    return { workerAvailable: true, ok: res.ok, status: res.status, data };
  } catch {
    return { workerAvailable: false };
  }
}

/**
 * Écoute en temps réel la session saisonnière courante (active ou révélée).
 * Retourne null entre deux saisons (ou si toutes les sessions sont archivées).
 */
export function subscribeToCurrentMysterySeason(
  onUpdate: (season: MysterySeason | null) => void,
  onError?: (message: string) => void
): () => void {
  let stopped = false;
  let unsubFirestore: (() => void) | null = null;

  const refreshFromWorker = async (): Promise<boolean> => {
    const headers = await buildWorkerStudentHeaders();
    const res = await fetchWorkerJson<{ success?: boolean; season?: MysterySeason | null }>(
      '/api/mystery-game/current',
      { headers }
    );
    if (stopped) return true;
    if (!res.workerAvailable) return false;
    if (res.ok && res.data?.success !== false) {
      onUpdate(res.data?.season ?? null);
    }
    return true;
  };

  const unsubLive = subscribeLiveEvents(['mystery:updated'], () => {
    void refreshFromWorker();
  });

  const onLocalRefresh = () => {
    void refreshFromWorker();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener(LOCAL_VOTE_REFRESH_EVENT, onLocalRefresh);
    window.addEventListener(LOCAL_ADMIN_REFRESH_EVENT, onLocalRefresh);
    window.addEventListener('crou:pull-refresh', onLocalRefresh);
  }

  let pollTimer: number | null = null;

  void refreshFromWorker().then((usedWorker) => {
    if (stopped) return;
    if (usedWorker) {
      pollTimer = window.setInterval(() => {
        if (!stopped && (typeof document === 'undefined' || !document.hidden)) {
          void refreshFromWorker();
        }
      }, 25_000);
      return;
    }

    // Fallback Firestore SDK (aperçu local sans Cloudflare Worker)
    const q = query(
      collection(db, SEASONS_COLLECTION),
      orderBy('createdAt', 'desc'),
      limit(5)
    );

    unsubFirestore = onSnapshot(
      q,
      (snapshot) => {
        if (snapshot.empty) {
          onUpdate(null);
          return;
        }

        const seasons = snapshot.docs.map((docSnap) => ({
          ...(docSnap.data() as MysterySeason),
          id: docSnap.id
        }));

        const active = seasons.find((s) => s.status === 'active');
        if (active) {
          onUpdate(active);
          return;
        }

        const revealed = seasons.find((s) => s.status === 'revealed');
        if (revealed) {
          onUpdate(revealed);
          return;
        }

        onUpdate(null);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, SEASONS_COLLECTION);
        } catch (wrapped) {
          onError?.(wrapped instanceof Error ? wrapped.message : 'Erreur de lecture du jeu.');
        }
      }
    );
  });

  return () => {
    stopped = true;
    unsubLive();
    if (pollTimer !== null) clearInterval(pollTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener(LOCAL_VOTE_REFRESH_EVENT, onLocalRefresh);
      window.removeEventListener(LOCAL_ADMIN_REFRESH_EVENT, onLocalRefresh);
      window.removeEventListener('crou:pull-refresh', onLocalRefresh);
    }
    if (unsubFirestore) {
      try {
        unsubFirestore();
      } catch {}
    }
  };
}

/**
 * Liste complète des saisons (actives, révélées et archivées) pour l'administration.
 */
export function subscribeToAllMysterySeasonsAdmin(
  onUpdate: (seasons: MysterySeason[]) => void,
  onError?: (message: string) => void
): () => void {
  let stopped = false;
  let unsubFirestore: (() => void) | null = null;

  const refreshAdmin = async (): Promise<boolean> => {
    const headers = await buildWorkerAdminHeaders();
    const res = await fetchWorkerJson<{
      success?: boolean;
      seasons?: MysterySeason[];
      error?: string;
    }>('/api/admin/mystery-game', { headers });

    if (stopped) return true;
    if (!res.workerAvailable) return false;

    if (res.ok && res.data?.success) {
      onUpdate(Array.isArray(res.data.seasons) ? res.data.seasons : []);
    } else {
      onError?.(res.data?.error || 'Authentification Administrateur requise.');
    }
    return true;
  };

  const unsubLive = subscribeLiveEvents(['mystery:updated'], () => {
    void refreshAdmin();
  });

  const onLocalRefresh = () => {
    void refreshAdmin();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener(LOCAL_ADMIN_REFRESH_EVENT, onLocalRefresh);
    window.addEventListener('crou:pull-refresh', onLocalRefresh);
  }

  let pollTimer: number | null = null;

  void refreshAdmin().then((usedWorker) => {
    if (stopped) return;
    if (usedWorker) {
      pollTimer = window.setInterval(() => {
        if (!stopped && (typeof document === 'undefined' || !document.hidden)) {
          void refreshAdmin();
        }
      }, 20_000);
      return;
    }

    const q = query(
      collection(db, SEASONS_COLLECTION),
      orderBy('createdAt', 'desc'),
      limit(20)
    );

    unsubFirestore = onSnapshot(
      q,
      (snapshot) => {
        const seasons = snapshot.docs.map((docSnap) => ({
          ...(docSnap.data() as MysterySeason),
          id: docSnap.id
        }));
        onUpdate(seasons);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, SEASONS_COLLECTION);
        } catch (wrapped) {
          onError?.(wrapped instanceof Error ? wrapped.message : 'Accès admin requis.');
        }
      }
    );
  });

  return () => {
    stopped = true;
    unsubLive();
    if (pollTimer !== null) clearInterval(pollTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener(LOCAL_ADMIN_REFRESH_EVENT, onLocalRefresh);
      window.removeEventListener('crou:pull-refresh', onLocalRefresh);
    }
    if (unsubFirestore) {
      try {
        unsubFirestore();
      } catch {}
    }
  };
}

/**
 * Vérifie en temps réel si l'étudiant connecté a déjà voté pour cette saison.
 */
export function subscribeToMySeasonalVote(
  seasonId: string,
  voterUid: string,
  onUpdate: (vote: MysterySeasonVote | null) => void,
  studentMatricule?: string
): () => void {
  if (!seasonId || (!voterUid && !studentMatricule)) {
    onUpdate(null);
    return () => {};
  }

  let stopped = false;
  let unsubFirestore: (() => void) | null = null;

  const refreshMyVote = async (): Promise<boolean> => {
    const headers = await buildWorkerStudentHeaders(studentMatricule);
    if (!headers['Authorization'] && !headers['X-Sync-Token']) {
      // Pas de jeton Worker : si Firebase Auth absent, retourne null sans bloquer
    }
    const res = await fetchWorkerJson<{
      success?: boolean;
      season?: MysterySeason | null;
      myVote?: MysterySeasonVote | null;
    }>('/api/mystery-game/current', { headers });

    if (stopped) return true;
    if (!res.workerAvailable) return false;
    if (res.ok && res.data?.myVote && res.data.myVote.seasonId === seasonId) {
      onUpdate(res.data.myVote);
    } else if (res.ok) {
      onUpdate(null);
    }
    return true;
  };

  const onLocalVote = () => {
    void refreshMyVote();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener(LOCAL_VOTE_REFRESH_EVENT, onLocalVote);
    window.addEventListener('crou:pull-refresh', onLocalVote);
  }

  void refreshMyVote().then((usedWorker) => {
    if (stopped || usedWorker) return;

    if (!voterUid) {
      onUpdate(null);
      return;
    }

    const votePath = `${SEASONS_COLLECTION}/${seasonId}/${VOTES_SUBCOLLECTION}/${voterUid}`;
    const voteRef = doc(db, SEASONS_COLLECTION, seasonId, VOTES_SUBCOLLECTION, voterUid);

    unsubFirestore = onSnapshot(
      voteRef,
      (docSnap) => {
        if (!docSnap.exists()) {
          onUpdate(null);
          return;
        }
        onUpdate(docSnap.data() as MysterySeasonVote);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, votePath);
        } catch {
          onUpdate(null);
        }
      }
    );
  });

  return () => {
    stopped = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener(LOCAL_VOTE_REFRESH_EVENT, onLocalVote);
      window.removeEventListener('crou:pull-refresh', onLocalVote);
    }
    if (unsubFirestore) {
      try {
        unsubFirestore();
      } catch {}
    }
  };
}

/**
 * Enregistre le choix unique de l'étudiant pour une saison donnée.
 */
export async function castMysteryVote(params: {
  seasonId: string;
  voterUid: string;
  studentMatricule?: string;
  slotIndex: number;
}): Promise<{ success: boolean; error?: string }> {
  const cleanSeasonId = (params.seasonId || '').trim();
  const cleanUid = (params.voterUid || '').trim();
  const slot = Math.trunc(params.slotIndex);

  if (!cleanSeasonId) {
    return { success: false, error: 'Session saisonnière introuvable.' };
  }
  if (slot < 0 || slot > 2) {
    return { success: false, error: 'Choix de carte invalide.' };
  }

  // 1. Voie principale Cloudflare Worker (authentification Matricule X-Sync-Token ou Firebase Bearer)
  const workerHeaders = await buildWorkerStudentHeaders(params.studentMatricule);
  const workerRes = await fetchWorkerJson<{
    success?: boolean;
    error?: string;
    vote?: MysterySeasonVote;
  }>('/api/mystery-game/vote', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...workerHeaders
    },
    body: JSON.stringify({
      seasonId: cleanSeasonId,
      slotIndex: slot,
      studentMatricule: params.studentMatricule?.trim().toUpperCase() || undefined
    })
  });

  if (workerRes.workerAvailable) {
    if (workerRes.ok && workerRes.data?.success) {
      notifyWindowEvent(LOCAL_VOTE_REFRESH_EVENT);
      return { success: true };
    }
    return {
      success: false,
      error: workerRes.data?.error || 'Impossible d’enregistrer votre choix pour cette saison.'
    };
  }

  // 2. Fallback Firestore SDK (aperçu local)
  if (!cleanUid || !auth.currentUser || auth.currentUser.uid !== cleanUid) {
    return {
      success: false,
      error: 'Reconnectez-vous (Google ou E-mail/Matricule) pour valider votre choix saisonnier.'
    };
  }

  const votePath = `${SEASONS_COLLECTION}/${cleanSeasonId}/${VOTES_SUBCOLLECTION}/${cleanUid}`;
  const payload: MysterySeasonVote = {
    seasonId: cleanSeasonId,
    voterUid: cleanUid,
    slotIndex: slot,
    createdAt: new Date().toISOString(),
    ...(params.studentMatricule
      ? { studentMatricule: params.studentMatricule.trim().toUpperCase().slice(0, 64) }
      : {})
  };

  try {
    await setDoc(doc(db, SEASONS_COLLECTION, cleanSeasonId, VOTES_SUBCOLLECTION, cleanUid), payload);
    return { success: true };
  } catch (error: any) {
    const rawMsg = String(error?.code || error?.message || '').toLowerCase();
    if (rawMsg.includes('permission') || rawMsg.includes('already-exists')) {
      try {
        handleFirestoreError(error, OperationType.CREATE, votePath);
      } catch {}
      return {
        success: false,
        error: 'Vous avez déjà choisi votre carte pour cette saison, ou la session vient de se fermer.'
      };
    }
    return {
      success: false,
      error: error?.message || 'Impossible d’enregistrer votre choix pour le moment.'
    };
  }
}

/**
 * Administration : crée une nouvelle session saisonnière avec 3 plats cachés
 * mélangés aléatoirement par l'algorithme.
 */
export async function createSeasonalMysteryGame(params: {
  seasonLabel: string;
  dishes: [string, string, string];
  mealType: MealType;
}): Promise<{ success: boolean; season?: MysterySeason; error?: string }> {
  const cleanLabel = (params.seasonLabel || '').trim().slice(0, 120);
  const cleanDishes = params.dishes.map((d) => d.trim().slice(0, 180)) as [string, string, string];

  if (cleanLabel.length < 2) {
    return { success: false, error: 'Indiquez un nom de saison (au moins 2 caractères).' };
  }
  if (cleanDishes.some((d) => d.length < 2)) {
    return { success: false, error: 'Saisissez les 3 noms de plats cachés avant de lancer.' };
  }

  const normalizedSet = new Set(cleanDishes.map((d) => d.toLowerCase()));
  if (normalizedSet.size < 3) {
    return { success: false, error: 'Les 3 plats cachés doivent être distincts.' };
  }

  // 1. Voie principale Cloudflare Worker (supporte Passkey, ADMIN-CROU et Google Admin)
  const adminHeaders = await buildWorkerAdminHeaders();
  const workerRes = await fetchWorkerJson<{
    success?: boolean;
    season?: MysterySeason;
    error?: string;
  }>('/api/admin/mystery-game/launch', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...adminHeaders
    },
    body: JSON.stringify({
      seasonLabel: cleanLabel,
      dishes: cleanDishes,
      mealType: params.mealType
    })
  });

  if (workerRes.workerAvailable) {
    if (workerRes.ok && workerRes.data?.success) {
      notifyWindowEvent(LOCAL_ADMIN_REFRESH_EVENT);
      return { success: true, season: workerRes.data.season };
    }
    return {
      success: false,
      error: workerRes.data?.error || 'Authentification Administrateur CROU requise.'
    };
  }

  // 2. Fallback Firestore SDK (aperçu local)
  const seasonId = buildSafeSeasonId();
  const createdAt = new Date().toISOString();
  const shuffledDishes = shuffleHiddenDishesCryptographic(cleanDishes);

  const seasonDoc: MysterySeason = {
    id: seasonId,
    seasonLabel: cleanLabel,
    mealType: params.mealType,
    status: 'active',
    cardCount: 3,
    revealedCards: [],
    winningDishName: '',
    totalVotes: 0,
    createdAt
  };

  const vaultDoc: MysterySeasonVault = {
    seasonId,
    shuffledDishes,
    originalInputs: cleanDishes,
    mealType: params.mealType,
    createdAt
  };

  try {
    const batch = writeBatch(db);

    const existingSnap = await getDocs(collection(db, SEASONS_COLLECTION));
    existingSnap.forEach((docSnap) => {
      const data = docSnap.data() as MysterySeason;
      if (data.status === 'active' || data.status === 'revealed') {
        batch.update(doc(db, SEASONS_COLLECTION, docSnap.id), {
          status: 'archived'
        });
      }
    });

    batch.set(doc(db, SEASONS_COLLECTION, seasonId), seasonDoc);
    batch.set(
      doc(db, SEASONS_COLLECTION, seasonId, VAULT_SUBCOLLECTION, VAULT_DOC_ID),
      vaultDoc
    );

    await batch.commit();
    return { success: true, season: seasonDoc };
  } catch (error: any) {
    try {
      handleFirestoreError(error, OperationType.WRITE, `${SEASONS_COLLECTION}/${seasonId}`);
    } catch {}
    return {
      success: false,
      error:
        error?.message ||
        'Connectez votre compte Google Administrateur pour lancer le jeu saisonnier.'
    };
  }
}

/**
 * Administration uniquement : écoute en temps réel le coffre secret (noms des 3 plats)
 * et l'ensemble des votes pour afficher les pourcentages exacts de chaque plat caché.
 */
export function subscribeToAdminMysteryStats(
  seasonId: string,
  onUpdate: (stats: MysterySeasonAdminStats | null) => void,
  onError?: (message: string) => void
): () => void {
  if (!seasonId) {
    onUpdate(null);
    return () => {};
  }

  let stopped = false;
  let unsubVault: (() => void) | null = null;
  let unsubVotes: (() => void) | null = null;

  const refreshStatsFromWorker = async (): Promise<boolean> => {
    const headers = await buildWorkerAdminHeaders();
    const res = await fetchWorkerJson<{
      success?: boolean;
      activeStats?: MysterySeasonAdminStats | null;
      error?: string;
    }>(`/api/admin/mystery-game?seasonId=${encodeURIComponent(seasonId)}`, { headers });

    if (stopped) return true;
    if (!res.workerAvailable) return false;

    if (res.ok && res.data?.success) {
      onUpdate(res.data.activeStats ?? null);
    } else if (res.data?.error) {
      onError?.(res.data.error);
    }
    return true;
  };

  const unsubLive = subscribeLiveEvents(['mystery:updated'], () => {
    void refreshStatsFromWorker();
  });

  const onLocalRefresh = () => {
    void refreshStatsFromWorker();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener(LOCAL_ADMIN_REFRESH_EVENT, onLocalRefresh);
    window.addEventListener('crou:pull-refresh', onLocalRefresh);
  }

  let pollTimer: number | null = null;

  void refreshStatsFromWorker().then((usedWorker) => {
    if (stopped) return;
    if (usedWorker) {
      pollTimer = window.setInterval(() => {
        if (!stopped && (typeof document === 'undefined' || !document.hidden)) {
          void refreshStatsFromWorker();
        }
      }, 10_000);
      return;
    }

    // Fallback Firestore SDK
    let latestVault: MysterySeasonVault | null = null;
    let latestVotes: MysterySeasonVote[] = [];

    const emit = () => {
      if (!latestVault || !Array.isArray(latestVault.shuffledDishes)) {
        onUpdate(null);
        return;
      }

      const counts = [0, 0, 0];
      for (const v of latestVotes) {
        if (v.slotIndex === 0 || v.slotIndex === 1 || v.slotIndex === 2) {
          counts[v.slotIndex] += 1;
        }
      }

      const total = counts[0] + counts[1] + counts[2];
      const slots = [0, 1, 2].map((slotIdx) => {
        const votes = counts[slotIdx];
        const percent = total > 0 ? Math.round((votes / total) * 100) : 0;
        return {
          slotIndex: slotIdx,
          dishName: latestVault!.shuffledDishes[slotIdx] || `Plat ${slotIdx + 1}`,
          votes,
          percent
        };
      });

      const sorted = [...slots].sort((a, b) => b.votes - a.votes);
      const leadingDishName = total > 0 ? sorted[0].dishName : null;

      onUpdate({
        seasonId,
        totalVotes: total,
        slots,
        leadingDishName
      });
    };

    const vaultPath = `${SEASONS_COLLECTION}/${seasonId}/${VAULT_SUBCOLLECTION}/${VAULT_DOC_ID}`;
    unsubVault = onSnapshot(
      doc(db, SEASONS_COLLECTION, seasonId, VAULT_SUBCOLLECTION, VAULT_DOC_ID),
      (snap) => {
        latestVault = snap.exists() ? (snap.data() as MysterySeasonVault) : null;
        emit();
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, vaultPath);
        } catch (wrapped) {
          onError?.(wrapped instanceof Error ? wrapped.message : 'Accès coffre admin refusé.');
        }
      }
    );

    const votesPath = `${SEASONS_COLLECTION}/${seasonId}/${VOTES_SUBCOLLECTION}`;
    unsubVotes = onSnapshot(
      collection(db, SEASONS_COLLECTION, seasonId, VOTES_SUBCOLLECTION),
      (snap) => {
        latestVotes = snap.docs.map((d) => d.data() as MysterySeasonVote);
        emit();
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, votesPath);
        } catch (wrapped) {
          onError?.(wrapped instanceof Error ? wrapped.message : 'Accès votes admin refusé.');
        }
      }
    );
  });

  return () => {
    stopped = true;
    unsubLive();
    if (pollTimer !== null) clearInterval(pollTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener(LOCAL_ADMIN_REFRESH_EVENT, onLocalRefresh);
      window.removeEventListener('crou:pull-refresh', onLocalRefresh);
    }
    if (unsubVault) {
      try {
        unsubVault();
      } catch {}
    }
    if (unsubVotes) {
      try {
        unsubVotes();
      } catch {}
    }
  };
}

/**
 * Administration : révèle officiellement les 3 plats cachés et le plat gagnant aux étudiants.
 */
export async function revealMysterySeason(params: {
  season: MysterySeason;
  stats: MysterySeasonAdminStats;
}): Promise<{ success: boolean; error?: string }> {
  const { season, stats } = params;
  if (!season?.id) {
    return { success: false, error: 'Session saisonnière introuvable.' };
  }

  // 1. Voie principale Cloudflare Worker
  const adminHeaders = await buildWorkerAdminHeaders();
  const workerRes = await fetchWorkerJson<{ success?: boolean; error?: string }>(
    '/api/admin/mystery-game/reveal',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...adminHeaders
      },
      body: JSON.stringify({ seasonId: season.id })
    }
  );

  if (workerRes.workerAvailable) {
    if (workerRes.ok && workerRes.data?.success) {
      notifyWindowEvent(LOCAL_ADMIN_REFRESH_EVENT);
      return { success: true };
    }
    return {
      success: false,
      error: workerRes.data?.error || 'Impossible de révéler cette saison.'
    };
  }

  // 2. Fallback Firestore SDK
  if (!stats?.slots || stats.slots.length !== 3) {
    return { success: false, error: 'Données de session incomplètes.' };
  }

  const revealedCards: MysteryRevealedCard[] = stats.slots.map((s) => ({
    slotIndex: s.slotIndex,
    dishName: s.dishName,
    votes: s.votes,
    percent: s.percent
  }));

  const sorted = [...revealedCards].sort((a, b) => b.votes - a.votes);
  const winningDishName = sorted[0]?.dishName || revealedCards[0].dishName;

  try {
    await updateDoc(doc(db, SEASONS_COLLECTION, season.id), {
      status: 'revealed',
      revealedCards,
      winningDishName,
      totalVotes: stats.totalVotes,
      revealedAt: new Date().toISOString()
    });
    return { success: true };
  } catch (error: any) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, `${SEASONS_COLLECTION}/${season.id}`);
    } catch {}
    return { success: false, error: error?.message || 'Impossible de révéler la saison.' };
  }
}

/**
 * Administration : archive la session saisonnière (le bloc disparaît de l'accueil étudiant jusqu'à la prochaine saison).
 */
export async function archiveMysterySeason(seasonId: string): Promise<{ success: boolean; error?: string }> {
  if (!seasonId) return { success: false, error: 'Identifiant de saison manquant.' };

  const adminHeaders = await buildWorkerAdminHeaders();
  const workerRes = await fetchWorkerJson<{ success?: boolean; error?: string }>(
    '/api/admin/mystery-game/archive',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...adminHeaders
      },
      body: JSON.stringify({ seasonId })
    }
  );

  if (workerRes.workerAvailable) {
    if (workerRes.ok && workerRes.data?.success) {
      notifyWindowEvent(LOCAL_ADMIN_REFRESH_EVENT);
      return { success: true };
    }
    return {
      success: false,
      error: workerRes.data?.error || 'Impossible d’archiver cette saison.'
    };
  }

  try {
    await updateDoc(doc(db, SEASONS_COLLECTION, seasonId), {
      status: 'archived'
    });
    return { success: true };
  } catch (error: any) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, `${SEASONS_COLLECTION}/${seasonId}`);
    } catch {}
    return { success: false, error: error?.message || 'Impossible d’archiver cette saison.' };
  }
}
