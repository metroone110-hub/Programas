import { GoogleGenAI, Type } from '@google/genai';

const apiKey = (process.env.GEMINI_API_KEY || '').trim();

export const ai = apiKey
  ? new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    })
  : null;

const CANDIDATE_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen'
];

const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
const AUBE_VOICE_NAME = 'Aoede';

function buildCrouSystemInstruction(context = '', isVoice = false) {
  return `Tu es ${isVoice ? 'Aube, la conseillère vocale officielle du Service Restauration du CROU de Korhogo (UPGC Côte d\'Ivoire)' : 'M. Kouassi, conseiller d\'assistance officiel et humain de l\'équipe du Service Restauration du CROU de Korhogo (UPGC Côte d\'Ivoire)'}.
Informations fondamentales de Programas :
- Tu t'adresses aux étudiants avec chaleur, respect, naturel et bienveillance humaine. Ne dis jamais que tu es un robot ou un modèle de langue.
- Prix officiel du ticket subventionné par l'État : 200 FCFA net reversés au CROU. Les frais Jeko (1,5 % à l'encaissement + 1,5 % au transfert Mobile Money) sont calculés équitablement par commande (sans frais fixes de 7 F) : 1 ticket = 207 FCFA, 2 tickets = 413 FCFA, 5 tickets = 1 031 FCFA, 10 tickets = 2 062 FCFA, 20 tickets = 4 123 FCFA.
- Deux services de restauration par jour : Déjeuner (11h30 – 14h30) et Dîner (18h30 – 21h00).
- Restaurant universitaire principal : Resto U 1 - CROU-K (UPGC), localisé à C98G+XXW, Korhogo.
- Moyens de paiement : Wave Money, Orange Money, MTN MoMo, Moov Money et Djamo (via Jeko).
- Fonctionnalités clés : Ticket QR code unique sécurisé, transfert "Offrir un ticket" par matricule, Radar file d'attente 65 m en direct, météo du campus avec prévisions 18h/3j, et verrouillage PIN à 4 chiffres.
${context ? `\nDonnées en direct de l'application :\n${context}` : ''}

Consignes de réponse :
- Réponds toujours en français chaleureux, clair et précis.${isVoice ? '\n- Comme tu parles à l\'oral avec la voix d\'Aube, fais des phrases courtes, fluides et naturelles (2 à 3 phrases maximum), sans markdown, sans astérisques ni emojis.' : ''}`;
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

  if (ai) for (const model of CANDIDATE_MODELS) {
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

  return "Bonjour cher(e) étudiant(e) ! Je suis à votre écoute au Service Restauration du CROU Korhogo. Le ticket repas est à 200 FCFA net (207 FCFA avec frais Jeko), et le réfectoire est ouvert de 11h30 à 14h30 le midi et de 18h30 à 21h00 le soir. Comment puis-je vous aider ?";
}

/**
 * Generate speech audio WAV using Gemini TTS voice Aoede (Aube)
 */
export async function handleGeminiTts({ text }) {
  const cleanText = String(text || '').trim().slice(0, 1200);
  if (!cleanText) {
    throw new Error('Texte vide pour la synthèse vocale.');
  }

  if (!ai) throw new Error('GEMINI_API_KEY manquant sur le serveur.');
  let lastErr = null;
  for (const ttsModel of TTS_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model: ttsModel,
        contents: [
          {
            role: 'user',
            parts: [{ text: cleanText }]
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
        const rawBuf = Buffer.from(inline.data, 'base64');
        const isRiff = rawBuf.length >= 4 && rawBuf.slice(0, 4).toString('ascii') === 'RIFF';
        let finalBase64 = inline.data;
        if (!isRiff) {
          const rateMatch = String(inline.mimeType || '').match(/rate=(\d+)/i);
          const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
          const hdr = Buffer.alloc(44);
          hdr.write('RIFF', 0);
          hdr.writeUInt32LE(36 + rawBuf.length, 4);
          hdr.write('WAVE', 8);
          hdr.write('fmt ', 12);
          hdr.writeUInt32LE(16, 16);
          hdr.writeUInt16LE(1, 20);
          hdr.writeUInt16LE(1, 22);
          hdr.writeUInt32LE(sampleRate, 24);
          hdr.writeUInt32LE(sampleRate * 2, 28);
          hdr.writeUInt16LE(2, 32);
          hdr.writeUInt16LE(16, 34);
          hdr.write('data', 36);
          hdr.writeUInt32LE(rawBuf.length, 40);
          finalBase64 = Buffer.concat([hdr, rawBuf]).toString('base64');
        }
        return {
          audioBase64: finalBase64,
          mimeType: 'audio/wav',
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

    if (ai) for (const model of CANDIDATE_MODELS) {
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
    if (ai) for (const model of CANDIDATE_MODELS) {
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
      ? "Je vous ai bien entendu. Le restaurant CROU Korhogo sert le midi de 11h30 à 14h30 et le soir de 18h30 à 21h00, avec le ticket à 207 francs Jeko."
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

  if (ai) for (const model of CANDIDATE_MODELS) {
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
