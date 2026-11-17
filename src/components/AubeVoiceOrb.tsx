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
  Sparkles,
  Keyboard
} from 'lucide-react';
import {
  converseWithAubeVoice,
  speakWithAubeTts,
  VoiceHistoryTurn
} from '../services/voiceAssistant';
import { triggerHaptic } from '../utils/haptics';

type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface Props {
  enabled: boolean;
  studentName?: string;
  contextSummary: string;
  onDisable?: () => void;
}

function pickSupportedRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/aac',
    'audio/ogg;codecs=opus'
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {}
  }
  return '';
}

export const AubeVoiceOrb: React.FC<Props> = ({
  enabled,
  studentName,
  contextSummary,
  onDisable
}) => {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [panelOpen, setPanelOpen] = useState<boolean>(false);
  const [showTextInput, setShowTextInput] = useState<boolean>(false);
  const [textDraft, setTextDraft] = useState<string>('');
  const [autoContinue, setAutoContinue] = useState<boolean>(true);
  const [lastUserText, setLastUserText] = useState<string>('');
  const [lastAubeText, setLastAubeText] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [history, setHistory] = useState<VoiceHistoryTurn[]>([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const amplitudeRef = useRef<number>(0);
  const phaseRef = useRef<VoicePhase>('idle');
  const enabledRef = useRef<boolean>(enabled);
  const autoContinueRef = useRef<boolean>(autoContinue);
  const historyRef = useRef<VoiceHistoryTurn[]>(history);
  const contextRef = useRef<string>(contextSummary);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const vadRafRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const discardOnStopRef = useRef<boolean>(false);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    autoContinueRef.current = autoContinue;
  }, [autoContinue]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    contextRef.current = contextSummary;
  }, [contextSummary]);

  const stopPlayback = useCallback(() => {
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.currentTime = 0;
        audioElRef.current.onended = null;
        audioElRef.current.onerror = null;
      } catch {}
      audioElRef.current = null;
    }
    if (audioUrlRef.current) {
      try {
        URL.revokeObjectURL(audioUrlRef.current);
      } catch {}
      audioUrlRef.current = null;
    }
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {}
    amplitudeRef.current = 0;
  }, []);

  const stopMicCapture = useCallback((discardAudio: boolean) => {
    discardOnStopRef.current = discardAudio;
    if (vadRafRef.current) {
      cancelAnimationFrame(vadRafRef.current);
      vadRafRef.current = null;
    }
    if (mediaRecorderRef.current) {
      try {
        if (mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {}
      if (discardAudio) {
        mediaRecorderRef.current = null;
      }
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      mediaStreamRef.current = null;
    }
    analyserRef.current = null;
    if (discardAudio) {
      amplitudeRef.current = 0;
    }
  }, []);

  const stopEverything = useCallback(() => {
    stopMicCapture(true);
    stopPlayback();
    setPhase('idle');
  }, [stopMicCapture, stopPlayback]);

  // Stop streams if disabled in ProfileView
  useEffect(() => {
    if (!enabled) {
      stopEverything();
      setPanelOpen(false);
    }
  }, [enabled, stopEverything]);

  useEffect(() => {
    return () => {
      stopEverything();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [stopEverything]);

  // Ensure AudioContext is unlocked inside direct user gesture (essential for iOS Safari)
  const ensureAudioUnlocked = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
        if (audioCtxRef.current.state === 'suspended') {
          audioCtxRef.current.resume().catch(() => {});
        }
      }
    } catch {}
  }, []);

  // 60fps Canvas 2D luminous cobalt-blue + cloud-white mist orb inspired by IMG_1924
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

      // Base sky-cobalt gradient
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
      } else if (curPhase === 'thinking') {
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

      // Soft upper cloud highlight glow
      const glow = ctx.createRadialGradient(size * 0.5, size * 0.62, 6, size * 0.5, size * 0.65, size * 0.48);
      glow.addColorStop(0, `rgba(255, 255, 255, ${0.52 + amp * 0.35})`);
      glow.addColorStop(0.55, `rgba(219, 234, 254, ${0.28 + amp * 0.25})`);
      glow.addColorStop(1, 'rgba(147, 197, 253, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, size, size);

      // Layered drifting white cloud waves (like ChatGPT blue mist orb)
      const speed = curPhase === 'thinking' ? 2.4 : curPhase === 'speaking' ? 1.85 : curPhase === 'listening' ? 1.5 : 0.75;
      const waveAmp =
        curPhase === 'speaking'
          ? 12 + amp * 24
          : curPhase === 'listening'
          ? 8 + amp * 20
          : curPhase === 'thinking'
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

      // Inner specular rim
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

  const startListeningRef = useRef<() => Promise<void>>(async () => {});

  const playAubeWav = useCallback(
    async (audioBase64: string, mimeType: string = 'audio/wav', canAutoResumeMic: boolean = true) => {
      stopPlayback();
      if (!enabledRef.current) return;

      try {
        const byteStr = atob(audioBase64);
        const len = byteStr.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = byteStr.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        const audio = new Audio(url);
        audio.setAttribute('playsinline', 'true');
        audioElRef.current = audio;

        setPhase('speaking');

        // Animate orb waves while Aube speaks (AnalyserNode when supported, plus smooth fallback)
        let speakAnimRaf = 0;
        let analyser: AnalyserNode | null = null;
        let dataArr: Uint8Array | null = null;

        try {
          if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
            if (audioCtxRef.current.state === 'suspended') {
              await audioCtxRef.current.resume().catch(() => {});
            }
            const srcNode = audioCtxRef.current.createMediaElementSource(audio);
            analyser = audioCtxRef.current.createAnalyser();
            analyser.fftSize = 128;
            srcNode.connect(analyser);
            analyser.connect(audioCtxRef.current.destination);
            dataArr = new Uint8Array(analyser.frequencyBinCount);
          }
        } catch {
          analyser = null;
        }

        const tickSpeakWave = () => {
          if (phaseRef.current !== 'speaking') return;
          if (analyser && dataArr) {
            analyser.getByteFrequencyData(dataArr);
            let sum = 0;
            for (let i = 0; i < dataArr.length; i++) sum += dataArr[i];
            const avg = sum / (dataArr.length * 255);
            amplitudeRef.current = Math.min(1, avg * 2.4 + 0.12);
          } else {
            amplitudeRef.current = 0.35 + Math.abs(Math.sin(performance.now() * 0.009)) * 0.45;
          }
          speakAnimRaf = requestAnimationFrame(tickSpeakWave);
        };
        speakAnimRaf = requestAnimationFrame(tickSpeakWave);

        audio.onended = () => {
          cancelAnimationFrame(speakAnimRaf);
          amplitudeRef.current = 0;
          stopPlayback();
          if (enabledRef.current && canAutoResumeMic && autoContinueRef.current) {
            setTimeout(() => {
              if (enabledRef.current && phaseRef.current === 'speaking') {
                void startListeningRef.current();
              } else if (enabledRef.current && phaseRef.current !== 'listening') {
                setPhase('idle');
              }
            }, 320);
          } else {
            setPhase('idle');
          }
        };

        audio.onerror = () => {
          cancelAnimationFrame(speakAnimRaf);
          amplitudeRef.current = 0;
          stopPlayback();
          setPhase('idle');
          setErrorBanner("Lecture audio bloquée par le navigateur. Touchez la bulle pour réessayer.");
        };

        await audio.play();
      } catch (err: any) {
        stopPlayback();
        setPhase('idle');
        setErrorBanner(err?.message || "Impossible de lire la voix d'Aube sur cet appareil.");
      }
    },
    [stopPlayback]
  );

  const speakWithBrowserFallback = useCallback(
    (text: string, canAutoResumeMic: boolean) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
        setPhase('idle');
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'fr-FR';
        utter.rate = 1.0;
        utter.pitch = 1.05;
        const voices = window.speechSynthesis.getVoices() || [];
        const frFemale =
          voices.find(
            (v) =>
              v.lang.toLowerCase().startsWith('fr') &&
              /amelie|audrey|thomas|marie|aurelie|julie|hortense|denise|google/i.test(v.name)
          ) || voices.find((v) => v.lang.toLowerCase().startsWith('fr'));
        if (frFemale) utter.voice = frFemale;

        setPhase('speaking');
        let raf = 0;
        const pulse = () => {
          if (phaseRef.current !== 'speaking') return;
          amplitudeRef.current = 0.35 + Math.abs(Math.sin(performance.now() * 0.01)) * 0.45;
          raf = requestAnimationFrame(pulse);
        };
        raf = requestAnimationFrame(pulse);

        utter.onend = () => {
          cancelAnimationFrame(raf);
          amplitudeRef.current = 0;
          if (enabledRef.current && canAutoResumeMic && autoContinueRef.current) {
            setTimeout(() => {
              if (enabledRef.current) void startListeningRef.current();
            }, 300);
          } else {
            setPhase('idle');
          }
        };
        utter.onerror = () => {
          cancelAnimationFrame(raf);
          amplitudeRef.current = 0;
          setPhase('idle');
        };
        window.speechSynthesis.speak(utter);
      } catch {
        amplitudeRef.current = 0;
        setPhase('idle');
      }
    },
    []
  );

  const sendVoiceTurn = useCallback(
    async (payload: { audioBlob?: Blob; prompt?: string }) => {
      if (!enabledRef.current) return;
      setPhase('thinking');
      setErrorBanner(null);

      try {
        const res = await converseWithAubeVoice({
          audioBlob: payload.audioBlob,
          prompt: payload.prompt,
          history: historyRef.current.slice(-6),
          context: contextRef.current
        });

        if (!enabledRef.current) return;

        const cleanTranscript = (res.transcript || payload.prompt || '').trim();
        const cleanReply = (res.reply || '').trim();

        if (cleanTranscript) setLastUserText(cleanTranscript);
        if (cleanReply) setLastAubeText(cleanReply);

        if (cleanTranscript || cleanReply) {
          setHistory((prev) => {
            const next = [...prev];
            if (cleanTranscript) next.push({ role: 'user', text: cleanTranscript });
            if (cleanReply) next.push({ role: 'model', text: cleanReply });
            return next.slice(-10);
          });
        }

        if (res.audioBase64) {
          await playAubeWav(res.audioBase64, res.mimeType || 'audio/wav', Boolean(payload.audioBlob));
        } else if (cleanReply) {
          speakWithBrowserFallback(cleanReply, Boolean(payload.audioBlob));
        } else {
          setPhase('idle');
        }
      } catch (err: any) {
        setPhase('idle');
        setErrorBanner(err?.message || "Erreur de communication avec Aube.");
      }
    },
    [playAubeWav, speakWithBrowserFallback]
  );

  const startListening = useCallback(async () => {
    if (!enabledRef.current) return;
    ensureAudioUnlocked();
    stopPlayback();
    stopMicCapture(true);
    setErrorBanner(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setPanelOpen(true);
      setShowTextInput(true);
      setPhase('idle');
      setErrorBanner("Microphone indisponible ici : vous pouvez écrire à Aube ci-dessous, elle vous répondra à l'oral.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      mediaStreamRef.current = stream;

      const mimeType = pickSupportedRecorderMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      discardOnStopRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const shouldDiscard = discardOnStopRef.current;
        const recordedType = recorder.mimeType || mimeType || 'audio/webm';
        const parts = [...chunksRef.current];
        chunksRef.current = [];
        mediaRecorderRef.current = null;

        if (shouldDiscard || parts.length === 0 || !enabledRef.current) {
          return;
        }
        const blob = new Blob(parts, { type: recordedType });
        if (blob.size < 900) {
          setPhase('idle');
          return;
        }
        void sendVoiceTurn({ audioBlob: blob });
      };

      recorder.start(250);
      setPhase('listening');
      setPanelOpen(true);

      // VAD & real-time orb animation
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume().catch(() => {});
        }
        const source = audioCtxRef.current.createMediaStreamSource(stream);
        const analyser = audioCtxRef.current.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyserRef.current = analyser;

        const timeData = new Uint8Array(analyser.fftSize);
        const startedAt = performance.now();
        let heardSpeech = false;
        let lastSpeechAt = startedAt;

        const monitor = () => {
          if (phaseRef.current !== 'listening' || !analyserRef.current) return;
          analyserRef.current.getByteTimeDomainData(timeData);
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i++) {
            const v = (timeData[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          amplitudeRef.current = Math.min(1, rms * 5.2);

          const now = performance.now();
          if (rms > 0.032) {
            heardSpeech = true;
            lastSpeechAt = now;
          }

          // Auto-send ~1.25s after user finishes speaking, or after 15s max
          if ((heardSpeech && now - lastSpeechAt > 1250) || now - startedAt > 15000) {
            stopMicCapture(false);
            return;
          }

          vadRafRef.current = requestAnimationFrame(monitor);
        };
        vadRafRef.current = requestAnimationFrame(monitor);
      }
    } catch (err: any) {
      stopMicCapture(true);
      setPhase('idle');
      setPanelOpen(true);
      setShowTextInput(true);
      setErrorBanner(
        err?.name === 'NotAllowedError'
          ? "Autorisez le micro pour parler à Aube, ou écrivez-lui ci-dessous."
          : "Impossible d'accéder au micro. Écrivez votre question ci-dessous."
      );
    }
  }, [ensureAudioUnlocked, sendVoiceTurn, stopMicCapture, stopPlayback]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Greet student softly on first activation if they tap the orb or open it
  const handleOrbTap = () => {
    triggerHaptic('medium');
    ensureAudioUnlocked();

    if (phase === 'listening') {
      // Finish recording immediately and send
      stopMicCapture(false);
      return;
    }

    if (phase === 'speaking') {
      // Natural barge-in: interrupt Aube and start listening immediately
      stopPlayback();
      void startListening();
      return;
    }

    if (phase === 'thinking') {
      return;
    }

    setPanelOpen(true);
    void startListening();
  };

  const handleSendTextMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textDraft.trim();
    if (!trimmed || phase === 'thinking') return;
    ensureAudioUnlocked();
    triggerHaptic('light');
    setTextDraft('');
    stopMicCapture(true);
    stopPlayback();
    await sendVoiceTurn({ prompt: trimmed });
  };

  const handleReplayLastVoice = async () => {
    if (!lastAubeText || phase === 'thinking') return;
    ensureAudioUnlocked();
    triggerHaptic('light');
    try {
      setPhase('thinking');
      const tts = await speakWithAubeTts(lastAubeText);
      if (tts.audioBase64) {
        await playAubeWav(tts.audioBase64, tts.mimeType || 'audio/wav', false);
      } else {
        speakWithBrowserFallback(lastAubeText, false);
      }
    } catch {
      speakWithBrowserFallback(lastAubeText, false);
    }
  };

  if (!enabled) return null;

  const statusText =
    phase === 'listening'
      ? 'Aube vous écoute...'
      : phase === 'thinking'
      ? 'Aube réfléchit...'
      : phase === 'speaking'
      ? 'Aube vous parle'
      : 'Touchez la bulle pour parler';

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
                      phase === 'listening'
                        ? 'bg-blue-500 animate-ping'
                        : phase === 'speaking'
                        ? 'bg-sky-400 animate-pulse'
                        : phase === 'thinking'
                        ? 'bg-indigo-500 animate-pulse'
                        : 'bg-emerald-500'
                    }`}
                  />
                  <span className="text-[13px] font-extrabold tracking-tight truncate">
                    Aube · Assistante vocale CROU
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

                  {lastAubeText && phase !== 'thinking' && (
                    <button
                      type="button"
                      onClick={handleReplayLastVoice}
                      aria-label="Réécouter la réponse d'Aube"
                      title="Réécouter"
                      className="w-8 h-8 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] text-blue-600 flex items-center justify-center"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      stopEverything();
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
                        stopEverything();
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

              {/* Conversation preview */}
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
                  Bonjour {studentName ? studentName.split(' ')[0] : 'cher étudiant'} ! Posez-moi une question à l'oral sur le menu du jour, vos tickets, les frais Jeko ou le radar du Resto U.
                </p>
              )}

              {errorBanner && (
                <p className="text-[12px] font-semibold text-amber-600 dark:text-amber-400">
                  {errorBanner}
                </p>
              )}

              {/* Optional text fallback */}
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
                    disabled={!textDraft.trim() || phase === 'thinking'}
                    aria-label="Envoyer à Aube"
                    className="w-10 h-10 rounded-[14px] bg-blue-600 text-white flex items-center justify-center disabled:opacity-45"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              )}

              {/* Footer controls */}
              <div className="flex items-center justify-between gap-2 pt-0.5 text-[12px]">
                <span className="font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{statusText}</span>
                </span>

                <button
                  type="button"
                  onClick={() => setAutoContinue((v) => !v)}
                  className={`px-2.5 py-1 rounded-[10px] font-bold border transition-colors ${
                    autoContinue
                      ? 'bg-blue-600/12 border-blue-500/35 text-blue-600 dark:text-blue-400'
                      : 'bg-[var(--ios-bg)] border-[var(--ios-border)] text-[var(--ios-fg-secondary)]'
                  }`}
                >
                  {autoContinue ? 'Dialogue continu : ON' : 'Dialogue continu : OFF'}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Floating Cobalt-Blue Mist Sphere (Hovering Bottom Orb) */}
        <div className="pointer-events-auto relative flex items-center justify-center">
          {/* Outer reactive aura ring */}
          <motion.div
            animate={{
              scale:
                phase === 'listening'
                  ? [1, 1.18, 1]
                  : phase === 'speaking'
                  ? [1, 1.14, 1]
                  : phase === 'thinking'
                  ? [1, 1.08, 1]
                  : [1, 1.04, 1],
              opacity: phase === 'idle' ? 0.35 : 0.72
            }}
            transition={{
              repeat: Infinity,
              duration: phase === 'listening' ? 1.1 : phase === 'speaking' ? 0.9 : 2.6,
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

            {/* Subtle overlay state glyph */}
            <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
              {phase === 'thinking' ? (
                <Loader2 className="w-6 h-6 text-white drop-shadow-md animate-spin" />
              ) : phase === 'listening' ? (
                <Mic className="w-6 h-6 text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]" />
              ) : phase === 'speaking' ? (
                <Volume2 className="w-6 h-6 text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]" />
              ) : null}
            </span>
          </motion.button>

          {/* Quick stop mic button beside orb while listening/speaking */}
          {(phase === 'listening' || phase === 'speaking') && (
            <motion.button
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                stopEverything();
              }}
              aria-label="Arrêter l'écoute ou la voix"
              className="absolute -right-11 w-9 h-9 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] shadow-lg flex items-center justify-center"
            >
              <MicOff className="w-4 h-4 text-red-500" />
            </motion.button>
          )}
        </div>
      </div>
    </div>
  );
};
