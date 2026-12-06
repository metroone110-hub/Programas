import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  Camera,
  AlertOctagon,
  Volume2,
  VolumeX,
  RefreshCw,
  Scan,
  Search,
  Check,
  X,
  Zap,
  ZapOff,
  Bell,
  ZoomIn,
  Loader2,
  SwitchCamera,
  SmartphoneNfc,
  Users,
  MapPin,
} from 'lucide-react';
import jsQR from 'jsqr';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import zxingWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { MealTicket } from '../types';
import { verifyTurnstileTicket, registerTurnstileP2pSession, StudentCoordinates, WaveEntry } from '../services/studentAuth';
import { subscribeLiveEvents } from '../services/liveSync';
import { recordMealValidatedInLedger } from '../services/dailyLedger';
import { sendTurnstileScanPing } from '../services/queueRadar';
import { soundSynthesizer } from '../utils/audioFeedback';
import { scanTicketWithGeminiAI } from '../utils/aiTicketScanner';
import { isWebNfcSupported, isIosDevice, startNfcTicketListener } from '../utils/webNfc';
import { UserAvatar } from './UserAvatar';

interface Props {
  onTicketValidated?: (ticket: MealTicket) => void;
  onRefreshStats?: () => void;
}

type CameraLifecycleState = 'idle' | 'starting' | 'live' | 'reconnecting' | 'error';

const ROI_SIZE = 540;
const FULL_FRAME_MAX = 640;
const MIN_SCAN_INTERVAL_MS = 80;
const WORKER_STALL_MS = 1400;
const VALIDATION_TIMEOUT_MS = 9000;
const RESUME_SETTLE_MS = 450;
const SAME_TICKET_ABSENCE_FRAMES = 6;
const SAME_TICKET_MIN_WAIT_MS = 2400;
const STREAM_RELEASE_COOLDOWN_MS = 380;
const FRAME_STALL_RECOVER_MS = 3400;
const MAX_AUTO_RECOVERIES = 3;

const ZXING_OPTIONS: ReaderOptions = {
  formats: ['QRCode', 'MicroQRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  binarizer: 'LocalAverage',
  maxNumberOfSymbols: 1,
};

let mainThreadWasmReady = false;
let mainThreadWasmPromise: Promise<boolean> | null = null;

function resolveWasmUrl(): string {
  try {
    if (typeof window !== 'undefined') {
      return new URL(zxingWasmUrl, window.location.origin).href;
    }
  } catch {}
  return zxingWasmUrl;
}

async function ensureMainThreadZXing(): Promise<boolean> {
  if (mainThreadWasmReady) return true;
  if (mainThreadWasmPromise) return mainThreadWasmPromise;
  const target = resolveWasmUrl();
  mainThreadWasmPromise = (async () => {
    try {
      await prepareZXingModule({
        overrides: {
          locateFile: (path: string, prefix: string) =>
            path.endsWith('.wasm') ? target : `${prefix}${path}`,
        },
        fireImmediately: true,
      });
      mainThreadWasmReady = true;
      return true;
    } catch {
      mainThreadWasmReady = false;
      return false;
    }
  })();
  return mainThreadWasmPromise;
}

function isStreamHealthy(stream: MediaStream | null): boolean {
  if (!stream || !stream.active) return false;
  const tracks = stream.getVideoTracks();
  return tracks.some((t) => t.readyState === 'live' && t.enabled);
}

function extractTicketSerial(rawText: string): string {
  let ticketNum = (rawText || '').trim();
  if (!ticketNum) return '';

  if (ticketNum.startsWith('P3|')) {
    const parts = ticketNum.split('|');
    if (parts[1]) ticketNum = parts[1].trim();
  } else if (ticketNum.startsWith('{') || ticketNum.includes('"tkt"') || ticketNum.includes('"app"')) {
    try {
      const parsed = JSON.parse(ticketNum);
      if (parsed.tkt || parsed.ticketNumber) ticketNum = String(parsed.tkt || parsed.ticketNumber);
    } catch {
      const match = ticketNum.match(/"tkt"\s*:\s*"([^"]+)"/);
      if (match) ticketNum = match[1];
    }
  } else if (ticketNum.includes('tkt=')) {
    try {
      const url = new URL(ticketNum.startsWith('http') ? ticketNum : `https://${ticketNum}`);
      ticketNum = url.searchParams.get('tkt') || ticketNum;
    } catch {
      const match = ticketNum.match(/tkt=([A-Za-z0-9-_]+)/);
      if (match) ticketNum = match[1];
    }
  } else if (/^\d{6,7}$/.test(ticketNum)) {
    ticketNum = `CROUK-2026-${ticketNum}`;
  }

  const serialMatch = ticketNum.match(/CROUK-\d{4}-\d{6}/i);
  return serialMatch ? serialMatch[0].toUpperCase() : ticketNum.toUpperCase();
}

