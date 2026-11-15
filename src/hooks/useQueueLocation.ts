import { useCallback, useEffect, useRef, useState } from 'react';
import {
  HeartbeatResult,
  QueueRadarSnapshot,
  getSavedRadarConsent,
  hasSeenFirstLocationPrompt,
  leaveQueueRadar,
  leaveQueueRadarBeacon,
  markFirstLocationPromptSeen,
  sendQueueHeartbeat,
  setSavedRadarConsent,
} from '../services/queueRadar';

export interface UserGpsCoords {
  lat: number;
  lng: number;
  accuracy: number;
  heading: number | null;
}

export interface QueueLocationState {
  sharingActive: boolean;
  userCoords: UserGpsCoords | null;
  lastHeartbeat: HeartbeatResult | null;
  gpsError: string | null;
  gpsPermissionDenied: boolean;
  showConsentModal: boolean;
  openConsentModal: () => void;
  acceptLocationPrompt: () => void;
  declineLocationPrompt: () => void;
  stopGpsSharing: (keepConsent?: boolean) => Promise<void>;
}

const HEARTBEAT_MIN_GAP_MS = 2400;
const KEEPALIVE_INTERVAL_MS = 20000;
const STALE_FIX_THRESHOLD_MS = 30000;

export function useQueueLocation(
  canteenId: string,
  readyToPrompt: boolean,
  onSnapshot?: (snapshot: QueueRadarSnapshot) => void
): QueueLocationState {
  const [sharingActive, setSharingActive] = useState<boolean>(false);
  const [userCoords, setUserCoords] = useState<UserGpsCoords | null>(null);
  const [lastHeartbeat, setLastHeartbeat] = useState<HeartbeatResult | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsPermissionDenied, setGpsPermissionDenied] = useState<boolean>(false);
  const [showConsentModal, setShowConsentModal] = useState<boolean>(false);

  const watchIdRef = useRef<number | null>(null);
  const lastPingAtRef = useRef<number>(0);
  const lastFixAtRef = useRef<number>(0);
  const canteenIdRef = useRef<string>(canteenId);
  const userCoordsRef = useRef<UserGpsCoords | null>(null);
  const firstPromptCheckedRef = useRef<boolean>(false);
  const bootResumeCheckedRef = useRef<boolean>(false);

  useEffect(() => {
    canteenIdRef.current = canteenId;
  }, [canteenId]);

  const stopGpsSharing = useCallback(
    async (keepConsent = false) => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      setSharingActive(false);
      if (!keepConsent) {
        setSavedRadarConsent(false);
      }
      setLastHeartbeat(null);
      const updated = await leaveQueueRadar(canteenIdRef.current);
      if (updated) {
        onSnapshot?.(updated);
      }
    },
    [onSnapshot]
  );

  const dispatchHeartbeat = useCallback(
    async (coords: UserGpsCoords, force = false) => {
      const now = Date.now();
      if (!force && now - lastPingAtRef.current < HEARTBEAT_MIN_GAP_MS) return;
      lastPingAtRef.current = now;

      const res = await sendQueueHeartbeat({
        canteenId: canteenIdRef.current,
        lat: coords.lat,
        lng: coords.lng,
        accuracy: coords.accuracy,
        heading: coords.heading,
      });
      setLastHeartbeat(res);
      if (res.snapshot) {
        onSnapshot?.(res.snapshot);
      }
    },
    [onSnapshot]
  );

  const handlePositionFix = useCallback(
    async (position: GeolocationPosition) => {
      const coords: UserGpsCoords = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy ?? 50,
        heading:
          typeof position.coords.heading === 'number' && Number.isFinite(position.coords.heading)
            ? position.coords.heading
            : null,
      };

      userCoordsRef.current = coords;
      lastFixAtRef.current = Date.now();
      setUserCoords(coords);
      setGpsError(null);
      setGpsPermissionDenied(false);

      await dispatchHeartbeat(coords, false);
    },
    [dispatchHeartbeat]
  );

  const handlePositionError = useCallback(
    (err: GeolocationPositionError) => {
      if (err.code === err.PERMISSION_DENIED) {
        setGpsPermissionDenied(true);
        setGpsError(
          'Localisation bloquée par votre navigateur ou téléphone. Suivez les étapes ci-dessous pour l’autoriser.'
        );
        void stopGpsSharing(false);
      } else if (err.code === err.TIMEOUT) {
        setGpsPermissionDenied(false);
        setGpsError('Signal GPS faible. Rapprochez-vous d’une zone dégagée.');
      } else {
        setGpsPermissionDenied(false);
        setGpsError('Position momentanément indisponible.');
      }
    },
    [stopGpsSharing]
  );

  const startGpsWatch = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('La géolocalisation n’est pas disponible sur cet appareil.');
      return;
    }
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    setGpsError(null);
    setGpsPermissionDenied(false);
    setSharingActive(true);
    setSavedRadarConsent(true);

    const geoOptions: PositionOptions = {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 15000,
    };

    // Appel synchrone dans le geste utilisateur pour ouvrir la popup native du navigateur
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void handlePositionFix(pos);
      },
      handlePositionError,
      geoOptions
    );

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        void handlePositionFix(pos);
      },
      handlePositionError,
      geoOptions
    );
  }, [handlePositionFix, handlePositionError]);

  // Reprend le suivi une seule fois au démarrage si l'utilisateur avait déjà autorisé
  useEffect(() => {
    if (bootResumeCheckedRef.current) return;
    bootResumeCheckedRef.current = true;
    if (getSavedRadarConsent() && watchIdRef.current === null) {
      startGpsWatch();
    }
  }, [startGpsWatch]);

  // Nettoyage exclusivement au démontage complet du hook
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, []);

  // Keepalive toutes les 20s pour que l'étudiant immobile dans la file reste visible (TTL serveur 90s)
  useEffect(() => {
    if (!sharingActive) return;

    const tick = () => {
      const coords = userCoordsRef.current;
      if (coords) {
        void dispatchHeartbeat(coords, true);
      }
      if (
        typeof navigator !== 'undefined' &&
        navigator.geolocation &&
        Date.now() - lastFixAtRef.current >= STALE_FIX_THRESHOLD_MS
      ) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            void handlePositionFix(pos);
          },
          () => {},
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
        );
      }
    };

    const intervalId = window.setInterval(tick, KEEPALIVE_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    const onPageHide = () => {
      leaveQueueRadarBeacon(canteenIdRef.current);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [sharingActive, dispatchHeartbeat, handlePositionFix]);

  // Affiche la notification centrée une seule fois à la première entrée dans l'application
  useEffect(() => {
    if (!readyToPrompt || firstPromptCheckedRef.current) return;
    firstPromptCheckedRef.current = true;
    if (!getSavedRadarConsent() && !hasSeenFirstLocationPrompt()) {
      const timer = window.setTimeout(() => {
        setShowConsentModal(true);
      }, 450);
      return () => window.clearTimeout(timer);
    }
  }, [readyToPrompt]);

  // Quand l'utilisateur change de Resto U pendant le partage actif
  const prevCanteenRef = useRef<string>(canteenId);
  useEffect(() => {
    const prevId = prevCanteenRef.current;
    if (prevId !== canteenId) {
      prevCanteenRef.current = canteenId;
      if (sharingActive) {
        void leaveQueueRadar(prevId);
        if (userCoordsRef.current) {
          void dispatchHeartbeat(userCoordsRef.current, true);
        }
      }
    }
  }, [canteenId, sharingActive, dispatchHeartbeat]);

  const openConsentModal = useCallback(() => {
    setShowConsentModal(true);
  }, []);

  const acceptLocationPrompt = useCallback(() => {
    markFirstLocationPromptSeen();
    setShowConsentModal(false);
    startGpsWatch();
  }, [startGpsWatch]);

  const declineLocationPrompt = useCallback(() => {
    markFirstLocationPromptSeen();
    setShowConsentModal(false);
    setSavedRadarConsent(false);
  }, []);

  return {
    sharingActive,
    userCoords,
    lastHeartbeat,
    gpsError,
    gpsPermissionDenied,
    showConsentModal,
    openConsentModal,
    acceptLocationPrompt,
    declineLocationPrompt,
    stopGpsSharing,
  };
}
