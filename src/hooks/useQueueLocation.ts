import { useCallback, useEffect, useRef, useState } from 'react';
import {
  HeartbeatResult,
  QueueRadarSnapshot,
  getSavedRadarConsent,
  hasSeenFirstLocationPrompt,
  leaveQueueRadar,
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

export function useQueueLocation(
  canteenId: string,
  introDone: boolean,
  blockedByAuthModal: boolean,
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
  const canteenIdRef = useRef<string>(canteenId);
  const firstPromptCheckedRef = useRef<boolean>(false);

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

  const handlePositionFix = useCallback(
    async (position: GeolocationPosition) => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const accuracy = position.coords.accuracy ?? 50;
      const heading =
        typeof position.coords.heading === 'number' && Number.isFinite(position.coords.heading)
          ? position.coords.heading
          : null;

      setUserCoords({ lat, lng, accuracy, heading });
      setGpsError(null);
      setGpsPermissionDenied(false);

      const now = Date.now();
      if (now - lastPingAtRef.current < 2400) return;
      lastPingAtRef.current = now;

      const res = await sendQueueHeartbeat({
        canteenId: canteenIdRef.current,
        lat,
        lng,
        accuracy,
        heading,
      });
      setLastHeartbeat(res);
      if (res.snapshot) {
        onSnapshot?.(res.snapshot);
      }
    },
    [onSnapshot]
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
      maximumAge: 3000,
      timeout: 12000,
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

  // Reprend le suivi si déjà autorisé durant cette session
  useEffect(() => {
    if (getSavedRadarConsent() && !sharingActive && watchIdRef.current === null) {
      startGpsWatch();
    }
    return () => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [startGpsWatch, sharingActive]);

  // Affiche la notification centrée une seule fois à la première entrée dans l'application
  useEffect(() => {
    if (!introDone || blockedByAuthModal || firstPromptCheckedRef.current) return;
    firstPromptCheckedRef.current = true;
    if (!getSavedRadarConsent() && !hasSeenFirstLocationPrompt()) {
      const timer = window.setTimeout(() => {
        setShowConsentModal(true);
      }, 450);
      return () => window.clearTimeout(timer);
    }
  }, [introDone, blockedByAuthModal]);

  // Quand l'utilisateur change de Resto U pendant le partage actif
  const prevCanteenRef = useRef<string>(canteenId);
  useEffect(() => {
    const prevId = prevCanteenRef.current;
    if (prevId !== canteenId) {
      prevCanteenRef.current = canteenId;
      if (sharingActive) {
        void leaveQueueRadar(prevId);
        if (userCoords) {
          void sendQueueHeartbeat({
            canteenId,
            lat: userCoords.lat,
            lng: userCoords.lng,
            accuracy: userCoords.accuracy,
            heading: userCoords.heading,
          }).then((res) => {
            setLastHeartbeat(res);
            if (res.snapshot) onSnapshot?.(res.snapshot);
          });
        }
      }
    }
  }, [canteenId, sharingActive, userCoords, onSnapshot]);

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
