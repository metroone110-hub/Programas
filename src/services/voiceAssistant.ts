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
  upstreamError?: string;
  ttsError?: string;
  error?: string;
}

export interface VoiceTtsResponse {
  audioBase64: string;
  mimeType: string;
  voiceName: string;
  ttsError?: string;
  error?: string;
}

const PRIMARY_WORKER_URL = 'https://programas-upgc.metroone110.workers.dev';

function buildVoiceEndpointUrls(path: string): string[] {
  const isSamePrimary =
    typeof window !== 'undefined' && window.location.origin === PRIMARY_WORKER_URL;
  return isSamePrimary ? [path] : [path, `${PRIMARY_WORKER_URL}${path}`];
}

async function fetchJsonWithTimeout(url: string, init: RequestInit, timeoutMs = 14000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  } finally {
    clearTimeout(timer);
  }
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
      const { res, data } = await fetchJsonWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body
        },
        15000
      );
      if (res.ok && (data?.audioBase64 || data?.reply)) {
        return data as VoiceConverseResponse;
      }
      if (data?.error) {
        lastError = String(data.error);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        lastError = 'Délai réseau dépassé. Vérifiez votre connexion et réessayez.';
      } else if (err?.message) {
        lastError = err.message;
      }
    }
  }

  throw new Error(lastError);
}

export async function speakWithAubeTts(text: string): Promise<VoiceTtsResponse> {
  const urls = buildVoiceEndpointUrls('/api/voice/tts');
  let lastError = 'Synthèse vocale Aube indisponible.';

  for (const url of urls) {
    try {
      const { res, data } = await fetchJsonWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text })
        },
        12000
      );
      if (res.ok && data?.audioBase64) {
        return data as VoiceTtsResponse;
      }
      if (data?.ttsError || data?.error) {
        lastError = String(data.ttsError || data.error);
      }
    } catch (err: any) {
      if (err?.message) lastError = err.message;
    }
  }

  throw new Error(lastError);
}
