import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Crosshair,
  Footprints,
  LocateFixed,
  MapPin,
  Navigation,
  Radio,
  RefreshCw,
  ShieldCheck,
  Timer,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Canteen } from '../types';
import {
  HeartbeatResult,
  QueueRadarSnapshot,
  RadarMarker,
  fetchAllCanteensRadarSummary,
  getSavedRadarConsent,
  haversineDistanceMeters,
  leaveQueueRadar,
  sendQueueHeartbeat,
  setSavedRadarConsent,
  subscribeToQueueRadar,
} from '../services/queueRadar';
import { QueueConsentModal } from './QueueConsentModal';
import { triggerHaptic } from '../utils/haptics';

interface Props {
  canteens: Canteen[];
  selectedCanteen: Canteen;
  onSelectCanteen: (canteen: Canteen) => void;
  onSnapshotUpdate?: (snapshot: QueueRadarSnapshot) => void;
}

type RadarSubTab = 'presence' | 'comparateur' | 'itineraire' | 'protocole';

const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
const ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];
const GEOFENCE_RADIUS_M = 65;

function getCrowdColors(crowdLevel: 'faible' | 'moyen' | 'eleve') {
  if (crowdLevel === 'eleve') {
    return {
      stroke: '#ef4444',
      fill: '#ef4444',
      label: 'Forte affluence',
      badgeClass: 'bg-red-500/15 text-red-500 border-red-500/30',
    };
  }
  if (crowdLevel === 'moyen') {
    return {
      stroke: '#f59e0b',
      fill: '#f59e0b',
      label: 'Affluence modérée',
      badgeClass: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
    };
  }
  return {
    stroke: '#10b981',
    fill: '#10b981',
    label: 'Fluide',
    badgeClass: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
  };
}

