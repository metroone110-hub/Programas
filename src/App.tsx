import React, { useState, useEffect, useRef } from 'react';
import {
  Utensils,
  Search,
  ShieldCheck,
  CheckCircle2,
  ChefHat,
  QrCode,
  Info,
  ArrowRight,
  Mail,
  Radar,
  Radio,
  AlertTriangle,
  X,
  Bell
} from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import confetti from 'canvas-confetti';
import { Canteen, Dish, MealTicket, UserProfile, MealType } from './types';
import { INITIAL_CANTEENS } from './data/mockData';
import {
  getLocalCachedDishes,
  subscribeToDishes,
  publishDishToFirestore,
  toggleDishAvailabilityInFirestore,
  removeDishFromFirestore,
  clearAllDishesFromFirestore
} from './services/dishesService';
import {
  getLocalUserProfile,
  saveLocalUserProfile,
  logoutUser,
  claimPaymentAndIssueTickets,
  syncStudentTicketsWithFirestore,
  subscribeToStudentProfile,
  subscribeToStudentTickets,
  hydrateOrCreateProfileForFirebaseUser,
  deduplicateTickets,
  loginWithGoogleFirebase
} from './services/studentAuth';
import { subscribeToFirebaseAuthState } from './services/firebaseAuthClient';
import { patchStudentFieldsRest } from './services/firestoreRestClient';
import { recordTicketsSaleInLedger } from './services/dailyLedger';
import { Navbar } from './components/Navbar';
import { DishCard } from './components/DishCard';
import { DishDetailModal } from './components/DishDetailModal';
import { CartDrawer, CartItem } from './components/CartDrawer';
import { PaymentCheckoutModal } from './components/PaymentCheckoutModal';
import { BlackGatewayPortal } from './components/BlackGatewayPortal';
import { TicketModal } from './components/TicketModal';
import { MyTicketsModal } from './components/MyTicketsModal';
import { AdminDashboard } from './components/AdminDashboard';
import { MobileBottomNav, BottomTabId } from './components/MobileBottomNav';
import { TicketCounterBox, QuickPaymentMethod } from './components/TicketCounterBox';
import { TicketIntro } from './components/TicketIntro';
import { PinLock } from './components/PinLock';
import { GeminiAssistantModal } from './components/GeminiAssistantModal';
import { TicketTransferModal } from './components/TicketTransferModal';
import { AndroidApkModal } from './components/AndroidApkModal';
import { TicketsView } from './components/TicketsView';
import { ProfileView } from './components/ProfileView';
import { RadarView } from './components/RadarView';
import { LiveWeatherSky } from './components/LiveWeatherSky';
import { QueueConsentModal } from './components/QueueConsentModal';
import { useQueueLocation } from './hooks/useQueueLocation';
import { QueueRadarSnapshot, subscribeToQueueRadar } from './services/queueRadar';
import {
  LiveWeatherData,
  fetchLiveWeather,
  getCachedWeather
} from './services/weatherService';
import { checkPaymentStatus, getPendingPayment, clearPendingPayment } from './services/jekoPayment';
import {
  syncSavedPushTokenOnBoot,
  getPushEnvironmentStatus,
  enableWebPushNotifications,
  isPushBannerDismissed,
  dismissPushBanner
} from './services/pushMessaging';
import { triggerHaptic } from './utils/haptics';
import {
  ThemeMode,
  getSavedTheme,
  applyTheme,
  toggleThemeMode,
  THEME_CHANGE_EVENT
} from './utils/theme';
import { AubeVoiceOrb } from './components/AubeVoiceOrb';
import {
  getStoredVoiceOrbEnabled,
  setStoredVoiceOrbEnabled
} from './services/voiceAssistant';

