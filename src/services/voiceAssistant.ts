export const AUBE_VOICE_ENABLED_STORAGE_KEY = 'programas_voice_orb_enabled';

export interface VoiceHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

export interface VoiceConverseResponse {
  transcript: string;
  reply: string;
  audioBase64: string;
  mimeType: string;
  voiceName: string;
  ttsFallback?: boolean;
  error?: string;
}

export interface VoiceTtsResponse {
  audioBase64: string;
  mimeType: string;
  voiceName: string;
  error?: string;
}

const PRIMARY_WORKER_URL = 'https://programas-upgc.metroone110.workers.dev';
const PRIMARY_WORKER_WS = 'wss://programas-upgc.metroone110.workers.dev';

function buildVoiceEndpointUrls(path: string): string[] {
  const isSamePrimary =
    typeof window !== 'undefined' && window.location.origin === PRIMARY_WORKER_URL;
  return isSamePrimary ? [path] : [path, `${PRIMARY_WORKER_URL}${path}`];
}

export function buildLiveVoiceWsUrls(context: string): string[] {
  const qs = new URLSearchParams();
  if (context) qs.set('context', context.slice(0, 1800));
  const queryStr = qs.toString() ? `?${qs.toString()}` : '';

  if (typeof window === 'undefined') {
    return [`${PRIMARY_WORKER_WS}/api/voice/live${queryStr}`];
  }

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sameOriginUrl = `${wsProto}//${window.location.host}/api/voice/live${queryStr}`;
  const workerUrl = `${PRIMARY_WORKER_WS}/api/voice/live${queryStr}`;

  return window.location.origin === PRIMARY_WORKER_URL
    ? [workerUrl]
    : [sameOriginUrl, workerUrl];
}

export function getStoredVoiceOrbEnabled(): boolean {
  try {
    return localStorage.getItem(AUBE_VOICE_ENABLED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setStoredVoiceOrbEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUBE_VOICE_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {}
}

/**
 * Downsample mic Float32 PCM (at device native sampleRate e.g. 44.1kHz or 48kHz on iOS)
 * cleanly into 16kHz signed 16-bit little-endian PCM Base64 for Gemini Live API.
 */
export function encodeFloat32ToPcm16kBase64(
  input: Float32Array,
  inputSampleRate: number
): { base64: string; rms: number } {
  let sumSq = 0;
  for (let i = 0; i < input.length; i++) {
    sumSq += input[i] * input[i];
  }
  const rms = input.length > 0 ? Math.sqrt(sumSq / input.length) : 0;

  const targetRate = 16000;
  let outLength = input.length;
  let ratio = 1;
  if (inputSampleRate > 0 && inputSampleRate !== targetRate) {
    ratio = inputSampleRate / targetRate;
    outLength = Math.max(1, Math.floor(input.length / ratio));
  }

  const pcmBytes = new Uint8Array(outLength * 2);
  const view = new DataView(pcmBytes.buffer);

  for (let i = 0; i < outLength; i++) {
    let sample = 0;
    if (ratio === 1) {
      sample = input[i];
    } else {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(input.length - 1, idx0 + 1);
      const frac = srcIdx - idx0;
      sample = input[idx0] * (1 - frac) + input[idx1] * frac;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, int16, true);
  }

  let binary = '';
  const chunk = 0x4000;
  for (let offset = 0; offset < pcmBytes.length; offset += chunk) {
    const slice = pcmBytes.subarray(offset, offset + chunk);
    binary += String.fromCharCode(...slice);
  }

  return { base64: btoa(binary), rms };
}

/**
 * Decode 24kHz signed 16-bit little-endian PCM Base64 chunk from Gemini Live API
 * into Float32Array samples + RMS amplitude.
 */
export function decodePcm24kBase64ToFloat32(base64: string): {
  samples: Float32Array;
  rms: number;
} {
  const binary = atob(base64);
  const byteLen = binary.length - (binary.length % 2);
  const sampleCount = byteLen / 2;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(sampleCount);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const val = view.getInt16(i * 2, true) / 32768.0;
    samples[i] = val;
    sumSq += val * val;
  }

  return {
    samples,
    rms: sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0
  };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Impossible de lire le flux audio.'));
    reader.readAsDataURL(blob);
  });
}

export async function converseWithAubeVoice(params: {
  audioBlob?: Blob;
  prompt?: string;
  history: VoiceHistoryTurn[];
  context: string;
}): Promise<VoiceConverseResponse> {
  const audioBase64 = params.audioBlob ? await blobToBase64(params.audioBlob) : undefined;
  const mimeType = params.audioBlob?.type || 'audio/webm';

  const body = JSON.stringify({
    audioBase64,
    mimeType,
    prompt: params.prompt,
    history: params.history,
    context: params.context
  });

  const urls = buildVoiceEndpointUrls('/api/voice/converse');
  let lastError = 'Service vocal Aube temporairement indisponible.';

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data?.audioBase64 || data?.reply)) {
        return data as VoiceConverseResponse;
      }
      if (data?.error) {
        lastError = String(data.error);
      }
    } catch (err: any) {
      if (err?.message) lastError = err.message;
    }
  }

  throw new Error(lastError);
}

export async function speakWithAubeTts(text: string): Promise<VoiceTtsResponse> {
  const urls = buildVoiceEndpointUrls('/api/voice/tts');
  let lastError = 'Synthèse vocale Aube indisponible.';

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.audioBase64) {
        return data as VoiceTtsResponse;
      }
      if (data?.error) {
        lastError = String(data.error);
      }
    } catch (err: any) {
      if (err?.message) lastError = err.message;
    }
  }

  throw new Error(lastError);
}
