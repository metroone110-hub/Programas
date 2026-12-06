/**
 * Cloudflare Worker for CROU Resto U (UPGC Korhogo)
 * Handles:
 * - Rate Limiting (coarseLimit & rateLimit with Durable Objects)
 * - Cloudflare Turnstile verification on /api/dexpay/checkout-sessions
 * - Support & Assistance Endpoints (/api/support/chat & /api/gemini/chat)
 * - Optical Ticket Verification (/api/gemini/scan-ticket)
 * - DexPay Africa Checkout Sessions (/api/dexpay/checkout-sessions)
 * - DexPay Africa Status Verification (/api/dexpay/checkout-sessions/:id)
 * - DexPay Africa Webhooks (/api/webhook/dexpay)
 * - Dishes Proxy (/api/dishes)
 * - SPA Static Assets
 */

import { RateLimiter, coarseLimit, rateLimit } from './worker/rateLimit.ts';
import { QueueRadarRoom, handleQueueRadarRequest } from './worker/queueRadar.ts';
import { ProgramasLiveHub, handleLiveHubRequest, emitLiveEvents } from './worker/liveHub.ts';
import { handlePushRequest, handleScheduledPush } from './worker/pushMessaging.ts';
import { handleWhatsAppWebhookRequest } from './worker/whatsappBot.ts';
import {
  handleTicketTransferRequest,
  getServiceAccountTokenOptional,
  verifyAdminAuth,
  resolveStudentDocByMatriculeAdmin,
  lookupFirebaseUser,
} from './worker/ticketTransfer.ts';
import {
  handleBackendApiRequest,
  recordPendingDexPayOrderAdmin,
  verifyDexPayLiveStatus,
  handleScheduledDailyAdminReport,
  processDexPayWebhookServer,
  processJekoWebhookServer,
} from './worker/backendApi.ts';
import {
  ProgramasVault,
  vaultListCollection,
  vaultPutDoc,
  vaultDeleteDoc,
  migrateAllFirestoreCollectionsToVault,
} from './worker/crouStore.ts';
import {
  verifyTurnstileToken,
  extractTurnstileToken,
  issuePowChallenge,
  verifyPowAndIssueFallbackToken,
  isAllowedChallengeOrigin,
} from './worker/turnstile.ts';
import { handleMcpRequest } from './worker/mcpServer.ts';

const DISHES_CACHE_KEY = 'https://dishes-cache.internal/v1/crou_dishes';

export { RateLimiter, QueueRadarRoom, ProgramasVault, ProgramasLiveHub };

async function verifyWebhookHmacSha256(rawBody, signatureHeader, secret) {
  const cleanSecret = String(secret || '').trim();
  const rawSig = String(signatureHeader || '').trim().toLowerCase().replace(/^sha256=/, '');
  if (!cleanSecret || !rawSig || !/^[a-f0-9]{64}$/.test(rawSig)) return false;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(cleanSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody))
    );
    const expectedHex = Array.from(mac)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    let diff = 0;
    for (let i = 0; i < expectedHex.length; i++) {
      diff |= expectedHex.charCodeAt(i) ^ rawSig.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}
function concatSortedValues(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') {
    return typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
  }
  if (Array.isArray(value)) {
    return value.map((v) => concatSortedValues(v)).join('');
  }
  return Object.keys(value)
    .sort()
    .map((k) => concatSortedValues(value[k]))
    .join('');
}

