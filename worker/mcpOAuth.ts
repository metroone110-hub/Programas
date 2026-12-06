import { rateLimit } from './rateLimit.ts';
import { getHmacSecret, signAdminToken } from './ticketTransfer.ts';
import { vaultGetDoc, vaultPutDoc, vaultDeleteDoc } from './crouStore.ts';
import { verifySecretEntry } from './passwordCrypto';

const ISSUER = 'https://programas-upgc.metroone110.workers.dev';
const RESOURCE_URL = `${ISSUER}/api/mcp`;

const ALLOWED_OAUTH_ORIGINS = new Set([
  'https://programas-upgc.metroone110.workers.dev',
  'https://claude.ai',
  'https://app.claude.ai',
  'https://claude.com',
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://platform.openai.com',
  'https://inspector.modelcontextprotocol.io',
  'http://localhost:6274',
  'http://localhost:3000',
  'http://127.0.0.1:6274',
]);

function getOAuthCorsHeaders(request?: Request): Record<string, string> {
  const origin = String(request?.headers.get('Origin') || '').trim();
  const isAllowed =
    ALLOWED_OAUTH_ORIGINS.has(origin) ||
    /^https:\/\/[a-z0-9-]+\.claude\.ai$/i.test(origin) ||
    /^https:\/\/[a-z0-9-]+\.claude\.com$/i.test(origin);
  return {
    'Access-Control-Allow-Origin': isAllowed ? origin : ISSUER,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Origin, Authorization',
    'Cache-Control': 'no-store, no-cache',
  };
}

function oauthJson(body: unknown, status = 200, request?: Request, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getOAuthCorsHeaders(request),
      ...(extra || {}),
    },
  });
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecodeToBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return base64UrlEncode(new Uint8Array(digest));
}