function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2).replace('.', ',')} km`;
}

/** Syncs camera gently when user switches canteen or clicks recenter */
const MapCameraController: React.FC<{
  center: { lat: number; lng: number };
  recenterNonce: number;
  userPos: { lat: number; lng: number } | null;
  focusUserNonce: number;
}> = ({ center, recenterNonce, userPos, focusUserNonce }) => {
  const map = useMap();

  useEffect(() => {
    if (!map) return;
    map.panTo(center);
    map.setZoom(18);
  }, [map, center.lat, center.lng, recenterNonce]);

  useEffect(() => {
    if (!map || !userPos || focusUserNonce === 0) return;
    map.panTo(userPos);
    map.setZoom(16);
  }, [map, userPos, focusUserNonce]);

  return null;
};

/** Draws the 65-meter official geofence circle around the active Resto U */
const GeofenceCircle65m: React.FC<{
  center: { lat: number; lng: number };
  crowdLevel: 'faible' | 'moyen' | 'eleve';
}> = ({ center, crowdLevel }) => {
  const map = useMap();
  const circleRef = useRef<google.maps.Circle | null>(null);
  const colors = getCrowdColors(crowdLevel);

  useEffect(() => {
    if (!map || typeof google === 'undefined' || !google.maps?.Circle) return;
    const circle = new google.maps.Circle({
      map,
      center,
      radius: GEOFENCE_RADIUS_M,
      strokeColor: colors.stroke,
      strokeOpacity: 0.9,
      strokeWeight: 2.5,
      fillColor: colors.fill,
      fillOpacity: 0.16,
      clickable: false,
    });
    circleRef.current = circle;
    return () => {
      circle.setMap(null);
      circleRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    if (!circleRef.current) return;
    circleRef.current.setCenter(center);
    circleRef.current.setOptions({
      strokeColor: colors.stroke,
      fillColor: colors.fill,
    });
  }, [center.lat, center.lng, colors.stroke, colors.fill]);

  return null;
};

/** Smoothly interpolated student marker inside the 65m zone (no teleporting jumps) */
const AnimatedStudentMarker: React.FC<{ marker: RadarMarker }> = ({ marker }) => {
  const [pos, setPos] = useState<{ lat: number; lng: number }>({
    lat: marker.lat,
    lng: marker.lng,
  });
  const currentRef = useRef<{ lat: number; lng: number }>({
    lat: marker.lat,
    lng: marker.lng,
  });

  useEffect(() => {
    const start = { ...currentRef.current };
    const end = { lat: marker.lat, lng: marker.lng };
    if (Math.abs(start.lat - end.lat) < 1e-7 && Math.abs(start.lng - end.lng) < 1e-7) {
      return;
    }

    let rafId = 0;
    const startTime = performance.now();
    const duration = 900;

    const animate = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = {
        lat: start.lat + (end.lat - start.lat) * eased,
        lng: start.lng + (end.lng - start.lng) * eased,
      };
      currentRef.current = next;
      setPos(next);
      if (t < 1) {
        rafId = requestAnimationFrame(animate);
      }
    };

    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [marker.lat, marker.lng]);

  return (
    <AdvancedMarker
      position={pos}
      title={`Étudiant en rang (${marker.distanceMeters} m du centre)`}
    >
      <div className="relative flex items-center justify-center">
        <span className="absolute w-7 h-7 rounded-full bg-[#ea580c]/30 animate-ping" />
        <div
          className="w-4 h-4 rounded-full bg-[#ea580c] border-2 border-white shadow-md flex items-center justify-center"
          style={
            marker.heading !== null
              ? { transform: `rotate(${marker.heading}deg)` }
              : undefined
          }
        >
          {marker.heading !== null && (
            <span className="w-0 h-0 border-l-[3px] border-l-transparent border-r-[3px] border-r-transparent border-b-[5px] border-b-white -mt-0.5" />
          )}
        </div>
      </div>
    </AdvancedMarker>
  );
};

/** Official Google Maps JS Routes API walking route renderer (zero CORS fetch) */
const WalkingRouteRenderer: React.FC<{
  origin: { lat: number; lng: number } | null;
  destination: { lat: number; lng: number };
  enabled: boolean;
  onRouteResult: (info: { distanceText: string; durationText: string; error?: string } | null) => void;
}> = ({ origin, destination, enabled, onRouteResult }) => {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  const clearPolylines = useCallback(() => {
    for (const p of polylinesRef.current) {
      p.setMap(null);
    }
    polylinesRef.current = [];
  }, []);

  useEffect(() => {
    if (!enabled || !origin || !map || !routesLib) {
      clearPolylines();
      if (!enabled) onRouteResult(null);
      return;
    }

    let cancelled = false;

    const compute = async () => {
      try {
        const result = await routesLib.Route.computeRoutes({
          origin,
          destination,
          travelMode: routesLib.TravelMode.WALKING,
          fields: ['durationMillis', 'distanceMeters', 'localizedValues', 'path', 'viewport'],
        });

        if (cancelled) return;
        clearPolylines();

        const route = result.routes && result.routes[0];
        if (!route) {
          onRouteResult({
            distanceText: '—',
            durationText: '—',
            error: 'Aucun trajet piéton disponible entre votre position et ce Resto U.',
          });
          return;
        }

        const polylines = route.createPolylines({
          polylineOptions: {
            strokeColor: '#ea580c',
            strokeOpacity: 0.92,
            strokeWeight: 5,
          },
        });
        polylines.forEach((line) => line.setMap(map));
        polylinesRef.current = polylines;

        if (route.viewport) {
          map.fitBounds(route.viewport, 48);
        }

        const distText =
          route.localizedValues?.distance ||
          (typeof route.distanceMeters === 'number' ? formatDistance(route.distanceMeters) : '—');
        const durText =
          route.localizedValues?.duration ||
          (typeof route.durationMillis === 'number'
            ? `${Math.max(1, Math.round(route.durationMillis / 60000))} min`
            : '—');

        onRouteResult({ distanceText: distText, durationText: durText });
      } catch (err) {
        if (cancelled) return;
        clearPolylines();
        onRouteResult({
          distanceText: '—',
          durationText: '—',
          error:
            err instanceof Error
              ? err.message
              : 'Calcul d’itinéraire indisponible depuis votre position actuelle.',
        });
      }
    };

    void compute();

    return () => {
      cancelled = true;
      clearPolylines();
    };
  }, [
    enabled,
    origin?.lat,
    origin?.lng,
    destination.lat,
    destination.lng,
    map,
    routesLib,
    clearPolylines,
    onRouteResult,
  ]);

  return null;
};

const CanteenMarkerWithInfo: React.FC<{
  canteen: Canteen;
  snapshot: QueueRadarSnapshot | null;
}> = ({ canteen, snapshot }) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [infoOpen, setInfoOpen] = useState(false);

  const count = snapshot?.activeCount ?? 0;
  const wait = snapshot?.estimatedWaitMinutes ?? 0;
  const crowd = getCrowdColors(snapshot?.crowdLevel || 'faible');

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: canteen.lat, lng: canteen.lng }}
        onClick={() => setInfoOpen((prev) => !prev)}
        title={canteen.name}
      >
        <Pin background="#ea580c" borderColor="#9a3412" glyphColor="#ffffff" />
      </AdvancedMarker>
      {infoOpen && marker && (
        <InfoWindow anchor={marker} onCloseClick={() => setInfoOpen(false)}>
          <div className="p-1.5 text-[#1d1d1f] max-w-[230px] space-y-1">
            <p className="font-extrabold text-[13px] leading-tight">{canteen.name}</p>
            <p className="text-[11px] text-[#6e6e73]">{canteen.address}</p>
            <div className="pt-1 flex items-center justify-between gap-2 text-[12px] font-bold">
              <span>{count} dans les 65 m</span>
              <span className="text-[#ea580c]">{wait > 0 ? `~${wait} min` : 'Fluide'}</span>
            </div>
            <p className="text-[11px] text-[#6e6e73]">
              Midi {canteen.openingHoursDejeuner} · Soir {canteen.openingHoursDiner}
            </p>
            <span className="inline-block text-[10px] font-bold uppercase tracking-wide text-[#1d1d1f]/70">
              État : {crowd.label}
            </span>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

export const RadarView: React.FC<Props> = ({
  canteens,
  selectedCanteen,
  onSelectCanteen,
  onSnapshotUpdate,
}) => {
  const [snapshot, setSnapshot] = useState<QueueRadarSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [subTab, setSubTab] = useState<RadarSubTab>('presence');

  // Opt-in consent + active GPS watch state
  const [showConsentModal, setShowConsentModal] = useState<boolean>(false);
  const [sharingActive, setSharingActive] = useState<boolean>(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsPermissionDenied, setGpsPermissionDenied] = useState<boolean>(false);
  const [userCoords, setUserCoords] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
    heading: number | null;
  } | null>(null);
  const [lastHeartbeat, setLastHeartbeat] = useState<HeartbeatResult | null>(null);
  const [recenterNonce, setRecenterNonce] = useState<number>(0);
  const [focusUserNonce, setFocusUserNonce] = useState<number>(0);

  // Comparator across all Resto U
  const [summaries, setSummaries] = useState<QueueRadarSnapshot[]>([]);
  const [loadingSummaries, setLoadingSummaries] = useState<boolean>(false);

  // Walking route state
  const [routeEnabled, setRouteEnabled] = useState<boolean>(false);
  const [routeInfo, setRouteInfo] = useState<{
    distanceText: string;
    durationText: string;
    error?: string;
  } | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const lastPingAtRef = useRef<number>(0);

  // Subscribe to real-time WebSocket / Durable Object room for the selected canteen
  useEffect(() => {
    const unsub = subscribeToQueueRadar(
      selectedCanteen.id,
      (snap) => {
        setSnapshot(snap);
        onSnapshotUpdate?.(snap);
      },
      (connected) => setWsConnected(connected)
    );
    return unsub;
  }, [selectedCanteen.id, onSnapshotUpdate]);

  // Load multi-canteen comparison when comparator tab is opened
  const refreshSummaries = useCallback(async () => {
    setLoadingSummaries(true);
    const list = await fetchAllCanteensRadarSummary();
    setSummaries(list);
    setLoadingSummaries(false);
  }, []);

  useEffect(() => {
    if (subTab === 'comparateur') {
      void refreshSummaries();
    }
  }, [subTab, refreshSummaries]);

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
      setRouteEnabled(false);
      setLastHeartbeat(null);
      const updated = await leaveQueueRadar(selectedCanteen.id);
      if (updated) {
        setSnapshot(updated);
        onSnapshotUpdate?.(updated);
      }
    },
    [selectedCanteen.id, onSnapshotUpdate]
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
        canteenId: selectedCanteen.id,
        lat,
        lng,
        accuracy,
        heading,
      });
      setLastHeartbeat(res);
      if (res.snapshot) {
        setSnapshot(res.snapshot);
        onSnapshotUpdate?.(res.snapshot);
      }
    },
    [selectedCanteen.id, onSnapshotUpdate]
  );

  const handlePositionError = useCallback(
    (err: GeolocationPositionError) => {
      if (err.code === err.PERMISSION_DENIED) {
        setGpsPermissionDenied(true);
        setGpsError(
          'Localisation bloquée par votre navigateur ou iOS. Suivez les étapes ci-dessous pour l’autoriser.'
        );
        void stopGpsSharing(false);
      } else if (err.code === err.TIMEOUT) {
        setGpsPermissionDenied(false);
        setGpsError('Signal GPS faible ou expiré. Rapprochez-vous d’une zone dégagée.');
      } else {
        setGpsPermissionDenied(false);
        setGpsError('Position GPS momentanément indisponible.');
      }
    },
    [stopGpsSharing]
  );

  const startGpsWatch = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('La géolocalisation GPS n’est pas disponible sur cet appareil.');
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

    // Primer synchrone dans le geste utilisateur (déclenche proprement la fenêtre native iOS Safari)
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

  // If user already explicitly accepted consent during this browser session, resume watch cleanly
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

  // When switching canteen while GPS is active, leave previous room & immediately ping new canteen
  const prevCanteenRef = useRef<string>(selectedCanteen.id);
  useEffect(() => {
    const prevId = prevCanteenRef.current;
    if (prevId !== selectedCanteen.id) {
      prevCanteenRef.current = selectedCanteen.id;
      setRouteEnabled(false);
      setRouteInfo(null);
      if (sharingActive) {
        void leaveQueueRadar(prevId);
        if (userCoords) {
          void sendQueueHeartbeat({
            canteenId: selectedCanteen.id,
            lat: userCoords.lat,
            lng: userCoords.lng,
            accuracy: userCoords.accuracy,
            heading: userCoords.heading,
          }).then((res) => {
            setLastHeartbeat(res);
            if (res.snapshot) setSnapshot(res.snapshot);
          });
        }
      }
    }
  }, [selectedCanteen.id, sharingActive, userCoords]);

  const crowdStyle = getCrowdColors(snapshot?.crowdLevel || 'faible');
  const liveDistanceMeters = useMemo(() => {
    if (lastHeartbeat && typeof lastHeartbeat.distanceMeters === 'number') {
      return lastHeartbeat.distanceMeters;
    }
    if (userCoords) {
      return Math.round(
        haversineDistanceMeters(
          userCoords.lat,
          userCoords.lng,
          selectedCanteen.lat,
          selectedCanteen.lng
        )
      );
    }
    return null;
  }, [lastHeartbeat, userCoords, selectedCanteen.lat, selectedCanteen.lng]);

  const otherMarkers = useMemo(() => {
    const all = snapshot?.markers || [];
    if (!lastHeartbeat?.anonId) return all;
    return all.filter((m) => m.anonId !== lastHeartbeat.anonId);
  }, [snapshot?.markers, lastHeartbeat?.anonId]);

  const handleRequestEnableGps = () => {
    triggerHaptic('medium');
    setShowConsentModal(true);
  };

  const handleRouteResult = useCallback(
    (info: { distanceText: string; durationText: string; error?: string } | null) => {
      setRouteInfo(info);
    },
    []
  );

  return (
    <section className="space-y-5 select-none animate-fadeIn">
      {/* Consent Modal */}
      <QueueConsentModal
        isOpen={showConsentModal}
        canteenName={selectedCanteen.name}
        onAccept={() => {
          setShowConsentModal(false);
          startGpsWatch();
        }}
        onDecline={() => {
          setShowConsentModal(false);
          setSavedRadarConsent(false);
        }}
      />

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 px-0.5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold border ${
                wsConnected
                  ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-500 border-amber-500/30'
              }`}
            >
              {wsConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              {wsConnected ? 'Temps réel WebSocket' : 'Synchronisation HTTP'}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold border ${crowdStyle.badgeClass}`}
            >
              {crowdStyle.label}
            </span>
          </div>
          <h1 className="ios-large-title">Radar CROU · 65 m</h1>
          <p className="text-[14px] text-[var(--ios-fg-secondary)] mt-0.5">
            {selectedCanteen.name} · Cercle réel de 65 m autour du réfectoire
          </p>
        </div>

        {/* Canteen Quick Selector */}
        <select
          aria-label="Choisir le Resto U à observer sur le radar"
          value={selectedCanteen.id}
          onChange={(e) => {
            const found = canteens.find((c) => c.id === e.target.value);
            if (found) {
              triggerHaptic('light');
              onSelectCanteen(found);
            }
          }}
          className="min-h-[42px] px-3.5 rounded-[14px] bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[13.5px] font-bold text-[var(--ios-fg)] focus:outline-none focus:border-[#ea580c]"
        >
          {canteens.map((c) => (
            <option key={c.id} value={c.id} className="text-[#1d1d1f] bg-white">
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Real-time 3-KPI Strip */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="ios-card p-3.5 sm:p-4">
          <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-[var(--ios-fg-secondary)]">
            <Users className="w-3.5 h-3.5 text-[#ea580c]" />
            <span>En rang (65 m)</span>
          </div>
          <p className="text-[24px] sm:text-[28px] font-black leading-none mt-1.5 tabular-nums">
            {snapshot ? snapshot.activeCount : '—'}
          </p>
          <p className="text-[11px] text-[var(--ios-fg-secondary)] mt-1">
            Positions GPS vérifiées
          </p>
        </div>

        <div className="ios-card p-3.5 sm:p-4">
          <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-[var(--ios-fg-secondary)]">
            <Timer className="w-3.5 h-3.5 text-[#ea580c]" />
            <span>Attente est.</span>
          </div>
          <p className="text-[24px] sm:text-[28px] font-black leading-none mt-1.5 tabular-nums">
            {snapshot
              ? snapshot.activeCount === 0
                ? '0 min'
                : `~${snapshot.estimatedWaitMinutes} m`
              : '—'}
          </p>
          <p className="text-[11px] text-[var(--ios-fg-secondary)] mt-1">
            Basé sur file + scans
          </p>
        </div>

        <div className="ios-card p-3.5 sm:p-4">
          <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-[var(--ios-fg-secondary)]">
            <Radio className="w-3.5 h-3.5 text-[#ea580c]" />
            <span>Tourniquet</span>
          </div>
          <p className="text-[24px] sm:text-[28px] font-black leading-none mt-1.5 tabular-nums">
            {snapshot && snapshot.scansPerMinute > 0 ? `${snapshot.scansPerMinute}/m` : '0/m'}
          </p>
          <p className="text-[11px] text-[var(--ios-fg-secondary)] mt-1">
            {snapshot?.recentScans10m ?? 0} scans / 10 min
          </p>
        </div>
      </div>

      {/* Live Google Maps 65m Radar Card */}
      <div className="ios-card overflow-hidden relative">
        <div className="w-full h-[350px] sm:h-[430px] relative bg-[var(--ios-bg)]">
          {!GOOGLE_MAPS_API_KEY ? (
            <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-3">
              <AlertTriangle className="w-9 h-9 text-amber-500" />
              <p className="text-[15px] font-extrabold">Clé Google Maps non détectée</p>
              <p className="text-[13px] text-[var(--ios-fg-secondary)] max-w-sm">
                Configurez la variable d’environnement <code>VITE_GOOGLE_MAPS_API_KEY</code> pour afficher la carte interactive du radar CROU 65 m.
              </p>
            </div>
          ) : (
            <APIProvider
              apiKey={GOOGLE_MAPS_API_KEY}
              language="fr"
              region="CI"
              libraries={['marker', 'routes']}
            >
              <GoogleMap
                mapId="DEMO_MAP_ID"
                defaultCenter={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                defaultZoom={18}
                gestureHandling="greedy"
                disableDefaultUI={false}
                streetViewControl={false}
                mapTypeControl={false}
                fullscreenControl={true}
                internalUsageAttributionIds={ATTRIBUTION_IDS}
                className="w-full h-full"
              >
                <MapCameraController
                  center={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                  recenterNonce={recenterNonce}
                  userPos={
                    userCoords ? { lat: userCoords.lat, lng: userCoords.lng } : null
                  }
                  focusUserNonce={focusUserNonce}
                />

                <GeofenceCircle65m
                  center={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                  crowdLevel={snapshot?.crowdLevel || 'faible'}
                />

                <CanteenMarkerWithInfo canteen={selectedCanteen} snapshot={snapshot} />

                {otherMarkers.map((m) => (
                  <AnimatedStudentMarker key={m.anonId} marker={m} />
                ))}

                {userCoords && sharingActive && (
                  <AdvancedMarker
                    position={{ lat: userCoords.lat, lng: userCoords.lng }}
                    title={`Votre position (${
                      liveDistanceMeters !== null ? formatDistance(liveDistanceMeters) : ''
                    } du Resto U)`}
                  >
                    <div className="relative flex items-center justify-center">
                      <span
                        className={`absolute w-9 h-9 rounded-full animate-ping ${
                          lastHeartbeat?.insideCircle ? 'bg-emerald-500/35' : 'bg-sky-500/35'
                        }`}
                      />
                      <div
                        className={`w-5 h-5 rounded-full border-[2.5px] border-white shadow-lg flex items-center justify-center text-[9px] font-black text-white ${
                          lastHeartbeat?.insideCircle ? 'bg-emerald-500' : 'bg-sky-600'
                        }`}
                      >
                        •
                      </div>
                    </div>
                  </AdvancedMarker>
                )}

                <WalkingRouteRenderer
                  origin={
                    userCoords ? { lat: userCoords.lat, lng: userCoords.lng } : null
                  }
                  destination={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                  enabled={routeEnabled}
                  onRouteResult={handleRouteResult}
                />
              </GoogleMap>
            </APIProvider>
          )}

          {/* Map Overlay Controls */}
          <div className="absolute top-3 left-3 right-14 flex flex-wrap items-center gap-2 pointer-events-none">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setRecenterNonce((n) => n + 1);
              }}
              className="pointer-events-auto ios-btn-spring px-3 py-2 rounded-full bg-white/95 dark:bg-[#1c1c1e]/95 text-[var(--ios-fg)] border border-[var(--ios-border)] shadow-md text-[12px] font-bold flex items-center gap-1.5"
            >
              <Crosshair className="w-3.5 h-3.5 text-[#ea580c]" />
              <span>Zone 65 m</span>
            </button>

            {userCoords && sharingActive && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setFocusUserNonce((n) => n + 1);
                }}
                className="pointer-events-auto ios-btn-spring px-3 py-2 rounded-full bg-white/95 dark:bg-[#1c1c1e]/95 text-[var(--ios-fg)] border border-[var(--ios-border)] shadow-md text-[12px] font-bold flex items-center gap-1.5"
              >
                <LocateFixed className="w-3.5 h-3.5 text-sky-500" />
                <span>Ma position</span>
              </button>
            )}
          </div>

        </div>

        {/* Honest Empty State Bar placed safely BELOW the map (never covering Google logo) */}
        {snapshot && snapshot.activeCount === 0 && (
          <div className="px-4 py-2.5 bg-emerald-500/10 border-t border-emerald-500/20 text-[12.5px] font-semibold text-[var(--ios-fg)] flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
            <span>
              Aucun étudiant détecté dans le cercle de 65 m pour le moment (compteur réel en direct).
            </span>
          </div>
        )}

        {/* Map Legend Footer */}
        <div className="px-4 py-3 border-t border-[var(--ios-border)] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--ios-fg-secondary)]">
          <div className="flex flex-wrap items-center gap-3.5 font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-[#ea580c] border border-white inline-block" />
              Étudiant en rang (≤ 65 m)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-sky-500 border border-white inline-block" />
              Votre position
            </span>
          </div>
          <span className="font-semibold">Périmètre vérifié serveur : 65 m</span>
        </div>
      </div>

      {/* Programas Radar 4 Sub-Sections Switcher */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[20px]">
        {(
          [
            { id: 'presence', label: 'Ma présence GPS', icon: Radio },
            { id: 'comparateur', label: 'Comparateur', icon: Users },
            { id: 'itineraire', label: 'Itinéraire à pied', icon: Footprints },
            { id: 'protocole', label: 'Architecture', icon: ShieldCheck },
          ] as Array<{ id: RadarSubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setSubTab(item.id);
              }}
              className={`ios-btn-spring min-h-[42px] px-2.5 rounded-[14px] text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
                active
                  ? 'bg-[#ea580c] text-white shadow-xs'
                  : 'text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)]'
              }`}
            >
              <Icon className="w-4 h-4 flex-shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Sub-Section 1: Opt-in GPS Presence Control */}
      {subTab === 'presence' && (
        <div className="ios-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-[17px] font-extrabold flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[#ea580c]" />
                <span>Partage volontaire de localisation</span>
              </h2>
              <p className="text-[13.5px] text-[var(--ios-fg-secondary)]">
                Programas vous demande toujours votre accord avant d’activer le GPS et d’afficher votre point sur le radar.
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-[12px] font-extrabold border ${
                sharingActive
                  ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
                  : 'bg-[var(--ios-bg)] text-[var(--ios-fg-secondary)] border-[var(--ios-border)]'
              }`}
            >
              {sharingActive ? 'GPS Actif' : 'Inactif'}
            </span>
          </div>

          {gpsError && (
            <div className="p-4 rounded-[18px] bg-red-500/10 border border-red-500/25 text-red-400 text-[13px] space-y-2.5">
              <div className="font-bold flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-red-500" />
                <span>{gpsError}</span>
              </div>
              {gpsPermissionDenied && (
                <div className="text-[12px] text-[var(--ios-fg-secondary)] space-y-1.5 pl-6 leading-relaxed">
                  <p>
                    <strong className="text-[var(--ios-fg)]">Sur iPhone (Safari) :</strong> touchez l’icône à gauche de la barre d’adresse (<strong className="text-[var(--ios-fg)]">aA</strong> ou réglages) → <strong className="text-[var(--ios-fg)]">Réglages du site web</strong> → <strong className="text-[var(--ios-fg)]">Position</strong> → <strong className="text-[var(--ios-fg)]">Autoriser</strong>.
                  </p>
                  <p>
                    Vérifiez aussi dans <strong className="text-[var(--ios-fg)]">Réglages iPhone → Confidentialité et sécurité → Service de localisation → Sites web Safari</strong> que <strong className="text-[var(--ios-fg)]">Lorsque l’app est active</strong> ou <strong className="text-[var(--ios-fg)]">Demander</strong> est activé.
                  </p>
                  <p>
                    <strong className="text-[var(--ios-fg)]">Sur Android (Chrome) :</strong> touchez l’icône à gauche de l’URL → <strong className="text-[var(--ios-fg)]">Autorisations</strong> → <strong className="text-[var(--ios-fg)]">Position</strong> → <strong className="text-[var(--ios-fg)]">Autoriser</strong>.
                  </p>
                </div>
              )}
            </div>
          )}

          {sharingActive && userCoords ? (
            <div className="space-y-3">
              <div
                className={`p-4 rounded-[20px] border space-y-2 ${
                  lastHeartbeat?.insideCircle
                    ? 'bg-emerald-500/10 border-emerald-500/30'
                    : 'bg-sky-500/10 border-sky-500/30'
                }`}
              >
                <div className="flex items-center gap-2 font-extrabold text-[14.5px]">
                  {lastHeartbeat?.insideCircle ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                      <span>Vous êtes dans le cercle de 65 m (visible anonymement)</span>
                    </>
                  ) : (
                    <>
                      <Compass className="w-4 h-4 text-sky-500 flex-shrink-0" />
                      <span>
                        Vous êtes à{' '}
                        {liveDistanceMeters !== null ? formatDistance(liveDistanceMeters) : '…'} du Resto U
                      </span>
                    </>
                  )}
                </div>

                <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-relaxed">
                  {lastHeartbeat?.insideCircle
                    ? 'Votre présence aide les étudiants en classe ou à la maison à connaître l’affluence réelle en ce moment.'
                    : lastHeartbeat?.outsideReason === 'low_accuracy'
                    ? `Précision GPS actuelle (±${lastHeartbeat.accuracy} m) insuffisante pour entrer dans le cercle de 65 m (max ±45 m).`
                    : 'Comme vous êtes au-delà des 65 mètres (à la maison ou en classe), votre position reste privée et n’est pas ajoutée au compteur public de la file.'}
                </p>

                <div className="flex flex-wrap gap-2 pt-1 text-[12px] font-bold">
                  <span className="px-2.5 py-1 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)]">
                    Précision : ±{Math.round(userCoords.accuracy)} m
                  </span>
                  {liveDistanceMeters !== null && (
                    <span className="px-2.5 py-1 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)]">
                      Distance Resto U : {formatDistance(liveDistanceMeters)}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('medium');
                  void stopGpsSharing(false);
                }}
                className="ios-btn-spring w-full min-h-[48px] px-4 rounded-[18px] bg-red-500/12 border border-red-500/30 text-red-500 font-extrabold text-[14.5px]"
              >
                Arrêter le partage de ma position
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleRequestEnableGps}
              className="ios-btn-spring w-full min-h-[50px] px-4 rounded-[18px] bg-[#ea580c] text-white font-extrabold text-[15px] shadow-lg shadow-[#ea580c]/25 flex items-center justify-center gap-2"
            >
              <Radio className="w-4 h-4" />
              <span>Activer ma position sur le radar (Opt-in)</span>
            </button>
          )}
        </div>
      )}

      {/* Sub-Section 2: Multi-Canteen Real-Time Comparator */}
      {subTab === 'comparateur' && (
        <div className="ios-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[17px] font-extrabold">Affluence comparée · CROU</h2>
              <p className="text-[13px] text-[var(--ios-fg-secondary)]">
                Vérifiez depuis la maison ou la classe quel Resto U est le plus fluide.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                void refreshSummaries();
              }}
              aria-label="Actualiser le comparateur"
              className="ios-btn-spring w-10 h-10 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center"
            >
              <RefreshCw className={`w-4 h-4 ${loadingSummaries ? 'animate-spin text-[#ea580c]' : ''}`} />
            </button>
          </div>

          <div className="space-y-2.5">
            {canteens.map((c) => {
              const s = summaries.find((item) => item.canteenId === c.id);
              const count = s ? s.activeCount : 0;
              const wait = s ? s.estimatedWaitMinutes : 0;
              const style = getCrowdColors(s?.crowdLevel || 'faible');
              const isSelected = c.id === selectedCanteen.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    onSelectCanteen(c);
                  }}
                  className={`ios-btn-spring w-full p-3.5 rounded-[18px] border text-left flex items-center justify-between gap-3 transition-colors ${
                    isSelected
                      ? 'bg-[#ea580c]/10 border-[#ea580c]/50'
                      : 'bg-[var(--ios-bg)] border-[var(--ios-border)]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-[14px] font-extrabold truncate">{c.name}</p>
                    <p className="text-[12px] text-[var(--ios-fg-secondary)] truncate">{c.city} · {c.address}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="text-[15px] font-black tabular-nums">{count} pers.</p>
                    <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold border ${style.badgeClass}`}>
                      {wait > 0 ? `~${wait} min` : 'Fluide'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Sub-Section 3: Walking Itinerary via Google Maps Routes API */}
      {subTab === 'itineraire' && (
        <div className="ios-card p-5 space-y-4">
          <div className="space-y-1">
            <h2 className="text-[17px] font-extrabold flex items-center gap-2">
              <Navigation className="w-4 h-4 text-[#ea580c]" />
              <span>Trajet à pied jusqu’au Resto U</span>
            </h2>
            <p className="text-[13.5px] text-[var(--ios-fg-secondary)]">
              Calculez votre distance réelle et votre temps de marche via Google Maps Routes API.
            </p>
          </div>

          {!userCoords || !sharingActive ? (
            <div className="p-4 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-3">
              <p className="text-[13.5px] text-[var(--ios-fg-secondary)]">
                Activez d’abord votre localisation (avec votre consentement) pour tracer le trajet depuis votre position actuelle.
              </p>
              <button
                type="button"
                onClick={handleRequestEnableGps}
                className="ios-btn-spring min-h-[46px] px-4 rounded-[16px] bg-[#ea580c] text-white font-bold text-[14px] inline-flex items-center gap-2"
              >
                <LocateFixed className="w-4 h-4" />
                <span>Autoriser la localisation pour l’itinéraire</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('medium');
                  setRouteEnabled((prev) => !prev);
                }}
                className={`ios-btn-spring w-full min-h-[48px] px-4 rounded-[18px] font-extrabold text-[14.5px] flex items-center justify-center gap-2 ${
                  routeEnabled
                    ? 'bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)]'
                    : 'bg-[#ea580c] text-white shadow-lg shadow-[#ea580c]/25'
                }`}
              >
                <Footprints className="w-4 h-4" />
                <span>
                  {routeEnabled
                    ? 'Masquer le tracé sur la carte'
                    : 'Tracer mon itinéraire à pied sur la carte'}
                </span>
              </button>

              {routeInfo && (
                <div className="p-4 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-1.5">
                  {routeInfo.error ? (
                    <p className="text-[13px] font-semibold text-amber-500">{routeInfo.error}</p>
                  ) : (
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="text-[12px] font-bold text-[var(--ios-fg-secondary)]">
                          Distance à pied
                        </p>
                        <p className="text-[20px] font-black">{routeInfo.distanceText}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-[12px] font-bold text-[var(--ios-fg-secondary)]">
                          Durée estimée
                        </p>
                        <p className="text-[20px] font-black text-[#ea580c]">
                          {routeInfo.durationText}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-Section 4: Architecture & Privacy Explanation */}
      {subTab === 'protocole' && (
        <div className="ios-card p-5 space-y-3 text-[13.5px] text-[var(--ios-fg-secondary)] leading-relaxed">
          <h2 className="text-[17px] font-extrabold text-[var(--ios-fg)]">
            Chaîne temps réel Programas · CROU Korhogo
          </h2>
          <ol className="list-decimal pl-5 space-y-2">
            <li>
              <strong className="text-[var(--ios-fg)]">GPS Smartphone (Opt-in strict) :</strong> L’application demande votre accord explicite avant de capter vos coordonnées toutes les 2 à 5 secondes.
            </li>
            <li>
              <strong className="text-[var(--ios-fg)]">Serveur Edge Durable Object :</strong> Le serveur Cloudflare vérifie la distance exacte par rapport au Resto U (≤ 65 m) et la précision GPS (≤ 45 m), puis purge automatiquement toute présence inactive après 45 s.
            </li>
            <li>
              <strong className="text-[var(--ios-fg)]">Diffusion WebSocket instantanée :</strong> Tous les étudiants connectés chez eux ou en classe reçoivent la mise à jour sans recharger l’écran.
            </li>
            <li>
              <strong className="text-[var(--ios-fg)]">Google Maps Platform :</strong> La carte affiche le cercle de 65 m, interpole fluidement les marqueurs anonymes et calcule les trajets piétons via Routes API.
            </li>
          </ol>
        </div>
      )}
    </section>
  );
};
