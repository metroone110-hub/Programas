import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { handleGeminiChat, handleGeminiTicketScan } from './server/geminiService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.join(__dirname, 'dist');
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

async function verifyServerTurnstile(token, req, expectedAction = 'recharge') {
  const secret = process.env.TURNSTILE_SECRET_KEY || process.env.TURNSTILE_SECRET;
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

  const forwarded = req.headers['x-forwarded-for'];
  const remoteIp =
    req.headers['cf-connecting-ip'] ||
    (Array.isArray(forwarded) ? forwarded[0] : (forwarded || '')).split(',')[0].trim() ||
    req.socket?.remoteAddress;

  const params = new URLSearchParams();
  params.append('secret', secret);
  params.append('response', token);
  if (remoteIp) params.append('remoteip', String(remoteIp));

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
    const allowedHostnames = (
      process.env.TURNSTILE_HOSTNAMES ||
      'programas-upgc.metroone110.workers.dev,programas.metroone110.workers.dev,localhost,127.0.0.1'
    )
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    if (!result.hostname || !allowedHostnames.includes(result.hostname)) {
      return {
        ok: false,
        status: 403,
        message: `Origine Turnstile non autorisée (${result.hostname}).`
      };
    }
    return { ok: true, result };
  } catch {
    return {
      ok: false,
      status: 403,
      message: 'Impossible de contacter le service de vérification Turnstile.'
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8',
  '.mjs': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.apk': 'application/vnd.android.package-archive',
};

const server = http.createServer(async (req, res) => {
  const safeUrl = decodeURIComponent((req.url || '/').split('?')[0]);
  let filePath = path.join(DIST_DIR, safeUrl === '/' ? 'index.html' : safeUrl);

  // CORS headers (same-origin / official origin only)
  const reqOrigin = String(req.headers.origin || '');
  if (reqOrigin === 'https://programas-upgc.metroone110.workers.dev' || reqOrigin === 'http://localhost:3000' || reqOrigin === 'http://127.0.0.1:3000') {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Direct Android APK Download Route
  if (safeUrl === '/downloads/Programas-CROU-Korhogo.apk' || safeUrl === '/programas.apk' || safeUrl === '/download/apk') {
    const apkPublicPath = path.join(__dirname, 'public', 'downloads', 'Programas-CROU-Korhogo.apk');
    const apkDistPath = path.join(DIST_DIR, 'downloads', 'Programas-CROU-Korhogo.apk');
    const finalApkPath = fs.existsSync(apkPublicPath) ? apkPublicPath : apkDistPath;

    if (fs.existsSync(finalApkPath)) {
      const stat = fs.statSync(finalApkPath);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': stat.size,
        'Content-Disposition': 'attachment; filename="Programas-CROU-Korhogo.apk"',
        'Cache-Control': 'public, max-age=3600'
      });
      fs.createReadStream(finalApkPath).pipe(res);
      return;
    }
  }

  // DexPay Africa Checkout Sessions Proxy
  if (safeUrl === '/api/dexpay/checkout-sessions' && req.method === 'POST') {
    let bodyData = '';
    req.on('data', chunk => { bodyData += chunk; });
    req.on('end', async () => {
      try {
        const apiKey = String(process.env.DEXPAY_API_KEY || '').trim();
        const apiSecret = String(process.env.DEXPAY_API_SECRET || '').trim();
        if (!apiKey || !apiSecret) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'error', message: 'Passerelle DexPay non configurée côté serveur.' }));
          return;
        }

        const clientBody = JSON.parse(bodyData || '{}');
        const turnstileToken =
          clientBody['cf-turnstile-response'] || clientBody.turnstileToken || clientBody.token;
        const turnstileCheck = await verifyServerTurnstile(turnstileToken, req, 'recharge');
        if (!turnstileCheck.ok) {
          res.writeHead(turnstileCheck.status || 403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            status: 'error',
            turnstileError: true,
            message: turnstileCheck.message,
            ...(turnstileCheck.codes ? { codes: turnstileCheck.codes } : {})
          }));
          return;
        }

        const rawItems = Array.isArray(clientBody.items) ? clientBody.items : [];
        const computedQty = rawItems.reduce((acc, it) => acc + Math.max(0, Math.floor(Number(it?.quantity || 0))), 0);
        const safeQty = Math.max(1, Math.min(50, computedQty || Math.floor(Number(clientBody.quantity || 1)) || 1));
        const authoritativeAmountFcfa = Math.ceil((safeQty * 200) / ((1 - 0.015) * (1 - 0.015)));
        const reference = String(clientBody.reference || `CROUK-${Date.now()}`).trim().slice(0, 80);
        const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
        const origin = `${proto}://${req.headers.host || 'localhost:3000'}`;
        const defaultSuccess = `${origin}/payment/success?reference=${encodeURIComponent(reference)}&status=success`;
        const defaultFailure = `${origin}/payment/error?reference=${encodeURIComponent(reference)}&status=error`;
        const reqSuccess = String(clientBody.success_url || clientBody.successUrl || '').trim();
        const reqFailure = String(clientBody.failure_url || clientBody.errorUrl || '').trim();

        const dexpayPayload = {
          reference,
          item_name: String(clientBody.item_name || `Tickets Repas CROU Korhogo (${safeQty}x)`).trim().slice(0, 140),
          amount: authoritativeAmountFcfa,
          currency: 'XOF',
          success_url: reqSuccess.startsWith(`${origin}/`) ? reqSuccess : defaultSuccess,
          failure_url: reqFailure.startsWith(`${origin}/`) ? reqFailure : defaultFailure,
          webhook_url: `${origin}/api/webhook/dexpay`
        };

        const dexpayFetch = await fetch('https://api.dexpay.africa/api/v1/checkout-sessions', {
          method: 'POST',
          headers: {
            'x-api-key': apiKey,
            'x-api-secret': apiSecret,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(dexpayPayload)
        });

        const dexpayJson = await dexpayFetch.json().catch(() => ({}));
        const dataObj = (dexpayJson && typeof dexpayJson.data === 'object' ? dexpayJson.data : dexpayJson) || {};
        const redirectUrl = String(
          dataObj.checkout_url || dataObj.payment_url || dataObj.redirect_url || dataObj.redirectUrl || dataObj.url ||
          dexpayJson.checkout_url || dexpayJson.payment_url || dexpayJson.redirect_url || dexpayJson.url || ''
        ).trim();
        res.writeHead(dexpayFetch.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ...dexpayJson,
          id: dataObj.id || dataObj.session_id || dexpayJson.id || reference,
          reference: dataObj.reference || dexpayJson.reference || reference,
          ...(redirectUrl ? { redirectUrl, checkout_url: redirectUrl } : {})
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', message: err.message }));
      }
    });
    return;
  }

  // DexPay Africa Checkout Session Status Check Proxy
  if (safeUrl.startsWith('/api/dexpay/checkout-sessions/') && req.method === 'GET') {
    const apiKey = String(process.env.DEXPAY_API_KEY || '').trim();
    const apiSecret = String(process.env.DEXPAY_API_SECRET || '').trim();
    if (!apiKey || !apiSecret) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', message: 'Passerelle DexPay non configurée côté serveur.' }));
      return;
    }
    const sessionId = decodeURIComponent(safeUrl.replace('/api/dexpay/checkout-sessions/', '').trim());
    try {
      const dexpayFetch = await fetch(`https://api.dexpay.africa/api/v1/checkout-sessions/${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          'x-api-secret': apiSecret
        }
      });
      const dexpayJson = await dexpayFetch.json().catch(() => ({}));
      res.writeHead(dexpayFetch.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(dexpayJson));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', message: err.message }));
    }
    return;
  }

  // DexPay Webhook Endpoint
  if (safeUrl === '/api/webhook/dexpay') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'success', gateway: 'dexpay', received: true, timestamp: new Date().toISOString() }));
    return;
  }

  // Support & Student Assistance Chat Endpoint
  if ((safeUrl === '/api/gemini/chat' || safeUrl === '/api/support/chat') && req.method === 'POST') {
    let bodyData = '';
    req.on('data', chunk => { bodyData += chunk; });
    req.on('end', async () => {
      try {
        const { prompt, history, context } = JSON.parse(bodyData || '{}');
        if (!prompt) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Prompt requis' }));
          return;
        }
        const text = await handleGeminiChat(prompt, history, context);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text }));
      } catch (err) {
        console.error('Gemini chat error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Erreur Gemini' }));
      }
    });
    return;
  }

  // Gemini AI Optical Ticket Scanner Endpoint
  if (safeUrl === '/api/gemini/scan-ticket' && req.method === 'POST') {
    let bodyData = '';
    req.on('data', chunk => { bodyData += chunk; });
    req.on('end', async () => {
      try {
        const { base64Image } = JSON.parse(bodyData || '{}');
        if (!base64Image) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Image requise' }));
          return;
        }
        const result = await handleGeminiTicketScan(base64Image);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        console.error('Gemini ticket scan error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Erreur scan IA' }));
      }
    });
    return;
  }

  // Dishes Cloud Sync Endpoints (/api/dishes)
  if (safeUrl === '/api/dishes' || safeUrl.startsWith('/api/dishes/')) {
    const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/gen-lang-client-0578572037/databases/ai-studio-croumenurestou-b39ac6a3-5006-4e33-b867-e7ef5f24a19c/documents';
    const FIRESTORE_API_KEY = 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ';

    if (req.method === 'GET') {
      try {
        const fsRes = await fetch(`${FIRESTORE_BASE}:runQuery?key=${FIRESTORE_API_KEY}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'crou_dishes' }] } })
        });
        if (fsRes.ok) {
          const rows = await fsRes.json();
          const dishes = [];
          if (Array.isArray(rows)) {
            for (const r of rows) {
              if (r.document && r.document.fields) {
                const f = r.document.fields;
                const docName = r.document.name || '';
                const docId = docName.split('/').pop();
                const rawMeal = (f.mealType?.stringValue || '').toLowerCase();
                const rawCat = (f.category?.stringValue || '').toLowerCase();

                dishes.push({
                  id: f.id?.stringValue || docId,
                  name: f.name?.stringValue || 'Plat CROU',
                  description: f.description?.stringValue || '',
                  category: (rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson') ? rawCat : 'plat_principal',
                  price: f.price?.integerValue ? parseInt(f.price.integerValue, 10) : (f.price?.doubleValue || 200),
                  regularPrice: f.regularPrice?.integerValue ? parseInt(f.regularPrice.integerValue, 10) : 500,
                  mealType: (rawMeal === 'diner' || rawMeal === 'soir') ? 'diner' : 'dejeuner',
                  imageUrl: f.imageUrl?.stringValue || '',
                  isAvailable: f.isAvailable?.booleanValue !== false,
                  canteenId: f.canteenId?.stringValue || 'all',
                  tags: f.tags?.arrayValue?.values?.map(v => v.stringValue).filter(Boolean) || ['Distribution Officielle', 'Resto U'],
                  rating: f.rating?.doubleValue || 5.0,
                  ratingCount: f.ratingCount?.integerValue ? parseInt(f.ratingCount.integerValue, 10) : 1
                });
              }
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache, no-store' });
          res.end(JSON.stringify({ dishes }));
          return;
        }
      } catch (err) {
        console.error('Server get dishes error:', err);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ dishes: [] }));
      return;
    }

    if (req.method === 'POST') {
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Authentification Firebase Admin requise.' }));
        return;
      }
      let bodyData = '';
      req.on('data', chunk => { bodyData += chunk; });
      req.on('end', async () => {
        try {
          const dish = JSON.parse(bodyData || '{}');
          if (!dish || !dish.id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing dish id' }));
            return;
          }
          const rawMeal = ((dish.mealType || '')).toString().toLowerCase();
          const cleanMeal = (rawMeal === 'diner' || rawMeal === 'soir') ? 'diner' : 'dejeuner';
          const rawCat = ((dish.category || '')).toString();
          const cleanCat = (rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson') ? rawCat : 'plat_principal';

          const docId = dish.id.trim();
          const patchUrl = `${FIRESTORE_BASE}/crou_dishes/${encodeURIComponent(docId)}?key=${FIRESTORE_API_KEY}`;
          const fsRes = await fetch(patchUrl, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': authHeader
            },
            body: JSON.stringify({
              fields: {
                id: { stringValue: docId },
                name: { stringValue: dish.name || 'Plat CROU' },
                description: { stringValue: dish.description || '' },
                category: { stringValue: cleanCat },
                price: { integerValue: String(dish.price || 200) },
                regularPrice: { integerValue: String(dish.regularPrice || 500) },
                mealType: { stringValue: cleanMeal },
                imageUrl: { stringValue: dish.imageUrl || '' },
                isAvailable: { booleanValue: dish.isAvailable !== false },
                canteenId: { stringValue: dish.canteenId || 'all' },
                tags: { arrayValue: { values: (dish.tags || ['Distribution Officielle', 'Resto U']).map(t => ({ stringValue: t })) } },
                rating: { doubleValue: dish.rating || 5.0 },
                ratingCount: { integerValue: String(dish.ratingCount || 1) },
                updatedAt: { stringValue: new Date().toISOString() }
              }
            })
          });

          res.writeHead(fsRes.ok ? 200 : fsRes.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: fsRes.ok }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }

    if (req.method === 'DELETE') {
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Authentification Firebase Admin requise.' }));
        return;
      }
      const dishId = safeUrl.replace('/api/dishes/', '').trim();
      let deletedOk = false;
      if (dishId) {
        try {
          const fsRes = await fetch(`${FIRESTORE_BASE}/crou_dishes/${encodeURIComponent(dishId)}?key=${FIRESTORE_API_KEY}`, {
            method: 'DELETE',
            headers: { 'Authorization': authHeader }
          });
          deletedOk = fsRes.ok;
        } catch (e) {}
      }
      res.writeHead(deletedOk ? 200 : 403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: deletedOk }));
      return;
    }
  }

  // Prevent directory traversal
  if (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (!err && stats.isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable'
      });
      fs.createReadStream(filePath).pipe(res);
    } else {
      // SPA Fallback: serve dist/index.html
      const indexPath = path.join(DIST_DIR, 'index.html');
      fs.readFile(indexPath, (indexErr, content) => {
        if (indexErr) {
          res.writeHead(500);
          res.end('dist/index.html not found. Please run npm run build first.');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
        res.end(content);
      });
    }
  });
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Production server running on http://0.0.0.0:${PORT}`);
});