function generateRandomToken(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

function escapeHtml(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAllowedRedirectUri(rawUri: string): boolean {
  const raw = String(rawUri || '').trim();
  if (!raw || raw.length > 512) return false;
  if (raw.startsWith('claude://') || raw.startsWith('cursor://') || raw.startsWith('vscode://')) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'http:') {
    return host === 'localhost' || host === '127.0.0.1';
  }
  if (parsed.protocol !== 'https:') return false;
  if (
    host === 'claude.ai' ||
    host.endsWith('.claude.ai') ||
    host === 'claude.com' ||
    host.endsWith('.claude.com') ||
    host.endsWith('.anthropic.com') ||
    host === 'chatgpt.com' ||
    host === 'chat.openai.com' ||
    host === 'platform.openai.com' ||
    host === 'inspector.modelcontextprotocol.io' ||
    host === 'cursor.sh' ||
    host.endsWith('.cursor.sh') ||
    host === 'programas-upgc.metroone110.workers.dev'
  ) {
    return true;
  }
  return false;
}

async function signOAuthPayload(env: any, payloadObj: Record<string, unknown>): Promise<string> {
  const secret = await getHmacSecret(env);
  const payload = base64UrlEncode(JSON.stringify(payloadObj));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function verifyOAuthPayload(env: any, token: string): Promise<Record<string, any> | null> {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  try {
    const secret = await getHmacSecret(env);
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlDecodeToBytes(sigB64),
      new TextEncoder().encode(payloadB64)
    );
    if (!ok) return null;
    const decoded = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64)));
    if (!decoded || typeof decoded !== 'object') return null;
    if (!decoded.exp || Date.now() > Number(decoded.exp)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export async function verifyMcpOAuthAccessToken(
  env: any,
  token: string
): Promise<{ ok: true; username: string; clientId: string; scope: string } | null> {
  const decoded = await verifyOAuthPayload(env, token);
  if (!decoded) return null;
  if (decoded.typ !== 'mcp_oauth_admin' || decoded.role !== 'admin') return null;
  const aud = String(decoded.aud || '');
  if (
    aud &&
    aud !== RESOURCE_URL &&
    aud !== `${ISSUER}/mcp` &&
    aud !== ISSUER
  ) {
    return null;
  }
  return {
    ok: true,
    username: String(decoded.sub || 'crouk_admin'),
    clientId: String(decoded.clientId || ''),
    scope: String(decoded.scope || 'mcp:read mcp:admin'),
  };
}

function renderAuthorizePageHtml(params: {
  clientName: string;
  oauthTx: string;
  scope: string;
  errorMessage?: string;
}): Response {
  const safeClient = escapeHtml(params.clientName || 'Client MCP');
  const safeTx = escapeHtml(params.oauthTx);
  const safeScope = escapeHtml(params.scope || 'mcp:read mcp:admin');
  const safeErr = params.errorMessage ? escapeHtml(params.errorMessage) : '';

  const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Connexion Admin CROU · Programas MCP</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      background: #09090b;
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #141417;
      border: 1px solid #27272a;
      border-radius: 20px;
      padding: 26px 22px;
      box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    }
    .badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #fb923c;
      background: rgba(234,88,12,0.14);
      border: 1px solid rgba(234,88,12,0.3);
      padding: 5px 10px;
      border-radius: 8px;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 21px;
      font-weight: 800;
      line-height: 1.25;
    }
    p.sub {
      margin: 0 0 18px;
      font-size: 14px;
      color: #a1a1aa;
      line-height: 1.5;
    }
    .perms {
      background: #1c1c21;
      border: 1px solid #27272a;
      border-radius: 12px;
      padding: 12px 14px;
      margin-bottom: 18px;
      font-size: 13px;
      color: #d4d4d8;
    }
    .perms strong { display: block; color: #fff; margin-bottom: 6px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
    .perms ul { margin: 0; padding-left: 18px; line-height: 1.55; }
    .err {
      background: rgba(239,68,68,0.14);
      border: 1px solid rgba(239,68,68,0.4);
      color: #fca5a5;
      font-size: 13px;
      font-weight: 600;
      padding: 10px 12px;
      border-radius: 10px;
      margin-bottom: 16px;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: #a1a1aa;
      margin-bottom: 6px;
    }
    input[type="text"], input[type="password"] {
      width: 100%;
      padding: 12px 14px;
      font-size: 16px;
      color: #fff;
      background: #09090b;
      border: 1px solid #3f3f46;
      border-radius: 12px;
      margin-bottom: 14px;
      outline: none;
    }
    input:focus { border-color: #ea580c; }
    .actions { display: flex; flex-direction: column; gap: 10px; margin-top: 6px; }
    button {
      width: 100%;
      padding: 13px 16px;
      border-radius: 12px;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      border: 0;
    }
    button.primary { background: #ea580c; color: #fff; }
    button.secondary { background: #27272a; color: #d4d4d8; }
    .foot {
      margin-top: 14px;
      font-size: 11px;
      color: #71717a;
      text-align: center;
      line-height: 1.45;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">Programas · Direction CROU UPGC</div>
    <h1>Autoriser ${safeClient}</h1>
    <p class="sub">Connectez-vous avec votre compte Administrateur CROU pour donner l’accès de gestion à <strong>${safeClient}</strong>.</p>
    <div class="perms">
      <strong>Droits accordés (${safeScope})</strong>
      <ul>
        <li>Menu du jour : ajouter, modifier, activer/épuiser ou supprimer un plat</li>
        <li>Cantines & Radar : ouvrir/fermer les restaurants et suivre l’affluence</li>
        <li>Comptabilité & Sécurité : registre des ventes, archives et alertes fraude</li>
        <li>Étudiants & Push : recherche par matricule, attribution de tickets, déblocage et annonces</li>
      </ul>
    </div>
    ${safeErr ? `<div class="err" role="alert">${safeErr}</div>` : ''}
    <form method="POST" action="/oauth/authorize" autocomplete="on">
      <input type="hidden" name="oauth_tx" value="${safeTx}" />
      <label for="username">Identifiant Administrateur</label>
      <input id="username" name="username" type="text" required autocomplete="username" placeholder="crouk_admin" autocapitalize="none" spellcheck="false" />
      <label for="password">Mot de passe Administrateur</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="••••••••" />
      ${safeErr ? `<div class="err" role="alert">${safeErr}</div>` : ''}
      <div class="actions">
        <button class="primary" type="submit" name="decision" value="allow">Se connecter et autoriser l’Admin MCP</button>
        <button class="secondary" type="submit" name="decision" value="deny" formnovalidate>Refuser et annuler</button>
      </div>
    </form>
    <div class="foot">Connexion chiffrée OAuth 2.1 + PKCE · Réservée au personnel autorisé du CROU Korhogo.</div>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: safeErr ? 401 : 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

async function handleOAuthRegister(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return oauthJson({ error: 'invalid_client_metadata', error_description: 'JSON invalide.' }, 400, request);
  }

  const rawUris: unknown[] = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
  const redirectUris = rawUris
    .map((u) => String(u || '').trim())
    .filter((u) => isAllowedRedirectUri(u));

  if (redirectUris.length === 0 || redirectUris.length !== rawUris.length) {
    return oauthJson(
      {
        error: 'invalid_redirect_uri',
        error_description: 'Une ou plusieurs redirect_uris ne sont pas autorisées.',
      },
      400,
      request
    );
  }

  const clientName = String(body?.client_name || 'Claude MCP').trim().slice(0, 100) || 'Claude MCP';
  const authMethodRaw = String(body?.token_endpoint_auth_method || 'none').trim();
  const authMethod =
    authMethodRaw === 'client_secret_post' || authMethodRaw === 'client_secret_basic'
      ? authMethodRaw
      : 'none';

  const clientId = `mcp_cli_${generateRandomToken(16)}`;
  const clientSecret = authMethod === 'none' ? '' : `mcp_sec_${generateRandomToken(24)}`;
  const clientSecretHash = clientSecret ? await sha256Base64Url(clientSecret) : '';
  const issuedAt = Math.floor(Date.now() / 1000);

  await vaultPutDoc(env, 'mcp_oauth_clients', clientId, {
    clientId,
    clientName,
    redirectUris,
    tokenEndpointAuthMethod: authMethod,
    clientSecretHash,
    scope: 'mcp:read mcp:admin',
    createdAt: new Date().toISOString(),
  });

  const resp: Record<string, any> = {
    client_id: clientId,
    client_id_issued_at: issuedAt,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: authMethod,
    scope: 'mcp:read mcp:admin',
  };
  if (clientSecret) {
    resp.client_secret = clientSecret;
    resp.client_secret_expires_at = 0;
  }
  return oauthJson(resp, 201, request);
}

async function handleOAuthAuthorizeGet(request: Request, env: any): Promise<Response> {
  const url = new URL(request.url);
  const clientId = String(url.searchParams.get('client_id') || '').trim();
  const redirectUri = String(url.searchParams.get('redirect_uri') || '').trim();
  const responseType = String(url.searchParams.get('response_type') || '').trim();
  const state = String(url.searchParams.get('state') || '').slice(0, 512);
  const scope = String(url.searchParams.get('scope') || 'mcp:read mcp:admin').trim().slice(0, 200);
  const codeChallenge = String(url.searchParams.get('code_challenge') || '').trim();
  const codeChallengeMethod = String(url.searchParams.get('code_challenge_method') || '').trim();
  const resource = String(url.searchParams.get('resource') || RESOURCE_URL).trim().slice(0, 256);

  if (!clientId || !redirectUri || responseType !== 'code') {
    return oauthJson({ error: 'invalid_request', error_description: 'Paramètres OAuth manquants ou invalides.' }, 400, request);
  }

  const clientDoc = await vaultGetDoc(env, '', 'mcp_oauth_clients', clientId);
  if (!clientDoc?.data) {
    return oauthJson({ error: 'invalid_client', error_description: 'Client OAuth inconnu. Supprimez et recréez le connecteur.' }, 400, request);
  }

  const registeredUris: string[] = Array.isArray(clientDoc.data.redirectUris) ? clientDoc.data.redirectUris : [];
  if (!registeredUris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
    return oauthJson({ error: 'invalid_request', error_description: 'redirect_uri non enregistrée.' }, 400, request);
  }

  if (!codeChallenge || codeChallenge.length < 43 || codeChallengeMethod !== 'S256') {
    return oauthJson({ error: 'invalid_request', error_description: 'PKCE S256 obligatoire.' }, 400, request);
  }

  const oauthTx = await signOAuthPayload(env, {
    typ: 'mcp_oauth_tx',
    clientId,
    clientName: String(clientDoc.data.clientName || 'Claude'),
    redirectUri,
    state,
    scope: scope || 'mcp:read mcp:admin',
    codeChallenge,
    resource: resource || RESOURCE_URL,
    nonce: generateRandomToken(12),
    exp: Date.now() + 10 * 60_000,
  });

  return renderAuthorizePageHtml({
    clientName: String(clientDoc.data.clientName || 'Claude'),
    oauthTx,
    scope: scope || 'mcp:read mcp:admin',
  });
}

async function handleOAuthAuthorizePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  const origin = String(request.headers.get('Origin') || '').trim();
  if (origin && origin !== ISSUER) {
    return oauthJson({ error: 'access_denied', error_description: 'Origine non autorisée.' }, 403, request);
  }

  let form: URLSearchParams;
  try {
    const raw = await request.text();
    form = new URLSearchParams(raw);
  } catch {
    return oauthJson({ error: 'invalid_request', error_description: 'Formulaire invalide.' }, 400, request);
  }

  const oauthTxRaw = String(form.get('oauth_tx') || '').trim();
  const tx = await verifyOAuthPayload(env, oauthTxRaw);
  if (!tx || tx.typ !== 'mcp_oauth_tx') {
    return oauthJson(
      { error: 'invalid_request', error_description: 'Session d’autorisation expirée. Relancez la connexion depuis Claude.' },
      400,
      request
    );
  }

  const redirectUri = String(tx.redirectUri || '');
  const state = String(tx.state || '');
  const decision = String(form.get('decision') || 'allow').trim();

  if (decision === 'deny') {
    const cb = new URL(redirectUri);
    cb.searchParams.set('error', 'access_denied');
    cb.searchParams.set('error_description', 'Autorisation refusée par l’administrateur.');
    if (state) cb.searchParams.set('state', state);
    return new Response(null, {
      status: 303,
      headers: { Location: cb.toString(), 'Cache-Control': 'no-store' },
    });
  }

  const cleanUser = String(form.get('username') || '').trim().toLowerCase();
  const cleanPass = String(form.get('password') || '').trim();

  const allowedUsers = String(env?.ADMIN_USERS || 'crouk_admin,admin')
    .split(',')
    .map((u: string) => u.trim().toLowerCase())
    .filter(Boolean);
  const configuredSecrets = String(env?.ADMIN_PASSWORDS || env?.ADMIN_PASSWORD_HASH || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);

  if (configuredSecrets.length === 0) {
    return renderAuthorizePageHtml({
      clientName: String(tx.clientName || 'Claude'),
      oauthTx: oauthTxRaw,
      scope: String(tx.scope || 'mcp:read mcp:admin'),
      errorMessage: 'Authentification administrateur indisponible côté serveur.',
    });
  }

  const isUserValid = allowedUsers.includes(cleanUser);
  let isPassValid = false;
  for (const entry of configuredSecrets) {
    if (await verifySecretEntry(cleanPass, entry)) {
      isPassValid = true;
      break;
    }
  }

  if (!isUserValid || !isPassValid) {
    return renderAuthorizePageHtml({
      clientName: String(tx.clientName || 'Claude'),
      oauthTx: oauthTxRaw,
      scope: String(tx.scope || 'mcp:read mcp:admin'),
      errorMessage: 'Identifiant ou mot de passe administrateur incorrect.',
    });
  }

  const code = generateRandomToken(32);
  const codeHash = await sha256Base64Url(code);
  await vaultPutDoc(env, 'mcp_oauth_codes', codeHash, {
    clientId: String(tx.clientId),
    redirectUri,
    codeChallenge: String(tx.codeChallenge),
    resource: String(tx.resource || RESOURCE_URL),
    scope: 'mcp:read mcp:admin',
    username: cleanUser,
    used: false,
    expiresAtMs: Date.now() + 5 * 60_000,
    createdAt: new Date().toISOString(),
  });

  const cb = new URL(redirectUri);
  cb.searchParams.set('code', code);
  if (state) cb.searchParams.set('state', state);
  return new Response(null, {
    status: 303,
    headers: { Location: cb.toString(), 'Cache-Control': 'no-store' },
  });
}

async function parseTokenRequestBody(request: Request): Promise<Record<string, string>> {
  const ct = String(request.headers.get('Content-Type') || '').toLowerCase();
  const raw = await request.text();
  if (ct.includes('application/json')) {
    const parsed: any = JSON.parse(raw || '{}');
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      out[k] = String(v ?? '');
    }
    return out;
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  params.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

function extractClientAuth(request: Request, body: Record<string, string>): { clientId: string; clientSecret: string } {
  const auth = String(request.headers.get('Authorization') || '').trim();
  if (auth.startsWith('Basic ')) {
    try {
      const decoded = atob(auth.slice(6).trim());
      const idx = decoded.indexOf(':');
      if (idx > 0) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, idx)),
          clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
        };
      }
    } catch {}
  }
  return {
    clientId: String(body.client_id || '').trim(),
    clientSecret: String(body.client_secret || '').trim(),
  };
}

