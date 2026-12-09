// worker/webauthn.ts — Admin FIDO2 / WebAuthn Passkeys (Face ID, Touch ID, Empreinte)
// Zero external dependencies: pure Web Crypto + minimal CBOR + ASN.1 DER P-256 / RS256 verification.

import { vaultGetDoc, vaultListCollection, vaultPutDoc, vaultDeleteDoc, vaultCommit, ConflictError } from "./crouStore.ts";
import { getServiceAccountTokenOptional, signAdminToken, verifyAdminAuth } from "./ticketTransfer.ts";
import { isPassvoice2faEnforced, signPendingPassvoiceToken } from "./passvoice.ts";
import { rateLimit } from "./rateLimit.ts";

function jsonRes(payload: any, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache",
      "Access-Control-Allow-Origin": "https://programas-upgc.metroone110.workers.dev",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Token",
    },
  });
}

function b64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64UrlDecode(str: string): Uint8Array {
  const clean = String(str || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = "===".slice((clean.length + 3) % 4);
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function resolveRpContext(request: Request): { rpId: string; origin: string } {
  const url = new URL(request.url);
  return {
    rpId: url.hostname,
    origin: url.origin,
  };
}

// ─── Minimal Spec-Compliant CBOR Decoder (handles attestationObject & COSE keys) ───

function decodeCborItem(bytes: Uint8Array, offset = 0): { value: any; nextOffset: number } {
  if (offset >= bytes.length) throw new Error("CBOR unexpected EOF");
  const initial = bytes[offset++];
  const majorType = initial >> 5;
  const additional = initial & 0x1f;

  const readUint = (add: number): number => {
    if (add < 24) return add;
    if (add === 24) {
      if (offset + 1 > bytes.length) throw new Error("CBOR EOF u8");
      return bytes[offset++];
    }
    if (add === 25) {
      if (offset + 2 > bytes.length) throw new Error("CBOR EOF u16");
      const v = (bytes[offset] << 8) | bytes[offset + 1];
      offset += 2;
      return v;
    }
    if (add === 26) {
      if (offset + 4 > bytes.length) throw new Error("CBOR EOF u32");
      const v =
        ((bytes[offset] << 24) >>> 0) +
        (bytes[offset + 1] << 16) +
        (bytes[offset + 2] << 8) +
        bytes[offset + 3];
      offset += 4;
      return v;
    }
    if (add === 27) {
      if (offset + 8 > bytes.length) throw new Error("CBOR EOF u64");
      let hi = 0;
      let lo = 0;
      for (let i = 0; i < 4; i++) hi = hi * 256 + bytes[offset + i];
      for (let i = 4; i < 8; i++) lo = lo * 256 + bytes[offset + i];
      offset += 8;
      return hi * 4294967296 + lo;
    }
    throw new Error(`Unsupported CBOR additional info: ${add}`);
  };

  if (majorType === 0) {
    return { value: readUint(additional), nextOffset: offset };
  }
  if (majorType === 1) {
    return { value: -1 - readUint(additional), nextOffset: offset };
  }
  if (majorType === 2) {
    const len = readUint(additional);
    if (offset + len > bytes.length) throw new Error("CBOR byte string overflow");
    const slice = bytes.slice(offset, offset + len);
    return { value: slice, nextOffset: offset + len };
  }
  if (majorType === 3) {
    const len = readUint(additional);
    if (offset + len > bytes.length) throw new Error("CBOR text string overflow");
    const str = new TextDecoder().decode(bytes.slice(offset, offset + len));
    return { value: str, nextOffset: offset + len };
  }
  if (majorType === 4) {
    const len = readUint(additional);
    const arr: any[] = [];
    for (let i = 0; i < len; i++) {
      const item = decodeCborItem(bytes, offset);
      arr.push(item.value);
      offset = item.nextOffset;
    }
    return { value: arr, nextOffset: offset };
  }
  if (majorType === 5) {
    const len = readUint(additional);
    const map = new Map<any, any>();
    for (let i = 0; i < len; i++) {
      const k = decodeCborItem(bytes, offset);
      offset = k.nextOffset;
      const v = decodeCborItem(bytes, offset);
      offset = v.nextOffset;
      map.set(k.value, v.value);
    }
    return { value: map, nextOffset: offset };
  }
  if (majorType === 7) {
    if (additional === 20) return { value: false, nextOffset: offset };
    if (additional === 21) return { value: true, nextOffset: offset };
    if (additional === 22) return { value: null, nextOffset: offset };
    if (additional === 23) return { value: undefined, nextOffset: offset };
    throw new Error(`Unsupported CBOR simple value: ${additional}`);
  }
  throw new Error(`Unsupported CBOR major type: ${majorType}`);
}

function parseAuthData(authData: Uint8Array, hasAttestedCred: boolean) {
  if (!authData || authData.length < 37) {
    throw new Error("authenticatorData trop court.");
  }
  const rpIdHash = authData.slice(0, 32);
  const flags = authData[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const attestedIncluded = (flags & 0x40) !== 0;
  const signCount =
    ((authData[33] << 24) >>> 0) + (authData[34] << 16) + (authData[35] << 8) + authData[36];

  let credentialIdBytes: Uint8Array | null = null;
  let coseKeyMap: Map<any, any> | null = null;

  if (hasAttestedCred) {
    if (!attestedIncluded || authData.length < 55) {
      throw new Error("Données d’attestation WebAuthn absentes.");
    }
    const credIdLen = (authData[53] << 8) | authData[54];
    const credEnd = 55 + credIdLen;
    if (credEnd >= authData.length) {
      throw new Error("Identifiant de clé WebAuthn tronqué.");
    }
    credentialIdBytes = authData.slice(55, credEnd);
    const decodedKey = decodeCborItem(authData, credEnd);
    if (!(decodedKey.value instanceof Map)) {
      throw new Error("Clé publique COSE invalide.");
    }
    coseKeyMap = decodedKey.value;
  }

  return {
    rpIdHash,
    flags,
    userPresent,
    userVerified,
    signCount,
    credentialIdBytes,
    coseKeyMap,
  };
}

async function coseMapToJwkAndVerifyImport(coseMap: Map<any, any>): Promise<{
  alg: number;
  jwk: JsonWebKey;
}> {
  const kty = Number(coseMap.get(1));
  const alg = Number(coseMap.get(3));

  if (alg === -7 && kty === 2) {
    // ECDSA P-256 (ES256)
    const crv = Number(coseMap.get(-1));
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array)) {
      throw new Error("Paramètres ECDSA P-256 invalides.");
    }
    const jwk: JsonWebKey = {
      kty: "EC",
      crv: "P-256",
      x: b64UrlEncode(x),
      y: b64UrlEncode(y),
      ext: true,
    };
    await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    return { alg: -7, jwk };
  }

  if (alg === -257 && kty === 3) {
    // RSASSA-PKCS1-v1_5 SHA-256 (RS256)
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
      throw new Error("Paramètres RSA invalides.");
    }
    const jwk: JsonWebKey = {
      kty: "RSA",
      alg: "RS256",
      n: b64UrlEncode(n),
      e: b64UrlEncode(e),
      ext: true,
    };
    await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    return { alg: -257, jwk };
  }

  throw new Error(`Algorithme biométrique non supporté (alg=${alg}, kty=${kty}).`);
}

