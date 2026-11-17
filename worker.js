/**
 * Cloudflare Worker for CROU Resto U (UPGC Korhogo)
 * Handles:
 * - Rate Limiting (coarseLimit & rateLimit with Durable Objects)
 * - Cloudflare Turnstile verification on /api/jeko/payment_requests
 * - Support & Assistance Endpoints (/api/support/chat & /api/gemini/chat)
 * - Optical Ticket Verification (/api/gemini/scan-ticket)
 * - Jeko Partner API Payment Requests (/api/jeko/payment_requests)
 * - Jeko Partner API Status Verification (/api/jeko/payment_requests/:id)
 * - Jeko Webhooks (/api/webhook/jeko)
 * - Dishes Proxy (/api/dishes)
 * - SPA Static Assets
 */

import { RateLimiter, coarseLimit, rateLimit } from './worker/rateLimit.ts';
import { QueueRadarRoom, handleQueueRadarRequest } from './worker/queueRadar.ts';
import { handlePushRequest, handleScheduledPush } from './worker/pushMessaging.ts';
import {
  handleTicketTransferRequest,
  getServiceAccountTokenOptional,
  verifyAdminAuth,
} from './worker/ticketTransfer.ts';
import { handleBackendApiRequest, recordPendingJekoOrderAdmin, processJekoWebhookServer } from './worker/backendApi.ts';
import {
  ProgramasVault,
  vaultListCollection,
  vaultPutDoc,
  vaultDeleteDoc,
  migrateAllFirestoreCollectionsToVault,
} from './worker/crouStore.ts';

const DISHES_CACHE_KEY = 'https://dishes-cache.internal/v1/crou_dishes';

export { RateLimiter, QueueRadarRoom, ProgramasVault };

const DEFAULT_JEKO_API_KEY = 'jeko_76053a559816e40d1db0edcf7976413a7aed85fdcc27cc6aadc0f0de9a9a85ec';
const DEFAULT_JEKO_KEY_ID = '32d9d6ef-d182-47bc-82ba-9c92c41510f3';
const DEFAULT_JEKO_STORE_ID = '895f3110-845b-4d11-a291-f28dc954c0cd';
const DEFAULT_TURNSTILE_HOSTNAMES = [
  'programas-upgc.metroone110.workers.dev',
  'programas.metroone110.workers.dev'
];