async function verifyDexPayWebhookSignature(rawBody, parsedBody, signatureHeader, secret) {
  if (await verifyWebhookHmacSha256(rawBody, signatureHeader, secret)) {
    return true;
  }
  const cleanSecret = String(secret || '').trim();
  const rawSig = String(signatureHeader || '').trim().toLowerCase().replace(/^sha256=/, '');
  if (!cleanSecret || !rawSig || !/^[a-f0-9]{64}$/.test(rawSig)) return false;
  try {
    const concatenated = concatSortedValues(parsedBody) + cleanSecret;
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(concatenated))
    );
    const expectedHex = Array.from(digest)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    let diff = 0;
    for (let i = 0; i < expectedHex.length; i++) {
      diff |= expectedHex.charCodeAt(i) ^ rawSig.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

function normalizeDexPaySessionResponse(rawData, fallbackRef = '', fallbackAmount = 0) {
  const obj =
    (rawData && typeof rawData === 'object' && rawData.data && typeof rawData.data === 'object' && !Array.isArray(rawData.data)
      ? rawData.data
      : rawData && typeof rawData === 'object' && rawData.session && typeof rawData.session === 'object'
      ? rawData.session
      : rawData) || {};
  const id = String(
    obj.id ||
      obj.session_id ||
      obj.sessionId ||
      obj.checkout_session_id ||
      rawData?.id ||
      rawData?.session_id ||
      fallbackRef ||
      ''
  ).trim();
  const reference = String(obj.reference || rawData?.reference || fallbackRef || id).trim();
  const redirectUrl = String(
    obj.checkout_url ||
      obj.payment_url ||
      obj.redirect_url ||
      obj.redirectUrl ||
      obj.url ||
      obj.link ||
      rawData?.checkout_url ||
      rawData?.payment_url ||
      rawData?.redirect_url ||
      rawData?.redirectUrl ||
      rawData?.url ||
      ''
  ).trim();
  const status = String(obj.status || obj.payment_status || rawData?.status || 'pending').trim();
  return {
    ...(typeof rawData === 'object' && rawData ? rawData : {}),
    ...(id ? { id } : {}),
    ...(reference ? { reference } : {}),
    ...(redirectUrl ? { redirectUrl, checkout_url: redirectUrl } : {}),
    status,
    ...(fallbackAmount ? { amount: Number(obj.amount ?? rawData?.amount ?? fallbackAmount) } : {}),
    currency: String(obj.currency || rawData?.currency || 'XOF').toUpperCase(),
  };
}

const MALICIOUS_BOT_UA_RE = /(sqlmap|nikto|nessus|acunetix|nuclei|masscan|zgrab|gobuster|dirbuster|wfuzz|hydra|python-requests|python-urllib|aiohttp|curl\/|wget\/|httpie|go-http-client|libwww-perl|scrapy|headlesschrome|phantomjs|slimerjs|selenium)/i;

function detectEdgeBotAbuse(request, pathname) {
  if (request.method === 'OPTIONS') return null;
  if (!pathname.startsWith('/api/')) return null;
  if (
    pathname === '/api/webhook/dexpay' ||
    pathname === '/api/webhook/jeko' ||
    pathname === '/api/webhook/whatsapp' ||
    pathname === '/api/queue/ws' ||
    pathname === '/api/live/ws' ||
    pathname === '/api/live/versions' ||
    pathname === '/api/voice/live' ||
    pathname === '/api/dishes' ||
    pathname === '/api/dishes/ratings' ||
    pathname === '/api/canteens' ||
    pathname === '/api/maps-config' ||
    pathname === '/api/push/public-key' ||
    pathname === '/api/push/vapid-public-key' ||
    pathname === '/api/queue/summary' ||
    pathname === '/api/queue/status'
  ) {
    return null;
  }
  const sensitive =
    pathname.startsWith('/api/admin/') ||
    pathname.startsWith('/api/dexpay/') ||
    pathname.startsWith('/api/jeko/') ||
    pathname.startsWith('/api/tickets/') ||
    pathname.startsWith('/api/payments/') ||
    pathname.startsWith('/api/student/') ||
    pathname.startsWith('/api/push/');
  if (!sensitive) return null;

  const ua = String(request.headers.get('user-agent') || '').trim();
  if (ua.length < 8 || MALICIOUS_BOT_UA_RE.test(ua)) {
    return new Response(
      JSON.stringify({
        error: 'bot_blocked',
        message: 'Requête automatisée bloquée par le bouclier anti-bot Programas.',
      }),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Bot-Shield': 'blocked',
        },
      }
    );
  }
  return null;
}

