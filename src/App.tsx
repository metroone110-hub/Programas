import React, { Suspense, lazy, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Utensils,
  Search,
  ShieldCheck,
  CheckCircle2,
  ChefHat,
  ArrowRight,
  Mail,
  Radar,
  Radio,
  AlertTriangle,
  X,
  Bell,
  WifiOff,
  ShoppingBag
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  MotionRoot,
  ScrollProgressBar,
  ScreenTransition,
  Reveal,
  SwapPresence,
  TabPill,
  AnimatedNumber,
  Shimmer,
  spring,
  easeIOS,
  staggerParent,
} from './motion/kit';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import confetti from 'canvas-confetti';
import { Canteen, Dish, MealTicket, UserProfile, MealType, DishRatingSummary, PaymentReceipt } from './types';
import { INITIAL_CANTEENS } from './data/mockData';
import { ImageWithLoader } from './components/ImageWithLoader';
import {
  getLocalCachedDishes,
  subscribeToDishes,
  refreshDishesFromServer,
  publishDishToFirestore,
  toggleDishAvailabilityInFirestore,
  removeDishFromFirestore,
  clearAllDishesFromFirestore
} from './services/dishesService';
import {
  getCachedDishRatings,
  fetchDishRatings,
  findRatingForDish,
  submitDishRating,
  hasRatedTicketLocally,
  markTicketRatedLocally,
  normalizeDishRatingKey
} from './services/dishRatings';
import {
  getLocalUserProfile,
  saveLocalUserProfile,
  saveSyncToken,
  logoutUser,
  claimPaymentAndIssueTickets,
  syncStudentTicketsWithFirestore,
  subscribeToStudentProfile,
  subscribeToStudentTickets,
  hydrateOrCreateProfileForFirebaseUser,
  deduplicateTickets,
  loginWithGoogleFirebase
} from './services/studentAuth';
import { subscribeToFirebaseAuthState, consumeGoogleRedirectResult } from './services/firebaseAuthClient';
import { savePendingPassvoice2fa } from './services/passvoiceAuth';
import { patchStudentFieldsRest } from './services/firestoreRestClient';
import { recordTicketsSaleInLedger } from './services/dailyLedger';
import { Navbar } from './components/Navbar';
import { DishCard } from './components/DishCard';
const DishDetailModal = lazy(() => import('./components/DishDetailModal').then((m) => ({ default: m.DishDetailModal })));
import type { CartItem } from './components/CartDrawer';
const CartDrawer = lazy(() => import('./components/CartDrawer').then((m) => ({ default: m.CartDrawer })));
const PaymentCheckoutModal = lazy(() => import('./components/PaymentCheckoutModal').then((m) => ({ default: m.PaymentCheckoutModal })));
const BlackGatewayPortal = lazy(() => import('./components/BlackGatewayPortal').then((m) => ({ default: m.BlackGatewayPortal })));
const TicketModal = lazy(() => import('./components/TicketModal').then((m) => ({ default: m.TicketModal })));
const MyTicketsModal = lazy(() => import('./components/MyTicketsModal').then((m) => ({ default: m.MyTicketsModal })));
const AdminDashboard = lazy(() => import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard })));
const ReceiptsHistoryModal = lazy(() => import('./components/ReceiptsHistoryModal').then((m) => ({ default: m.ReceiptsHistoryModal })));
const ReceiptModal = lazy(() => import('./components/ReceiptModal').then((m) => ({ default: m.ReceiptModal })));
const PostScanRatingCard = lazy(() => import('./components/PostScanRatingCard').then((m) => ({ default: m.PostScanRatingCard })));
const WalletPassModal = lazy(() => import('./components/WalletPassModal').then((m) => ({ default: m.WalletPassModal })));
import { MobileBottomNav, BottomTabId } from './components/MobileBottomNav';
import { TicketCounterBox, QuickPaymentMethod } from './components/TicketCounterBox';
import { ProgramasIntro } from './components/ProgramasIntro';
import { AnimatedTitle } from './components/AnimatedTitle';
import { PinLock } from './components/PinLock';
const GeminiAssistantModal = lazy(() => import('./components/GeminiAssistantModal').then((m) => ({ default: m.GeminiAssistantModal })));
const TicketTransferModal = lazy(() => import('./components/TicketTransferModal').then((m) => ({ default: m.TicketTransferModal })));
const AndroidApkModal = lazy(() => import('./components/AndroidApkModal').then((m) => ({ default: m.AndroidApkModal })));
const NotificationsModal = lazy(() => import('./components/NotificationsModal').then((m) => ({ default: m.NotificationsModal })));
const TicketsView = lazy(() => import('./components/TicketsView').then((m) => ({ default: m.TicketsView })));
const ProfileView = lazy(() => import('./components/ProfileView').then((m) => ({ default: m.ProfileView })));
const RadarView = lazy(() => import('./components/RadarView').then((m) => ({ default: m.RadarView })));
import { LiveWeatherSky } from './components/LiveWeatherSky';
import { QueueConsentModal } from './components/QueueConsentModal';
import { MysteryDishGameCard } from './components/MysteryDishGameCard';
import { PullToRefresh } from './components/PullToRefresh';
import { useQueueLocation } from './hooks/useQueueLocation';
import { QueueRadarSnapshot, fetchQueueSnapshot, subscribeToQueueRadar } from './services/queueRadar';
import {
  LiveWeatherData,
  fetchLiveWeather,
  getCachedWeather
} from './services/weatherService';
import { checkPaymentStatus, getPendingPayment, clearPendingPayment } from './services/dexpayPayment';
import {
  syncSavedPushTokenOnBoot,
  getPushEnvironmentStatus,
  enableWebPushNotifications,
  isPushBannerDismissed,
  dismissPushBanner
} from './services/pushMessaging';
import { triggerHaptic } from './utils/haptics';
import {
  addNotification,
  getUnreadNotificationCount,
  subscribeToNotificationsChange,
  syncNotificationsFromWorker,
} from './utils/notifications';
import { setLiveStudentContext, subscribeLiveEvents } from './services/liveSync';
import {
  getCachedCanteens,
  fetchCanteensWithStatus,
  subscribeToCanteens,
  saveCanteenAdmin
} from './services/canteensService';
import {
  ThemeMode,
  getSavedTheme,
  applyTheme,
  toggleThemeMode,
  THEME_CHANGE_EVENT
} from './utils/theme';
import { parseDeepLinkFromLocation, clearOneShotDeepLinkParams } from './utils/deepLinks';