async function verifyTurnstileToken(token, request, env, expectedAction = 'recharge') {
  const secret = env && (env.TURNSTILE_SECRET_KEY || env.TURNSTILE_SECRET);
  if (!secret) {
    return {
      ok: false,
      status: 500,
      message: 'Configuration sécurité serveur incomplète (TURNSTILE_SECRET_KEY manquant).'
    };
  }
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return {
      ok: false,
      status: 403,
      message: 'Vérification de sécurité Turnstile requise avant le paiement.'
    };
  }

  const remoteIp =
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim();

  const params = new URLSearchParams();
  params.append('secret', secret);
  params.append('response', token);
  if (remoteIp) params.append('remoteip', remoteIp);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: controller.signal
    });
    const result = await verifyRes.json();
    if (!result || result.success !== true) {
      return {
        ok: false,
        status: 403,
        message: 'Vérification Cloudflare Turnstile échouée ou expirée. Veuillez réessayer.',
        codes: (result && result['error-codes']) || []
      };
    }
    if (expectedAction && result.action !== expectedAction) {
      return {
        ok: false,
        status: 403,
        message: 'Action Turnstile invalide pour cette opération.'
      };
    }
    const allowedHostnames =
      env && env.TURNSTILE_HOSTNAMES
        ? String(env.TURNSTILE_HOSTNAMES)
            .split(',')
            .map((h) => h.trim())
            .filter(Boolean)
        : DEFAULT_TURNSTILE_HOSTNAMES;
    if (!result.hostname || !allowedHostnames.includes(result.hostname)) {
      return {
        ok: false,
        status: 403,
        message: `Origine Turnstile non autorisée (${result.hostname}).`
      };
    }
    return { ok: true, result };
  } catch (err) {
    return {
      ok: false,
      status: 403,
      message: 'Impossible de contacter le service de vérification Turnstile.'
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 0. Coarse Rate Limiting (IP-based, Cloudflare binding — skip WebSocket upgrade)
    if (url.pathname !== '/api/queue/ws') {
      const blocked = await coarseLimit(env, request);
      if (blocked) return blocked;
    }

    // 0b. Real-Time 65m CROU Queue Radar (WebSockets + GPS Heartbeat + Summary)
    if (url.pathname.startsWith('/api/queue')) {
      const queueRes = await handleQueueRadarRequest(request, env);
      if (queueRes) return queueRes;
    }

    // 0b2. Public runtime Google Maps key fallback (HTTP-referrer restricted)
    if (url.pathname === '/api/maps-config' && request.method === 'GET') {
      return new Response(JSON.stringify({ apiKey: (env && env.GOOGLE_MAPS_API_KEY) ? String(env.GOOGLE_MAPS_API_KEY).trim() : '' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store, no-cache, must-revalidate'
        }
      });
    }

    // 0b3. Atomic Server-Side Ticket Transfer API (/api/tickets/transfer)
    if (url.pathname === '/api/tickets/transfer' || url.pathname === '/api/tickets/sync' || url.pathname === '/api/student/matricule-login') {
      const transferRes = await handleTicketTransferRequest(request, env);
      if (transferRes) return transferRes;
    }

    // 0b4. Core Online Backend API (Admin Auth, Claims, Turnstile Validation, Ledger, Student Lookup/Profile)
    const backendRes = await handleBackendApiRequest(request, env);
    if (backendRes) return backendRes;

    // 0c. Firebase Cloud Messaging (FCM v1) Web Push API
    if (url.pathname.startsWith('/api/push')) {
      const pushRes = await handlePushRequest(request, env);
      if (pushRes) return pushRes;
    }

    // CORS pre-flight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-API-KEY, X-API-KEY-ID'
        }
      });
    }

    // Google Search Console verification file (direct 200 OK without .html 307 redirect)
    if (url.pathname === '/googlef5fb2eca8803ddec.html' && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response('google-site-verification: googlef5fb2eca8803ddec.html', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        }
      });
    }

    if (url.pathname === '/google503a88ae20d72c39.html' && request.method === 'GET') {
      return new Response('google-site-verification: google503a88ae20d72c39.html', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        }
      });
    }

    // 1. Support & Student Assistance Chat Endpoint
    if ((url.pathname === '/api/support/chat' || url.pathname === '/api/gemini/chat') && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'login');
      if (tooMany) return tooMany;

      try {
        const body = await request.json();
        const apiKey = (env && env.GEMINI_API_KEY ? String(env.GEMINI_API_KEY).trim() : '');
        if (!apiKey) {
          return new Response(JSON.stringify({ text: '', missingKey: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
          });
        }

        const contents = [];
        if (Array.isArray(body.history)) {
          for (const h of body.history) {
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
          parts: [{ text: body.prompt || '' }]
        });

        const models = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest'];
        let replyText = '';

        for (const m of models) {
          try {
            const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-goog-api-key': apiKey,
                'User-Agent': 'aistudio-build'
              },
              body: JSON.stringify({
                contents,
                systemInstruction: {
                  parts: [{
                    text: `Tu es M. Kouassi, conseiller officiel et humain du Service Restauration du CROU de Korhogo (UPGC). Tu réponds aux étudiants comme un conseiller chaleureux, bienveillant, poli, compréhensif et professionnel d'Afrique de l'Ouest (Côte d'Ivoire). Ne dis JAMAIS que tu es une intelligence artificielle, un modèle de langue ou un robot. Le ticket repas est subventionné à 200 FCFA net (hors frais Jeko 1,5 % + 1,5 % ajustés automatiquement par commande). Horaires du réfectoire : déjeuner 11h30-14h30, dîner 18h30-21h00. Aide les étudiants avec clarté et gentillesse.`
                  }]
                }
              })
            });

            if (geminiRes.ok) {
              const geminiData = await geminiRes.json();
              replyText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '';
              if (replyText) break;
            }
          } catch (mErr) {
            console.warn(`Worker model ${m} attempt note:`, mErr);
          }
        }

        return new Response(JSON.stringify({ text: replyText }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
    }

    // 1b. Aube Voice Assistant Endpoints (/api/voice/converse & /api/voice/tts)
    const runWorkerAubeTts = async (textToSpeak, apiKey) => {
      const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
      let lastErrMsg = 'Synthèse vocale Aube indisponible.';
      for (const tm of ttsModels) {
        try {
          const ttsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${tm}:generateContent?key=${apiKey}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-goog-api-key': apiKey,
              'User-Agent': 'aistudio-build'
            },
            body: JSON.stringify({
              contents: [{
                role: 'user',
                parts: [{
                  text: textToSpeak,
                  speechMetadata: { style: "Voix féminine chaleureuse, souriante, naturelle et claire en français d'Afrique de l'Ouest" }
                }]
              }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } }
              }
            })
          });
          const ttsData = await ttsRes.json();
          const inline = ttsData?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (ttsRes.ok && inline?.data) {
            return { audioBase64: inline.data, mimeType: inline.mimeType || 'audio/wav', voiceName: 'Aoede' };
          }
          if (ttsData?.error?.message) lastErrMsg = ttsData.error.message;
        } catch (e) {
          if (e?.message) lastErrMsg = e.message;
        }
      }
      return { audioBase64: '', mimeType: 'audio/wav', voiceName: 'Aoede', ttsError: lastErrMsg };
    };

    if (url.pathname === '/api/voice/tts' && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'login');
      if (tooMany) return tooMany;
      try {
        const body = await request.json();
        const text = String(body?.text || '').trim().slice(0, 1200);
        if (!text) {
          return new Response(JSON.stringify({ error: 'Texte requis.' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
          });
        }
        const apiKey = (env && env.GEMINI_API_KEY ? String(env.GEMINI_API_KEY).trim() : '');
        if (!apiKey) {
          return new Response(JSON.stringify({ audioBase64: '', mimeType: 'audio/wav', voiceName: 'Aoede', ttsError: 'Clé GEMINI_API_KEY non configurée sur le serveur.' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
          });
        }
        const ttsOut = await runWorkerAubeTts(text, apiKey);
        return new Response(JSON.stringify(ttsOut), {
          status: ttsOut.audioBase64 ? 200 : 200,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
    }

    if (url.pathname === '/api/voice/converse' && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'login');
      if (tooMany) return tooMany;
      try {
        const body = await request.json();
        const apiKey = (env && env.GEMINI_API_KEY ? String(env.GEMINI_API_KEY).trim() : '');
        const voiceSystem = `Tu es Aube, la conseillère vocale officielle du Service Restauration du CROU de Korhogo (UPGC Côte d'Ivoire).
- Tu t'adresses aux étudiants avec chaleur, naturel et bienveillance. Ne dis jamais que tu es un robot ou une IA.
- Prix officiel du ticket : 200 FCFA net reversés au CROU. Frais Jeko équitables (1,5 % + 1,5 %, sans frais fixes) : 1 ticket = 207 F, 2 = 413 F, 5 = 1 031 F, 10 = 2 062 F, 20 = 4 123 F.
- Horaires réfectoire : déjeuner 11h30-14h30, dîner 18h30-21h00. Adresse : Resto U 1 CROU-K (C98G+XXW, Korhogo).
${body?.context ? `\nDonnées en direct :\n${String(body.context)}` : ''}
- Fais des phrases courtes, claires et naturelles pour être écoutée à l'oral (2 à 3 phrases max, sans markdown ni emojis).`;

        const historyLines = Array.isArray(body?.history)
          ? body.history.slice(-6).filter(h => h && h.role && h.text).map(h => `${h.role === 'user' ? 'Étudiant' : 'Aube'}: ${h.text}`).join('\n')
          : '';

        let transcript = String(body?.prompt || '').trim();
        let reply = '';
        const textModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];

        if (apiKey && body?.audioBase64) {
          const cleanAudio = String(body.audioBase64).replace(/^data:[^;]+;base64,/, '').trim();
          const safeMime = String(body?.mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
          const instructionPrompt = `${historyLines ? `Historique récent :\n${historyLines}\n\n` : ''}Écoute l'audio de l'étudiant. Transcris fidèlement ce qu'il dit dans "transcript" ("" si silencieux) et rédige dans "reply" la réponse orale courte et chaleureuse d'Aube en français sans markdown ni emojis.`;

          for (const m of textModels) {
            try {
              const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey, 'User-Agent': 'aistudio-build' },
                body: JSON.stringify({
                  systemInstruction: { parts: [{ text: voiceSystem }] },
                  contents: [{
                    role: 'user',
                    parts: [
                      { inlineData: { mimeType: safeMime, data: cleanAudio } },
                      { text: instructionPrompt }
                    ]
                  }],
                  generationConfig: {
                    responseMimeType: 'application/json',
                    responseSchema: {
                      type: 'OBJECT',
                      properties: {
                        transcript: { type: 'STRING' },
                        reply: { type: 'STRING' }
                      },
                      required: ['transcript', 'reply']
                    }
                  }
                })
              });
              if (gRes.ok) {
                const gData = await gRes.json();
                const rawJson = gData?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
                const parsed = JSON.parse(rawJson.trim());
                transcript = String(parsed.transcript || '').trim();
                reply = String(parsed.reply || '').trim();
                if (reply) break;
              }
            } catch {}
          }
        } else if (apiKey && transcript) {
          const textPrompt = `${historyLines ? `Historique récent :\n${historyLines}\n\n` : ''}Message de l'étudiant : ${transcript}\nRéponds oralement avec chaleur en 2 à 3 phrases courtes sans markdown ni emojis.`;
          for (const m of textModels) {
            try {
              const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey, 'User-Agent': 'aistudio-build' },
                body: JSON.stringify({
                  systemInstruction: { parts: [{ text: voiceSystem }] },
                  contents: [{ role: 'user', parts: [{ text: textPrompt }] }]
                })
              });
              if (gRes.ok) {
                const gData = await gRes.json();
                const txt = gData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                if (txt.trim()) {
                  reply = txt.trim();
                  break;
                }
              }
            } catch {}
          }
        }

        if (!reply) {
          reply = transcript
            ? "Je vous ai bien entendu. Le réfectoire CROU Korhogo sert le midi de 11h30 à 14h30 et le soir de 18h30 à 21h00."
            : "Je n'ai pas bien capté votre voix. Pouvez-vous répéter s'il vous plaît ?";
        }

        const ttsOut = apiKey ? await runWorkerAubeTts(reply, apiKey) : { audioBase64: '', mimeType: 'audio/wav', voiceName: 'Aoede' };
        return new Response(JSON.stringify({
          transcript,
          reply,
          audioBase64: ttsOut.audioBase64,
          mimeType: ttsOut.mimeType,
          voiceName: ttsOut.voiceName,
          ttsFallback: !ttsOut.audioBase64
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
    }

    // 2. Optical Ticket Scanner Endpoint
    if (url.pathname === '/api/gemini/scan-ticket' && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'validate');
      if (tooMany) return tooMany;

      try {
        const body = await request.json();
        const apiKey = (env && env.GEMINI_API_KEY ? String(env.GEMINI_API_KEY).trim() : '');
        const cleanBase64 = (body.base64Image || '').replace(/^data:image\/[a-z]+;base64,/, '');
        if (!apiKey) {
          return new Response(JSON.stringify({ detected: false, isAuthenticFormat: false, confidence: 0, error: 'GEMINI_API_KEY manquant sur le serveur.' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
          });
        }

        const models = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest'];
        let parsed = { detected: false, isAuthenticFormat: false, confidence: 0 };

        for (const m of models) {
          try {
            const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-goog-api-key': apiKey,
                'User-Agent': 'aistudio-build'
              },
              body: JSON.stringify({
                contents: [
                  {
                    role: 'user',
                    parts: [
                      { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } },
                      {
                        text: `Tu es le scanner optique automatisé de Programas CROU Korhogo. Extrais le numéro de ticket (CROUK-2026-XXXXXX ou No 0162787). Réponds strictement par un JSON valide : {"detected": true, "ticketNumber": "CROUK-2026-XXXXXX", "isAuthenticFormat": true, "rawText": "ticket crou", "dishName": null, "matricule": null, "confidence": 0.95}`
                      }
                    ]
                  }
                ]
              })
            });

            if (geminiRes.ok) {
              const geminiData = await geminiRes.json();
              const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
              const cleanJson = rawText.replace(/```json/g, '').replace(/```/g, '').trim();
              parsed = JSON.parse(cleanJson);
              if (parsed.detected) break;
            }
          } catch (mErr) {
            console.warn(`Worker scan model ${m} attempt note:`, mErr);
          }
        }

        return new Response(JSON.stringify(parsed), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
    }

    // 3. Jeko Partner API Payment Request Proxy (avec Cloudflare Turnstile)
    if (url.pathname === '/api/jeko/payment_requests') {
      if (request.method === 'POST') {
        const tooMany = await rateLimit(env, request, 'purchase');
        if (tooMany) return tooMany;

        try {
          const clientBody = await request.json();
          const turnstileToken =
            clientBody['cf-turnstile-response'] || clientBody.turnstileToken || clientBody.token;
          const turnstileCheck = await verifyTurnstileToken(turnstileToken, request, env, 'recharge');
          if (!turnstileCheck.ok) {
            return new Response(JSON.stringify({
              status: 'error',
              turnstileError: true,
              message: turnstileCheck.message,
              ...(turnstileCheck.codes ? { codes: turnstileCheck.codes } : {})
            }), {
              status: turnstileCheck.status || 403,
              headers: {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
              }
            });
          }

          const apiKey = (env && env.JEKO_API_KEY) || DEFAULT_JEKO_API_KEY;
          const apiKeyId = (env && env.JEKO_API_KEY_ID) || DEFAULT_JEKO_KEY_ID;
          const storeId = clientBody.storeId || (env && env.JEKO_STORE_ID) || DEFAULT_JEKO_STORE_ID;

          const partnerPayload = {
            storeId,
            amountCents: clientBody.amountCents || (clientBody.amount ? clientBody.amount * 100 : 20000),
            currency: clientBody.currency || 'XOF',
            reference: clientBody.reference || `CROUK-${Date.now()}`,
            paymentDetails: clientBody.paymentDetails || {
              type: 'redirect',
              data: {
                paymentMethod: clientBody.paymentMethod || 'wave',
                forceProviderDirect: clientBody.forceProviderDirect ?? true,
                ...(clientBody.payerPhone ? { payerPhone: clientBody.payerPhone } : {}),
                successUrl: clientBody.successUrl || `${url.origin}/payment/success`,
                errorUrl: clientBody.errorUrl || `${url.origin}/payment/error`
              }
            }
          };

          const jekoRes = await fetch('https://api.jeko.africa/partner_api/payment_requests', {
            method: 'POST',
            headers: {
              'X-API-KEY': apiKey,
              'X-API-KEY-ID': apiKeyId,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(partnerPayload)
          });

          const jekoData = await jekoRes.json();
          if (jekoRes.ok && jekoData && jekoData.id) {
            await recordPendingJekoOrderAdmin(env, {
              paymentId: String(jekoData.id),
              reference: String(jekoData.reference || partnerPayload.reference),
              orderId: clientBody.orderId ? String(clientBody.orderId) : undefined,
              studentMatricule: String(clientBody.studentMatricule || ''),
              firebaseUid: String(clientBody.firebaseUid || ''),
              studentName: String(clientBody.studentName || 'Étudiant UPGC'),
              amount: Number(clientBody.amount || Math.round((partnerPayload.amountCents || 20000) / 100)),
              paymentMethod: String(partnerPayload.paymentDetails?.data?.paymentMethod || clientBody.paymentMethod || 'wave'),
              items: Array.isArray(clientBody.items) ? clientBody.items : []
            });
          }
          return new Response(JSON.stringify(jekoData), {
            status: jekoRes.status,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            }
          });
        } catch (err) {
          return new Response(JSON.stringify({
            status: 'error',
            message: err.message || 'Error communicating with Jeko Partner API'
          }), {
            status: 500,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            }
          });
        }
      }
    }

    // 4. Jeko Partner API Status Verification Proxy
    if (url.pathname.startsWith('/api/jeko/payment_requests/') && request.method === 'GET') {
      const paymentRequestId = url.pathname.replace('/api/jeko/payment_requests/', '').trim();
      const apiKey = (env && env.JEKO_API_KEY) || DEFAULT_JEKO_API_KEY;
      const apiKeyId = (env && env.JEKO_API_KEY_ID) || DEFAULT_JEKO_KEY_ID;

      try {
        const jekoRes = await fetch(`https://api.jeko.africa/partner_api/payment_requests/${encodeURIComponent(paymentRequestId)}`, {
          method: 'GET',
          headers: {
            'X-API-KEY': apiKey,
            'X-API-KEY-ID': apiKeyId
          }
        });

        const jekoData = await jekoRes.json();
        return new Response(JSON.stringify(jekoData), {
          status: jekoRes.status,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({
          status: 'error',
          message: err.message || 'Error checking status on Jeko Partner API'
        }), {
          status: 500,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      }
    }

    // 5. Jeko Webhook listener
    if (url.pathname === '/api/webhook/jeko') {
      if (request.method === 'POST') {
        try {
          const body = await request.json();
          console.log('[Jeko Webhook Event Received]:', JSON.stringify(body));
          await processJekoWebhookServer(env, body);
          return new Response(JSON.stringify({
            status: 'success',
            message: 'Webhook received successfully',
            timestamp: new Date().toISOString()
          }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            }
          });
        } catch (err) {
          return new Response(JSON.stringify({
            status: 'error',
            message: 'Invalid JSON payload'
          }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
      }

      return new Response(JSON.stringify({
        status: 'active',
        service: 'CROU Korhogo Jeko Webhook Gateway',
        endpoint: '/api/webhook/jeko'
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 6. Dishes Cloud Sync Proxy (/api/dishes) - Stockage Cloudflare SQLite (5M lectures/j, 0 quota Firestore)
    if (url.pathname === '/api/dishes' || url.pathname.startsWith('/api/dishes/')) {
      const corsHeaders = {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
        'Cache-Control': 'no-cache, no-store'
      };

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (request.method === 'GET') {
        try {
          const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
          const forceRefresh = url.searchParams.get('force') === '1';
          if (edgeCache && !forceRefresh) {
            const cachedRes = await edgeCache.match(DISHES_CACHE_KEY);
            if (cachedRes) {
              const cachedPayload = await cachedRes.json().catch(() => null);
              if (cachedPayload && cachedPayload.success && Array.isArray(cachedPayload.dishes)) {
                return new Response(JSON.stringify(cachedPayload), { status: 200, headers: corsHeaders });
              }
            }
          }

          const oauthToken = await getServiceAccountTokenOptional(env);
          const rows = await vaultListCollection(env, oauthToken, 'crou_dishes', 500);
          const dishes = rows.map(({ docId, data }) => {
            const d = data || {};
            const rawMeal = String(d.mealType || '').toLowerCase();
            const rawCat = String(d.category || '').toLowerCase();
            return {
              id: d.id || docId,
              name: d.name || 'Plat CROU',
              description: d.description || '',
              category: (rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson') ? rawCat : 'plat_principal',
              price: typeof d.price === 'number' ? d.price : Number(d.price || 200),
              regularPrice: typeof d.regularPrice === 'number' ? d.regularPrice : Number(d.regularPrice || 500),
              mealType: (rawMeal === 'diner' || rawMeal === 'soir') ? 'diner' : 'dejeuner',
              imageUrl: d.imageUrl || '',
              isAvailable: d.isAvailable !== false,
              canteenId: d.canteenId || 'all',
              tags: Array.isArray(d.tags) && d.tags.length > 0 ? d.tags : ['Distribution Officielle', 'Resto U'],
              rating: typeof d.rating === 'number' ? d.rating : 5.0,
              ratingCount: typeof d.ratingCount === 'number' ? d.ratingCount : 1
            };
          });

          const payloadObj = { success: true, dishes };
          if (edgeCache) {
            const cachePutPromise = edgeCache.put(
              DISHES_CACHE_KEY,
              new Response(JSON.stringify(payloadObj), {
                status: 200,
                headers: {
                  'Content-Type': 'application/json',
                  'Cache-Control': 'public, max-age=120'
                }
              })
            ).catch(() => {});
            if (ctx && typeof ctx.waitUntil === 'function') {
              ctx.waitUntil(cachePutPromise);
            } else {
              await cachePutPromise;
            }
          }
          return new Response(JSON.stringify(payloadObj), { status: 200, headers: corsHeaders });
        } catch (e) {
          console.error('Worker fetch dishes err:', e);
          return new Response(JSON.stringify({ success: false, dishes: [], error: e?.message || 'Erreur lecture plats.' }), { status: 500, headers: corsHeaders });
        }
      }

      if (request.method === 'POST') {
        try {
          const oauthToken = await getServiceAccountTokenOptional(env);
          const adminCheck = await verifyAdminAuth(request, env, oauthToken);
          if (!adminCheck.ok) {
            return new Response(JSON.stringify({ success: false, error: adminCheck.message || 'Authentification Admin requise.' }), {
              status: adminCheck.status || 401,
              headers: corsHeaders
            });
          }

          const dish = await request.json();
          if (!dish || !dish.id) {
            return new Response(JSON.stringify({ success: false, error: 'Identifiant du plat manquant.' }), { status: 400, headers: corsHeaders });
          }

          const rawMeal = String(dish.mealType || '').toLowerCase();
          const cleanMeal = (rawMeal === 'diner' || rawMeal === 'soir') ? 'diner' : 'dejeuner';
          const rawCat = String(dish.category || '');
          const cleanCat = (rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson') ? rawCat : 'plat_principal';

          const docId = String(dish.id).trim();
          await vaultPutDoc(env, 'crou_dishes', docId, {
            id: docId,
            name: String(dish.name || 'Plat CROU'),
            description: String(dish.description || ''),
            category: cleanCat,
            price: Math.round(Number(dish.price || 200)),
            regularPrice: Math.round(Number(dish.regularPrice || 500)),
            mealType: cleanMeal,
            imageUrl: String(dish.imageUrl || ''),
            isAvailable: dish.isAvailable !== false,
            canteenId: String(dish.canteenId || 'all'),
            tags: (Array.isArray(dish.tags) && dish.tags.length ? dish.tags : ['Distribution Officielle', 'Resto U']).map(t => String(t)),
            rating: Number(dish.rating || 5.0),
            ratingCount: Math.round(Number(dish.ratingCount || 1)),
            updatedAt: new Date().toISOString(),
            updatedBy: String(adminCheck.email || adminCheck.username || 'admin')
          });

          try {
            if (typeof caches !== 'undefined' && caches.default) {
              await caches.default.delete(DISHES_CACHE_KEY);
            }
          } catch {}

          return new Response(JSON.stringify({ success: true }), { status: 200, headers: corsHeaders });
        } catch (e) {
          return new Response(JSON.stringify({ success: false, error: e?.message || 'Erreur serveur publication plat.' }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }

      if (request.method === 'DELETE') {
        try {
          const oauthToken = await getServiceAccountTokenOptional(env);
          const adminCheck = await verifyAdminAuth(request, env, oauthToken);
          if (!adminCheck.ok) {
            return new Response(JSON.stringify({ success: false, error: adminCheck.message || 'Authentification Admin requise.' }), {
              status: adminCheck.status || 401,
              headers: corsHeaders
            });
          }

          const dishId = decodeURIComponent(url.pathname.replace('/api/dishes/', '').replace('/api/dishes', '').trim());
          if (!dishId) {
            return new Response(JSON.stringify({ success: false, error: 'Identifiant du plat manquant.' }), { status: 400, headers: corsHeaders });
          }

          await vaultDeleteDoc(env, 'crou_dishes', dishId);
          try {
            if (typeof caches !== 'undefined' && caches.default) {
              await caches.default.delete(DISHES_CACHE_KEY);
            }
          } catch {}
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: corsHeaders
          });
        } catch (e) {
          return new Response(JSON.stringify({ success: false, error: e?.message || 'Erreur suppression plat.' }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }
    }

    // 7. Default: Serve frontend static assets from ./dist
    return env.ASSETS.fetch(request);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      Promise.allSettled([
        handleScheduledPush(env),
        getServiceAccountTokenOptional(env).then((tok) =>
          tok ? migrateAllFirestoreCollectionsToVault(env, tok) : null
        )
      ])
    );
  }
};