function asn1DerToP1363(der: Uint8Array, coordLen = 32): Uint8Array {
  let pos = 0;
  if (der[pos++] !== 0x30) throw new Error("Signature DER invalide.");
  let seqLen = der[pos++];
  if (seqLen & 0x80) {
    const count = seqLen & 0x7f;
    pos += count;
  }

  const readInt = (): Uint8Array => {
    if (der[pos++] !== 0x02) throw new Error("Entier DER manquant.");
    const len = der[pos++];
    let raw = der.slice(pos, pos + len);
    pos += len;
    while (raw.length > coordLen && raw[0] === 0x00) {
      raw = raw.slice(1);
    }
    if (raw.length > coordLen) {
      throw new Error("Composante ECDSA hors bornes.");
    }
    if (raw.length < coordLen) {
      const padded = new Uint8Array(coordLen);
      padded.set(raw, coordLen - raw.length);
      return padded;
    }
    return raw;
  };

  const r = readInt();
  const s = readInt();
  const out = new Uint8Array(coordLen * 2);
  out.set(r, 0);
  out.set(s, coordLen);
  return out;
}

// ─── Route Handlers ───

export async function handlePasskeyRegisterOptions(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "admin");
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonRes({ success: false, error: adminCheck.message || "Session Admin requise." }, adminCheck.status || 401);
    }

    const { rpId, origin } = resolveRpContext(request);
    const challengeBytes = new Uint8Array(32);
    crypto.getRandomValues(challengeBytes);
    const challenge = b64UrlEncode(challengeBytes);
    const adminUsername = String(adminCheck.username || "crouk_admin");
    const adminEmail = String(adminCheck.email || "crouk_admin@upgc.ci");

    await vaultPutDoc(env, "webauthn_challenges", challenge, {
      challenge,
      flow: "register",
      rpId,
      origin,
      username: adminUsername,
      email: adminEmail,
      expiresAt: Date.now() + 5 * 60_000,
      createdAt: new Date().toISOString(),
    });

    const existing = await vaultListCollection(env, oauthToken, "admin_passkeys", 50);
    const excludeCredentials = existing
      .map((d) => ({
        id: String(d.data?.credentialId || ""),
        type: "public-key",
        transports: Array.isArray(d.data?.transports) ? d.data.transports : ["internal", "hybrid"],
      }))
      .filter((c) => Boolean(c.id));

    return jsonRes({
      success: true,
      options: {
        challenge,
        rp: {
          name: "Programas Admin · CROU Korhogo",
          id: rpId,
        },
        user: {
          id: b64UrlEncode(new TextEncoder().encode(`admin:${adminUsername}`)),
          name: adminEmail,
          displayName: "Direction CROU Korhogo",
        },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        timeout: 60000,
        attestation: "none",
        excludeCredentials,
        authenticatorSelection: {
          residentKey: "preferred",
          requireResidentKey: false,
          userVerification: "required",
        },
      },
    });
  } catch (err: any) {
    return jsonRes({ success: false, error: err?.message || "Erreur initialisation Passkey." }, 500);
  }
}

