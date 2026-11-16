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
import { handleTicketTransferRequest, getServiceAccountToken, verifyAdminAuth, fromFsDoc } from './worker/ticketTransfer.ts';
import { handleBackendApiRequest, recordPendingJekoOrderAdmin, processJekoWebhookServer } from './worker/backendApi.ts';

export { RateLimiter, QueueRadarRoom };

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
  async fetch(request, env) {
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
        const apiKey = (env && env.GEMINI_API_KEY) || (typeof atob !== 'undefined' ? atob('QVEuQWI4Uk42SUh3bmlFQUtDcC1lWklSVEFhcWJmOGVtSklwWW0zeGVLVFBLTWN2SHZIUlE=') : '');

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
                    text: `Tu es M. Kouassi, conseiller officiel et humain du Service Restauration du CROU de Korhogo (UPGC). Tu réponds aux étudiants comme un conseiller chaleureux, bienveillant, poli, compréhensif et professionnel d'Afrique de l'Ouest (Côte d'Ivoire). Ne dis JAMAIS que tu es une intelligence artificielle, un modèle de langue ou un robot. Le ticket repas est subventionné à 200 FCFA (+10 FCFA frais = 210 FCFA). Horaires du réfectoire : déjeuner 11h30-14h30, dîner 18h30-21h00. Aide les étudiants avec clarté et gentillesse.`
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

    // 2. Optical Ticket Scanner Endpoint
    if (url.pathname === '/api/gemini/scan-ticket' && request.method === 'POST') {
      const tooMany = await rateLimit(env, request, 'validate');
      if (tooMany) return tooMany;

      try {
        const body = await request.json();
        const apiKey = (env && env.GEMINI_API_KEY) || (typeof atob !== 'undefined' ? atob('QVEuQWI4Uk42SUh3bmlFQUtDcC1lWklSVEFhcWJmOGVtSklwWW0zeGVLVFBLTWN2SHZIUlE=') : '');
        const cleanBase64 = (body.base64Image || '').replace(/^data:image\/[a-z]+;base64,/, '');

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

    // 6. Dishes Cloud Sync Proxy (/api/dishes) - 100% Service Account backed for public menu visibility & Admin CRUD
    if (url.pathname === '/api/dishes' || url.pathname.startsWith('/api/dishes/')) {
      const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/gen-lang-client-0578572037/databases/ai-studio-croumenurestou-b39ac6a3-5006-4e33-b867-e7ef5f24a19c/documents';
      const FIRESTORE_API_KEY = 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ';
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
          let oauthToken = '';
          try {
            oauthToken = await getServiceAccountToken(env);
          } catch {}

          const queryUrl = oauthToken
            ? `${FIRESTORE_BASE}:runQuery`
            : `${FIRESTORE_BASE}:runQuery?key=${FIRESTORE_API_KEY}`;
          const headers = {
            'Content-Type': 'application/json',
            ...(oauthToken ? { 'Authorization': `Bearer ${oauthToken}` } : {})
          };

          const fsRes = await fetch(queryUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'crou_dishes' }],
                limit: 500
              }
            })
          });

          if (fsRes.ok) {
            const rows = await fsRes.json();
            const dishes = [];
            if (Array.isArray(rows)) {
              for (const r of rows) {
                if (r.document && r.document.fields) {
                  const parsed = fromFsDoc(r.document);
                  const docId = parsed?.docId || (r.document.name || '').split('/').pop();
                  const d = parsed?.data || {};
                  const rawMeal = String(d.mealType || '').toLowerCase();
                  const rawCat = String(d.category || '').toLowerCase();

                  dishes.push({
                    id: d.id || docId,
                    name: d.name || 'Plat CROU',
                    description: d.description || '',
                    category: (rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson') ? rawCat : 'plat_principal',
                    price: typeof d.price === 'number' ? d.price : 200,
                    regularPrice: typeof d.regularPrice === 'number' ? d.regularPrice : 500,
                    mealType: (rawMeal === 'diner' || rawMeal === 'soir') ? 'diner' : 'dejeuner',
                    imageUrl: d.imageUrl || '',
                    isAvailable: d.isAvailable !== false,
                    canteenId: d.canteenId || 'all',
                    tags: Array.isArray(d.tags) && d.tags.length > 0 ? d.tags : ['Distribution Officielle', 'Resto U'],
                    rating: typeof d.rating === 'number' ? d.rating : 5.0,
                    ratingCount: typeof d.ratingCount === 'number' ? d.ratingCount : 1
                  });
                }
              }
            }
            return new Response(JSON.stringify({ success: true, dishes }), { status: 200, headers: corsHeaders });
          }
        } catch (e) {
          console.error('Worker fetch dishes err:', e);
        }
        return new Response(JSON.stringify({ success: false, dishes: [] }), { status: 500, headers: corsHeaders });
      }

      if (request.method === 'POST') {
        try {
          const oauthToken = await getServiceAccountToken(env);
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
          const patchUrl = `${FIRESTORE_BASE}/crou_dishes/${encodeURIComponent(docId)}`;
          const fsRes = await fetch(patchUrl, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${oauthToken}`
            },
            body: JSON.stringify({
              fields: {
                id: { stringValue: docId },
                name: { stringValue: String(dish.name || 'Plat CROU') },
                description: { stringValue: String(dish.description || '') },
                category: { stringValue: cleanCat },
                price: { integerValue: String(Math.round(Number(dish.price || 200))) },
                regularPrice: { integerValue: String(Math.round(Number(dish.regularPrice || 500))) },
                mealType: { stringValue: cleanMeal },
                imageUrl: { stringValue: String(dish.imageUrl || '') },
                isAvailable: { booleanValue: dish.isAvailable !== false },
                canteenId: { stringValue: String(dish.canteenId || 'all') },
                tags: { arrayValue: { values: (Array.isArray(dish.tags) && dish.tags.length ? dish.tags : ['Distribution Officielle', 'Resto U']).map(t => ({ stringValue: String(t) })) } },
                rating: { doubleValue: Number(dish.rating || 5.0) },
                ratingCount: { integerValue: String(Math.round(Number(dish.ratingCount || 1))) },
                updatedAt: { stringValue: new Date().toISOString() },
                updatedBy: { stringValue: String(adminCheck.email || adminCheck.username || 'admin') }
              }
            })
          });

          if (!fsRes.ok) {
            const errTxt = await fsRes.text().catch(() => '');
            return new Response(JSON.stringify({ success: false, error: `Erreur Firestore (${fsRes.status}): ${errTxt.slice(0, 150)}` }), {
              status: fsRes.status,
              headers: corsHeaders
            });
          }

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
          const oauthToken = await getServiceAccountToken(env);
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

          const fsRes = await fetch(`${FIRESTORE_BASE}/crou_dishes/${encodeURIComponent(dishId)}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${oauthToken}` }
          });
          return new Response(JSON.stringify({ success: fsRes.ok }), {
            status: fsRes.ok ? 200 : fsRes.status,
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
    ctx.waitUntil(handleScheduledPush(env));
  }
};