async function handleOAuthTokenPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  let body: Record<string, string>;
  try {
    body = await parseTokenRequestBody(request);
  } catch {
    return oauthJson({ error: 'invalid_request', error_description: 'Corps de requête invalide.' }, 400, request);
  }

  const grantType = String(body.grant_type || '').trim();
  const { clientId, clientSecret } = extractClientAuth(request, body);

  if (grantType === 'authorization_code') {
    const code = String(body.code || '').trim();
    const redirectUri = String(body.redirect_uri || '').trim();
    const codeVerifier = String(body.code_verifier || '').trim();

    if (!code || !redirectUri || !codeVerifier || !clientId) {
      return oauthJson({ error: 'invalid_request', error_description: 'Paramètres token incomplets.' }, 400, request);
    }

    const codeHash = await sha256Base64Url(code);
    const codeDoc = await vaultGetDoc(env, '', 'mcp_oauth_codes', codeHash);
    if (!codeDoc?.data) {
      return oauthJson({ error: 'invalid_grant', error_description: 'Code d’autorisation invalide ou expiré.' }, 400, request);
    }

    const d = codeDoc.data;
    if (d.used === true || Date.now() > Number(d.expiresAtMs || 0)) {
      await vaultDeleteDoc(env, 'mcp_oauth_codes', codeHash).catch(() => {});
      return oauthJson({ error: 'invalid_grant', error_description: 'Code déjà utilisé ou expiré.' }, 400, request);
    }

    if (String(d.clientId) !== clientId || String(d.redirectUri) !== redirectUri) {
      return oauthJson({ error: 'invalid_grant', error_description: 'client_id ou redirect_uri incohérent.' }, 400, request);
    }

    const clientDoc = await vaultGetDoc(env, '', 'mcp_oauth_clients', clientId);
    if (clientDoc?.data?.clientSecretHash) {
      const providedHash = await sha256Base64Url(clientSecret);
      if (!clientSecret || !constantTimeEqual(providedHash, String(clientDoc.data.clientSecretHash))) {
        return oauthJson({ error: 'invalid_client', error_description: 'client_secret invalide.' }, 401, request);
      }
    }

    const computedChallenge = await sha256Base64Url(codeVerifier);
    if (!constantTimeEqual(computedChallenge, String(d.codeChallenge || ''))) {
      return oauthJson({ error: 'invalid_grant', error_description: 'Échec vérification PKCE.' }, 400, request);
    }

    // Consume authorization code immediately (single-use)
    await vaultPutDoc(env, 'mcp_oauth_codes', codeHash, { ...d, used: true, usedAt: new Date().toISOString() });

    const ttlSec = 24 * 60 * 60;
    const username = String(d.username || 'crouk_admin');
    const resource = String(body.resource || d.resource || RESOURCE_URL);
    const accessToken = await signOAuthPayload(env, {
      typ: 'mcp_oauth_admin',
      role: 'admin',
      sub: username,
      clientId,
      scope: 'mcp:read mcp:admin',
      aud: resource,
      jti: generateRandomToken(12),
      exp: Date.now() + ttlSec * 1000,
    });

    const refreshToken = `mcp_ref_${generateRandomToken(32)}`;
    const refreshHash = await sha256Base64Url(refreshToken);
    await vaultPutDoc(env, 'mcp_oauth_refresh', refreshHash, {
      clientId,
      username,
      scope: 'mcp:read mcp:admin',
      resource,
      revoked: false,
      expiresAtMs: Date.now() + 30 * 24 * 60 * 60_000,
      createdAt: new Date().toISOString(),
    });

    return oauthJson(
      {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ttlSec,
        refresh_token: refreshToken,
        scope: 'mcp:read mcp:admin',
      },
      200,
      request
    );
  }

  if (grantType === 'refresh_token') {
    const refreshToken = String(body.refresh_token || '').trim();
    if (!refreshToken) {
      return oauthJson({ error: 'invalid_request', error_description: 'refresh_token manquant.' }, 400, request);
    }
    const refreshHash = await sha256Base64Url(refreshToken);
    const refDoc = await vaultGetDoc(env, '', 'mcp_oauth_refresh', refreshHash);
    if (!refDoc?.data || refDoc.data.revoked === true || Date.now() > Number(refDoc.data.expiresAtMs || 0)) {
      return oauthJson({ error: 'invalid_grant', error_description: 'Refresh token invalide ou expiré.' }, 400, request);
    }
    if (clientId && String(refDoc.data.clientId) !== clientId) {
      return oauthJson({ error: 'invalid_grant', error_description: 'client_id incohérent.' }, 400, request);
    }

    const activeClientId = String(refDoc.data.clientId || clientId);
    const clientDoc = await vaultGetDoc(env, '', 'mcp_oauth_clients', activeClientId);
    if (clientDoc?.data?.clientSecretHash) {
      const providedHash = await sha256Base64Url(clientSecret);
      if (!clientSecret || !constantTimeEqual(providedHash, String(clientDoc.data.clientSecretHash))) {
        return oauthJson({ error: 'invalid_client', error_description: 'client_secret invalide.' }, 401, request);
      }
    }

    // Rotate refresh token
    await vaultDeleteDoc(env, 'mcp_oauth_refresh', refreshHash).catch(() => {});
    const newRefresh = `mcp_ref_${generateRandomToken(32)}`;
    const newRefreshHash = await sha256Base64Url(newRefresh);
    const username = String(refDoc.data.username || 'crouk_admin');
    const resource = String(body.resource || refDoc.data.resource || RESOURCE_URL);

    await vaultPutDoc(env, 'mcp_oauth_refresh', newRefreshHash, {
      clientId: activeClientId,
      username,
      scope: 'mcp:read mcp:admin',
      resource,
      revoked: false,
      expiresAtMs: Date.now() + 30 * 24 * 60 * 60_000,
      createdAt: new Date().toISOString(),
    });

    const ttlSec = 24 * 60 * 60;
    const accessToken = await signOAuthPayload(env, {
      typ: 'mcp_oauth_admin',
      role: 'admin',
      sub: username,
      clientId: activeClientId,
      scope: 'mcp:read mcp:admin',
      aud: resource,
      jti: generateRandomToken(12),
      exp: Date.now() + ttlSec * 1000,
    });

    return oauthJson(
      {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ttlSec,
        refresh_token: newRefresh,
        scope: 'mcp:read mcp:admin',
      },
      200,
      request
    );
  }

  return oauthJson({ error: 'unsupported_grant_type', error_description: 'Type de grant non supporté.' }, 400, request);
}

