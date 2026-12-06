// Native Web Push RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) for Cloudflare Workers
// Zero external dependencies — uses Web Crypto API (crypto.subtle) directly.

export interface WebPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface VapidConfig {
  publicKey: string;
  privateKeyJwk: string;
  subject: string;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str: string): Uint8Array {
  const cleaned = str.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return new Uint8Array(sig);
}

async function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(salt, ikm);
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  // For length <= 32 bytes (SHA-256 digest size), single block T(1) = HMAC(PRK, info || 0x01)
  const block = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return block.slice(0, length);
}

// Convert DER-encoded ECDSA signature to raw 64-byte IEEE P1363 (r || s) if needed
function ensureRawP256Signature(sig: Uint8Array): Uint8Array {
  if (sig.length === 64) return sig;
  // ASN.1 DER sequence: 0x30 <len> 0x02 <rLen> <r> 0x02 <sLen> <s>
  if (sig[0] === 0x30) {
    let offset = 2;
    if (sig[1] & 0x80) offset += sig[1] & 0x7f;
    if (sig[offset] !== 0x02) return sig;
    const rLen = sig[offset + 1];
    const rBytes = sig.slice(offset + 2, offset + 2 + rLen);
    offset += 2 + rLen;
    if (sig[offset] !== 0x02) return sig;
    const sLen = sig[offset + 1];
    const sBytes = sig.slice(offset + 2, offset + 2 + sLen);

    const out = new Uint8Array(64);
    const rTrim = rBytes.length > 32 ? rBytes.slice(rBytes.length - 32) : rBytes;
    const sTrim = sBytes.length > 32 ? sBytes.slice(sBytes.length - 32) : sBytes;
    out.set(rTrim, 32 - rTrim.length);
    out.set(sTrim, 64 - sTrim.length);
    return out;
  }
  return sig;
}

export async function createVapidAuthHeader(
  endpoint: string,
  vapid: VapidConfig
): Promise<string> {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const headerB64 = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claimsB64 = base64UrlEncode(
    JSON.stringify({
      aud: audience,
      exp,
      sub: vapid.subject || 'mailto:crouk_admin@upgc.ci',
    })
  );
  const signingInput = `${headerB64}.${claimsB64}`;

  const jwk = JSON.parse(vapid.privateKeyJwk);
  const signingKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const rawSig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    new TextEncoder().encode(signingInput)
  );
  const p1363Sig = ensureRawP256Signature(new Uint8Array(rawSig));
  const jwt = `${signingInput}.${base64UrlEncode(p1363Sig)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

export async function encryptWebPushPayload(
  subscription: WebPushSubscription,
  payloadJson: string
): Promise<Uint8Array> {
  const uaPublicBytes = base64UrlDecode(subscription.keys.p256dh);
  const authSecret = base64UrlDecode(subscription.keys.auth);

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Clé publique p256dh invalide.');
  }
  if (authSecret.length !== 16) {
    throw new Error('Clé auth Web Push invalide.');
  }

  // 1. Ephemeral P-256 ECDH keypair for this message
  const asKeyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;

  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', asKeyPair.publicKey)
  );

  // 2. Import subscriber's p256dh public key and derive shared secret
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      asKeyPair.privateKey,
      256
    )
  );

  // 3. RFC 8291 Section 3.3: Key derivation with auth_secret
  const prkKey = await hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = concatBytes(
    new TextEncoder().encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes
  );
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  // 4. RFC 8188: Content Encryption Key (CEK) and Nonce
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const prk = await hkdfExtract(salt, ikm);

  const cek = await hkdfExpand(
    prk,
    new TextEncoder().encode('Content-Encoding: aes128gcm\0'),
    16
  );
  const nonce = await hkdfExpand(
    prk,
    new TextEncoder().encode('Content-Encoding: nonce\0'),
    12
  );

  // 5. Encrypt plaintext || 0x02 (RFC 8188 final record delimiter)
  const plaintextBytes = new TextEncoder().encode(payloadJson);
  const paddedPlaintext = concatBytes(plaintextBytes, new Uint8Array([0x02]));

  const aesKey = await crypto.subtle.importKey(
    'raw',
    cek,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      aesKey,
      paddedPlaintext
    )
  );

  // 6. RFC 8188 Header: salt (16B) || rs (4B BE = 4096) || idlen (1B = 65) || as_public (65B)
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const header = concatBytes(
    salt,
    rsBytes,
    new Uint8Array([asPublicBytes.length]),
    asPublicBytes
  );

  return concatBytes(header, ciphertext);
}

export async function sendWebPushNotification(
  subscription: WebPushSubscription,
  payload: Record<string, any>,
  vapid: VapidConfig
): Promise<{ ok: boolean; status: number; stale?: boolean; error?: string }> {
  try {
    const bodyBytes = await encryptWebPushPayload(subscription, JSON.stringify(payload));
    const authHeader = await createVapidAuthHeader(subscription.endpoint, vapid);

    const res = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'high',
      },
      body: bodyBytes,
    });

    if (res.ok || res.status === 201 || res.status === 202) {
      return { ok: true, status: res.status };
    }

    const errText = await res.text().catch(() => '');
    const stale = res.status === 404 || res.status === 410 || res.status === 403;
    return {
      ok: false,
      status: res.status,
      stale,
      error: `Push HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      error: err?.message || 'Erreur chiffrement/envoi Web Push',
    };
  }
}
