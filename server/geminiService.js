import { GoogleGenAI, Modality, Type } from '@google/genai';

export { Modality };

const apiKey = String(process.env.GEMINI_API_KEY || '').trim();

export const ai = new GoogleGenAI({
  apiKey,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build'
    }
  }
});

export const GEMINI_LIVE_MODEL = 'gemini-3.8-live';

const CANDIDATE_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen'
];

const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
const AUBE_VOICE_NAME = 'Aoede';

export function buildCrouSystemInstruction(context = '', isVoice = false) {
  return `Tu es ${isVoice ? 'Aube, la conseillère vocale officielle en temps réel du Service Restauration du CROU de Korhogo (UPGC Côte d\'Ivoire)' : 'M. Kouassi, conseiller d\'assistance officiel et humain de l\'équipe du Service Restauration du CROU de Korhogo (UPGC Côte d\'Ivoire)'}.
Informations fondamentales de Programas :
- Tu t'adresses aux étudiants avec chaleur, naturel, vivacité et bienveillance humaine. Ne dis jamais que tu es une IA ou un robot.
- Prix officiel du ticket subventionné par l'État : 200 FCFA net reversés au CROU. Avec frais passerelle DexPay ajustés automatiquement : 1 ticket = 207 FCFA, 2 tickets = 413 FCFA, 5 tickets = 1 031 FCFA, 10 tickets = 2 062 FCFA, 20 tickets = 4 123 FCFA.
- Deux services de restauration par jour : Déjeuner (11h30 – 14h30) et Dîner (18h30 – 21h00).
- Restaurant universitaire principal : Resto U 1 - CROU-K (UPGC), localisé à C98G+XXW, Korhogo.
- Moyens de paiement via DexPay : Wave Money, Orange Money, MTN MoMo, Moov Money, Djamo et Carte bancaire.
- Fonctionnalités clés : Ticket QR code unique sécurisé, transfert "Offrir un ticket" par matricule, Radar file d'attente 65 m en direct, météo du campus avec prévisions 18h/3j, et verrouillage PIN à 4 chiffres.
${context ? `\nDonnées en direct de l'application :\n${context}` : ''}

Consignes de réponse :
- Réponds toujours en français chaleureux, clair et précis.${isVoice ? '\n- Tu es en conversation vocale directe en temps réel avec Aube : parle comme une vraie personne au téléphone, avec des phrases courtes, naturelles et interactives (1 à 3 phrases), sans markdown, sans listes à puces ni emojis.' : ''}`;
}

/**
 * Handle student assistant conversation with Gemini
 */
export async function handleGeminiChat(prompt, history = [], context = '') {
  const systemInstruction = buildCrouSystemInstruction(context, false);

  const contents = [];
  if (Array.isArray(history)) {
    for (const h of history) {
      if (h && h.role && h.text) {
        contents.push({
          role: h.role === 'user' ? 'user' : 'model',
          parts: [{ text: h.text }]
        });
      }
    }
  }

  contents.push({
    role: 'user',
    parts: [{ text: prompt }]
  });

  for (const model of CANDIDATE_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction
        }
      });
      if (response && response.text) {
        return response.text;
      }
    } catch (err) {
      console.warn(`Model ${model} notice:`, err.message);
    }
  }

  return "Bonjour cher(e) étudiant(e) ! Je suis à votre écoute au Service Restauration du CROU Korhogo. Le ticket repas est à 200 FCFA net (207 FCFA avec frais DexPay), et le réfectoire est ouvert de 11h30 à 14h30 le midi et de 18h30 à 21h00 le soir. Comment puis-je vous aider ?";
}

/**
 * Generate speech audio WAV using Gemini TTS voice Aoede (Aube)
 */
export async function handleGeminiTts({ text }) {
  const cleanText = String(text || '').trim().slice(0, 1200);
  if (!cleanText) {
    throw new Error('Texte vide pour la synthèse vocale.');
  }

  let lastErr = null;
  for (const ttsModel of TTS_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model: ttsModel,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: "Voix féminine chaleureuse, souriante, naturelle et claire en français d'Afrique de l'Ouest"
                }
              }
            ]
          }
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: AUBE_VOICE_NAME }
            }
          }
        }
      });

      const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (inline?.data) {
        return {
          audioBase64: inline.data,
          mimeType: inline.mimeType || 'audio/wav',
          voiceName: AUBE_VOICE_NAME
        };
      }
    } catch (err) {
      lastErr = err;
      console.warn(`TTS model ${ttsModel} notice:`, err?.message);
    }
  }

  throw lastErr || new Error('Aucun flux audio généré par Aube.');
}

/**
 * Handle real voice conversation turn: audio/text -> Gemini -> Aoede TTS WAV
 */
export async function handleGeminiVoiceConverse({
  audioBase64,
  mimeType = 'audio/webm',
  prompt = '',
  history = [],
  context = ''
}) {
  const systemInstruction = buildCrouSystemInstruction(context, true);
  let transcript = String(prompt || '').trim();
  let reply = '';

  const historyLines = Array.isArray(history)
    ? history
        .slice(-6)
        .filter((h) => h && h.role && h.text)
        .map((h) => `${h.role === 'user' ? 'Étudiant' : 'Aube'}: ${h.text}`)
        .join('\n')
    : '';

  if (audioBase64) {
    const cleanAudio = String(audioBase64).replace(/^data:[^;]+;base64,/, '').trim();
    const safeMime = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';

    const instructionPrompt = `${historyLines ? `Historique récent :\n${historyLines}\n\n` : ''}Écoute attentivement l'audio de l'étudiant du CROU Korhogo (UPGC).
1. Transcris fidèlement ce que l'étudiant a dit dans "transcript" (si l'audio est silencieux ou incompréhensible, mets "transcript": "").
2. Dans "reply", rédige la réponse orale directe d'Aube en français naturel (2 à 3 phrases courtes maximum, sans markdown ni emojis). Si "transcript" est vide, demande gentiment à l'étudiant de répéter.`;

    for (const model of CANDIDATE_MODELS) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: {
            parts: [
              { inlineData: { mimeType: safeMime, data: cleanAudio } },
              { text: instructionPrompt }
            ]
          },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                transcript: { type: Type.STRING },
                reply: { type: Type.STRING }
              },
              required: ['transcript', 'reply']
            }
          }
        });
        const parsed = JSON.parse((res.text || '{}').trim());
        transcript = String(parsed.transcript || '').trim();
        reply = String(parsed.reply || '').trim();
        if (reply) break;
      } catch (err) {
        console.warn(`Voice model ${model} notice:`, err.message);
      }
    }
  } else if (transcript) {
    const textPrompt = `${historyLines ? `Historique récent :\n${historyLines}\n\n` : ''}Message de l'étudiant : ${transcript}\nRéponds oralement avec chaleur en 2 à 3 phrases courtes maximum, sans markdown ni emojis.`;
    for (const model of CANDIDATE_MODELS) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: textPrompt,
          config: { systemInstruction }
        });
        if (res.text) {
          reply = res.text.trim();
          break;
        }
      } catch (err) {
        console.warn(`Voice text model ${model} notice:`, err.message);
      }
    }
  }

  if (!reply) {
    reply = transcript
      ? "Je vous ai bien entendu. Le restaurant CROU Korhogo sert le midi de 11h30 à 14h30 et le soir de 18h30 à 21h00, avec le ticket à 207 francs via DexPay."
      : "Je n'ai pas bien capté votre voix. Pouvez-vous répéter s'il vous plaît ?";
  }

  try {
    const tts = await handleGeminiTts({ text: reply });
    return {
      transcript,
      reply,
      audioBase64: tts.audioBase64,
      mimeType: tts.mimeType,
      voiceName: tts.voiceName
    };
  } catch (ttsErr) {
    console.warn('TTS fallback notice:', ttsErr?.message);
    return {
      transcript,
      reply,
      audioBase64: '',
      mimeType: 'audio/wav',
      voiceName: AUBE_VOICE_NAME,
      ttsFallback: true
    };
  }
}

