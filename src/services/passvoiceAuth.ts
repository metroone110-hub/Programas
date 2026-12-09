// src/services/passvoiceAuth.ts — Client PassVoice 2FA (Enregistrement WAV 16 kHz & Proxy Cloudflare)
import { UserProfile } from '../types';
import { buildAdminHeaders, saveAdminToken, saveLocalUserProfile } from './studentAuth';

export interface PendingPassvoice2faState {
  pending2faToken: string;
  externalUserId: string;
  authMethod?: 'password' | 'passkey' | 'google';
  deviceLabel?: string;
  userPreview?: {
    displayName?: string;
    email?: string;
  };
}

export interface PassvoiceConfigState {
  enabled: boolean;
  externalUserId: string;
  enrolled: boolean;
  samplesCount?: number;
  tonesTrained?: number;
  lastEnrolledAt?: string;
  lastVerifiedAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface PassvoiceAdminStatusResponse {
  success: boolean;
  serverConfigured: boolean;
  baseUrl: string;
  config: PassvoiceConfigState;
  targetExternalUserId?: string;
  remoteStatus?: Record<string, any> | null;
  remoteEnrolled?: boolean;
  remoteError?: string;
  error?: string;
}

export interface PassvoiceChallenge {
  challengeId: string;
  phrase: string;
  expiresInSeconds: number;
  externalUserId: string;
}

export interface PassvoiceRecorderHandle {
  stop: () => Promise<{ wavBlob: Blob; onsetLatencyMs: number }>;
  cancel: () => Promise<void>;
}

const PENDING_2FA_STORAGE_KEY = 'programas_pending_passvoice_2fa_v1';

export function savePendingPassvoice2fa(state: PendingPassvoice2faState | null): void {
  try {
    if (!state) {
      sessionStorage.removeItem(PENDING_2FA_STORAGE_KEY);
      return;
    }
    sessionStorage.setItem(PENDING_2FA_STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

export function consumePendingPassvoice2fa(): PendingPassvoice2faState | null {
  try {
    const raw = sessionStorage.getItem(PENDING_2FA_STORAGE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PENDING_2FA_STORAGE_KEY);
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.pending2faToken === 'string' && parsed.pending2faToken) {
      return parsed as PendingPassvoice2faState;
    }
  } catch {}
  return null;
}

export function clearPendingPassvoice2fa(): void {
  try {
    sessionStorage.removeItem(PENDING_2FA_STORAGE_KEY);
  } catch {}
}

export function isMicrophoneSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    Boolean(window.AudioContext || (window as any).webkitAudioContext)
  );
}

function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  const targetRate = 16000;
  if (!inputRate || inputRate === targetRate) return input;
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLen) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      sum += input[i];
      count++;
    }
    out[offsetResult] = count > 0 ? sum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function encodeWav16k(samples: Float32Array, sampleRate: number): Blob {
  const mono = downsampleTo16k(samples, sampleRate);
  const targetRate = 16000;
  const buf = new ArrayBuffer(44 + mono.length * 2);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + mono.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, mono.length * 2, true);
  let off = 44;
  for (let i = 0; i < mono.length; i++) {
    const s = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function formatMicrophoneError(err: any): string {
  const name = String(err?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return "Accès au microphone refusé. Autorisez le micro dans votre navigateur pour la vérification vocale.";
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Aucun microphone détecté sur cet appareil.';
  }
  if (name === 'NotReadableError') {
    return 'Le microphone est déjà utilisé par une autre application.';
  }
  return err?.message || 'Impossible de démarrer le microphone.';
}

export async function createPassvoiceRecorder(
  onLevel?: (level0to1: number) => void
): Promise<PassvoiceRecorderHandle> {
  if (!isMicrophoneSupported()) {
    throw new Error('Votre navigateur ne prend pas en charge l’enregistrement audio.');
  }

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  const ctx: AudioContext = new AudioCtx();
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (err) {
    try {
      await ctx.close();
    } catch {}
    throw new Error(formatMicrophoneError(err));
  }

  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let totalLen = 0;
  const startedAt = Date.now();
  let firstVoiceAt: number | null = null;
  let closed = false;

  processor.onaudioprocess = (ev) => {
    if (closed) return;
    const data = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(data.length);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      copy[i] = data[i];
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
    }
    if (firstVoiceAt === null && peak > 0.02) {
      firstVoiceAt = Date.now();
    }
    if (onLevel) {
      onLevel(Math.min(1, peak * 3.5));
    }
    chunks.push(copy);
    totalLen += copy.length;
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  const teardown = async () => {
    if (closed) return;
    closed = true;
    try {
      processor.disconnect();
      source.disconnect();
      silentGain.disconnect();
    } catch {}
    try {
      stream.getTracks().forEach((t) => t.stop());
    } catch {}
    try {
      await ctx.close();
    } catch {}
    if (onLevel) onLevel(0);
  };

  return {
    stop: async () => {
      const sampleRate = ctx.sampleRate || 48000;
      await teardown();
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (let i = 0; i < chunks.length; i++) {
        merged.set(chunks[i], offset);
        offset += chunks[i].length;
      }
      const wavBlob = encodeWav16k(merged, sampleRate);
      const onsetLatencyMs = firstVoiceAt !== null ? firstVoiceAt - startedAt : 0;
      return { wavBlob, onsetLatencyMs };
    },
    cancel: async () => {
      await teardown();
    },
  };
}

export async function requestPassvoiceLoginChallenge(
  pending2faToken: string
): Promise<{ success: boolean; challenge?: PassvoiceChallenge; error?: string }> {
  try {
    const res = await fetch('/api/admin/passvoice/login/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pending2faToken }),
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.challengeId && data?.phrase) {
      return {
        success: true,
        challenge: {
          challengeId: String(data.challengeId),
          phrase: String(data.phrase),
          expiresInSeconds: Number(data.expiresInSeconds || 30),
          externalUserId: String(data.externalUserId || 'crouk_admin'),
        },
      };
    }
    return {
      success: false,
      error: data?.error || 'Impossible de générer le défi vocal PassVoice.',
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau PassVoice.' };
  }
}

export async function verifyPassvoiceLogin(params: {
  pending2faToken: string;
  challengeId: string;
  wavBlob: Blob;
  reactionLatencyMs?: number;
}): Promise<{
  success: boolean;
  verified?: boolean;
  score?: number;
  user?: UserProfile;
  error?: string;
}> {
  try {
    const form = new FormData();
    form.append('pending2faToken', params.pending2faToken);
    form.append('challengeId', params.challengeId);
    form.append('audio', params.wavBlob, 'verify.wav');
    if (typeof params.reactionLatencyMs === 'number') {
      form.append('reactionLatencyMs', String(Math.round(params.reactionLatencyMs)));
    }

    const res = await fetch('/api/admin/passvoice/login/verify', {
      method: 'POST',
      body: form,
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.verified && data?.adminToken && data?.user) {
      saveAdminToken(String(data.adminToken));
      saveLocalUserProfile(data.user);
      return {
        success: true,
        verified: true,
        score: typeof data.score === 'number' ? data.score : undefined,
        user: data.user as UserProfile,
      };
    }
    return {
      success: false,
      verified: false,
      score: typeof data?.score === 'number' ? data.score : undefined,
      error: data?.error || data?.reason || 'Vérification vocale PassVoice refusée.',
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau vérification vocale.' };
  }
}

export async function getAdminPassvoiceConfig(
  externalUserId?: string
): Promise<PassvoiceAdminStatusResponse> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return {
        success: false,
        serverConfigured: false,
        baseUrl: 'https://passvoice.ai.studio',
        config: { enabled: false, externalUserId: 'crouk_admin', enrolled: false },
        error: 'Session Administrateur requise.',
      };
    }
    const qs = externalUserId
      ? `?externalUserId=${encodeURIComponent(externalUserId)}`
      : '';
    const res = await fetch(`/api/admin/passvoice/config${qs}`, {
      method: 'GET',
      headers: adminHeaders,
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return data as PassvoiceAdminStatusResponse;
    }
    return {
      success: false,
      serverConfigured: Boolean(data?.serverConfigured),
      baseUrl: String(data?.baseUrl || 'https://passvoice.ai.studio'),
      config: data?.config || { enabled: false, externalUserId: 'crouk_admin', enrolled: false },
      error: data?.error || 'Impossible de lire la configuration PassVoice.',
    };
  } catch (err: any) {
    return {
      success: false,
      serverConfigured: false,
      baseUrl: 'https://passvoice.ai.studio',
      config: { enabled: false, externalUserId: 'crouk_admin', enrolled: false },
      error: err?.message || 'Erreur réseau PassVoice.',
    };
  }
}

export async function enrollAdminPassvoice(params: {
  externalUserId: string;
  displayName?: string;
  wavBlobs: Blob[];
  autoEnable?: boolean;
}): Promise<{
  success: boolean;
  config?: PassvoiceConfigState;
  message?: string;
  error?: string;
}> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, error: 'Session Administrateur requise.' };
    }
    const form = new FormData();
    form.append('externalUserId', params.externalUserId);
    if (params.displayName) form.append('displayName', params.displayName);
    form.append('autoEnable', params.autoEnable === false ? 'false' : 'true');
    params.wavBlobs.slice(0, 3).forEach((blob, idx) => {
      form.append(`sample${idx}`, blob, `enroll-${idx}.wav`);
    });

    const res = await fetch('/api/admin/passvoice/enroll', {
      method: 'POST',
      headers: adminHeaders,
      body: form,
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return {
        success: true,
        config: data.config,
        message: data.message || 'Empreinte vocale enregistrée !',
      };
    }
    return { success: false, error: data?.error || 'Échec de l’enrôlement PassVoice.' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau enrôlement PassVoice.' };
  }
}

