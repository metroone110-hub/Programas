// Google Wallet (RS256 JWT) & Apple Wallet Pass metadata builder for Programas CROU Korhogo

function b64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlEncodeJson(obj: unknown): string {
  return b64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function parseServiceAccount(env: any): { clientEmail: string; privateKey: string } | null {
  const candidates = [env?.GOOGLE_WALLET_SA_JSON, env?.FIREBASE_SERVICE_ACCOUNT_JSON];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const sa = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const clientEmail = String(sa?.client_email || '').trim();
      const privateKey = String(sa?.private_key || '').replace(/\\n/g, '\n').trim();
      if (clientEmail && privateKey.includes('BEGIN PRIVATE KEY')) {
        return { clientEmail, privateKey };
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function getWalletPassCapabilities(env: any): {
  googleWalletConfigured: boolean;
  appleWalletConfigured: boolean;
  googleIssuerId: string;
} {
  const googleIssuerId = String(env?.GOOGLE_WALLET_ISSUER_ID || '').trim();
  const sa = parseServiceAccount(env);
  const googleWalletConfigured = Boolean(googleIssuerId && /^\d+$/.test(googleIssuerId) && sa);

  const applePassTypeId = String(env?.APPLE_PASS_TYPE_ID || '').trim();
  const appleTeamId = String(env?.APPLE_TEAM_ID || '').trim();
  const appleCert = String(env?.APPLE_PASS_CERT_PEM || '').trim();
  const appleKey = String(env?.APPLE_PASS_KEY_PEM || '').trim();
  const appleWalletConfigured = Boolean(applePassTypeId && appleTeamId && appleCert && appleKey);

  return {
    googleWalletConfigured,
    appleWalletConfigured,
    googleIssuerId,
  };
}

export async function createGoogleWalletSaveUrl(
  env: any,
  params: {
    ticketNumber: string;
    dishName: string;
    canteenName: string;
    mealType: string;
    date: string;
    studentName: string;
    studentMatricule: string;
    qrCodeData: string;
  }
): Promise<string | null> {
  const caps = getWalletPassCapabilities(env);
  if (!caps.googleWalletConfigured) return null;

  const sa = parseServiceAccount(env);
  if (!sa) return null;

  const issuerId = caps.googleIssuerId;
  const safeSerial = params.ticketNumber.replace(/[^A-Za-z0-9._-]/g, '_');
  const classId = `${issuerId}.programas_crouk_meal_pass_v1`;
  const objectId = `${issuerId}.${safeSerial}`;

  const mealSlotLabel =
    params.mealType === 'diner' ? 'Dîner (18h30 – 21h00)' : 'Déjeuner (11h30 – 14h30)';

  const nowSec = Math.floor(Date.now() / 1000);
  const claims = {
    iss: sa.clientEmail,
    aud: 'google',
    typ: 'savetowallet',
    iat: nowSec,
    origins: [
      'https://programas-upgc.metroone110.workers.dev',
      'https://programas.metroone110.workers.dev',
    ],
    payload: {
      genericClasses: [
        {
          id: classId,
        },
      ],
      genericObjects: [
        {
          id: objectId,
          classId,
          state: 'ACTIVE',
          hexBackgroundColor: '#ea580c',
          logo: {
            sourceUri: {
              uri: 'https://programas-upgc.metroone110.workers.dev/pwa-192x192.png?v=3',
            },
            contentDescription: {
              defaultValue: { language: 'fr', value: 'Programas Upgc' },
            },
          },
          cardTitle: {
            defaultValue: { language: 'fr', value: 'CROU Korhogo · Pass Restau U' },
          },
          subheader: {
            defaultValue: { language: 'fr', value: mealSlotLabel },
          },
          header: {
            defaultValue: { language: 'fr', value: params.dishName || 'Ticket Repas UPGC' },
          },
          textModulesData: [
            {
              id: 'student',
              header: 'ÉTUDIANT',
              body: `${params.studentName} (${params.studentMatricule})`,
            },
            {
              id: 'canteen',
              header: 'RESTAURANT',
              body: params.canteenName || 'Restaurant Universitaire UPGC',
            },
            {
              id: 'price',
              header: 'TARIF',
              body: '200 FCFA · Subventionné CROU',
            },
            {
              id: 'date',
              header: 'DATE',
              body: params.date || new Date().toLocaleDateString('fr-FR'),
            },
          ],
          barcode: {
            type: 'QR_CODE',
            value: params.qrCodeData,
            alternateText: params.ticketNumber,
          },
        },
      ],
    },
  };

  try {
    const headerB64 = b64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
    const payloadB64 = b64UrlEncodeJson(claims);
    const signingInput = `${headerB64}.${payloadB64}`;

    const key = await crypto.subtle.importKey(
      'pkcs8',
      pemToArrayBuffer(sa.privateKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key,
      new TextEncoder().encode(signingInput)
    );
    const jwt = `${signingInput}.${b64UrlEncodeBytes(new Uint8Array(sig))}`;
    return `https://pay.google.com/gp/v/save/${jwt}`;
  } catch (err) {
    console.error('Google Wallet JWT signing error:', err);
    return null;
  }
}
