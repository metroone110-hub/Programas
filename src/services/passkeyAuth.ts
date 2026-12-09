// src/services/passkeyAuth.ts — Client WebAuthn / Passkey (Face ID, Touch ID, Empreinte Android)
import { UserProfile } from "../types";
import { buildAdminHeaders, saveAdminToken, saveLocalUserProfile } from "./studentAuth";

export interface AdminPasskeySummary {
  id: string;
  deviceLabel: string;
  alg: number;
  createdAt: string;
  lastUsedAt?: string;
  adminUsername?: string;
}

export function isPasskeySupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.credentials?.create) &&
    Boolean(navigator.credentials?.get)
  );
}

export function detectPasskeyDeviceLabel(): string {
  if (typeof navigator === "undefined") return "Appareil Biométrique Admin";
  const ua = navigator.userAgent || "";
  if (/iPhone/i.test(ua)) return "iPhone · Face ID / Touch ID";
  if (/iPad/i.test(ua)) return "iPad · Face ID / Touch ID";
  if (/Android/i.test(ua)) return "Android · Empreinte / Biométrie";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac · Touch ID";
  if (/Windows/i.test(ua)) return "Windows Hello";
  return "Appareil Biométrique Admin";
}

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const b64 = base64Url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((base64Url.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bufferToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function formatWebAuthnError(err: any): string {
  const name = String(err?.name || "");
  if (name === "NotAllowedError" || name === "AbortError") {
    return "Vérification biométrique annulée ou expirée.";
  }
  if (name === "InvalidStateError") {
    return "Cet appareil biométrique est déjà enregistré pour l’administration.";
  }
  if (name === "SecurityError") {
    return "Domaine non sécurisé pour Face ID / Passkey (HTTPS requis).";
  }
  return err?.message || "Erreur biométrique WebAuthn.";
}

export async function loginAdminWithPasskey(): Promise<{
  success: boolean;
  available?: boolean;
  requiresPassvoice2fa?: boolean;
  pending2faToken?: string;
  externalUserId?: string;
  userPreview?: { displayName?: string; email?: string };
  user?: UserProfile;
  deviceLabel?: string;
  error?: string;
}> {
  if (!isPasskeySupported()) {
    return { success: false, error: "Ce navigateur ne prend pas encore en charge Face ID / Passkeys." };
  }

  try {
    const optRes = await fetch("/api/admin/passkey/login/options", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const optData: any = await optRes.json().catch(() => null);
    if (!optRes.ok || !optData?.success) {
      return { success: false, error: optData?.error || "Impossible d’initialiser Face ID." };
    }
    if (optData.available === false || !optData.options) {
      return {
        success: false,
        available: false,
        error:
          optData?.message ||
          "Aucun Face ID / empreinte encore enregistré. Connectez-vous une fois par mot de passe pour activer la biométrie.",
      };
    }

    const opts = optData.options;
    const publicKey: PublicKeyCredentialRequestOptions = {
      challenge: base64UrlToUint8Array(opts.challenge) as BufferSource,
      timeout: Number(opts.timeout || 60000),
      rpId: opts.rpId,
      userVerification: opts.userVerification || "required",
      allowCredentials: Array.isArray(opts.allowCredentials)
        ? opts.allowCredentials.map((c: any) => ({
            id: base64UrlToUint8Array(c.id) as BufferSource,
            type: "public-key" as const,
            ...(Array.isArray(c.transports) ? { transports: c.transports } : {}),
          }))
        : undefined,
    };

    const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
    if (!cred) {
      return { success: false, error: "Aucune clé biométrique sélectionnée." };
    }

    const assertion = cred.response as AuthenticatorAssertionResponse;
    const payload = {
      credential: {
        id: cred.id,
        rawId: bufferToBase64Url(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bufferToBase64Url(assertion.clientDataJSON),
          authenticatorData: bufferToBase64Url(assertion.authenticatorData),
          signature: bufferToBase64Url(assertion.signature),
          userHandle: assertion.userHandle ? bufferToBase64Url(assertion.userHandle) : null,
        },
      },
    };

    const verRes = await fetch("/api/admin/passkey/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const verData: any = await verRes.json().catch(() => null);
    if (verRes.ok && verData?.success && verData?.requiresPassvoice2fa && verData?.pending2faToken) {
      return {
        success: true,
        available: true,
        requiresPassvoice2fa: true,
        pending2faToken: String(verData.pending2faToken),
        externalUserId: String(verData.externalUserId || "crouk_admin"),
        deviceLabel: verData.deviceLabel,
        userPreview: verData.userPreview,
      };
    }
    if (verRes.ok && verData?.success && verData?.adminToken && verData?.user) {
      saveAdminToken(String(verData.adminToken));
      saveLocalUserProfile(verData.user);
      return {
        success: true,
        available: true,
        user: verData.user,
        deviceLabel: verData.deviceLabel,
      };
    }
    return {
      success: false,
      error: verData?.error || "Vérification Face ID / Empreinte refusée.",
    };
  } catch (err: any) {
    return { success: false, error: formatWebAuthnError(err) };
  }
}

export async function registerAdminPasskey(deviceLabel?: string): Promise<{
  success: boolean;
  passkey?: AdminPasskeySummary;
  message?: string;
  error?: string;
}> {
  if (!isPasskeySupported()) {
    return { success: false, error: "Ce navigateur ne prend pas en charge les Passkeys." };
  }

  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, error: "Session Administrateur requise pour enregistrer Face ID / Empreinte." };
    }

    const optRes = await fetch("/api/admin/passkey/register/options", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...adminHeaders },
      body: JSON.stringify({}),
    });
    const optData: any = await optRes.json().catch(() => null);
    if (!optRes.ok || !optData?.success || !optData?.options) {
      return { success: false, error: optData?.error || "Impossible de préparer l’enregistrement biométrique." };
    }

    const opts = optData.options;
    const publicKey: PublicKeyCredentialCreationOptions = {
      challenge: base64UrlToUint8Array(opts.challenge) as BufferSource,
      rp: opts.rp,
      user: {
        id: base64UrlToUint8Array(opts.user.id) as BufferSource,
        name: opts.user.name,
        displayName: opts.user.displayName,
      },
      pubKeyCredParams: opts.pubKeyCredParams,
      timeout: Number(opts.timeout || 60000),
      attestation: opts.attestation || "none",
      authenticatorSelection: opts.authenticatorSelection,
      excludeCredentials: Array.isArray(opts.excludeCredentials)
        ? opts.excludeCredentials.map((c: any) => ({
            id: base64UrlToUint8Array(c.id) as BufferSource,
            type: "public-key" as const,
            ...(Array.isArray(c.transports) ? { transports: c.transports } : {}),
          }))
        : [],
    };

    const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
    if (!cred) {
      return { success: false, error: "Création de la clé biométrique annulée." };
    }

    const att = cred.response as AuthenticatorAttestationResponse;
    const transports = typeof att.getTransports === "function" ? att.getTransports() : ["internal", "hybrid"];

    const verRes = await fetch("/api/admin/passkey/register/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...adminHeaders },
      body: JSON.stringify({
        deviceLabel: (deviceLabel || "").trim() || detectPasskeyDeviceLabel(),
        credential: {
          id: cred.id,
          rawId: bufferToBase64Url(cred.rawId),
          type: cred.type,
          transports,
          response: {
            clientDataJSON: bufferToBase64Url(att.clientDataJSON),
            attestationObject: bufferToBase64Url(att.attestationObject),
          },
        },
      }),
    });
    const verData: any = await verRes.json().catch(() => null);
    if (verRes.ok && verData?.success) {
      return {
        success: true,
        passkey: verData.passkey,
        message: verData.message || "Face ID / Empreinte activé avec succès !",
      };
    }
    return { success: false, error: verData?.error || "Échec de l’enregistrement biométrique." };
  } catch (err: any) {
    return { success: false, error: formatWebAuthnError(err) };
  }
}

export async function listAdminPasskeys(): Promise<{
  success: boolean;
  passkeys: AdminPasskeySummary[];
  error?: string;
}> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, passkeys: [], error: "Session Administrateur requise." };
    }
    const res = await fetch("/api/admin/passkey/list", {
      method: "GET",
      headers: adminHeaders,
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return { success: true, passkeys: Array.isArray(data.passkeys) ? data.passkeys : [] };
    }
    return { success: false, passkeys: [], error: data?.error || "Erreur lecture Passkeys." };
  } catch (err: any) {
    return { success: false, passkeys: [], error: err?.message || "Erreur réseau Passkeys." };
  }
}

export async function revokeAdminPasskey(id: string): Promise<{ success: boolean; error?: string }> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) {
      return { success: false, error: "Session Administrateur requise." };
    }
    const res = await fetch(`/api/admin/passkey?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) return { success: true };
    return { success: false, error: data?.error || "Impossible de révoquer cet appareil." };
  } catch (err: any) {
    return { success: false, error: err?.message || "Erreur réseau." };
  }
}