function applyEdgeSecurityHeaders(response, request, pathname) {
  if (!response || response.status === 101 || response.webSocket) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'DENY');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (!headers.has('Permissions-Policy')) {
    headers.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(self), payment=(), usb=()');
  }
  if (pathname.startsWith('/api/') && !headers.has('X-Robots-Tag')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  const ct = String(headers.get('Content-Type') || '').toLowerCase();
  if (ct.includes('text/html') && !headers.has('Cross-Origin-Opener-Policy')) {
    headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  }
  if (ct.includes('text/html') && !headers.has('Content-Security-Policy')) {
    headers.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://challenges.cloudflare.com https://accounts.google.com https://maps.googleapis.com https://maps.gstatic.com https://apis.google.com https://*.gstatic.com https://www.googletagmanager.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https: wss:; frame-src 'self' https://challenges.cloudflare.com https://*.firebaseapp.com https://*.web.app https://accounts.google.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://api.dexpay.africa https://*.dexpay.africa https://*.wave.com https://accounts.google.com;"
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env, ctx) {
    const reqUrl = new URL(request.url);
    const botBlocked = detectEdgeBotAbuse(request, reqUrl.pathname);
    if (botBlocked) {
      return applyEdgeSecurityHeaders(botBlocked, request, reqUrl.pathname);
    }
    const rawResponse = await this.handleFetch(request, env, ctx);
    return applyEdgeSecurityHeaders(rawResponse, request, reqUrl.pathname);
  },

  async handleFetch(request, env, ctx) {
    const url = new URL(request.url);

    // 0. Coarse Rate Limiting (IP-based, Cloudflare binding — skip WebSocket upgrade)
    if (url.pathname !== '/api/queue/ws' && url.pathname !== '/api/live/ws' && url.pathname !== '/api/voice/live') {
      const blocked = await coarseLimit(env, request);
      if (blocked) return blocked;
    }

    // 0a0. Programas MCP Server (Model Context Protocol - Streamable HTTP / JSON-RPC 2.0)
    const mcpRes = await handleMcpRequest(request, env);
    if (mcpRes) return mcpRes;

    // 0a. Real-Time Programas LiveHub WebSockets (Dishes, Canteens, Tickets, Ledger, Fraud)
    if (url.pathname.startsWith('/api/live')) {
      const liveRes = await handleLiveHubRequest(request, env);
      if (liveRes) return liveRes;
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
          'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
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
    if (url.pathname === '/api/webhook/whatsapp') {
      const waRes = await handleWhatsAppWebhookRequest(request, env);
      if (waRes) return waRes;
    }

    if (url.pathname.startsWith('/api/push')) {
      const pushRes = await handlePushRequest(request, env);
      if (pushRes) return pushRes;
    }

    // CORS pre-flight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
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
    const fetchWithTimeout = async (targetUrl, init, timeoutMs = 9500) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(targetUrl, { ...init, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    const ensureWavBase64 = (rawBase64, mimeType) => {
      const clean = String(rawBase64 || '').trim();
      if (!clean) return { audioBase64: '', mimeType: 'audio/wav' };
      const bin = atob(clean);
      const len = bin.length;
      if (len >= 4 && bin.charCodeAt(0) === 82 && bin.charCodeAt(1) === 73 && bin.charCodeAt(2) === 70 && bin.charCodeAt(3) === 70) {
        return { audioBase64: clean, mimeType: 'audio/wav' };
      }
      const rateMatch = String(mimeType || '').match(/rate=(\d+)/i);
      const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
      const wavBytes = new Uint8Array(44 + len);
      const view = new DataView(wavBytes.buffer);
      const writeStr = (off, str) => {
        for (let i = 0; i < str.length; i++) wavBytes[off + i] = str.charCodeAt(i);
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + len, true);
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
      view.setUint32(40, len, true);
      for (let i = 0; i < len; i++) wavBytes[44 + i] = bin.charCodeAt(i);
      let outBin = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < wavBytes.length; i += chunkSize) {
        outBin += String.fromCharCode(...wavBytes.subarray(i, i + chunkSize));
      }
      return { audioBase64: btoa(outBin), mimeType: 'audio/wav' };
    };

    const buildLocalCrouVoiceReply = (transcript, contextText) => {
      const q = String(transcript || '').toLowerCase();
      const ctx = String(contextText || '');
      const dishLine = (ctx.match(/Plats disponibles[^\n]+/i) || [''])[0];
      const radarLine = (ctx.match(/Radar file 65m[^\n]+/i) || [''])[0];
      const weatherLine = (ctx.match(/Météo campus[^\n]+/i) || [''])[0];
      const studentLine = (ctx.match(/Étudiant :[^\n]+/i) || [''])[0];

      if (!q) {
        return "Je n'ai pas bien capté votre voix. Approchez légèrement le micro ou touchez la bulle pour envoyer votre question.";
      }
      if (/menu|plat|mange|midi|soir|dîner|diner|déjeuner|dejeuner|aujourd/i.test(q)) {
        return dishLine
          ? `Voici le point du jour : ${dishLine.replace(/^Plats disponibles aujourd'hui\s*:\s*/i, '')}. Le déjeuner est servi de 11h30 à 14h30 et le dîner de 18h30 à 21h00.`
          : "Le réfectoire CROU Korhogo sert le déjeuner de 11h30 à 14h30 et le dîner de 18h30 à 21h00.";
      }
      if (/file|monde|attente|radar|queue|affluence/i.test(q)) {
        return radarLine
          ? `Voici l'état en direct : ${radarLine.replace(/^Radar file 65m\s*:\s*/i, '')}.`
          : "Le radar en direct est visible dans l'onglet Radar pour vérifier l'attente au Resto U 1.";
      }
      if (/prix|coût|cout|ticket|combien|jeko|wave|orange|mtn|moov|payer/i.test(q)) {
        return "Le ticket repas est à 200 FCFA net, soit 207 FCFA frais Jeko inclus pour 1 ticket, 413 FCFA pour 2, ou 1 031 FCFA pour 5 tickets via Wave, Orange, MTN ou Moov.";
      }
      if (/météo|meteo|temps|chaud|pluie|degr/i.test(q)) {
        return weatherLine
          ? `${weatherLine}. Bon courage sur le campus UPGC !`
          : "Consultez la météo du campus directement en haut de l'écran d'accueil.";
      }
      if (/bonjour|salut|bonsoir|coucou|ça va|ca va|aube/i.test(q)) {
        const firstName = (studentLine.match(/Étudiant :\s*([^\s(]+)/i) || ['', ''])[1];
        return `Bonjour${firstName ? ' ' + firstName : ''} ! Je suis ravie de vous entendre. Demandez-moi le menu du jour, le monde au réfectoire ou le prix des tickets.`;
      }
      return `J'ai bien noté votre demande. ${radarLine ? radarLine + '. ' : ''}Le Resto U 1 vous accueille de 11h30 à 14h30 et de 18h30 à 21h00.`;
    };

    if ((url.pathname === '/api/support/chat' || url.pathname === '/api/gemini/chat') && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'purchase');
      if (tooMany) return tooMany;

      try {
        const body = await request.json();
        const apiKey = (env && env.GEMINI_API_KEY ? String(env.GEMINI_API_KEY).trim() : '');
        if (!apiKey) {
          return new Response(JSON.stringify({ text: '', missingKey: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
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

        const models = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
        let replyText = '';
        let apiError = '';

        for (const m of models) {
          try {
            const genConfig = m === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: 'LOW' }, maxOutputTokens: 320 }
              : { maxOutputTokens: 320 };
            const geminiRes = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-goog-api-key': apiKey,
                'User-Agent': 'aistudio-build'
              },
              body: JSON.stringify({
                contents,
                generationConfig: genConfig,
                systemInstruction: {
                  parts: [{
                    text: `Tu es M. Kouassi, conseiller officiel et humain du Service Restauration du CROU de Korhogo (UPGC). Tu réponds aux étudiants comme un conseiller chaleureux, bienveillant, poli, compréhensif et professionnel d'Afrique de l'Ouest (Côte d'Ivoire). Ne dis JAMAIS que tu es une intelligence artificielle, un modèle de langue ou un robot. Le ticket repas est subventionné à 200 FCFA net (hors frais passerelle DexPay ajustés automatiquement par commande). Horaires du réfectoire : déjeuner 11h30-14h30, dîner 18h30-21h00. Aide les étudiants avec clarté et gentillesse.`
                  }]
                }
              })
            }, 9000);

            const geminiData = await geminiRes.json().catch(() => ({}));
            if (geminiRes.ok) {
              replyText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '';
              if (replyText) break;
            } else {
              apiError = geminiData?.error?.message || `HTTP ${geminiRes.status}`;
              if (geminiRes.status === 401 || geminiRes.status === 403) break;
            }
          } catch (mErr) {
            apiError = mErr?.message || 'Timeout Gemini';
          }
        }

        return new Response(JSON.stringify({ text: replyText, ...(apiError && !replyText ? { error: apiError } : {}) }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      }
    }

    // 1b. Aube Voice Assistant Endpoints (/api/voice/live WebSocket + /api/voice/converse & /api/voice/tts)
    if (url.pathname === '/api/voice/live') {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', {
          status: 426,
          headers: { 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      }

      const apiKey = String(env?.GEMINI_API_KEY || '').trim();
      const liveContext = String(url.searchParams.get('context') || '').slice(0, 2000);
      const liveSystem = `Tu es Aube, la conseillère vocale officielle en temps réel du Service Restauration du CROU de Korhogo (UPGC Côte d'Ivoire).
- Tu t'adresses aux étudiants avec chaleur, vivacité, naturel et bienveillance. Ne dis jamais que tu es une IA ou un robot.
- Prix officiel du ticket : 200 FCFA net reversés au CROU. Avec frais passerelle DexPay ajustés automatiquement : 1 ticket = 207 F, 2 = 413 F, 5 = 1 031 F, 10 = 2 062 F, 20 = 4 123 F.
- Horaires réfectoire : déjeuner 11h30-14h30, dîner 18h30-21h00. Adresse : Resto U 1 CROU-K (C98G+XXW, Korhogo).
${liveContext ? `\nDonnées en direct de l'application :\n${liveContext}` : ''}
- Tu es en conversation vocale directe en temps réel : fais des phrases courtes, naturelles et interactives (1 à 3 phrases max), sans markdown ni emojis.`;

      try {
        const geminiWsUrl = `https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;
        const upstreamRes = await fetch(geminiWsUrl, {
          headers: {
            Upgrade: 'websocket',
            'User-Agent': 'aistudio-build'
          }
        });
        const geminiWs = upstreamRes.webSocket;
        if (!geminiWs) {
          return new Response(JSON.stringify({ error: `Gemini Live upstream error (${upstreamRes.status})` }), {
            status: 502,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
          });
        }

        const pair = new WebSocketPair();
        const clientWs = pair[0];
        const serverWs = pair[1];
        serverWs.accept();
        geminiWs.accept();

        let geminiReady = false;
        let isClosed = false;
        const pendingClientQueue = [];
        const decoder = new TextDecoder();

        const safeSendClient = (obj) => {
          if (isClosed) return;
          try {
            serverWs.send(JSON.stringify(obj));
          } catch {}
        };

        const forwardToGemini = (msg) => {
          if (isClosed) return;
          try {
            if (msg?.type === 'audio' && msg.data) {
              geminiWs.send(JSON.stringify({
                realtimeInput: {
                  audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' }
                }
              }));
            } else if (msg?.type === 'text' && msg.text) {
              geminiWs.send(JSON.stringify({
                clientContent: {
                  turns: [{ role: 'user', parts: [{ text: String(msg.text) }] }],
                  turnComplete: true
                }
              }));
            } else if (msg?.type === 'audioStreamEnd') {
              geminiWs.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
            }
          } catch {}
        };

        geminiWs.addEventListener('message', (ev) => {
          if (isClosed) return;
          try {
            const raw = typeof ev.data === 'string' ? ev.data : decoder.decode(ev.data);
            const msg = JSON.parse(raw);
            if (msg.setupComplete) {
              geminiReady = true;
              safeSendClient({ type: 'ready' });
              while (pendingClientQueue.length > 0) {
                forwardToGemini(pendingClientQueue.shift());
              }
            }
            const sc = msg.serverContent;
            if (sc?.inputTranscription?.text) {
              safeSendClient({ type: 'inputTranscript', text: sc.inputTranscription.text });
            }
            if (sc?.outputTranscription?.text) {
              safeSendClient({ type: 'outputTranscript', text: sc.outputTranscription.text });
            }
            if (sc?.interrupted) {
              safeSendClient({ type: 'interrupted' });
            }
            for (const part of sc?.modelTurn?.parts || []) {
              if (part?.inlineData?.data) {
                safeSendClient({
                  type: 'audio',
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000'
                });
              }
            }
            if (sc?.turnComplete) {
              safeSendClient({ type: 'turnComplete' });
            }
          } catch {}
        });

        serverWs.addEventListener('message', (ev) => {
          if (isClosed) return;
          try {
            const raw = typeof ev.data === 'string' ? ev.data : decoder.decode(ev.data);
            const msg = JSON.parse(raw);
            if (geminiReady) {
              forwardToGemini(msg);
            } else if (pendingClientQueue.length < 24) {
              pendingClientQueue.push(msg);
            }
          } catch {}
        });

        const closeBoth = (reason) => {
          if (isClosed) return;
          isClosed = true;
          try { serverWs.close(1000, reason || 'Closed'); } catch {}
          try { geminiWs.close(1000, reason || 'Closed'); } catch {}
        };

        serverWs.addEventListener('close', () => closeBoth('Client closed'));
        geminiWs.addEventListener('close', (ev) => {
          if (!geminiReady && ev?.reason) {
            safeSendClient({ type: 'error', error: ev.reason });
          }
          closeBoth('Upstream closed');
        });
        geminiWs.addEventListener('error', () => {
          safeSendClient({ type: 'error', error: 'Erreur de flux temps réel Gemini Live.' });
          closeBoth('Upstream error');
        });

        geminiWs.send(JSON.stringify({
          setup: {
            model: 'models/gemini-3.8-live',
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } }
              }
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: {
              parts: [{ text: liveSystem }]
            }
          }
        }));

        return new Response(null, { status: 101, webSocket: clientWs });
      } catch (liveErr) {
        return new Response(JSON.stringify({ error: liveErr?.message || 'Erreur Live API' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      }
    }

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
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
          });
        }
        const apiKey = String(env?.GEMINI_API_KEY || '').trim();
        const ttsOut = await runWorkerAubeTts(text, apiKey);
        return new Response(JSON.stringify(ttsOut), {
          status: ttsOut.audioBase64 ? 200 : 200,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      }
    }

    if (url.pathname === '/api/voice/converse' && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'login');
      if (tooMany) return tooMany;
      try {
        const body = await request.json();
        const apiKey = String(env?.GEMINI_API_KEY || '').trim();
        const voiceSystem = `Tu es Aube, la conseillère vocale officielle du Service Restauration du CROU de Korhogo (UPGC Côte d'Ivoire).
- Tu t'adresses aux étudiants avec chaleur, naturel et bienveillance. Ne dis jamais que tu es un robot ou une IA.
- Prix officiel du ticket : 200 FCFA net reversés au CROU. Avec frais passerelle DexPay ajustés automatiquement : 1 ticket = 207 F, 2 = 413 F, 5 = 1 031 F, 10 = 2 062 F, 20 = 4 123 F.
- Horaires réfectoire : déjeuner 11h30-14h30, dîner 18h30-21h00. Adresse : Resto U 1 CROU-K (C98G+XXW, Korhogo).
${body?.context ? `\nDonnées en direct :\n${String(body.context)}` : ''}
- Fais des phrases courtes, claires et naturelles pour être écoutée à l'oral (2 à 3 phrases max, sans markdown ni emojis).`;

        const historyLines = Array.isArray(body?.history)
          ? body.history.slice(-6).filter(h => h && h.role && h.text).map(h => `${h.role === 'user' ? 'Étudiant' : 'Aube'}: ${h.text}`).join('\n')
          : '';

        let transcript = String(body?.prompt || '').trim();
        let reply = '';
        const textModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];

        if (body?.audioBase64) {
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
        } else if (transcript) {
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

        const ttsOut = await runWorkerAubeTts(reply, apiKey);
        return new Response(JSON.stringify({
          transcript,
          reply,
          audioBase64: ttsOut.audioBase64,
          mimeType: ttsOut.mimeType,
          voiceName: ttsOut.voiceName,
          ttsFallback: !ttsOut.audioBase64
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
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
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
          });
        }

        const models = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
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
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      }
    }

    // 2a. Optical UPGC Student Card OCR Endpoint (anti-fraud registration pre-fill)
    if (url.pathname === '/api/gemini/scan-student-card' && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'login');
      if (tooMany) return tooMany;

      const corsHeaders = {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
        'Cache-Control': 'no-store'
      };

      try {
        const body = await request.json().catch(() => null);
        const rawImage = String(body?.base64Image || '');
        if (!rawImage || rawImage.length > 7_000_000) {
          return new Response(
            JSON.stringify({
              detected: false,
              isStudentCard: false,
              confidence: 0,
              error: 'Image invalide ou trop volumineuse (max 5 Mo).'
            }),
            { status: 400, headers: corsHeaders }
          );
        }

        const mimeMatch = rawImage.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
        const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        const cleanBase64 = rawImage.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
        if (cleanBase64.length < 100) {
          return new Response(
            JSON.stringify({
              detected: false,
              isStudentCard: false,
              confidence: 0,
              error: 'Photo vide ou illisible.'
            }),
            { status: 400, headers: corsHeaders }
          );
        }

        const apiKey = env && env.GEMINI_API_KEY ? String(env.GEMINI_API_KEY).trim() : '';
        if (!apiKey) {
          return new Response(
            JSON.stringify({
              detected: false,
              isStudentCard: false,
              confidence: 0,
              error: 'GEMINI_API_KEY manquant sur le serveur.'
            }),
            { status: 503, headers: corsHeaders }
          );
        }

        const models = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
        let parsed = {
          detected: false,
          isStudentCard: false,
          isUpgcCard: false,
          fullName: '',
          matricule: '',
          ufrOrCampus: '',
          academicYear: '',
          confidence: 0,
          reason: "Carte d'étudiant non détectée sur cette photo."
        };

        for (const m of models) {
          try {
            const geminiRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`,
              {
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
                        { inlineData: { mimeType, data: cleanBase64 } },
                        {
                          text:
                            `Tu es le contrôleur d'identité officiel du CROU Korhogo / Université Peleforo Gon Coulibaly (UPGC, Côte d'Ivoire).\n` +
                            `Analyse cette image et détermine s'il s'agit d'une vraie carte d'étudiant ou fiche d'inscription universitaire (UPGC Korhogo ou université ivoirienne).\n` +
                            `Extrais strictement :\n` +
                            `- isStudentCard: true uniquement si c'est bien une carte d'étudiant / attestation d'inscription lisible (sinon false).\n` +
                            `- isUpgcCard: true si elle mentionne UPGC, Peleforo Gon Coulibaly, Korhogo ou CROU Korhogo.\n` +
                            `- fullName: Nom et prénom(s) complet(s) en majuscules propres (ou vide).\n` +
                            `- matricule: Numéro de matricule étudiant / N° carte sans espaces (ex: C10525200814 ou 01601834).\n` +
                            `- ufrOrCampus: UFR, Faculté ou Institut figurant sur la carte (ex: UFR Sciences Sociales, UFR Sciences Biologiques, UFR Lettres et Arts, Institut Agro-Pastorale).\n` +
                            `- academicYear: Année universitaire si visible (ex: 2025-2026).\n` +
                            `- reason: Courte explication en français.\n` +
                            `Réponds uniquement par un JSON valide sans markdown : {"detected": true, "isStudentCard": true, "isUpgcCard": true, "fullName": "...", "matricule": "...", "ufrOrCampus": "...", "academicYear": "...", "confidence": 0.92, "reason": "..."}`
                        }
                      ]
                    }
                  ],
                  generationConfig: {
                    temperature: 0.1
                  }
                })
              }
            );

            if (geminiRes.ok) {
              const geminiData = await geminiRes.json();
              const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
              const cleanJson = rawText.replace(/```json/g, '').replace(/```/g, '').trim();
              const candidate = JSON.parse(cleanJson);
              if (candidate && typeof candidate === 'object') {
                parsed = {
                  detected: Boolean(candidate.detected),
                  isStudentCard: Boolean(candidate.isStudentCard),
                  isUpgcCard: Boolean(candidate.isUpgcCard),
                  fullName: String(candidate.fullName || '').trim(),
                  matricule: String(candidate.matricule || '')
                    .toUpperCase()
                    .replace(/[^A-Z0-9-]/g, '')
                    .trim(),
                  ufrOrCampus: String(candidate.ufrOrCampus || '').trim(),
                  academicYear: String(candidate.academicYear || '').trim(),
                  confidence: Number(candidate.confidence || 0),
                  reason: String(candidate.reason || '').trim()
                };
                if (parsed.isStudentCard || parsed.matricule || parsed.fullName) break;
              }
            }
          } catch (mErr) {
            console.warn(`Student card OCR model ${m} attempt note:`, mErr);
          }
        }

        return new Response(JSON.stringify(parsed), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(
          JSON.stringify({
            detected: false,
            isStudentCard: false,
            confidence: 0,
            error: err?.message || "Erreur lors de l'analyse OCR."
          }),
          { status: 500, headers: corsHeaders }
        );
      }
    }

    // 2b. Signed anti-bot PoW challenge fallback (for iOS PWA / 3G Turnstile 600010)
    if (url.pathname === '/api/security/challenge') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
          }
        });
      }
      if (!isAllowedChallengeOrigin(request)) {
        return new Response(JSON.stringify({ success: false, message: 'Origine non autorisée.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
        });
      }
      const tooMany = await rateLimit(env, request, 'login');
      if (tooMany) return tooMany;

      if (request.method === 'GET') {
        const action = url.searchParams.get('action') || 'login';
        const pow = await issuePowChallenge(request, env, action);
        return new Response(JSON.stringify({ success: true, ...pow }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
            'Cache-Control': 'no-cache, no-store'
          }
        });
      }

      if (request.method === 'POST') {
        const body = await request.json().catch(() => null);
        const solved = await verifyPowAndIssueFallbackToken(
          request,
          env,
          String(body?.challenge || ''),
          String(body?.powNonce || ''),
          typeof body?.action === 'string' ? body.action : undefined
        );
        if (!solved.ok) {
          return new Response(JSON.stringify({ success: false, message: solved.message }), {
            status: solved.status || 403,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
              'Cache-Control': 'no-cache, no-store'
            }
          });
        }
        return new Response(JSON.stringify({ success: true, token: solved.token }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
            'Cache-Control': 'no-cache, no-store'
          }
        });
      }

      return new Response(JSON.stringify({ success: false, message: 'Méthode non autorisée.' }), {
        status: 405,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
        }
      });
    }

    // 3. DexPay Africa Checkout Sessions Proxy (avec Cloudflare Turnstile)
    if (url.pathname === '/api/dexpay/checkout-sessions' || url.pathname === '/api/jeko/payment_requests') {
      if (request.method === 'POST') {
        const tooMany = await rateLimit(env, request, 'purchase');
        if (tooMany) return tooMany;

        try {
          const clientBody = await request.json();
          const turnstileToken = extractTurnstileToken(clientBody, request);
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
                'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
              }
            });
          }

          const apiKey = String(env?.DEXPAY_API_KEY || '').trim();
          const apiSecret = String(env?.DEXPAY_API_SECRET || '').trim();
          if (!apiKey || !apiSecret) {
            return new Response(JSON.stringify({ status: 'error', message: 'Passerelle DexPay non configurée côté serveur.' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
            });
          }

          const rawItems = Array.isArray(clientBody.items) ? clientBody.items : [];
          const normalizedItems = [];
          let remainingQty = 50;
          for (const it of rawItems) {
            if (remainingQty <= 0) break;
            const q = Math.max(0, Math.min(remainingQty, Math.floor(Number(it?.quantity || 0))));
            if (q <= 0) continue;
            remainingQty -= q;
            normalizedItems.push({
              dishId: String(it?.dishId || '').slice(0, 80),
              dishName: String(it?.dishName || 'Ticket Repas CROU').slice(0, 140),
              quantity: q,
              mealType: it?.mealType === 'diner' ? 'diner' : 'dejeuner',
              canteenId: String(it?.canteenId || 'resto-upgc-1').slice(0, 80),
              canteenName: String(it?.canteenName || 'Restaurant Universitaire 1 - Campus UPGC').slice(0, 140)
            });
          }
          const computedQty = normalizedItems.reduce((acc, it) => acc + it.quantity, 0);
          const safeQty = Math.max(1, Math.min(50, computedQty || Math.floor(Number(clientBody.quantity || 1)) || 1));
          const authoritativeAmountFcfa = Math.ceil((safeQty * 200) / ((1 - 0.015) * (1 - 0.015)));

          let verifiedFbUid = '';
          const reqAuthHeader = request.headers.get('Authorization') || '';
          if (reqAuthHeader.startsWith('Bearer ')) {
            const fbUser = await lookupFirebaseUser(reqAuthHeader.slice(7).trim());
            if (fbUser && (fbUser.emailVerified || fbUser.uid.startsWith('mat_'))) {
              verifiedFbUid = fbUser.uid;
            }
          }

          const reference = String(clientBody.reference || `CROUK-${Date.now()}`).trim().slice(0, 80);
          const defaultSuccessUrl = `${url.origin}/payment/success?reference=${encodeURIComponent(reference)}&status=success`;
          const defaultFailureUrl = `${url.origin}/payment/error?reference=${encodeURIComponent(reference)}&status=error`;
          const requestedSuccess = String(clientBody.success_url || clientBody.successUrl || '').trim();
          const requestedFailure = String(clientBody.failure_url || clientBody.errorUrl || '').trim();
          const safeSuccessUrl = requestedSuccess.startsWith(`${url.origin}/`) ? requestedSuccess : defaultSuccessUrl;
          const safeFailureUrl = requestedFailure.startsWith(`${url.origin}/`) ? requestedFailure : defaultFailureUrl;
          const itemSummary =
            normalizedItems.length === 1
              ? `${normalizedItems[0].dishName} (${safeQty} ticket${safeQty > 1 ? 's' : ''})`
              : `Tickets Repas CROU Korhogo (${safeQty}x)`;

          const dexpayPayload = {
            reference,
            item_name: String(clientBody.item_name || itemSummary).trim().slice(0, 140),
            amount: authoritativeAmountFcfa,
            currency: 'XOF',
            success_url: safeSuccessUrl,
            failure_url: safeFailureUrl,
            webhook_url: `${url.origin}/api/webhook/dexpay`
          };

          const dexpayRes = await fetch('https://api.dexpay.africa/api/v1/checkout-sessions', {
            method: 'POST',
            headers: {
              'x-api-key': apiKey,
              'x-api-secret': apiSecret,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(dexpayPayload)
          });

          const dexpayRawText = await dexpayRes.text().catch(() => '');
          let dexpayRawData = null;
          try {
            dexpayRawData = dexpayRawText ? JSON.parse(dexpayRawText) : {};
          } catch {
            dexpayRawData = {
              status: 'error',
              message: dexpayRawText ? dexpayRawText.slice(0, 220) : 'Réponse invalide de la passerelle DexPay.'
            };
          }

          const normalizedSession = normalizeDexPaySessionResponse(
            dexpayRawData,
            dexpayPayload.reference,
            authoritativeAmountFcfa
          );

          if (dexpayRes.ok && (normalizedSession.id || normalizedSession.reference)) {
            await recordPendingDexPayOrderAdmin(env, {
              paymentId: String(normalizedSession.id || normalizedSession.reference),
              reference: String(normalizedSession.reference || dexpayPayload.reference),
              clientReference: dexpayPayload.reference,
              orderId: clientBody.orderId ? String(clientBody.orderId) : undefined,
              studentMatricule: String(clientBody.studentMatricule || ''),
              firebaseUid: verifiedFbUid || String(clientBody.firebaseUid || ''),
              studentName: String(clientBody.studentName || 'Étudiant UPGC'),
              amount: authoritativeAmountFcfa,
              quantity: safeQty,
              paymentMethod: String(clientBody.paymentMethod || 'wave'),
              items: normalizedItems
            });
          }

          return new Response(JSON.stringify(normalizedSession), {
            status: dexpayRes.status,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
            }
          });
        } catch (err) {
          return new Response(JSON.stringify({
            status: 'error',
            message: err.message || 'Erreur lors de la communication avec DexPay.'
          }), {
            status: 500,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
            }
          });
        }
      }
    }

    // 4. DexPay Africa Checkout Session Status Verification Proxy
    if (
      (url.pathname.startsWith('/api/dexpay/checkout-sessions/') ||
        url.pathname.startsWith('/api/jeko/payment_requests/')) &&
      request.method === 'GET'
    ) {
      const prefix = url.pathname.startsWith('/api/dexpay/checkout-sessions/')
        ? '/api/dexpay/checkout-sessions/'
        : '/api/jeko/payment_requests/';
      const sessionIdOrRef = decodeURIComponent(url.pathname.replace(prefix, '').trim());
      const refHint = String(url.searchParams.get('reference') || '').trim();
      const apiKey = String(env?.DEXPAY_API_KEY || '').trim();
      const apiSecret = String(env?.DEXPAY_API_SECRET || '').trim();
      if (!apiKey || !apiSecret) {
        return new Response(JSON.stringify({ status: 'error', message: 'Passerelle DexPay non configurée côté serveur.' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev' }
        });
      }

      try {
        const liveCheck = await verifyDexPayLiveStatus(env, sessionIdOrRef, refHint || undefined);
        const payload = liveCheck.raw
          ? normalizeDexPaySessionResponse(liveCheck.raw, refHint || sessionIdOrRef)
          : {
              id: sessionIdOrRef,
              reference: refHint || sessionIdOrRef,
              status: liveCheck.status === 'error' ? 'pending' : liveCheck.status,
            };
        if (liveCheck.status === 'success') {
          payload.status = 'success';
        } else if (liveCheck.status === 'failed') {
          payload.status = 'failed';
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({
          status: 'error',
          message: err.message || 'Erreur lors de la vérification du statut DexPay.'
        }), {
          status: 500,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
          }
        });
      }
    }

    // 5. DexPay Africa Webhook listener (et compatibilité Jeko)
    if (url.pathname === '/api/webhook/dexpay' || url.pathname === '/api/webhook/jeko') {
      if (request.method === 'POST') {
        try {
          const rawBody = await request.text();
          const body = JSON.parse(rawBody || '{}');
          const sigHeader =
            request.headers.get('x-dexpay-signature') ||
            request.headers.get('dexpay-signature') ||
            request.headers.get('api-signature') ||
            request.headers.get('jeko-signature') ||
            request.headers.get('x-jeko-signature') ||
            request.headers.get('x-webhook-signature') ||
            request.headers.get('x-signature') ||
            '';
          const eventHeader = String(
            request.headers.get('x-dexpay-event') ||
              request.headers.get('jeko-event') ||
              body?.event ||
              body?.type ||
              ''
          ).trim().toUpperCase();
          const isLegacyJekoPath = url.pathname === '/api/webhook/jeko';
          const webhookSecret = String(
            isLegacyJekoPath
              ? env?.JEKO_WEBHOOK_SECRET || env?.DEXPAY_WEBHOOK_SECRET || ''
              : env?.DEXPAY_WEBHOOK_SECRET || ''
          ).trim();

          if (webhookSecret) {
            const validSig = sigHeader
              ? await verifyDexPayWebhookSignature(rawBody, body, sigHeader, webhookSecret)
              : false;
            if (!validSig) {
              return new Response(JSON.stringify({ status: 'error', message: 'Signature webhook invalide.' }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' }
              });
            }
          } else if (String(env?.DEXPAY_WEBHOOK_STRICT || env?.JEKO_WEBHOOK_STRICT || '') === 'true') {
            return new Response(JSON.stringify({ status: 'error', message: 'Secret webhook non configuré.' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' }
            });
          }

          const hasRef = Boolean(
            body?.id ||
            body?.session_id ||
            body?.checkout_session_id ||
            body?.paymentRequestId ||
            body?.payment_request_id ||
            body?.paymentRequest?.id ||
            body?.reference ||
            body?.transactionDetails?.reference ||
            body?.data?.id ||
            body?.data?.reference ||
            body?.session?.id ||
            body?.session?.reference
          );
          const isTestPing =
            eventHeader.includes('TEST') ||
            eventHeader === 'PING' ||
            String(body?.event || body?.type || '').toLowerCase() === 'test' ||
            String(body?.event || body?.type || '').toLowerCase() === 'ping';

          if (!hasRef) {
            if (isTestPing) {
              return new Response(JSON.stringify({
                status: 'success',
                message: 'Webhook DexPay actif et vérifié.',
                event: eventHeader || 'TEST',
                timestamp: new Date().toISOString()
              }), {
                status: 200,
                headers: {
                  'Content-Type': 'application/json',
                  'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
                }
              });
            }
            return new Response(JSON.stringify({ status: 'error', message: 'Référence paiement manquante.' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' }
            });
          }

          if (isLegacyJekoPath) {
            await processJekoWebhookServer(env, body);
          } else {
            await processDexPayWebhookServer(env, body);
          }

          return new Response(JSON.stringify({
            status: 'success',
            message: 'Webhook received successfully',
            event: eventHeader || body?.event || 'CHECKOUT_SESSION_COMPLETED',
            timestamp: new Date().toISOString()
          }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev'
            }
          });
        } catch {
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
        service: 'CROU Korhogo DexPay Webhook Gateway',
        endpoint: '/api/webhook/dexpay',
        url: 'https://programas-upgc.metroone110.workers.dev/api/webhook/dexpay',
        events: ['checkout.session.completed', 'payment.succeeded'],
        signatureHeader: 'x-dexpay-signature'
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 6. Dishes Cloud Sync Proxy (/api/dishes) - Stockage Cloudflare SQLite (5M lectures/j, 0 quota Firestore)
    if (url.pathname === '/api/dishes' || url.pathname.startsWith('/api/dishes/')) {
      const corsHeaders = {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
        'Cache-Control': 'no-cache, no-store'
      };

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (request.method === 'GET') {
        try {
          // Live SQLite VAULT read (zero stale multi-POP Edge cache)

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
          // Served directly from ProgramasVault SQLite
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

          await emitLiveEvents(env, [
            { scope: 'public', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'upsert', dishId: docId } },
            { scope: 'admin', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'upsert', dishId: docId } },
          ]);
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
          await emitLiveEvents(env, [
            { scope: 'public', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'delete', dishId } },
            { scope: 'admin', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'delete', dishId } },
          ]);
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
  async scheduled(event, env, ctx) {
    const cron = String(event?.cron || '');
    if (cron === '0 21 * * 1-6') {
      ctx.waitUntil(handleScheduledDailyAdminReport(env));
      return;
    }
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
