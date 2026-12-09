import React, { useState, useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AnimatedNumber, SwapPresence, TabPill, spring } from '../motion/kit';
import { 
  Plus, 
  Trash2, 
  Camera, 
  Users, 
  Clock, 
  CheckCircle, 
  AlertTriangle, 
  ArrowLeft, 
  UtensilsCrossed, 
  TrendingUp, 
  ShieldCheck, 
  Search, 
  QrCode, 
  Ticket, 
  DollarSign, 
  AlertOctagon, 
  UserCheck, 
  UserX,
  Scan,
  RefreshCw,
  Archive,
  History,
  RotateCcw,
  Calendar,
  CheckCircle2,
  X,
  HelpCircle,
  HardDrive,
  ExternalLink,
  FileSpreadsheet,
  UploadCloud,
  Check,
  KeyRound,
  Unlock,
  Bell,
  Send,
  Database,
  Fingerprint,
  Mic,
  Shuffle,
  SmartphoneNfc
} from 'lucide-react';
import { Dish, Canteen, CrowdLevel, UserProfile, MealTicket } from '../types';
import { ImageWithLoader } from './ImageWithLoader';
import { UserAvatar } from './UserAvatar';
import { TurnstileWaveScanner } from './TurnstileWaveScanner';
import { AdminMysteryGamePanel } from './AdminMysteryGamePanel';
import { PullToRefresh } from './PullToRefresh';
import { refreshDishesFromServer } from '../services/dishesService';
import { 
  getAllRegisteredStudents, 
  verifyTurnstileTicket, 
  getFraudAuditLogs, 
  FraudAuditLog,
  subscribeToStudentsRegistry,
  subscribeToFraudAuditLogs,
  syncAllLocalAccountsToFirestore,
  resetStudentPassword,
  unblockStudentAccount,
  resetStudentPinByAdmin,
  deleteStudentAccountByAdmin,
  grantTicketsToMatricule,
  deduplicateTickets,
  loginWithGoogleFirebase,
  getAdminToken,
  buildAdminHeaders,
  StudentCoordinates
} from '../services/studentAuth';
import { auth } from '../services/firebase';
import { AdminPassvoiceModal } from './AdminPassvoiceModal';
import { getAdminPassvoiceConfig } from '../services/passvoiceAuth';
import {
  isPasskeySupported,
  detectPasskeyDeviceLabel,
  listAdminPasskeys,
  registerAdminPasskey,
  revokeAdminPasskey,
  AdminPasskeySummary
} from '../services/passkeyAuth';
import { subscribeToFirebaseAuthState } from '../services/firebaseAuthClient';
import { getLastQuotaExceededAt } from '../services/firestoreRestClient';
import {
  getPushAdminStats,
  broadcastPushNotification,
  updatePushAutoDailyConfig,
  PushAdminStats,
  BadingTemplate
} from '../services/pushMessaging';
import { 
  DailyLedgerStats,
  getActiveDailyLedger,
  subscribeToActiveDailyLedger,
  reconcileDailyLedgerWithStudents,
  getAllDailyArchives,
  archivePastDay,
  getTodayDateString,
  getTodayFormatted
} from '../services/dailyLedger';
import { 
  initDriveAuth,
  signInWithGoogleForDrive,
  exportStudentRegistryToDrive,
  exportLedgerToDrive,
  listAppFilesFromDrive,
  signOutDrive,
  DriveUploadResult,
  getCachedDriveUser,
  downloadFileLocally,
  generateStudentRegistryCsvData,
  generateLedgerCsvData,
  getSavedCrouSpreadsheetMeta,
  clearSavedCrouSpreadsheetMeta,
  syncLedgerToGoogleSheet,
  syncStudentsToGoogleSheet,
  CrouSpreadsheetMeta,
  SheetSyncResult
} from '../services/googleDriveService';
import { compressImage } from '../utils/imageCompressor';
import { soundSynthesizer } from '../utils/audioFeedback';
import { setLiveAdminActive } from '../services/liveSync';
import { isWebNfcSupported, writeNfcBadgeOrTicket } from '../utils/webNfc';

interface Props {
  canteen: Canteen;
  dishes: Dish[];
  onUpdateCanteen: (updated: Canteen) => void;
  onAddDish: (dish: Dish) => void | Promise<any>;
  onToggleDishAvailability: (dishId: string) => void | Promise<any>;
  onDeleteDish: (dishId: string) => void | Promise<any>;
  onDeleteAllDishes?: () => void | Promise<any>;
  onClose: () => void;
}