export const App: React.FC = () => {
  const [canteens, setCanteens] = useState<Canteen[]>(INITIAL_CANTEENS);
  const [selectedCanteen, setSelectedCanteen] = useState<Canteen>(INITIAL_CANTEENS[0]);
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
  const [showGeminiModal, setShowGeminiModal] = useState<boolean>(false);
  const [showApkModal, setShowApkModal] = useState<boolean>(false);
  const [activeTicket, setActiveTicket] = useState<MealTicket | null>(null);
  const [isAdminView, setIsAdminView] = useState<boolean>(false);
  const [blockedAlertMessage, setBlockedAlertMessage] = useState<string | null>(null);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [pushBannerHidden, setPushBannerHidden] = useState<boolean>(() => {
    const env = getPushEnvironmentStatus();
    return !env.supported || env.permission !== 'default' || isPushBannerDismissed();
  });
  const [isEnablingPushBanner, setIsEnablingPushBanner] = useState<boolean>(false);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(null);
  const [activeBottomTab, setActiveBottomTab] = useState<BottomTabId>(() => {
    if (typeof window !== 'undefined') {
      const h = window.location.hash.replace('#', '');
      if (h === 'menu' || h === 'radar' || h === 'tickets' || h === 'profile') return h;
    }
    return 'home';
  });

  useEffect(() => {
    const syncHash = () => {
      const h = window.location.hash.replace('#', '');
      if (h === 'home' || h === 'menu' || h === 'radar' || h === 'tickets' || h === 'profile') {
        setActiveBottomTab(h);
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
  const [voiceOrbEnabled, setVoiceOrbEnabled] = useState<boolean>(() => getStoredVoiceOrbEnabled());
  const handleToggleVoiceOrb = (next: boolean) => {
    setVoiceOrbEnabled(next);
    setStoredVoiceOrbEnabled(next);
    showToast(
      next
        ? "Bulle vocale Aube activée ! Touchez la sphère bleue en bas pour lui parler."
        : "Bulle vocale Aube désactivée."
    );
  };
  const recoveringPendingRef = useRef<boolean>(false);
  const [theme, setTheme] = useState<ThemeMode>(() => getSavedTheme());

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

  const handleChangeTheme = (mode: ThemeMode) => {
    setTheme(mode);
    applyTheme(mode, true);
    showToast(mode === 'dark' ? 'Thème Noir activé.' : 'Thème Blanc activé.');
  };

  const handleToggleTheme = () => {
    const next = toggleThemeMode(theme);
    setTheme(next);
    showToast(next === 'dark' ? 'Thème Noir activé.' : 'Thème Blanc activé.');
  };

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

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  useEffect(() => {
    void syncSavedPushTokenOnBoot(user, (title) => {
      showToast(title);
    });
  }, [user?.uid]);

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
        if (res.success && res.user) {
          setUser(res.user);
          setShowBlackPortal(false);
          if (res.user.role === 'admin') {
            setIsAdminView(true);
          }
          showToast(`Bienvenue ${res.user.displayName} !`);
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
        let status = await checkPaymentStatus(verificationId);
        if (status === 'error' && pending.reference && pending.reference !== verificationId) {
          status = await checkPaymentStatus(pending.reference);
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

  // Jeko callback return handler (STRICT : zéro ticket généré sans paiement confirmé 'success')
  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const reference = searchParams.get('reference') || searchParams.get('order');
    const path = window.location.pathname;

    const isSuccess =
      path.includes('/payment/success') ||
      searchParams.get('payment_status') === 'success' ||
      searchParams.get('status') === 'success';
    const isError =
      path.includes('/payment/error') ||
      searchParams.get('payment_status') === 'error' ||
      searchParams.get('status') === 'error';

    if (reference && (isSuccess || isError)) {
      if (isSuccess) {
        const pending = getPendingPayment();
        const verificationId = pending?.transactionId || reference;

        checkPaymentStatus(verificationId).then(async (status) => {
          if (status === 'success') {
            const currentUser = getLocalUserProfile() || user;
            if (currentUser) {
              try {
                const claimRes = await claimPaymentAndIssueTickets({
                  paymentId: verificationId,
                  reference: pending?.reference || reference,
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
                  showToast('Paiement Jeko confirmé ! Vos tickets sont prêts.');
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
            showToast('Paiement refusé ou annulé sur Jeko. Aucun ticket généré.');
          } else {
            showToast("Paiement non confirmé. Tant que le paiement n'est pas effectué, aucun ticket n'est généré.");
          }
        });
      } else if (isError) {
        clearPendingPayment();
        showToast('Le paiement a été interrompu ou refusé sur Jeko. Aucun ticket généré.');
      }

      const cleanPath = window.location.pathname.replace(/\/payment\/(success|error)/, '') || '/';
      window.history.replaceState({}, document.title, cleanPath);
    }
  }, []);

  const handleBottomTabChange = (tab: BottomTabId) => {
    setActiveBottomTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleUserSuccess = (profile: UserProfile) => {
    setUser(profile);
    setShowBlackPortal(false);
    showToast(`Bienvenue ${profile.displayName} !`);
    if (profile.role === 'admin') {
      setIsAdminView(true);
    }
  };

  const handleLogout = async () => {
    await logoutUser();
    setUser(null);
    setIsAdminView(false);
    setShowBlackPortal(true);
    setCart([]);
  };

  const handleAddToCart = (dish: Dish, quantity: number = 1) => {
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
  };

  const handleUpdateCartQuantity = (dishId: string, quantity: number) => {
    if (quantity <= 0) {
      handleRemoveFromCart(dishId);
      return;
    }
    setCart((prev) =>
      prev.map((item) => (item.dish.id === dishId ? { ...item, quantity } : item))
    );
  };

  const handleRemoveFromCart = (dishId: string) => {
    setCart((prev) => prev.filter((item) => item.dish.id !== dishId));
  };

  const handleCheckoutCart = () => {
    if (!user) {
      setShowBlackPortal(true);
      return;
    }
    if (cart.length === 0) return;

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

  const handleBuyTickets = (
    quantity: number,
    totalAmount: number,
    method?: QuickPaymentMethod
  ) => {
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
  };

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
    const current = dishes.find((d) => d.id === dishId);
    const newStatus = current ? !current.isAvailable : false;
    setDishes((prev) =>
      prev.map((d) => (d.id === dishId ? { ...d, isAvailable: newStatus } : d))
    );
    await toggleDishAvailabilityInFirestore(dishId, newStatus);
    showToast('Disponibilité mise à jour.');
  };

  const handleDeleteDish = async (dishId: string) => {
    setDishes((prev) => prev.filter((d) => d.id !== dishId));
    await removeDishFromFirestore(dishId);
    showToast('Plat supprimé du menu.');
  };

  const handleDeleteAllDishes = async () => {
    setDishes([]);
    await clearAllDishesFromFirestore();
    showToast('Menu réinitialisé.');
  };

  const handleUpdateCanteen = (updated: Canteen) => {
    setCanteens((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    if (selectedCanteen.id === updated.id) {
      setSelectedCanteen(updated);
    }
  };

  const filteredDishes = dishes.filter((dish) => {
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
      !searchQuery ||
      dish.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      dish.description.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCanteen && matchesMeal && matchesCategory && matchesSearch;
  });

  const cartTotalItems = cart.reduce((sum, item) => sum + item.quantity, 0);
  const validTicketsCount =
    user?.savedTickets?.filter((t) => t.status === 'valid').length || 0;

  if (isAdminView && user?.role === 'admin') {
    return (
      <MotionConfig reducedMotion="user">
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
        </PinLock>
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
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
        onOpenChange={setPinUnlocked}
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
        <div className="min-h-screen bg-[var(--ios-bg)] text-[var(--ios-fg)] flex flex-col relative w-full max-w-full">
          <TicketIntro onDone={() => setIntroDone(true)} />
          <QueueConsentModal
            isOpen={queueLocation.showConsentModal}
            canteenName={selectedCanteen.name}
            onAccept={queueLocation.acceptLocationPrompt}
            onDecline={queueLocation.declineLocationPrompt}
          />

          <BlackGatewayPortal
            isOpen={showBlackPortal}
            onSuccess={handleUserSuccess}
            onGuestAccess={() => setShowBlackPortal(false)}
          />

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

          {/* Floating Toast */}
          {toastMsg && (
            <div className="fixed top-[max(1rem,env(safe-area-inset-top))] inset-x-0 z-50 flex items-center justify-center pointer-events-none px-4 animate-fadeIn">
              <div className="bg-[#1d1d1f] text-white px-4 py-3 rounded-[18px] shadow-xl border border-white/15 flex items-center gap-2 text-[14px] font-bold pointer-events-auto">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                <span>{toastMsg}</span>
              </div>
            </div>
          )}

          {/* Frosted Glass Top Header */}
          <Navbar
            canteens={canteens}
            selectedCanteen={selectedCanteen}
            onSelectCanteen={setSelectedCanteen}
            user={user}
            onOpenAuth={() => setShowBlackPortal(true)}
            onOpenMyTickets={() => setActiveBottomTab('tickets')}
            onOpenAdmin={() => setIsAdminView(true)}
            onLogout={handleLogout}
            cartCount={cartTotalItems}
            onOpenCart={() => setShowCartDrawer(true)}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onOpenNotifications={() => setActiveBottomTab('tickets')}
            onOpenGemini={() => setShowGeminiModal(true)}
            onOpenApkModal={() => setShowApkModal(true)}
            theme={theme}
            onToggleTheme={handleToggleTheme}
          />

          {/* Ciel meteo temps reel avec nuages en mouvement sur toute la largeur en haut de l'Accueil */}
          {activeBottomTab === 'home' && (
            <LiveWeatherSky
              canteen={selectedCanteen}
              weather={liveWeather}
              isRefreshing={isRefreshingWeather}
              onRefresh={() => {
                triggerHaptic('light');
                void loadWeatherForCanteen(true);
              }}
            />
          )}

          {/* Main Tabbed Screens */}
          <main
            className={`flex-1 max-w-5xl w-full mx-auto px-4 pb-32 ${
              activeBottomTab === 'home' ? 'pt-0 -mt-5 relative z-10' : 'pt-5'
            }`}
          >
            <AnimatePresence mode="wait">
              {activeBottomTab === 'home' && (
                <motion.div
                  key="tab-home"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22 }}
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
                        setActiveBottomTab('tickets');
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

                  {/* Live 65m Google Maps Queue Radar Strip on Home */}
                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        handleBottomTabChange('radar');
                      }}
                      className="ios-btn-spring w-full ios-card p-4 flex items-center justify-between gap-3 text-left hover:border-[#ea580c]/50"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-[15px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0 relative">
                          <Radar className="w-5 h-5" />
                          <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-500 border-2 border-[var(--ios-surface)]" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-[14.5px] font-extrabold text-[var(--ios-fg)] truncate">
                              Radar File 65 m
                            </p>
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 text-[10.5px] font-extrabold">
                              En direct
                            </span>
                          </div>
                          <p className="text-[12.5px] text-[var(--ios-fg-secondary)] truncate mt-0.5">
                            {radarSummary
                              ? `${radarSummary.activeCount} en file · ${radarSummary.activeCount === 0 ? 'Fluide' : `~${radarSummary.estimatedWaitMinutes} min`}`
                              : 'Voir le monde sur la carte'}
                          </p>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 px-3 py-2 rounded-[13px] bg-[#ea580c] text-white text-[12px] font-extrabold flex-shrink-0">
                        <Radio className="w-3.5 h-3.5" />
                        <span>Carte</span>
                      </span>
                    </button>
                  </div>

                  {!pushBannerHidden && (
                    <div className="mt-3 ios-card p-3.5 flex items-center justify-between gap-3">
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
                            const res = await enableWebPushNotifications(user, (title) => showToast(title));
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
                    </div>
                  )}

                  {/* Section d'information publique accessible sans connexion (Conformité Accueil & Google Auth Platform) */}
                  <section
                    aria-label="Présentation de Programas Upgc"
                    className="mt-6 space-y-4 select-none"
                  >
                    <div className="ios-card p-5 sm:p-6 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-[14px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
                            <Info className="w-5 h-5" />
                          </div>
                          <div>
                            <h2 className="text-[18px] font-extrabold text-[var(--ios-fg)] leading-tight">
                              À propos de Programas Upgc · CROU Korhogo
                            </h2>
                            <p className="text-[13px] text-[var(--ios-fg-secondary)] mt-0.5">
                              Service numérique officiel du Restaurant Universitaire (UPGC)
                            </p>
                          </div>
                        </div>
                      </div>

                      <p className="text-[14.5px] text-[var(--ios-fg-secondary)] leading-relaxed">
                        <strong className="text-[var(--ios-fg)]">Programas Upgc</strong> permet aux étudiants de l’Université Peleforo Gon Coulibaly et aux visiteurs de consulter librement les menus du jour du CROU Korhogo sans connexion, d’acheter leurs tickets repas subventionnés à <strong className="text-[var(--ios-fg)]">200 FCFA</strong>, de présenter un QR code sécurisé au tourniquet et d’offrir des tickets à d’autres étudiants.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="p-3.5 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-1">
                          <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--ios-fg)]">
                            <Utensils className="w-4 h-4 text-[#ea580c]" />
                            <span>Menu libre d’accès</span>
                          </div>
                          <p className="text-[12.5px] text-[var(--ios-fg-secondary)] leading-snug">
                            Consultez les plats du Midi (11h30–14h30) et du Soir (18h30–21h00) sans créer de compte.
                          </p>
                        </div>

                        <div className="p-3.5 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-1">
                          <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--ios-fg)]">
                            <QrCode className="w-4 h-4 text-[#ea580c]" />
                            <span>Pass QR 200 FCFA</span>
                          </div>
                          <p className="text-[12.5px] text-[var(--ios-fg-secondary)] leading-snug">
                            Tickets nominatifs à usage unique générés après confirmation Mobile Money (Wave, Orange, MTN, Moov, Djamo).
                          </p>
                        </div>

                        <div className="p-3.5 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-1">
                          <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--ios-fg)]">
                            <ShieldCheck className="w-4 h-4 text-[#ea580c]" />
                            <span>Données protégées</span>
                          </div>
                          <p className="text-[12.5px] text-[var(--ios-fg-secondary)] leading-snug">
                            La connexion (Google Firebase Auth, E-mail ou Matricule) sert uniquement à sauvegarder et sécuriser vos tickets repas.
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
                  </section>
                </motion.div>
              )}

              {activeBottomTab === 'menu' && (
                <motion.section
                  key="tab-menu"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22 }}
                  className="space-y-5 select-none"
                >
                  <div className="px-0.5">
                    <h1 className="ios-large-title">Menu du jour</h1>
                    <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1">
                      200 FCFA avec votre ticket CROU · {selectedCanteen.name}
                    </p>
                  </div>

                  {/* Midi / Soir Segmented Switcher */}
                  <div className="grid grid-cols-2 gap-1 p-1 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[18px]">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setSelectedMealType('dejeuner');
                      }}
                      className={`ios-btn-spring min-h-[46px] px-3 rounded-[14px] text-[15px] font-bold transition-colors ${
                        selectedMealType === 'dejeuner'
                          ? 'bg-[#ea580c] text-white shadow-xs'
                          : 'text-[var(--ios-fg-secondary)]'
                      }`}
                    >
                      Midi (11h30 – 14h30)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setSelectedMealType('diner');
                      }}
                      className={`ios-btn-spring min-h-[46px] px-3 rounded-[14px] text-[15px] font-bold transition-colors ${
                        selectedMealType === 'diner'
                          ? 'bg-[#ea580c] text-white shadow-xs'
                          : 'text-[var(--ios-fg-secondary)]'
                      }`}
                    >
                      Soir (18h30 – 21h00)
                    </button>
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
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => {
                            triggerHaptic('light');
                            setSelectedCategory(cat.id);
                          }}
                          className={`ios-btn-spring min-h-[40px] px-4 rounded-full text-[14px] font-bold whitespace-nowrap ${
                            active
                              ? 'bg-[#ea580c] text-white'
                              : 'bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-[var(--ios-border)]'
                          }`}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Loading Skeletons / Empty State / Dish Grid */}
                  {isLoadingDishes && dishes.length === 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                      {[1, 2, 3, 4].map((skeleton) => (
                        <div
                          key={skeleton}
                          className="ios-card p-3.5 space-y-3 animate-pulse"
                        >
                          <div className="w-full aspect-square rounded-[18px] bg-[var(--ios-grouped)]" />
                          <div className="h-4 w-3/4 rounded bg-[var(--ios-grouped)]" />
                          <div className="h-3 w-1/2 rounded bg-[var(--ios-grouped)]" />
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
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                      {filteredDishes.map((dish) => (
                        <DishCard
                          key={dish.id}
                          dish={dish}
                          onSelectDetail={(d) => {
                            setDetailDish(d);
                            setShowDetailModal(true);
                          }}
                        />
                      ))}
                    </div>
                  )}
                </motion.section>
              )}

              {activeBottomTab === 'radar' && (
                <motion.div
                  key="tab-radar"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22 }}
                >
                  <RadarView
                    canteens={canteens}
                    selectedCanteen={selectedCanteen}
                    onSelectCanteen={setSelectedCanteen}
                    onSnapshotUpdate={setRadarSummary}
                    location={queueLocation}
                  />
                </motion.div>
              )}

              {activeBottomTab === 'tickets' && (
                <motion.div
                  key="tab-tickets"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22 }}
                >
                  <TicketsView
                    user={user}
                    onSelectTicket={(ticket) => setActiveTicket(ticket)}
                    onOpenTransfer={(ticket) => {
                      setTransferModalTicket(ticket || null);
                      setShowTransferModal(true);
                    }}
                    onOpenAuth={() => setShowBlackPortal(true)}
                    onGoToHomeBuy={() => setActiveBottomTab('home')}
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
                </motion.div>
              )}

              {activeBottomTab === 'profile' && (
                <motion.div
                  key="tab-profile"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22 }}
                >
                  <ProfileView
                    user={user}
                    onUpdateUser={(updatedUser) => setUser(updatedUser)}
                    isCloudSynced={Boolean(firebaseUid || (user as any)?.firebaseUid)}
                    canteens={canteens}
                    selectedCanteen={selectedCanteen}
                    onSelectCanteen={setSelectedCanteen}
                    onOpenAuth={() => setShowBlackPortal(true)}
                    onSyncWithGoogle={async () => {
                      const res = await loginWithGoogleFirebase();
                      if (res.success && res.user) {
                        setUser(res.user);
                        showToast('Compte synchronisé sur Firebase Cloud !');
                      } else if (res.error) {
                        showToast(res.error);
                      }
                    }}
                    onOpenMyTickets={() => setActiveBottomTab('tickets')}
                    onOpenTransfer={() => {
                      setTransferModalTicket(null);
                      setShowTransferModal(true);
                    }}
                    onOpenSupport={() => setShowGeminiModal(true)}
                    onOpenApkModal={() => setShowApkModal(true)}
                    onOpenAdmin={() => {
                      if (user?.role === 'admin') setIsAdminView(true);
                      else setShowBlackPortal(true);
                    }}
                    onLogout={handleLogout}
                    onToast={showToast}
                    theme={theme}
                    onChangeTheme={handleChangeTheme}
                    voiceOrbEnabled={voiceOrbEnabled}
                    onToggleVoiceOrb={handleToggleVoiceOrb}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </main>

          {/* Blurred 4-Tab Bottom Navigation */}
          <MobileBottomNav
            activeTab={activeBottomTab}
            onTabChange={handleBottomTabChange}
            validTicketsCount={validTicketsCount}
            user={user}
            radarActiveCount={radarSummary?.activeCount}
          />

          {/* Floating Aube (Aoede) Voice Assistant Orb */}
          <AubeVoiceOrb
            enabled={voiceOrbEnabled}
            studentName={user?.displayName}
            contextSummary={[
              `Restaurant sélectionné : ${selectedCanteen.name} (${selectedCanteen.campus || 'UPGC Korhogo'})`,
              user ? `Étudiant : ${user.displayName} (${user.matricule}), ${validTicketsCount} ticket(s) valide(s)` : 'Étudiant non connecté',
              dishes.filter(d => d.isAvailable).length > 0
                ? `Plats disponibles aujourd'hui : ${dishes.filter(d => d.isAvailable).slice(0, 8).map(d => `${d.name} (${d.mealType})`).join(', ')}`
                : 'Aucun plat publié pour le moment.',
              radarSummary ? `Radar file 65m : ${radarSummary.activeCount} personne(s), attente ~${radarSummary.estimatedWaitMinutes} min (${radarSummary.crowdLevel})` : '',
              liveWeather ? `Météo campus : ${liveWeather.temperatureC}°C, ${liveWeather.labelFr}` : ''
            ].filter(Boolean).join('\n')}
            onDisable={() => handleToggleVoiceOrb(false)}
          />

          {/* Interactive Sheets & Modals */}
          <CartDrawer
            isOpen={showCartDrawer}
            onClose={() => setShowCartDrawer(false)}
            items={cart}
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

          <DishDetailModal
            dish={detailDish}
            isOpen={showDetailModal}
            onClose={() => setShowDetailModal(false)}
            onAddToCart={(dish, qty) => handleAddToCart(dish, qty)}
            onInstantBuy={(dish, qty) => handleInstantBuy(dish, qty)}
          />

          {user && (
            <PaymentCheckoutModal
              isOpen={showWaveModal}
              onClose={() => setShowWaveModal(false)}
              totalAmount={waveTotalAmount}
              initialPaymentMethod={preferredPayMethod}
              items={wavePaymentItems}
              user={user}
              onSuccess={handlePaymentSuccess}
            />
          )}

          {user && (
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
          )}

          <TicketModal
            ticket={activeTicket}
            onClose={() => setActiveTicket(null)}
            onMarkAsUsed={handleMarkTicketUsed}
            onTransferTicket={(ticket) => {
              setActiveTicket(null);
              setTransferModalTicket(ticket);
              setShowTransferModal(true);
            }}
          />

          {user && (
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
          )}

          <GeminiAssistantModal
            isOpen={showGeminiModal}
            onClose={() => setShowGeminiModal(false)}
            dishes={dishes}
            studentName={user?.displayName}
          />

          <AndroidApkModal
            isOpen={showApkModal}
            onClose={() => setShowApkModal(false)}
          />

          {/* Account Blocked Modal */}
          {blockedAlertMessage && (
            <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fadeIn">
              <div className="w-full max-w-md bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-red-500/40 rounded-[28px] p-6 shadow-2xl space-y-4">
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
              </div>
            </div>
          )}
        </div>
      </PinLock>
    </MotionConfig>
  );
};