export const App: React.FC = () => {
  const [canteens, setCanteens] = useState<Canteen[]>(() => getCachedCanteens());
  const [selectedCanteen, setSelectedCanteen] = useState<Canteen>(() => getCachedCanteens()[0] || INITIAL_CANTEENS[0]);
  const [dishes, setDishes] = useState<Dish[]>(() => getLocalCachedDishes());
  const [isLoadingDishes, setIsLoadingDishes] = useState<boolean>(true);

  const [selectedMealType, setSelectedMealType] = useState<MealType>(() => {
    const hour = new Date().getHours();
    return hour >= 15 ? 'diner' : 'dejeuner';
  });
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [user, setUser] = useState<UserProfile | null>(() => {
    const local = getLocalUserProfile();
    if (local && local.isBlocked && local.role === 'student') {
      try {
        localStorage.removeItem('crou_remembered_matricule');
        localStorage.removeItem('crou_remembered_password');
      localStorage.removeItem('crou_remembered_email');
        localStorage.removeItem('crou_user_profile');
      } catch {}
      return null;
    }
    return local;
  });
  const [showBlackPortal, setShowBlackPortal] = useState<boolean>(false);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCartDrawer, setShowCartDrawer] = useState<boolean>(false);

  const [detailDish, setDetailDish] = useState<Dish | null>(null);
  const [showDetailModal, setShowDetailModal] = useState<boolean>(false);

  const [showWaveModal, setShowWaveModal] = useState<boolean>(false);
  const [preferredPayMethod, setPreferredPayMethod] = useState<QuickPaymentMethod>('wave');
  const [wavePaymentItems, setWavePaymentItems] = useState<
    Array<{
      dishId: string;
      dishName: string;
      quantity: number;
      mealType: 'dejeuner' | 'diner';
      canteenId: string;
      canteenName: string;
    }>
  >([]);
  const [waveTotalAmount, setWaveTotalAmount] = useState<number>(200);

  const [showMyTicketsModal, setShowMyTicketsModal] = useState<boolean>(false);
  const [showTransferModal, setShowTransferModal] = useState<boolean>(false);
  const [transferModalTicket, setTransferModalTicket] = useState<MealTicket | null>(null);
  const [walletModalTicket, setWalletModalTicket] = useState<MealTicket | null>(null);
  const [showGeminiModal, setShowGeminiModal] = useState<boolean>(false);
  const [showApkModal, setShowApkModal] = useState<boolean>(false);
  const [showNotificationsModal, setShowNotificationsModal] = useState<boolean>(false);
  const [showReceiptsModal, setShowReceiptsModal] = useState<boolean>(false);
  const [activeReceiptModal, setActiveReceiptModal] = useState<PaymentReceipt | null>(null);
  const [dishRatings, setDishRatings] = useState<Record<string, DishRatingSummary>>(() =>
    getCachedDishRatings()
  );
  const [postScanPrompt, setPostScanPrompt] = useState<{
    ticketNumber: string;
    dishName: string;
    dishId?: string;
  } | null>(null);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState<number>(() =>
    getUnreadNotificationCount()
  );
  const [activeTicket, setActiveTicket] = useState<MealTicket | null>(null);
  const [isAdminView, setIsAdminView] = useState<boolean>(false);
  const { isOnline } = useOnlineStatus();
  const [blockedAlertMessage, setBlockedAlertMessage] = useState<string | null>(null);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [pushBannerHidden, setPushBannerHidden] = useState<boolean>(() => {
    const env = getPushEnvironmentStatus();
    return !env.supported || env.permission !== 'default' || isPushBannerDismissed();
  });
  const [isEnablingPushBanner, setIsEnablingPushBanner] = useState<boolean>(false);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(null);
  const TAB_ORDER: BottomTabId[] = ['home', 'menu', 'radar', 'tickets', 'profile'];
  const [activeBottomTab, setActiveBottomTab] = useState<BottomTabId>(() => {
    if (typeof window !== 'undefined') {
      const h = window.location.hash.replace('#', '');
      if (h === 'menu' || h === 'radar' || h === 'tickets' || h === 'profile') return h;
    }
    return 'home';
  });
  const [slideDirection, setSlideDirection] = useState<number>(1);
  const activeTabRef = useRef<BottomTabId>(activeBottomTab);
  activeTabRef.current = activeBottomTab;

  useEffect(() => {
    const syncHash = () => {
      const h = window.location.hash.replace('#', '');
      if (h === 'home' || h === 'menu' || h === 'radar' || h === 'tickets' || h === 'profile') {
        const prevIdx = TAB_ORDER.indexOf(activeTabRef.current);
        const nextIdx = TAB_ORDER.indexOf(h);
        if (h !== activeTabRef.current) {
          setSlideDirection(nextIdx >= prevIdx ? 1 : -1);
          setActiveBottomTab(h);
        }
      }
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);
  const [radarSummary, setRadarSummary] = useState<QueueRadarSnapshot | null>(null);
  const [liveWeather, setLiveWeather] = useState<LiveWeatherData | null>(() =>
    getCachedWeather(
      INITIAL_CANTEENS[0].lat || 9.4174875,
      INITIAL_CANTEENS[0].lng || -5.6225469
    )
  );
  const [isRefreshingWeather, setIsRefreshingWeather] = useState<boolean>(false);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState<boolean>(false);
  const [introDone, setIntroDone] = useState<boolean>(false);
  const [pinUnlocked, setPinUnlocked] = useState<boolean>(false);
  const recoveringPendingRef = useRef<boolean>(false);
  const [theme, setTheme] = useState<ThemeMode>(() => getSavedTheme());

  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    applyTheme(theme, false);
    const onThemeEvent = (e: Event) => {
      const detail = (e as CustomEvent<ThemeMode>).detail;
      if (detail === 'dark' || detail === 'light') {
        setTheme(detail);
      }
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onThemeEvent);
  }, []);

  // Pre-warm lazy tab chunks during browser idle time so tab switching feels instant
  useEffect(() => {
    const prefetchTabs = () => {
      void import('./components/TicketsView');
      void import('./components/ProfileView');
      void import('./components/RadarView');
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(prefetchTabs, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetchTabs, 800);
    return () => window.clearTimeout(timer);
  }, []);

  const handleChangeTheme = useCallback(
    (mode: ThemeMode) => {
      setTheme(mode);
      applyTheme(mode, true);
      showToast(mode === 'dark' ? 'Thème Noir activé.' : 'Thème Blanc activé.');
    },
    [showToast]
  );

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = toggleThemeMode(prev);
      showToast(next === 'dark' ? 'Thème Noir activé.' : 'Thème Blanc activé.');
      return next;
    });
  }, [showToast]);

  const loadWeatherForCanteen = async (forceRefresh = false) => {
    if (forceRefresh) {
      setIsRefreshingWeather(true);
    }
    try {
      let targetLat = selectedCanteen.lat || 9.4174875;
      let targetLng = selectedCanteen.lng || -5.6225469;
      const targetCity = selectedCanteen.city || 'Korhogo';

      if (
        typeof navigator !== 'undefined' &&
        navigator.permissions &&
        navigator.geolocation
      ) {
        try {
          const perm = await navigator.permissions.query({
            name: 'geolocation' as PermissionName
          });
          if (perm.state === 'granted') {
            const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
              navigator.geolocation.getCurrentPosition(resolve, reject, {
                maximumAge: 5 * 60 * 1000,
                timeout: 2500
              });
            });
            targetLat = pos.coords.latitude;
            targetLng = pos.coords.longitude;
          }
        } catch {
          // Conserve les coordonnees du campus selectionne
        }
      }

      const data = await fetchLiveWeather({
        lat: targetLat,
        lng: targetLng,
        city: targetCity,
        forceRefresh
      });
      setLiveWeather(data);
    } finally {
      if (forceRefresh) {
        setIsRefreshingWeather(false);
      }
    }
  };

  useEffect(() => {
    void loadWeatherForCanteen(false);
    const interval = setInterval(() => {
      void loadWeatherForCanteen(true);
    }, 10 * 60 * 1000);

    const onVisibility = () => {
      if (!document.hidden) {
        void loadWeatherForCanteen(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [selectedCanteen.id]);

  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  useEffect(() => {
    const unsub = subscribeToCanteens((liveCanteens) => {
      if (!liveCanteens || liveCanteens.length === 0) return;
      setCanteens(liveCanteens);
      setSelectedCanteen((prev) => {
        const updated = liveCanteens.find((c) => c.id === prev.id);
        return updated || liveCanteens[0];
      });
    });
    return unsub;
  }, []);

  useEffect(() => {
    setLiveStudentContext(user?.matricule || null);
    return () => {
      setLiveStudentContext(null);
    };
  }, [user?.matricule]);

  useEffect(() => {
    const unsub = subscribeToQueueRadar(selectedCanteen.id, (snap) => {
      setRadarSummary(snap);
    });
    return unsub;
  }, [selectedCanteen.id]);

  const queueLocation = useQueueLocation(
    selectedCanteen.id,
    introDone && pinUnlocked && !showBlackPortal,
    setRadarSummary
  );

  const handleBottomTabChange = useCallback((tab: BottomTabId) => {
    const current = activeTabRef.current;
    if (tab !== current) {
      const prevIdx = TAB_ORDER.indexOf(current);
      const nextIdx = TAB_ORDER.indexOf(tab);
      setSlideDirection(nextIdx >= prevIdx ? 1 : -1);
      setActiveBottomTab(tab);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const handleNavigateNotificationUrl = useCallback(
    (rawUrl?: string) => {
      if (!rawUrl) return;
      const hashIdx = rawUrl.indexOf('#');
      if (hashIdx !== -1) {
        const targetHash = rawUrl.slice(hashIdx + 1) as BottomTabId;
        if (
          targetHash === 'home' ||
          targetHash === 'menu' ||
          targetHash === 'radar' ||
          targetHash === 'tickets' ||
          targetHash === 'profile'
        ) {
          handleBottomTabChange(targetHash);
        }
      }
    },
    [handleBottomTabChange]
  );

  const handleOpenNotificationsFromPush = useCallback(
    (rawUrl?: string) => {
      handleNavigateNotificationUrl(rawUrl);
      setShowNotificationsModal(true);
    },
    [handleNavigateNotificationUrl]
  );

  useEffect(() => {
    void syncSavedPushTokenOnBoot(
      user,
      (title) => {
        showToast(title);
      },
      handleOpenNotificationsFromPush
    );
  }, [user?.uid, handleOpenNotificationsFromPush]);

  // Synchronise les badges & notifications reçues pendant que l'app était fermée (IndexedDB ↔ UI)
  useEffect(() => {
    const unsub = subscribeToNotificationsChange((count) => {
      setUnreadNotificationsCount(count);
    });

    const syncFromSw = () => {
      void syncNotificationsFromWorker().then(({ unreadCount }) => {
        setUnreadNotificationsCount(unreadCount);
      });
    };

    syncFromSw();

    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('open_notifs') === '1') {
        sp.delete('open_notifs');
        const nextQuery = sp.toString();
        const cleanUrl =
          window.location.pathname +
          (nextQuery ? `?${nextQuery}` : '') +
          window.location.hash;
        window.history.replaceState({}, document.title, cleanUrl);
        setShowNotificationsModal(true);
      }
    } catch {}

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncFromSw();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    // Deep link & App Shortcuts handler
    try {
      const linkInfo = parseDeepLinkFromLocation(window.location.search, window.location.hash);
      if (linkInfo.tab) {
        setActiveBottomTab(linkInfo.tab);
      }
      if (linkInfo.dishIdOrSlug) {
        setActiveBottomTab('menu');
        setSearchQuery(linkInfo.dishIdOrSlug);
      }
      if (linkInfo.ticketNumber) {
        setActiveBottomTab('tickets');
      }
      if (linkInfo.openTransfer) {
        setActiveBottomTab('tickets');
        setTransferModalTicket(null);
        setShowTransferModal(true);
      }
      if (linkInfo.openReceipts) {
        setActiveBottomTab('profile');
        setShowReceiptsModal(true);
      }
      if (linkInfo.hasOneShotParam) {
        clearOneShotDeepLinkParams();
      }
    } catch {}

    return () => {
      unsub();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Real-time dishes sync
  useEffect(() => {
    const unsubscribe = subscribeToDishes((syncedDishes) => {
      setDishes(syncedDishes || []);
      setIsLoadingDishes(false);
    });
    const fallbackTimer = setTimeout(() => setIsLoadingDishes(false), 1800);
    return () => {
      unsubscribe();
      clearTimeout(fallbackTimer);
    };
  }, []);

  // Real-time dish satisfaction ratings sync (#6A)
  useEffect(() => {
    void fetchDishRatings().then(setDishRatings);
    const unsubRated = subscribeLiveEvents(['dishes:rated'], (msg) => {
      const p = msg.payload as Partial<DishRatingSummary> | undefined;
      if (!p || !p.dishKey) {
        void fetchDishRatings().then(setDishRatings);
        return;
      }
      const summary: DishRatingSummary = {
        dishKey: String(p.dishKey),
        ...(p.dishId ? { dishId: String(p.dishId) } : {}),
        dishName: String(p.dishName || p.dishKey),
        upCount: Number(p.upCount || 0),
        downCount: Number(p.downCount || 0),
        totalVotes: Number(p.totalVotes || 0),
        satisfactionPercent: Number(p.satisfactionPercent ?? 100),
      };
      setDishRatings((prev) => {
        const next = { ...prev, [summary.dishKey]: summary };
        if (summary.dishId) next[summary.dishId] = summary;
        return next;
      });
    });
    return unsubRated;
  }, []);

  const handleRateDish = useCallback(
    async (
      target: { dishId?: string; dishName: string; ticketNumber?: string },
      vote: 'up' | 'down'
    ) => {
      const res = await submitDishRating({
        dishId: target.dishId,
        dishName: target.dishName,
        ticketNumber: target.ticketNumber,
        vote,
        user,
      });
      if (!res.success) {
        showToast(res.error || 'Impossible d’enregistrer votre avis.');
        return;
      }
      if (res.summary) {
        setDishRatings((prev) => {
          const next = { ...prev, [res.summary!.dishKey]: res.summary! };
          if (res.summary!.dishId) next[res.summary!.dishId] = res.summary!;
          return next;
        });
      }
      if (!target.ticketNumber) {
        showToast(vote === 'up' ? 'Merci ! Avis positif enregistré.' : 'Merci ! Votre retour est pris en compte.');
      }
    },
    [user, showToast]
  );

  // Instant post-scan 1-tap rating trigger (#6A): WebSocket ticket:used OR valid->used transition
  const prevTicketStatusesRef = useRef<{ matricule: string; map: Map<string, string> }>({
    matricule: '',
    map: new Map(),
  });

  useEffect(() => {
    const unsubUsed = subscribeLiveEvents(['ticket:used'], (msg) => {
      const ticketNumber = String(msg.payload?.ticketNumber || '').trim().toUpperCase();
      const dishName = String(msg.payload?.dishName || 'Menu du jour').trim();
      if (!ticketNumber || hasRatedTicketLocally(ticketNumber)) return;
      triggerHaptic('success');
      setPostScanPrompt({ ticketNumber, dishName });
    });
    return unsubUsed;
  }, []);

  useEffect(() => {
    const mat = (user?.matricule || '').trim().toUpperCase();
    const list = user?.savedTickets || [];
    if (!mat) {
      prevTicketStatusesRef.current = { matricule: '', map: new Map() };
      return;
    }

    if (prevTicketStatusesRef.current.matricule !== mat) {
      const seed = new Map<string, string>();
      list.forEach((t) => {
        const k = (t.ticketNumber || t.id || '').toUpperCase();
        if (k) seed.set(k, t.status);
      });
      prevTicketStatusesRef.current = { matricule: mat, map: seed };
      return;
    }

    const prevMap = prevTicketStatusesRef.current.map;
    let newlyScannedTicket: MealTicket | null = null;
    const nextMap = new Map<string, string>();
    for (const t of list) {
      const k = (t.ticketNumber || t.id || '').toUpperCase();
      if (!k) continue;
      nextMap.set(k, t.status);
      if (
        prevMap.get(k) === 'valid' &&
        t.status === 'used' &&
        !hasRatedTicketLocally(t.ticketNumber)
      ) {
        newlyScannedTicket = t;
      }
    }
    prevTicketStatusesRef.current = { matricule: mat, map: nextMap };

    if (newlyScannedTicket) {
      triggerHaptic('success');
      setPostScanPrompt({
        ticketNumber: newlyScannedTicket.ticketNumber,
        dishName: newlyScannedTicket.dishName || 'Menu du jour',
      });
    }
  }, [user?.matricule, user?.savedTickets]);

  // Live stockout detection on active Cart (#6B)
  const unavailableCartDishIds = useMemo(() => {
    const set = new Set<string>();
    if (isLoadingDishes && dishes.length === 0) return set;
    if (dishes.length === 0) return set;
    for (const item of cart) {
      const live = dishes.find((d) => d.id === item.dish.id);
      if (!live || !live.isAvailable) {
        set.add(item.dish.id);
      }
    }
    return set;
  }, [cart, dishes, isLoadingDishes]);

  const notifiedStockoutsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (unavailableCartDishIds.size === 0) {
      notifiedStockoutsRef.current.clear();
      return;
    }
    for (const id of Array.from(notifiedStockoutsRef.current)) {
      if (!unavailableCartDishIds.has(id)) {
        notifiedStockoutsRef.current.delete(id);
      }
    }

    let firstAlertName: string | null = null;
    for (const item of cart) {
      const id = item.dish.id;
      if (unavailableCartDishIds.has(id) && !notifiedStockoutsRef.current.has(id)) {
        notifiedStockoutsRef.current.add(id);
        if (!firstAlertName) firstAlertName = item.dish.name;
        addNotification(
          'Plat épuisé dans votre panier',
          `"${item.dish.name}" vient d'être marqué épuisé au réfectoire. Ouvrez le panier pour le retirer.`,
          'warning',
          {
            id: `stockout_${id}_${new Date().toISOString().slice(0, 10)}`,
            url: '/#menu',
            skipSystemNotification: true,
          }
        );
      }
    }

    if (firstAlertName) {
      triggerHaptic('warning');
      showToast(`Rupture : "${firstAlertName}" vient d'être épuisé dans votre panier.`);
    }
  }, [cart, unavailableCartDishIds, showToast]);

  const lastTicketSyncRef = useRef<number>(0);

  // Real-time student profile & tickets sync
  useEffect(() => {
    if (!user || !user.matricule) return;

    lastTicketSyncRef.current = Date.now();
    syncStudentTicketsWithFirestore(user)
      .then((synced) => {
        if (synced && synced.isBlocked && synced.role === 'student') {
          try {
            localStorage.removeItem('crou_remembered_matricule');
            localStorage.removeItem('crou_remembered_password');
      localStorage.removeItem('crou_remembered_email');
            localStorage.removeItem('crou_user_profile');
            window.dispatchEvent(new CustomEvent('crou:clear-remembered-creds'));
          } catch {}
          setUser(null);
          setIsAdminView(false);
          setActiveTicket(null);
          setShowBlackPortal(true);
          setBlockedAlertMessage(
            synced.blockedReason ||
              "Compte bloqué suite à 5 erreurs PIN. Veuillez vous adresser à l'administration CROU."
          );
          return;
        }
        if (synced && synced.savedTickets) {
          setUser((prev) => {
            if (!prev) return synced;
            if (
              JSON.stringify(prev.savedTickets) !== JSON.stringify(synced.savedTickets) ||
              prev.pinHash !== synced.pinHash ||
              prev.pinFails !== synced.pinFails
            ) {
              return synced;
            }
            return prev;
          });
        }
      })
      .catch((err) => {
        console.warn('Sync student tickets notice:', err);
      });

    const unsubscribe = subscribeToStudentProfile(user.matricule, (updatedProfile) => {
      if (updatedProfile.isBlocked && updatedProfile.role === 'student') {
        try {
          localStorage.removeItem('crou_remembered_matricule');
          localStorage.removeItem('crou_remembered_password');
      localStorage.removeItem('crou_remembered_email');
          localStorage.removeItem('crou_user_profile');
          window.dispatchEvent(new CustomEvent('crou:clear-remembered-creds'));
        } catch {}
        setUser(null);
        setIsAdminView(false);
        setActiveTicket(null);
        setShowMyTicketsModal(false);
        setShowTransferModal(false);
        setShowBlackPortal(true);
        setBlockedAlertMessage(
          updatedProfile.blockedReason ||
            "Compte bloqué suite à 5 erreurs PIN. Contactez l'administration CROU."
        );
        return;
      }

      setUser((prev) => {
        if (!prev) return updatedProfile;
        return updatedProfile;
      });

      setActiveTicket((currentActive) => {
        if (!currentActive) return null;
        const fresh = (updatedProfile.savedTickets || []).find(
          (t) => t.id === currentActive.id || t.ticketNumber === currentActive.ticketNumber
        );
        return fresh || currentActive;
      });
    });

    const runSilentSync = () => {
      if (Date.now() - lastTicketSyncRef.current < 60_000) return;
      lastTicketSyncRef.current = Date.now();
      syncStudentTicketsWithFirestore(user)
        .then((synced) => {
          if (!synced || !synced.savedTickets) return;
          setUser((prev) => {
            if (!prev) return synced;
            if (
              JSON.stringify(prev.savedTickets) !== JSON.stringify(synced.savedTickets) ||
              prev.pinHash !== synced.pinHash ||
              prev.pinFails !== synced.pinFails ||
              prev.isBlocked !== synced.isBlocked
            ) {
              return synced;
            }
            return prev;
          });
        })
        .catch(() => {});
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        runSilentSync();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    const pollInterval = !firebaseUid
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            runSilentSync();
          }
        }, 180_000)
      : null;

    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      if (pollInterval) window.clearInterval(pollInterval);
    };
  }, [user?.matricule, firebaseUid]);

  // Rafraîchir dès que l'utilisateur ouvre l'onglet ou la modale Mes tickets (avec anti-spam 60s)
  useEffect(() => {
    if (!user || !user.matricule) return;
    if (activeBottomTab !== 'tickets' && !showMyTicketsModal) return;
    if (Date.now() - lastTicketSyncRef.current < 60_000) return;
    lastTicketSyncRef.current = Date.now();
    syncStudentTicketsWithFirestore(user)
      .then((synced) => {
        if (!synced || !synced.savedTickets) return;
        setUser((prev) => {
          if (!prev) return synced;
          if (JSON.stringify(prev.savedTickets) !== JSON.stringify(synced.savedTickets)) {
            return synced;
          }
          return prev;
        });
      })
      .catch(() => {});
  }, [activeBottomTab, showMyTicketsModal, user?.matricule]);

  // Real-time tickets collection listener (delivers incoming peer transfers immediately!)
  useEffect(() => {
    const activeFbUid = firebaseUid || (user as any)?.firebaseUid;
    if (!activeFbUid || !user?.matricule) return;

    const unsubTickets = subscribeToStudentTickets(activeFbUid, user.matricule, (collectionTickets) => {
      if (!collectionTickets || collectionTickets.length === 0) return;

      setUser((prev) => {
        if (!prev) return prev;
        const existingMap = new Map<string, MealTicket>();
        (prev.savedTickets || []).forEach((t) => {
          const k = (t.ticketNumber || t.id || '').trim();
          if (k) existingMap.set(k, t);
        });

        let hasNewOrUpdated = false;
        const mergedCandidates = [...(prev.savedTickets || [])];

        for (const ct of collectionTickets) {
          const k = (ct.ticketNumber || ct.id || '').trim();
          if (!k) continue;
          const prevTicket = existingMap.get(k);
          if (!prevTicket) {
            hasNewOrUpdated = true;
            mergedCandidates.unshift(ct);
          } else if (
            (ct.status === 'used' && prevTicket.status !== 'used') ||
            (ct.transferredAt && ct.transferredAt !== prevTicket.transferredAt)
          ) {
            hasNewOrUpdated = true;
            mergedCandidates.push(ct);
          }
        }

        if (!hasNewOrUpdated) return prev;

        const nextTickets = deduplicateTickets(mergedCandidates);
        const nextUser: UserProfile = {
          ...prev,
          savedTickets: nextTickets
        };
        saveLocalUserProfile(nextUser);
        if (nextUser.matricule) {
          patchStudentFieldsRest(nextUser.matricule, { savedTickets: nextTickets }).catch(() => {});
        }
        return nextUser;
      });
    });

    return () => unsubTickets();
  }, [firebaseUid, user?.matricule]);

  // Synchronisation automatique depuis l'application Android native (?syncToken=...&matricule=...)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const syncToken = (sp.get('syncToken') || '').trim();
    const mat = (sp.get('matricule') || '').trim().toUpperCase();
    const paramName = (sp.get('name') || '').trim();
    const paramEmail = (sp.get('email') || '').trim();
    const paramPhone = (sp.get('phone') || '').trim();
    if (!syncToken || !mat) return;

    // Nettoyer l'URL immédiatement pour ne pas exposer syncToken dans l'historique
    sp.delete('syncToken');
    sp.delete('matricule');
    sp.delete('name');
    sp.delete('email');
    sp.delete('phone');
    const nextSearch = sp.toString();
    const cleanUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + window.location.hash;
    try {
      window.history.replaceState({}, '', cleanUrl);
    } catch {}

    saveSyncToken(mat, syncToken);
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/tickets/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ matricule: mat, syncToken }),
        });
        const data: any = await res.json().catch(() => null);
        if (cancelled || !res.ok || !data?.success) return;
        const canonicalMat = String(data.matricule || mat).toUpperCase();
        saveSyncToken(canonicalMat, syncToken);
        const existing = getLocalUserProfile();
        const hydrated: UserProfile = {
          uid: existing?.uid || `stu_${canonicalMat}`,
          displayName: paramName || existing?.displayName || `Étudiant ${canonicalMat}`,
          email: paramEmail || existing?.email || `${canonicalMat.toLowerCase()}@crou-korhogo.ci`,
          phone: paramPhone || existing?.phone,
          role: existing?.role || 'student',
          balance: existing?.balance ?? 0,
          matricule: canonicalMat,
          photoURL: data.photoURL || existing?.photoURL,
          savedTickets: deduplicateTickets(Array.isArray(data.savedTickets) ? data.savedTickets : []),
          isBlocked: Boolean(data.isBlocked),
          blockedReason: data.blockedReason || undefined,
          pinSalt: data.pinSalt || existing?.pinSalt,
          pinHash: data.pinHash || existing?.pinHash,
          pinFails: typeof data.pinFails === 'number' ? data.pinFails : (existing?.pinFails ?? 0),
          createdAt: existing?.createdAt || new Date().toISOString(),
        };
        saveLocalUserProfile(hydrated);
        setUser(hydrated);
        setShowBlackPortal(false);
        showToast(`Compte ${hydrated.displayName} synchronisé !`);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Firebase Authentication Google redirect completion on mount (iOS Safari / PWA)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await consumeGoogleRedirectResult();
      if (cancelled) return;
      if (res.user) {
        const hydrated = await hydrateOrCreateProfileForFirebaseUser(res.user, {
          authProvider: 'firebase_google'
        });
        if (cancelled) return;
        if (!hydrated.success || !hydrated.user) {
          showToast(hydrated.error || 'Impossible de charger votre profil Google.');
          return;
        }
        if (res.requireAdmin && hydrated.user.role !== 'admin') {
          showToast(`Le compte ${hydrated.user.email} n'est pas habilité Administrateur CROU.`);
          return;
        }
        const synced = await syncStudentTicketsWithFirestore(hydrated.user).catch(() => hydrated.user!);
        if (cancelled) return;
        setUser(synced);
        setShowBlackPortal(false);
        if (synced.role === 'admin') {
          setIsAdminView(true);
        }
        showToast(`Bienvenue ${synced.displayName} !`);
      } else if (res.redirectLostSession || res.error) {
        try {
          sessionStorage.setItem(
            'programas_open_otp_notice',
            res.error ||
              "Votre navigateur a bloqué le retour Google. Connectez-vous instantanément avec votre code Gmail (OTP)."
          );
        } catch {}
        setShowBlackPortal(true);
        window.dispatchEvent(
          new CustomEvent('programas:open-email-otp', {
            detail: { message: res.error }
          })
        );
        if (res.error) showToast(res.error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  // Firebase Authentication real-time state listener (Google & verified Email/Password)
  useEffect(() => {
    const unsubscribeAuth = subscribeToFirebaseAuthState(async (fbUser) => {
      if (!fbUser) {
        setFirebaseUid(null);
        return;
      }

      setFirebaseUid(fbUser.uid);

      if (!fbUser.emailVerified) {
        return;
      }

      const currentLocal = getLocalUserProfile();
      const localFbUid = (currentLocal as any)?.firebaseUid;

      if (!currentLocal || (localFbUid && localFbUid !== fbUser.uid)) {
        const res = await hydrateOrCreateProfileForFirebaseUser(fbUser);
        if (res.requiresPassvoice2fa && res.pending2faToken) {
          savePendingPassvoice2fa({
            pending2faToken: res.pending2faToken,
            externalUserId: res.externalUserId || 'crouk_admin',
            authMethod: 'google',
            userPreview: res.userPreview,
          });
          setShowBlackPortal(true);
          window.dispatchEvent(new CustomEvent('programas:passvoice-2fa-required'));
          return;
        }
        if (res.success && res.user) {
          setUser(res.user);
          setShowBlackPortal(false);
          if (res.user.role === 'admin') {
            setIsAdminView(true);
          }
          showToast(`Bienvenue ${res.user.displayName} !`);
        } else if (res.error) {
          showToast(res.error);
          setShowBlackPortal(true);
        }
      }
    });

    return () => {
      unsubscribeAuth();
    };
  }, []);

  // Récupération automatique au redémarrage (si l'utilisateur a payé puis fermé/balayé l'app avant la fin de la validation)
  useEffect(() => {
    if (!user || recoveringPendingRef.current) return;
    const pending = getPendingPayment();
    if (!pending) return;
    if (Date.now() - (pending.timestamp || 0) > 24 * 60 * 60 * 1000) {
      clearPendingPayment();
      return;
    }

    const norm = (m?: string) => (m || '').trim().replace(/^0+/, '').toUpperCase();
    const currentMat = norm(user.matricule || user.uid);
    if (pending.studentMatricule && currentMat && norm(pending.studentMatricule) !== currentMat) {
      return;
    }

    const verificationId = pending.transactionId || pending.reference;
    if (!verificationId) return;

    recoveringPendingRef.current = true;
    (async () => {
      try {
        let status = await checkPaymentStatus(verificationId, pending.reference);
        if (status === 'error' && pending.reference && pending.reference !== verificationId) {
          status = await checkPaymentStatus(pending.reference, pending.reference);
        }

        if (status === 'success') {
          const currentUser = getLocalUserProfile() || user;
          const claimRes = await claimPaymentAndIssueTickets({
            paymentId: verificationId,
            reference: pending.reference || verificationId,
            expectedAmount: pending.amount || 200,
            student: currentUser,
            items: pending.items
          });

          if (claimRes.alreadyClaimed) {
            clearPendingPayment();
            const synced = claimRes.updatedUser || (await syncStudentTicketsWithFirestore(currentUser, { force: true }).catch(() => currentUser));
            if (synced) setUser(synced);
          } else if (claimRes.success && claimRes.updatedUser) {
            if (!claimRes.serverRecorded && claimRes.generatedTickets && claimRes.generatedTickets.length > 0) {
              await recordTicketsSaleInLedger(claimRes.generatedTickets.length, 200);
            }
            setUser(claimRes.updatedUser);
            clearPendingPayment();
            showToast('Paiement confirmé ! Vos tickets ont été restaurés.');
            setActiveBottomTab('tickets');
          }
        } else if (status === 'failed') {
          clearPendingPayment();
        }
      } catch (err) {
        console.warn('Pending payment auto-recovery notice:', err);
      } finally {
        recoveringPendingRef.current = false;
      }
    })();
  }, [user?.matricule]);

  // DexPay callback return handler (STRICT : zéro ticket généré sans paiement confirmé)
  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const pending = getPendingPayment();
    const urlSessionId =
      searchParams.get('session_id') ||
      searchParams.get('checkout_session_id') ||
      searchParams.get('id');
    const reference =
      searchParams.get('reference') ||
      searchParams.get('order') ||
      pending?.reference ||
      urlSessionId;
    const path = window.location.pathname;

    const isSuccess =
      path.includes('/payment/success') ||
      searchParams.get('payment_status') === 'success' ||
      searchParams.get('status') === 'success';
    const isError =
      path.includes('/payment/error') ||
      searchParams.get('payment_status') === 'error' ||
      searchParams.get('status') === 'error';

    if ((reference || urlSessionId) && (isSuccess || isError)) {
      if (isSuccess) {
        const verificationId = urlSessionId || pending?.transactionId || String(reference);
        const resolvedRef = String(pending?.reference || reference || verificationId);

        checkPaymentStatus(verificationId, resolvedRef).then(async (status) => {
          if (status === 'success') {
            const currentUser = getLocalUserProfile() || user;
            if (currentUser) {
              try {
                const claimRes = await claimPaymentAndIssueTickets({
                  paymentId: verificationId,
                  reference: resolvedRef,
                  expectedAmount: pending?.amount || 200,
                  student: currentUser,
                  items: pending?.items
                });

                if (claimRes.alreadyClaimed) {
                  clearPendingPayment();
                  const synced = claimRes.updatedUser || (await syncStudentTicketsWithFirestore(currentUser, { force: true }).catch(() => currentUser));
                  if (synced) setUser(synced);
                  showToast('Paiement déjà confirmé ! Vos tickets sont synchronisés.');
                  setActiveBottomTab('tickets');
                  return;
                }

                if (claimRes.success && claimRes.updatedUser) {
                  if (!claimRes.serverRecorded && claimRes.generatedTickets && claimRes.generatedTickets.length > 0) {
                    await recordTicketsSaleInLedger(claimRes.generatedTickets.length, 200);
                  }
                  setUser(claimRes.updatedUser);
                  clearPendingPayment();
                  showToast('Paiement DexPay confirmé ! Vos tickets sont prêts.');
                  setActiveBottomTab('tickets');
                  try {
                    confetti({ particleCount: 80, spread: 60, origin: { y: 0.6 } });
                  } catch {}
                } else {
                  showToast(claimRes.error || 'Paiement non confirmé. Aucun ticket généré.');
                }
              } catch (err) {
                console.error('Failed to issue tickets on payment return:', err);
                showToast('Erreur de confirmation serveur. Aucun ticket généré.');
              }
            }
          } else if (status === 'failed') {
            clearPendingPayment();
            showToast('Paiement refusé ou annulé sur DexPay. Aucun ticket généré.');
          } else {
            showToast("Paiement non confirmé. Tant que le paiement n'est pas effectué, aucun ticket n'est généré.");
          }
        });
      } else if (isError) {
        clearPendingPayment();
        showToast('Le paiement a été interrompu ou refusé sur DexPay. Aucun ticket généré.');
      }

      const cleanPath = window.location.pathname.replace(/\/payment\/(success|error)/, '') || '/';
      window.history.replaceState({}, document.title, cleanPath);
    }
  }, []);

  const handleGlobalPullRefresh = async () => {
    const tasks: Promise<unknown>[] = [
      refreshDishesFromServer().then((nextDishes) => {
        if (Array.isArray(nextDishes)) {
          setDishes(nextDishes);
        }
      }),
      fetchCanteensWithStatus().then((res) => {
        if (res.ok && res.canteens.length > 0) {
          setCanteens(res.canteens);
          setSelectedCanteen((prev) => {
            const updated = res.canteens.find((c) => c.id === prev.id);
            return updated || res.canteens[0];
          });
        }
      }),
      fetchQueueSnapshot(selectedCanteen.id).then((snap) => {
        if (snap) {
          setRadarSummary(snap);
        }
      }),
      loadWeatherForCanteen(true),
    ];

    if (user?.matricule) {
      tasks.push(
        syncStudentTicketsWithFirestore(user, { force: true })
          .then((synced) => {
            if (synced) {
              setUser((prev) => (prev ? synced : prev));
            }
          })
          .catch(() => {})
      );
    }

    await Promise.allSettled(tasks);
  };

  const handleUserSuccess = useCallback(
    (profile: UserProfile) => {
      setUser(profile);
      setShowBlackPortal(false);
      showToast(`Bienvenue ${profile.displayName} !`);
      if (profile.role === 'admin') {
        setIsAdminView(true);
      }
    },
    [showToast]
  );

  const handleLogout = useCallback(async () => {
    await logoutUser();
    setUser(null);
    setIsAdminView(false);
    setShowBlackPortal(true);
    setCart([]);
  }, []);

  const handleAddToCart = useCallback(
    (dish: Dish, quantity: number = 1) => {
      setCart((prev) => {
        const existing = prev.find((item) => item.dish.id === dish.id);
        if (existing) {
          return prev.map((item) =>
            item.dish.id === dish.id ? { ...item, quantity: item.quantity + quantity } : item
          );
        }
        return [...prev, { dish, quantity }];
      });
      showToast(`+${quantity} "${dish.name}" ajouté au panier`);
    },
    [showToast]
  );

  const handleRemoveFromCart = useCallback((dishId: string) => {
    setCart((prev) => prev.filter((item) => item.dish.id !== dishId));
  }, []);

  const handleUpdateCartQuantity = useCallback(
    (dishId: string, quantity: number) => {
      if (quantity <= 0) {
        handleRemoveFromCart(dishId);
        return;
      }
      setCart((prev) =>
        prev.map((item) => (item.dish.id === dishId ? { ...item, quantity } : item))
      );
    },
    [handleRemoveFromCart]
  );

  const handleCheckoutCart = () => {
    if (!user) {
      setShowBlackPortal(true);
      return;
    }
    if (cart.length === 0) return;
    if (unavailableCartDishIds.size > 0) {
      triggerHaptic('warning');
      showToast('Retirez d’abord les plats épuisés de votre panier.');
      setShowCartDrawer(true);
      return;
    }

    const totalMealCount = cart.reduce((s, i) => s + i.quantity, 0);
    const totalAmount = totalMealCount * 200;

    const itemsToPay = cart.map((i) => ({
      dishId: i.dish.id,
      dishName: i.dish.name,
      quantity: i.quantity,
      mealType: i.dish.mealType,
      canteenId: selectedCanteen.id,
      canteenName: selectedCanteen.name
    }));

    setWavePaymentItems(itemsToPay);
    setWaveTotalAmount(totalAmount);
    setShowCartDrawer(false);
    setShowWaveModal(true);
  };

  const handleInstantBuy = (dish: Dish, quantity: number = 1) => {
    if (!user) {
      setShowBlackPortal(true);
      return;
    }

    const totalAmount = quantity * 200;
    setWavePaymentItems([
      {
        dishId: 'ticket-crou-repas',
        dishName: `${quantity} Ticket(s) Repas CROU`,
        quantity,
        mealType: dish.mealType,
        canteenId: selectedCanteen.id,
        canteenName: selectedCanteen.name
      }
    ]);
    setWaveTotalAmount(totalAmount);
    setShowDetailModal(false);
    setShowWaveModal(true);
  };

  const handleMarkTicketUsed = async (ticketId: string) => {
    if (!user) return;
    const updatedTickets = (user.savedTickets || []).map((t) =>
      t.id === ticketId
        ? {
            ...t,
            status: 'used' as const,
            usedTime: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
          }
        : t
    );
    const updatedUser = { ...user, savedTickets: updatedTickets };
    saveLocalUserProfile(updatedUser);
    setUser(updatedUser);
    if (activeTicket && activeTicket.id === ticketId) {
      setActiveTicket({ ...activeTicket, status: 'used' });
    }
  };

  const handlePaymentSuccess = async (updatedUser: UserProfile, newTickets?: MealTicket[], serverRecorded?: boolean) => {
    setUser(updatedUser);
    setCart([]);
    if (newTickets && newTickets.length > 0) {
      if (!serverRecorded) {
        await recordTicketsSaleInLedger(newTickets.length, 200);
      }
      showToast(`${newTickets.length} ticket(s) validé(s) dans Mes tickets.`);
    } else {
      showToast('Vos tickets sont synchronisés sur votre compte !');
    }
  };

  const handleTransferSuccess = (
    updatedUser: UserProfile,
    transferredTicket: MealTicket,
    recipientMatricule: string
  ) => {
    setUser(updatedUser);
    if (
      activeTicket &&
      (activeTicket.id === transferredTicket.id ||
        activeTicket.ticketNumber === transferredTicket.ticketNumber)
    ) {
      setActiveTicket(null);
    }
    showToast(`Ticket ${transferredTicket.ticketNumber} transféré à ${recipientMatricule}.`);
  };

  const handleBuyTickets = useCallback(
    (quantity: number, totalAmount: number, method?: QuickPaymentMethod) => {
      if (!user) {
        setShowBlackPortal(true);
        return;
      }
      if (method) {
        setPreferredPayMethod(method);
      }
      setWaveTotalAmount(totalAmount);
      setWavePaymentItems([
        {
          dishId: 'ticket-crou-repas',
          dishName: `${quantity} Ticket(s) Repas CROU`,
          quantity,
          mealType: selectedMealType,
          canteenId: selectedCanteen.id,
          canteenName: selectedCanteen.name
        }
      ]);
      setShowWaveModal(true);
    },
    [user, selectedMealType, selectedCanteen.id, selectedCanteen.name]
  );

  const handleOpenAuth = useCallback(() => setShowBlackPortal(true), []);
  const handleOpenMyTicketsTab = useCallback(() => handleBottomTabChange('tickets'), [handleBottomTabChange]);
  const handleOpenCart = useCallback(() => setShowCartDrawer(true), []);
  const handleOpenGemini = useCallback(() => setShowGeminiModal(true), []);
  const handleOpenApk = useCallback(() => setShowApkModal(true), []);
  const handleOpenAdminView = useCallback(() => setIsAdminView(true), []);
  const handleSelectDishDetail = useCallback((d: Dish) => {
    setDetailDish(d);
    setShowDetailModal(true);
  }, []);
  const handleRefreshWeather = useCallback(() => {
    triggerHaptic('light');
    void loadWeatherForCanteen(true);
  }, [selectedCanteen.id]);

  // Admin actions
  const handleAddDish = async (newDish: Dish) => {
    const res = await publishDishToFirestore(newDish);
    if (res.success) {
      setDishes((prev) => [newDish, ...prev.filter((d) => d.id !== newDish.id)]);
      showToast(`Plat "${newDish.name}" publié sur tous les appareils.`);
    } else {
      showToast(`Erreur : ${res.error || 'Erreur synchronisation cloud'}`);
      throw new Error(res.error || 'Erreur synchronisation cloud');
    }
  };

  const handleToggleDishAvailability = async (dishId: string) => {
    const prevDishes = dishes;
    const current = dishes.find((d) => d.id === dishId);
    const newStatus = current ? !current.isAvailable : false;
    setDishes((prev) =>
      prev.map((d) => (d.id === dishId ? { ...d, isAvailable: newStatus } : d))
    );
    const res = await toggleDishAvailabilityInFirestore(dishId, newStatus, current);
    if (res && !res.success) {
      setDishes(prevDishes);
      showToast(`Erreur : ${res.error || 'Modification refusée par le serveur.'}`);
      return;
    }
    showToast('Disponibilité mise à jour.');
  };

  const handleDeleteDish = async (dishId: string) => {
    const prevDishes = dishes;
    setDishes((prev) => prev.filter((d) => d.id !== dishId));
    const res = await removeDishFromFirestore(dishId);
    if (res && !res.success) {
      setDishes(prevDishes);
      showToast(`Erreur : ${res.error || 'Suppression refusée par le serveur.'}`);
      return;
    }
    showToast('Plat supprimé du menu.');
  };

  const handleDeleteAllDishes = async () => {
    const prevDishes = dishes;
    setDishes([]);
    const res = await clearAllDishesFromFirestore();
    if (res && !res.success) {
      setDishes(prevDishes);
      showToast(`Erreur : ${res.error || 'Réinitialisation refusée par le serveur.'}`);
      return;
    }
    showToast('Menu réinitialisé.');
  };

  const handleUpdateCanteen = async (updated: Canteen) => {
    const prevCanteens = canteens;
    const prevSelected = selectedCanteen;
    setCanteens((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    if (selectedCanteen.id === updated.id) {
      setSelectedCanteen(updated);
    }
    const res = await saveCanteenAdmin(updated);
    if (!res.success) {
      setCanteens(prevCanteens);
      setSelectedCanteen(prevSelected);
      showToast(`Erreur : ${res.error || 'Impossible de sauvegarder le restaurant.'}`);
      return;
    }
    if (res.canteen) {
      setCanteens((prev) => prev.map((c) => (c.id === updated.id ? res.canteen! : c)));
      if (selectedCanteen.id === updated.id) {
        setSelectedCanteen(res.canteen);
      }
    }
    showToast('État du restaurant mis à jour.');
  };

  const filteredDishes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dishes.filter((dish) => {
      const matchesCanteen =
        !dish.canteenId ||
        dish.canteenId === 'all' ||
        dish.canteenId === selectedCanteen.id ||
        dish.canteenId === '' ||
        (selectedCanteen.id.startsWith('resto-upgc') &&
          (dish.canteenId.startsWith('resto-upgc') || dish.canteenId === 'all'));

      const dishMeal = (dish.mealType || '').toString().toLowerCase();
      const matchesMeal =
        (selectedMealType === 'dejeuner' &&
          (dishMeal === 'dejeuner' || dishMeal === 'midi' || dishMeal === '')) ||
        (selectedMealType === 'diner' && (dishMeal === 'diner' || dishMeal === 'soir'));

      const matchesCategory =
        selectedCategory === 'all' ||
        dish.category === selectedCategory ||
        (selectedCategory === 'plat_principal' &&
          ((dish.category as string) === 'Plats' || (dish.category as string) === 'plat_principal'));

      const matchesSearch =
        !q ||
        dish.name.toLowerCase().includes(q) ||
        dish.description.toLowerCase().includes(q);
      return matchesCanteen && matchesMeal && matchesCategory && matchesSearch;
    });
  }, [dishes, selectedCanteen.id, selectedMealType, selectedCategory, searchQuery]);

  const cartTotalItems = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );
  const validTicketsCount = useMemo(
    () => user?.savedTickets?.filter((t) => t.status === 'valid').length || 0,
    [user?.savedTickets]
  );

  const showAdmin = isAdminView && user?.role === 'admin';

  const tabSkeleton = (
    <div className="space-y-4 py-2">
      <Shimmer className="h-9 w-44 rounded-xl" />
      <Shimmer className="h-36 w-full rounded-[24px]" />
      <Shimmer className="h-28 w-full rounded-[24px]" />
    </div>
  );

  return (
    <MotionRoot>
      <ProgramasIntro onDone={() => setIntroDone(true)} />
      <ScrollProgressBar />
      <PinLock
        enabled={Boolean(user)}
        userMatricule={user?.matricule || user?.uid}
        userName={user?.displayName}
        userRole={user?.role}
        accountPinSalt={user?.pinSalt}
        accountPinHash={user?.pinHash}
        accountPinFails={user?.pinFails}
        accountIsBlocked={user?.isBlocked}
        onPinUpdated={(pinSalt, pinHash) => {
          setUser((prev) => (prev ? { ...prev, pinSalt, pinHash, pinFails: 0 } : prev));
        }}
        onOpenChange={showAdmin ? undefined : setPinUnlocked}
        onForgot={handleLogout}
        onAccountBlocked={(_mat, reason) => {
          logoutUser().catch(() => {});
          setUser(null);
          setIsAdminView(false);
          setCart([]);
          setBlockedAlertMessage(reason);
          setShowBlackPortal(true);
        }}
      >
        <ScreenTransition screenKey={showAdmin ? 'admin' : 'student'} direction={showAdmin ? 1 : -1}>
        {showAdmin ? (
          <Suspense fallback={<div className="min-h-screen bg-[var(--ios-bg)]" />}>
            <AdminDashboard
              canteen={selectedCanteen}
              dishes={dishes}
              onUpdateCanteen={handleUpdateCanteen}
              onAddDish={handleAddDish}
              onToggleDishAvailability={handleToggleDishAvailability}
              onDeleteDish={handleDeleteDish}
              onDeleteAllDishes={handleDeleteAllDishes}
              onClose={() => setIsAdminView(false)}
            />
          </Suspense>
        ) : (
        <div className="min-h-screen bg-[var(--ios-bg)] text-[var(--ios-fg)] flex flex-col relative w-full max-w-full">
          <QueueConsentModal
            isOpen={queueLocation.showConsentModal}
            canteenName={selectedCanteen.name}
            onAccept={queueLocation.acceptLocationPrompt}
            onDecline={queueLocation.declineLocationPrompt}
          />

          {showBlackPortal && (
            <Suspense fallback={null}>
              <BlackGatewayPortal
                isOpen={showBlackPortal}
                onSuccess={handleUserSuccess}
                onGuestAccess={() => setShowBlackPortal(false)}
              />
            </Suspense>
          )}

          {/* Google Maps Quota Exceeded Banner (Demo Key Tier 1) */}
          {mapsQuotaExceeded && (
            <div
              role="alert"
              className="sticky top-0 z-50 w-full bg-amber-500 text-[#1d1d1f] px-4 py-2.5 text-[13px] font-bold flex items-center justify-between gap-3 shadow-md"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span className="truncate sm:whitespace-normal">
                  Quota Google Maps temporairement dépassé ou domaine non autorisé.{' '}
                  <a
                    href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                    target="_blank"
                    rel="noreferrer"
                    className="underline font-extrabold"
                  >
                    Vérifier le quota / facturation
                  </a>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMapsQuotaExceeded(false)}
                aria-label="Masquer l'alerte quota"
                className="p-1 rounded-full hover:bg-black/10 flex-shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Offline Indicator */}
          <AnimatePresence>
            {!isOnline && (
              <motion.div
                initial={{ opacity: 0, y: -16 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -16 }}
                transition={spring.snappy}
                className="fixed top-[max(4.5rem,calc(env(safe-area-inset-top)+3.75rem))] inset-x-0 z-50 flex justify-center pointer-events-none px-4"
              >
                <div className="bg-amber-500 text-[#1d1d1f] px-3.5 py-1.5 rounded-full shadow-lg flex items-center gap-2 text-[12px] font-extrabold pointer-events-auto">
                  <WifiOff className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>Mode hors-ligne · Vos tickets QR restent utilisables</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Floating Toast */}
          <AnimatePresence>
          {toastMsg && (
            <motion.div
              key={toastMsg}
              initial={{ opacity: 0, y: -18, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -14, scale: 0.94 }}
              transition={spring.snappy}
              className="fixed top-[max(1rem,env(safe-area-inset-top))] inset-x-0 z-50 flex items-center justify-center pointer-events-none px-4"
            >
              <div className="bg-[#1d1d1f] text-white px-4 py-3 rounded-[18px] shadow-xl border border-white/15 flex items-center gap-2 text-[14px] font-bold pointer-events-auto">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                <span>{toastMsg}</span>
              </div>
            </motion.div>
          )}
          </AnimatePresence>

          {/* Frosted Glass Top Header */}
          <Navbar
            canteens={canteens}
            selectedCanteen={selectedCanteen}
            onSelectCanteen={setSelectedCanteen}
            user={user}
            onOpenAuth={handleOpenAuth}
            onOpenMyTickets={handleOpenMyTicketsTab}
            onOpenAdmin={handleOpenAdminView}
            onLogout={handleLogout}
            cartCount={cartTotalItems}
            onOpenCart={handleOpenCart}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onOpenNotifications={() => setShowNotificationsModal(true)}
            unreadNotificationsCount={unreadNotificationsCount}
            onOpenGemini={handleOpenGemini}
            onOpenApkModal={handleOpenApk}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            onGoHome={() => handleBottomTabChange('home')}
          />

          <PullToRefresh onRefresh={handleGlobalPullRefresh} className="flex-1 flex flex-col">
          {/* Ciel meteo temps reel avec nuages en mouvement sur toute la largeur en haut de l'Accueil */}
          {activeBottomTab === 'home' && (
            <LiveWeatherSky
              canteen={selectedCanteen}
              weather={liveWeather}
              isRefreshing={isRefreshingWeather}
              onRefresh={handleRefreshWeather}
            />
          )}

          {/* Main Tabbed Screens (instant non-blocking GPU directional entrance) */}
          <main
            className={`flex-1 max-w-5xl w-full mx-auto px-4 pb-32 overflow-x-hidden ${
              activeBottomTab === 'home' ? 'pt-0 -mt-5 relative z-10' : 'pt-5'
            }`}
          >
              {activeBottomTab === 'home' && (
                <motion.div
                  key="tab-home"
                  initial={{ opacity: 0, x: slideDirection * 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: easeIOS }}
                  className="will-change-transform"
                >
                  <TicketCounterBox
                    user={user}
                    canteenName={selectedCanteen.name}
                    hideHeader
                    onBuyTickets={handleBuyTickets}
                    onOpenAuth={() => setShowBlackPortal(true)}
                    onOpenMyTickets={() => {
                      const firstValid = user?.savedTickets?.find((t) => t.status === 'valid');
                      if (firstValid) {
                        setActiveTicket(firstValid);
                      } else {
                        handleBottomTabChange('tickets');
                      }
                    }}
                    onOpenTransfer={() => {
                      if (!user) {
                        setShowBlackPortal(true);
                        return;
                      }
                      setTransferModalTicket(null);
                      setShowTransferModal(true);
                    }}
                  />

                  <MysteryDishGameCard
                    user={user}
                    onRequireAuth={() => setShowBlackPortal(true)}
                    onToast={showToast}
                  />

                  {/* Live 65m Google Maps Queue Radar Strip on Home */}
                  <Reveal index={2} className="mt-4">
                    <motion.button
                      type="button"
                      whileHover={{ y: -2 }}
                      whileTap={{ scale: 0.985 }}
                      transition={spring.snappy}
                      onClick={() => {
                        triggerHaptic('light');
                        handleBottomTabChange('radar');
                      }}
                      className="w-full ios-card ios-card-interactive p-4 flex items-center justify-between gap-3 text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-11 h-11 rounded-[15px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
                          <Radar className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[15px] font-extrabold text-[var(--ios-fg)] truncate">
                            Radar File 65 m
                          </p>
                          <p className="text-[12.5px] text-[var(--ios-fg-secondary)] truncate mt-0.5 tabular-nums">
                            {radarSummary
                              ? `${radarSummary.activeCount} en file · ${radarSummary.activeCount === 0 ? 'Fluide' : `~${radarSummary.estimatedWaitMinutes} min`}`
                              : 'Voir le monde sur la carte'}
                          </p>
                          {radarSummary && (
                            <div className="mt-1.5 h-1 w-full max-w-[180px] rounded-full bg-[var(--ios-grouped)] overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${
                                  radarSummary.activeCount >= 25
                                    ? 'bg-[#ea580c]'
                                    : radarSummary.activeCount >= 10
                                    ? 'bg-amber-500'
                                    : 'bg-emerald-500'
                                }`}
                                style={{ width: `${Math.min(100, Math.max(10, radarSummary.activeCount * 3))}%` }}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 px-3 py-2 rounded-[13px] bg-[#ea580c] text-white text-[12px] font-extrabold flex-shrink-0 shadow-xs">
                        <Radio className="w-3.5 h-3.5" />
                        <span>Carte</span>
                      </span>
                    </motion.button>
                  </Reveal>

                  <AnimatePresence>
                  {!pushBannerHidden && (
                    <motion.div
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, height: 0, marginTop: 0 }}
                      transition={spring.soft}
                      className="mt-3 ios-card p-3.5 flex items-center justify-between gap-3 overflow-hidden"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-[13px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
                          <Bell className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-extrabold text-[var(--ios-fg)] truncate">
                            Activer les alertes Resto U
                          </p>
                          <p className="text-[12px] text-[var(--ios-fg-secondary)] truncate">
                            Reçois les rappels tickets même hors de l&apos;appli
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <button
                          type="button"
                          disabled={isEnablingPushBanner}
                          onClick={async () => {
                            triggerHaptic('medium');
                            setIsEnablingPushBanner(true);
                            const res = await enableWebPushNotifications(
                              user,
                              (title) => showToast(title),
                              handleOpenNotificationsFromPush
                            );
                            setIsEnablingPushBanner(false);
                            if (res.ok) {
                              triggerHaptic('success');
                              setPushBannerHidden(true);
                              showToast('Notifications activées sur cet appareil !');
                            } else if (res.error) {
                              showToast(res.error);
                            }
                          }}
                          className="touch-manipulation cursor-pointer ios-btn-spring px-3 py-2 rounded-[12px] bg-[#ea580c] text-white text-[12px] font-extrabold disabled:opacity-60"
                        >
                          {isEnablingPushBanner ? '...' : 'Activer'}
                        </button>
                        <button
                          type="button"
                          aria-label="Fermer"
                          onClick={() => {
                            dismissPushBanner();
                            setPushBannerHidden(true);
                          }}
                          className="touch-manipulation cursor-pointer w-8 h-8 rounded-[10px] bg-[var(--ios-bg)] text-[var(--ios-fg-secondary)] flex items-center justify-center"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </motion.div>
                  )}
                  </AnimatePresence>

                  {/* Section d'information publique accessible sans connexion (Conformité Accueil & Google Auth Platform) */}
                  <Reveal
                    as="section"
                    index={3}
                    className="mt-6 space-y-4 select-none"
                  >
                    <div className="ios-card overflow-hidden">
                      <div className="relative h-44 sm:h-52 w-full bg-[var(--ios-grouped)] overflow-hidden">
                        <ImageWithLoader
                          src="https://lh3.googleusercontent.com/gps-cs-s/ANWiy9REdr6Ay4t_b82cXx6mq_wKi4hb0EYo1zlg6EJpXIDL2-qqFN5Chpwjl2QFew0kjGMvDz3MAXPbV6pQG676w5dTNWMUSMwWfXR9ncHHnGMDwoTcHgmRkcMlFgX2TmhPSMmCanhF=w186-h133-n-k-no-nu"
                          alt="Université Peleforo Gon Coulibaly (UPGC Korhogo)"
                          className="w-full h-full"
                          imgClassName="object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent" />
                        <div className="absolute bottom-4 left-5 right-5 text-white">
                          <p className="text-[12px] font-semibold text-white/80">
                            CROU Korhogo · Université Peleforo Gon Coulibaly
                          </p>
                          <h2 className="text-[20px] sm:text-[22px] font-extrabold leading-tight mt-0.5">
                            À propos de Programas Upgc
                          </h2>
                        </div>
                      </div>

                      <div className="p-5 sm:p-6 space-y-5">
                      <p className="text-[14.5px] text-[var(--ios-fg-secondary)] leading-relaxed">
                        <strong className="text-[var(--ios-fg)]">Programas Upgc</strong> permet aux étudiants de l’Université Peleforo Gon Coulibaly et aux visiteurs de consulter librement les menus du jour du CROU Korhogo sans connexion, d’acheter leurs tickets repas subventionnés à <strong className="text-[var(--ios-fg)] tabular-nums">200 FCFA</strong>, de présenter un QR code sécurisé au tourniquet et d’offrir des tickets à d’autres étudiants.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-[var(--ios-border)]">
                        <div className="space-y-1">
                          <p className="text-[14px] font-bold text-[var(--ios-fg)]">
                            Menu libre d’accès
                          </p>
                          <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
                            Plats du Midi (11h30–14h30) et du Soir (18h30–21h00) consultables sans compte.
                          </p>
                        </div>

                        <div className="space-y-1 sm:border-l sm:border-[var(--ios-border)] sm:pl-4">
                          <p className="text-[14px] font-bold text-[var(--ios-fg)]">
                            Pass QR 200 FCFA
                          </p>
                          <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
                            Tickets uniques délivrés après confirmation Wave, Orange, MTN, Moov ou Djamo.
                          </p>
                        </div>

                        <div className="space-y-1 sm:border-l sm:border-[var(--ios-border)] sm:pl-4">
                          <p className="text-[14px] font-bold text-[var(--ios-fg)]">
                            Données protégées
                          </p>
                          <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
                            La connexion (Google, E-mail ou Matricule) sert uniquement à sauvegarder vos tickets repas.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic('light');
                            handleBottomTabChange('menu');
                          }}
                          className="ios-btn-spring min-h-[46px] px-4 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[14px] font-bold text-[var(--ios-fg)] inline-flex items-center gap-2 hover:border-[#ea580c]/50"
                        >
                          <Utensils className="w-4 h-4 text-[#ea580c]" />
                          <span>Consulter le menu du jour (accès libre)</span>
                          <ArrowRight className="w-4 h-4 text-[var(--ios-fg-secondary)]" />
                        </button>

                        <a
                          href="mailto:metroone110@gmail.com"
                          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ios-fg-secondary)] hover:text-[#ea580c]"
                        >
                          <Mail className="w-4 h-4 text-[#ea580c]" />
                          <span>metroone110@gmail.com</span>
                        </a>
                      </div>
                      </div>
                    </div>

                    <footer className="px-2 py-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--ios-fg-secondary)]">
                      <span>© {new Date().getFullYear()} Programas Upgc · CROU Korhogo (UPGC)</span>
                      <div className="flex items-center gap-3 font-semibold">
                        <a href="/privacy" className="text-[#ea580c] hover:underline">
                          Règles de confidentialité
                        </a>
                        <span>·</span>
                        <a href="/terms" className="text-[#ea580c] hover:underline">
                          Conditions d’utilisation
                        </a>
                      </div>
                    </footer>
                  </Reveal>
                </motion.div>
              )}

              {activeBottomTab === 'menu' && (
                <motion.section
                  key="tab-menu"
                  initial={{ opacity: 0, x: slideDirection * 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: easeIOS }}
                  className="space-y-5 select-none will-change-transform"
                >
                  <div className="px-0.5 flex items-end justify-between gap-2">
                    <div>
                      <AnimatedTitle text="Menu du jour" className="ios-large-title" />
                      <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1">
                        200 FCFA avec votre ticket CROU · {selectedCanteen.name}
                      </p>
                    </div>
                    <span className="text-[13px] font-bold text-[#ea580c] pb-1 whitespace-nowrap">
                      <AnimatedNumber value={filteredDishes.length} /> plat{filteredDishes.length > 1 ? 's' : ''}
                    </span>
                  </div>

                  {/* Midi / Soir Segmented Switcher */}
                  <div className="grid grid-cols-2 gap-1 p-1 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[18px]">
                    {([
                      { id: 'dejeuner' as const, label: 'Midi (11h30 – 14h30)' },
                      { id: 'diner' as const, label: 'Soir (18h30 – 21h00)' },
                    ]).map((slot) => {
                      const active = selectedMealType === slot.id;
                      return (
                        <motion.button
                          key={slot.id}
                          type="button"
                          whileTap={{ scale: 0.97 }}
                          transition={spring.snappy}
                          onClick={() => {
                            triggerHaptic('light');
                            setSelectedMealType(slot.id);
                          }}
                          className={`relative min-h-[46px] px-3 rounded-[14px] text-[15px] font-bold transition-colors ${
                            active ? 'text-white' : 'text-[var(--ios-fg-secondary)]'
                          }`}
                        >
                          {active && (
                            <TabPill layoutId="menu-meal-pill" className="bg-[#ea580c] rounded-[14px] shadow-xs" />
                          )}
                          <span className="relative z-10">{slot.label}</span>
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Search Input */}
                  <div className="relative">
                    <Search className="w-5 h-5 text-[var(--ios-fg-secondary)] absolute left-4 top-4" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Rechercher un plat..."
                      aria-label="Rechercher un plat"
                      className="w-full min-h-[52px] pl-11 pr-4 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[18px] text-[16px] text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                    />
                  </div>

                  {/* Categories */}
                  <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                    {[
                      { id: 'all', label: 'Tous' },
                      { id: 'plat_principal', label: 'Plats chauds' },
                      { id: 'entree', label: 'Entrées' },
                      { id: 'dessert', label: 'Desserts' },
                      { id: 'boisson', label: 'Boissons' }
                    ].map((cat) => {
                      const active = selectedCategory === cat.id;
                      return (
                        <motion.button
                          key={cat.id}
                          type="button"
                          data-no-press="true"
                          whileTap={{ scale: 0.95 }}
                          transition={spring.snappy}
                          onClick={() => {
                            triggerHaptic('light');
                            setSelectedCategory(cat.id);
                          }}
                          className={`touch-manipulation relative min-h-[40px] px-4 rounded-full text-[14px] font-bold whitespace-nowrap transition-colors ${
                            active
                              ? 'text-white'
                              : 'bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-[var(--ios-border)]'
                          }`}
                        >
                          {active && (
                            <TabPill layoutId="menu-category-pill" className="bg-[#ea580c] rounded-full shadow-xs" />
                          )}
                          <span className="relative z-10">{cat.label}</span>
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Loading Skeletons / Empty State / Dish Grid */}
                  <SwapPresence contentKey={`${selectedMealType}-${selectedCategory}-${isLoadingDishes && dishes.length === 0 ? 'loading' : filteredDishes.length === 0 ? 'empty' : 'list'}`}>
                  {isLoadingDishes && dishes.length === 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                      {[1, 2, 3, 4].map((skeleton) => (
                        <div
                          key={skeleton}
                          className="ios-card p-3.5 space-y-3"
                        >
                          <Shimmer className="w-full aspect-square rounded-[18px]" />
                          <Shimmer className="h-4 w-3/4 rounded-lg" />
                          <Shimmer className="h-3 w-1/2 rounded-lg" />
                        </div>
                      ))}
                    </div>
                  ) : filteredDishes.length === 0 ? (
                    <div className="ios-card p-8 text-center space-y-4">
                      <div className="w-16 h-16 rounded-[20px] bg-[var(--ios-bg)] text-[#ea580c] flex items-center justify-center mx-auto">
                        <Utensils className="w-8 h-8" />
                      </div>
                      <div className="space-y-1">
                        <h2 className="text-[20px] font-extrabold">
                          Aucun plat pour le service du {selectedMealType === 'dejeuner' ? 'Midi' : 'Soir'}
                        </h2>
                        <p className="text-[15px] text-[var(--ios-fg-secondary)] max-w-sm mx-auto leading-snug">
                          Le restaurant universitaire met à jour la carte avant chaque service.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                        {selectedMealType === 'dejeuner' && dishes.some((d) => d.mealType === 'diner') && (
                          <button
                            type="button"
                            onClick={() => setSelectedMealType('diner')}
                            className="ios-btn-spring min-h-[48px] px-5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[16px] text-[15px] font-bold"
                          >
                            Voir les plats du Soir
                          </button>
                        )}
                        {selectedMealType === 'diner' && dishes.some((d) => d.mealType === 'dejeuner') && (
                          <button
                            type="button"
                            onClick={() => setSelectedMealType('dejeuner')}
                            className="ios-btn-spring min-h-[48px] px-5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[16px] text-[15px] font-bold"
                          >
                            Voir les plats du Midi
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (user?.role === 'admin') setIsAdminView(true);
                            else setShowBlackPortal(true);
                          }}
                          className="ios-btn-spring min-h-[48px] px-5 bg-[#ea580c] text-white font-bold text-[15px] rounded-[16px] inline-flex items-center gap-2"
                        >
                          <ChefHat className="w-4 h-4" />
                          <span>Programmer le menu (Admin)</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <motion.div
                      variants={staggerParent}
                      initial="hidden"
                      animate="show"
                      className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5"
                    >
                      {filteredDishes.map((dish) => (
                        <DishCard
                          key={dish.id}
                          dish={dish}
                          ratingSummary={findRatingForDish(dishRatings, dish.name, dish.id)}
                          onSelectDetail={handleSelectDishDetail}
                          onQuickAdd={(d) => handleAddToCart(d, 1)}
                        />
                      ))}
                    </motion.div>
                  )}
                  </SwapPresence>
                </motion.section>
              )}

              {activeBottomTab === 'radar' && (
                <motion.div
                  key="tab-radar"
                  initial={{ opacity: 0, x: slideDirection * 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: easeIOS }}
                  className="will-change-transform"
                >
                  <Suspense fallback={tabSkeleton}>
                    <RadarView
                      canteens={canteens}
                      selectedCanteen={selectedCanteen}
                      onSelectCanteen={setSelectedCanteen}
                      onSnapshotUpdate={setRadarSummary}
                      location={queueLocation}
                    />
                  </Suspense>
                </motion.div>
              )}

              {activeBottomTab === 'tickets' && (
                <motion.div
                  key="tab-tickets"
                  initial={{ opacity: 0, x: slideDirection * 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: easeIOS }}
                  className="will-change-transform"
                >
                  <Suspense fallback={tabSkeleton}>
                    <TicketsView
                      user={user}
                      onSelectTicket={(ticket) => setActiveTicket(ticket)}
                      onOpenTransfer={(ticket) => {
                        setTransferModalTicket(ticket || null);
                        setShowTransferModal(true);
                      }}
                      onOpenReceipts={() => setShowReceiptsModal(true)}
                      onOpenAuth={handleOpenAuth}
                      onGoToHomeBuy={() => handleBottomTabChange('home')}
                      onUpdateUser={(updatedUser) => setUser(updatedUser)}
                      onToast={showToast}
                      onRefresh={async () => {
                        if (!user) return;
                        lastTicketSyncRef.current = Date.now();
                        const synced = await syncStudentTicketsWithFirestore(user, { force: true });
                        if (synced) {
                          setUser(synced);
                          showToast('Tickets synchronisés.');
                        }
                      }}
                    />
                  </Suspense>
                </motion.div>
              )}

              {activeBottomTab === 'profile' && (
                <motion.div
                  key="tab-profile"
                  initial={{ opacity: 0, x: slideDirection * 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: easeIOS }}
                  className="will-change-transform"
                >
                  <Suspense fallback={tabSkeleton}>
                    <ProfileView
                      user={user}
                      onUpdateUser={(updatedUser) => setUser(updatedUser)}
                      isCloudSynced={Boolean(firebaseUid || (user as any)?.firebaseUid)}
                      canteens={canteens}
                      selectedCanteen={selectedCanteen}
                      onSelectCanteen={setSelectedCanteen}
                      onOpenAuth={handleOpenAuth}
                      onSyncWithGoogle={async () => {
                        const res = await loginWithGoogleFirebase();
                        if (res.success && res.user) {
                          setUser(res.user);
                          showToast('Compte synchronisé avec Google !');
                        } else if (res.error) {
                          showToast(res.error);
                        }
                      }}
                      onOpenMyTickets={handleOpenMyTicketsTab}
                      onOpenReceipts={() => setShowReceiptsModal(true)}
                      onOpenTransfer={() => {
                        setTransferModalTicket(null);
                        setShowTransferModal(true);
                      }}
                      onOpenSupport={handleOpenGemini}
                      onOpenApkModal={handleOpenApk}
                      onOpenAdmin={() => {
                        if (user?.role === 'admin') setIsAdminView(true);
                        else setShowBlackPortal(true);
                      }}
                      onLogout={handleLogout}
                      onToast={showToast}
                      theme={theme}
                      onChangeTheme={handleChangeTheme}
                    />
                  </Suspense>
                </motion.div>
              )}
          </main>
          </PullToRefresh>

          {/* Floating Live Cart Trigger */}
          <AnimatePresence>
            {cartTotalItems > 0 && !showCartDrawer && (
              <motion.button
                key="floating-cart-pill"
                type="button"
                initial={{ opacity: 0, y: 18, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 14, scale: 0.9 }}
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.94 }}
                transition={spring.snappy}
                onClick={() => {
                  triggerHaptic('light');
                  setShowCartDrawer(true);
                }}
                aria-label={`Ouvrir le panier (${cartTotalItems} articles)`}
                className="fixed right-4 bottom-[calc(env(safe-area-inset-bottom,0px)+82px)] z-30 min-h-[46px] px-4 rounded-full bg-[#1d1d1f] dark:bg-[#ea580c] text-white shadow-[0_10px_28px_rgba(0,0,0,0.28)] border border-white/15 flex items-center gap-2 text-[13.5px] font-extrabold"
              >
                <ShoppingBag className="w-4 h-4 text-[#ea580c] dark:text-white" />
                <span className="tabular-nums">Panier · {cartTotalItems}</span>
              </motion.button>
            )}
          </AnimatePresence>

          {/* Blurred 5-Tab Bottom Navigation */}
          <MobileBottomNav
            activeTab={activeBottomTab}
            onTabChange={handleBottomTabChange}
            validTicketsCount={validTicketsCount}
            user={user}
            radarActiveCount={radarSummary?.activeCount}
          />

          {/* Interactive Sheets & Modals (isolated Suspense boundaries) */}
          {showCartDrawer && (
            <Suspense fallback={null}>
              <CartDrawer
                isOpen={showCartDrawer}
                onClose={() => setShowCartDrawer(false)}
                items={cart}
                unavailableDishIds={unavailableCartDishIds}
                onRemoveUnavailable={() => {
                  setCart((prev) => prev.filter((item) => !unavailableCartDishIds.has(item.dish.id)));
                  showToast('Plats épuisés retirés du panier.');
                }}
                onUpdateQuantity={handleUpdateCartQuantity}
                onRemoveItem={handleRemoveFromCart}
                onClearCart={() => setCart([])}
                onCheckout={handleCheckoutCart}
                user={user}
                onOpenTransfer={() => {
                  setShowCartDrawer(false);
                  setTransferModalTicket(null);
                  setShowTransferModal(true);
                }}
              />
            </Suspense>
          )}

          {showDetailModal && detailDish && (
            <Suspense fallback={null}>
              <DishDetailModal
                dish={detailDish}
                isOpen={showDetailModal}
                onClose={() => setShowDetailModal(false)}
                onAddToCart={(dish, qty) => handleAddToCart(dish, qty)}
                onInstantBuy={(dish, qty) => handleInstantBuy(dish, qty)}
                ratingSummary={findRatingForDish(dishRatings, detailDish.name, detailDish.id)}
                user={user}
                onRateDish={async (dish, vote) => {
                  await handleRateDish({ dishId: dish.id, dishName: dish.name }, vote);
                }}
                onToast={showToast}
              />
            </Suspense>
          )}

          {user && showWaveModal && (
            <Suspense fallback={null}>
              <PaymentCheckoutModal
                isOpen={showWaveModal}
                onClose={() => setShowWaveModal(false)}
                totalAmount={waveTotalAmount}
                initialPaymentMethod={preferredPayMethod}
                items={wavePaymentItems}
                user={user}
                onSuccess={handlePaymentSuccess}
                onOpenReceipt={(receipt) => setActiveReceiptModal(receipt)}
              />
            </Suspense>
          )}

          {user && showMyTicketsModal && (
            <Suspense fallback={null}>
              <MyTicketsModal
                isOpen={showMyTicketsModal}
                onClose={() => setShowMyTicketsModal(false)}
                user={user}
                onSelectTicket={(ticket) => {
                  setShowMyTicketsModal(false);
                  setActiveTicket(ticket);
                }}
                onTransferSuccess={handleTransferSuccess}
                onOpenTransfer={(ticket) => {
                  setShowMyTicketsModal(false);
                  setTransferModalTicket(ticket || null);
                  setShowTransferModal(true);
                }}
              />
            </Suspense>
          )}

          {activeTicket && (
            <Suspense fallback={null}>
              <TicketModal
                ticket={activeTicket}
                onClose={() => setActiveTicket(null)}
                onMarkAsUsed={handleMarkTicketUsed}
                onTransferTicket={(ticket) => {
                  setActiveTicket(null);
                  setTransferModalTicket(ticket);
                  setShowTransferModal(true);
                }}
                onOpenWallet={(ticket) => {
                  setActiveTicket(null);
                  setWalletModalTicket(ticket);
                }}
              />
            </Suspense>
          )}

          {walletModalTicket && (
            <Suspense fallback={null}>
              <WalletPassModal
                isOpen={Boolean(walletModalTicket)}
                onClose={() => setWalletModalTicket(null)}
                ticket={walletModalTicket}
                user={user}
                onToast={showToast}
              />
            </Suspense>
          )}

          {user && showTransferModal && (
            <Suspense fallback={null}>
              <TicketTransferModal
                isOpen={showTransferModal}
                onClose={() => {
                  setShowTransferModal(false);
                  setTransferModalTicket(null);
                }}
                user={user}
                initialTicket={transferModalTicket}
                onTransferSuccess={handleTransferSuccess}
              />
            </Suspense>
          )}

          {showGeminiModal && (
            <Suspense fallback={null}>
              <GeminiAssistantModal
                isOpen={showGeminiModal}
                onClose={() => setShowGeminiModal(false)}
                dishes={dishes}
                studentName={user?.displayName}
              />
            </Suspense>
          )}

          {showApkModal && (
            <Suspense fallback={null}>
              <AndroidApkModal
                isOpen={showApkModal}
                onClose={() => setShowApkModal(false)}
              />
            </Suspense>
          )}

          {showNotificationsModal && (
            <Suspense fallback={null}>
              <NotificationsModal
                isOpen={showNotificationsModal}
                onClose={() => setShowNotificationsModal(false)}
                onNavigateUrl={handleNavigateNotificationUrl}
              />
            </Suspense>
          )}

          {user && showReceiptsModal && (
            <Suspense fallback={null}>
              <ReceiptsHistoryModal
                user={user}
                isOpen={showReceiptsModal}
                onClose={() => setShowReceiptsModal(false)}
                onToast={showToast}
              />
            </Suspense>
          )}

          {activeReceiptModal && (
            <Suspense fallback={null}>
              <ReceiptModal
                receipt={activeReceiptModal}
                isOpen={Boolean(activeReceiptModal)}
                onClose={() => setActiveReceiptModal(null)}
                onToast={showToast}
              />
            </Suspense>
          )}

          {postScanPrompt && (
            <Suspense fallback={null}>
              <PostScanRatingCard
                promptData={postScanPrompt}
                onRate={async (vote) => {
                  await handleRateDish(
                    {
                      dishId: postScanPrompt.dishId,
                      dishName: postScanPrompt.dishName,
                      ticketNumber: postScanPrompt.ticketNumber,
                    },
                    vote
                  );
                }}
                onDismiss={() => {
                  if (postScanPrompt?.ticketNumber) {
                    markTicketRatedLocally(postScanPrompt.ticketNumber);
                  }
                  setPostScanPrompt(null);
                }}
              />
            </Suspense>
          )}

          {/* Account Blocked Modal */}
          <AnimatePresence>
          {blockedAlertMessage && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-[6px]"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.94, y: 14 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.94, y: 12 }}
                transition={spring.soft}
                className="w-full max-w-md bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-red-500/40 rounded-[28px] p-6 shadow-2xl space-y-4 will-change-transform"
              >
                <div className="w-12 h-12 rounded-[16px] bg-red-500/15 text-red-500 flex items-center justify-center">
                  <ShieldCheck className="w-6 h-6" />
                </div>

                <h3 className="text-[20px] font-extrabold">Compte étudiant verrouillé</h3>

                <p className="text-[15px] text-[var(--ios-fg-secondary)] leading-relaxed">
                  {blockedAlertMessage}
                </p>

                <div className="p-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[16px] text-[14px]">
                  <strong className="block">Guichet Restauration CROU Korhogo (UPGC)</strong>
                  <span className="text-[var(--ios-fg-secondary)]">
                    Présentez votre carte d'étudiant pour réactiver votre accès.
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setBlockedAlertMessage(null)}
                  className="ios-btn-spring w-full min-h-[56px] bg-red-600 text-white font-bold text-[16px] rounded-[20px]"
                >
                  J'ai compris
                </button>
              </motion.div>
            </motion.div>
          )}
          </AnimatePresence>
        </div>
        )}
        </ScreenTransition>
      </PinLock>
    </MotionRoot>
  );
};
