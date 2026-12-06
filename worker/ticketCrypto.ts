// Signature et vérification des tickets repas (v2 statique + v3 dynamique compact)

export const LIVE_QR_WINDOW_MS = 30_000;
export const LIVE_QR_GRACE_MS = 90_000;

let cachedBaseSecret = "";

async function getBaseHmacSecret(env: any): Promise<string> {
  if (cachedBaseSecret) return cachedBaseSecret;
  let seed = `${env?.TURNSTILE_SECRET_KEY || ""}:programas-upgc-hmac-fallback`;
  try {
    const rawSecret = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (rawSecret) {
      const sa = typeof rawSecret === "string" ? JSON.parse(rawSecret) : rawSecret;
      if (sa?.client_email && sa?.private_key) {
        seed = `${sa.client_email}:${sa.private_key_id || ""}:${String(sa.private_key).slice(0, 128)}:${env?.TURNSTILE_SECRET_KEY || ""}`;
      }
    }
  } catch {}
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
  cachedBaseSecret = b64UrlEncode(new Uint8Array(digest));
  return cachedBaseSecret;
}

let cachedQrKeySeed = "";
let cachedQrCryptoKey: CryptoKey | null = null;

function b64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function constantTimeStrEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function getQrSigningKey(env: any): Promise<CryptoKey> {
  const baseSecret = await getBaseHmacSecret(env);
  const webhookSalt = env?.JEKO_WEBHOOK_SECRET || env?.DEXPAY_WEBHOOK_SECRET || "";
  const seed = `PROGRAMAS_QR_HMAC_V2:${baseSecret}:${webhookSalt}`;
  if (cachedQrCryptoKey && cachedQrKeySeed === seed) {
    return cachedQrCryptoKey;
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
  const key = await crypto.subtle.importKey(
    "raw",
    digest,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
  cachedQrKeySeed = seed;
  cachedQrCryptoKey = key;
  return key;
}

export function buildCanonicalQrMessage(fields: {
  tkt: string;
  mat: string;
  cnt?: string;
  ts: number;
}): string {
  const tkt = String(fields.tkt || "").trim().toUpperCase();
  const mat = String(fields.mat || "").trim().toUpperCase();
  const cnt = String(fields.cnt || "resto-upgc-1").trim();
  const ts = Math.trunc(Number(fields.ts || 0));
  return `CROUK_V2|${tkt}|${mat}|${cnt}|${ts}`;
}

export function buildCanonicalLiveQrMessage(fields: {
  tkt: string;
  mat: string;
  cnt?: string;
  slot: number;
  exp: number;
}): string {
  const tkt = String(fields.tkt || "").trim().toUpperCase();
  const mat = String(fields.mat || "").trim().toUpperCase();
  const cnt = String(fields.cnt || "resto-upgc-1").trim();
  const slot = Math.trunc(Number(fields.slot || 0));
  const exp = Math.trunc(Number(fields.exp || 0));
  return `CROUK_V3|${tkt}|${mat}|${cnt}|${slot}|${exp}`;
}

export async function signTicketQrPayload(
  env: any,
  fields: {
    tkt: string;
    mat: string;
    cnt?: string;
    dish?: string;
    date?: string;
    prc?: number;
    ts?: number;
  }
): Promise<{ qrCodeData: string; qrSignature: string; qrVersion: number; qrTimestamp: number }> {
  const tkt = String(fields.tkt || "").trim().toUpperCase();
  const mat = String(fields.mat || "").trim().toUpperCase();
  const cnt = String(fields.cnt || "resto-upgc-1").trim();
  const ts = Math.trunc(Number(fields.ts || Date.now()));
  const key = await getQrSigningKey(env);
  const msg = buildCanonicalQrMessage({ tkt, mat, cnt, ts });
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  const qrSignature = b64UrlEncode(new Uint8Array(sigBuf));
  const qrCodeData = JSON.stringify({
    app: "CROUK_RESTO_U",
    v: 2,
    alg: "HS256",
    tkt,
    mat,
    cnt,
    dish: String(fields.dish || "Ticket Repas CROU"),
    date: String(fields.date || ""),
    prc: Number(fields.prc || 200),
    ts,
    sig: qrSignature,
  });
  return { qrCodeData, qrSignature, qrVersion: 2, qrTimestamp: ts };
}

export async function signLiveTicketQrPayload(
  env: any,
  fields: {
    tkt: string;
    mat: string;
    cnt?: string;
  }
): Promise<{
  qrCodeData: string;
  slot: number;
  exp: number;
  serverNow: number;
  windowMs: number;
  ttlMs: number;
}> {
  const tkt = String(fields.tkt || "").trim().toUpperCase();
  const mat = String(fields.mat || "").trim().toUpperCase();
  const cnt = String(fields.cnt || "resto-upgc-1").trim();
  const serverNow = Date.now();
  const slot = Math.floor(serverNow / LIVE_QR_WINDOW_MS);
  const exp = (slot + 1) * LIVE_QR_WINDOW_MS + LIVE_QR_GRACE_MS;

  const key = await getQrSigningKey(env);
  const msg = buildCanonicalLiveQrMessage({ tkt, mat, cnt, slot, exp });
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  const sig22 = b64UrlEncode(new Uint8Array(sigBuf)).slice(0, 22);

  const cntShort = cnt === "resto-upgc-1" ? "" : cnt;
  const slot36 = slot.toString(36).toUpperCase();
  const exp36 = exp.toString(36).toUpperCase();
  const qrCodeData = `P3|${tkt}|${mat}|${cntShort}|${slot36}|${exp36}|${sig22}`;

  return {
    qrCodeData,
    slot,
    exp,
    serverNow,
    windowMs: LIVE_QR_WINDOW_MS,
    ttlMs: Math.max(1000, exp - serverNow),
  };
}

function normalizeTicketSerial(raw: string): string {
  const trimmed = String(raw || "").trim();
  const serialMatch = trimmed.match(/CROUK?-\d{4}-\d{5,8}/i);
  if (serialMatch) {
    return serialMatch[0].toUpperCase();
  }
  if (/^\d{6,7}$/.test(trimmed)) {
    return `CROUK-2026-${trimmed}`;
  }
  return trimmed;
}

export async function verifyTicketQrPayload(
  env: any,
  rawInput: string,
  explicitMatricule?: string
): Promise<{
  cleanTicketNo: string;
  qrMat: string;
  parsedJson: Record<string, any> | null;
  isJsonPayload: boolean;
  hasSignature: boolean;
  signatureValid: boolean;
  tampered: boolean;
  expired: boolean;
  isLiveDynamic: boolean;
}> {
  let cleanTicketNo = String(rawInput || "").trim();
  let cleanMat = String(explicitMatricule || "").trim().toUpperCase();
  let parsedJson: Record<string, any> | null = null;

  const trimmed = cleanTicketNo;

  // Format compact v3 : P3|<tkt>|<mat>|<cntShort>|<slot36>|<exp36>|<sig22>
  if (trimmed.startsWith("P3|")) {
    const parts = trimmed.split("|");
    if (parts.length !== 7) {
      return {
        cleanTicketNo: normalizeTicketSerial(parts[1] || trimmed),
        qrMat: (parts[2] || cleanMat).trim().toUpperCase(),
        parsedJson: null,
        isJsonPayload: false,
        hasSignature: true,
        signatureValid: false,
        tampered: true,
        expired: false,
        isLiveDynamic: true,
      };
    }

    const rawTkt = parts[1].trim().toUpperCase();
    const rawMat = parts[2].trim().toUpperCase();
    const rawCnt = parts[3].trim() || "resto-upgc-1";
    const slot = parseInt(parts[4].trim(), 36);
    const exp = parseInt(parts[5].trim(), 36);
    const rawSig22 = parts[6].trim();

    cleanTicketNo = normalizeTicketSerial(rawTkt);
    if (rawMat) cleanMat = rawMat;

    if (!rawTkt || !rawSig22 || !Number.isFinite(slot) || !Number.isFinite(exp)) {
      return {
        cleanTicketNo,
        qrMat: cleanMat,
        parsedJson: null,
        isJsonPayload: false,
        hasSignature: true,
        signatureValid: false,
        tampered: true,
        expired: false,
        isLiveDynamic: true,
      };
    }

    let signatureValid = false;
    let tampered = false;
    let expired = false;
    try {
      const key = await getQrSigningKey(env);
      const msg = buildCanonicalLiveQrMessage({
        tkt: rawTkt,
        mat: rawMat,
        cnt: rawCnt,
        slot,
        exp,
      });
      const expectedBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
      const expectedSig22 = b64UrlEncode(new Uint8Array(expectedBuf)).slice(0, 22);
      if (constantTimeStrEqual(rawSig22, expectedSig22)) {
        signatureValid = true;
        if (Date.now() > exp) {
          expired = true;
        }
      } else {
        tampered = true;
      }
    } catch {
      tampered = true;
    }

    return {
      cleanTicketNo,
      qrMat: cleanMat,
      parsedJson: { v: 3, tkt: rawTkt, mat: rawMat, cnt: rawCnt, slot, exp, sig: rawSig22 },
      isJsonPayload: false,
      hasSignature: true,
      signatureValid,
      tampered,
      expired,
      isLiveDynamic: true,
    };
  }

  const isJsonPayload = trimmed.startsWith("{") || trimmed.includes("\"tkt\"") || trimmed.includes("\"sig\"");

  if (isJsonPayload) {
    try {
      parsedJson = JSON.parse(trimmed);
      if (parsedJson?.tkt || parsedJson?.ticketNumber) {
        cleanTicketNo = String(parsedJson.tkt || parsedJson.ticketNumber);
      }
      if (parsedJson?.mat || parsedJson?.studentMatricule) {
        cleanMat = String(parsedJson.mat || parsedJson.studentMatricule).toUpperCase();
      }
    } catch {
      const matchTkt = trimmed.match(/"tkt"\s*:\s*"([^"]+)"/);
      if (matchTkt) cleanTicketNo = matchTkt[1];
      const matchMat = trimmed.match(/"mat"\s*:\s*"([^"]+)"/);
      if (matchMat) cleanMat = matchMat[1].toUpperCase();
    }
  }

  if (cleanTicketNo.includes("tkt=")) {
    const matchTkt = cleanTicketNo.match(/tkt=([A-Za-z0-9-_]+)/);
    if (matchTkt) cleanTicketNo = matchTkt[1];
    const matchMat = cleanTicketNo.match(/mat=([A-Za-z0-9-_]+)/);
    if (matchMat && !cleanMat) cleanMat = matchMat[1].toUpperCase();
  }

  cleanTicketNo = normalizeTicketSerial(cleanTicketNo);

  const rawSig = parsedJson && typeof parsedJson.sig === "string" ? parsedJson.sig.trim() : "";
  const version = Number(parsedJson?.v || 0);
  const hasSignature = Boolean(rawSig || (parsedJson && version >= 2));

  let signatureValid = false;
  let tampered = false;
  let expired = false;
  const isLiveDynamic = version === 3;

  if (hasSignature) {
    if (version === 3) {
      if (
        !parsedJson ||
        !rawSig ||
        typeof parsedJson.slot !== "number" ||
        typeof parsedJson.exp !== "number"
      ) {
        tampered = true;
      } else {
        try {
          const key = await getQrSigningKey(env);
          const msg = buildCanonicalLiveQrMessage({
            tkt: String(parsedJson.tkt || cleanTicketNo),
            mat: String(parsedJson.mat || cleanMat),
            cnt: String(parsedJson.cnt || "resto-upgc-1"),
            slot: Number(parsedJson.slot),
            exp: Number(parsedJson.exp),
          });
          const expectedBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
          const expectedSig = b64UrlEncode(new Uint8Array(expectedBuf));
          if (constantTimeStrEqual(rawSig, expectedSig)) {
            signatureValid = true;
            if (Date.now() > Number(parsedJson.exp)) {
              expired = true;
            }
          } else {
            tampered = true;
          }
        } catch {
          tampered = true;
        }
      }
    } else {
      if (!parsedJson || !rawSig || typeof parsedJson.ts !== "number") {
        tampered = true;
      } else {
        try {
          const key = await getQrSigningKey(env);
          const msg = buildCanonicalQrMessage({
            tkt: String(parsedJson.tkt || cleanTicketNo),
            mat: String(parsedJson.mat || cleanMat),
            cnt: String(parsedJson.cnt || "resto-upgc-1"),
            ts: Number(parsedJson.ts),
          });
          const expectedBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
          const expectedSig = b64UrlEncode(new Uint8Array(expectedBuf));
          if (constantTimeStrEqual(rawSig, expectedSig)) {
            signatureValid = true;
          } else {
            tampered = true;
          }
        } catch {
          tampered = true;
        }
      }
    }
  }

  return {
    cleanTicketNo,
    qrMat: cleanMat,
    parsedJson,
    isJsonPayload,
    hasSignature,
    signatureValid,
    tampered,
    expired,
    isLiveDynamic,
  };
}

