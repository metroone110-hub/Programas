// Hachage sécurisé PBKDF2-SHA256 (Web Crypto natif Cloudflare Workers)

const PBKDF2_PREFIX = 'pbkdf2$';
const DEFAULT_ITERATIONS = 100000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  return constantTimeEqualBytes(enc.encode(a), enc.encode(b));
}

export function isPbkdf2Hash(value: string): boolean {
  return typeof value === 'string' && value.startsWith(PBKDF2_PREFIX);
}

export async function hashPasswordPBKDF2(
  password: string,
  iterations: number = DEFAULT_ITERATIONS
): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `${PBKDF2_PREFIX}${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
}

export async function verifyPassword(
  passwordInput: string,
  storedValue: string
): Promise<{ matches: boolean; needsRehash: boolean }> {
  const cleanStored = String(storedValue || '').trim();
  const cleanInput = String(passwordInput || '').trim();
  if (!cleanStored || !cleanInput) {
    return { matches: false, needsRehash: false };
  }

  if (isPbkdf2Hash(cleanStored)) {
    const parts = cleanStored.split('$');
    if (parts.length !== 4) return { matches: false, needsRehash: false };
    const iterations = Number(parts[1]);
    const salt = hexToBytes(parts[2]);
    const expected = hexToBytes(parts[3]);
    if (!salt || !expected || !Number.isFinite(iterations) || iterations < 10000 || iterations > 500000) {
      return { matches: false, needsRehash: false };
    }
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(cleanInput),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derivedBits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      expected.length * 8
    );
    const matches = constantTimeEqualBytes(new Uint8Array(derivedBits), expected);
    return { matches, needsRehash: false };
  }

  // Rétro-compatibilité temporaire pour les anciens comptes en clair -> migration automatique vers PBKDF2
  const matches =
    constantTimeEqualString(cleanStored, cleanInput) ||
    constantTimeEqualString(cleanStored.toLowerCase(), cleanInput.toLowerCase());
  return { matches, needsRehash: matches };
}

export async function verifySecretEntry(input: string, entry: string): Promise<boolean> {
  const cleanEntry = String(entry || '').trim();
  const cleanInput = String(input || '').trim();
  if (!cleanEntry || !cleanInput) return false;
  if (isPbkdf2Hash(cleanEntry)) {
    const res = await verifyPassword(cleanInput, cleanEntry);
    return res.matches;
  }
  return constantTimeEqualString(cleanInput, cleanEntry);
}