export async function handlePasskeyRegisterVerify(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "admin");
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonRes({ success: false, error: adminCheck.message || "Session Admin requise." }, adminCheck.status || 401);
    }

    const body: any = await request.json().catch(() => null);
    const cred = body?.credential;
    const deviceLabel = String(body?.deviceLabel || "Appareil Biométrique Admin").trim().slice(0, 80);

    if (!cred?.id || !cred?.response?.clientDataJSON || !cred?.response?.attestationObject) {
      return jsonRes({ success: false, error: "Payload d’enregistrement Passkey incomplet." }, 400);
    }

    const { rpId, origin } = resolveRpContext(request);
    const clientDataBytes = b64UrlDecode(cred.response.clientDataJSON);
    const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));

    if (clientData.type !== "webauthn.create") {
      return jsonRes({ success: false, error: "Type clientData WebAuthn invalide." }, 400);
    }
    if (clientData.origin !== origin) {
      return jsonRes({ success: false, error: `Origine non autorisée (${clientData.origin}).` }, 403);
    }

    const challenge = String(clientData.challenge || "");
    const chalDoc = await vaultGetDoc(env, oauthToken, "webauthn_challenges", challenge);
    if (!chalDoc) {
      return jsonRes({ success: false, error: "Challenge expiré ou introuvable. Réessayez." }, 400);
    }
    try {
      await vaultCommit(env, [
        { type: "put", col: "webauthn_challenges", docId: `consumed_${challenge}`, data: { usedAt: Date.now() }, ifNotExists: true },
        { type: "delete", col: "webauthn_challenges", docId: challenge },
      ]);
    } catch (err: any) {
      if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
        return jsonRes({ success: false, error: "Challenge déjà consommé. Réessayez." }, 400);
      }
      throw err;
    }

    if (chalDoc.data.flow !== "register" || Date.now() > Number(chalDoc.data.expiresAt || 0)) {
      return jsonRes({ success: false, error: "Challenge WebAuthn expiré." }, 400);
    }

    const attestationBytes = b64UrlDecode(cred.response.attestationObject);
    const attestationDecoded = decodeCborItem(attestationBytes, 0).value;
    if (!(attestationDecoded instanceof Map)) {
      return jsonRes({ success: false, error: "attestationObject CBOR invalide." }, 400);
    }
    const authDataBytes = attestationDecoded.get("authData");
    if (!(authDataBytes instanceof Uint8Array)) {
      return jsonRes({ success: false, error: "authData WebAuthn manquant." }, 400);
    }

    const parsedAuth = parseAuthData(authDataBytes, true);
    const expectedRpHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId))
    );
    if (!constantTimeBytesEqual(parsedAuth.rpIdHash, expectedRpHash)) {
      return jsonRes({ success: false, error: "rpIdHash WebAuthn invalide." }, 403);
    }
    if (!parsedAuth.userPresent || !parsedAuth.userVerified) {
      return jsonRes({ success: false, error: "Vérification biométrique (Face ID / Empreinte) requise." }, 403);
    }
    if (!parsedAuth.credentialIdBytes || !parsedAuth.coseKeyMap) {
      return jsonRes({ success: false, error: "Clé publique biométrique absente." }, 400);
    }

    const { alg, jwk } = await coseMapToJwkAndVerifyImport(parsedAuth.coseKeyMap);
    const credentialId = b64UrlEncode(parsedAuth.credentialIdBytes);
    const nowIso = new Date().toISOString();
    const transports = Array.isArray(cred.transports)
      ? cred.transports.map((t: any) => String(t)).slice(0, 6)
      : ["internal", "hybrid"];

    const record = {
      id: credentialId,
      credentialId,
      publicKeyJwk: jwk,
      alg,
      signCount: parsedAuth.signCount,
      deviceLabel,
      transports,
      adminUsername: String(adminCheck.username || "crouk_admin"),
      adminEmail: String(adminCheck.email || "crouk_admin@upgc.ci"),
      createdAt: nowIso,
      lastUsedAt: "",
    };

    await vaultPutDoc(env, "admin_passkeys", credentialId, record);

    return jsonRes({
      success: true,
      passkey: {
        id: record.id,
        deviceLabel: record.deviceLabel,
        alg: record.alg,
        createdAt: record.createdAt,
        lastUsedAt: record.lastUsedAt,
      },
      message: `Biométrie "${deviceLabel}" enregistrée avec succès !`,
    });
  } catch (err: any) {
    return jsonRes({ success: false, error: err?.message || "Erreur validation Passkey." }, 400);
  }
}