export async function ensureTicketSignedQr(env: any, ticket: Record<string, any>): Promise<Record<string, any>> {
  if (!ticket || !ticket.ticketNumber || ticket.status === "used") {
    return ticket;
  }
  const existingQr = typeof ticket.qrCodeData === "string" ? ticket.qrCodeData.trim() : "";
  if (existingQr.startsWith("{")) {
    try {
      const parsed = JSON.parse(existingQr);
      if (parsed?.v === 2 && typeof parsed?.sig === "string" && parsed.sig.length >= 32) {
        const check = await verifyTicketQrPayload(env, existingQr);
        if (check.signatureValid && String(parsed.mat || "").toUpperCase() === String(ticket.studentMatricule || "").toUpperCase()) {
          return ticket;
        }
      }
    } catch {}
  }

  const signed = await signTicketQrPayload(env, {
    tkt: String(ticket.ticketNumber),
    mat: String(ticket.studentMatricule || ticket.studentId || ""),
    cnt: String(ticket.canteenId || "resto-upgc-1"),
    dish: String(ticket.dishName || "Ticket Repas CROU"),
    date: String(ticket.date || ""),
    prc: Number(ticket.price || 200),
    ts: Number(ticket.qrTimestamp || Date.now()),
  });

  return {
    ...ticket,
    qrCodeData: signed.qrCodeData,
    qrSignature: signed.qrSignature,
    qrVersion: signed.qrVersion,
  };
}