/**
 * Handle optical ticket verification using Gemini Vision
 */
export async function handleGeminiTicketScan(base64Image) {
  const cleanBase64 = (base64Image || '').replace(/^data:image\/[a-z]+;base64,/, '');
  if (!cleanBase64) {
    return { detected: false, isAuthenticFormat: false, confidence: 0 };
  }

  const promptText = `Tu es le système IA officiel de vision et de reconnaissance optique du CROU Korhogo (UPGC).
Analyse cette image de ticket de repas ou de QR code.
Tâche :
1. Détecte le numéro de ticket (format CROUK-2026-XXXXXX, ou No 0162787, ou l'URL du QR code contenant tkt=...).
2. Vérifie la conformité avec le ticket officiel du CROU Korhogo (Mont Korhogo, 200 Frs, Restau. U 2026, 2 volets).
3. Détecte le matricule étudiant s'il est affiché sur l'écran ou le papier.

Réponds STRICTEMENT par un JSON valide (sans backticks markdown) :
{
  "detected": true,
  "ticketNumber": "CROUK-2026-XXXXXX",
  "isAuthenticFormat": true,
  "rawText": "description concise",
  "dishName": "Plat si visible ou null",
  "matricule": "Matricule si visible ou null",
  "confidence": 0.95
}`;

  for (const model of CANDIDATE_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: cleanBase64
                }
              },
              {
                text: promptText
              }
            ]
          }
        ]
      });

      const text = response.text?.trim() || '';
      const cleanJson = text.replace(/```json/g, '').replace(/```/g, '').trim();
      try {
        return JSON.parse(cleanJson);
      } catch {
        return {
          detected: false,
          isAuthenticFormat: false,
          confidence: 0
        };
      }
    } catch (err) {
      console.warn(`Model ${model} failed in handleGeminiTicketScan:`, err.message);
    }
  }

  return {
    detected: false,
    isAuthenticFormat: false,
    confidence: 0
  };
}

