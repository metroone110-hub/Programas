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

// Tiny valid 20ms silent WAV data URI used solely to unlock iOS Safari <audio> inside a user tap
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function pickSupportedRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const isSafari =
    typeof navigator !== 'undefined' &&
    /safari/i.test(navigator.userAgent) &&
    !/chrome|crios|android/i.test(navigator.userAgent);
  const candidates = isSafari
    ? ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {}
  }
  return '';
}

function base64ToUint8Array(b64: string): Uint8Array {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) {
    bytes[i] = byteStr.charCodeAt(i);
  }
  return bytes;
}

function ensureWavUint8Array(rawBytes: Uint8Array, mimeType?: string): Uint8Array {
  if (
    rawBytes.length >= 4 &&
    rawBytes[0] === 0x52 &&
    rawBytes[1] === 0x49 &&
    rawBytes[2] === 0x46 &&
    rawBytes[3] === 0x46
  ) {
    return rawBytes;
  }
  const rateMatch = String(mimeType || '').match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const wavBytes = new Uint8Array(44 + rawBytes.length);
  const view = new DataView(wavBytes.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) wavBytes[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + rawBytes.length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, rawBytes.length, true);
  wavBytes.set(rawBytes, 44);
  return wavBytes;
}

function formatFriendlyVoiceError(rawErr?: string): string | null {
  if (!rawErr) return null;
  const lower = rawErr.toLowerCase();
  if (lower.includes('deleted or disabled') || lower.includes('service account')) {
    return "Voix studio Google temporairement suspendue (clé serveur désactivée) — mode local actif.";
  }
  if (lower.includes('notallowed') || lower.includes('permission') || lower.includes('not allowed')) {
    return "Autorisez le micro et touchez la bulle pour parler à Aube.";
  }
  return rawErr;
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
  const [voiceDetected, setVoiceDetected] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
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
  const streamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const vadRafRef = useRef<number | null>(null);
  const bufferSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const speakAnimRafRef = useRef<number | null>(null);
  const unlockedAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioUnlockedOnceRef = useRef<boolean>(false);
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

  const releaseMicStream = useCallback(() => {
    if (streamSourceRef.current) {
      try {
        streamSourceRef.current.disconnect();
      } catch {}
      streamSourceRef.current = null;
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
  }, []);

  const muteMicStream = useCallback((muted: boolean) => {
    if (!mediaStreamRef.current) return;
    mediaStreamRef.current.getAudioTracks().forEach((t) => {
      try {
        t.enabled = !muted;
      } catch {}
    });
  }, []);

  const stopPlayback = useCallback(() => {
    if (speakAnimRafRef.current) {
      cancelAnimationFrame(speakAnimRafRef.current);
      speakAnimRafRef.current = null;
    }
    if (bufferSourceRef.current) {
      try {
        bufferSourceRef.current.onended = null;
        bufferSourceRef.current.stop();
        bufferSourceRef.current.disconnect();
      } catch {}
      bufferSourceRef.current = null;
    }
    if (unlockedAudioRef.current) {
      try {
        unlockedAudioRef.current.pause();
        unlockedAudioRef.current.currentTime = 0;
        unlockedAudioRef.current.onended = null;
        unlockedAudioRef.current.onerror = null;
      } catch {}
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

  const stopMicCapture = useCallback(
    (discardAudio: boolean) => {
      discardOnStopRef.current = discardAudio;
      if (vadRafRef.current) {
        cancelAnimationFrame(vadRafRef.current);
        vadRafRef.current = null;
      }
      setVoiceDetected(false);
      setMicLevel(0);

      const rec = mediaRecorderRef.current;
      if (rec) {
        try {
          if (rec.state === 'recording') {
            try {
              rec.requestData();
            } catch {}
            rec.stop();
          } else if (rec.state !== 'inactive') {
            rec.stop();
          }
        } catch {}
        if (discardAudio) {
          mediaRecorderRef.current = null;
        }
      }

      if (discardAudio) {
        releaseMicStream();
        amplitudeRef.current = 0;
      }
    },
    [releaseMicStream]
  );

  const stopEverything = useCallback(() => {
    stopMicCapture(true);
    stopPlayback();
    setPhase('idle');
  }, [stopMicCapture, stopPlayback]);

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

  // Synchronously unlock WebAudio + reusable <audio> element during direct user tap (crucial for iOS Safari)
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
        // Play a 1-sample silent buffer inside gesture so iOS unlocks WebAudio output permanently
        try {
          const ctx = audioCtxRef.current;
          const silentBuf = ctx.createBuffer(1, 1, 22050);
          const src = ctx.createBufferSource();
          src.buffer = silentBuf;
          src.connect(ctx.destination);
          src.start(0);
        } catch {}
      }
      if (!unlockedAudioRef.current) {
        const el = new Audio();
        el.setAttribute('playsinline', 'true');
        el.preload = 'auto';
        unlockedAudioRef.current = el;
      }
      if (!audioUnlockedOnceRef.current && unlockedAudioRef.current) {
        audioUnlockedOnceRef.current = true;
        unlockedAudioRef.current.src = SILENT_WAV_DATA_URI;
        unlockedAudioRef.current.volume = 0.01;
        unlockedAudioRef.current.play().then(() => {
          if (unlockedAudioRef.current) {
            unlockedAudioRef.current.pause();
            unlockedAudioRef.current.volume = 1;
          }
        }).catch(() => {
          audioUnlockedOnceRef.current = false;
        });
      }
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

    const renderFrame = (now: number) => {
      const t = now * 0.0018;
      const curPhase = phaseRef.current;
      const amp = amplitudeRef.current;

      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
      ctx.clip();

      const bgGrad = ctx.createRadialGradient(
        size * 0.32,
        size * 0.24,
        6,
        size * 0.5,
        size * 0.55,
        size * 0.72
      );
      if (curPhase === 'listening') {
        bgGrad.addColorStop(0, '#7dd3fc');
        bgGrad.addColorStop(0.45, '#2563eb');
        bgGrad.addColorStop(1, '#0f172a');
      } else if (curPhase === 'speaking') {
        bgGrad.addColorStop(0, '#93c5fd');
        bgGrad.addColorStop(0.5, '#1d4ed8');
        bgGrad.addColorStop(1, '#1e3a8a');
      } else if (curPhase === 'thinking') {
        bgGrad.addColorStop(0, '#a5b4fc');
        bgGrad.addColorStop(0.5, '#3b82f6');
        bgGrad.addColorStop(1, '#172554');
      } else {
        bgGrad.addColorStop(0, '#60a5fa');
        bgGrad.addColorStop(0.52, '#1d4ed8');
        bgGrad.addColorStop(1, '#0f172a');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, size, size);

      const speed =
        curPhase === 'thinking'
          ? 2.4
          : curPhase === 'speaking'
          ? 1.85
          : curPhase === 'listening'
          ? 1.5
          : 0.75;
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

  const handleTurnPlaybackFinished = useCallback(
    (canAutoResumeMic: boolean) => {
      amplitudeRef.current = 0;
      stopPlayback();
      const hasLiveMic = Boolean(
        mediaStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live')
      );
      if (enabledRef.current && canAutoResumeMic && autoContinueRef.current && hasLiveMic) {
        setTimeout(() => {
          if (enabledRef.current && phaseRef.current !== 'thinking') {
            void startListeningRef.current();
          }
        }, 220);
      } else {
        setPhase('idle');
      }
    },
    [stopPlayback]
  );

  const playAubeWav = useCallback(
    async (audioBase64: string, mimeType: string = 'audio/wav', canAutoResumeMic: boolean = true) => {
      stopPlayback();
      if (!enabledRef.current) return;

      try {
        const rawBytes = base64ToUint8Array(audioBase64);
        const wavBytes = ensureWavUint8Array(rawBytes, mimeType);
        const ctx = audioCtxRef.current;

        // Preferred path on iOS Safari & modern browsers: decodeAudioData + AudioBufferSourceNode
        if (ctx && ctx.state !== 'closed') {
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }
          try {
            const decoded = await ctx.decodeAudioData(wavBytes.buffer.slice(0));
            if (!enabledRef.current) return;

            const src = ctx.createBufferSource();
            src.buffer = decoded;
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 128;
            src.connect(analyser);
            analyser.connect(ctx.destination);
            bufferSourceRef.current = src;

            setPhase('speaking');
            const dataArr = new Uint8Array(analyser.frequencyBinCount);
            const tickSpeakWave = () => {
              if (phaseRef.current !== 'speaking') return;
              analyser.getByteFrequencyData(dataArr);
              let sum = 0;
              for (let i = 0; i < dataArr.length; i++) sum += dataArr[i];
              amplitudeRef.current = Math.min(1, (sum / (dataArr.length * 255)) * 2.6 + 0.14);
              speakAnimRafRef.current = requestAnimationFrame(tickSpeakWave);
            };
            speakAnimRafRef.current = requestAnimationFrame(tickSpeakWave);

            src.onended = () => {
              if (bufferSourceRef.current === src) {
                handleTurnPlaybackFinished(canAutoResumeMic);
              }
            };
            src.start(0);
            return;
          } catch {
            // Fall through to pre-unlocked <audio> element
          }
        }

        const blob = new Blob([wavBytes], { type: 'audio/wav' });
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        const audio = unlockedAudioRef.current || new Audio();
        audio.setAttribute('playsinline', 'true');
        audio.volume = 1;
        audio.src = url;
        unlockedAudioRef.current = audio;

        setPhase('speaking');
        const tickFallbackWave = () => {
          if (phaseRef.current !== 'speaking') return;
          amplitudeRef.current = 0.35 + Math.abs(Math.sin(performance.now() * 0.009)) * 0.45;
          speakAnimRafRef.current = requestAnimationFrame(tickFallbackWave);
        };
        speakAnimRafRef.current = requestAnimationFrame(tickFallbackWave);

        audio.onended = () => handleTurnPlaybackFinished(canAutoResumeMic);
        audio.onerror = () => {
          stopPlayback();
          setPhase('idle');
          setErrorBanner("Lecture audio impossible sur cet appareil. Touchez le bouton haut-parleur.");
        };

        await audio.play();
      } catch (err: any) {
        stopPlayback();
        setPhase('idle');
        setErrorBanner(
          formatFriendlyVoiceError(err?.message) ||
            "Touchez l'icône haut-parleur pour réécouter la réponse d'Aube."
        );
      }
    },
    [handleTurnPlaybackFinished, stopPlayback]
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
        utter.rate = 1.03;
        utter.pitch = 1.05;
        const voices = window.speechSynthesis.getVoices() || [];
        const frFemale =
          voices.find(
            (v) =>
              v.lang.toLowerCase().startsWith('fr') &&
              /amelie|audrey|marie|aurelie|julie|hortense|denise|google/i.test(v.name)
          ) || voices.find((v) => v.lang.toLowerCase().startsWith('fr'));
        if (frFemale) utter.voice = frFemale;

        setPhase('speaking');
        const pulse = () => {
          if (phaseRef.current !== 'speaking') return;
          amplitudeRef.current = 0.35 + Math.abs(Math.sin(performance.now() * 0.01)) * 0.45;
          speakAnimRafRef.current = requestAnimationFrame(pulse);
        };
        speakAnimRafRef.current = requestAnimationFrame(pulse);

        const finishUtter = () => {
          if (speakAnimRafRef.current) {
            cancelAnimationFrame(speakAnimRafRef.current);
            speakAnimRafRef.current = null;
          }
          handleTurnPlaybackFinished(canAutoResumeMic);
        };
        utter.onend = finishUtter;
        utter.onerror = () => {
          if (speakAnimRafRef.current) {
            cancelAnimationFrame(speakAnimRafRef.current);
            speakAnimRafRef.current = null;
          }
          amplitudeRef.current = 0;
          setPhase('idle');
        };
        window.speechSynthesis.speak(utter);
      } catch {
        amplitudeRef.current = 0;
        setPhase('idle');
      }
    },
    [handleTurnPlaybackFinished]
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

        const apiNotice = formatFriendlyVoiceError(res.upstreamError || res.ttsError);
        if (apiNotice) {
          setErrorBanner(apiNotice);
        }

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
        setErrorBanner(
          formatFriendlyVoiceError(err?.message) || 'Erreur de communication avec Aube.'
        );
      }
    },
    [playAubeWav, speakWithBrowserFallback]
  );

  const startListening = useCallback(async () => {
    if (!enabledRef.current) return;
    ensureAudioUnlocked();
    stopPlayback();
    stopMicCapture(false);
    setErrorBanner(null);
    setVoiceDetected(false);
    setMicLevel(0);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setPanelOpen(true);
      setShowTextInput(true);
      setPhase('idle');
      setErrorBanner("Microphone indisponible ici : écrivez à Aube ci-dessous.");
      return;
    }

    try {
      let stream = mediaStreamRef.current;
      const hasLiveTrack = Boolean(
        stream && stream.getAudioTracks().some((t) => t.readyState === 'live')
      );

      if (!hasLiveTrack || !stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
        mediaStreamRef.current = stream;
      } else {
        muteMicStream(false);
      }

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
        const recordedType = recorder.mimeType || mimeType || 'audio/mp4';
        const parts = [...chunksRef.current];
        chunksRef.current = [];
        mediaRecorderRef.current = null;

        if (shouldDiscard || !autoContinueRef.current) {
          releaseMicStream();
        } else {
          // Keep permission alive across turns on iOS Safari while Aube thinks/speaks
          muteMicStream(true);
        }

        if (shouldDiscard || parts.length === 0 || !enabledRef.current) {
          return;
        }
        const blob = new Blob(parts, { type: recordedType });
        if (blob.size < 450) {
          setPhase('idle');
          setErrorBanner("Audio trop court. Parlez un peu plus près du micro.");
          return;
        }
        void sendVoiceTurn({ audioBlob: blob });
      };

      recorder.start();
      setPhase('listening');
      setPanelOpen(true);

      // Adaptive VAD & real-time orb/meter animation
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume().catch(() => {});
        }
        if (streamSourceRef.current) {
          try {
            streamSourceRef.current.disconnect();
          } catch {}
        }
        const source = audioCtxRef.current.createMediaStreamSource(stream);
        streamSourceRef.current = source;
        const analyser = audioCtxRef.current.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyserRef.current = analyser;

        const timeData = new Uint8Array(analyser.fftSize);
        const startedAt = performance.now();
        let ambientSum = 0;
        let ambientSamples = 0;
        let noiseFloor = 0.006;
        let speechFrames = 0;
        let heardSpeech = false;
        let lastSpeechAt = startedAt;
        let lastUiMeterAt = 0;

        const monitor = () => {
          if (phaseRef.current !== 'listening' || !analyserRef.current) return;
          analyserRef.current.getByteTimeDomainData(timeData);
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i++) {
            const v = (timeData[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          const level = Math.min(1, rms * 6.5);
          amplitudeRef.current = level;

          const now = performance.now();
          if (now - lastUiMeterAt > 80) {
            lastUiMeterAt = now;
            setMicLevel(level);
          }

          if (now - startedAt < 220) {
            ambientSum += rms;
            ambientSamples += 1;
            noiseFloor = ambientSum / Math.max(1, ambientSamples);
          } else {
            const threshold = Math.max(0.012, Math.min(0.042, noiseFloor * 2.25));
            if (rms > threshold) {
              speechFrames += 1;
              lastSpeechAt = now;
              if (speechFrames >= 3 && !heardSpeech) {
                heardSpeech = true;
                setVoiceDetected(true);
              }
            } else {
              speechFrames = 0;
            }
          }

          // Fast silence send (750ms after speech), 9.5s max speech, or 6.5s timeout if completely silent
          if (
            (heardSpeech && now - lastSpeechAt > 750) ||
            now - startedAt > 9500 ||
            (!heardSpeech && now - startedAt > 6500)
          ) {
            if (!heardSpeech) {
              stopMicCapture(true);
              setPhase('idle');
              setErrorBanner("Je n'ai pas entendu de voix. Touchez la bulle et parlez directement.");
              return;
            }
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
          : formatFriendlyVoiceError(err?.message) ||
              "Impossible d'accéder au micro. Écrivez votre question ci-dessous."
      );
    }
  }, [
    ensureAudioUnlocked,
    muteMicStream,
    releaseMicStream,
    sendVoiceTurn,
    stopMicCapture,
    stopPlayback
  ]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  const handleOrbTap = () => {
    triggerHaptic('medium');
    ensureAudioUnlocked();

    if (phase === 'listening') {
      stopMicCapture(false);
      return;
    }

    if (phase === 'speaking') {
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

  const handleQuickPrompt = async (q: string) => {
    if (phase === 'thinking') return;
    ensureAudioUnlocked();
    triggerHaptic('light');
    stopMicCapture(true);
    stopPlayback();
    setPanelOpen(true);
    await sendVoiceTurn({ prompt: q });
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
        if (tts.ttsError) {
          setErrorBanner(formatFriendlyVoiceError(tts.ttsError));
        }
        speakWithBrowserFallback(lastAubeText, false);
      }
    } catch {
      speakWithBrowserFallback(lastAubeText, false);
    }
  };

  if (!enabled) return null;

  const statusText =
    phase === 'listening'
      ? voiceDetected
        ? 'Voix captée — touchez pour envoyer'
        : 'Je vous écoute... parlez'
      : phase === 'thinking'
      ? 'Aube réfléchit...'
      : phase === 'speaking'
      ? 'Aube vous parle (touchez pour interrompre)'
      : 'Touchez la bulle pour parler';

  return (
    <div
      className="fixed inset-x-0 z-40 pointer-events-none flex flex-col items-center px-3"
      style={{ bottom: 'calc(84px + env(safe-area-inset-bottom, 0px))' }}
    >
      <div className="w-full max-w-md flex flex-col items-center gap-2.5">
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
                        ? voiceDetected
                          ? 'bg-emerald-500 animate-ping'
                          : 'bg-blue-500 animate-pulse'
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

              {/* Live mic audio meter when listening */}
              {phase === 'listening' && (
                <div className="flex items-center gap-2.5 bg-blue-500/8 border border-blue-500/20 rounded-[14px] px-3 py-2">
                  <div className="flex-1 h-2 rounded-full bg-blue-500/15 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-75 ${
                        voiceDetected ? 'bg-emerald-500' : 'bg-blue-500'
                      }`}
                      style={{ width: `${Math.max(8, Math.round(micLevel * 100))}%` }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      stopMicCapture(false);
                    }}
                    className="px-2.5 py-1 rounded-[10px] bg-blue-600 text-white text-[11px] font-bold flex-shrink-0"
                  >
                    Envoyer
                  </button>
                </div>
              )}

              {/* Conversation preview */}
              {lastUserText || lastAubeText ? (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1 text-[13px] leading-snug">
                  {lastUserText && (
                    <p className="text-[var(--ios-fg-secondary)]">
                      <span className="font-bold text-[var(--ios-fg)]">
                        {studentName?.split(' ')[0] || 'Vous'} :
                      </span>{' '}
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
                <div className="space-y-2">
                  <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
                    Bonjour {studentName ? studentName.split(' ')[0] : 'cher étudiant'} ! Parlez ou touchez une question rapide :
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {['Quel est le menu ?', 'File au Resto U ?', 'Prix des tickets'].map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => void handleQuickPrompt(chip)}
                        className="px-2.5 py-1 rounded-[10px] text-[12px] font-semibold bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {errorBanner && (
                <p className="text-[12px] font-semibold text-amber-600 dark:text-amber-400 leading-snug">
                  {errorBanner}
                </p>
              )}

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

              <div className="flex items-center justify-between gap-2 pt-0.5 text-[12px]">
                <span className="font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-1 min-w-0 truncate">
                  <Sparkles className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="truncate">{statusText}</span>
                </span>

                <button
                  type="button"
                  onClick={() => {
                    const next = !autoContinue;
                    setAutoContinue(next);
                    if (!next) releaseMicStream();
                  }}
                  className={`px-2.5 py-1 rounded-[10px] font-bold border transition-colors flex-shrink-0 ${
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

        {/* Floating Cobalt-Blue Mist Sphere */}
        <div className="pointer-events-auto relative flex items-center justify-center">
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