export async function requestAdminPassvoiceTestChallenge(
  externalUserId?: string
): Promise<{ success: boolean; challenge?: PassvoiceChallenge; error?: string }> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, error: 'Session Administrateur requise.' };
    }
    const res = await fetch('/api/admin/passvoice/test/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminHeaders },
      body: JSON.stringify({ ...(externalUserId ? { externalUserId } : {}) }),
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.challengeId && data?.phrase) {
      return {
        success: true,
        challenge: {
          challengeId: String(data.challengeId),
          phrase: String(data.phrase),
          expiresInSeconds: Number(data.expiresInSeconds || 30),
          externalUserId: String(data.externalUserId || externalUserId || 'crouk_admin'),
        },
      };
    }
    return { success: false, error: data?.error || 'Impossible de générer le défi test.' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau défi test.' };
  }
}

export async function verifyAdminPassvoiceTest(params: {
  externalUserId: string;
  challengeId: string;
  wavBlob: Blob;
  reactionLatencyMs?: number;
}): Promise<{
  success: boolean;
  verified: boolean;
  score?: number;
  reason?: string;
  error?: string;
}> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, verified: false, error: 'Session Administrateur requise.' };
    }
    const form = new FormData();
    form.append('externalUserId', params.externalUserId);
    form.append('challengeId', params.challengeId);
    form.append('audio', params.wavBlob, 'verify.wav');
    if (typeof params.reactionLatencyMs === 'number') {
      form.append('reactionLatencyMs', String(Math.round(params.reactionLatencyMs)));
    }
    const res = await fetch('/api/admin/passvoice/test/verify', {
      method: 'POST',
      headers: adminHeaders,
      body: form,
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return {
        success: true,
        verified: Boolean(data.verified),
        score: typeof data.score === 'number' ? data.score : undefined,
        reason: data.reason,
      };
    }
    return {
      success: false,
      verified: false,
      error: data?.error || data?.reason || 'Échec du test vocal.',
    };
  } catch (err: any) {
    return {
      success: false,
      verified: false,
      error: err?.message || 'Erreur réseau test vocal.',
    };
  }
}

export async function updateAdminPassvoiceSettings(params: {
  enabled?: boolean;
  externalUserId?: string;
  syncStatus?: boolean;
}): Promise<{
  success: boolean;
  config?: PassvoiceConfigState;
  message?: string;
  error?: string;
}> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, error: 'Session Administrateur requise.' };
    }
    const res = await fetch('/api/admin/passvoice/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminHeaders },
      body: JSON.stringify(params),
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return {
        success: true,
        config: data.config,
        message: data.message,
      };
    }
    return {
      success: false,
      error: data?.error || 'Impossible de mettre à jour PassVoice 2FA.',
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau.' };
  }
}