export async function handlePasskeyListOrDelete(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "admin");
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonRes({ success: false, error: adminCheck.message || "Session Admin requise." }, adminCheck.status || 401);
    }

    const url = new URL(request.url);
    if (request.method === "GET") {
      const docs = await vaultListCollection(env, oauthToken, "admin_passkeys", 50);
      const passkeys = docs
        .map((d) => ({
          id: String(d.data?.credentialId || d.docId),
          deviceLabel: String(d.data?.deviceLabel || "Appareil Admin"),
          alg: Number(d.data?.alg || -7),
          createdAt: String(d.data?.createdAt || ""),
          lastUsedAt: String(d.data?.lastUsedAt || ""),
          adminUsername: String(d.data?.adminUsername || "crouk_admin"),
        }))
        .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
      return jsonRes({ success: true, passkeys });
    }

    if (request.method === "DELETE") {
      const body: any = await request.json().catch(() => null);
      const pathId = url.pathname.startsWith("/api/admin/passkey/")
        ? decodeURIComponent(url.pathname.slice("/api/admin/passkey/".length)).trim()
        : "";
      const targetId = String(url.searchParams.get("id") || body?.id || pathId || "").trim();
      if (!targetId || targetId === "list") {
        return jsonRes({ success: false, error: "Identifiant Passkey manquant." }, 400);
      }
      await vaultDeleteDoc(env, "admin_passkeys", targetId);
      return jsonRes({ success: true, message: "Appareil biométrique révoqué." });
    }

    return jsonRes({ success: false, error: "Méthode non autorisée." }, 405);
  } catch (err: any) {
    return jsonRes({ success: false, error: err?.message || "Erreur Passkey admin." }, 500);
  }
}