async function handleOAuthRevokePost(request: Request, env: any): Promise<Response> {
  try {
    const body = await parseTokenRequestBody(request);
    const tok = String(body.token || '').trim();
    if (tok) {
      const hash = await sha256Base64Url(tok);
      await vaultDeleteDoc(env, 'mcp_oauth_refresh', hash).catch(() => {});
    }
  } catch {}
  return oauthJson({ ok: true }, 200, request);
}

export async function issueInternalAdminTokenForMcp(env: any, username: string): Promise<string> {
  return signAdminToken(env, username || 'crouk_admin');
}

export async function handleMcpOAuthRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const cors = getOAuthCorsHeaders(request);

  if (
    path === '/.well-known/oauth-protected-resource' ||
    path === '/.well-known/oauth-protected-resource/api/mcp' ||
    path === '/.well-known/oauth-protected-resource/mcp'
  ) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const resTarget = path.endsWith('/mcp') && !path.endsWith('/api/mcp') ? `${ISSUER}/mcp` : RESOURCE_URL;
    return oauthJson(
      {
        resource: resTarget,
        authorization_servers: [ISSUER],
        bearer_methods_supported: ['header'],
        scopes_supported: ['mcp:read', 'mcp:admin'],
        resource_name: 'Programas CROU Korhogo — Administration MCP',
      },
      200,
      request
    );
  }

  if (
    path === '/.well-known/oauth-authorization-server' ||
    path === '/.well-known/oauth-authorization-server/api/mcp' ||
    path === '/.well-known/oauth-authorization-server/mcp' ||
    path === '/.well-known/openid-configuration'
  ) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    return oauthJson(
      {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/oauth/authorize`,
        token_endpoint: `${ISSUER}/oauth/token`,
        registration_endpoint: `${ISSUER}/oauth/register`,
        revocation_endpoint: `${ISSUER}/oauth/revoke`,
        scopes_supported: ['mcp:read', 'mcp:admin'],
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        service_documentation: `${ISSUER}/privacy`,
      },
      200,
      request
    );
  }

  if (path === '/oauth/register' || path === '/register') {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method === 'POST') return handleOAuthRegister(request, env);
    return oauthJson({ error: 'method_not_allowed' }, 405, request);
  }

  if (path === '/oauth/authorize') {
    if (request.method === 'GET') return handleOAuthAuthorizeGet(request, env);
    if (request.method === 'POST') return handleOAuthAuthorizePost(request, env);
    return oauthJson({ error: 'method_not_allowed' }, 405, request);
  }

  if (path === '/oauth/token') {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method === 'POST') return handleOAuthTokenPost(request, env);
    return oauthJson({ error: 'method_not_allowed' }, 405, request);
  }

  if (path === '/oauth/revoke') {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method === 'POST') return handleOAuthRevokePost(request, env);
    return oauthJson({ error: 'method_not_allowed' }, 405, request);
  }

  return null;
}