export const TurnstileWaveScanner: React.FC<Props> = ({
  onTicketValidated,
  onRefreshStats,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const animationFrameId = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const workerBusyRef = useRef<boolean>(false);
  const workerDispatchedAtRef = useRef<number>(0);
  const jobIdRef = useRef<number>(0);
  const loopEpochRef = useRef<number>(0);
  const cameraOpenSeqRef = useRef<number>(0);
  const isProcessingRef = useRef<boolean>(false);
  const isStartingCameraRef = useRef<boolean>(false);
  const activeValidationIdRef = useRef<number>(0);
  const lastVideoFrameAtRef = useRef<number>(0);
  const lastVideoTimeRef = useRef<number>(-1);
  const streamStartedAtRef = useRef<number>(0);
  const autoRecoveryCountRef = useRef<number>(0);
  const preferredDeviceIdRef = useRef<string | null>(null);
  const lastDecodedRef = useRef<{ value: string; serial: string; at: number }>({
    value: '',
    serial: '',
    at: 0,
  });
  const lastCompletedTicketRef = useRef<{ raw: string; serial: string } | null>(null);
  const resumedAtRef = useRef<number>(0);
  const scanBlockedUntilRef = useRef<number>(0);
  const cleanEmptyScansRef = useRef<number>(0);
  const torchNoticeTimerRef = useRef<number | null>(null);
  const zoomLevelRef = useRef<1 | 1.5 | 2>(1);

  const [isWaveModalOpen, setIsWaveModalOpen] = useState<boolean>(false);
  const [waveTab, setWaveTab] = useState<'scan' | 'nfc' | 'manual'>('scan');
  const [videoInstanceKey, setVideoInstanceKey] = useState<number>(1);

  const nfcSupported = isWebNfcSupported();
  const iosDevice = isIosDevice();
  const nfcStopRef = useRef<(() => void) | null>(null);
  const nfcStartingRef = useRef<boolean>(false);
  const lastNfcTapRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const [nfcListening, setNfcListening] = useState<boolean>(false);
  const [nfcStatusMsg, setNfcStatusMsg] = useState<string | null>(null);
  const [p2pSessionCode, setP2pSessionCode] = useState<string>(() => String(Math.floor(1000 + Math.random() * 9000)));
  const [p2pSessionActive, setP2pSessionActive] = useState<boolean>(false);
  const [waveTargetCount, setWaveTargetCount] = useState<number>(10);
  const [waveStrictGeo, setWaveStrictGeo] = useState<boolean>(true);
  const [waveEntries, setWaveEntries] = useState<WaveEntry[]>([]);
  const adminCoordsRef = useRef<{ lat: number; lng: number } | null>(null);
  const onRefreshStatsRef = useRef(onRefreshStats);
  onRefreshStatsRef.current = onRefreshStats;
  const waveTargetCountRef = useRef(waveTargetCount);
  waveTargetCountRef.current = waveTargetCount;
  const waveStrictGeoRef = useRef(waveStrictGeo);
  waveStrictGeoRef.current = waveStrictGeo;
  const lastWaveCountRef = useRef<number>(0);

  const [cameraStatus, setCameraStatus] = useState<CameraLifecycleState>('idle');
  const [isCameraActive, setIsCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [availableCameras, setAvailableCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [torchNotice, setTorchNotice] = useState<string | null>(null);
  const [zoomLevel, setZoomLevel] = useState<1 | 1.5 | 2>(1);
  const [isPhotoAnalyzing, setIsPhotoAnalyzing] = useState<boolean>(false);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [qrLockedFlash, setQrLockedFlash] = useState<boolean>(false);
  const [sessionValidCount, setSessionValidCount] = useState<number>(0);
  const [needsTapToResume, setNeedsTapToResume] = useState<boolean>(false);

  const [manualCode, setManualCode] = useState<string>('');

  const [verdict, setVerdict] = useState<{
    status: 'idle' | 'valid' | 'used' | 'invalid' | 'fraud_detected';
    qrExpired?: boolean;
    message: string;
    ticket?: MealTicket;
    studentCoordinates?: StudentCoordinates;
    time?: string;
  }>({
    status: 'idle',
    message: '',
  });

  const processDecodedTicketRef = useRef<(rawText: string, source?: 'camera' | 'manual' | 'photo' | 'nfc') => void>(() => {});

  useEffect(() => {
    zoomLevelRef.current = zoomLevel;
  }, [zoomLevel]);

  const clearScanCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const disposeWorker = useCallback(() => {
    workerBusyRef.current = false;
    workerDispatchedAtRef.current = 0;
    if (workerRef.current) {
      try {
        workerRef.current.terminate();
      } catch {}
      workerRef.current = null;
    }
  }, []);

  const stopStreamTracks = useCallback((stream: MediaStream | null) => {
    if (!stream) return;
    stream.getTracks().forEach((t) => {
      try {
        const caps: any = typeof t.getCapabilities === 'function' ? t.getCapabilities() : null;
        if (caps?.torch && typeof t.applyConstraints === 'function') {
          t.applyConstraints({ advanced: [{ torch: false } as any] }).catch(() => {});
        }
      } catch {}
      try {
        t.onended = null;
        t.onmute = null;
        t.onunmute = null;
        t.stop();
      } catch {}
    });
  }, []);

  const stopCamera = useCallback(() => {
    cameraOpenSeqRef.current++;
    loopEpochRef.current++;
    if (animationFrameId.current) {
      cancelAnimationFrame(animationFrameId.current);
      animationFrameId.current = null;
    }
    if (torchNoticeTimerRef.current) {
      window.clearTimeout(torchNoticeTimerRef.current);
      torchNoticeTimerRef.current = null;
    }
    stopStreamTracks(streamRef.current);
    streamRef.current = null;

    if (videoRef.current) {
      try {
        videoRef.current.onloadedmetadata = null;
        videoRef.current.onloadeddata = null;
        videoRef.current.oncanplay = null;
        videoRef.current.pause();
      } catch {}
      videoRef.current.srcObject = null;
    }

    disposeWorker();
    clearScanCanvas();
    isProcessingRef.current = false;
    isStartingCameraRef.current = false;
    lastVideoFrameAtRef.current = 0;
    lastVideoTimeRef.current = -1;
    streamStartedAtRef.current = 0;
    autoRecoveryCountRef.current = 0;
    lastCompletedTicketRef.current = null;
    cleanEmptyScansRef.current = 0;
    setIsValidating(false);
    setQrLockedFlash(false);
    setIsCameraActive(false);
    setCameraStatus('idle');
    setNeedsTapToResume(false);
    setTorchOn(false);
    setTorchNotice(null);
  }, [clearScanCanvas, disposeWorker, stopStreamTracks]);

  const stopNfcListener = useCallback(() => {
    nfcStartingRef.current = false;
    if (nfcStopRef.current) {
      try {
        nfcStopRef.current();
      } catch {}
      nfcStopRef.current = null;
    }
    setNfcListening(false);
  }, []);

  const startNfcListener = useCallback(async () => {
    if (!nfcSupported) {
      setNfcStatusMsg(
        iosDevice
          ? 'Web NFC indisponible sur iPhone/iPad (utilisez Android Chrome ou le scanner QR).'
          : 'Web NFC nécessite Android avec Google Chrome.'
      );
      return;
    }
    if (nfcStopRef.current || nfcStartingRef.current) return;
    nfcStartingRef.current = true;
    setNfcStatusMsg(null);
    soundSynthesizer.unlockAudio();

    try {
      const controller = await startNfcTicketListener(
        (tag) => {
          if (isProcessingRef.current) return;
          const now = Date.now();
          const tapKey = tag.serialNumber || tag.rawText;
          if (tapKey && tapKey === lastNfcTapRef.current.key && now - lastNfcTapRef.current.at < 2600) {
            return;
          }
          lastNfcTapRef.current = { key: tapKey, at: now };
          setNfcStatusMsg(null);
          const hasKnownPayload =
            Boolean(tag.badgeMatricule) ||
            /CROUK-|\bP3\||"tkt"|tkt=|MAT:|BADGE:|badge_mat=/i.test(tag.rawText || '');
          const payloadToVerify = hasKnownPayload
            ? tag.rawText
            : tag.serialNumber
            ? `NFCUID:${tag.serialNumber.toUpperCase()}`
            : tag.rawText;
          if (payloadToVerify) {
            processDecodedTicketRef.current(payloadToVerify, 'nfc');
          }
        },
        (errMsg) => {
          setNfcStatusMsg(errMsg);
        }
      );
      nfcStopRef.current = controller.stop;
      setNfcListening(true);
    } catch (err: any) {
      setNfcListening(false);
      setNfcStatusMsg(err?.message || 'Lecteur NFC indisponible.');
    } finally {
      nfcStartingRef.current = false;
    }
  }, [nfcSupported, iosDevice]);

  const attachStreamToVideo = useCallback(
    (videoEl: HTMLVideoElement | null, stream: MediaStream | null) => {
      if (!videoEl || !stream) return;
      try {
        videoEl.muted = true;
        videoEl.defaultMuted = true;
        videoEl.playsInline = true;
        videoEl.autoplay = true;
        videoEl.setAttribute('playsinline', 'true');
        videoEl.setAttribute('webkit-playsinline', 'true');
        videoEl.setAttribute('muted', 'true');
        videoEl.setAttribute('autoplay', 'true');

        if (videoEl.srcObject !== stream) {
          videoEl.srcObject = stream;
        }

        const markFrameAlive = () => {
          if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0 && !videoEl.paused) {
            lastVideoFrameAtRef.current = Date.now();
            setCameraStatus('live');
            setNeedsTapToResume(false);
          }
        };

        const tryPlay = () => {
          const p = videoEl.play();
          if (p && typeof p.then === 'function') {
            p.then(markFrameAlive).catch((err: any) => {
              if (err?.name === 'NotAllowedError') {
                setNeedsTapToResume(true);
              }
            });
          } else {
            markFrameAlive();
          }
        };

        videoEl.onloadedmetadata = tryPlay;
        videoEl.onloadeddata = tryPlay;
        videoEl.oncanplay = tryPlay;
        tryPlay();
      } catch (e) {
        console.warn('attachStreamToVideo notice:', e);
      }
    },
    []
  );

  const refreshVideoDevices = useCallback(async (currentTrack?: MediaStreamTrack) => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videos = devices.filter((d) => d.kind === 'videoinput');
      setAvailableCameras(videos);
      const trackDeviceId = currentTrack?.getSettings?.().deviceId || null;
      if (trackDeviceId) {
        setActiveDeviceId(trackDeviceId);
        preferredDeviceIdRef.current = trackDeviceId;
      }
    } catch {}
  }, []);

  // Safe hardware zoom sync (optional capability; CSS + ROI crop guarantees smooth zoom everywhere)
  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return;
    try {
      const caps: any = track.getCapabilities();
      if (caps && caps.zoom && typeof caps.zoom.max === 'number') {
        const target = Math.min(caps.zoom.max, Math.max(caps.zoom.min || 1, zoomLevel));
        track.applyConstraints({ advanced: [{ zoom: target } as any] }).catch(() => {});
      }
    } catch {}
  }, [zoomLevel]);

  const startCamera = useCallback(
    async (options?: { isRecovery?: boolean; deviceId?: string }) => {
      if (isStartingCameraRef.current) return;
      isStartingCameraRef.current = true;
      const openSeq = ++cameraOpenSeqRef.current;

      if (!options?.isRecovery) {
        autoRecoveryCountRef.current = 0;
      }
      if (options?.deviceId) {
        preferredDeviceIdRef.current = options.deviceId;
      }

      // Open modal & mount fresh <video> IMMEDIATELY inside user gesture tick
      const resetStateForOpen = () => {
        setVideoInstanceKey((k) => k + 1);
        setIsWaveModalOpen(true);
        setWaveTab('scan');
        setCameraError(null);
        setCameraStatus(options?.isRecovery ? 'reconnecting' : 'starting');
        setNeedsTapToResume(false);
        if (!options?.isRecovery) {
          setVerdict({ status: 'idle', message: '' });
          setIsValidating(false);
          setQrLockedFlash(false);
          isProcessingRef.current = false;
          lastCompletedTicketRef.current = null;
          cleanEmptyScansRef.current = 0;
        }
      };
      try {
        flushSync(resetStateForOpen);
      } catch {
        resetStateForOpen();
      }

      lastVideoFrameAtRef.current = 0;
      lastVideoTimeRef.current = -1;
      streamStartedAtRef.current = Date.now();
      scanBlockedUntilRef.current = Date.now() + 260;
      clearScanCanvas();
      soundSynthesizer.unlockAudio();

      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error("La caméra n'est pas prise en charge par ce navigateur.");
        }

        if (streamRef.current) {
          stopStreamTracks(streamRef.current);
          streamRef.current = null;
          if (videoRef.current) {
            videoRef.current.srcObject = null;
          }
          // Let Android Camera2 HAL / iOS AVFoundation finish closing the hardware sensor
          await new Promise((r) => setTimeout(r, STREAM_RELEASE_COOLDOWN_MS));
        }

        if (openSeq !== cameraOpenSeqRef.current) return;

        const chosenDeviceId = options?.deviceId || preferredDeviceIdRef.current;
        const constraintsToTry: MediaStreamConstraints[] = [];

        if (chosenDeviceId) {
          constraintsToTry.push({
            video: {
              deviceId: { exact: chosenDeviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
          constraintsToTry.push({
            video: { deviceId: { exact: chosenDeviceId } },
            audio: false,
          });
        }

        constraintsToTry.push(
          {
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          },
          {
            video: {
              facingMode: 'environment',
            },
            audio: false,
          },
          {
            video: true,
            audio: false,
          }
        );

        let stream: MediaStream | null = null;
        let lastErr: any = null;

        for (const c of constraintsToTry) {
          if (openSeq !== cameraOpenSeqRef.current) {
            if (stream) stopStreamTracks(stream);
            return;
          }
          try {
            stream = await navigator.mediaDevices.getUserMedia(c);
            if (stream && isStreamHealthy(stream)) break;
            if (stream) {
              stopStreamTracks(stream);
              stream = null;
            }
          } catch (e) {
            lastErr = e;
            // Clear stale deviceId if user switched phones or browser rotated IDs
            if (chosenDeviceId && preferredDeviceIdRef.current === chosenDeviceId) {
              preferredDeviceIdRef.current = null;
            }
          }
        }

        if (openSeq !== cameraOpenSeqRef.current) {
          if (stream) stopStreamTracks(stream);
          return;
        }

        if (!stream) {
          throw lastErr || new Error("Impossible d'accéder à la caméra.");
        }

        const track = stream.getVideoTracks()[0];
        if (track) {
          // Request continuous autofocus smoothly when supported
          try {
            const caps: any = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
            if (caps?.focusMode && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] }).catch(() => {});
            }
          } catch {}

          track.onended = () => {
            if (openSeq !== cameraOpenSeqRef.current) return;
            setCameraStatus('reconnecting');
            setNeedsTapToResume(true);
          };
          track.onmute = () => {
            if (openSeq !== cameraOpenSeqRef.current) return;
            // Wait briefly before flagging; OS briefly mutes during camera focus or permission prompt
            window.setTimeout(() => {
              if (openSeq !== cameraOpenSeqRef.current) return;
              if (track.muted && track.readyState === 'live') {
                setCameraStatus('reconnecting');
              }
            }, 900);
          };
          track.onunmute = () => {
            if (openSeq !== cameraOpenSeqRef.current) return;
            if (videoRef.current && streamRef.current) {
              attachStreamToVideo(videoRef.current, streamRef.current);
            }
          };
        }

        streamRef.current = stream;
        streamStartedAtRef.current = Date.now();
        setTorchOn(false);
        setIsCameraActive(true);
        void refreshVideoDevices(track);

        if (videoRef.current) {
          attachStreamToVideo(videoRef.current, stream);
        }
      } catch (err: any) {
        if (openSeq !== cameraOpenSeqRef.current) return;
        console.warn('Camera error:', err);
        setIsCameraActive(false);
        setCameraStatus('error');
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          setCameraError(
            'Accès à la caméra refusé. Autorisez la caméra dans les réglages du navigateur pour utiliser le scanner.'
          );
        } else {
          setCameraError(err?.message || "Impossible d'activer la caméra.");
        }
      } finally {
        isStartingCameraRef.current = false;
      }
    },
    [attachStreamToVideo, clearScanCanvas, refreshVideoDevices, stopStreamTracks]
  );

  // Ensure portal <video> always receives the active stream once mounted
  useEffect(() => {
    if (isWaveModalOpen && streamRef.current && videoRef.current) {
      if (videoRef.current.srcObject !== streamRef.current || videoRef.current.paused) {
        attachStreamToVideo(videoRef.current, streamRef.current);
      }
    }
  }, [isWaveModalOpen, isCameraActive, waveTab, attachStreamToVideo]);

  // Real frame heartbeat via requestVideoFrameCallback (zero pixel-brightness false alarms!)
  useEffect(() => {
    const v = videoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    }) | null;
    if (!isWaveModalOpen || !isCameraActive || !v) return;

    let cancelled = false;
    let rvfcId: number | null = null;

    if (typeof v.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (cancelled) return;
        lastVideoFrameAtRef.current = Date.now();
        if (v.videoWidth > 0 && v.videoHeight > 0) {
          setCameraStatus((prev) => (prev === 'live' ? prev : 'live'));
          setNeedsTapToResume(false);
          autoRecoveryCountRef.current = 0;
        }
        rvfcId = v.requestVideoFrameCallback!(onFrame);
      };
      rvfcId = v.requestVideoFrameCallback(onFrame);
    }

    return () => {
      cancelled = true;
      if (rvfcId !== null && typeof v.cancelVideoFrameCallback === 'function') {
        try {
          v.cancelVideoFrameCallback(rvfcId);
        } catch {}
      }
    };
  }, [isWaveModalOpen, isCameraActive]);

  // Gentle Continuous Keep-Alive & Hardware Stall Guard (replaces destructive 2.2s brightness kill)
  useEffect(() => {
    if (!isWaveModalOpen || waveTab !== 'scan') return;

    const interval = window.setInterval(() => {
      if (isStartingCameraRef.current || document.visibilityState !== 'visible') return;
      const v = videoRef.current;
      const s = streamRef.current;
      const track = s?.getVideoTracks()?.[0];

      // If stream exists and is healthy, gently ensure <video> keeps playing (even in background behind verdict)
      if (v && s && isStreamHealthy(s)) {
        if (v.srcObject !== s) {
          attachStreamToVideo(v, s);
          return;
        }
        if (v.paused) {
          v.play().catch((err: any) => {
            if (err?.name === 'NotAllowedError') {
              setNeedsTapToResume(true);
            }
          });
        }
        if (v.currentTime !== lastVideoTimeRef.current && v.videoWidth > 0) {
          lastVideoTimeRef.current = v.currentTime;
          lastVideoFrameAtRef.current = Date.now();
          if (!track?.muted) {
            setCameraStatus((prev) => (prev === 'live' ? prev : 'live'));
            setNeedsTapToResume(false);
            autoRecoveryCountRef.current = 0;
          }
        }
      }

      if (verdict.status !== 'idle' || isValidating) return;

      const now = Date.now();
      const sinceStart = now - streamStartedAtRef.current;
      const sinceLastFrame = lastVideoFrameAtRef.current > 0 ? now - lastVideoFrameAtRef.current : sinceStart;
      const trackDead = !isStreamHealthy(s) || Boolean(track?.muted && sinceStart > 2200);
      const stalledFrames = !v || v.videoWidth === 0 || sinceLastFrame > FRAME_STALL_RECOVER_MS;

      if ((trackDead || stalledFrames) && sinceStart > 2000) {
        if (autoRecoveryCountRef.current < MAX_AUTO_RECOVERIES) {
          autoRecoveryCountRef.current++;
          startCamera({ isRecovery: true });
        } else {
          setCameraStatus('reconnecting');
          setNeedsTapToResume(true);
        }
      }
    }, 550);

    return () => window.clearInterval(interval);
  }, [isWaveModalOpen, waveTab, verdict.status, isValidating, attachStreamToVideo, startCamera]);

  // Auto-recover camera smoothly when admin returns from background or unlocks screen
  useEffect(() => {
    if (!isWaveModalOpen) return;
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (waveTab !== 'scan') return;
      const v = videoRef.current;
      const track = streamRef.current?.getVideoTracks()?.[0];
      if (!isStreamHealthy(streamRef.current) || track?.muted || !v || v.videoWidth === 0) {
        startCamera({ isRecovery: true });
      } else {
        attachStreamToVideo(v, streamRef.current);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pageshow', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handleVisibility);
    };
  }, [isWaveModalOpen, waveTab, startCamera, attachStreamToVideo]);

  const showTorchFeedback = useCallback((msg: string, durationMs = 3000) => {
    setTorchNotice(msg);
    if (torchNoticeTimerRef.current) {
      window.clearTimeout(torchNoticeTimerRef.current);
    }
    torchNoticeTimerRef.current = window.setTimeout(() => {
      setTorchNotice(null);
      torchNoticeTimerRef.current = null;
    }, durationMs);
  }, []);

  const tryEnableTorchOnTrack = async (track: MediaStreamTrack, next: boolean): Promise<boolean> => {
    const caps: any = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
    const hasTorchCapability = Boolean(caps && 'torch' in caps && caps.torch);

    if (typeof track.applyConstraints === 'function') {
      try {
        await track.applyConstraints({
          advanced: [{ torch: next } as any],
        });
        const settings: any = typeof track.getSettings === 'function' ? track.getSettings() : {};
        if (hasTorchCapability || settings?.torch === next) {
          return true;
        }
      } catch {
        try {
          await track.applyConstraints({ torch: next } as any);
          const settings: any = typeof track.getSettings === 'function' ? track.getSettings() : {};
          if (hasTorchCapability || settings?.torch === next) {
            return true;
          }
        } catch {}
      }
    }

    try {
      const IC = (window as any).ImageCapture;
      if (IC) {
        const capture = new IC(track);
        if (typeof capture.setOptions === 'function') {
          await capture.setOptions({ fillLightMode: next ? 'torch' : 'off' });
          return true;
        }
      }
    } catch {}

    return false;
  };

  const toggleTorch = async () => {
    const next = !torchOn;
    const stream = streamRef.current;
    const currentTrack = stream?.getVideoTracks()?.[0];

    if (!currentTrack || currentTrack.readyState !== 'live') {
      showTorchFeedback('Caméra non active.');
      return;
    }

    if (await tryEnableTorchOnTrack(currentTrack, next)) {
      setTorchOn(next);
      showTorchFeedback(next ? 'Torche activée' : 'Torche coupée', 1800);
      return;
    }

    setTorchOn(false);
    showTorchFeedback('Torche non disponible sur cet appareil.', 3000);
  };

  const handleSwitchCamera = async (e: React.MouseEvent) => {
    e.stopPropagation();
    let list = availableCameras;
    if (list.length <= 1 && navigator.mediaDevices?.enumerateDevices) {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        list = all.filter((d) => d.kind === 'videoinput');
        setAvailableCameras(list);
      } catch {}
    }

    if (list.length <= 1) {
      showTorchFeedback('Relancement de la caméra…', 1800);
      startCamera({ isRecovery: true });
      return;
    }

    const currentIdx = list.findIndex((d) => d.deviceId === activeDeviceId);
    const nextCam = list[(currentIdx + 1) % list.length];
    if (nextCam?.deviceId) {
      showTorchFeedback(nextCam.label ? `Objectif : ${nextCam.label}` : 'Changement de caméra…', 2200);
      startCamera({ deviceId: nextCam.deviceId });
    }
  };

  const handleCloseWaveScanner = () => {
    activeValidationIdRef.current++;
    stopNfcListener();
    stopCamera();
    setIsWaveModalOpen(false);
    setVerdict({ status: 'idle', message: '' });
  };

  const openNfcTurnstileMode = async () => {
    soundSynthesizer.unlockAudio();
    stopCamera();
    setCameraError(null);
    setCameraStatus('idle');
    setVerdict({ status: 'idle', message: '' });
    setWaveTab('nfc');
    setIsWaveModalOpen(true);
    if (nfcSupported) {
      await startNfcListener();
    } else {
      setNfcStatusMsg(
        iosDevice
          ? 'Le lecteur NFC navigateur fonctionne sur Android Chrome (Apple réserve NFC à Wallet sur iOS).'
          : 'Le lecteur NFC fonctionne sur Android avec Google Chrome (HTTPS).'
      );
    }
  };

  const resumeScanningImmediately = useCallback(() => {
    activeValidationIdRef.current++;
    loopEpochRef.current++;
    isProcessingRef.current = false;
    cleanEmptyScansRef.current = 0;
    const now = Date.now();
    resumedAtRef.current = now;
    scanBlockedUntilRef.current = now + RESUME_SETTLE_MS;
    clearScanCanvas();
    setIsValidating(false);
    setQrLockedFlash(false);
    setVerdict({ status: 'idle', message: '' });

    if (waveTab !== 'scan') return;

    const v = videoRef.current;
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!isStreamHealthy(streamRef.current) || track?.muted || !v) {
      startCamera({ isRecovery: true });
      return;
    }
    if (v.srcObject !== streamRef.current || v.paused || v.videoWidth === 0) {
      attachStreamToVideo(v, streamRef.current);
    }
  }, [startCamera, attachStreamToVideo, clearScanCanvas, waveTab]);

  useEffect(() => {
    if (isWaveModalOpen) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [isWaveModalOpen]);

  const handleCameraCandidate = useCallback((rawText: string) => {
    const trimmed = (rawText || '').trim();
    if (!trimmed || isProcessingRef.current) return;
    if (Date.now() < scanBlockedUntilRef.current) return;

    const serial = extractTicketSerial(trimmed);
    const lastCompleted = lastCompletedTicketRef.current;
    if (lastCompleted) {
      const isSameTicket =
        trimmed === lastCompleted.raw ||
        (Boolean(serial) && serial === lastCompleted.serial);
      if (isSameTicket) {
        cleanEmptyScansRef.current = 0;
        return;
      }
    }
    processDecodedTicketRef.current(trimmed, 'camera');
  }, []);

  const recordEmptyScanTick = useCallback(() => {
    if (!lastCompletedTicketRef.current) return;
    if (Date.now() < scanBlockedUntilRef.current) return;
    cleanEmptyScansRef.current++;
    if (
      cleanEmptyScansRef.current >= SAME_TICKET_ABSENCE_FRAMES &&
      Date.now() - resumedAtRef.current >= SAME_TICKET_MIN_WAIT_MS
    ) {
      lastCompletedTicketRef.current = null;
      cleanEmptyScansRef.current = 0;
    }
  }, []);

  const processDecodedTicket = useCallback(
    async (rawText: string, source: 'camera' | 'manual' | 'photo' | 'nfc' = 'camera') => {
      const trimmed = (rawText || '').trim();
      if (!trimmed || isProcessingRef.current) return;

      const serial = extractTicketSerial(trimmed);
      const now = Date.now();
      if (
        (source === 'camera' || source === 'nfc') &&
        (trimmed === lastDecodedRef.current.value ||
          (Boolean(serial) && serial === lastDecodedRef.current.serial)) &&
        now - lastDecodedRef.current.at < 2500
      ) {
        return;
      }
      lastDecodedRef.current = { value: trimmed, serial, at: now };

      isProcessingRef.current = true;
      loopEpochRef.current++;
      const myValidationId = ++activeValidationIdRef.current;

      setQrLockedFlash(true);
      setIsValidating(true);

      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try {
          navigator.vibrate([35, 20, 35]);
        } catch {}
      }

      let ticketNum = trimmed;
      let mat = '';

      if (ticketNum.startsWith('P3|')) {
        const parts = ticketNum.split('|');
        if (parts[1]) ticketNum = parts[1].trim();
        if (parts[2]) mat = parts[2].trim().toUpperCase();
      } else if (ticketNum.startsWith('{') || ticketNum.includes('"tkt"') || ticketNum.includes('"app"')) {
        try {
          const parsed = JSON.parse(ticketNum);
          if (parsed.tkt || parsed.ticketNumber) ticketNum = parsed.tkt || parsed.ticketNumber;
          if (parsed.mat || parsed.studentMatricule) mat = parsed.mat || parsed.studentMatricule;
        } catch {
          const match = ticketNum.match(/"tkt"\s*:\s*"([^"]+)"/);
          if (match) ticketNum = match[1];
          const matchMat = ticketNum.match(/"mat"\s*:\s*"([^"]+)"/);
          if (matchMat) mat = matchMat[1];
        }
      } else if (ticketNum.includes('tkt=')) {
        try {
          const url = new URL(ticketNum.startsWith('http') ? ticketNum : `https://${ticketNum}`);
          ticketNum = url.searchParams.get('tkt') || ticketNum;
          mat = url.searchParams.get('mat') || '';
        } catch {
          const match = ticketNum.match(/tkt=([A-Za-z0-9-_]+)/);
          if (match) ticketNum = match[1];
        }
      } else if (/^\d{6,7}$/.test(ticketNum)) {
        ticketNum = `CROUK-2026-${ticketNum}`;
      }

      try {
        const res = await Promise.race([
          verifyTurnstileTicket(trimmed, mat, waveTab === 'nfc' ? p2pSessionCode : undefined),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('TIMEOUT')), VALIDATION_TIMEOUT_MS)
          ),
        ]);

        if (activeValidationIdRef.current !== myValidationId) return;

        lastCompletedTicketRef.current = {
          raw: trimmed,
          serial: res.ticket?.ticketNumber
            ? extractTicketSerial(res.ticket.ticketNumber)
            : serial,
        };
        cleanEmptyScansRef.current = 0;

        const nowStr = new Date().toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });

        if (res.status === 'valid' && res.ticket) {
          if (soundEnabled) {
            soundSynthesizer.playSuccessBeep();
          }
          setSessionValidCount((c) => c + 1);
          if (!res.handledByServer) {
            recordMealValidatedInLedger(res.ticket).catch(() => {});
          }
          sendTurnstileScanPing(res.ticket.canteenId || 'resto-upgc-1').catch(() => {});
          if (onTicketValidated) onTicketValidated(res.ticket);
          if (onRefreshStats) onRefreshStats();

          setVerdict({
            status: 'valid',
            message: res.message,
            ticket: res.ticket,
            studentCoordinates: res.studentCoordinates,
            time: nowStr,
          });
        } else {
          if (soundEnabled) {
            soundSynthesizer.playFraudBeep();
            if (res.status === 'used') {
              soundSynthesizer.speak('Ticket déjà consommé !');
            } else if (res.qrExpired) {
              soundSynthesizer.speak('Code expiré. Rouvrez le ticket.');
            } else {
              soundSynthesizer.speak('Ticket non reconnu !');
            }
          }

          setVerdict({
            status: res.status,
            qrExpired: res.qrExpired,
            message: res.message,
            ticket: res.ticket,
            studentCoordinates: res.studentCoordinates,
            time: nowStr,
          });
        }
      } catch (err: any) {
        if (activeValidationIdRef.current !== myValidationId) return;
        lastCompletedTicketRef.current = { raw: trimmed, serial };
        cleanEmptyScansRef.current = 0;
        const isTimeout = String(err?.message || '').includes('TIMEOUT');
        if (soundEnabled) {
          soundSynthesizer.playFraudBeep();
        }
        setVerdict({
          status: 'invalid',
          message: isTimeout
            ? 'Connexion trop lente. Vérifiez le réseau et réessayez.'
            : err?.message || 'Erreur lors de la vérification du ticket.',
          time: new Date().toLocaleTimeString('fr-FR', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        });
      } finally {
        if (activeValidationIdRef.current === myValidationId) {
          isProcessingRef.current = false;
          setIsValidating(false);
          setQrLockedFlash(false);
        }
      }
    },
    [soundEnabled, onTicketValidated, onRefreshStats]
  );

  useEffect(() => {
    processDecodedTicketRef.current = processDecodedTicket;
  }, [processDecodedTicket]);

  // Continuous Non-Blocking Scan Loop (ZXing-C++ WASM Web Worker + sync WASM/jsQR fallback)
  // NOTE: Never calls BarcodeDetector.detect(video) directly on hardware <video> surface!
  useEffect(() => {
    if (
      !isCameraActive ||
      !isWaveModalOpen ||
      waveTab !== 'scan' ||
      verdict.status !== 'idle' ||
      isValidating
    ) {
      return;
    }

    let isCancelled = false;
    const myEpoch = ++loopEpochRef.current;
    let worker: Worker | null = null;

    const killWorker = () => {
      workerBusyRef.current = false;
      workerDispatchedAtRef.current = 0;
      if (worker) {
        try {
          worker.terminate();
        } catch {}
        worker = null;
      }
      workerRef.current = null;
    };

    try {
      worker = new Worker(new URL('../workers/qrDecode.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;
      worker.postMessage({ type: 'init', wasmUrl: resolveWasmUrl() });
      worker.onmessage = (ev: MessageEvent<{ type?: string; id?: number; data?: string | null }>) => {
        if (ev.data?.type === 'ready') return;
        workerBusyRef.current = false;
        workerDispatchedAtRef.current = 0;
        if (isCancelled || myEpoch !== loopEpochRef.current || isProcessingRef.current) return;
        if (ev.data && ev.data.data) {
          handleCameraCandidate(ev.data.data);
        } else {
          recordEmptyScanTick();
        }
      };
      worker.onerror = () => {
        killWorker();
      };
    } catch {
      worker = null;
      void ensureMainThreadZXing();
    }

    const canvas = canvasRef.current;
    const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;

    let lastFrameAt = 0;
    let frameTick = 0;

    const dispatchDecodeFrame = async (
      video: HTMLVideoElement,
      useFullFrame: boolean,
      attemptBoth: boolean,
      tryDenoise: boolean
    ) => {
      if (!canvas || !ctx || video.videoWidth <= 0 || video.videoHeight <= 0) return;

      const vw = video.videoWidth;
      const vh = video.videoHeight;

      let targetW = ROI_SIZE;
      let targetH = ROI_SIZE;

      if (useFullFrame) {
        const scale = Math.min(1, FULL_FRAME_MAX / Math.max(vw, vh));
        targetW = Math.max(180, Math.round(vw * scale));
        targetH = Math.max(180, Math.round(vh * scale));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        ctx.drawImage(video, 0, 0, vw, vh, 0, 0, targetW, targetH);
      } else {
        if (canvas.width !== ROI_SIZE || canvas.height !== ROI_SIZE) {
          canvas.width = ROI_SIZE;
          canvas.height = ROI_SIZE;
        }
        const baseMin = Math.min(vw, vh);
        const currentZoom = zoomLevelRef.current || 1;
        const cropSize = Math.max(120, Math.round((baseMin * 0.84) / currentZoom));
        const sx = Math.max(0, Math.round((vw - cropSize) / 2));
        const sy = Math.max(0, Math.round((vh - cropSize) / 2));
        ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, ROI_SIZE, ROI_SIZE);
      }

      const imageData = ctx.getImageData(0, 0, targetW, targetH);

      if (
        worker &&
        workerBusyRef.current &&
        workerDispatchedAtRef.current > 0 &&
        Date.now() - workerDispatchedAtRef.current > WORKER_STALL_MS
      ) {
        killWorker();
      }

      if (worker && !workerBusyRef.current) {
        workerBusyRef.current = true;
        workerDispatchedAtRef.current = Date.now();
        const jobId = ++jobIdRef.current;
        const transferBuf = imageData.data.buffer;
        try {
          worker.postMessage(
            {
              type: 'decode',
              id: jobId,
              wasmUrl: resolveWasmUrl(),
              buffer: transferBuf,
              width: targetW,
              height: targetH,
              attemptBoth,
              tryDenoise,
            },
            [transferBuf]
          );
          return;
        } catch {
          killWorker();
        }
      }

      if (!worker && !workerBusyRef.current) {
        workerBusyRef.current = true;
        try {
          if (mainThreadWasmReady || (await ensureMainThreadZXing())) {
            const results = await readBarcodes(imageData, {
              ...ZXING_OPTIONS,
              tryInvert: attemptBoth,
              tryDenoise,
            });
            if (isCancelled || myEpoch !== loopEpochRef.current || isProcessingRef.current) return;
            const hit = results.find((r) => r.text && r.text.trim().length > 0);
            if (hit?.text) {
              handleCameraCandidate(hit.text.trim());
              return;
            }
          }
          const qr = jsQR(imageData.data, targetW, targetH, {
            inversionAttempts: attemptBoth ? 'attemptBoth' : 'dontInvert',
          });
          if (qr && qr.data) {
            handleCameraCandidate(qr.data);
          } else {
            recordEmptyScanTick();
          }
        } finally {
          workerBusyRef.current = false;
        }
      }
    };

    const tick = (now: number) => {
      if (isCancelled || myEpoch !== loopEpochRef.current) return;

      const video = videoRef.current;
      if (
        !isProcessingRef.current &&
        video &&
        !video.paused &&
        video.readyState >= video.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 &&
        now - lastFrameAt >= MIN_SCAN_INTERVAL_MS
      ) {
        lastFrameAt = now;
        frameTick++;

        if (Date.now() >= scanBlockedUntilRef.current) {
          if (
            !workerBusyRef.current ||
            (workerDispatchedAtRef.current > 0 && Date.now() - workerDispatchedAtRef.current > WORKER_STALL_MS)
          ) {
            const useFullFrame = frameTick % 3 === 0;
            const attemptBoth = useFullFrame || frameTick % 2 === 0;
            const tryDenoise = frameTick % 6 === 0;
            void dispatchDecodeFrame(video, useFullFrame, attemptBoth, tryDenoise);
          }
        }
      }

      if (!isCancelled && myEpoch === loopEpochRef.current) {
        animationFrameId.current = requestAnimationFrame(tick);
      }
    };

    animationFrameId.current = requestAnimationFrame(tick);

    return () => {
      isCancelled = true;
      loopEpochRef.current++;
      if (animationFrameId.current) {
        cancelAnimationFrame(animationFrameId.current);
        animationFrameId.current = null;
      }
      killWorker();
    };
  }, [isCameraActive, isWaveModalOpen, waveTab, verdict.status, isValidating, disposeWorker, handleCameraCandidate, recordEmptyScanTick]);

  useEffect(() => {
    if (!isWaveModalOpen) {
      stopNfcListener();
      return;
    }
    if (waveTab === 'nfc' && verdict.status === 'idle' && nfcSupported) {
      void startNfcListener();
    } else if (waveTab === 'scan' && verdict.status === 'idle' && nfcSupported) {
      // Background contactless NFC listener active alongside camera QR scan
      void startNfcListener();
    } else if (waveTab === 'manual') {
      stopNfcListener();
    }
  }, [isWaveModalOpen, waveTab, verdict.status, nfcSupported, startNfcListener, stopNfcListener]);

  const handleStartNewWave = useCallback(() => {
    const oldCode = p2pSessionCode;
    const nextCode = String(Math.floor(1000 + Math.random() * 9000));
    lastWaveCountRef.current = 0;
    setWaveEntries([]);
    setP2pSessionCode(nextCode);
    void registerTurnstileP2pSession({ sessionCode: oldCode, active: false });
  }, [p2pSessionCode]);

  // Capture GPS contrôleur (best-effort) pour anti-intrus
  useEffect(() => {
    if (!isWaveModalOpen || waveTab !== 'nfc') return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        adminCoordsRef.current = nextCoords;
        void registerTurnstileP2pSession({
          sessionCode: p2pSessionCode,
          canteenId: 'resto-upgc-1',
          canteenName: 'Resto U UPGC Korhogo',
          targetCount: waveTargetCountRef.current,
          strictGeo: waveStrictGeoRef.current,
          adminLat: nextCoords.lat,
          adminLng: nextCoords.lng,
          active: true,
        });
      },
      () => {},
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 }
    );
  }, [isWaveModalOpen, waveTab]);

  // Mise à jour taille groupe / GPS sans fermer la vague en cours
  useEffect(() => {
    if (!isWaveModalOpen || waveTab !== 'nfc') return;
    const coords = adminCoordsRef.current;
    void registerTurnstileP2pSession({
      sessionCode: p2pSessionCode,
      canteenId: 'resto-upgc-1',
      canteenName: 'Resto U UPGC Korhogo',
      targetCount: waveTargetCount,
      strictGeo: waveStrictGeo,
      ...(coords ? { adminLat: coords.lat, adminLng: coords.lng } : {}),
      active: true,
    });
  }, [isWaveModalOpen, waveTab, p2pSessionCode, waveTargetCount, waveStrictGeo]);

  // Vague Peer-to-Peer + NFC temps réel (ne se ferme JAMAIS lors des re-renders parents)
  useEffect(() => {
    if (!isWaveModalOpen || waveTab !== 'nfc') {
      setP2pSessionActive(false);
      return;
    }

    let cancelled = false;
    const applyServerEntries = (list: WaveEntry[]) => {
      if (cancelled) return;
      setWaveEntries(list);
      const validList = list.filter((e) => e.status === 'valid');
      if (validList.length > lastWaveCountRef.current) {
        const diff = validList.length - lastWaveCountRef.current;
        lastWaveCountRef.current = validList.length;
        if (soundEnabledRef.current) soundSynthesizer.playSuccessBeep();
        setSessionValidCount((c) => c + diff);
        if (onRefreshStatsRef.current) onRefreshStatsRef.current();
      }
    };

    const syncSession = async () => {
      const coords = adminCoordsRef.current;
      const res = await registerTurnstileP2pSession({
        sessionCode: p2pSessionCode,
        canteenId: 'resto-upgc-1',
        canteenName: 'Resto U UPGC Korhogo',
        targetCount: waveTargetCountRef.current,
        strictGeo: waveStrictGeoRef.current,
        ...(coords ? { adminLat: coords.lat, adminLng: coords.lng } : {}),
        active: true,
      });
      if (!cancelled) {
        setP2pSessionActive(res.success);
        if (Array.isArray(res.session?.entries)) {
          applyServerEntries(res.session!.entries);
        }
      }
    };

    void syncSession();
    // Synchronisation rapide toutes les 2,5 s (en complément du WebSocket)
    const poll = window.setInterval(() => {
      void syncSession();
    }, 2500);

    const unsubWave = subscribeLiveEvents(['turnstile:wave-update'], (msg) => {
      if (cancelled) return;
      const incomingCode = String(msg.payload?.sessionCode || '').trim().toUpperCase();
      if (incomingCode !== p2pSessionCode) return;
      const list = Array.isArray(msg.payload?.entries) ? (msg.payload.entries as WaveEntry[]) : [];
      applyServerEntries(list);
      const latest = msg.payload?.latestEntry as WaveEntry | undefined;
      if (latest && latest.status !== 'valid') {
        if (soundEnabledRef.current) soundSynthesizer.playFraudBeep();
      }
    });

    return () => {
      cancelled = true;
      window.clearInterval(poll);
      unsubWave();
      setP2pSessionActive(false);
      void registerTurnstileP2pSession({ sessionCode: p2pSessionCode, active: false });
    };
  }, [isWaveModalOpen, waveTab, p2pSessionCode]);

  useEffect(() => {
    return () => {
      stopNfcListener();
      stopCamera();
    };
  }, [stopCamera, stopNfcListener]);

  const handlePhotoCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setIsPhotoAnalyzing(true);
    setVerdict({ status: 'idle', message: 'Lecture du ticket en cours...' });

    try {
      const wasmOk = await ensureMainThreadZXing();
      if (wasmOk) {
        try {
          const directHits = await readBarcodes(file, {
            ...ZXING_OPTIONS,
            tryDenoise: true,
          });
          const best = directHits.find((r) => r.text && r.text.trim().length > 0);
          if (best?.text) {
            await processDecodedTicket(best.text.trim(), 'photo');
            return;
          }
        } catch {}
      }

      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Impossible de lire la photo sélectionnée.'));
        reader.readAsDataURL(file);
      });

      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('Format image non supporté.'));
        i.src = base64;
      });

      const maxDim = 1400;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const testCanvas = document.createElement('canvas');
      testCanvas.width = w;
      testCanvas.height = h;
      const tCtx = testCanvas.getContext('2d');

      if (tCtx) {
        tCtx.drawImage(img, 0, 0, w, h);
        const imgData = tCtx.getImageData(0, 0, w, h);

        if (wasmOk) {
          try {
            const hits = await readBarcodes(imgData, { ...ZXING_OPTIONS, tryDenoise: true });
            const hit = hits.find((r) => r.text && r.text.trim().length > 0);
            if (hit?.text) {
              await processDecodedTicket(hit.text.trim(), 'photo');
              return;
            }
          } catch {}
        }

        const qr = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
        if (qr && qr.data) {
          await processDecodedTicket(qr.data, 'photo');
          return;
        }

        const minSide = Math.min(img.width, img.height);
        const cropSide = Math.max(200, Math.round(minSide * 0.62));
        const sx = Math.max(0, Math.round((img.width - cropSide) / 2));
        const sy = Math.max(0, Math.round((img.height - cropSide) / 2));
        const cropTarget = 900;
        testCanvas.width = cropTarget;
        testCanvas.height = cropTarget;
        tCtx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, cropTarget, cropTarget);
        const cropData = tCtx.getImageData(0, 0, cropTarget, cropTarget);

        if (wasmOk) {
          try {
            const cropHits = await readBarcodes(cropData, { ...ZXING_OPTIONS, tryDenoise: true });
            const cropHit = cropHits.find((r) => r.text && r.text.trim().length > 0);
            if (cropHit?.text) {
              await processDecodedTicket(cropHit.text.trim(), 'photo');
              return;
            }
          } catch {}
        }

        const qrCrop = jsQR(cropData.data, cropTarget, cropTarget, { inversionAttempts: 'attemptBoth' });
        if (qrCrop && qrCrop.data) {
          await processDecodedTicket(qrCrop.data, 'photo');
          return;
        }
      }

      const scanResult = await scanTicketWithGeminiAI(base64);
      if (scanResult.detected && scanResult.ticketNumber) {
        await processDecodedTicket(scanResult.ticketNumber, 'photo');
      } else {
        if (soundEnabled) soundSynthesizer.playFraudBeep();
        setVerdict({
          status: 'invalid',
          message:
            "Aucun QR code ou numéro de ticket lisible sur cette photo. Rapprochez bien l'objectif.",
        });
      }
    } catch (err: any) {
      if (soundEnabled) soundSynthesizer.playFraudBeep();
      setVerdict({
        status: 'invalid',
        message: err?.message || "Erreur lors de l'analyse de la photo.",
      });
    } finally {
      setIsPhotoAnalyzing(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim() || isProcessingRef.current) return;
    processDecodedTicket(manualCode.trim(), 'manual');
    setManualCode('');
  };

  const cycleZoom = (e: React.MouseEvent) => {
    e.stopPropagation();
    setZoomLevel((z) => (z === 1 ? 1.5 : z === 1.5 ? 2 : 1));
  };

  const isWaitingForVideo =
    waveTab === 'scan' &&
    verdict.status === 'idle' &&
    cameraStatus !== 'live' &&
    cameraStatus !== 'error';

  return (
    <>
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-5 relative overflow-hidden">
        <canvas ref={canvasRef} className="hidden" />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePhotoCapture}
          className="hidden"
        />

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center space-x-3">
            <div className="w-12 h-12 rounded-2xl bg-[#ea580c] text-white flex items-center justify-center shadow-md shadow-orange-500/20">
              <Scan className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg font-extrabold text-slate-900 font-cabinet tracking-tight flex items-center gap-2">
                <span>Scanner de Tickets</span>
                {sessionValidCount > 0 && (
                  <span className="text-[11px] bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full font-extrabold">
                    {sessionValidCount} validé{sessionValidCount > 1 ? 's' : ''}
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Moteur optique ZXing-C++ haute précision · zéro latence.
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={() => setSoundEnabled(!soundEnabled)}
              className={`p-2.5 rounded-xl border transition-colors flex items-center space-x-1.5 text-xs font-bold ${
                soundEnabled
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-slate-100 border-slate-200 text-slate-400'
              }`}
              title={soundEnabled ? 'Son activé' : 'Son désactivé'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4 text-orange-600" /> : <VolumeX className="w-4 h-4" />}
              <span className="hidden sm:inline">{soundEnabled ? 'Bip Activé' : 'Muet'}</span>
            </button>
          </div>
        </div>

        {cameraError && (
          <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-800 flex items-start space-x-3">
            <AlertOctagon className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-bold">Problème d&apos;accès à la caméra</p>
              <p className="mt-0.5 text-red-700">{cameraError}</p>
            </div>
          </div>
        )}

        <div className="p-6 rounded-3xl bg-slate-950 text-white text-center space-y-4 border border-slate-800 shadow-xl relative overflow-hidden">
          <div className="relative z-10 max-w-sm mx-auto space-y-3">
            <div className="w-16 h-16 rounded-3xl bg-orange-500/10 border border-orange-400/20 text-orange-400 flex items-center justify-center mx-auto">
              <Scan className="w-8 h-8" />
            </div>
            <div>
              <h4 className="text-base font-extrabold text-white">Prêt pour le contrôle des tickets</h4>
              <p className="text-xs text-slate-400 mt-1">
                Activez la caméra pour vérifier les tickets des étudiants au tourniquet.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => startCamera()}
                className="flex-1 py-4 px-5 bg-[#ea580c] hover:bg-orange-500 text-white font-black text-xs sm:text-sm uppercase tracking-wider rounded-2xl shadow-lg shadow-orange-500/20 transition-all active:scale-95 flex items-center justify-center space-x-2 cursor-pointer"
              >
                <Camera className="w-5 h-5 text-white" />
                <span>Ouvrir Scanner QR</span>
              </button>

              <button
                type="button"
                onClick={() => void openNfcTurnstileMode()}
                className={`py-4 px-5 font-black text-xs sm:text-sm uppercase tracking-wider rounded-2xl border transition-all active:scale-95 flex items-center justify-center space-x-2 cursor-pointer ${
                  nfcSupported
                    ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500 shadow-lg shadow-emerald-600/25'
                    : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
                }`}
                title="Validation téléphone à téléphone (Peer-to-Peer & NFC sans carte)"
              >
                <SmartphoneNfc className="w-5 h-5" />
                <span>P2P / NFC</span>
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isPhotoAnalyzing}
            className="p-3.5 rounded-2xl border border-slate-200 hover:border-amber-400 bg-slate-50 hover:bg-amber-50/40 text-slate-800 transition-all flex items-center justify-center space-x-2 text-xs font-bold shadow-xs cursor-pointer active:scale-98"
          >
            {isPhotoAnalyzing ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
                <span>Lecture du ticket...</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4 text-amber-500" />
                <span>Prendre Photo &amp; Scanner</span>
              </>
            )}
          </button>

          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Code ticket (ex: 984917)..."
                className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-2xl transition-all shadow-xs active:scale-95 flex-shrink-0 cursor-pointer"
            >
              Valider
            </button>
          </form>
        </div>
      </div>

      {isWaveModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => {
              const v = videoRef.current;
              const track = streamRef.current?.getVideoTracks()?.[0];
              if (
                waveTab === 'scan' &&
                verdict.status === 'idle' &&
                !isValidating &&
                (!isStreamHealthy(streamRef.current) || track?.muted || !v || v.videoWidth === 0 || needsTapToResume)
              ) {
                startCamera({ isRecovery: true });
              } else if (v && v.paused && verdict.status === 'idle' && !isValidating) {
                attachStreamToVideo(v, streamRef.current);
              }
            }}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              width: '100vw',
              height: '100dvh',
              zIndex: 999999,
              margin: 0,
              padding: 0,
            }}
            className="fixed inset-0 z-[999999] bg-slate-950 overflow-hidden select-none font-sans"
          >
            {/* Single dedicated hardware <video> kept mounted & live throughout the whole session */}
            <video
              key={videoInstanceKey}
              ref={videoRef}
              onPlaying={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  lastVideoFrameAtRef.current = Date.now();
                  setCameraStatus('live');
                  setNeedsTapToResume(false);
                }
              }}
              onLoadedData={(e) => {
                const v = e.currentTarget;
                if (!v.paused && v.videoWidth > 0) {
                  lastVideoFrameAtRef.current = Date.now();
                  setCameraStatus('live');
                  setNeedsTapToResume(false);
                }
              }}
              onCanPlay={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.paused) {
                  v.play().catch(() => {});
                }
              }}
              onEnded={() => {
                setCameraStatus('reconnecting');
                setNeedsTapToResume(true);
              }}
              style={
                zoomLevel > 1
                  ? {
                      transform: `scale(${zoomLevel})`,
                      WebkitTransform: `scale(${zoomLevel})`,
                      transition: 'transform 200ms cubic-bezier(0.32, 0.72, 0, 1)',
                    }
                  : undefined
              }
              className="w-full h-full object-cover absolute inset-0 z-0"
              autoPlay
              playsInline
              muted
              // @ts-ignore
              webkit-playsinline="true"
              x5-playsinline="true"
            />

            {/* Viewport-bounded scrim + transparent center viewfinder */}
            {verdict.status === 'idle' && waveTab === 'scan' && (
              <div className="absolute inset-0 z-10 pointer-events-none flex flex-col">
                <div className="flex-1 bg-black/55" />
                <div className="flex items-stretch">
                  <div className="flex-1 bg-black/55" />
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isValidating) return;
                      const v = videoRef.current;
                      const track = streamRef.current?.getVideoTracks()?.[0];
                      if (!isStreamHealthy(streamRef.current) || track?.muted || !v || v.videoWidth === 0) {
                        startCamera({ isRecovery: true });
                      } else if (v.paused) {
                        attachStreamToVideo(v, streamRef.current);
                      }
                    }}
                    className="relative w-72 h-72 sm:w-80 sm:h-80 shrink-0 pointer-events-auto cursor-pointer"
                  >
                    <svg className="absolute top-0 left-0 w-11 h-11 pointer-events-none" viewBox="0 0 44 44" fill="none">
                      <path d="M0 0 H44 A44 44 0 0 0 0 44 Z" fill="rgba(0,0,0,0.55)" />
                    </svg>
                    <svg className="absolute top-0 right-0 w-11 h-11 pointer-events-none" viewBox="0 0 44 44" fill="none">
                      <path d="M44 0 H0 A44 44 0 0 1 44 44 Z" fill="rgba(0,0,0,0.55)" />
                    </svg>
                    <svg className="absolute bottom-0 left-0 w-11 h-11 pointer-events-none" viewBox="0 0 44 44" fill="none">
                      <path d="M0 44 H44 A44 44 0 0 1 0 0 Z" fill="rgba(0,0,0,0.55)" />
                    </svg>
                    <svg className="absolute bottom-0 right-0 w-11 h-11 pointer-events-none" viewBox="0 0 44 44" fill="none">
                      <path d="M44 44 H0 A44 44 0 0 0 44 0 Z" fill="rgba(0,0,0,0.55)" />
                    </svg>

                    <div
                      className={`absolute inset-0 rounded-[44px] border overflow-hidden pointer-events-none transition-colors duration-150 ${
                        qrLockedFlash ? 'border-emerald-400 ring-4 ring-emerald-400/45' : 'border-white/35'
                      }`}
                    >
                      <div
                        className={`absolute top-4 left-4 w-7 h-7 border-t-[3.5px] border-l-[3.5px] rounded-tl-2xl transition-colors ${
                          qrLockedFlash ? 'border-emerald-400' : 'border-white/95'
                        }`}
                      />
                      <div
                        className={`absolute top-4 right-4 w-7 h-7 border-t-[3.5px] border-r-[3.5px] rounded-tr-2xl transition-colors ${
                          qrLockedFlash ? 'border-emerald-400' : 'border-white/95'
                        }`}
                      />
                      <div
                        className={`absolute bottom-4 left-4 w-7 h-7 border-b-[3.5px] border-l-[3.5px] rounded-bl-2xl transition-colors ${
                          qrLockedFlash ? 'border-emerald-400' : 'border-white/95'
                        }`}
                      />
                      <div
                        className={`absolute bottom-4 right-4 w-7 h-7 border-b-[3.5px] border-r-[3.5px] rounded-br-2xl transition-colors ${
                          qrLockedFlash ? 'border-emerald-400' : 'border-white/95'
                        }`}
                      />

                      {!isValidating && !isWaitingForVideo && cameraStatus === 'live' && (
                        <div className="absolute inset-x-6 top-1/2 -translate-y-1/2 h-0.5 bg-amber-400/85 pointer-events-none" />
                      )}

                      {isWaitingForVideo && !isValidating && (
                        <div className="absolute inset-0 bg-slate-950/75 flex flex-col items-center justify-center gap-3 p-4 text-center pointer-events-auto">
                          <Loader2 className="w-9 h-9 text-amber-400 animate-spin" />
                          <span className="text-white text-xs font-bold tracking-tight">
                            {cameraStatus === 'reconnecting'
                              ? 'Reconnexion du capteur caméra…'
                              : 'Activation de la caméra…'}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              autoRecoveryCountRef.current = 0;
                              startCamera({ isRecovery: true });
                            }}
                            className="px-4 py-1.5 rounded-full bg-[#ea580c] hover:bg-orange-500 text-white text-xs font-extrabold shadow-md cursor-pointer"
                          >
                            Relancer
                          </button>
                        </div>
                      )}

                      {cameraStatus === 'error' && !isValidating && (
                        <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center gap-3 p-4 text-center pointer-events-auto">
                          <AlertOctagon className="w-9 h-9 text-red-400" />
                          <span className="text-white text-xs font-bold leading-snug">
                            {cameraError || 'Caméra indisponible'}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              startCamera();
                            }}
                            className="px-4 py-1.5 rounded-full bg-[#ea580c] hover:bg-orange-500 text-white text-xs font-extrabold shadow-md cursor-pointer"
                          >
                            Réessayer
                          </button>
                        </div>
                      )}

                      {isValidating && (
                        <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-3 p-4 text-center pointer-events-auto">
                          <Loader2 className="w-11 h-11 text-emerald-400 animate-spin" />
                          <span className="text-white text-sm font-extrabold tracking-tight">
                            Vérification…
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              resumeScanningImmediately();
                            }}
                            className="px-4 py-1.5 rounded-full bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-bold cursor-pointer"
                          >
                            Annuler
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="absolute top-full left-1/2 -translate-x-1/2 mt-6 w-72 sm:w-80 flex flex-col items-center gap-3 text-center">
                      <p className="text-white text-sm sm:text-base font-medium drop-shadow-md pointer-events-none">
                        {isValidating
                          ? 'Vérification du ticket…'
                          : 'Placez le code QR dans le cadre'}
                      </p>

                      {needsTapToResume && !isValidating && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            autoRecoveryCountRef.current = 0;
                            startCamera({ isRecovery: true });
                          }}
                          className="pointer-events-auto px-4 py-2 rounded-full bg-[#ea580c] hover:bg-orange-500 text-white text-xs font-extrabold shadow-lg cursor-pointer"
                        >
                          Touchez ici pour relancer la caméra
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 bg-black/55" />
                </div>
                <div className="flex-1 bg-black/55" />
              </div>
            )}

            {/* Top Controls */}
            <div className="absolute top-0 inset-x-0 z-30 pt-[max(env(safe-area-inset-top),2.5rem)] sm:pt-8 px-4 sm:px-5 flex items-center justify-between gap-2 pointer-events-none">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseWaveScanner();
                }}
                className="pointer-events-auto w-11 h-11 rounded-full bg-neutral-900/85 border border-white/20 text-white flex items-center justify-center hover:bg-neutral-800 transition-colors active:scale-90 cursor-pointer flex-shrink-0"
                title="Fermer le scanner"
              >
                <X className="w-6 h-6 stroke-[2.5]" />
              </button>

              <div className="flex items-center gap-2">
                <div className="px-3.5 py-1.5 rounded-full bg-neutral-900/85 border border-white/15 text-white text-xs font-bold whitespace-nowrap">
                  {sessionValidCount} validé{sessionValidCount > 1 ? 's' : ''}
                </div>
                {nfcSupported && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (waveTab !== 'nfc') {
                        stopCamera();
                        setWaveTab('nfc');
                      }
                      void startNfcListener();
                    }}
                    className={`pointer-events-auto px-2.5 py-1.5 rounded-full border text-[11px] font-extrabold flex items-center gap-1 cursor-pointer ${
                      nfcListening
                        ? 'bg-emerald-500/90 text-white border-emerald-300 shadow-md'
                        : 'bg-neutral-900/85 text-slate-300 border-white/20'
                    }`}
                    title="Lecteur sans contact Web NFC"
                  >
                    <SmartphoneNfc className="w-3.5 h-3.5" />
                    <span>{nfcListening ? 'NFC Prêt' : 'NFC'}</span>
                  </button>
                )}
              </div>

              <div className="pointer-events-auto flex items-center space-x-1.5 sm:space-x-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="w-11 h-11 rounded-full bg-neutral-900/85 border border-white/20 text-white flex items-center justify-center hover:bg-neutral-800 transition-colors active:scale-90 cursor-pointer"
                  title="Changer ou relancer l'objectif"
                >
                  <SwitchCamera className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={cycleZoom}
                  className="h-11 px-2.5 sm:px-3 rounded-full bg-neutral-900/85 border border-white/20 text-white text-xs font-extrabold flex items-center gap-1 hover:bg-neutral-800 transition-colors active:scale-90 cursor-pointer"
                  title="Zoom caméra"
                >
                  <ZoomIn className="w-4 h-4 text-amber-300" />
                  <span>{zoomLevel}×</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    soundSynthesizer.playSuccessBeep();
                  }}
                  className="w-11 h-11 rounded-full bg-neutral-900/85 border border-white/20 text-amber-300 flex items-center justify-center hover:bg-neutral-800 transition-colors active:scale-90 cursor-pointer"
                  title="Tester le bip sonore"
                >
                  <Bell className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleTorch();
                  }}
                  className={`w-11 h-11 rounded-full border transition-all flex items-center justify-center active:scale-90 cursor-pointer ${
                    torchOn
                      ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-lg shadow-amber-400/40'
                      : 'bg-neutral-900/85 text-white border-white/20 hover:bg-neutral-800'
                  }`}
                  title={torchOn ? 'Éteindre la torche' : 'Allumer la torche'}
                  aria-pressed={torchOn}
                >
                  {torchOn ? (
                    <Zap className="w-5 h-5 fill-slate-950" />
                  ) : (
                    <ZapOff className="w-5 h-5" />
                  )}
                </button>
              </div>
            </div>

            {torchNotice && (
              <div className="absolute top-24 inset-x-0 z-30 flex justify-center px-4 pointer-events-none">
                <div className="px-3.5 py-1.5 rounded-full bg-neutral-950/95 border border-amber-400/40 text-amber-200 text-[11px] font-bold shadow-lg text-center max-w-xs">
                  {torchNotice}
                </div>
              </div>
            )}

            {/* Verdict, NFC & Manual Tab Layer */}
            {(verdict.status !== 'idle' || waveTab === 'manual' || waveTab === 'nfc') && (
              <div
                className={`absolute inset-0 z-20 flex flex-col items-center justify-center px-4 ${
                  verdict.status === 'idle' && (waveTab === 'manual' || waveTab === 'nfc')
                    ? 'bg-neutral-950/95'
                    : 'bg-black/65'
                }`}
              >
                {verdict.status !== 'idle' ? (
                  <div
                    className={`w-full max-w-sm rounded-[36px] p-7 border text-center flex flex-col items-center justify-center space-y-4 shadow-2xl bg-white text-slate-900 ${
                      verdict.status === 'valid' ? 'border-emerald-300' : 'border-red-300'
                    }`}
                  >
                    {verdict.status === 'valid' ? (
                      <div className="relative my-1">
                        <div className="w-24 h-24 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-xl shadow-emerald-500/35">
                          <Check className="w-14 h-14 text-white stroke-[3.5]" />
                        </div>
                      </div>
                    ) : (
                      <div className="relative my-1">
                        <div className="w-24 h-24 rounded-full bg-red-600 text-white flex items-center justify-center shadow-xl shadow-red-600/35">
                          <AlertOctagon className="w-14 h-14 text-white stroke-[2.5]" />
                        </div>
                      </div>
                    )}

                    {verdict.status === 'valid' && (
                      <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-bold">
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Passage autorisé · Tourniquet déverrouillé</span>
                      </div>
                    )}

                    {verdict.status === 'used' && (
                      <div className="inline-flex items-center space-x-1.5 px-4 py-1.5 rounded-full bg-red-600 text-white border-2 border-white text-xs font-black shadow-md">
                        <span>TICKET DÉJÀ CONSOMMÉ</span>
                      </div>
                    )}

                    <div className="space-y-1">
                      <span
                        className={`inline-block px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider ${
                          verdict.status === 'valid'
                            ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                            : 'bg-red-600 text-white shadow-xs'
                        }`}
                      >
                        {verdict.status === 'valid'
                          ? 'Passage Validé'
                          : verdict.status === 'used'
                          ? 'Ticket Déjà Consommé'
                          : verdict.qrExpired
                          ? 'Code Expiré'
                          : 'Refus'}
                      </span>

                      <h3
                        className={`text-2xl font-black ${
                          verdict.status === 'valid' ? 'text-emerald-950 font-cabinet' : 'text-red-600 font-cabinet'
                        }`}
                      >
                        {verdict.status === 'valid'
                          ? 'TICKET VALIDE'
                          : verdict.status === 'used'
                          ? 'DÉJÀ CONSOMMÉ'
                          : verdict.qrExpired
                          ? 'QR CODE EXPIRÉ'
                          : 'NON RECONNU'}
                      </h3>

                      <p
                        className={`text-xs font-semibold ${
                          verdict.status === 'valid' ? 'text-emerald-800' : 'text-red-700 font-bold'
                        }`}
                      >
                        {verdict.message}
                      </p>
                    </div>

                    {(verdict.ticket || verdict.studentCoordinates) && (
                      <div className="w-full bg-slate-50 rounded-2xl p-4 border border-slate-200 text-left space-y-2.5 text-xs">
                        <div className="flex items-center gap-3 pb-2.5 border-b border-slate-200/80">
                          <UserAvatar
                            src={verdict.studentCoordinates?.photoURL}
                            name={verdict.studentCoordinates?.displayName || verdict.ticket?.studentName}
                            size="lg"
                            className="ring-2 ring-white shadow-sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-extrabold text-slate-900 text-sm truncate">
                              {verdict.studentCoordinates?.displayName || verdict.ticket?.studentName}
                            </div>
                            <div className="font-mono font-bold text-orange-600 text-[11px] truncate">
                              {verdict.studentCoordinates?.matricule || verdict.ticket?.studentMatricule}
                            </div>
                          </div>
                        </div>
                        {verdict.studentCoordinates?.phone && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500 font-medium">Téléphone</span>
                            <span className="font-mono font-bold text-slate-800">
                              {verdict.studentCoordinates.phone}
                            </span>
                          </div>
                        )}
                        {verdict.studentCoordinates?.email && !verdict.studentCoordinates.email.endsWith('@upgc.ci') && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500 font-medium">E-mail</span>
                            <span className="text-slate-700 truncate max-w-[190px]">
                              {verdict.studentCoordinates.email}
                            </span>
                          </div>
                        )}
                        {verdict.studentCoordinates?.campus && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500 font-medium">Campus / UFR</span>
                            <span className="text-slate-700 text-right truncate max-w-[190px]">
                              {verdict.studentCoordinates.campus}
                            </span>
                          </div>
                        )}
                        {verdict.ticket && (
                          <>
                            <div className="flex items-center justify-between">
                              <span className="text-slate-500 font-medium">Plat Servi</span>
                              <span className="font-extrabold text-orange-600">{verdict.ticket.dishName}</span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-slate-500 font-medium">Numéro de Ticket</span>
                              <span className="font-mono font-bold bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-800">
                                {verdict.ticket.ticketNumber}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-slate-500 font-medium">Heure</span>
                              <span className="font-mono text-slate-700">
                                {verdict.time || new Date().toLocaleTimeString('fr-FR')}
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        resumeScanningImmediately();
                      }}
                      className={`w-full py-4 px-6 rounded-2xl font-black text-xs uppercase tracking-wider text-white shadow-xl transition-all active:scale-95 flex items-center justify-center space-x-2 cursor-pointer ${
                        verdict.status === 'valid'
                          ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-500/30'
                          : 'bg-[#ea580c] hover:bg-orange-500 shadow-orange-500/30'
                      }`}
                    >
                      <Camera className="w-4 h-4" />
                      <span>
                        {verdict.status === 'valid' ? 'Scanner le ticket suivant' : 'Scanner un autre ticket'}
                      </span>
                    </button>
                  </div>
                ) : waveTab === 'nfc' ? (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="w-full max-w-md bg-neutral-950 border border-white/15 rounded-[28px] p-4 sm:p-5 text-white space-y-3 shadow-2xl"
                  >
                    {(() => {
                      const validEntries = waveEntries.filter((e) => e.status === 'valid');
                      const badEntries = waveEntries.filter((e) => e.status !== 'valid');
                      const missingCnt = Math.max(0, waveTargetCount - validEntries.length);
                      const isComplete = missingCnt === 0;
                      return (
                        <>
                          {/* En-tête Code + Compteur */}
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-left">
                              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                                {p2pSessionActive ? 'Code vague' : 'Connexion...'}
                              </span>
                              <span className="font-mono text-2xl font-black tracking-[0.18em] text-white tabular-nums">
                                {p2pSessionCode}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <div
                                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold tabular-nums ${
                                  isComplete
                                    ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/40'
                                    : 'bg-white/10 text-white'
                                }`}
                              >
                                {validEntries.length} / {waveTargetCount} validés
                              </div>
                              <button
                                type="button"
                                onClick={handleStartNewWave}
                                className="px-3 py-1.5 rounded-xl bg-[#ea580c] hover:bg-orange-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                                title="Nouvelle vague"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Nouvelle</span>
                              </button>
                            </div>
                          </div>

                          {/* Taille groupe + Zone GPS */}
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-xl px-2.5 py-1.5">
                              <Users className="w-3.5 h-3.5 text-slate-400" />
                              <span className="text-slate-300 font-semibold">Groupe :</span>
                              {[5, 10, 15].map((n) => (
                                <button
                                  key={n}
                                  type="button"
                                  onClick={() => setWaveTargetCount(n)}
                                  className={`px-2 py-0.5 rounded-lg font-bold cursor-pointer ${
                                    waveTargetCount === n
                                      ? 'bg-white text-black'
                                      : 'text-slate-300 hover:bg-white/10'
                                  }`}
                                >
                                  {n}
                                </button>
                              ))}
                            </div>

                            <button
                              type="button"
                              onClick={() => setWaveStrictGeo((v) => !v)}
                              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                                waveStrictGeo
                                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                                  : 'bg-white/5 border-white/15 text-slate-400'
                              }`}
                            >
                              <MapPin className="w-3.5 h-3.5" />
                              <span>{waveStrictGeo ? 'GPS strict' : 'GPS souple'}</span>
                            </button>
                          </div>

                          {/* Statut clair (En attente des 10 / Alerte sans ticket) */}
                          <div className="flex flex-wrap gap-1.5 text-[11.5px] font-bold">
                            {missingCnt > 0 ? (
                              <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300">
                                En attente : {missingCnt} personne{missingCnt > 1 ? 's' : ''} n’ont pas validé
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300">
                                {waveTargetCount} / {waveTargetCount} validés — Prêt pour la vague suivante
                              </span>
                            )}
                            {badEntries.length > 0 && (
                              <span className="px-2.5 py-1 rounded-lg bg-red-500/25 border border-red-500/50 text-red-200">
                                {badEntries.length} sans ticket
                              </span>
                            )}
                          </div>

                          {/* Alertes sans ticket affichées en haut (n'empêchent pas d'attendre les 10 validés) */}
                          {badEntries.length > 0 && (
                            <div className="space-y-1.5 text-left">
                              {badEntries.map((entry) => (
                                <div
                                  key={`bad-${entry.matricule}`}
                                  className="px-3 py-2 rounded-2xl border bg-red-500/20 border-red-500/50 flex items-center justify-between gap-2.5"
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <UserAvatar
                                      src={entry.photoURL}
                                      name={entry.displayName}
                                      size="sm"
                                      className="flex-shrink-0"
                                    />
                                    <div className="min-w-0">
                                      <p className="text-xs font-extrabold text-white truncate">
                                        {entry.displayName}
                                      </p>
                                      <p className="text-[11px] font-mono text-red-200 truncate">
                                        {entry.matricule}
                                      </p>
                                    </div>
                                  </div>
                                  <span className="px-2 py-0.5 rounded-lg bg-red-600 text-white text-[11px] font-black flex-shrink-0">
                                    {entry.message}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Liste des 10 personnes validées + places restantes */}
                          <div className="max-h-[34vh] overflow-y-auto space-y-1.5 pr-0.5 text-left">
                            {validEntries
                              .slice()
                              .reverse()
                              .map((entry) => (
                                <div
                                  key={entry.matricule}
                                  className="px-3 py-2 rounded-2xl border bg-emerald-500/12 border-emerald-500/35 flex items-center justify-between gap-2.5"
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <span className="text-[11px] font-mono font-bold text-emerald-300 w-5 flex-shrink-0">
                                      #{entry.rank}
                                    </span>
                                    <UserAvatar
                                      src={entry.photoURL}
                                      name={entry.displayName}
                                      size="sm"
                                      className="flex-shrink-0"
                                    />
                                    <div className="min-w-0">
                                      <p className="text-xs font-bold text-white truncate">
                                        {entry.displayName}
                                      </p>
                                      <p className="text-[11px] font-mono text-slate-400 truncate">
                                        {entry.matricule}
                                        {!entry.gpsVerified ? ' · Hors GPS' : ''}
                                      </p>
                                    </div>
                                  </div>
                                  <span className="px-2 py-0.5 rounded-lg bg-emerald-500/25 text-emerald-200 text-[11px] font-bold flex-shrink-0">
                                    Validé
                                  </span>
                                </div>
                              ))}

                            {Array.from({ length: missingCnt }).map((_, idx) => (
                              <div
                                key={`slot-${idx}`}
                                className="px-3 py-2 rounded-2xl border border-dashed border-white/10 text-[11.5px] text-slate-500 flex items-center justify-between"
                              >
                                <span>#{validEntries.length + idx + 1} · En attente</span>
                                <span>Non validé</span>
                              </div>
                            ))}
                          </div>
                        </>
                      );
                    })()}

                    {nfcStatusMsg && nfcListening && (
                      <p className="text-[11px] text-amber-300 font-semibold">{nfcStatusMsg}</p>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      {nfcSupported && !nfcListening ? (
                        <button
                          type="button"
                          onClick={() => void startNfcListener()}
                          className="flex-1 py-2.5 bg-white/10 hover:bg-white/15 text-white font-bold text-xs rounded-xl cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <SmartphoneNfc className="w-4 h-4" />
                          <span>NFC</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {nfcListening ? 'NFC actif' : 'Vague active'}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setWaveTab('scan');
                          startCamera();
                        }}
                        className="px-3.5 py-2.5 bg-white/10 hover:bg-white/15 text-white font-bold text-xs rounded-xl cursor-pointer flex items-center gap-1.5"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>Scanner QR</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="w-full max-w-sm bg-neutral-900 border border-white/15 rounded-[32px] p-6 text-white text-center space-y-4 shadow-2xl">
                    <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-400/30 text-amber-400 flex items-center justify-center mx-auto">
                      <Search className="w-6 h-6" />
                    </div>
                    <div>
                      <h4 className="font-bold text-base">Saisie Manuelle</h4>
                      <p className="text-xs text-slate-400 mt-1">
                        Entrez le numéro du ticket (ex: 984917) ou le matricule étudiant.
                      </p>
                    </div>
                    <form onSubmit={handleManualSubmit} className="space-y-3">
                      <input
                        type="text"
                        value={manualCode}
                        onChange={(e) => setManualCode(e.target.value)}
                        placeholder="Numéro de ticket..."
                        className="w-full px-4 py-3 bg-black/70 border border-white/20 rounded-2xl text-center font-mono text-base text-white tracking-widest focus:outline-none focus:border-amber-400"
                        autoFocus
                      />
                      <button
                        type="submit"
                        disabled={isValidating}
                        className="w-full py-3.5 bg-[#ea580c] hover:bg-orange-500 text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-lg transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                      >
                        {isValidating ? 'Vérification...' : 'Valider le passage'}
                      </button>
                    </form>
                  </div>
                )}
              </div>
            )}

            {/* Bottom Mode Switcher */}
            <div className="absolute bottom-0 inset-x-0 z-30 pb-12 sm:pb-8 flex justify-center px-4 pointer-events-none">
              <div className="pointer-events-auto bg-neutral-900/90 border border-white/20 p-1.5 rounded-full flex items-center shadow-2xl">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setWaveTab('scan');
                    const track = streamRef.current?.getVideoTracks()?.[0];
                    if (
                      !isStreamHealthy(streamRef.current) ||
                      track?.muted ||
                      !videoRef.current ||
                      videoRef.current.videoWidth === 0
                    ) {
                      startCamera({ isRecovery: true });
                    } else if (videoRef.current.paused) {
                      attachStreamToVideo(videoRef.current, streamRef.current);
                    }
                  }}
                  className={`px-4 sm:px-5 py-2.5 rounded-full font-black text-xs transition-all cursor-pointer ${
                    waveTab === 'scan'
                      ? 'bg-white text-slate-950 shadow-md scale-100'
                      : 'text-white/75 hover:text-white'
                  }`}
                >
                  Scanner QR
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    stopCamera();
                    setWaveTab('nfc');
                    if (nfcSupported) {
                      void startNfcListener();
                    }
                  }}
                  className={`px-4 sm:px-5 py-2.5 rounded-full font-black text-xs transition-all cursor-pointer flex items-center gap-1.5 ${
                    waveTab === 'nfc'
                      ? 'bg-emerald-500 text-white shadow-md scale-100'
                      : 'text-white/75 hover:text-white'
                  }`}
                >
                  <SmartphoneNfc className="w-3.5 h-3.5" />
                  <span>Badge NFC</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setWaveTab('manual');
                  }}
                  className={`px-4 sm:px-5 py-2.5 rounded-full font-black text-xs transition-all cursor-pointer ${
                    waveTab === 'manual'
                      ? 'bg-white text-slate-950 shadow-md scale-100'
                      : 'text-white/75 hover:text-white'
                  }`}
                >
                  Manuel
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