export async function handlePasskeyLoginOptions(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "login");
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const docs = await vaultListCollection(env, oauthToken, "admin_passkeys", 50);
    if (docs.length === 0) {
      return jsonRes({
        success: true,
        available: false,
        message: "Aucun appareil Face ID / Empreinte encore enregistré. Connectez-vous une première fois par mot de passe ou Google Admin puis activez la biométrie.",
      });
    }

    const { rpId, origin } = resolveRpContext(request);
    const challengeBytes = new Uint8Array(32);
    crypto.getRandomValues(challengeBytes);
    const challenge = b64UrlEncode(challengeBytes);

    await vaultPutDoc(env, "webauthn_challenges", challenge, {
      challenge,
      flow: "login",
      rpId,
      origin,
      expiresAt: Date.now() + 5 * 60_000,
      createdAt: new Date().toISOString(),
    });

    const allowCredentials = docs
      .map((d) => ({
        id: String(d.data?.credentialId || d.docId),
        type: "public-key",
        transports: Array.isArray(d.data?.transports) ? d.data.transports : ["internal", "hybrid"],
      }))
      .filter((c) => Boolean(c.id));

    return jsonRes({
      success: true,
      available: true,
      options: {
        challenge,
        timeout: 60000,
        rpId,
        userVerification: "required",
        allowCredentials,
      },
    });
  } catch (err: any) {
    return jsonRes({ success: false, error: err?.message || "Erreur challenge Face ID." }, 500);
  }
}

