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
  Timer,
  Users,
  Layers,
} from 'lucide-react';
import { Canteen } from '../types';
import {
  QueueRadarSnapshot,
  RadarMarker,
  fetchAllCanteensRadarSummary,
  fetchQueueSnapshot,
  haversineDistanceMeters,
  subscribeToQueueRadar,
} from '../services/queueRadar';
import { QueueLocationState } from '../hooks/useQueueLocation';
import { triggerHaptic } from '../utils/haptics';
import { motion } from 'framer-motion';
import { AnimatedNumber, SwapPresence, TabPill, spring } from '../motion/kit';
import { CampusRadarCanvas } from './CampusRadarCanvas';

interface Props {
  canteens: Canteen[];
  selectedCanteen: Canteen;
  onSelectCanteen: (canteen: Canteen) => void;
  onSnapshotUpdate?: (snapshot: QueueRadarSnapshot) => void;
  location: QueueLocationState;
}

type RadarSubTab = 'presence' | 'comparateur' | 'itineraire';

const BUILD_TIME_MAPS_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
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

const MapCameraController: React.FC<{
  center: { lat: number; lng: number };
  recenterNonce: number;
  userPos: { lat: number; lng: number } | null;
  focusUserNonce: number;
  mapTypeId: 'roadmap' | 'hybrid';
}> = ({ center, recenterNonce, userPos, focusUserNonce, mapTypeId }) => {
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

  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(mapTypeId);
  }, [map, mapTypeId]);

  return null;
};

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
      title={`Étudiant en file (${marker.distanceMeters} m)`}
    >
      <div className="relative flex items-center justify-center">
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
            error: 'Aucun trajet piéton disponible depuis votre position.',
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
      } catch {
        if (cancelled) return;
        clearPolylines();
        onRouteResult({
          distanceText: '—',
          durationText: '—',
          error: 'Calcul d’itinéraire indisponible pour votre position actuelle.',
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
          <div className="p-1.5 text-[#1d1d1f] max-w-[220px] space-y-1">
            <p className="font-extrabold text-[13px] leading-tight">{canteen.name}</p>
            <div className="pt-0.5 flex items-center justify-between gap-2 text-[12px] font-bold">
              <span>{count} en file</span>
              <span className="text-[#ea580c]">{wait > 0 ? `~${wait} min` : 'Fluide'}</span>
            </div>
            <p className="text-[11px] text-[#6e6e73]">
              Midi {canteen.openingHoursDejeuner} · Soir {canteen.openingHoursDiner}
            </p>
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
  location,
}) => {
  const {
    sharingActive,
    userCoords,
    lastHeartbeat,
    gpsError,
    gpsPermissionDenied,
    openConsentModal,
    stopGpsSharing,
  } = location;

  const [snapshot, setSnapshot] = useState<QueueRadarSnapshot | null>(null);
  const [subTab, setSubTab] = useState<RadarSubTab>('presence');
  const [recenterNonce, setRecenterNonce] = useState<number>(0);
  const [mapsApiKey, setMapsApiKey] = useState<string>(BUILD_TIME_MAPS_KEY);
  const [isResolvingMapsKey, setIsResolvingMapsKey] = useState<boolean>(!BUILD_TIME_MAPS_KEY);
  const [mapsLoadError, setMapsLoadError] = useState<boolean>(false);
  const [mapTypeId, setMapTypeId] = useState<'roadmap' | 'hybrid'>('hybrid');

  const resolveMapsKey = useCallback(() => {
    setIsResolvingMapsKey(true);
    setMapsLoadError(false);
    fetch('/api/maps-config', { cache: 'no-store' })
      .then(async (res) => {
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) return null;
        return res.json();
      })
      .then((data) => {
        const k = typeof data?.apiKey === 'string' ? data.apiKey.trim() : '';
        if (k) setMapsApiKey(k);
      })
      .catch(() => {})
      .finally(() => {
        setIsResolvingMapsKey(false);
      });
  }, []);

  useEffect(() => {
    if (mapsApiKey) return;
    resolveMapsKey();
  }, [mapsApiKey, resolveMapsKey]);
  const [focusUserNonce, setFocusUserNonce] = useState<number>(0);

  const [summaries, setSummaries] = useState<QueueRadarSnapshot[]>([]);
  const [loadingSummaries, setLoadingSummaries] = useState<boolean>(false);

  const [routeEnabled, setRouteEnabled] = useState<boolean>(false);
  const [routeInfo, setRouteInfo] = useState<{
    distanceText: string;
    durationText: string;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const unsub = subscribeToQueueRadar(selectedCanteen.id, (snap) => {
      setSnapshot(snap);
      onSnapshotUpdate?.(snap);
    });
    return unsub;
  }, [selectedCanteen.id, onSnapshotUpdate]);

  useEffect(() => {
    setRouteEnabled(false);
    setRouteInfo(null);
  }, [selectedCanteen.id]);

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

  useEffect(() => {
    const onPullRefresh = () => {
      void fetchQueueSnapshot(selectedCanteen.id).then((snap) => {
        if (snap) {
          setSnapshot(snap);
          onSnapshotUpdate?.(snap);
        }
      });
      if (subTab === 'comparateur') {
        void refreshSummaries();
      }
    };
    window.addEventListener('crou:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('crou:pull-refresh', onPullRefresh);
  }, [selectedCanteen.id, subTab, refreshSummaries, onSnapshotUpdate]);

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

  const handleRouteResult = useCallback(
    (info: { distanceText: string; durationText: string; error?: string } | null) => {
      setRouteInfo(info);
    },
    []
  );

  const hasLiveLocation = Boolean(userCoords && sharingActive);

  return (
    <section className="space-y-4 select-none">
      {/* Carte Radar plein écran (bord à bord sur mobile) */}
      <div
        className="-mx-4 -mt-5 sm:mx-0 sm:mt-0 overflow-hidden relative sm:rounded-[28px] border-b sm:border border-[var(--ios-border)] bg-[var(--ios-bg)] shadow-sm"
        data-ptr-ignore="true"
      >
        <div className="w-full h-[calc(100dvh-138px-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] min-h-[540px] sm:h-[78dvh] sm:min-h-[620px] sm:max-h-[820px] relative bg-[var(--ios-bg)]">
          {!mapsApiKey || mapsLoadError ? (
            <CampusRadarCanvas
              canteen={selectedCanteen}
              crowdLevel={snapshot?.crowdLevel || 'faible'}
              activeCount={snapshot?.activeCount ?? 0}
              markers={otherMarkers}
              userCoords={userCoords}
              sharingActive={sharingActive}
              insideCircle={Boolean(lastHeartbeat?.insideCircle)}
              distanceMeters={liveDistanceMeters}
              mapMode={mapTypeId === 'hybrid' ? 'satellite' : 'plan'}
            />
          ) : (
            <APIProvider
              apiKey={mapsApiKey}
              language="fr"
              region="CI"
              libraries={['marker', 'routes']}
              onError={() => setMapsLoadError(true)}
            >
              <GoogleMap
                mapId="DEMO_MAP_ID"
                defaultCenter={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                defaultZoom={18}
                mapTypeId={mapTypeId}
                gestureHandling="greedy"
                disableDefaultUI={false}
                streetViewControl={false}
                mapTypeControl={false}
                fullscreenControl={false}
                internalUsageAttributionIds={ATTRIBUTION_IDS}
                className="w-full h-full"
              >
                <MapCameraController
                  center={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                  recenterNonce={recenterNonce}
                  userPos={userCoords ? { lat: userCoords.lat, lng: userCoords.lng } : null}
                  focusUserNonce={focusUserNonce}
                  mapTypeId={mapTypeId}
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
                    title="Votre position"
                  >
                    <div className="relative flex items-center justify-center">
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
                  origin={userCoords ? { lat: userCoords.lat, lng: userCoords.lng } : null}
                  destination={{ lat: selectedCanteen.lat, lng: selectedCanteen.lng }}
                  enabled={routeEnabled}
                  onRouteResult={handleRouteResult}
                />
              </GoogleMap>
            </APIProvider>
          )}

          {/* Haut-gauche : Sélecteur Resto U + état Radar */}
          <div className="absolute top-3 left-3 max-w-[calc(100%-76px)] pointer-events-auto z-10">
            <div className="rounded-[18px] bg-white/92 dark:bg-[#1c1c1e]/92 backdrop-blur-md border border-black/10 dark:border-white/15 shadow-lg px-3 py-2">
              <select
                aria-label="Choisir le Resto U"
                value={selectedCanteen.id}
                onChange={(e) => {
                  const found = canteens.find((c) => c.id === e.target.value);
                  if (found) {
                    triggerHaptic('light');
                    onSelectCanteen(found);
                  }
                }}
                className="w-full max-w-[230px] sm:max-w-[280px] bg-transparent text-[13.5px] font-extrabold text-[var(--ios-fg)] focus:outline-none truncate cursor-pointer"
              >
                {canteens.map((c) => (
                  <option key={c.id} value={c.id} className="text-[#1d1d1f] bg-white">
                    {c.name}
                  </option>
                ))}
              </select>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-bold text-[var(--ios-fg-secondary)] whitespace-nowrap">
                <span className="text-emerald-600 dark:text-emerald-400">Ouvert</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    snapshot?.crowdLevel === 'eleve'
                      ? 'text-red-500'
                      : snapshot?.crowdLevel === 'moyen'
                        ? 'text-amber-500'
                        : 'text-emerald-600 dark:text-emerald-400'
                  }
                >
                  {crowdStyle.label}
                </span>
                <span aria-hidden="true">·</span>
                <span>65 m</span>
              </div>
            </div>
          </div>

          {/* Haut-droite : Barre verticale de contrôles carte */}
          <div className="absolute top-3 right-3 pointer-events-auto z-10">
            <div className="rounded-[18px] overflow-hidden bg-white/92 dark:bg-[#1c1c1e]/92 backdrop-blur-md border border-black/10 dark:border-white/15 shadow-lg divide-y divide-black/10 dark:divide-white/12 flex flex-col">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setRecenterNonce((n) => n + 1);
                }}
                aria-label="Centrer sur la zone 65 m"
                title="Centrer sur la zone 65 m"
                className="ios-btn-spring w-11 h-11 flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <Crosshair className="w-5 h-5 text-[#ea580c]" />
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setMapTypeId((prev) => (prev === 'hybrid' ? 'roadmap' : 'hybrid'));
                }}
                aria-label="Basculer entre vue Plan et vue Satellite"
                title={mapTypeId === 'hybrid' ? 'Passer en vue Plan' : 'Passer en vue Satellite'}
                className="ios-btn-spring w-11 h-11 flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <Layers className="w-5 h-5 text-[var(--ios-fg)]" />
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  if (hasLiveLocation) {
                    setFocusUserNonce((n) => n + 1);
                  } else {
                    openConsentModal();
                  }
                }}
                aria-label={hasLiveLocation ? 'Recentrer sur ma position' : 'Partager ma position'}
                title={hasLiveLocation ? 'Ma position' : 'Activer ma position'}
                className="ios-btn-spring w-11 h-11 flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <LocateFixed
                  className={`w-5 h-5 ${hasLiveLocation ? 'text-sky-500' : 'text-[var(--ios-fg)]'}`}
                />
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  if (!hasLiveLocation) {
                    setSubTab('itineraire');
                    openConsentModal();
                  } else {
                    setRouteEnabled((prev) => !prev);
                  }
                }}
                aria-label={routeEnabled ? 'Masquer le trajet à pied' : 'Voir le trajet à pied'}
                title={routeEnabled ? 'Masquer le trajet' : 'Trajet à pied'}
                className={`ios-btn-spring w-11 h-11 flex items-center justify-center transition-colors ${
                  routeEnabled
                    ? 'bg-[#ea580c] text-white'
                    : 'hover:bg-black/5 dark:hover:bg-white/10 text-[var(--ios-fg)]'
                }`}
              >
                <Footprints className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Bas de carte : Bandeau flottant KPIs + légende */}
          <div className="absolute bottom-3 left-3 right-3 pointer-events-auto z-10">
            <div className="rounded-[20px] bg-white/92 dark:bg-[#1c1c1e]/92 backdrop-blur-md border border-black/10 dark:border-white/15 shadow-xl px-3.5 py-2.5">
              <div className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/25 mx-auto mb-2" aria-hidden="true" />

              <div className="grid grid-cols-3 divide-x divide-black/10 dark:divide-white/12 text-center">
                <div className="px-1">
                  <div className="flex items-center justify-center gap-1 text-[11px] font-bold text-[var(--ios-fg-secondary)]">
                    <Users className="w-3 h-3 text-[#ea580c]" />
                    <span>En file</span>
                  </div>
                  <p className="text-[18px] font-black leading-tight mt-0.5 tabular-nums">
                    {snapshot ? <AnimatedNumber value={snapshot.activeCount} /> : '—'}
                  </p>
                </div>

                <div className="px-1">
                  <div className="flex items-center justify-center gap-1 text-[11px] font-bold text-[var(--ios-fg-secondary)]">
                    <Timer className="w-3 h-3 text-[#ea580c]" />
                    <span>Attente</span>
                  </div>
                  <p className="text-[18px] font-black leading-tight mt-0.5 tabular-nums">
                    {snapshot
                      ? snapshot.activeCount === 0
                        ? '0 min'
                        : `~${snapshot.estimatedWaitMinutes} m`
                      : '—'}
                  </p>
                </div>

                <div className="px-1">
                  <div className="flex items-center justify-center gap-1 text-[11px] font-bold text-[var(--ios-fg-secondary)]">
                    <Radio className="w-3 h-3 text-[#ea580c]" />
                    <span>Passage</span>
                  </div>
                  <p className="text-[18px] font-black leading-tight mt-0.5 tabular-nums">
                    {snapshot && snapshot.scansPerMinute > 0 ? `${snapshot.scansPerMinute}/m` : 'Calme'}
                  </p>
                </div>
              </div>

              {routeEnabled && routeInfo && (
                <div className="mt-2 pt-2 border-t border-black/10 dark:border-white/12 flex items-center justify-between gap-2 text-[11.5px] font-bold">
                  {routeInfo.error ? (
                    <span className="text-amber-500 truncate">{routeInfo.error}</span>
                  ) : (
                    <>
                      <span className="text-[var(--ios-fg-secondary)]">Trajet à pied</span>
                      <span className="text-[#ea580c] tabular-nums">
                        {routeInfo.distanceText} · {routeInfo.durationText}
                      </span>
                    </>
                  )}
                </div>
              )}

              <div className="mt-2 pt-1.5 border-t border-black/8 dark:border-white/10 flex items-center justify-between gap-2 text-[11px] text-[var(--ios-fg-secondary)] font-semibold">
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#ea580c] inline-block" />
                    En file (65 m)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-sky-500 inline-block" />
                    Vous
                  </span>
                </div>
                <span className="truncate">
                  {snapshot && snapshot.activeCount === 0 ? 'Aucune attente · 65 m' : 'Rayon : 65 m'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 3 rubriques simples */}
      <div className="grid grid-cols-3 gap-1.5 p-1.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[18px]">
        {(
          [
            { id: 'presence', label: 'Ma position', icon: Radio },
            { id: 'comparateur', label: 'Restos U', icon: Users },
            { id: 'itineraire', label: 'Trajet', icon: Footprints },
          ] as Array<{ id: RadarSubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <motion.button
              key={item.id}
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={spring.snappy}
              onClick={() => {
                triggerHaptic('light');
                setSubTab(item.id);
              }}
              className={`relative min-h-[42px] px-2 rounded-[13px] text-[13px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
                active
                  ? 'text-white'
                  : 'text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)]'
              }`}
            >
              {active && (
                <TabPill layoutId="radar-subtab-pill" className="bg-[#ea580c] rounded-[13px] shadow-xs" />
              )}
              <Icon className="w-4 h-4 flex-shrink-0 relative z-10" />
              <span className="truncate relative z-10">{item.label}</span>
            </motion.button>
          );
        })}
      </div>

      <SwapPresence contentKey={subTab}>
      {/* Rubrique 1 : Ma position */}
      {subTab === 'presence' && (
        <div className="ios-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[16px] font-extrabold flex items-center gap-2">
              <MapPin className="w-4 h-4 text-[#ea580c]" />
              <span>Ma position</span>
            </h2>
            <span
              className={`px-3 py-1 rounded-full text-[12px] font-extrabold border ${
                sharingActive
                  ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
                  : 'bg-[var(--ios-bg)] text-[var(--ios-fg-secondary)] border-[var(--ios-border)]'
              }`}
            >
              {sharingActive ? 'Activée' : 'Désactivée'}
            </span>
          </div>

          {gpsError && (
            <div className="p-3.5 rounded-[18px] bg-red-500/10 border border-red-500/25 text-red-400 text-[12.5px] space-y-2">
              <div className="font-bold flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-red-500" />
                <span>{gpsError}</span>
              </div>
              {gpsPermissionDenied && (
                <p className="text-[12px] text-[var(--ios-fg-secondary)] pl-6 leading-relaxed">
                  iPhone : touchez <strong className="text-[var(--ios-fg)]">aA</strong> → <strong className="text-[var(--ios-fg)]">Réglages du site web</strong> → <strong className="text-[var(--ios-fg)]">Position</strong> → <strong className="text-[var(--ios-fg)]">Autoriser</strong>.
                </p>
              )}
            </div>
          )}

          {sharingActive && userCoords ? (
            <div className="space-y-3">
              <div
                className={`p-4 rounded-[18px] border space-y-1.5 ${
                  lastHeartbeat?.insideCircle
                    ? 'bg-emerald-500/10 border-emerald-500/30'
                    : 'bg-sky-500/10 border-sky-500/30'
                }`}
              >
                <div className="flex items-center gap-2 font-extrabold text-[14px]">
                  {lastHeartbeat?.insideCircle ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                      <span>Vous êtes dans le cercle de 65 m</span>
                    </>
                  ) : (
                    <>
                      <Compass className="w-4 h-4 text-sky-500 flex-shrink-0" />
                      <span>
                        À {liveDistanceMeters !== null ? formatDistance(liveDistanceMeters) : '…'} du Resto U
                      </span>
                    </>
                  )}
                </div>
                <p className="text-[12.5px] text-[var(--ios-fg-secondary)]">
                  {lastHeartbeat?.insideCircle
                    ? 'Votre présence anonyme est visible sur le radar.'
                    : lastHeartbeat?.outsideReason === 'low_accuracy'
                      ? 'Position approximative : placez-vous dans un espace dégagé.'
                      : 'Hors du périmètre : votre position reste privée.'}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('medium');
                  void stopGpsSharing(false);
                }}
                className="ios-btn-spring w-full min-h-[46px] px-4 rounded-[16px] bg-red-500/12 border border-red-500/30 text-red-500 font-extrabold text-[14px]"
              >
                Arrêter le partage
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('medium');
                openConsentModal();
              }}
              className="ios-btn-spring w-full min-h-[48px] px-4 rounded-[16px] bg-[#ea580c] text-white font-extrabold text-[14.5px] shadow-lg shadow-[#ea580c]/25 flex items-center justify-center gap-2"
            >
              <Radio className="w-4 h-4" />
              <span>Partager ma position</span>
            </button>
          )}
        </div>
      )}

      {/* Rubrique 2 : Restos U */}
      {subTab === 'comparateur' && (
        <div className="ios-card p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-extrabold">Restaurants UPGC</h2>
              <p className="text-[12.5px] text-[var(--ios-fg-secondary)]">
                Choisissez le restaurant le plus fluide.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                void refreshSummaries();
              }}
              aria-label="Actualiser"
              className="hidden sm:flex ios-btn-spring w-9 h-9 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] items-center justify-center"
            >
              <RefreshCw className={`w-4 h-4 ${loadingSummaries ? 'animate-spin text-[#ea580c]' : ''}`} />
            </button>
          </div>

          <div className="space-y-2">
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
                  className={`ios-btn-spring w-full p-3.5 rounded-[16px] border text-left flex items-center justify-between gap-3 transition-colors ${
                    isSelected
                      ? 'bg-[#ea580c]/10 border-[#ea580c]/50'
                      : 'bg-[var(--ios-bg)] border-[var(--ios-border)]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-extrabold truncate">{c.name}</p>
                    <p className="text-[12px] text-[var(--ios-fg-secondary)] truncate">{c.city}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="text-[14px] font-black tabular-nums">{count} pers.</p>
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

      {/* Rubrique 3 : Trajet à pied */}
      {subTab === 'itineraire' && (
        <div className="ios-card p-5 space-y-3.5">
          <div>
            <h2 className="text-[16px] font-extrabold flex items-center gap-2">
              <Navigation className="w-4 h-4 text-[#ea580c]" />
              <span>Trajet à pied</span>
            </h2>
            <p className="text-[12.5px] text-[var(--ios-fg-secondary)] mt-0.5">
              Distance et temps de marche jusqu’au Resto U.
            </p>
          </div>

          {!userCoords || !sharingActive ? (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('medium');
                openConsentModal();
              }}
              className="ios-btn-spring w-full min-h-[46px] px-4 rounded-[16px] bg-[#ea580c] text-white font-bold text-[14px] flex items-center justify-center gap-2"
            >
              <LocateFixed className="w-4 h-4" />
              <span>Autoriser ma position</span>
            </button>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('medium');
                  setRouteEnabled((prev) => !prev);
                }}
                className={`ios-btn-spring w-full min-h-[46px] px-4 rounded-[16px] font-extrabold text-[14px] flex items-center justify-center gap-2 ${
                  routeEnabled
                    ? 'bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)]'
                    : 'bg-[#ea580c] text-white shadow-lg shadow-[#ea580c]/25'
                }`}
              >
                <Footprints className="w-4 h-4" />
                <span>{routeEnabled ? 'Masquer le trajet' : 'Voir le trajet à pied'}</span>
              </button>

              {routeInfo && (
                <div className="p-3.5 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)]">
                  {routeInfo.error ? (
                    <p className="text-[13px] font-semibold text-amber-500">{routeInfo.error}</p>
                  ) : (
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="text-[11.5px] font-bold text-[var(--ios-fg-secondary)]">Distance</p>
                        <p className="text-[19px] font-black">{routeInfo.distanceText}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-[11.5px] font-bold text-[var(--ios-fg-secondary)]">À pied</p>
                        <p className="text-[19px] font-black text-[#ea580c]">{routeInfo.durationText}</p>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      </SwapPresence>
    </section>
  );
};
