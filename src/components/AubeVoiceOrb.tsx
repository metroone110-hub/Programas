import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Mic,
  MicOff,
  Send,
  Volume2,
  X,
  ChevronDown,
  Loader2,
  Keyboard,
  PhoneOff
} from 'lucide-react';
import {
  buildLiveVoiceWsUrls,
  decodePcm24kBase64ToFloat32,
  encodeFloat32ToPcm16kBase64
} from '../services/voiceAssistant';
import { triggerHaptic } from '../utils/haptics';

type VoicePhase = 'idle' | 'connecting' | 'listening' | 'speaking';

interface Props {
  enabled: boolean;
  studentName?: string;
  contextSummary: string;
  onDisable?: () => void;
}

export const AubeVoiceOrb: React.FC<Props> = ({
  enabled,
  studentName,
  contextSummary,
  onDisable
}) => {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);
  const [panelOpen, setPanelOpen] = useState<boolean>(false);
  const [showTextInput, setShowTextInput] = useState<boolean>(false);
  const [textDraft, setTextDraft] = useState<string>('');
  const [lastUserText, setLastUserText] = useState<string>('');
  const [lastAubeText, setLastAubeText] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const amplitudeRef = useRef<number>(0);
  const phaseRef = useRef<VoicePhase>('idle');
  const enabledRef = useRef<boolean>(enabled);
  const isMicMutedRef = useRef<boolean>(false);
  const contextRef = useRef<string>(contextSummary);

  // Live WebSocket & Audio Streaming Refs
  const wsRef = useRef<WebSocket | null>(null);
  const wsReadyRef = useRef<boolean>(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorNodeRef = useRef<ScriptProcessorNode | null>(null);
  const muteGainRef = useRef<GainNode | null>(null);

  // Gapless 24kHz PCM playback queue refs
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const speakDecayTimerRef = useRef<number | null>(null);

  // Accumulate streaming transcripts cleanly per turn
  const currentInputBufRef = useRef<string>('');
  const currentOutputBufRef = useRef<string>('');
  const turnFinishedRef = useRef<boolean>(true);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  useEffect(() => {
    contextRef.current = contextSummary;
  }, [contextSummary]);

  const clearPlaybackQueue = useCallback(() => {
    if (speakDecayTimerRef.current) {
      window.clearTimeout(speakDecayTimerRef.current);
      speakDecayTimerRef.current = null;
    }
    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {}
    }
    activeSourcesRef.current.clear();
    if (outputAudioCtxRef.current && outputAudioCtxRef.current.state !== 'closed') {
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    if (phaseRef.current === 'speaking') {
      setPhase(wsReadyRef.current ? 'listening' : 'idle');
    }
  }, []);

  const stopMicPipeline = useCallback(() => {
    if (processorNodeRef.current) {
      try {
        processorNodeRef.current.onaudioprocess = null;
        processorNodeRef.current.disconnect();
      } catch {}
      processorNodeRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {}
      sourceNodeRef.current = null;
    }
    if (muteGainRef.current) {
      try {
        muteGainRef.current.disconnect();
      } catch {}
      muteGainRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      mediaStreamRef.current = null;
    }
  }, []);

  const disconnectLiveSession = useCallback(() => {
    wsReadyRef.current = false;
    setIsConnected(false);
    stopMicPipeline();
    clearPlaybackQueue();

    if (wsRef.current) {
      const sock = wsRef.current;
      wsRef.current = null;
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
          sock.close(1000, 'User ended session');
        }
      } catch {}
    }

    amplitudeRef.current = 0;
    setPhase('idle');
    setIsMicMuted(false);
  }, [clearPlaybackQueue, stopMicPipeline]);

  useEffect(() => {
    if (!enabled) {
      disconnectLiveSession();
      setPanelOpen(false);
    }
  }, [enabled, disconnectLiveSession]);

  useEffect(() => {
    return () => {
      disconnectLiveSession();
      if (inputAudioCtxRef.current) {
        inputAudioCtxRef.current.close().catch(() => {});
        inputAudioCtxRef.current = null;
      }
      if (outputAudioCtxRef.current) {
        outputAudioCtxRef.current.close().catch(() => {});
        outputAudioCtxRef.current = null;
      }
    };
  }, [disconnectLiveSession]);

  // Unlock AudioContexts synchronously inside user tap (critical on iOS Safari)
  const ensureAudioContextsUnlocked = useCallback(() => {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      if (!inputAudioCtxRef.current || inputAudioCtxRef.current.state === 'closed') {
        try {
          inputAudioCtxRef.current = new AudioCtx({ sampleRate: 16000 });
        } catch {
          inputAudioCtxRef.current = new AudioCtx();
        }
      }
      if (inputAudioCtxRef.current.state === 'suspended') {
        inputAudioCtxRef.current.resume().catch(() => {});
      }
    } catch {}

    try {
      if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
        try {
          outputAudioCtxRef.current = new AudioCtx({ sampleRate: 24000 });
        } catch {
          outputAudioCtxRef.current = new AudioCtx();
        }
      }
      if (outputAudioCtxRef.current.state === 'suspended') {
        outputAudioCtxRef.current.resume().catch(() => {});
      }
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    } catch {}
  }, []);

  // Schedule incoming 24kHz PCM chunk gaplessly using Web Audio API
  const schedulePcm24kPlayback = useCallback((base64Data: string) => {
    const outCtx = outputAudioCtxRef.current;
    if (!outCtx || outCtx.state === 'closed') return;

    if (outCtx.state === 'suspended') {
      outCtx.resume().catch(() => {});
    }

    try {
      const { samples, rms } = decodePcm24kBase64ToFloat32(base64Data);
      if (samples.length === 0) return;

      const audioBuffer = outCtx.createBuffer(1, samples.length, 24000);
      audioBuffer.getChannelData(0).set(samples);

      const source = outCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(outCtx.destination);

      const now = outCtx.currentTime;
      const startTime = Math.max(now + 0.015, nextStartTimeRef.current);
      source.start(startTime);
      nextStartTimeRef.current = startTime + audioBuffer.duration;

      activeSourcesRef.current.add(source);
      setPhase('speaking');
      amplitudeRef.current = Math.min(1, Math.max(amplitudeRef.current * 0.6, rms * 3.8 + 0.18));

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0 && wsReadyRef.current) {
          if (speakDecayTimerRef.current) window.clearTimeout(speakDecayTimerRef.current);
          speakDecayTimerRef.current = window.setTimeout(() => {
            if (activeSourcesRef.current.size === 0 && wsReadyRef.current) {
              amplitudeRef.current = 0;
              setPhase('listening');
            }
          }, 180);
        }
      };
    } catch {}
  }, []);

  // 60fps Canvas 2D luminous cobalt-blue + cloud-white mist orb
  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const size = 160;
    canvas.width = size;
    canvas.height = size;
    let t = 0;

    const renderFrame = () => {
      t += 0.028;
      const curPhase = phaseRef.current;
      const amp = Math.min(1, Math.max(0, amplitudeRef.current));

      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
      ctx.clip();

      const bgGrad = ctx.createRadialGradient(
        size * 0.38,
        size * 0.28,
        8,
        size * 0.5,
        size * 0.55,
        size * 0.6
      );
      if (curPhase === 'listening') {
        bgGrad.addColorStop(0, '#60a5fa');
        bgGrad.addColorStop(0.45, '#2563eb');
        bgGrad.addColorStop(1, '#1e3a8a');
      } else if (curPhase === 'speaking') {
        bgGrad.addColorStop(0, '#93c5fd');
        bgGrad.addColorStop(0.5, '#3b82f6');
        bgGrad.addColorStop(1, '#1d4ed8');
      } else if (curPhase === 'connecting') {
        bgGrad.addColorStop(0, '#818cf8');
        bgGrad.addColorStop(0.5, '#2563eb');
        bgGrad.addColorStop(1, '#1e1b4b');
      } else {
        bgGrad.addColorStop(0, '#60a5fa');
        bgGrad.addColorStop(0.55, '#2563eb');
        bgGrad.addColorStop(1, '#1e40af');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, size, size);

      const glow = ctx.createRadialGradient(size * 0.5, size * 0.62, 6, size * 0.5, size * 0.65, size * 0.48);
      glow.addColorStop(0, `rgba(255, 255, 255, ${0.52 + amp * 0.35})`);
      glow.addColorStop(0.55, `rgba(219, 234, 254, ${0.28 + amp * 0.25})`);
      glow.addColorStop(1, 'rgba(147, 197, 253, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, size, size);

      const speed =
        curPhase === 'connecting'
          ? 2.4
          : curPhase === 'speaking'
          ? 1.95
          : curPhase === 'listening'
          ? 1.5
          : 0.75;
      const waveAmp =
        curPhase === 'speaking'
          ? 12 + amp * 26
          : curPhase === 'listening'
          ? 8 + amp * 22
          : curPhase === 'connecting'
          ? 13
          : 7;

      for (let layer = 0; layer < 3; layer++) {
        ctx.beginPath();
        const baseY = size * (0.58 + layer * 0.08);
        ctx.moveTo(0, size);
        for (let x = 0; x <= size; x += 4) {
          const norm = x / size;
          const dome = Math.sin(norm * Math.PI) * (10 + amp * 10);
          const y =
            baseY -
            dome +
            Math.sin(norm * 5.2 + t * speed + layer * 1.6) * waveAmp * 0.48 +
            Math.cos(norm * 3.1 - t * speed * 0.8 + layer) * waveAmp * 0.32;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(size, size);
        ctx.closePath();

        const cloudGrad = ctx.createLinearGradient(0, baseY - 24, 0, size);
        const alpha = layer === 0 ? 0.82 : layer === 1 ? 0.52 : 0.36;
        cloudGrad.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
        cloudGrad.addColorStop(0.55, `rgba(224, 242, 254, ${alpha * 0.85})`);
        cloudGrad.addColorStop(1, `rgba(147, 197, 253, ${alpha * 0.7})`);
        ctx.fillStyle = cloudGrad;
        ctx.fill();
      }

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2 - 2.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [enabled]);

  // Attach live microphone stream -> 16kHz PCM chunks -> WebSocket
  const startMicStreaming = useCallback(async () => {
    stopMicPipeline();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setShowTextInput(true);
      setErrorBanner("Micro indisponible : vous pouvez écrire à Aube ci-dessous, elle vous répondra à l'oral.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });
      if (!enabledRef.current || !wsRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      mediaStreamRef.current = stream;
      const inCtx = inputAudioCtxRef.current;
      if (!inCtx || inCtx.state === 'closed') return;
      if (inCtx.state === 'suspended') {
        await inCtx.resume().catch(() => {});
      }

      const source = inCtx.createMediaStreamSource(stream);
      const processor = inCtx.createScriptProcessor(2048, 1, 1);
      // Connect through a zero-gain node so ScriptProcessor runs without mic echo feedback
      const muteGain = inCtx.createGain();
      muteGain.gain.value = 0;

      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(inCtx.destination);

      sourceNodeRef.current = source;
      processorNodeRef.current = processor;
      muteGainRef.current = muteGain;

      const sampleRate = inCtx.sampleRate || 16000;

      processor.onaudioprocess = (ev) => {
        if (!wsReadyRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          return;
        }
        if (isMicMutedRef.current) {
          if (phaseRef.current === 'listening') amplitudeRef.current = 0;
          return;
        }

        const inputData = ev.inputBuffer.getChannelData(0);
        const { base64, rms } = encodeFloat32ToPcm16kBase64(inputData, sampleRate);

        if (phaseRef.current === 'listening') {
          amplitudeRef.current = Math.min(1, rms * 6.5);
        }

        try {
          wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
        } catch {}
      };
    } catch (err: any) {
      setShowTextInput(true);
      setErrorBanner(
        err?.name === 'NotAllowedError'
          ? "Autorisez le micro pour parler à Aube, ou écrivez-lui ci-dessous."
          : "Impossible d'activer le micro. Vous pouvez écrire ci-dessous."
      );
    }
  }, [stopMicPipeline]);

  // Connect to Gemini Live WebSocket (trying local/same-origin first, then Cloudflare Worker)
  const connectLiveSession = useCallback(async () => {
    if (!enabledRef.current) return;
    ensureAudioContextsUnlocked();
    disconnectLiveSession();
    setErrorBanner(null);
    setPanelOpen(true);
    setPhase('connecting');

    const urls = buildLiveVoiceWsUrls(contextRef.current);

    const tryUrl = (idx: number) => {
      if (!enabledRef.current || idx >= urls.length) {
        setPhase('idle');
        setErrorBanner("Connexion impossible avec le service vocal. Vérifiez votre connexion Internet.");
        return;
      }

      const wsUrl = urls[idx];
      let openedOrReady = false;
      let settled = false;

      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        const connectTimeout = window.setTimeout(() => {
          if (!openedOrReady && !settled) {
            settled = true;
            try {
              ws.close();
            } catch {}
            tryUrl(idx + 1);
          }
        }, 7000);

        ws.onopen = () => {
          openedOrReady = true;
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data || '{}'));
            if (msg.type === 'ready') {
              if (!settled) {
                settled = true;
                window.clearTimeout(connectTimeout);
                wsReadyRef.current = true;
                setIsConnected(true);
                setPhase('listening');
                setErrorBanner(null);
                void startMicStreaming();
              }
              return;
            }

            if (msg.type === 'inputTranscript' && msg.text) {
              if (turnFinishedRef.current) {
                currentInputBufRef.current = '';
                currentOutputBufRef.current = '';
                turnFinishedRef.current = false;
              }
              currentInputBufRef.current += msg.text;
              setLastUserText(currentInputBufRef.current.trim());
              return;
            }

            if (msg.type === 'outputTranscript' && msg.text) {
              currentOutputBufRef.current += msg.text;
              setLastAubeText(currentOutputBufRef.current.trim());
              return;
            }

            if (msg.type === 'audio' && msg.data) {
              schedulePcm24kPlayback(msg.data);
              return;
            }

            if (msg.type === 'interrupted') {
              // Natural real-time barge-in: user spoke while Aube was talking!
              clearPlaybackQueue();
              currentOutputBufRef.current = '';
              return;
            }

            if (msg.type === 'turnComplete') {
              turnFinishedRef.current = true;
              return;
            }

            if (msg.type === 'error' && msg.error) {
              setErrorBanner(String(msg.error));
            }
          } catch {}
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(connectTimeout);
            try {
              ws.close();
            } catch {}
            tryUrl(idx + 1);
          }
        };

        ws.onclose = () => {
          window.clearTimeout(connectTimeout);
          if (!settled) {
            settled = true;
            tryUrl(idx + 1);
            return;
          }
          if (wsRef.current === ws) {
            wsRef.current = null;
            wsReadyRef.current = false;
            setIsConnected(false);
            stopMicPipeline();
            clearPlaybackQueue();
            setPhase('idle');
          }
        };
      } catch {
        tryUrl(idx + 1);
      }
    };

    tryUrl(0);
  }, [
    clearPlaybackQueue,
    disconnectLiveSession,
    ensureAudioContextsUnlocked,
    schedulePcm24kPlayback,
    startMicStreaming,
    stopMicPipeline
  ]);

  const handleOrbTap = () => {
    triggerHaptic('medium');
    ensureAudioContextsUnlocked();

    if (!isConnected && phase !== 'connecting') {
      void connectLiveSession();
      return;
    }

    if (phase === 'speaking') {
      // Instant tap-to-interrupt Aube
      clearPlaybackQueue();
      return;
    }

    // Toggle panel visibility while keeping live voice session active
    setPanelOpen((prev) => !prev);
  };

  const handleToggleMute = () => {
    triggerHaptic('light');
    setIsMicMuted((prev) => !prev);
  };

  const handleSendTextMessage = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textDraft.trim();
    if (!trimmed) return;
    ensureAudioContextsUnlocked();
    triggerHaptic('light');
    setTextDraft('');
    setLastUserText(trimmed);
    currentInputBufRef.current = trimmed;
    currentOutputBufRef.current = '';
    turnFinishedRef.current = false;

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && wsReadyRef.current) {
      wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
    } else {
      void connectLiveSession();
    }
  };

  if (!enabled) return null;

  const statusText =
    phase === 'connecting'
      ? 'Appel en cours...'
      : phase === 'speaking'
      ? 'Aube vous répond'
      : phase === 'listening'
      ? isMicMuted
        ? 'Micro coupé'
        : 'En ligne · Parlez naturellement'
      : 'Touchez la bulle pour appeler Aube';

  return (
    <div
      className="fixed inset-x-0 z-40 pointer-events-none flex flex-col items-center px-3"
      style={{ bottom: 'calc(84px + env(safe-area-inset-bottom, 0px))' }}
    >
      <div className="w-full max-w-md flex flex-col items-center gap-2.5">
        {/* Expandable Glass HUD Card above the floating orb */}
        <AnimatePresence>
          {panelOpen && (
            <motion.div
              initial={{ opacity: 0, y: 14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.96 }}
              transition={{ type: 'spring', damping: 28, stiffness: 360 }}
              className="pointer-events-auto w-full rounded-[24px] bg-[var(--ios-surface)]/95 backdrop-blur-xl border border-[var(--ios-border)] shadow-[0_14px_38px_rgba(15,23,42,0.22)] p-3.5 space-y-2.5 text-[var(--ios-fg)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${
                      phase === 'listening' && !isMicMuted
                        ? 'bg-emerald-500 animate-ping'
                        : phase === 'speaking'
                        ? 'bg-blue-500 animate-pulse'
                        : phase === 'connecting'
                        ? 'bg-indigo-500 animate-pulse'
                        : 'bg-slate-400'
                    }`}
                  />
                  <span className="text-[13px] font-extrabold tracking-tight truncate">
                    Conseillère Aube · Appel vocal
                  </span>
                </div>

                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setShowTextInput((v) => !v);
                    }}
                    aria-label="Écrire un message à Aube"
                    title="Mode clavier"
                    className={`w-8 h-8 rounded-full flex items-center justify-center border text-[12px] ${
                      showTextInput
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-[var(--ios-bg)] text-[var(--ios-fg-secondary)] border-[var(--ios-border)]'
                    }`}
                  >
                    <Keyboard className="w-4 h-4" />
                  </button>

                  {isConnected && (
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      aria-label={isMicMuted ? 'Réactiver le micro' : 'Couper le micro'}
                      title={isMicMuted ? 'Réactiver le micro' : 'Couper le micro'}
                      className={`w-8 h-8 rounded-full flex items-center justify-center border ${
                        isMicMuted
                          ? 'bg-amber-500/15 border-amber-500/40 text-amber-600'
                          : 'bg-[var(--ios-bg)] border-[var(--ios-border)] text-blue-600'
                      }`}
                    >
                      {isMicMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setPanelOpen(false);
                    }}
                    aria-label="Réduire la fenêtre vocale"
                    className="w-8 h-8 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg-secondary)] flex items-center justify-center"
                  >
                    <ChevronDown className="w-4 h-4" />
                  </button>

                  {onDisable && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        disconnectLiveSession();
                        onDisable();
                      }}
                      aria-label="Désactiver la bulle Aube"
                      title="Désactiver"
                      className="w-8 h-8 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] text-red-500 flex items-center justify-center"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Live Transcript Preview */}
              {(lastUserText || lastAubeText) ? (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1 text-[13px] leading-snug">
                  {lastUserText && (
                    <p className="text-[var(--ios-fg-secondary)]">
                      <span className="font-bold text-[var(--ios-fg)]">{studentName?.split(' ')[0] || 'Vous'} :</span>{' '}
                      « {lastUserText} »
                    </p>
                  )}
                  {lastAubeText && (
                    <p className="text-[var(--ios-fg)] font-medium bg-blue-500/8 border border-blue-500/15 rounded-[14px] px-3 py-2">
                      {lastAubeText}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
                  {isConnected
                    ? `Je vous écoute ${studentName ? studentName.split(' ')[0] : ''} ! Posez votre question naturellement, vous pouvez même m'interrompre à tout moment.`
                    : `Touchez le bouton ci-dessous pour parler avec le service CROU (menu du jour, tickets, paiement, file d'attente).`}
                </p>
              )}

              {errorBanner && (
                <p className="text-[12px] font-semibold text-amber-600 dark:text-amber-400">
                  {errorBanner}
                </p>
              )}

              {/* Optional text input during live session */}
              {showTextInput && (
                <form onSubmit={handleSendTextMessage} className="flex items-center gap-2 pt-0.5">
                  <input
                    type="text"
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    placeholder="Écrivez à Aube..."
                    className="flex-1 min-h-[40px] px-3.5 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[14px] text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={!textDraft.trim()}
                    aria-label="Envoyer à Aube"
                    className="w-10 h-10 rounded-[14px] bg-blue-600 text-white flex items-center justify-center disabled:opacity-45"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              )}

              {/* Footer status + Hang up */}
              <div className="flex items-center justify-between gap-2 pt-0.5 text-[12px]">
                <span className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                  <span>{statusText}</span>
                </span>

                {isConnected ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('medium');
                      disconnectLiveSession();
                    }}
                    className="px-2.5 py-1 rounded-[10px] font-bold border bg-red-500/12 border-red-500/35 text-red-600 dark:text-red-400 flex items-center gap-1"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    <span>Raccrocher</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('medium');
                      void connectLiveSession();
                    }}
                    disabled={phase === 'connecting'}
                    className="px-2.5 py-1 rounded-[10px] font-bold border bg-blue-600 text-white border-blue-600 disabled:opacity-50"
                  >
                    {phase === 'connecting' ? 'Connexion...' : 'Appeler'}
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Floating Cobalt-Blue Mist Sphere (Hovering Bottom Orb) */}
        <div className="pointer-events-auto relative flex items-center justify-center">
          <motion.div
            animate={{
              scale:
                phase === 'listening'
                  ? [1, 1.18, 1]
                  : phase === 'speaking'
                  ? [1, 1.15, 1]
                  : phase === 'connecting'
                  ? [1, 1.08, 1]
                  : [1, 1.04, 1],
              opacity: phase === 'idle' ? 0.35 : 0.78
            }}
            transition={{
              repeat: Infinity,
              duration: phase === 'listening' ? 1.1 : phase === 'speaking' ? 0.85 : 2.6,
              ease: 'easeInOut'
            }}
            className="absolute inset-0 rounded-full bg-blue-500/40 blur-md"
          />

          <motion.button
            type="button"
            onClick={handleOrbTap}
            whileTap={{ scale: 0.92 }}
            animate={{
              y: phase === 'idle' ? [0, -4, 0] : 0,
              scale: phase === 'listening' || phase === 'speaking' ? 1.08 : 1
            }}
            transition={{
              y: { repeat: Infinity, duration: 3.2, ease: 'easeInOut' },
              scale: { type: 'spring', stiffness: 320, damping: 22 }
            }}
            aria-label={statusText}
            title={statusText}
            className="relative w-[70px] h-[70px] rounded-full overflow-hidden shadow-[0_12px_30px_rgba(37,99,235,0.45)] border-2 border-white/80 dark:border-blue-300/50 focus:outline-none"
          >
            <canvas ref={canvasRef} className="w-full h-full block" />

            <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
              {phase === 'connecting' ? (
                <Loader2 className="w-6 h-6 text-white drop-shadow-md animate-spin" />
              ) : phase === 'listening' ? (
                isMicMuted ? (
                  <MicOff className="w-6 h-6 text-white/90 drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]" />
                ) : (
                  <Mic className="w-6 h-6 text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]" />
                )
              ) : phase === 'speaking' ? (
                <Volume2 className="w-6 h-6 text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]" />
              ) : null}
            </span>
          </motion.button>

          {/* Quick hang-up button beside orb while live call is active */}
          {isConnected && (
            <motion.button
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              type="button"
              onClick={() => {
                triggerHaptic('medium');
                disconnectLiveSession();
              }}
              aria-label="Raccrocher l'appel vocal Aube"
              className="absolute -right-11 w-9 h-9 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-red-500 shadow-lg flex items-center justify-center"
            >
              <PhoneOff className="w-4 h-4" />
            </motion.button>
          )}
        </div>
      </div>
    </div>
  );
};