export async function handlePasskeyLoginVerify(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "login");
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const cred = body?.credential;
    if (
      !cred?.id ||
      !cred?.response?.clientDataJSON ||
      !cred?.response?.authenticatorData ||
      !cred?.response?.signature
    ) {
      return jsonRes({ success: false, error: "Assertion WebAuthn incomplète." }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { rpId, origin } = resolveRpContext(request);

    const clientDataBytes = b64UrlDecode(cred.response.clientDataJSON);
    const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
    if (clientData.type !== "webauthn.get") {
      return jsonRes({ success: false, error: "Type clientData WebAuthn invalide." }, 400);
    }
    if (clientData.origin !== origin) {
      return jsonRes({ success: false, error: `Origine invalide (${clientData.origin}).` }, 403);
    }

    const challenge = String(clientData.challenge || "");
    const chalDoc = await vaultGetDoc(env, oauthToken, "webauthn_challenges", challenge);
    if (!chalDoc) {
      return jsonRes({ success: false, error: "Challenge expiré ou déjà utilisé." }, 401);
    }
    try {
      await vaultCommit(env, [
        { type: "put", col: "webauthn_challenges", docId: `consumed_${challenge}`, data: { usedAt: Date.now() }, ifNotExists: true },
        { type: "delete", col: "webauthn_challenges", docId: challenge },
      ]);
    } catch (err: any) {
      if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
        return jsonRes({ success: false, error: "Challenge expiré ou déjà utilisé." }, 401);
      }
      throw err;
    }

    if (chalDoc.data.flow !== "login" || Date.now() > Number(chalDoc.data.expiresAt || 0)) {
      return jsonRes({ success: false, error: "Challenge Face ID expiré." }, 401);
    }

    const credentialId = String(cred.id).trim();
    const passkeyDoc = await vaultGetDoc(env, oauthToken, "admin_passkeys", credentialId);
    if (!passkeyDoc || !passkeyDoc.data?.publicKeyJwk) {
      return jsonRes({ success: false, error: "Appareil biométrique non reconnu ou révoqué." }, 401);
    }

    const authDataBytes = b64UrlDecode(cred.response.authenticatorData);
    const parsedAuth = parseAuthData(authDataBytes, false);
    const expectedRpHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId))
    );
    if (!constantTimeBytesEqual(parsedAuth.rpIdHash, expectedRpHash)) {
      return jsonRes({ success: false, error: "rpIdHash WebAuthn invalide." }, 403);
    }
    if (!parsedAuth.userPresent || !parsedAuth.userVerified) {
      return jsonRes({ success: false, error: "Authentification biométrique requise." }, 403);
    }

    const prevCount = Number(passkeyDoc.data.signCount || 0);
    if (prevCount > 0 && parsedAuth.signCount > 0 && parsedAuth.signCount <= prevCount) {
      return jsonRes({ success: false, error: "Alerte sécurité : compteur Passkey cloné détecté." }, 403);
    }

    const clientDataHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataBytes));
    const signedData = new Uint8Array(authDataBytes.length + clientDataHash.length);
    signedData.set(authDataBytes, 0);
    signedData.set(clientDataHash, authDataBytes.length);

    const sigBytes = b64UrlDecode(cred.response.signature);
    const alg = Number(passkeyDoc.data.alg || -7);
    let verified = false;

    if (alg === -7) {
      const pubKey = await crypto.subtle.importKey(
        "jwk",
        passkeyDoc.data.publicKeyJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"]
      );
      const p1363Sig = asn1DerToP1363(sigBytes, 32);
      verified = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        pubKey,
        p1363Sig,
        signedData
      );
    } else if (alg === -257) {
      const pubKey = await crypto.subtle.importKey(
        "jwk",
        passkeyDoc.data.publicKeyJwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
      verified = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        pubKey,
        sigBytes,
        signedData
      );
    }

    if (!verified) {
      return jsonRes({ success: false, error: "Signature biométrique invalide." }, 401);
    }

    const nowIso = new Date().toISOString();
    await vaultPutDoc(env, "admin_passkeys", credentialId, {
      ...passkeyDoc.data,
      signCount: parsedAuth.signCount || prevCount,
      lastUsedAt: nowIso,
    });

    const adminUsername = String(passkeyDoc.data.adminUsername || "crouk_admin");
    const adminEmail = String(passkeyDoc.data.adminEmail || "crouk_admin@upgc.ci");
    const pvState = await isPassvoice2faEnforced(env, oauthToken);
    if (pvState.enforced) {
      const pending2faToken = await signPendingPassvoiceToken(env, {
        username: adminUsername,
        email: adminEmail,
        uid: "admin_crouk_korhogo",
        authMethod: "passkey",
        externalUserId: pvState.externalUserId,
      });
      return jsonRes({
        success: true,
        requiresPassvoice2fa: true,
        pending2faToken,
        externalUserId: pvState.externalUserId,
        authMethod: "passkey",
        deviceLabel: String(passkeyDoc.data.deviceLabel || "Face ID / Empreinte"),
        userPreview: {
          displayName: "Direction CROU Korhogo (UPGC)",
          email: adminEmail,
        },
      });
    }

    const adminToken = await signAdminToken(env, adminUsername);

    return jsonRes({
      success: true,
      adminToken,
      authMethod: "passkey",
      deviceLabel: String(passkeyDoc.data.deviceLabel || "Face ID / Empreinte"),
      user: {
        uid: "admin_crouk_korhogo",
        email: adminEmail,
        displayName: "Direction CROU Korhogo (UPGC)",
        role: "admin",
        balance: 100000,
        savedTickets: [],
        campus: "Direction CROUK - UPGC Korhogo",
        university: "Université Peleforo Gbon Coulibaly (UPGC)",
        createdAt: nowIso,
      },
    });
  } catch (err: any) {
    return jsonRes({ success: false, error: err?.message || "Erreur vérification Face ID." }, 401);
  }
}
