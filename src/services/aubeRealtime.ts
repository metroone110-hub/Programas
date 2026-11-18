import { auth } from './firebase';
import { getLocalUserProfile, getSavedSyncToken } from './studentAuth';

export interface AubeRealtimeCallbacks {
  onPhase: (phase: 'listening' | 'thinking' | 'speaking') => void;
  onUserTranscript: (text: string) => void;
  onAssistantTranscript: (text: string) => void;
  onError: (message: string) => void;
}

export interface AubeRealtimeSession {
  sendText: (text: string) => void;
  disconnect: () => void;
}

const PRIMARY_WORKER_URL = 'https://programas-upgc.metroone110.workers.dev';

function endpoint(path: string): string {
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.workers.dev')) return path;
  return `${PRIMARY_WORKER_URL}${path}`;
}

export async function connectAubeRealtime(
  context: string,
  callbacks: AubeRealtimeCallbacks,
  greet = true
): Promise<AubeRealtimeSession> {
  if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
    throw new Error('Ce navigateur ne prend pas en charge la conversation vocale en direct.');
  }

  const profile = getLocalUserProfile();
  const matricule = String(profile?.matricule || '').trim().toUpperCase();
  const syncToken = matricule ? getSavedSyncToken(matricule) : null;
  const idToken = auth.currentUser?.emailVerified
    ? await auth.currentUser.getIdToken().catch(() => undefined)
    : undefined;
  const tokenResponse = await fetch(endpoint('/api/aube/realtime-token'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {})
    },
    body: JSON.stringify({
      context: String(context || '').slice(0, 4000),
      ...(matricule ? { matricule } : {}),
      ...(!idToken && syncToken ? { syncToken } : {})
    }),
    cache: 'no-store'
  });
  const tokenData = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokenData?.value) {
    throw new Error(tokenData?.error || 'Impossible de préparer la session vocale Aube.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
  const peer = new RTCPeerConnection();
  const channel = peer.createDataChannel('oai-events');
  const remoteAudio = new Audio();
  remoteAudio.autoplay = true;
  remoteAudio.setAttribute('playsinline', 'true');
  remoteAudio.volume = 1;

  let closed = false;
  let assistantText = '';

  peer.ontrack = (event) => {
    remoteAudio.srcObject = event.streams[0];
    void remoteAudio.play().catch(() => {
      callbacks.onError("Touchez à nouveau la bulle Aube pour autoriser la lecture audio.");
    });
  };

  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
      callbacks.onError('La connexion vocale a été interrompue. Touchez Aube pour réessayer.');
    }
  };

  stream.getAudioTracks().forEach((track) => peer.addTrack(track, stream));

  channel.addEventListener('open', () => callbacks.onPhase('listening'));
  channel.addEventListener('message', (event) => {
    let payload: any;
    try { payload = JSON.parse(event.data); } catch { return; }
    switch (payload.type) {
      case 'input_audio_buffer.speech_started':
        callbacks.onPhase('listening');
        break;
      case 'input_audio_buffer.speech_stopped':
      case 'response.created':
        callbacks.onPhase('thinking');
        break;
      case 'output_audio_buffer.started':
        callbacks.onPhase('speaking');
        break;
      case 'output_audio_buffer.stopped':
        callbacks.onPhase('listening');
        break;
      case 'conversation.item.input_audio_transcription.completed':
        const userText = String(payload.transcript || '').trim();
        if (userText) callbacks.onUserTranscript(userText);
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.output_text.delta':
        assistantText += String(payload.delta || '');
        callbacks.onAssistantTranscript(assistantText);
        callbacks.onPhase('speaking');
        break;
      case 'response.output_audio_transcript.done':
      case 'response.output_text.done':
        if (payload.transcript || payload.text) {
          assistantText = String(payload.transcript || payload.text);
          callbacks.onAssistantTranscript(assistantText);
        }
        break;
      case 'response.done':
        assistantText = '';
        callbacks.onPhase('listening');
        break;
      case 'error':
        callbacks.onError(payload.error?.message || 'Une erreur est survenue pendant la conversation.');
        break;
      default:
        break;
    }
  });

  try {
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    if (peer.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          peer.removeEventListener('icegatheringstatechange', onIceState);
          reject(new Error('Délai de préparation réseau dépassé.'));
        }, 10000);
        const onIceState = () => {
          if (peer.iceGatheringState !== 'complete') return;
          window.clearTimeout(timeout);
          peer.removeEventListener('icegatheringstatechange', onIceState);
          resolve();
        };
        peer.addEventListener('icegatheringstatechange', onIceState);
        onIceState();
      });
    }
    const sdp = peer.localDescription?.sdp;
    if (!sdp) throw new Error('Impossible de préparer la connexion audio.');

    const sdpResponse = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.value}`,
        'Content-Type': 'application/sdp'
      },
      body: sdp
    });
    const answer = await sdpResponse.text();
    if (!sdpResponse.ok) {
      let detail = answer.trim();
      try {
        const parsed = JSON.parse(answer);
        detail = parsed?.error?.message || parsed?.message || detail;
      } catch {}
      const safeDetail = detail.replace(/\s+/g, ' ').slice(0, 220);
      throw new Error(`OpenAI Realtime (${sdpResponse.status}) : ${safeDetail || 'connexion refusée'}`);
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: answer });
    await new Promise<void>((resolve, reject) => {
      if (channel.readyState === 'open') return resolve();
      const timeout = window.setTimeout(() => reject(new Error('Délai de connexion vocale dépassé.')), 12000);
      channel.addEventListener('open', () => { window.clearTimeout(timeout); resolve(); }, { once: true });
      channel.addEventListener('error', () => { window.clearTimeout(timeout); reject(new Error('Canal vocal indisponible.')); }, { once: true });
    });
    if (greet) {
      channel.send(JSON.stringify({
        type: 'response.create',
        response: { instructions: "Salue chaleureusement l'étudiant en français et dis simplement : Bonjour, je suis Aube. Comment puis-je t'aider ?" }
      }));
    }
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    peer.close();
    throw error;
  }

  return {
    sendText(text: string) {
      const clean = String(text || '').trim();
      if (!clean || closed || channel.readyState !== 'open') return;
      channel.send(JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: clean }]
        }
      }));
      channel.send(JSON.stringify({ type: 'response.create' }));
    },
    disconnect() {
      if (closed) return;
      closed = true;
      try { channel.close(); } catch {}
      try { peer.close(); } catch {}
      stream.getTracks().forEach((track) => track.stop());
      remoteAudio.pause();
      remoteAudio.srcObject = null;
    }
  };
}