/**
 * Bidirectional real-time Gemini Live API bridge (16kHz PCM in / 24kHz PCM out, voice Aoede)
 */
export async function handleGeminiLiveBridge(clientWs, context = '') {
  const systemInstruction = buildCrouSystemInstruction(context, true);
  let session = null;
  let closed = false;
  const pendingMessages = [];

  const safeSendClient = (obj) => {
    try {
      if (!closed && clientWs.readyState === 1) {
        clientWs.send(JSON.stringify(obj));
      }
    } catch {}
  };

  clientWs.on('message', (rawData) => {
    try {
      const msg = JSON.parse(rawData.toString());
      if (!session) {
        if (pendingMessages.length < 24) pendingMessages.push(msg);
        return;
      }
      if (msg.type === 'audio' && msg.data) {
        session.sendRealtimeInput({
          audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' }
        });
      } else if (msg.type === 'text' && msg.text) {
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: String(msg.text) }] }],
          turnComplete: true
        });
      } else if (msg.type === 'audioStreamEnd') {
        session.sendRealtimeInput({ audioStreamEnd: true });
      }
    } catch {}
  });

  clientWs.on('close', () => {
    closed = true;
    try {
      session?.close();
    } catch {}
  });

  try {
    session = await ai.live.connect({
      model: GEMINI_LIVE_MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: AUBE_VOICE_NAME } }
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction
      },
      callbacks: {
        onmessage: (message) => {
          if (closed) return;
          if (message.setupComplete) {
            safeSendClient({ type: 'ready' });
          }
          const content = message.serverContent;
          if (content?.inputTranscription?.text) {
            safeSendClient({ type: 'inputTranscript', text: content.inputTranscription.text });
          }
          if (content?.outputTranscription?.text) {
            safeSendClient({ type: 'outputTranscript', text: content.outputTranscription.text });
          }
          if (content?.interrupted) {
            safeSendClient({ type: 'interrupted' });
          }
          for (const part of content?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              safeSendClient({
                type: 'audio',
                data: part.inlineData.data,
                mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000'
              });
            }
          }
          if (content?.turnComplete) {
            safeSendClient({ type: 'turnComplete' });
          }
        },
        onerror: (err) => {
          safeSendClient({ type: 'error', error: err?.message || 'Erreur session Live Gemini.' });
        },
        onclose: () => {
          closed = true;
          try {
            if (clientWs.readyState === 1) clientWs.close();
          } catch {}
        }
      }
    });

    if (closed) {
      try {
        session.close();
      } catch {}
      return;
    }

    safeSendClient({ type: 'ready' });
    while (pendingMessages.length > 0) {
      const m = pendingMessages.shift();
      if (m?.type === 'audio' && m.data) {
        session.sendRealtimeInput({ audio: { data: m.data, mimeType: 'audio/pcm;rate=16000' } });
      } else if (m?.type === 'text' && m.text) {
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: String(m.text) }] }],
          turnComplete: true
        });
      }
    }
  } catch (err) {
    safeSendClient({ type: 'error', error: err?.message || 'Connexion Live impossible.' });
    try {
      clientWs.close();
    } catch {}
  }
}