export const AdminDashboard: React.FC<Props> = ({
  canteen,
  dishes,
  onUpdateCanteen,
  onAddDish,
  onToggleDishAvailability,
  onDeleteDish,
  onDeleteAllDishes,
  onClose
}) => {
  const [adminTab, setAdminTab] = useState<'scanner' | 'dishes' | 'mystery' | 'fraud' | 'tickets' | 'drive' | 'push'>('scanner');
  const [pushStats, setPushStats] = useState<PushAdminStats | null>(null);
  const [isLoadingPushStats, setIsLoadingPushStats] = useState<boolean>(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushTitle, setPushTitle] = useState<string>('Yako le rang, viens prendre ton ticket ! 🔥');
  const [pushBody, setPushBody] = useState<string>('La marmite du CROU chauffe déjà ! Commande ton ticket à 200 F sur Programas en 2 clics et passe au tourniquet comme un boss 😎🍛');
  const [pushTargetUrl, setPushTargetUrl] = useState<string>('/');
  const [isSendingBroadcast, setIsSendingBroadcast] = useState<boolean>(false);
  const [broadcastResult, setBroadcastResult] = useState<{ sentCount: number; totalDevices: number; failedCount: number } | null>(null);

  // Daily Ledger State (starts at zero or active day)
  const [dailyLedger, setDailyLedger] = useState<DailyLedgerStats>({
    date: getTodayDateString(),
    formattedDate: getTodayFormatted(),
    totalTicketsSold: 0,
    mealsValidated: 0,
    ticketsInCirculation: 0,
    revenueCollected: 0,
    servedTickets: []
  });

  // Modals for Archives
  const [showArchivesModal, setShowArchivesModal] = useState<boolean>(false);
  const [archivesList, setArchivesList] = useState<DailyLedgerStats[]>([]);
  const [actionSuccessNotice, setActionSuccessNotice] = useState<string | null>(null);

  // New dish form state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('200');
  const [category, setCategory] = useState<'plat_principal' | 'entree' | 'dessert' | 'boisson'>('plat_principal');
  const [mealType, setMealType] = useState<'dejeuner' | 'diner'>('dejeuner');
  const [imageUrl, setImageUrl] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  // Anti-fraud & Student Matricules Registry
  const [students, setStudents] = useState<UserProfile[]>([]);
  const [matriculeSearch, setMatriculeSearch] = useState('');
  const [studentsPage, setStudentsPage] = useState<number>(1);
  const [fraudLogs, setFraudLogs] = useState<FraudAuditLog[]>([]);
  const [isRefreshingRegistry, setIsRefreshingRegistry] = useState(false);
  const [registryAuthError, setRegistryAuthError] = useState<string | null>(null);
  const [resettingStudent, setResettingStudent] = useState<UserProfile | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [resetStatus, setResetStatus] = useState<{ loading: boolean; message?: string; error?: string }>({ loading: false });
  const [grantingTicketsStudent, setGrantingTicketsStudent] = useState<UserProfile | null>(null);
  const [grantTicketsQty, setGrantTicketsQty] = useState<number>(3);
  const [grantStatus, setGrantStatus] = useState<{ loading: boolean; message?: string; error?: string }>({ loading: false });

  // Google Drive & Google Sheets Integration State
  const [driveUser, setDriveUser] = useState<any>(() => getCachedDriveUser());
  const [isDriveConnected, setIsDriveConnected] = useState<boolean>(false);
  const [isExportingDrive, setIsExportingDrive] = useState<boolean>(false);
  const [isSyncingSheets, setIsSyncingSheets] = useState<boolean>(false);
  const [driveExportSuccess, setDriveExportSuccess] = useState<DriveUploadResult | null>(null);
  const [crouSheetMeta, setCrouSheetMeta] = useState<CrouSpreadsheetMeta | null>(() => getSavedCrouSpreadsheetMeta());
  const [sheetSyncSuccess, setSheetSyncSuccess] = useState<SheetSyncResult | null>(null);
  const [driveFiles, setDriveFiles] = useState<Array<{ id: string; name: string; webViewLink?: string; createdTime?: string }>>([]);
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    subtitle?: string;
    description: string;
    confirmText?: string;
    variant?: 'blue' | 'amber' | 'red' | 'emerald';
    onConfirm: () => void;
  } | null>(null);

  // Firebase Auth Admin session check
  const [fbAuthUser, setFbAuthUser] = useState<any>(() => auth.currentUser);
  const [isConnectingAdminGoogle, setIsConnectingAdminGoogle] = useState(false);
  // Biometric Admin Passkeys (Face ID / Touch ID / Empreinte)
  const passkeySupported = isPasskeySupported();
  const nfcSupported = isWebNfcSupported();
  const [isWritingStudentNfc, setIsWritingStudentNfc] = useState<string | null>(null);
  const [showPasskeyModal, setShowPasskeyModal] = useState(false);
  const [showPassvoiceModal, setShowPassvoiceModal] = useState(false);
  const [passvoiceStatus, setPassvoiceStatus] = useState<{ enabled: boolean; enrolled: boolean }>({
    enabled: false,
    enrolled: false,
  });
  const [adminPasskeys, setAdminPasskeys] = useState<AdminPasskeySummary[]>([]);
  const [isLoadingPasskeys, setIsLoadingPasskeys] = useState(false);
  const [isEnrollingPasskey, setIsEnrollingPasskey] = useState(false);
  const [passkeyDeviceLabel, setPasskeyDeviceLabel] = useState<string>(() => detectPasskeyDeviceLabel());
  const [passkeyFeedback, setPasskeyFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadAdminPasskeys = async () => {
    if (!passkeySupported) return;
    setIsLoadingPasskeys(true);
    const res = await listAdminPasskeys();
    if (res.success) {
      setAdminPasskeys(res.passkeys);
    }
    setIsLoadingPasskeys(false);
  };

  useEffect(() => {
    void loadAdminPasskeys();
    void getAdminPassvoiceConfig().then((res) => {
      if (res.config) {
        setPassvoiceStatus({
          enabled: Boolean(res.config.enabled),
          enrolled: Boolean(res.config.enrolled),
        });
      }
    });
  }, []);

  const handleEnrollPasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasskeyFeedback(null);
    setIsEnrollingPasskey(true);
    const res = await registerAdminPasskey(passkeyDeviceLabel);
    setIsEnrollingPasskey(false);
    if (res.success) {
      setPasskeyFeedback({ type: 'success', text: res.message || 'Face ID / Empreinte activé !' });
      setActionSuccessNotice(res.message || 'Biométrie administrateur enregistrée !');
      setTimeout(() => setActionSuccessNotice(null), 4000);
      await loadAdminPasskeys();
    } else {
      setPasskeyFeedback({ type: 'error', text: res.error || 'Erreur lors de l’activation.' });
    }
  };

  const handleRevokePasskey = async (id: string) => {
    setPasskeyFeedback(null);
    const res = await revokeAdminPasskey(id);
    if (res.success) {
      setAdminPasskeys((prev) => prev.filter((k) => k.id !== id));
      setPasskeyFeedback({ type: 'success', text: 'Appareil biométrique révoqué.' });
    } else {
      setPasskeyFeedback({ type: 'error', text: res.error || 'Impossible de révoquer cet appareil.' });
    }
  };

  // Manual Turnstile check simulation fallback
  const [scanTicketNumber, setScanTicketNumber] = useState('');
  const [scanMatricule, setScanMatricule] = useState('');
  const [manualScanResult, setManualScanResult] = useState<{ status: string; message: string; ticket?: MealTicket; studentCoordinates?: StudentCoordinates } | null>(null);
  const [isVerifyingManual, setIsVerifyingManual] = useState(false);
  const [previewStudentPhoto, setPreviewStudentPhoto] = useState<UserProfile | null>(null);

  // Cloudflare SQLite Storage & Migration state
  const [firestoreQuotaExceeded, setFirestoreQuotaExceeded] = useState<boolean>(() => Boolean(getLastQuotaExceededAt()));
  const [quotaBannerDismissed, setQuotaBannerDismissed] = useState<boolean>(false);
  const [storageStatus, setStorageStatus] = useState<{
    engine: string;
    freeTierLimits?: { storageGb: number; dailyRowReads: number };
    totalDocs: number;
    databaseSizeBytes: number;
    counts: Record<string, number>;
    migratedCollections: string[];
    pendingCollections: string[];
  } | null>(null);
  const [isLoadingStorage, setIsLoadingStorage] = useState<boolean>(false);
  const [isMigratingFirestore, setIsMigratingFirestore] = useState<boolean>(false);
  const [migrationBannerInfo, setMigrationBannerInfo] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);

  // Subscribe to Firebase Auth & Drive Auth once on mount
  useEffect(() => {
    const unsubscribeFbAuth = subscribeToFirebaseAuthState((u) => {
      setFbAuthUser(u);
      setRegistryAuthError(null);
    });

    // Drive Auth listener
    const unsubscribeDrive = initDriveAuth((user, token) => {
      setDriveUser(user);
      setIsDriveConnected(!!user && !!token);
      if (token) {
        listAppFilesFromDrive().then(setDriveFiles).catch(() => {});
      }
    });

    const onQuotaEvent = () => {
      setFirestoreQuotaExceeded(true);
      setQuotaBannerDismissed(false);
    };
    window.addEventListener('crou:firestore-quota', onQuotaEvent);
    setLiveAdminActive(true);

    return () => {
      setLiveAdminActive(false);
      unsubscribeFbAuth();
      unsubscribeDrive();
      window.removeEventListener('crou:firestore-quota', onQuotaEvent);
    };
  }, []);

  // Re-attach Worker SQLite listeners and load storage status whenever admin session updates
  useEffect(() => {
    void loadStorageStatus();

    const unsubscribeStudents = subscribeToStudentsRegistry(
      (liveStudents) => {
        setStudents(liveStudents);
        setRegistryAuthError(null);
      },
      (err) => {
        const msg = String(err?.code || err?.message || '');
        if (msg.includes('permission')) {
          setRegistryAuthError(
            "Session Admin requise pour lire le registre complet. Reconnectez-vous en tant qu'administrateur CROU."
          );
        } else if (msg.includes('resource-exhausted') || msg.toUpperCase().includes('RESOURCE_EXHAUSTED')) {
          setFirestoreQuotaExceeded(true);
        }
      }
    );

    const unsubscribeLedger = subscribeToActiveDailyLedger((liveLedger) => {
      setDailyLedger(liveLedger);
    });

    const unsubscribeFraud = subscribeToFraudAuditLogs((liveLogs) => {
      setFraudLogs(liveLogs);
    });

    return () => {
      unsubscribeStudents();
      unsubscribeLedger();
      unsubscribeFraud();
    };
  }, [fbAuthUser?.uid, fbAuthUser?.emailVerified]);

  const loadStorageStatus = async () => {
    try {
      const headers = await buildAdminHeaders();
      if (!headers) return;
      setIsLoadingStorage(true);
      const res = await fetch('/api/admin/storage-status', { headers });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setStorageStatus(data);
      }
    } catch {
      // Ignore silent status fetch error
    } finally {
      setIsLoadingStorage(false);
    }
  };

  const handleMigrateFromFirestore = async () => {
    setIsMigratingFirestore(true);
    setMigrationBannerInfo(null);
    try {
      const headers = await buildAdminHeaders();
      if (!headers) {
        setMigrationBannerInfo({
          type: 'error',
          text: "Session administrateur requise pour importer les anciennes archives.",
        });
        return;
      }
      const res = await fetch('/api/admin/migrate-from-firestore', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ force: true }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setMigrationBannerInfo({
          type: 'error',
          text: data?.error || "Impossible d'importer les anciennes archives pour le moment.",
        });
        return;
      }
      if (data.status) {
        setStorageStatus(data.status);
      }
      if (data.quotaPending) {
        setFirestoreQuotaExceeded(true);
        setQuotaBannerDismissed(false);
        setMigrationBannerInfo({
          type: 'warning',
          text: `Import partiel (${data.totalImported || 0} élément(s) récupéré(s)). Le quota gratuit Google Firestore (429) bloque encore la lecture des anciennes archives jusqu'à ~08h00 Côte d'Ivoire, mais toutes vos nouvelles opérations tournent déjà sans limite sur le serveur.`,
        });
      } else {
        setFirestoreQuotaExceeded(false);
        setMigrationBannerInfo({
          type: 'success',
          text:
            (data.totalImported || 0) > 0
              ? `Importation réussie : ${data.totalImported} enregistrement(s) transféré(s) vers le serveur !`
              : 'Toutes les archives accessibles sont déjà synchronisées.',
        });
        if ((data.totalImported || 0) > 0) {
          await Promise.allSettled([
            loadRegistryData(true),
            loadLedgerData(true),
            loadPushStats(true),
          ]);
        }
      }
    } catch (err: any) {
      setMigrationBannerInfo({
        type: 'error',
        text: err?.message || "Erreur réseau lors de l'importation des archives.",
      });
    } finally {
      setIsMigratingFirestore(false);
    }
  };

  const handleConnectAdminGoogle = async () => {
    setIsConnectingAdminGoogle(true);
    try {
      const res = await loginWithGoogleFirebase({ requireAdmin: true });
      if (res.success && res.user) {
        setActionSuccessNotice(`Session Admin vérifiée (${res.user.email}). Accès Cloud complet activé.`);
        loadRegistryData();
        loadLedgerData();
        void loadStorageStatus();
      } else {
        setActionSuccessNotice(res.error || 'Connexion Google Admin annulée ou non autorisée.');
      }
      setTimeout(() => setActionSuccessNotice(null), 4500);
    } catch (err: any) {
      setActionSuccessNotice(err?.message || 'Erreur lors de la connexion Google Admin.');
      setTimeout(() => setActionSuccessNotice(null), 4500);
    } finally {
      setIsConnectingAdminGoogle(false);
    }
  };

  const loadRegistryData = async (force = false) => {
    const list = await getAllRegisteredStudents({ force });
    setStudents(list);
    setFraudLogs(getFraudAuditLogs());
  };

  const handleForceRefreshCloud = async () => {
    setIsRefreshingRegistry(true);
    try {
      await syncAllLocalAccountsToFirestore();
      const updated = await getAllRegisteredStudents({ force: true });
      setStudents(updated);
      await Promise.allSettled([
        loadLedgerData(true),
        loadPushStats(true),
        loadStorageStatus(),
      ]);
      setActionSuccessNotice('Données mises à jour.');
      setTimeout(() => setActionSuccessNotice(null), 3500);
    } catch (err) {
      console.warn('Sync error:', err);
    } finally {
      setIsRefreshingRegistry(false);
    }
  };

  const loadLedgerData = async (force = false) => {
    const stats = await getActiveDailyLedger({ force });
    setDailyLedger(stats);
  };

  const handleAdminPullRefresh = async () => {
    await Promise.allSettled([
      loadLedgerData(true),
      loadRegistryData(true),
      loadStorageStatus(),
      loadPushStats(true),
      loadAdminPasskeys(),
      refreshDishesFromServer(),
    ]);
  };

  const openArchives = async () => {
    const list = await getAllDailyArchives();
    setArchivesList(list);
    setShowArchivesModal(true);
  };

  const effectiveLedger = reconcileDailyLedgerWithStudents(dailyLedger, students);

  const handleManualArchiveDay = async () => {
    await archivePastDay(effectiveLedger);
    const updatedArchives = await getAllDailyArchives();
    setArchivesList(updatedArchives);
    setActionSuccessNotice('La journée a été archivée avec succès dans l\'historique permanent.');
    setTimeout(() => setActionSuccessNotice(null), 4000);
  };

  // Google Drive Action Handlers with MANDATORY explicit user confirmation
  const handleConnectDrive = async () => {
    try {
      const res = await signInWithGoogleForDrive();
      setDriveUser(res.user);
      setIsDriveConnected(true);
      const files = await listAppFilesFromDrive();
      setDriveFiles(files);
      setActionSuccessNotice(`Connecté à Google Drive avec le compte : ${res.user.email}`);
      setTimeout(() => setActionSuccessNotice(null), 4000);
    } catch (err: any) {
      console.error('Drive connection error:', err);
      setActionSuccessNotice(err.message || 'Impossible de se connecter à Google Drive.');
      setTimeout(() => setActionSuccessNotice(null), 4000);
    }
  };

  const handleDisconnectDrive = async () => {
    await signOutDrive();
    setDriveUser(null);
    setIsDriveConnected(false);
    setDriveFiles([]);
    setActionSuccessNotice('Déconnecté de Google Drive.');
    setTimeout(() => setActionSuccessNotice(null), 3000);
  };

  // Confirmation before Student Registry Export
  const promptExportStudentsToDrive = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Exporter le Registre des Étudiants sur Google Drive',
      description: `Vous êtes sur le point de créer un fichier CSV contenant la liste complète de ${students.length} étudiants (matricules, soldes et tickets) directement sur votre compte Google Drive. Souhaitez-vous continuer ?`,
      confirmText: 'Sauvegarder sur Google Drive',
      onConfirm: async () => {
        setConfirmModal(null);
        setIsExportingDrive(true);
        try {
          const res = await exportStudentRegistryToDrive(students);
          setDriveExportSuccess(res);
          const updatedFiles = await listAppFilesFromDrive();
          setDriveFiles(updatedFiles);
          setActionSuccessNotice(`Fichier « ${res.name} » créé avec succès sur votre Google Drive !`);
          setTimeout(() => setActionSuccessNotice(null), 5000);
        } catch (err: any) {
          console.error('Export error:', err);
          setActionSuccessNotice(err.message || 'Erreur lors de l\'export vers Google Drive.');
          setTimeout(() => setActionSuccessNotice(null), 4000);
        } finally {
          setIsExportingDrive(false);
        }
      }
    });
  };

  // Confirmation before Daily Ledger Export
  const promptExportLedgerToDrive = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Exporter le Bilan Comptable Journalier sur Google Drive',
      description: `Vous êtes sur le point de créer un rapport comptable CSV du ${effectiveLedger.formattedDate} (${effectiveLedger.revenueCollected.toLocaleString('fr-FR')} FCFA de recettes, ${effectiveLedger.mealsValidated} repas servis) directement sur votre compte Google Drive. Souhaitez-vous continuer ?`,
      confirmText: 'Sauvegarder sur Google Drive',
      onConfirm: async () => {
        setConfirmModal(null);
        setIsExportingDrive(true);
        try {
          const res = await exportLedgerToDrive(effectiveLedger);
          setDriveExportSuccess(res);
          const updatedFiles = await listAppFilesFromDrive();
          setDriveFiles(updatedFiles);
          setActionSuccessNotice(`Bilan « ${res.name} » créé avec succès sur votre Google Drive !`);
          setTimeout(() => setActionSuccessNotice(null), 5000);
        } catch (err: any) {
          console.error('Export error:', err);
          setActionSuccessNotice(err.message || 'Erreur lors de l\'export vers Google Drive.');
          setTimeout(() => setActionSuccessNotice(null), 4000);
        } finally {
          setIsExportingDrive(false);
        }
      }
    });
  };

  const handleDownloadStudentsCsvDirect = () => {
    const { fileName, content } = generateStudentRegistryCsvData(students);
    downloadFileLocally(fileName, 'text/csv', content);
    setActionSuccessNotice(`Fichier « ${fileName} » téléchargé directement sur votre appareil !`);
    setTimeout(() => setActionSuccessNotice(null), 4000);
  };

  const handleDownloadLedgerCsvDirect = () => {
    const { fileName, content } = generateLedgerCsvData(effectiveLedger);
    downloadFileLocally(fileName, 'text/csv', content);
    setActionSuccessNotice(`Bilan « ${fileName} » téléchargé directement sur votre appareil !`);
    setTimeout(() => setActionSuccessNotice(null), 4000);
  };

  const handleEncodeStudentNfcBadge = async (st: UserProfile) => {
    const mat = (st.matricule || st.uid || '').trim().toUpperCase();
    if (!mat || isWritingStudentNfc) return;
    setIsWritingStudentNfc(mat);
    setActionSuccessNotice(`Approchez le badge NFC de ${st.displayName} (${mat}) du téléphone...`);
    try {
      const res = await writeNfcBadgeOrTicket({ mode: 'badge', matricule: mat });
      setActionSuccessNotice(res.message);
      setTimeout(() => setActionSuccessNotice(null), 5000);
    } finally {
      setIsWritingStudentNfc(null);
    }
  };

  // Confirmation before Google Sheets Daily Accounting Sync
  const promptSyncLedgerToGoogleSheet = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Synchroniser le Bilan du Jour sur Google Sheets',
      subtitle: 'Google Sheets Comptabilité CROU',
      variant: 'emerald',
      description: `Cette action va créer ou mettre à jour votre classeur Google Sheets officiel (« Programas CROU UPGC — Comptabilité Officielle ») avec la ligne comptable du ${effectiveLedger.formattedDate} (${effectiveLedger.revenueCollected.toLocaleString('fr-FR')} FCFA, ${effectiveLedger.mealsValidated} repas) et les ${effectiveLedger.servedTickets.length} passage(s) au tourniquet, sans doublon. Continuer ?`,
      confirmText: 'Synchroniser sur Google Sheets',
      onConfirm: async () => {
        setConfirmModal(null);
        setIsSyncingSheets(true);
        try {
          const res = await syncLedgerToGoogleSheet(effectiveLedger);
          setCrouSheetMeta({
            spreadsheetId: res.spreadsheetId,
            spreadsheetUrl: res.spreadsheetUrl,
            title: res.title,
            lastSyncedAt: res.lastSyncedAt,
          });
          setSheetSyncSuccess(res);
          setIsDriveConnected(true);
          setDriveUser(getCachedDriveUser());
          setActionSuccessNotice(
            `Google Sheets mis à jour (${res.ticketsAppended || 0} nouveau(x) passage(s) ajouté(s)).`
          );
          setTimeout(() => setActionSuccessNotice(null), 5000);
        } catch (err: any) {
          console.error('Google Sheets ledger sync error:', err);
          setActionSuccessNotice(err?.message || 'Erreur lors de la synchronisation Google Sheets.');
          setTimeout(() => setActionSuccessNotice(null), 5000);
        } finally {
          setIsSyncingSheets(false);
        }
      },
    });
  };

  // Confirmation before Google Sheets Student Registry Sync
  const promptSyncStudentsToGoogleSheet = () => {
    setConfirmModal({
      isOpen: true,
      title: 'Synchroniser le Registre Étudiants sur Google Sheets',
      subtitle: 'Google Sheets Comptabilité CROU',
      variant: 'emerald',
      description: `Vous allez actualiser l'onglet « Registre Étudiants » de votre classeur Google Sheets officiel avec ${students.length.toLocaleString('fr-FR')} compte(s) étudiants UPGC (matricules, noms, téléphones, campus et soldes). Continuer ?`,
      confirmText: 'Mettre à jour Google Sheets',
      onConfirm: async () => {
        setConfirmModal(null);
        setIsSyncingSheets(true);
        try {
          const res = await syncStudentsToGoogleSheet(students);
          setCrouSheetMeta({
            spreadsheetId: res.spreadsheetId,
            spreadsheetUrl: res.spreadsheetUrl,
            title: res.title,
            lastSyncedAt: res.lastSyncedAt,
          });
          setSheetSyncSuccess(res);
          setIsDriveConnected(true);
          setDriveUser(getCachedDriveUser());
          setActionSuccessNotice(
            `Onglet « Registre Étudiants » mis à jour (${res.rowsWritten.toLocaleString('fr-FR')} étudiants) dans Google Sheets !`
          );
          setTimeout(() => setActionSuccessNotice(null), 5000);
        } catch (err: any) {
          console.error('Google Sheets students sync error:', err);
          setActionSuccessNotice(err?.message || 'Erreur lors de la synchronisation Google Sheets.');
          setTimeout(() => setActionSuccessNotice(null), 5000);
        } finally {
          setIsSyncingSheets(false);
        }
      },
    });
  };

  // Crowd controls
  const handleCrowdChange = (level: CrowdLevel) => {
    let waitMinutes = 5;
    if (level === 'moyen') waitMinutes = 15;
    if (level === 'eleve') waitMinutes = 30;

    onUpdateCanteen({
      ...canteen,
      crowdLevel: level,
      waitingTimeMinutes: waitMinutes
    });
  };

  const handleCreateDish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setIsPublishing(true);
    try {
      let finalImageUrl = imageUrl.trim();
      if (finalImageUrl && finalImageUrl.startsWith('data:image')) {
        try {
          finalImageUrl = await compressImage(finalImageUrl, 600, 600, 0.72);
        } catch (compErr) {
          console.warn('Compression notice:', compErr);
        }
      }

      const newDish: Dish = {
        id: 'dish_' + Math.random().toString(36).substring(2, 9),
        name: name.trim(),
        description: description.trim() || 'Plat préparé avec soin par l\'équipe du restaurant universitaire CROU.',
        category,
        price: parseInt(price, 10) || 200,
        regularPrice: 500,
        imageUrl: finalImageUrl,
        isAvailable: true,
        mealType,
        canteenId: 'all', // Diffusé pour tous les étudiants UPGC
        tags: ['Distribution Officielle', 'Resto U'],
        rating: 5.0,
        ratingCount: 1
      };

      await onAddDish(newDish);
      setName('');
      setDescription('');
      setImageUrl('');
      setActionSuccessNotice(`Plat "${newDish.name}" ajouté au menu.`);
      setTimeout(() => setActionSuccessNotice(null), 3000);
    } catch (publishErr: any) {
      console.error('Erreur publication:', publishErr);
      setActionSuccessNotice(`Erreur de publication : ${publishErr?.message || 'Vérifiez votre connexion internet'}`);
      setTimeout(() => setActionSuccessNotice(null), 4000);
    } finally {
      setIsPublishing(false);
    }
  };

  const handleRunManualTurnstileCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scanTicketNumber.trim()) return;

    setIsVerifyingManual(true);
    setManualScanResult(null);

    const res = await verifyTurnstileTicket(scanTicketNumber.trim(), scanMatricule.trim());
    if (res.status === 'valid') {
      soundSynthesizer.playSuccessBeep();
    } else {
      soundSynthesizer.playFraudBeep();
    }
    setManualScanResult(res);
    setIsVerifyingManual(false);
    loadRegistryData();
    loadLedgerData();
  };

  const handleAdminResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resettingStudent || !newPasswordInput.trim()) return;
    setResetStatus({ loading: true });

    try {
      const res = await resetStudentPassword(resettingStudent.matricule || resettingStudent.uid, newPasswordInput.trim());
      if (res.success) {
        setResetStatus({ 
          loading: false, 
          message: `Mot de passe réinitialisé avec succès pour ${resettingStudent.displayName || resettingStudent.matricule} !` 
        });
        setTimeout(() => {
          setResettingStudent(null);
          setNewPasswordInput('');
          setResetStatus({ loading: false });
        }, 1600);
      } else {
        setResetStatus({ loading: false, error: res.message || 'Erreur lors de la réinitialisation.' });
      }
    } catch (err: any) {
      setResetStatus({ loading: false, error: err.message || 'Erreur réseau.' });
    }
  };

  const handleConfirmGrantTickets = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantingTicketsStudent || grantTicketsQty <= 0) return;
    setGrantStatus({ loading: true });
    try {
      const res = await grantTicketsToMatricule(grantingTicketsStudent.matricule || grantingTicketsStudent.uid, grantTicketsQty);
      if (res.success) {
        setGrantStatus({
          loading: false,
          message: `${grantTicketsQty} ticket(s) attribué(s) avec succès à ${grantingTicketsStudent.displayName} (${grantingTicketsStudent.matricule}) !`
        });
        loadRegistryData();
        setTimeout(() => {
          setGrantingTicketsStudent(null);
          setGrantStatus({ loading: false });
        }, 1500);
      } else {
        setGrantStatus({ loading: false, error: res.message || 'Échec de l\'attribution' });
      }
    } catch (err: any) {
      setGrantStatus({ loading: false, error: err.message || 'Erreur lors de l\'attribution' });
    }
  };

  const handleAdminUnblockStudent = (student: UserProfile) => {
    const mat = student.matricule || student.uid;
    setConfirmModal({
      isOpen: true,
      title: `Débloquer le compte ${mat}`,
      subtitle: 'Sécurité CROU Korhogo',
      variant: 'emerald',
      description: `Confirmez-vous le déblocage du compte de ${student.displayName} (${mat}) après vérification physique de sa carte d'étudiant ? Cela remettra le compteur d'erreurs à 0 et réinitialisera son code PIN.`,
      confirmText: 'Débloquer & Réinitialiser PIN',
      onConfirm: async () => {
        setConfirmModal(null);
        try {
          const res = await unblockStudentAccount(mat, { resetPin: true });
          setActionSuccessNotice(res.message);
          setTimeout(() => setActionSuccessNotice(null), 4500);
          await loadRegistryData();
        } catch (err: any) {
          setActionSuccessNotice('Erreur lors du déblocage : ' + (err.message || err));
          setTimeout(() => setActionSuccessNotice(null), 4500);
        }
      }
    });
  };

  const handleAdminResetPin = (student: UserProfile) => {
    const mat = student.matricule || student.uid;
    setConfirmModal({
      isOpen: true,
      title: `Réinitialiser le PIN de ${mat}`,
      subtitle: 'Sécurité CROU Korhogo',
      variant: 'amber',
      description: `L'étudiant ${student.displayName} (${mat}) devra définir un nouveau code PIN à 4 chiffres lors de sa prochaine ouverture d'application.`,
      confirmText: 'Réinitialiser le code PIN',
      onConfirm: async () => {
        setConfirmModal(null);
        try {
          const res = await resetStudentPinByAdmin(mat);
          setActionSuccessNotice(res.message);
          setTimeout(() => setActionSuccessNotice(null), 4500);
          await loadRegistryData();
        } catch (err: any) {
          setActionSuccessNotice('Erreur lors de la réinitialisation PIN : ' + (err.message || err));
          setTimeout(() => setActionSuccessNotice(null), 4500);
        }
      }
    });
  };

  const handleAdminDeleteStudent = (student: UserProfile) => {
    const mat = student.matricule || student.uid;
    const validCount =
      student.ticketCounts?.valid ??
      deduplicateTickets(student.savedTickets || []).filter((t) => t.status === 'valid').length;
    const emailNote = student.email && !student.email.endsWith('@upgc.ci') ? ` (${student.email})` : '';
    setConfirmModal({
      isOpen: true,
      title: `Supprimer le compte ${mat}`,
      subtitle: 'Nettoyage de compte / doublon e-mail',
      variant: 'red',
      description:
        validCount > 0
          ? `Attention : ${student.displayName}${emailNote} possède encore ${validCount} ticket(s) valide(s). Confirmez-vous la suppression définitive de ce compte ?`
          : `Confirmez-vous la suppression définitive du compte de ${student.displayName}${emailNote} (${mat}) ?`,
      confirmText: 'Supprimer ce compte',
      onConfirm: async () => {
        setConfirmModal(null);
        try {
          const res = await deleteStudentAccountByAdmin(mat, validCount > 0);
          if (res.success) {
            setStudents((prev) => prev.filter((s) => (s.matricule || s.uid) !== mat));
          }
          setActionSuccessNotice(res.message);
          setTimeout(() => setActionSuccessNotice(null), 4500);
          await loadRegistryData();
        } catch (err: any) {
          setActionSuccessNotice('Erreur lors de la suppression : ' + (err.message || err));
          setTimeout(() => setActionSuccessNotice(null), 4500);
        }
      }
    });
  };

  const canteenDishes = dishes.filter(d => 
    !d.canteenId || 
    d.canteenId === 'all' || 
    d.canteenId === canteen.id || 
    (canteen.id.startsWith('resto-upgc') && (d.canteenId.startsWith('resto-upgc') || d.canteenId === 'all'))
  );

  const filteredStudents = students
    .filter(s => {
      const q = matriculeSearch.toLowerCase();
      const matMatch = (s.matricule || '').toLowerCase().includes(q);
      const nameMatch = (s.displayName || '').toLowerCase().includes(q);
      const emailMatch = (s.email || '').toLowerCase().includes(q);
      return matMatch || nameMatch || emailMatch;
    })
    .sort((a: any, b: any) => {
      const ta = Math.max(Date.parse(a?.lastSync || '') || 0, Date.parse(a?.lastLogin || '') || 0, Date.parse(a?.createdAt || '') || 0);
      const tb = Math.max(Date.parse(b?.lastSync || '') || 0, Date.parse(b?.lastLogin || '') || 0, Date.parse(b?.createdAt || '') || 0);
      return tb - ta;
    });

  const STUDENTS_PER_PAGE = 50;
  const totalStudentPages = Math.max(1, Math.ceil(filteredStudents.length / STUDENTS_PER_PAGE));
  const safeStudentsPage = Math.min(studentsPage, totalStudentPages);
  const paginatedStudents = filteredStudents.slice(
    (safeStudentsPage - 1) * STUDENTS_PER_PAGE,
    safeStudentsPage * STUDENTS_PER_PAGE
  );

  const loadPushStats = async (force = false) => {
    setIsLoadingPushStats(true);
    setPushError(null);
    try {
      const stats = await getPushAdminStats(force);
      setPushStats(stats);
      if (stats.quotaExceeded) {
        setFirestoreQuotaExceeded(true);
      }
    } catch (err: any) {
      setPushError(err?.message || 'Impossible de charger les statistiques notifications.');
    } finally {
      setIsLoadingPushStats(false);
    }
  };

  const handleToggleAutoDailyPush = async () => {
    if (!pushStats) return;
    const nextVal = !pushStats.autoDailyEnabled;
    try {
      await updatePushAutoDailyConfig(nextVal);
      setPushStats({ ...pushStats, autoDailyEnabled: nextVal });
      setActionSuccessNotice(nextVal ? 'Rappel automatique 10h30 activé.' : 'Rappel automatique mis en pause.');
      setTimeout(() => setActionSuccessNotice(null), 3000);
    } catch (err: any) {
      setPushError(err?.message || 'Erreur lors de la mise à jour.');
    }
  };

  const handleSendPushBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushTitle.trim() || !pushBody.trim()) {
      setPushError('Renseignez un titre et un message.');
      return;
    }
    setIsSendingBroadcast(true);
    setPushError(null);
    setBroadcastResult(null);
    try {
      const res = await broadcastPushNotification({
        title: pushTitle.trim(),
        body: pushBody.trim(),
        url: pushTargetUrl,
      });
      setBroadcastResult(res);
      setActionSuccessNotice(`Notification envoyée à ${res.sentCount} appareil(s) !`);
      setTimeout(() => setActionSuccessNotice(null), 4000);
      void loadPushStats();
    } catch (err: any) {
      setPushError(err?.message || "Erreur lors de l'envoi groupé.");
    } finally {
      setIsSendingBroadcast(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans">
      {/* Top Header */}
      <header 
        className="bg-slate-900 text-white sticky top-0 z-30 shadow-lg border-b border-slate-800"
        style={{ paddingTop: 'max(14px, env(safe-area-inset-top, 14px))' }}
      >
        <div className="max-w-6xl mx-auto px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center justify-between gap-3 w-full sm:w-auto">
            <div className="flex items-center space-x-3">
              <button
                onClick={onClose}
                className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-white flex items-center justify-center transition-all active:scale-95 shadow-md cursor-pointer flex-shrink-0"
                title="Retour à l'application"
                aria-label="Retour à l'application"
              >
                <ArrowLeft className="w-5 h-5 stroke-[2.5]" />
              </button>
              <div>
                <div className="flex items-center space-x-2">
                  <span className="text-base font-black font-cabinet text-white">
                    Administration Restau. U • CROU Korhogo
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">
                    Compte Vérifié
                  </span>
                  {passkeySupported && (
                    <button
                      type="button"
                      onClick={() => {
                        setPasskeyFeedback(null);
                        setShowPasskeyModal(true);
                        void loadAdminPasskeys();
                      }}
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border transition-all cursor-pointer flex items-center gap-1 ${
                        adminPasskeys.length > 0
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                          : 'bg-orange-500/20 text-orange-300 border-orange-500/40 hover:bg-orange-500/30'
                      }`}
                      title="Configurer Face ID / Empreinte Administrateur"
                    >
                      <Fingerprint className="w-3 h-3" />
                      <span>{adminPasskeys.length > 0 ? `Passkey (${adminPasskeys.length})` : 'Activer Face ID'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowPassvoiceModal(true)}
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border transition-all cursor-pointer flex items-center gap-1 ${
                      passvoiceStatus.enabled && passvoiceStatus.enrolled
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                        : 'bg-amber-500/20 text-amber-300 border-amber-500/40 hover:bg-amber-500/30'
                    }`}
                    title="Configurer la double authentification vocale PassVoice"
                  >
                    <Mic className="w-3 h-3" />
                    <span>
                      {passvoiceStatus.enabled && passvoiceStatus.enrolled
                        ? 'PassVoice 2FA Active'
                        : 'Activer PassVoice 2FA'}
                    </span>
                  </button>
                </div>
                <p className="text-xs text-slate-400">
                  {canteen.name} • UPGC Korhogo
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              className="sm:hidden w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-white flex items-center justify-center transition-all active:scale-95 shadow-md cursor-pointer flex-shrink-0"
              title="Quitter"
              aria-label="Quitter l'administration"
            >
              <X className="w-5 h-5 stroke-[2.5]" />
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="flex items-center space-x-1.5 p-1 bg-slate-800 rounded-2xl border border-slate-700 text-xs font-bold overflow-x-auto">
            {([
              { id: 'scanner', label: 'Scanner Tourniquet', icon: Scan, pill: 'bg-[#ea580c] rounded-xl shadow-sm', activeText: 'text-white font-black', onClick: () => { setAdminTab('scanner'); loadLedgerData(); } },
              { id: 'dishes', label: 'Plats Distribués', icon: UtensilsCrossed, pill: 'bg-[#ea580c] rounded-xl shadow-sm', activeText: 'text-white', onClick: () => setAdminTab('dishes') },
              { id: 'mystery', label: 'Jeu Saisonnier', icon: Shuffle, pill: 'bg-amber-500 rounded-xl shadow-sm', activeText: 'text-slate-950 font-black', onClick: () => setAdminTab('mystery') },
              { id: 'fraud', label: `Contrôle (${students.length})`, icon: ShieldCheck, pill: 'bg-[#ea580c] rounded-xl shadow-sm', activeText: 'text-white', onClick: () => { setAdminTab('fraud'); void loadRegistryData(true); } },
              { id: 'tickets', label: 'Billetterie & Archives', icon: Ticket, pill: 'bg-slate-700 rounded-xl shadow-sm', activeText: 'text-amber-300', onClick: () => { setAdminTab('tickets'); loadRegistryData(); loadLedgerData(); } },
              { id: 'drive', label: 'Google Drive', icon: HardDrive, pill: 'bg-[#ea580c] rounded-xl shadow-sm', activeText: 'text-white font-black', onClick: () => setAdminTab('drive') },
              { id: 'push', label: 'Notifications Push', icon: Bell, pill: 'bg-[#ea580c] rounded-xl shadow-sm', activeText: 'text-white font-black', onClick: () => { setAdminTab('push'); void loadPushStats(); } },
            ] as const).map((t) => {
              const Icon = t.icon;
              const isActive = adminTab === t.id;
              return (
                <motion.button
                  key={t.id}
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={spring.snappy}
                  onClick={t.onClick}
                  className={`relative px-3.5 py-2 rounded-xl transition-colors flex items-center space-x-1.5 flex-shrink-0 ${
                    isActive ? t.activeText : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {isActive && <TabPill layoutId="admin-tab-pill" className={t.pill} />}
                  <Icon className="w-4 h-4 relative z-10" />
                  <span className="relative z-10">{t.label}</span>
                </motion.button>
              );
            })}
          </div>
        </div>
      </header>

      <PullToRefresh onRefresh={handleAdminPullRefresh}>
      {/* Global Notification Banner */}
      <AnimatePresence>
      {actionSuccessNotice && (
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -12 }}
          transition={spring.snappy}
          className="bg-emerald-600 text-white py-2.5 px-4 text-center text-xs font-bold flex items-center justify-center space-x-2 shadow-sm"
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{actionSuccessNotice}</span>
        </motion.div>
      )}
      </AnimatePresence>

      {/* Admin Session Verification Prompt */}
      {(!fbAuthUser?.emailVerified && !getAdminToken()) && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-3">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-[#d94e0c] flex-shrink-0 mt-0.5 sm:mt-0" />
              <span>
                <strong>Session Administrateur requise :</strong> connectez votre compte Google Administrateur (ou utilisez l&apos;accès CROU) pour gérer le menu, le registre étudiant et la base sécurisée.
              </span>
            </div>
            <button
              type="button"
              disabled={isConnectingAdminGoogle}
              onClick={handleConnectAdminGoogle}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-all flex-shrink-0 cursor-pointer disabled:opacity-50"
            >
              {isConnectingAdminGoogle ? 'Connexion...' : 'Connecter Google Admin'}
            </button>
          </div>
        </div>
      )}

      {/* Cloudflare SQLite Storage & Migration Panel */}
      {(storageStatus || (firestoreQuotaExceeded && !quotaBannerDismissed) || migrationBannerInfo) && (
        <div className="bg-slate-50 border-b border-slate-200 px-4 py-3">
          <div className="max-w-6xl mx-auto space-y-2.5">
            {storageStatus && (
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl px-4 py-3 shadow-2xs">
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center flex-shrink-0">
                    <Database className="w-4 h-4" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black text-slate-900">
                        Base de données sécurisée active
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        5 Go · 5M lectures/jour · Sans carte bancaire
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 font-semibold">
                        Étudiants : <strong className="text-slate-900">{storageStatus.counts?.students ?? 0}</strong>
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 font-semibold">
                        Tickets : <strong className="text-slate-900">{storageStatus.counts?.tickets ?? 0}</strong>
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 font-semibold">
                        Plats : <strong className="text-slate-900">{storageStatus.counts?.crou_dishes ?? 0}</strong>
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 font-semibold">
                        Push : <strong className="text-slate-900">{storageStatus.counts?.fcm_tokens ?? 0}</strong>
                      </span>
                      {storageStatus.pendingCollections && storageStatus.pendingCollections.length > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                          En attente d'import des archives : {storageStatus.pendingCollections.length} collection(s)
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isLoadingStorage}
                    onClick={() => void loadStorageStatus()}
                    className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStorage ? 'animate-spin' : ''}`} />
                    <span>Vérifier</span>
                  </button>
                  <button
                    type="button"
                    disabled={isMigratingFirestore}
                    onClick={() => void handleMigrateFromFirestore()}
                    className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <UploadCloud className={`w-3.5 h-3.5 ${isMigratingFirestore ? 'animate-pulse' : ''}`} />
                    <span>
                      {isMigratingFirestore
                        ? 'Importation des archives...'
                        : 'Importer mes anciennes archives'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {migrationBannerInfo && (
              <div
                className={`rounded-2xl border px-4 py-2.5 text-xs flex items-start justify-between gap-3 ${
                  migrationBannerInfo.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : migrationBannerInfo.type === 'warning'
                    ? 'bg-amber-50 border-amber-200 text-amber-950'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <div className="flex items-start gap-2">
                  {migrationBannerInfo.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[#d94e0c] flex-shrink-0 mt-0.5" />
                  )}
                  <span>{migrationBannerInfo.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setMigrationBannerInfo(null)}
                  className="p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                  aria-label="Fermer le message"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {(firestoreQuotaExceeded || (storageStatus?.pendingCollections?.length || 0) > 0) && !quotaBannerDismissed && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-2.5 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-amber-950">
                  <AlertTriangle className="w-4 h-4 text-[#d94e0c] flex-shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p>
                      <strong>Aucune donnée perdue :</strong> vos nouvelles inscriptions, ventes, tickets, plats et notifications fonctionnent désormais à 100 % sur notre <strong>serveur sécurisé</strong> (sans quota bloquant ni carte bancaire).
                    </p>
                    <p className="text-[11px] text-amber-800">
                      Si d&apos;anciennes archives attendent encore l&apos;importation en raison d’une limite temporaire, elles se transféreront automatiquement dès la réinitialisation Google (~08h00 Côte d&apos;Ivoire) ou en cliquant sur « Importer mes anciennes archives ».
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setQuotaBannerDismissed(true)}
                  className="p-1 text-[#d94e0c] hover:text-amber-900 rounded-lg cursor-pointer flex-shrink-0"
                  aria-label="Fermer l'information"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-6 space-y-6">
      <SwapPresence contentKey={adminTab}>
        {adminTab === 'scanner' && (
          <div className="space-y-6">
            
            {/* 4 Stat Cards Exactly Matching Screenshot IMG_1077 */}
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                  <h2 className="text-base font-black text-slate-900 font-cabinet">
                    Tableau de Bord des Ventes & Tourniquet
                  </h2>
                  <p className="text-xs text-slate-500">
                    Chiffres du jour • {dailyLedger.formattedDate}
                  </p>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => void loadLedgerData(true)}
                    className="p-2 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl text-slate-600 transition-colors shadow-xs cursor-pointer"
                    title="Actualiser les compteurs"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={openArchives}
                    className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center space-x-1.5 shadow-xs"
                  >
                    <History className="w-4 h-4 text-amber-400" />
                    <span>Archives Quotidiennes</span>
                  </button>

                  <div
                    className="px-3 py-2 bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold rounded-xl flex items-center space-x-1.5 shadow-xs"
                    title="Sécurité CROU : Registre inaltérable et infalsifiable par le personnel de caisse"
                  >
                    <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span>Registre Inaltérable (Anti-Fraude)</span>
                  </div>
                </div>
              </div>

              {/* 4 CARDS */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                
                {/* Card 1 */}
                <div className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-xs flex flex-col justify-between">
                  <span className="text-[11px] uppercase tracking-wider font-extrabold text-slate-400">
                    TOTAL TICKETS VENDUS
                  </span>
                  <div className="my-2">
                    <AnimatedNumber value={effectiveLedger.totalTicketsSold} className="text-3xl sm:text-4xl font-black font-cabinet text-slate-900 tabular-nums" />
                  </div>
                  <span className="text-[11px] font-bold text-[#d94e0c]">
                    Tarif subventionné 200 FCFA
                  </span>
                </div>

                {/* Card 2 */}
                <div className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-xs flex flex-col justify-between">
                  <span className="text-[11px] uppercase tracking-wider font-extrabold text-slate-400">
                    REPAS SERVIS (VALIDÉS)
                  </span>
                  <div className="my-2">
                    <AnimatedNumber value={effectiveLedger.mealsValidated} className="text-3xl sm:text-4xl font-black font-cabinet text-emerald-700 tabular-nums" />
                  </div>
                  <span className="text-[11px] font-semibold text-slate-400">
                    Passages au self
                  </span>
                </div>

                {/* Card 3 */}
                <div className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-xs flex flex-col justify-between">
                  <span className="text-[11px] uppercase tracking-wider font-extrabold text-slate-400">
                    TICKETS EN CIRCULATION
                  </span>
                  <div className="my-2">
                    <AnimatedNumber value={effectiveLedger.ticketsInCirculation} className="text-3xl sm:text-4xl font-black font-cabinet text-[#d94e0c] tabular-nums" />
                  </div>
                  <span className="text-[11px] font-semibold text-slate-400">
                    Disponibles
                  </span>
                </div>

                {/* Card 4 */}
                <div className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-xs flex flex-col justify-between">
                  <span className="text-[11px] uppercase tracking-wider font-extrabold text-slate-400">
                    RECETTES ENCAISSÉES
                  </span>
                  <div className="my-2 flex items-baseline space-x-1">
                    <AnimatedNumber value={effectiveLedger.revenueCollected} format={(n) => Math.round(n).toLocaleString('fr-FR')} className="text-3xl sm:text-4xl font-black font-cabinet text-slate-900 tabular-nums" />
                    <span className="text-xs font-black text-slate-500">FCFA</span>
                  </div>
                  <span className="text-[11px] font-bold text-emerald-700">
                    Compte Régie CROU-K
                  </span>
                </div>

              </div>

              {effectiveLedger.totalTicketsSold > 0 && (
                <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200/90 shadow-xs space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                    <span>Progression du service du jour</span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {Math.min(100, Math.round((effectiveLedger.mealsValidated / effectiveLedger.totalTicketsSold) * 100))}% scannés ({effectiveLedger.mealsValidated} / {effectiveLedger.totalTicketsSold})
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#d94e0c] transition-all duration-500"
                      style={{ width: `${Math.min(100, Math.round((effectiveLedger.mealsValidated / effectiveLedger.totalTicketsSold) * 100))}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* WAVE-STYLE REAL-TIME QR SCANNER COMPONENT */}
            <TurnstileWaveScanner
              onTicketValidated={() => {
                loadLedgerData();
                loadRegistryData();
              }}
              onRefreshStats={loadLedgerData}
            />

            {/* Manual Code Guichet Fallback Box */}
            <div className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-xs space-y-3">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-700">
                  <Search className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="font-extrabold text-xs text-slate-900 uppercase tracking-wide">
                    Saisie Manuelle (Code Guichet)
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Si le téléphone de l'étudiant a l'écran fissuré ou batterie faible, entrez le code ticket ou matricule.
                  </p>
                </div>
              </div>

              <form onSubmit={handleRunManualTurnstileCheck} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={scanTicketNumber}
                  onChange={(e) => setScanTicketNumber(e.target.value)}
                  placeholder="Ex: CROUK-2026-016278"
                  className="flex-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-amber-500"
                  required
                />
                <input
                  type="text"
                  value={scanMatricule}
                  onChange={(e) => setScanMatricule(e.target.value.toUpperCase())}
                  placeholder="Matricule (optionnel)"
                  className="w-full sm:w-44 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
                <button
                  type="submit"
                  disabled={isVerifyingManual}
                  className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs uppercase tracking-wider rounded-xl transition-all disabled:opacity-50 cursor-pointer"
                >
                  {isVerifyingManual ? 'Vérification...' : 'Valider Ticket'}
                </button>
              </form>

              {manualScanResult && (
                <div className={`p-3.5 rounded-2xl border text-xs flex items-start space-x-3 ${
                  manualScanResult.status === 'valid'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-red-50 border-red-300 text-red-900'
                }`}>
                  {manualScanResult.studentCoordinates?.photoURL ? (
                    <UserAvatar
                      src={manualScanResult.studentCoordinates.photoURL}
                      name={manualScanResult.studentCoordinates.displayName}
                      size="md"
                      className="mt-0.5 ring-2 ring-white shadow-sm"
                    />
                  ) : manualScanResult.status === 'valid' ? (
                    <CheckCircle className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                  ) : (
                    <AlertOctagon className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-1 min-w-0">
                    <span className="font-extrabold block">{manualScanResult.message}</span>
                    {manualScanResult.ticket && (
                      <span className="text-[11px] text-slate-700 font-mono block">
                        {manualScanResult.ticket.ticketNumber} • {manualScanResult.ticket.dishName} • {manualScanResult.ticket.studentName}
                      </span>
                    )}
                    {manualScanResult.studentCoordinates && (
                      <span className="text-[11px] text-slate-600 block">
                        Coordonnées : {manualScanResult.studentCoordinates.displayName} ({manualScanResult.studentCoordinates.matricule})
                        {manualScanResult.studentCoordinates.phone ? ` • Tél: ${manualScanResult.studentCoordinates.phone}` : ''}
                        {manualScanResult.studentCoordinates.email && !manualScanResult.studentCoordinates.email.endsWith('@upgc.ci') ? ` • ${manualScanResult.studentCoordinates.email}` : ''}
                        {manualScanResult.studentCoordinates.campus ? ` • ${manualScanResult.studentCoordinates.campus}` : ''}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Zero Data Loss Guarantee Card */}
            <div className="bg-slate-900 text-white p-5 rounded-3xl border border-slate-800 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center space-x-2 text-amber-400 font-bold text-xs uppercase tracking-wide">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Garantie de Conservation Intégrale des Données</span>
                </div>
                <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
                  À minuit, le système bascule automatiquement sur un nouveau jour à 0 ticket, tandis que l'ensemble des ventes et tickets de la veille est archivé définitivement dans la base sécurisée et localement. Aucune donnée d'étudiant n'est jamais effacée.
                </p>
              </div>

              <button
                type="button"
                onClick={openArchives}
                className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-colors flex items-center space-x-2 flex-shrink-0"
              >
                <Archive className="w-4 h-4 text-amber-400" />
                <span>Voir Historique Complet</span>
              </button>
            </div>

          </div>
        )}

        {/* TAB 2: PLATS DU MENU CROU */}
        {adminTab === 'dishes' && (
          <div className="space-y-6">
            
            {/* Live Stats */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs">
                <span className="text-xs text-slate-500 font-semibold block">Plats Distribués</span>
                <span className="text-2xl font-black font-cabinet text-slate-900">{canteenDishes.length}</span>
                <span className="text-[11px] text-emerald-600 font-bold block mt-0.5">
                  {canteenDishes.filter(d => d.isAvailable).length} en service actif
                </span>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs">
                <span className="text-xs text-slate-500 font-semibold block">Tarif Subventionné</span>
                <span className="text-2xl font-black font-cabinet text-orange-600">200 FCFA</span>
                <span className="text-[11px] text-slate-400 block mt-0.5">Subvention CROUK 90%</span>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs">
                <span className="text-xs text-slate-500 font-semibold block">File au Tourniquet</span>
                <span className="text-lg font-black text-slate-900 capitalize">
                  {canteen.crowdLevel === 'faible' ? 'Fluide' : canteen.crowdLevel === 'moyen' ? 'Moyenne' : 'Forte'}
                </span>
                <span className="text-[11px] text-slate-400 block mt-0.5">~{canteen.waitingTimeMinutes} min d'attente</span>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs">
                <span className="text-xs text-slate-500 font-semibold block">Étudiants Inscrits</span>
                <span className="text-2xl font-black font-cabinet text-slate-900">{students.length}</span>
                <span className="text-[11px] text-slate-500 font-bold block mt-0.5">Comptes étudiants</span>
              </div>
            </div>

            {/* Live Crowd Adjuster */}
            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-extrabold text-sm text-slate-900">Affluence (Radar CROU)</h3>
                <p className="text-xs text-slate-500">Mettez à jour le temps d'attente visible par les étudiants.</p>
              </div>
              <div className="flex items-center space-x-2">
                {(['faible', 'moyen', 'eleve'] as const).map(lvl => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => handleCrowdChange(lvl)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                      canteen.crowdLevel === lvl
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-full ${lvl === 'faible' ? 'bg-emerald-500' : lvl === 'moyen' ? 'bg-amber-500' : 'bg-red-500'}`} />
                      <span>{lvl === 'faible' ? 'Fluide (~5 min)' : lvl === 'moyen' ? 'Moyenne (~15 min)' : 'Forte (~30 min)'}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Create Dish Form & Current Dish List */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              
              {/* Form */}
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-black text-base text-slate-900 font-cabinet">Ajouter un Plat Distribué</h3>
                    <p className="text-xs text-slate-500">Configurez le menu servi au restaurant universitaire.</p>
                  </div>
                  <span className="px-2.5 py-1 bg-orange-100 text-orange-800 text-[10px] font-black rounded-lg">
                    Tarif 200 FCFA
                  </span>
                </div>

                <form onSubmit={handleCreateDish} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Nom du Plat *</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ex: Riz Sauce Graine au Poisson & Banane Alloco"
                      className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500 font-semibold"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Description du repas</label>
                    <textarea
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Ingrédients, garniture..."
                      rows={2}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Service</label>
                      <select
                        value={mealType}
                        onChange={(e) => setMealType(e.target.value as any)}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-semibold"
                      >
                        <option value="dejeuner">☀️ Déjeuner (Midi)</option>
                        <option value="diner">🌙 Dîner (Soir)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Catégorie</label>
                      <select
                        value={category}
                        onChange={(e) => setCategory(e.target.value as any)}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-semibold"
                      >
                        <option value="plat_principal">Plat Principal Chaud</option>
                        <option value="entree">Entrée & Alloco</option>
                        <option value="dessert">Dessert & Dêguê</option>
                        <option value="boisson">Jus de bissap & Boisson</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Photo du plat (Facultatif - à la décision de l'administration)
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="url"
                        value={imageUrl}
                        onChange={(e) => setImageUrl(e.target.value)}
                        placeholder="Lien URL de la photo (optionnel)"
                        className="flex-1 px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900"
                      />
                      <label className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 cursor-pointer border border-slate-200 transition-colors">
                        <Camera className="w-3.5 h-3.5" />
                        <span>{isUploadingPhoto ? 'Traitement...' : 'Importer photo'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              setIsUploadingPhoto(true);
                              try {
                                const compressed = await compressImage(file, 600, 600, 0.72);
                                setImageUrl(compressed);
                              } catch (err) {
                                console.error('Image compression error:', err);
                              } finally {
                                setIsUploadingPhoto(false);
                              }
                            }
                          }}
                        />
                      </label>
                    </div>
                    {imageUrl && (
                      <div className="mt-2 flex items-center space-x-2">
                        <img src={imageUrl} alt="Aperçu" className="w-10 h-10 object-cover rounded-lg border border-slate-200" />
                        <span className="text-[11px] text-emerald-600 font-bold">Photo prête et optimisée</span>
                        <button
                          type="button"
                          onClick={() => setImageUrl('')}
                          className="text-[10px] text-red-500 hover:underline cursor-pointer"
                        >
                          Retirer
                        </button>
                      </div>
                    )}
                    <p className="text-[10px] text-slate-400 mt-1">
                      Les photos sont automatiquement optimisées pour s'afficher rapidement sur le téléphone des étudiants.
                    </p>
                  </div>

                  <button
                    type="submit"
                    disabled={isPublishing || isUploadingPhoto}
                    className="w-full py-3 bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-extrabold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md flex items-center justify-center space-x-2 active:scale-95 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{isPublishing ? 'Publication en cours...' : 'Publier au Menu des Étudiants'}</span>
                  </button>
                </form>
              </div>

              {/* Dishes List */}
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-black text-base text-slate-900 font-cabinet">
                    Plats Actuels ({canteenDishes.length})
                  </h3>
                  <div className="flex items-center space-x-2">
                    {canteenDishes.length > 0 && onDeleteAllDishes && (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmModal({
                            isOpen: true,
                            title: 'Supprimer tous les plats du menu ?',
                            subtitle: 'Gestion du Menu CROU',
                            variant: 'red',
                            description: 'Cette action retirera tous les plats publiés aujourd’hui sur l’ensemble des téléphones étudiants. Continuer ?',
                            confirmText: 'Tout supprimer',
                            onConfirm: () => {
                              setConfirmModal(null);
                              onDeleteAllDishes();
                            }
                          });
                        }}
                        className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-lg text-xs font-bold transition-colors flex items-center space-x-1 cursor-pointer"
                        title="Supprimer tous les plats du menu"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Tout Supprimer</span>
                      </button>
                    )}
                    <span className="text-xs text-slate-400">Modifications instantanées</span>
                  </div>
                </div>

                <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                  {canteenDishes.map((d) => (
                    <div
                      key={d.id}
                      className="p-3 bg-slate-50 border border-slate-200 rounded-2xl flex items-center justify-between gap-3 hover:bg-slate-100/70 transition-colors"
                    >
                      <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-200 flex-shrink-0">
                        <ImageWithLoader
                          src={d.imageUrl}
                          alt={d.name}
                          className="w-full h-full"
                          imgClassName="object-cover"
                          showSpiralText={false}
                        />
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center space-x-2">
                          <span className="font-bold text-xs text-slate-900 truncate">
                            {d.name}
                          </span>
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                            d.mealType === 'dejeuner' ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-800'
                          }`}>
                            {d.mealType === 'dejeuner' ? 'Midi' : 'Soir'}
                          </span>
                        </div>
                        <span className="text-[11px] font-bold text-orange-600">
                          {d.price} FCFA
                        </span>
                      </div>

                      <div className="flex items-center space-x-2 flex-shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleDishAvailability(d.id)}
                          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors ${
                            d.isAvailable
                              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                              : 'bg-red-100 text-red-800 hover:bg-red-200'
                          }`}
                        >
                          {d.isAvailable ? 'En stock' : 'Rupture'}
                        </button>

                        <button
                          type="button"
                          onClick={() => onDeleteDish(d.id)}
                          className="p-1.5 text-slate-400 hover:text-red-500 rounded-lg hover:bg-red-50 transition-colors"
                          title="Supprimer ce plat"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

            </div>
          </div>
        )}

        {/* TAB 3: CONTRÔLE ANTI-FRAUDE & REGISTRE DES MATRICULES */}
        {adminTab === 'fraud' && (
          <div className="space-y-6">
            
            {/* Students Matricules Table */}
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="font-black text-base text-slate-900 font-cabinet">
                      Registre des Étudiants & Matricules UPGC ({students.length})
                    </h3>
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                      <span>Comptes inscrits</span>
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Liste des comptes étudiants enregistrés.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleForceRefreshCloud}
                    disabled={isRefreshingRegistry}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold transition-colors flex items-center space-x-1.5 border border-slate-200 disabled:opacity-50"
                    title="Actualiser la liste"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-slate-600 ${isRefreshingRegistry ? 'animate-spin text-orange-600' : ''}`} />
                    <span>{isRefreshingRegistry ? 'Actualisation...' : 'Actualiser'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={promptExportStudentsToDrive}
                    className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-xl text-xs font-bold transition-colors flex items-center space-x-1.5 border border-blue-200"
                    title="Exporter le registre vers Google Drive"
                  >
                    <HardDrive className="w-3.5 h-3.5 text-blue-600" />
                    <span>Exporter Drive</span>
                  </button>

                  <div className="relative w-full sm:w-56">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={matriculeSearch}
                      onChange={(e) => {
                        setMatriculeSearch(e.target.value);
                        setStudentsPage(1);
                      }}
                      placeholder="Rechercher un matricule..."
                      className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500 font-mono"
                    />
                  </div>
                </div>
              </div>

              {(((!fbAuthUser || !fbAuthUser.emailVerified) && !getAdminToken()) || registryAuthError) && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#d94e0c] flex-shrink-0 mt-0.5" />
                    <span>
                      {registryAuthError ||
                        "Pour charger les étudiants inscrits depuis la base sécurisée, connectez votre compte Google Admin ci-contre."}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isConnectingAdminGoogle}
                    onClick={handleConnectAdminGoogle}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold flex-shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {isConnectingAdminGoogle ? 'Connexion...' : 'Connecter Google Admin'}
                  </button>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider font-bold border-y border-slate-200">
                    <tr>
                      <th className="py-3 px-4">Matricule Étudiant</th>
                      <th className="py-3 px-4">Nom, E-mail & Campus</th>
                      <th className="py-3 px-4">Solde</th>
                      <th className="py-3 px-4">Tickets Actifs</th>
                      <th className="py-3 px-4">Tickets Consommés</th>
                      <th className="py-3 px-4">Statut Anti-Fraude</th>
                      <th className="py-3 px-4 text-right">Action Responsable</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium">
                    {paginatedStudents.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-400">
                          Aucun étudiant correspondant au matricule recherché.
                        </td>
                      </tr>
                    ) : (
                      paginatedStudents.map((st) => {
                        const studentUniqueTickets = deduplicateTickets(st.savedTickets || []);
                        const validCount =
                          st.ticketCounts?.valid ??
                          studentUniqueTickets.filter(t => t.status === 'valid').length;
                        const usedCount =
                          st.ticketCounts?.used ??
                          studentUniqueTickets.filter(t => t.status === 'used').length;
                        const hasRealEmail = Boolean(st.email && !st.email.endsWith('@upgc.ci'));
                        return (
                          <tr key={st.uid || st.matricule} className="hover:bg-slate-50 transition-colors">
                            <td className="py-3 px-4 font-mono font-bold text-orange-600">
                              <div>{st.matricule || st.uid}</div>
                              {(st as any).firebaseUid && (
                                <span className="inline-block mt-0.5 text-[10px] font-sans font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.2 rounded">
                                  {(st as any).authProvider === 'firebase_google' ? 'Google' : 'E-mail'}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-3 min-w-[200px]">
                                <UserAvatar
                                  src={st.photoURL}
                                  name={st.displayName}
                                  size="md"
                                  onClick={st.photoURL ? () => setPreviewStudentPhoto(st) : undefined}
                                  title={st.photoURL ? `Agrandir la photo de ${st.displayName}` : undefined}
                                />
                                <div className="min-w-0">
                                  <div className="font-bold text-slate-900 truncate">{st.displayName}</div>
                                  {hasRealEmail && (
                                    <div className="text-[11px] text-slate-500 truncate">{st.email}</div>
                                  )}
                                  {st.phone && (
                                    <div className="text-[11px] font-mono text-slate-600">{st.phone}</div>
                                  )}
                                  {st.campus && (
                                    <div className="text-[10px] text-slate-400 truncate">{st.campus}</div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4 font-extrabold text-slate-800">
                              {st.balance} FCFA
                            </td>
                            <td className="py-3 px-4">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                {validCount} prêt{validCount > 1 ? 's' : ''}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-500">
                              {usedCount} repas
                            </td>
                            <td className="py-3 px-4">
                              {st.isBlocked ? (
                                <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-red-100 text-red-700 border border-red-300">
                                  <AlertOctagon className="w-3 h-3 text-red-600" />
                                  <span>Compte Bloqué (5 PIN)</span>
                                </span>
                              ) : (
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    <UserCheck className="w-3 h-3 text-emerald-600" />
                                    <span>Authentifié UPGC</span>
                                  </span>
                                  {st.pinHash && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                      PIN actif{(st.pinFails || 0) > 0 ? ` (${st.pinFails}/5)` : ''}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <div className="flex items-center justify-end space-x-1.5">
                                {st.isBlocked ? (
                                  <button
                                    type="button"
                                    onClick={() => handleAdminUnblockStudent(st)}
                                    className="inline-flex items-center space-x-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition-all shadow-2xs active:scale-95 cursor-pointer"
                                    title="Débloquer le compte et réinitialiser le PIN"
                                  >
                                    <Unlock className="w-3 h-3 text-white" />
                                    <span>Débloquer & Réinit. PIN</span>
                                  </button>
                                ) : st.pinHash ? (
                                  <button
                                    type="button"
                                    onClick={() => handleAdminResetPin(st)}
                                    className="inline-flex items-center space-x-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg text-[11px] font-bold transition-all shadow-2xs active:scale-95 cursor-pointer"
                                    title="Réinitialiser le code PIN de cet étudiant"
                                  >
                                    <RotateCcw className="w-3 h-3 text-slate-700" />
                                    <span>Réinit. PIN</span>
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setGrantingTicketsStudent(st);
                                    setGrantTicketsQty(3);
                                    setGrantStatus({ loading: false });
                                  }}
                                  className="inline-flex items-center space-x-1 px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 rounded-lg text-[11px] font-bold transition-all shadow-2xs active:scale-95 cursor-pointer"
                                  title="Attribuer des tickets de repas à cet étudiant"
                                >
                                  <Ticket className="w-3 h-3 text-emerald-600" />
                                  <span>+ Tickets</span>
                                </button>
                                {nfcSupported && (
                                  <button
                                    type="button"
                                    disabled={Boolean(isWritingStudentNfc)}
                                    onClick={() => void handleEncodeStudentNfcBadge(st)}
                                    className="inline-flex items-center space-x-1 px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-300 rounded-lg text-[11px] font-bold transition-all shadow-2xs active:scale-95 cursor-pointer disabled:opacity-50"
                                    title="Écrire un badge étudiant NFC sans contact"
                                  >
                                    <SmartphoneNfc className="w-3 h-3 text-sky-600" />
                                    <span>
                                      {isWritingStudentNfc === (st.matricule || st.uid || '').toUpperCase()
                                        ? 'Approcher...'
                                        : 'Badge NFC'}
                                    </span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResettingStudent(st);
                                    setNewPasswordInput('');
                                    setResetStatus({ loading: false });
                                  }}
                                  className="inline-flex items-center space-x-1 px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-[11px] font-bold transition-all shadow-2xs active:scale-95 cursor-pointer"
                                  title="Réinitialiser le mot de passe de cet étudiant"
                                >
                                  <KeyRound className="w-3 h-3 text-[#d94e0c]" />
                                  <span>Réinitialiser MDP</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleAdminDeleteStudent(st)}
                                  className="inline-flex items-center space-x-1 px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-[11px] font-bold transition-all shadow-2xs active:scale-95 cursor-pointer"
                                  title="Supprimer ce compte ou doublon e-mail"
                                >
                                  <Trash2 className="w-3 h-3 text-red-600" />
                                  <span>Supprimer</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {filteredStudents.length > STUDENTS_PER_PAGE && (
                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span className="font-medium">
                    Affichage {(safeStudentsPage - 1) * STUDENTS_PER_PAGE + 1}–{Math.min(safeStudentsPage * STUDENTS_PER_PAGE, filteredStudents.length)} sur {filteredStudents.length.toLocaleString('fr-FR')} étudiant(s)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safeStudentsPage <= 1}
                      onClick={() => setStudentsPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 font-bold text-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      Précédent
                    </button>
                    <span className="px-2.5 font-mono font-bold text-slate-800">
                      {safeStudentsPage} / {totalStudentPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeStudentsPage >= totalStudentPages}
                      onClick={() => setStudentsPage((p) => Math.min(totalStudentPages, p + 1))}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 font-bold text-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      Suivant
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Fraud Logs History */}
            {fraudLogs.length > 0 && (
              <div className="bg-white p-6 rounded-3xl border border-red-200 shadow-xs space-y-3">
                <div className="flex items-center space-x-2 text-red-600 font-bold text-sm font-cabinet">
                  <AlertOctagon className="w-4 h-4" />
                  <span>Journal des Alertes de Fraude Récents</span>
                </div>
                <div className="space-y-2">
                  {fraudLogs.map((log) => (
                    <div key={log.id} className="p-3 bg-red-50 border border-red-100 rounded-2xl flex items-start justify-between text-xs">
                      <div>
                        <span className="font-bold text-red-900 block">{log.reason}</span>
                        <span className="text-[11px] text-red-700 font-mono mt-0.5 block">
                          Matricule: {log.matricule} • Ticket No: {log.ticketNumber} • {log.timestamp}
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-red-600 text-white">
                        {log.severity}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

          </div>
        )}

        {/* TAB 4: BILLETTERIE & ARCHIVES JOURNALIÈRES */}
        {adminTab === 'tickets' && (
          <div className="space-y-6">
            
            {/* Quick Ledger Summary */}
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-black text-base text-slate-900 font-cabinet">
                  Régie & Billetterie Officielle CROU
                </h3>
                <p className="text-xs text-slate-500">
                  Total cumulé aujourd'hui : {dailyLedger.totalTicketsSold} tickets vendus • {dailyLedger.revenueCollected.toLocaleString('fr-FR')} FCFA encaissés
                </p>
              </div>

              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={openArchives}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center space-x-1.5"
                >
                  <History className="w-4 h-4 text-amber-400" />
                  <span>Historique des Journées</span>
                </button>

                <button
                  type="button"
                  onClick={() => void loadRegistryData(true)}
                  className="p-2 border border-slate-200 hover:bg-slate-50 rounded-xl text-slate-600 transition-colors cursor-pointer"
                  title="Actualiser"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Issued Tickets List */}
            {(() => {
              const uniqueIssuedTickets = deduplicateTickets(
                students.flatMap(s => deduplicateTickets(s.savedTickets || []))
              );
              return (
                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="font-extrabold text-sm text-slate-900">
                        Tickets Émis et Liés aux Matricules
                      </h4>
                      <p className="text-xs text-slate-500">
                        Traçabilité complète contre la fraude ou double utilisation.
                      </p>
                    </div>
                    <span className="px-3 py-1 bg-slate-100 rounded-full text-xs font-mono font-bold text-slate-700">
                      {uniqueIssuedTickets.length} tickets émis
                    </span>
                  </div>

                  <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                    {uniqueIssuedTickets.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-400">
                        Aucun ticket encore émis pour le moment.
                      </div>
                    ) : (
                      uniqueIssuedTickets.slice(0, 150).map((t) => (
                        <div
                          key={`${t.studentMatricule || 'stu'}_${t.ticketNumber || t.id}`}
                          className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="flex items-center space-x-3">
                            <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center font-mono font-bold text-xs flex-shrink-0">
                              🎟️
                            </div>
                            <div>
                              <span className="font-black text-slate-900 block">{t.dishName}</span>
                              <span className="text-[11px] text-slate-500 font-mono">
                                {t.ticketNumber} • {t.studentName} ({t.studentMatricule})
                              </span>
                            </div>
                          </div>

                          <div className="text-right">
                            <span className="font-black text-orange-600 block">{t.price} FCFA</span>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              t.status === 'valid' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                            }`}>
                              {t.status === 'valid' ? 'Valide' : 'Consommé'}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })()}

          </div>
        )}

        {/* TAB 5: GOOGLE DRIVE (SAUVEGARDES DU REGISTRE ET BILAN COMPTABLE) */}
        {adminTab === 'drive' && (
          <div className="space-y-6 animate-fadeIn">
            
            {/* Header Connection Card */}
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                <div className="flex items-center space-x-3.5">
                  <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl border border-blue-100 flex-shrink-0">
                    <HardDrive className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <h3 className="font-black text-base text-slate-900 font-cabinet">
                        Sauvegardes Google Drive Officielles CROU
                      </h3>
                      {isDriveConnected ? (
                        <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>Connecté</span>
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                          Non connecté
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Sauvegardez en un clic le registre officiel des étudiants et les bilans comptables sur votre Google Drive.
                    </p>
                  </div>
                </div>

                <div>
                  {isDriveConnected ? (
                    <div className="flex items-center space-x-2">
                      <span className="text-xs font-mono font-bold text-slate-700 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200 truncate max-w-[200px]">
                        {driveUser?.email || 'Google Drive Actif'}
                      </span>
                      <button
                        type="button"
                        onClick={handleDisconnectDrive}
                        className="px-3 py-1.5 text-xs text-red-600 hover:text-red-700 hover:bg-red-50 rounded-xl transition-colors font-bold"
                      >
                        Déconnecter
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handleConnectDrive}
                      className="inline-flex items-center space-x-2.5 px-4 py-2 bg-white border border-slate-300 rounded-xl shadow-xs hover:bg-slate-50 transition-colors text-slate-800 font-bold text-xs"
                    >
                      <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 48 48">
                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                      </svg>
                      <span>Connecter Google Drive</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Success Export Notification */}
              {driveExportSuccess && (
                <div className="mt-4 p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-fadeIn">
                  <div className="flex items-center space-x-2.5 text-xs text-emerald-900">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                    <div>
                      <span className="font-bold block">Fichier enregistré sur Google Drive :</span>
                      <span className="font-mono text-emerald-800">{driveExportSuccess.name}</span>
                    </div>
                  </div>
                  {driveExportSuccess.webViewLink && (
                    <a
                      href={driveExportSuccess.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors flex-shrink-0"
                    >
                      <span>Ouvrir sur Drive</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* GOOGLE SHEETS COMPTABILITÉ OFFICIELLE CROU (LIVE) */}
            <div className="bg-white p-6 rounded-3xl border border-emerald-200 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="flex items-center space-x-3">
                  <div className="p-2.5 bg-emerald-50 text-emerald-700 rounded-2xl border border-emerald-200 flex-shrink-0">
                    <FileSpreadsheet className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-black text-base text-slate-900 font-cabinet">
                        Google Sheets Comptabilité CROU
                      </h4>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                        Classeur Live
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Met à jour automatiquement le classeur officiel à 3 onglets (Bilan Journalier, Passages Tourniquet, Registre Étudiants) sans doublons.
                    </p>
                  </div>
                </div>

                {crouSheetMeta?.spreadsheetUrl && (
                  <a
                    href={crouSheetMeta.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors flex-shrink-0"
                  >
                    <span>Ouvrir le Google Sheet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>

              {(sheetSyncSuccess || crouSheetMeta) && (
                <div className="p-3.5 bg-emerald-50/80 border border-emerald-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-emerald-950">
                  <div className="space-y-0.5 min-w-0">
                    <span className="font-bold block truncate">
                      Classeur lié : {(sheetSyncSuccess || crouSheetMeta)?.title}
                    </span>
                    <span className="text-[11px] text-emerald-800 block">
                      Dernière synchronisation :{' '}
                      {(sheetSyncSuccess || crouSheetMeta)?.lastSyncedAt
                        ? new Date((sheetSyncSuccess || crouSheetMeta)!.lastSyncedAt!).toLocaleString('fr-FR')
                        : 'Prêt'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      clearSavedCrouSpreadsheetMeta();
                      setCrouSheetMeta(null);
                      setSheetSyncSuccess(null);
                      setActionSuccessNotice('Lien du classeur Google Sheets réinitialisé.');
                      setTimeout(() => setActionSuccessNotice(null), 3000);
                    }}
                    className="text-[11px] font-bold text-slate-500 hover:text-red-600 underline self-start sm:self-center cursor-pointer flex-shrink-0"
                  >
                    Dissocier ce classeur
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={promptSyncLedgerToGoogleSheet}
                  disabled={isSyncingSheets || isExportingDrive}
                  className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-2xl transition-all shadow-xs flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${isSyncingSheets ? 'animate-spin' : ''}`} />
                  <span>
                    {isSyncingSheets
                      ? 'Synchronisation en cours...'
                      : `Synchroniser le bilan du jour (${effectiveLedger.mealsValidated} repas)`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={promptSyncStudentsToGoogleSheet}
                  disabled={isSyncingSheets || isExportingDrive}
                  className="w-full py-3 px-4 bg-slate-900 hover:bg-slate-800 text-emerald-300 text-xs font-bold rounded-2xl transition-all shadow-xs flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
                >
                  <Users className="w-4 h-4" />
                  <span>
                    {isSyncingSheets
                      ? 'Synchronisation en cours...'
                      : `Synchroniser le Registre (${students.length.toLocaleString('fr-FR')} étudiants)`}
                  </span>
                </button>
              </div>
            </div>

            {/* 2 Main Export Actions */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              {/* Action 1: Export Student Registry */}
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4 hover:border-blue-200 transition-colors">
                <div className="flex items-center space-x-3">
                  <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl">
                    <FileSpreadsheet className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-black text-sm text-slate-900 font-cabinet">
                      Registre des Étudiants UPGC (.csv)
                    </h4>
                    <span className="text-[11px] text-slate-500">
                      {students.length} étudiants inscrits
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-600 leading-relaxed">
                  Exporte un tableau prêt pour Google Sheets ou Excel contenant les matricules, noms complets, emails, soldes et nombre de repas achetés.
                </p>

                <div className="pt-2 space-y-2">
                  <button
                    type="button"
                    onClick={promptExportStudentsToDrive}
                    disabled={isExportingDrive}
                    className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
                  >
                    <UploadCloud className="w-4 h-4" />
                    <span>{isExportingDrive ? 'Exportation en cours...' : 'Sauvegarder le Registre sur Drive'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadStudentsCsvDirect}
                    className="w-full py-2 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all flex items-center justify-center space-x-2 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <span>Télécharger directement le CSV</span>
                  </button>
                </div>
              </div>

              {/* Action 2: Export Daily Financial Ledger */}
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4 hover:border-amber-200 transition-colors">
                <div className="flex items-center space-x-3">
                  <div className="p-2.5 bg-amber-50 text-[#d94e0c] rounded-xl">
                    <Calendar className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-black text-sm text-slate-900 font-cabinet">
                      Bilan Comptable Journalier (.csv)
                    </h4>
                    <span className="text-[11px] text-slate-500">
                      Session du {dailyLedger.formattedDate}
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-600 leading-relaxed">
                  Exporte le rapport financier du jour : {dailyLedger.revenueCollected.toLocaleString('fr-FR')} FCFA de recettes, {dailyLedger.mealsValidated} repas servis au tourniquet et liste détaillée des passages.
                </p>

                <div className="pt-2 space-y-2">
                  <button
                    type="button"
                    onClick={promptExportLedgerToDrive}
                    disabled={isExportingDrive}
                    className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-amber-400 text-xs font-bold rounded-xl transition-all shadow-xs flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
                  >
                    <UploadCloud className="w-4 h-4" />
                    <span>{isExportingDrive ? 'Exportation en cours...' : 'Sauvegarder le Bilan sur Drive'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadLedgerCsvDirect}
                    className="w-full py-2 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all flex items-center justify-center space-x-2 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <span>Télécharger directement le CSV</span>
                  </button>
                </div>
              </div>

            </div>

            {/* List of files on Google Drive */}
            {driveFiles.length > 0 && (
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-xs text-slate-900 uppercase tracking-wider">
                    Sauvegardes CROU existantes sur Google Drive ({driveFiles.length})
                  </h4>
                  <button
                    type="button"
                    onClick={() => listAppFilesFromDrive().then(setDriveFiles)}
                    className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
                    title="Actualiser la liste"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="divide-y divide-slate-100 text-xs">
                  {driveFiles.map((file) => (
                    <div key={file.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center space-x-2.5 min-w-0">
                        <FileSpreadsheet className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                        <div className="truncate">
                          <span className="font-bold text-slate-800 block truncate">{file.name}</span>
                          {file.createdTime && (
                            <span className="text-[10px] text-slate-400">
                              Créé le {new Date(file.createdTime).toLocaleString('fr-FR')}
                            </span>
                          )}
                        </div>
                      </div>
                      {file.webViewLink && (
                        <a
                          href={file.webViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1 text-[11px] font-bold text-blue-600 hover:bg-blue-50 rounded-lg transition-colors inline-flex items-center space-x-1 flex-shrink-0"
                        >
                          <span>Voir</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

          </div>
        )}

        {/* TAB 6: NOTIFICATIONS PUSH (FCM HTTP V1) */}
        {adminTab === 'push' && (
          <div className="space-y-6 animate-fadeIn">
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                <div className="flex items-center space-x-3.5">
                  <div className="p-3 bg-orange-50 text-orange-600 rounded-2xl border border-orange-100 flex-shrink-0">
                    <Bell className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-black text-base text-slate-900 font-cabinet">
                      Studio Notifications Push · FCM V1
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Envoie des alertes directement sur le téléphone des étudiants, même quand l&apos;application est fermée.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void loadPushStats(true)}
                  disabled={isLoadingPushStats}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingPushStats ? 'animate-spin' : ''}`} />
                  <span>Actualiser</span>
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase">Appareils abonnés</span>
                  <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                    {pushStats && typeof pushStats.activeDevices === 'number' ? pushStats.activeDevices : '—'}
                  </p>
                </div>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase">iPhone PWA</span>
                  <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                    {pushStats && typeof pushStats.iosCount === 'number' ? pushStats.iosCount : '—'}
                  </p>
                </div>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase">Android</span>
                  <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                    {pushStats && typeof pushStats.androidCount === 'number' ? pushStats.androidCount : '—'}
                  </p>
                </div>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-500 uppercase">Rappel auto 10h30</span>
                  <button
                    type="button"
                    onClick={() => void handleToggleAutoDailyPush()}
                    disabled={!pushStats}
                    className={`mt-1.5 px-3 py-1 rounded-full text-xs font-black cursor-pointer disabled:opacity-50 ${
                      pushStats?.autoDailyEnabled
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {pushStats?.autoDailyEnabled ? 'Actif (Lun–Sam)' : 'En pause'}
                  </button>
                </div>
              </div>

              {pushStats?.warning && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900 flex items-start space-x-2">
                  <AlertTriangle className="w-4 h-4 text-[#d94e0c] flex-shrink-0 mt-0.5" />
                  <span>{pushStats.warning}</span>
                </div>
              )}

              {pushError && (
                <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start space-x-2">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <span>{pushError}</span>
                </div>
              )}

              {broadcastResult && (
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                  <span>
                    Campagne envoyée : {broadcastResult.sentCount} reçue(s) sur {broadcastResult.totalDevices} appareil(s).
                  </span>
                </div>
              )}

              <div className="space-y-2.5">
                <div className="flex items-center space-x-1.5 text-xs font-black text-slate-700 uppercase tracking-wider">
                  <Bell className="w-3.5 h-3.5 text-[#ea580c]" />
                  <span>Modèles « Ton Bading » prêts à envoyer</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(pushStats?.templates || [
                    {
                      id: 'bading-midi-boss',
                      label: 'Coup de chaud Midi',
                      title: 'Yako le rang, viens prendre ton ticket ! 🔥',
                      body: 'La marmite du CROU chauffe déjà ! Commande ton ticket à 200 F sur Programas en 2 clics et passe au tourniquet comme un boss 😎🍛',
                      url: '/',
                    },
                    {
                      id: 'bading-ventre',
                      label: 'Rappel gourmand',
                      title: "Ton ventre t'appelle déjà non ? 😋",
                      body: 'Ne viens pas négocier devant le guichet hein ! Prends ton ticket sur Programas maintenant et sors ton QR code tranquille 🚀',
                      url: '/',
                    },
                    {
                      id: 'bading-zero-monnaie',
                      label: 'Zéro galère monnaie',
                      title: 'Laisse la monnaie derrière nous ! 💳',
                      body: '200 F net, zéro souci de jeton ! Wave ou Mobile Money sur Programas et tu manges calé au Resto U 🍽️✨',
                      url: '/',
                    },
                    {
                      id: 'bading-radar-calme',
                      label: 'Radar + Ticket',
                      title: 'Check le Radar et gère ton ticket ! 📍',
                      body: "Regarde la file d’attente au Resto U sur Programas, commande ton ticket depuis la classe et fonce manger sans stress 🏃‍♂️💨",
                      url: '/#radar',
                    },
                  ] as BadingTemplate[]).map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        setPushTitle(tpl.title);
                        setPushBody(tpl.body);
                        setPushTargetUrl(tpl.url);
                      }}
                      className="p-3.5 rounded-2xl border border-slate-200 hover:border-orange-400 bg-slate-50/70 hover:bg-orange-50/50 text-left transition-colors cursor-pointer"
                    >
                      <span className="text-[11px] font-black uppercase text-orange-600 block">
                        {tpl.label}
                      </span>
                      <span className="text-xs font-extrabold text-slate-900 block mt-0.5">
                        {tpl.title}
                      </span>
                      <span className="text-[11px] text-slate-600 line-clamp-2 mt-0.5 block">
                        {tpl.body}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={handleSendPushBroadcast} className="space-y-4 pt-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Titre de la notification
                  </label>
                  <input
                    type="text"
                    value={pushTitle}
                    onChange={(e) => setPushTitle(e.target.value)}
                    maxLength={120}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    placeholder="Ex: Yako le rang, viens prendre ton ticket ! 🔥"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Message motivant (ton bading)
                  </label>
                  <textarea
                    rows={3}
                    value={pushBody}
                    onChange={(e) => setPushBody(e.target.value)}
                    maxLength={320}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    placeholder="Écris ton message pour motiver les étudiants..."
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-bold text-slate-600">Ouverture au clic :</span>
                    <select
                      value={pushTargetUrl}
                      onChange={(e) => setPushTargetUrl(e.target.value)}
                      className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800"
                    >
                      <option value="/">Accueil / Achat ticket</option>
                      <option value="/#radar">Radar File 65 m</option>
                      <option value="/#tickets">Mes Tickets</option>
                    </select>
                  </div>

                  <button
                    type="submit"
                    disabled={isSendingBroadcast}
                    className="px-6 py-3 rounded-2xl bg-[#ea580c] hover:bg-[#d94d07] text-white font-black text-xs sm:text-sm inline-flex items-center justify-center space-x-2 shadow-md cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    <span>
                      {isSendingBroadcast
                        ? 'Envoi en cours...'
                        : 'Envoyer la notification à tous'}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
        {adminTab === 'mystery' && (
          <AdminMysteryGamePanel
            existingDishes={dishes}
            onPublishWinningDish={async (dishName, mType) => {
              await onAddDish({
                id: `dish-season-${Date.now()}`,
                name: dishName,
                description: 'Plat plébiscité lors du tirage saisonnier CROU Korhogo.',
                category: 'plat_principal',
                price: 200,
                regularPrice: 1500,
                mealType: mType,
                imageUrl: '',
                isAvailable: true,
                canteenId: canteen?.id || 'all',
                tags: ['Saisonnier']
              });
              setActionSuccessNotice(`« ${dishName} » publié dans le Menu du jour !`);
            }}
            onSuccessNotice={(msg) => setActionSuccessNotice(msg)}
          />
        )}
      </SwapPresence>
      </main>
      </PullToRefresh>

      {/* CONFIRMATION MODAL (GOOGLE DRIVE & ACTIONS SÉCURITÉ CROU) */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl border border-slate-200 space-y-4 animate-scaleUp">
            <div className="flex items-start justify-between">
              <div className="flex items-center space-x-3">
                <div className={`p-3 rounded-2xl ${
                  confirmModal.variant === 'red'
                    ? 'bg-red-50 text-red-600'
                    : confirmModal.variant === 'emerald'
                    ? 'bg-emerald-50 text-emerald-600'
                    : confirmModal.variant === 'amber'
                    ? 'bg-amber-50 text-[#d94e0c]'
                    : 'bg-blue-50 text-blue-600'
                }`}>
                  {confirmModal.variant === 'red' ? (
                    <AlertTriangle className="w-6 h-6" />
                  ) : confirmModal.variant === 'emerald' ? (
                    <Unlock className="w-6 h-6" />
                  ) : confirmModal.variant === 'amber' ? (
                    <ShieldCheck className="w-6 h-6" />
                  ) : (
                    <HardDrive className="w-6 h-6" />
                  )}
                </div>
                <div>
                  <h3 className="font-black text-sm text-slate-900 font-cabinet">
                    {confirmModal.title}
                  </h3>
                  <span className="text-[11px] text-slate-400">
                    {confirmModal.subtitle || 'Google Drive API'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed bg-slate-50 p-3.5 rounded-2xl border border-slate-100">
              {confirmModal.description}
            </p>

            <div className="pt-2 flex items-center justify-end space-x-2">
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={confirmModal.onConfirm}
                className={`px-4 py-2 text-white text-xs font-bold rounded-xl transition-colors shadow-xs flex items-center space-x-1.5 cursor-pointer ${
                  confirmModal.variant === 'red'
                    ? 'bg-red-600 hover:bg-red-700'
                    : confirmModal.variant === 'emerald'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : confirmModal.variant === 'amber'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                <span>{confirmModal.confirmText || 'Confirmer'}</span>
              </button>
            </div>
          </div>
        </div>
      )}



      {/* ARCHIVES MODAL: HISTORICAL JOURNALS (NEVER LOST) */}
      {showArchivesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl p-6 max-w-2xl w-full shadow-2xl border border-slate-200 space-y-5 animate-scaleUp max-h-[85vh] flex flex-col">
            
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-slate-900 text-white rounded-2xl">
                  <Archive className="w-5 h-5 text-amber-400" />
                </div>
                <div>
                  <h3 className="font-black text-base text-slate-900 font-cabinet">
                    Registre des Archives Quotidiennes
                  </h3>
                  <p className="text-xs text-slate-500">
                    Historique permanent des journées passées • Sauvegarde garantie
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowArchivesModal(false)}
                className="p-2 text-slate-400 hover:text-slate-700 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-4 pr-1">
              {/* Daily Rollover Info Box */}
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-950 space-y-1">
                <span className="font-black flex items-center space-x-1.5 text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>Sauvegarde Automatique Quotidienne Active</span>
                </span>
                <p className="text-[11px] text-emerald-900/80 leading-relaxed">
                  Chaque nouveau jour, les chiffres de la veille basculent automatiquement ici sans jamais s'effacer, et le nouveau jour redémarre à zéro pour le service.
                </p>
              </div>

              {/* Archives Listing */}
              {archivesList.length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-xs border border-dashed border-slate-200 rounded-2xl">
                  Aucune archive passée pour l'instant. Les journées terminées apparaîtront ici automatiquement chaque jour.
                </div>
              ) : (
                <div className="space-y-3">
                  {archivesList.map((arch) => (
                    <div
                      key={arch.date}
                      className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3 hover:border-slate-300 transition-colors"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200/60 pb-2">
                        <div className="flex items-center space-x-2">
                          <Calendar className="w-4 h-4 text-orange-600" />
                          <span className="font-bold text-xs text-slate-900 capitalize">
                            {arch.formattedDate || arch.date}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-500">
                          Date : {arch.date} {arch.closedAt ? `• Clôturé à ${new Date(arch.closedAt).toLocaleTimeString('fr-FR')}` : ''}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <div className="p-2.5 bg-white rounded-xl border border-slate-100">
                          <span className="text-[10px] text-slate-400 block font-bold">Vendus</span>
                          <span className="font-black text-slate-900 text-sm">{arch.totalTicketsSold}</span>
                        </div>
                        <div className="p-2.5 bg-white rounded-xl border border-slate-100">
                          <span className="text-[10px] text-slate-400 block font-bold">Servis</span>
                          <span className="font-black text-emerald-600 text-sm">{arch.mealsValidated}</span>
                        </div>
                        <div className="p-2.5 bg-white rounded-xl border border-slate-100">
                          <span className="text-[10px] text-slate-400 block font-bold">Circulation</span>
                          <span className="font-black text-blue-600 text-sm">{arch.ticketsInCirculation}</span>
                        </div>
                        <div className="p-2.5 bg-white rounded-xl border border-slate-100">
                          <span className="text-[10px] text-slate-400 block font-bold">Recettes</span>
                          <span className="font-black text-slate-900 text-sm">{arch.revenueCollected.toLocaleString('fr-FR')} F</span>
                        </div>
                      </div>

                      {arch.servedTickets && arch.servedTickets.length > 0 && (
                        <div className="text-[11px] text-slate-500 pt-1">
                          <span className="font-bold text-slate-700">Détails des {arch.servedTickets.length} repas servis : </span>
                          <span>{arch.servedTickets.slice(0, 5).map(t => `${t.ticketNumber} (${t.dishName})`).join(', ')}{arch.servedTickets.length > 5 ? ` +${arch.servedTickets.length - 5} autres...` : ''}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Footer with manual close day button */}
            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                La clôture manuelle archive la journée en cours et redémarre à 0.
              </span>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={handleManualArchiveDay}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-amber-400 rounded-xl text-xs font-bold transition-colors flex items-center space-x-1.5"
                >
                  <Archive className="w-4 h-4" />
                  <span>Clôturer & Archiver Aujourd'hui</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowArchivesModal(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors"
                >
                  Fermer
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* MODAL: RÉINITIALISATION MOT DE PASSE ÉTUDIANT PAR LE RESPONSABLE PROGRAMAS */}
      {resettingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl relative border border-slate-200 text-left">
            <button
              type="button"
              onClick={() => { setResettingStudent(null); setResetStatus({ loading: false }); }}
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-700 p-1 rounded-full hover:bg-slate-100 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mb-4">
              <KeyRound className="w-6 h-6" />
            </div>

            <h3 className="text-base font-extrabold text-slate-900 mb-1 font-cabinet">
              Réinitialisation Mot de Passe Étudiant
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Guichet Responsable Programas • CROU Korhogo
            </p>

            {/* Fiche Étudiant */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs space-y-1 mb-4">
              <div className="flex items-center justify-between font-bold">
                <span className="text-slate-500">Matricule :</span>
                <span className="font-mono text-orange-600 font-extrabold">{resettingStudent.matricule || resettingStudent.uid}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Étudiant :</span>
                <span className="font-bold text-slate-900">{resettingStudent.displayName}</span>
              </div>
              <div className="flex items-center justify-between text-slate-400 text-[11px]">
                <span>Solde actuel :</span>
                <span className="font-bold text-emerald-700">{resettingStudent.balance} FCFA</span>
              </div>
            </div>

            {resetStatus.message && (
              <div className="p-3 mb-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                <span>{resetStatus.message}</span>
              </div>
            )}

            {resetStatus.error && (
              <div className="p-3 mb-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0" />
                <span>{resetStatus.error}</span>
              </div>
            )}

            <form onSubmit={handleAdminResetPasswordSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Nouveau Mot de Passe Temporaire ou Définitif *
                </label>
                <input
                  type="text"
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  placeholder="Ex: Pass2026 ou 123456"
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-300 rounded-2xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500 font-mono font-bold"
                  required
                  autoFocus
                />
                <span className="text-[11px] text-slate-400 mt-1 block">
                  Communiquez ce mot de passe à l'étudiant après vérification de sa carte d'étudiant.
                </span>
              </div>

              <div className="flex items-center space-x-2 pt-2">
                <button
                  type="submit"
                  disabled={resetStatus.loading || !newPasswordInput.trim()}
                  className="flex-1 py-3 bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md active:scale-98 disabled:opacity-50 cursor-pointer flex items-center justify-center space-x-1.5"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{resetStatus.loading ? 'Enregistrement...' : 'Valider & Définir le Mot de Passe'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setResettingStudent(null); setResetStatus({ loading: false }); }}
                  className="px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-colors cursor-pointer"
                >
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ATTRIBUTION DIRECTE DE TICKETS REPAS ÉTUDIANT */}
      {grantingTicketsStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl relative border border-slate-200 text-left">
            <button
              type="button"
              onClick={() => { setGrantingTicketsStudent(null); setGrantStatus({ loading: false }); }}
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-700 p-1 rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center mb-4">
              <Ticket className="w-6 h-6" />
            </div>

            <h3 className="text-base font-extrabold text-slate-900 mb-1 font-cabinet">
              Attribution de Tickets Repas
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Guichet Responsable Programas • CROU Korhogo
            </p>

            {/* Fiche Étudiant Bénéficiaire */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs space-y-1 mb-4">
              <div className="flex items-center justify-between font-bold">
                <span className="text-slate-500">Matricule :</span>
                <span className="font-mono text-orange-600 font-extrabold">{grantingTicketsStudent.matricule || grantingTicketsStudent.uid}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Étudiant :</span>
                <span className="font-bold text-slate-900">{grantingTicketsStudent.displayName}</span>
              </div>
              <div className="flex items-center justify-between text-slate-500 text-[11px]">
                <span>Tickets actifs actuels :</span>
                <span className="font-bold text-emerald-700">
                  {grantingTicketsStudent.ticketCounts?.valid ??
                    (grantingTicketsStudent.savedTickets || []).filter(t => t.status === 'valid').length}{' '}
                  ticket(s)
                </span>
              </div>
            </div>

            {grantStatus.message && (
              <div className="p-3 mb-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                <span>{grantStatus.message}</span>
              </div>
            )}

            {grantStatus.error && (
              <div className="p-3 mb-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0" />
                <span>{grantStatus.error}</span>
              </div>
            )}

            <form onSubmit={handleConfirmGrantTickets} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Nombre de tickets à créditer
                </label>
                <div className="grid grid-cols-3 gap-2 mb-3">
                  {[1, 3, 5].map((qty) => (
                    <button
                      key={qty}
                      type="button"
                      onClick={() => setGrantTicketsQty(qty)}
                      className={`py-2 px-3 rounded-xl text-xs font-black transition-all cursor-pointer border ${
                        grantTicketsQty === qty
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      +{qty} Ticket{qty > 1 ? 's' : ''}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={grantTicketsQty}
                  onChange={(e) => setGrantTicketsQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-300 rounded-2xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono font-bold text-center"
                  required
                />
              </div>

              <div className="flex items-center space-x-2 pt-2">
                <button
                  type="submit"
                  disabled={grantStatus.loading || grantTicketsQty <= 0}
                  className="flex-1 py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md active:scale-98 disabled:opacity-50 cursor-pointer flex items-center justify-center space-x-1.5"
                >
                  <Ticket className="w-4 h-4" />
                  <span>{grantStatus.loading ? 'Attribution en cours...' : `Attribuer ${grantTicketsQty} ticket${grantTicketsQty > 1 ? 's' : ''} maintenant`}</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setGrantingTicketsStudent(null); setGrantStatus({ loading: false }); }}
                  className="px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-colors cursor-pointer"
                >
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </div>
      )}


      {/* Biometric Passkey (Face ID / Touch ID) Security Modal */}
      {showPasskeyModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowPasskeyModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-lg rounded-3xl border border-slate-200 shadow-2xl overflow-hidden animate-scaleUp"
          >
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-orange-500 to-amber-500 flex items-center justify-center shadow-md">
                  <Fingerprint className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="font-black text-base">Sécurité Biométrique Admin (Passkeys)</h3>
                  <p className="text-[11px] text-slate-400">Face ID · Touch ID · Empreinte WebAuthn FIDO2</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPasskeyModal(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
              {/* Active cryptographic protections summary */}
              <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-center gap-2 font-bold">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  <span>Sécurité des tickets active</span>
                </div>
                <div className="p-3 rounded-2xl bg-blue-50 border border-blue-200 text-blue-900 flex items-center gap-2 font-bold">
                  <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0" />
                  <span>Protection anti-fraude active</span>
                </div>
              </div>

              {passkeyFeedback && (
                <div
                  className={`p-3 rounded-2xl border text-xs font-bold flex items-center gap-2 ${
                    passkeyFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  {passkeyFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0" />
                  )}
                  <span>{passkeyFeedback.text}</span>
                </div>
              )}

              <form onSubmit={handleEnrollPasskey} className="space-y-3 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <label className="block text-xs font-extrabold text-slate-800 uppercase tracking-wider">
                  Ajouter cet appareil (Face ID / Empreinte)
                </label>
                <input
                  type="text"
                  value={passkeyDeviceLabel}
                  onChange={(e) => setPasskeyDeviceLabel(e.target.value)}
                  placeholder="Ex: iPhone 15 · Face ID"
                  className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  required
                />
                <button
                  type="submit"
                  disabled={isEnrollingPasskey}
                  className="w-full py-3 bg-gradient-to-r from-[#ea580c] to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-md transition-all active:scale-98 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Fingerprint className="w-4 h-4" />
                  <span>
                    {isEnrollingPasskey
                      ? 'Validation biométrique en cours...'
                      : 'Enregistrer Face ID / Empreinte maintenant'}
                  </span>
                </button>
              </form>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                    Appareils autorisés ({adminPasskeys.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadAdminPasskeys()}
                    className="text-xs font-bold text-orange-600 hover:text-orange-700 flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingPasskeys ? 'animate-spin' : ''}`} />
                    <span>Actualiser</span>
                  </button>
                </div>

                {adminPasskeys.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-2xl p-4 text-center">
                    Aucune clé biométrique enregistrée pour le moment. Activez Face ID / Empreinte ci-dessus pour vous connecter sans mot de passe.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {adminPasskeys.map((pk) => (
                      <div
                        key={pk.id}
                        className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white border border-slate-200"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-extrabold text-slate-900 truncate flex items-center gap-1.5">
                            <Fingerprint className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                            <span>{pk.deviceLabel}</span>
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Ajouté le {pk.createdAt ? new Date(pk.createdAt).toLocaleDateString('fr-FR') : '—'}
                            {pk.lastUsedAt
                              ? ` · Dernier accès : ${new Date(pk.lastUsedAt).toLocaleDateString('fr-FR')}`
                              : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRevokePasskey(pk.id)}
                          className="px-3 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer flex-shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Révoquer</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <AdminPassvoiceModal
        isOpen={showPassvoiceModal}
        onClose={() => setShowPassvoiceModal(false)}
        onStatusChange={setPassvoiceStatus}
        onNotify={(msg) => {
          setActionSuccessNotice(msg);
          setTimeout(() => setActionSuccessNotice(null), 4000);
        }}
      />

      {/* Modal Aperçu Photo Étudiant (Admin) */}
      {previewStudentPhoto && (
        <div
          onClick={() => setPreviewStudentPhoto(null)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white rounded-3xl p-6 border border-slate-200 shadow-2xl text-center space-y-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-slate-400">
                Profil Étudiant
              </span>
              <button
                type="button"
                onClick={() => setPreviewStudentPhoto(null)}
                aria-label="Fermer l'aperçu"
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex justify-center">
              {previewStudentPhoto.photoURL ? (
                <img
                  src={previewStudentPhoto.photoURL}
                  alt={previewStudentPhoto.displayName}
                  referrerPolicy="no-referrer"
                  className="w-52 h-52 rounded-3xl object-cover border border-slate-200 shadow-md"
                />
              ) : (
                <UserAvatar
                  src={previewStudentPhoto.photoURL}
                  name={previewStudentPhoto.displayName}
                  size="xl"
                />
              )}
            </div>
            <div>
              <h4 className="text-lg font-extrabold text-slate-900">{previewStudentPhoto.displayName}</h4>
              <p className="text-xs font-mono font-bold text-orange-600 mt-0.5">
                {previewStudentPhoto.matricule}
              </p>
              {previewStudentPhoto.campus && (
                <p className="text-xs text-slate-500 mt-1">{previewStudentPhoto.campus}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
