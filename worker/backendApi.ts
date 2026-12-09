import {
  generate6DigitOtp,
  maskEmailAddress,
  sendRecoveryOtpEmail,
  sendEmailLoginOtpEmail,
  sendPaymentReceiptEmail,
  sendPasswordChangedAlertEmail,
  sendAccountBlockedAlertEmail,
  sendDailyAdminReportEmail,
  sendRegistrationConfirmationEmail,
} from './brevoEmail';
import { hashPasswordPBKDF2, verifyPassword, verifySecretEntry } from './passwordCrypto';
import { rateLimit } from './rateLimit.ts';
import { verifyTurnstileToken, extractTurnstileToken } from './turnstile.ts';
import { signTicketQrPayload, signLiveTicketQrPayload, verifyTicketQrPayload } from './ticketCrypto.ts';
import {
  handlePasskeyRegisterOptions,
  handlePasskeyRegisterVerify,
  handlePasskeyListOrDelete,
  handlePasskeyLoginOptions,
  handlePasskeyLoginVerify,
} from './webauthn.ts';
import {
  isPassvoice2faEnforced,
  signPendingPassvoiceToken,
  handlePassvoiceLoginChallengePost,
  handlePassvoiceLoginVerifyPost,
  handlePassvoiceAdminConfigGet,
  handlePassvoiceAdminEnrollPost,
  handlePassvoiceAdminTrainPost,
  handlePassvoiceAdminTestChallengePost,
  handlePassvoiceAdminTestVerifyPost,
  handlePassvoiceAdminSettingsPost,
} from './passvoice.ts';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  jsonResponse,
  signAdminToken,
  signSyncToken,
  verifyAdminAuth,
  verifySyncToken,
  shortPassTag,
  getHmacSecret,
  getServiceAccountTokenOptional,
  lookupFirebaseUser,
  sanitizeMatriculeId,
  normMat,
  normMatAlphaNum,
  canonicalizeEmail,
  computeEmailLockId,
  isRealFbUid,
  deduplicateTicketsServer,
  sanitizePhotoUrl,
  sanitizeMealTicketForFirestore,
  resolveStudentDocByMatriculeAdmin,
  collectAndReconcileStudentTickets,
  compactStudentProfileTickets,
} from './ticketTransfer.ts';
import {
  vaultGetDoc,
  vaultListCollection,
  vaultQueryField,
  vaultPutDoc,
  vaultDeleteDoc,
  vaultCommit,
  ConflictError,
  getVaultStorageStatus,
  migrateAllFirestoreCollectionsToVault,
  vaultLedgerSaleAtomic,
  vaultLedgerScanAtomic,
  vaultLedgerArchiveAtomic,
  vaultFindStudentByCanonicalEmail,
  vaultFindStudentByAlphaMatricule,
  vaultFindStudentByTicketSerial,
  vaultListStudentsSummary,
  vaultGetDailyReportMetrics,
  type VaultCommitOp,
} from './crouStore.ts';
import { emitLiveEvent, emitLiveEvents, callLiveHubP2p, type WaveEntry } from './liveHub.ts';
import { CANTEENS_GEO, haversineDistanceMeters } from './queueRadar.ts';
import { handleMysteryGameRequest } from './mysteryGame.ts';
import { createGoogleWalletSaveUrl, getWalletPassCapabilities } from './walletPass.ts';

const DISHES_CACHE_KEY = 'https://dishes-cache.internal/v1/crou_dishes';
const PUSH_STATS_CACHE_KEY = 'https://push-cache.internal/v1/stats';

function getAbidjanDateString(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Abidjan',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${day}`;
}

function getAbidjanDisplayDate(d: Date = new Date()): string {
  return d.toLocaleDateString('fr-FR', { timeZone: 'Africa/Abidjan' });
}

function getAbidjanDisplayTime(d: Date = new Date()): string {
  return d.toLocaleTimeString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getAbidjanLongDate(d: Date = new Date()): string {
  return d.toLocaleDateString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function maskStudentName(name: string): string {
  if (!name) return 'É••••••';
  return name
    .split(' ')
    .map((part) => {
      if (part.length <= 1) return part;
      if (part.length === 2) return part[0] + '•';
      return part[0] + '•'.repeat(Math.min(part.length - 2, 4)) + part[part.length - 1];
    })
    .join(' ');
}

function maskPhoneNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '•• •• ••';
  const last2 = digits.slice(-2);
  const first2 = digits.slice(0, 2);
  return `${first2} •• •• •• ${last2}`;
}

function maskMatriculeValue(mat: string): string {
  const clean = String(mat || '').trim().toUpperCase();
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
}

async function findStudentByEmailAdmin(
  env: any,
  oauthToken: string,
  rawEmail: string
): Promise<{ docId: string; data: Record<string, any> } | null> {
  const cleanEmail = String(rawEmail || '').trim().toLowerCase();
  const canonEmail = canonicalizeEmail(cleanEmail);
  if (!canonEmail || !canonEmail.includes('@')) return null;

  const emailKey = await computeEmailLockId(canonEmail);
  if (emailKey) {
    const dirEntry = await vaultGetDoc(env, oauthToken, 'email_directory', emailKey);
    if (dirEntry?.data) {
      const targetDocId = String(dirEntry.data.studentDocId || '').trim();
      const targetMat = String(dirEntry.data.matricule || '').trim();
      if (targetDocId) {
        const byId = await vaultGetDoc(env, oauthToken, 'students', targetDocId);
        if (byId) return byId;
      }
      if (targetMat) {
        const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, targetMat);
        if (resolved.studentDoc) return resolved.studentDoc;
      }
    }
  }

  const exact = await vaultQueryField(env, oauthToken, 'students', 'email', cleanEmail, 5);
  if (exact.length > 0) {
    const hit = exact[0];
    if (emailKey && hit?.data) {
      await vaultPutDoc(env, 'email_directory', emailKey, {
        emailHash: emailKey,
        canonicalEmail: canonEmail,
        email: cleanEmail,
        matricule: String(hit.data.matricule || hit.docId).toUpperCase(),
        studentDocId: hit.docId,
        firebaseUid: String(hit.data.firebaseUid || hit.data.uid || hit.docId),
        updatedAt: new Date().toISOString(),
      }, { merge: true }).catch(() => {});
    }
    return hit;
  }

  const found = await vaultFindStudentByCanonicalEmail(env, oauthToken, canonEmail);
  if (found && emailKey) {
    await vaultPutDoc(env, 'email_directory', emailKey, {
      emailHash: emailKey,
      canonicalEmail: canonEmail,
      email: String(found.data?.email || cleanEmail).trim().toLowerCase(),
      matricule: String(found.data?.matricule || found.docId).toUpperCase(),
      studentDocId: found.docId,
      firebaseUid: String(found.data?.firebaseUid || found.data?.uid || found.docId),
      updatedAt: new Date().toISOString(),
    }, { merge: true }).catch(() => {});
  }
  return found || null;
}

async function logFraudServer(
  env: any,
  params: {
    matricule: string;
    studentName: string;
    ticketNumber: string;
    reason: string;
    severity: 'low' | 'medium' | 'critical';
  }
): Promise<void> {
  try {
    const id = `fraud_${Math.random().toString(36).substring(2, 9)}_${Date.now()}`;
    const fraudPayload = {
      id,
      matricule: params.matricule || 'INCONNU',
      studentName: params.studentName || 'Étudiant',
      ticketNumber: params.ticketNumber || 'INCONNU',
      reason: params.reason,
      timestamp: new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' }),
      severity: params.severity,
    };
    await vaultPutDoc(env, 'fraud_logs', id, fraudPayload);
    await emitLiveEvent(env, {
      scope: 'admin',
      event: 'fraud:new',
      versionChannel: 'fraud',
      payload: fraudPayload,
    });
  } catch {}
}

async function updateDailyLedgerOnSaleServer(
  env: any,
  _oauthToken: string,
  quantity: number,
  unitPrice = 200,
  options?: { saleKey?: string; isAdminGrant?: boolean }
): Promise<Record<string, any> | null> {
  if (quantity <= 0) return null;
  try {
    const res = await vaultLedgerSaleAtomic(env, {
      dateStr: getAbidjanDateString(),
      formattedDate: getAbidjanLongDate(),
      saleKey: options?.saleKey,
      quantity,
      unitPrice,
      isAdminGrant: Boolean(options?.isAdminGrant),
    });
    return res?.ledger || null;
  } catch {
    return null;
  }
}

async function updateDailyLedgerOnScanServer(
  env: any,
  _oauthToken: string,
  ticket: Record<string, any>
): Promise<Record<string, any> | null> {
  try {
    const res = await vaultLedgerScanAtomic(env, {
      dateStr: getAbidjanDateString(),
      formattedDate: getAbidjanLongDate(),
      ticket,
      displayTime: String(ticket?.usedTime || getAbidjanDisplayTime()),
    });
    return res?.ledger || null;
  } catch {
    return null;
  }
}

function isTrustedFbUser(
  fbUser: { uid?: string; email?: string; emailVerified?: boolean } | null | undefined
): fbUser is { uid: string; email: string; emailVerified: boolean; displayName: string } {
  if (!fbUser || !fbUser.uid) return false;
  return Boolean(fbUser.emailVerified || String(fbUser.uid).startsWith('mat_'));
}

async function verifyActiveSyncSession(
  env: any,
  oauthToken: string,
  syncTokenInput: string
): Promise<{ matricule: string; studentDoc: { docId: string; data: Record<string, any> } | null } | null> {
  if (!syncTokenInput) return null;
  const verified = await verifySyncToken(env, syncTokenInput);
  if (!verified || !verified.matricule) return null;
  const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, verified.matricule);
  if (resolved.studentDoc) {
    const currentPassHash = String(resolved.studentDoc.data?.passwordHash || '').trim();
    const currentTag = await shortPassTag(currentPassHash);
    if (verified.passTag !== currentTag) {
      return null;
    }
  }
  return { matricule: verified.matricule, studentDoc: resolved.studentDoc };
}

function clampClaimItemsToBudget(rawItems: any[], maxTickets: number): any[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || maxTickets <= 0) return [];
  const clamped: any[] = [];
  let remaining = maxTickets;
  for (const item of rawItems) {
    if (remaining <= 0) break;
    const reqQty = Math.max(0, Math.floor(Number(item?.quantity || 0)));
    const q = Math.min(remaining, reqQty || 1);
    if (q <= 0) continue;
    remaining -= q;
    clamped.push({
      dishId: String(item?.dishId || '').slice(0, 80),
      dishName: String(item?.dishName || 'Ticket Repas CROU').slice(0, 140),
      quantity: q,
      mealType: item?.mealType === 'diner' ? 'diner' : 'dejeuner',
      canteenId: String(item?.canteenId || 'resto-upgc-1').slice(0, 80),
      canteenName: String(item?.canteenName || 'Restaurant Universitaire 1 - Campus UPGC').slice(0, 140),
    });
  }
  return clamped;
}

function extractDexPaySessionObject(raw: any): Record<string, any> {
  if (!raw || typeof raw !== 'object') return {};
  const candidates = [raw.data, raw.session, raw.checkout_session, raw.checkoutSession, raw];
  for (const c of candidates) {
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      if (c.id || c.session_id || c.reference || c.status || c.payment_status || c.checkout_url || c.payment_url || c.url) {
        return c;
      }
    }
  }
  return raw;
}

function computePaidGrossFcfaFromLive(liveRaw: any): number {
  if (!liveRaw || typeof liveRaw !== 'object') return 0;
  const obj = extractDexPaySessionObject(liveRaw);
  const cents = Number(liveRaw.amountCents ?? obj.amountCents ?? 0);
  if (Number.isFinite(cents) && cents > 0) {
    return Math.floor(cents / 100);
  }
  const directXof = Number(
    obj.amount ??
      obj.amount_paid ??
      obj.amountPaid ??
      obj.total ??
      liveRaw.amount ??
      liveRaw.amount_paid ??
      liveRaw.total ??
      0
  );
  if (Number.isFinite(directXof) && directXof > 0) {
    return Math.floor(directXof);
  }
  const txAmt = Number(liveRaw.transaction?.amount?.amount ?? obj.transaction?.amount?.amount ?? 0);
  if (Number.isFinite(txAmt) && txAmt > 0) {
    return txAmt >= 20000 && txAmt % 100 === 0 ? Math.floor(txAmt / 100) : Math.floor(txAmt);
  }
  return 0;
}

function isPaymentPayloadPaid(data: any): boolean {
  if (!data || typeof data !== 'object') return false;
  const obj = extractDexPaySessionObject(data);
  if (obj.paid === true || obj.is_paid === true || data.paid === true || data.is_paid === true) {
    return true;
  }
  const paidStatuses = new Set([
    'success',
    'succeeded',
    'paid',
    'completed',
    'complete',
    'approved',
    'confirmed',
    'captured',
    'checkout.session.completed',
    'payment.succeeded',
    'transaction.completed',
  ]);
  const candidates = [
    data.status,
    data.payment_status,
    data.state,
    obj.status,
    obj.payment_status,
    obj.state,
    data.transaction?.status,
    obj.transaction?.status,
    data.event,
    data.type,
  ];
  return candidates.some((val) => paidStatuses.has(String(val || '').trim().toLowerCase()));
}

function isPaymentPayloadFailed(data: any): boolean {
  if (!data || typeof data !== 'object') return false;
  const obj = extractDexPaySessionObject(data);
  const failedStatuses = new Set([
    'failed',
    'fail',
    'error',
    'cancelled',
    'canceled',
    'expired',
    'declined',
    'rejected',
    'abandoned',
    'checkout.session.expired',
    'payment.failed',
  ]);
  const candidates = [
    data.status,
    data.payment_status,
    data.state,
    obj.status,
    obj.payment_status,
    obj.state,
    data.transaction?.status,
    obj.transaction?.status,
    data.event,
  ];
  return candidates.some((val) => failedStatuses.has(String(val || '').trim().toLowerCase()));
}

export async function verifyDexPayLiveStatus(
  env: any,
  paymentIdOrRef: string,
  reference?: string
): Promise<{ status: 'success' | 'pending' | 'failed' | 'error'; raw?: any }> {
  const lookup = String(paymentIdOrRef || reference || '').trim();
  if (!lookup) return { status: 'error' };
  const apiKey = String(env?.DEXPAY_API_KEY || '').trim();
  const apiSecret = String(env?.DEXPAY_API_SECRET || '').trim();
  if (!apiKey || !apiSecret) return { status: 'error' };

  const headers = {
    'x-api-key': apiKey,
    'x-api-secret': apiSecret,
    Accept: 'application/json',
  };

  const tryFetchSession = async (endpointUrl: string): Promise<{ ok: boolean; status: number; data: any }> => {
    const res = await fetch(endpointUrl, { method: 'GET', headers });
    const text = await res.text().catch(() => '');
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  };

  try {
    let attempt = await tryFetchSession(
      `https://api.dexpay.africa/api/v1/checkout-sessions/${encodeURIComponent(lookup)}`
    );

    const refToTry = String(reference || lookup).trim();
    if (!attempt.ok && attempt.status === 404 && refToTry) {
      const byRefPath = await tryFetchSession(
        `https://api.dexpay.africa/api/v1/checkout-sessions/reference/${encodeURIComponent(refToTry)}`
      );
      if (byRefPath.ok) {
        attempt = byRefPath;
      } else {
        const byQuery = await tryFetchSession(
          `https://api.dexpay.africa/api/v1/checkout-sessions?reference=${encodeURIComponent(refToTry)}`
        );
        if (byQuery.ok && byQuery.data) {
          const list = Array.isArray(byQuery.data)
            ? byQuery.data
            : Array.isArray(byQuery.data?.data)
            ? byQuery.data.data
            : null;
          if (list) {
            const matched = list.find(
              (item: any) =>
                String(item?.reference || '').trim() === refToTry ||
                String(item?.id || item?.session_id || '').trim() === lookup
            );
            attempt = matched ? { ok: true, status: 200, data: matched } : { ok: false, status: 404, data: null };
          } else {
            attempt = byQuery;
          }
        }
      }
    }

    if (!attempt.ok) {
      return { status: attempt.status === 404 ? 'error' : 'pending' };
    }
    if (isPaymentPayloadPaid(attempt.data)) return { status: 'success', raw: attempt.data };
    if (isPaymentPayloadFailed(attempt.data)) return { status: 'failed', raw: attempt.data };
    return { status: 'pending', raw: attempt.data };
  } catch {
    return { status: 'error' };
  }
}

async function verifyJekoLiveStatus(
  env: any,
  paymentIdOrRef: string
): Promise<{ status: 'success' | 'pending' | 'failed' | 'error'; raw?: any }> {
  if (!paymentIdOrRef) return { status: 'error' };
  const apiKey = String(env?.JEKO_API_KEY || '').trim();
  const apiKeyId = String(env?.JEKO_API_KEY_ID || '').trim();
  if (!apiKey || !apiKeyId) return { status: 'error' };
  try {
    const res = await fetch(
      `https://api.jeko.africa/partner_api/payment_requests/${encodeURIComponent(paymentIdOrRef)}`,
      {
        method: 'GET',
        headers: {
          'X-API-KEY': apiKey,
          'X-API-KEY-ID': apiKeyId,
        },
      }
    );
    if (!res.ok) {
      return { status: res.status === 404 ? 'error' : 'pending' };
    }
    const data: any = await res.json().catch(() => null);
    if (isPaymentPayloadPaid(data)) return { status: 'success', raw: data };
    if (isPaymentPayloadFailed(data)) return { status: 'failed', raw: data };
    return { status: 'pending', raw: data };
  } catch {
    return { status: 'error' };
  }
}

export async function recordPendingDexPayOrderAdmin(
  env: any,
  order: {
    paymentId: string;
    reference: string;
    clientReference?: string;
    orderId?: string;
    studentMatricule?: string;
    firebaseUid?: string;
    studentName?: string;
    amount: number;
    quantity?: number;
    paymentMethod?: string;
    items?: any[];
  }
): Promise<void> {
  const docKey = sanitizeMatriculeId(order.paymentId || order.reference);
  if (!docKey) return;
  try {
    await vaultPutDoc(env, 'dexpay_orders', docKey, {
      gateway: 'dexpay',
      paymentId: order.paymentId || order.reference,
      reference: order.reference || order.paymentId,
      ...(order.clientReference ? { clientReference: order.clientReference } : {}),
      orderId: order.orderId || '',
      studentMatricule: String(order.studentMatricule || '').trim().toUpperCase(),
      firebaseUid: String(order.firebaseUid || '').trim(),
      studentName: String(order.studentName || 'Étudiant UPGC'),
      amount: Number(order.amount || 200),
      ...(order.quantity ? { quantity: Math.max(1, Math.min(50, Math.floor(Number(order.quantity)))) } : {}),
      paymentMethod: String(order.paymentMethod || 'wave'),
      items: Array.isArray(order.items) ? order.items : [],
      status: 'pending',
      claimed: false,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('recordPendingDexPayOrderAdmin note:', err);
  }
}

export const recordPendingJekoOrderAdmin = recordPendingDexPayOrderAdmin;

async function buildGeneratedMealTicketsServer(
  env: any,
  params: {
    studentName: string;
    canonicalMat: string;
    activeUid: string;
    items: Array<{
      dishId?: string;
      dishName?: string;
      quantity?: number;
      mealType?: 'dejeuner' | 'diner';
      canteenId?: string;
      canteenName?: string;
    }>;
    claimId: string;
    paymentMethod?: string;
    purchaseIso?: string;
  }
): Promise<any[]> {
  const generated: any[] = [];
  const now = new Date();
  const dateStr = getAbidjanDisplayDate(now);
  const timeStr = getAbidjanDisplayTime(now);
  const purchaseIso = params.purchaseIso || now.toISOString();
  const paymentMethod = params.paymentMethod ? String(params.paymentMethod) : undefined;
  for (const item of params.items) {
    const qty = Math.max(1, Math.min(50, Number(item?.quantity || 1)));
    for (let i = 0; i < qty; i++) {
      const randBytes = new Uint32Array(1);
      crypto.getRandomValues(randBytes);
      const sixDigits = 100000 + (randBytes[0] % 900000);
      const serial = `CROUK-2026-${sixDigits}`;
      const signedQr = await signTicketQrPayload(env, {
        tkt: serial,
        mat: params.canonicalMat,
        cnt: item?.canteenId || 'resto-upgc-1',
        dish: item?.dishName || 'Ticket Repas CROU',
        date: dateStr,
        prc: 200,
        ts: Date.now(),
      });
      generated.push({
        id: serial,
        ticketNumber: serial,
        firebaseUid: params.activeUid,
        studentId: params.activeUid,
        studentName: params.studentName,
        studentMatricule: params.canonicalMat,
        canteenId: item?.canteenId || 'resto-upgc-1',
        canteenName: item?.canteenName || 'Restaurant Universitaire 1 - Campus UPGC',
        dishName: item?.dishName || 'Ticket Repas CROU',
        mealType: item?.mealType === 'diner' ? 'diner' : 'dejeuner',
        date: dateStr,
        price: 200,
        status: 'valid',
        qrCodeData: signedQr.qrCodeData,
        qrSignature: signedQr.qrSignature,
        qrVersion: signedQr.qrVersion,
        purchaseTime: timeStr,
        purchaseIso,
        ...(paymentMethod ? { paymentMethod } : {}),
        paymentClaimId: params.claimId,
      });
    }
  }
  return generated;
}

export async function claimAndIssueTicketsServer(
  env: any,
  params: {
    paymentId?: string;
    reference?: string;
    expectedAmount?: number;
    student?: any;
    items?: any[];
    callerFbUser?: { uid: string; email: string; emailVerified?: boolean; displayName: string } | null;
    callerSyncMatricule?: string | null;
    skipLiveJekoCheck?: boolean;
    isWebhookInternal?: boolean;
  }
): Promise<{
  success: boolean;
  alreadyClaimed?: boolean;
  statusCode?: number;
  error?: string;
  generatedTickets?: any[];
  savedTickets?: any[];
  updatedUser?: any;
}> {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const verificationKey = String(params.paymentId || params.reference || '').trim();
  let claimId = sanitizeMatriculeId(verificationKey);

  if (!verificationKey || !claimId) {
    return {
      success: false,
      statusCode: 400,
      error: 'Identifiant de paiement manquant. Aucun ticket généré.',
    };
  }

  // 1. Lire la commande enregistrée dans `dexpay_orders` (ou historique `jeko_orders`)
  let orderCollection: 'dexpay_orders' | 'jeko_orders' = 'dexpay_orders';
  let orderDoc = await vaultGetDoc(env, oauthToken, 'dexpay_orders', claimId);
  if (!orderDoc && params.reference) {
    const byRef = await vaultQueryField(env, oauthToken, 'dexpay_orders', 'reference', String(params.reference), 2);
    if (byRef.length > 0) orderDoc = byRef[0];
  }
  if (!orderDoc && verificationKey) {
    const byPid = await vaultQueryField(env, oauthToken, 'dexpay_orders', 'paymentId', verificationKey, 2);
    if (byPid.length > 0) orderDoc = byPid[0];
  }
  if (!orderDoc && verificationKey) {
    const byClientRef = await vaultQueryField(env, oauthToken, 'dexpay_orders', 'clientReference', verificationKey, 2);
    if (byClientRef.length > 0) orderDoc = byClientRef[0];
  }

  if (!orderDoc) {
    let legacyDoc = await vaultGetDoc(env, oauthToken, 'jeko_orders', claimId);
    if (!legacyDoc && params.reference) {
      const byRef = await vaultQueryField(env, oauthToken, 'jeko_orders', 'reference', String(params.reference), 2);
      if (byRef.length > 0) legacyDoc = byRef[0];
    }
    if (!legacyDoc && verificationKey) {
      const byPid = await vaultQueryField(env, oauthToken, 'jeko_orders', 'paymentId', verificationKey, 2);
      if (byPid.length > 0) legacyDoc = byPid[0];
    }
    if (!legacyDoc && verificationKey) {
      const byClientRef = await vaultQueryField(env, oauthToken, 'jeko_orders', 'clientReference', verificationKey, 2);
      if (byClientRef.length > 0) legacyDoc = byClientRef[0];
    }
    if (legacyDoc) {
      orderDoc = legacyDoc;
      orderCollection = 'jeko_orders';
    }
  }

  // Toujours aligner la clé d'idempotence sur le paymentId canonique de la commande si connu
  if (orderDoc?.data?.paymentId) {
    const canonicalClaimId = sanitizeMatriculeId(String(orderDoc.data.paymentId));
    if (canonicalClaimId) claimId = canonicalClaimId;
  }

  // 2. Vérifier le statut réel du paiement auprès de l'API DexPay (ou Jeko pour anciens ordres)
  let verifiedLiveRaw: any = null;
  if (!params.skipLiveJekoCheck) {
    const primaryLookup = String(orderDoc?.data?.paymentId || verificationKey).trim();
    const orderRef = String(params.reference || orderDoc?.data?.reference || '').trim();
    const hasDexPayCreds = Boolean(String(env?.DEXPAY_API_KEY || '').trim() && String(env?.DEXPAY_API_SECRET || '').trim());
    const isExplicitLegacyJeko = orderCollection === 'jeko_orders' && orderDoc?.data?.gateway !== 'dexpay';

    let live: { status: 'success' | 'pending' | 'failed' | 'error'; raw?: any } = { status: 'error' };
    if (!isExplicitLegacyJeko && hasDexPayCreds) {
      live = await verifyDexPayLiveStatus(env, primaryLookup, orderRef || undefined);
      if (live.status !== 'success' && verificationKey !== primaryLookup) {
        live = await verifyDexPayLiveStatus(env, verificationKey, orderRef || undefined);
      }
      if (live.status !== 'success' && orderRef && orderRef !== verificationKey && orderRef !== primaryLookup) {
        live = await verifyDexPayLiveStatus(env, orderRef, orderRef);
      }
    }

    if (live.status !== 'success' && isExplicitLegacyJeko) {
      live = await verifyJekoLiveStatus(env, primaryLookup);
      if (live.status !== 'success' && verificationKey !== primaryLookup) {
        live = await verifyJekoLiveStatus(env, verificationKey);
      }
    }

    if (live.status !== 'success') {
      return {
        success: false,
        statusCode: 402,
        error:
          live.status === 'failed'
            ? 'Le paiement a été refusé ou annulé sur DexPay. Aucun ticket généré.'
            : "Le paiement n'est pas encore confirmé par DexPay (Wave / Mobile Money). Aucun ticket généré tant que le règlement n'est pas effectué.",
      };
    }
    verifiedLiveRaw = live.raw || null;
    const liveObj = extractDexPaySessionObject(verifiedLiveRaw);
    const liveCurrency = String(
      liveObj?.currency || verifiedLiveRaw?.currency || verifiedLiveRaw?.transaction?.amount?.currency || ''
    ).toUpperCase();
    if (liveCurrency && liveCurrency !== 'XOF') {
      return {
        success: false,
        statusCode: 403,
        error: 'Devise de paiement non autorisée pour les tickets CROU.',
      };
    }
  }

  // 3. Résoudre l'étudiant cible (Firebase UID, syncToken, orderDoc ou payload)
  const inputMat = String(
    params.callerSyncMatricule ||
      params.student?.matricule ||
      orderDoc?.data?.studentMatricule ||
      (params.callerFbUser ? `FB-${params.callerFbUser.uid.slice(0, 8).toUpperCase()}` : '')
  )
    .trim()
    .toUpperCase();

  let studentDoc: { docId: string; data: Record<string, any> } | null = null;
  if (params.callerFbUser?.uid) {
    const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', params.callerFbUser.uid, 2);
    if (byUid.length > 0) studentDoc = byUid[0];
  }
  if (!studentDoc && orderDoc?.data?.firebaseUid && isRealFbUid(orderDoc.data.firebaseUid)) {
    const byOrderUid = await vaultQueryField(
      env,
      oauthToken,
      'students',
      'firebaseUid',
      String(orderDoc.data.firebaseUid),
      2
    );
    if (byOrderUid.length > 0) studentDoc = byOrderUid[0];
  }
  if (!studentDoc && inputMat) {
    const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, inputMat);
    if (resolved.studentDoc) studentDoc = resolved.studentDoc;
  }

  const canonicalMat = String(
    studentDoc?.data?.matricule || inputMat || (params.callerFbUser ? `FB-${params.callerFbUser.uid.slice(0, 8).toUpperCase()}` : 'UPGC-ETUDIANT')
  )
    .trim()
    .toUpperCase();

  // Vérifier que le demandeur HTTP possède bien la commande Jeko si liée à un compte précis
  if (!params.isWebhookInternal && orderDoc?.data) {
    const orderUid = String(orderDoc.data.firebaseUid || '').trim();
    const orderMat = String(orderDoc.data.studentMatricule || '').trim().toUpperCase();
    const callerUid = String(params.callerFbUser?.uid || '').trim();
    const callerMat = String(params.callerSyncMatricule || studentDoc?.data?.matricule || '').trim().toUpperCase();
    const uidConflict = isRealFbUid(orderUid, orderMat) && callerUid && orderUid !== callerUid;
    const matConflict = Boolean(orderMat) && !orderMat.startsWith('FB-') && Boolean(callerMat) && !callerMat.startsWith('FB-') && normMat(orderMat) !== normMat(callerMat);
    if (uidConflict || matConflict) {
      return {
        success: false,
        statusCode: 403,
        error: 'Ce paiement appartient à un autre compte étudiant.',
      };
    }
  }
  const studentDocId = studentDoc?.docId || sanitizeMatriculeId(canonicalMat);
  const resolvedUid = String(
    params.callerFbUser?.uid ||
      studentDoc?.data?.firebaseUid ||
      orderDoc?.data?.firebaseUid ||
      studentDoc?.data?.uid ||
      canonicalMat
  );
  const resolvedName = String(
    studentDoc?.data?.displayName ||
      params.student?.displayName ||
      params.callerFbUser?.displayName ||
      orderDoc?.data?.studentName ||
      `Étudiant ${canonicalMat}`
  );
  const resolvedEmail = String(
    studentDoc?.data?.email ||
      params.callerFbUser?.email ||
      params.student?.email ||
      `${canonicalMat.toLowerCase()}@upgc.ci`
  );

  // 4. Vérifier idempotence dans `payment_claims/{claimId}`
  const existingClaim = await vaultGetDoc(env, oauthToken, 'payment_claims', claimId);
  if (existingClaim) {
    const reconciled = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(resolvedUid, canonicalMat) ? resolvedUid : null,
    });
    const safeUser = {
      ...(studentDoc?.data || params.student || {}),
      uid: studentDoc?.data?.uid || resolvedUid,
      ...(isRealFbUid(resolvedUid, canonicalMat) ? { firebaseUid: resolvedUid } : {}),
      matricule: canonicalMat,
      displayName: resolvedName,
      email: resolvedEmail,
      role: studentDoc?.data?.role || 'student',
      savedTickets: reconciled,
    };
    delete (safeUser as any).passwordHash;
    return {
      success: true,
      alreadyClaimed: true,
      savedTickets: reconciled,
      updatedUser: safeUser,
    };
  }

  const liveGrossFcfa = computePaidGrossFcfaFromLive(verifiedLiveRaw);
  const orderAmountFcfa = Number(orderDoc?.data?.amount || 0);
  const orderQty = Number(orderDoc?.data?.quantity || 0);
  const effectiveGrossFcfa = liveGrossFcfa > 0 ? liveGrossFcfa : (orderAmountFcfa > 0 ? orderAmountFcfa : 0);

  let maxPaidTickets = 1;
  if (effectiveGrossFcfa > 0) {
    maxPaidTickets = Math.max(
      effectiveGrossFcfa >= 200 ? 1 : 0,
      Math.floor((effectiveGrossFcfa * 0.970225 + 2) / 200)
    );
  } else if (orderQty > 0) {
    maxPaidTickets = Math.max(1, Math.floor(orderQty));
  }
  if (orderQty > 0) {
    maxPaidTickets = Math.min(maxPaidTickets, Math.floor(orderQty));
  }
  maxPaidTickets = Math.max(0, Math.min(50, maxPaidTickets));

  if (maxPaidTickets <= 0) {
    return {
      success: false,
      statusCode: 402,
      error: 'Montant réglé insuffisant pour générer un ticket repas (200 FCFA min).',
    };
  }

  const sourceItems =
    Array.isArray(orderDoc?.data?.items) && orderDoc!.data.items.length > 0
      ? orderDoc!.data.items
      : Array.isArray(params.items) && params.items.length > 0
      ? params.items
      : [];
  const resolvedItems = clampClaimItemsToBudget(sourceItems, maxPaidTickets);

  const expectedAmt = effectiveGrossFcfa > 0 ? effectiveGrossFcfa : Math.max(200, maxPaidTickets * 200);
  const hasItems = resolvedItems.length > 0;
  const nowIso = new Date().toISOString();
  const resolvedPayMethod = String(orderDoc?.data?.paymentMethod || 'wave').trim() || 'wave';
  const resolvedCanteenName = String(
    resolvedItems[0]?.canteenName || 'Restaurant Universitaire 1 - Campus UPGC'
  );

  const generatedTickets = hasItems
    ? await buildGeneratedMealTicketsServer(env, {
        studentName: resolvedName,
        canonicalMat,
        activeUid: resolvedUid,
        items: resolvedItems,
        claimId,
        paymentMethod: resolvedPayMethod,
        purchaseIso: nowIso,
      })
    : [];

  const existingTickets = await collectAndReconcileStudentTickets({
    env,
    oauthToken,
    studentDoc,
    canonicalMatricule: canonicalMat,
    fbUid: isRealFbUid(resolvedUid, canonicalMat) ? resolvedUid : null,
  });

  const allTickets = hasItems
    ? deduplicateTicketsServer([...generatedTickets, ...existingTickets])
    : existingTickets;

  const currentBalance = Number(studentDoc?.data?.balance ?? params.student?.balance ?? 0);
  const nextBalance = hasItems ? currentBalance : currentBalance + (maxPaidTickets * 200);

  const claimPayload = {
    paymentId: verificationKey,
    reference: String(params.reference || orderDoc?.data?.reference || verificationKey),
    firebaseUid: resolvedUid,
    studentMatricule: canonicalMat,
    studentName: resolvedName,
    amount: expectedAmt,
    paymentMethod: resolvedPayMethod,
    canteenName: resolvedCanteenName,
    items: resolvedItems,
    claimedAt: nowIso,
    issuedTicketNumbers: generatedTickets.map((t) => t.ticketNumber),
    source: 'worker_claim_server',
  };

  const studentPatch: Record<string, any> = {
    uid: studentDoc?.data?.uid || resolvedUid,
    ...(isRealFbUid(resolvedUid, canonicalMat) ? { firebaseUid: resolvedUid } : {}),
    matricule: canonicalMat,
    displayName: resolvedName,
    email: resolvedEmail,
    role: studentDoc?.data?.role || 'student',
    university: studentDoc?.data?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus: studentDoc?.data?.campus || params.student?.campus || 'Campus UPGC Korhogo',
    ...(studentDoc?.data?.phone || params.student?.phone
      ? { phone: studentDoc?.data?.phone || params.student?.phone }
      : {}),
    balance: nextBalance,
    savedTickets: compactStudentProfileTickets(allTickets),
    lastClaimId: claimId,
    lastOrder: nowIso,
    lastSync: nowIso,
    ...(studentDoc ? {} : { createdAt: nowIso, isBlocked: false, pinFails: 0 }),
  };

  const ops: VaultCommitOp[] = [
    {
      type: 'put',
      col: 'payment_claims',
      docId: claimId,
      data: claimPayload,
      ifNotExists: true,
    },
    ...generatedTickets.map((t): VaultCommitOp => ({
      type: 'put',
      col: 'tickets',
      docId: String(t.ticketNumber),
      data: sanitizeMealTicketForFirestore(t),
      ifNotExists: true,
    })),
    {
      type: 'put',
      col: 'students',
      docId: studentDocId,
      data: studentPatch,
      merge: Boolean(studentDoc),
    },
    {
      type: 'put',
      col: 'student_directory',
      docId: sanitizeMatriculeId(canonicalMat),
      data: {
        matricule: canonicalMat,
        displayName: resolvedName,
        campus: studentPatch.campus,
        firebaseUid: resolvedUid,
        updatedAt: nowIso,
      },
    },
  ];

  try {
    await vaultCommit(env, ops);
  } catch (err: any) {
    if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
      const reconciled = await collectAndReconcileStudentTickets({
        env,
        oauthToken,
        studentDoc,
        canonicalMatricule: canonicalMat,
        fbUid: isRealFbUid(resolvedUid, canonicalMat) ? resolvedUid : null,
      });
      return {
        success: true,
        alreadyClaimed: true,
        savedTickets: reconciled,
        updatedUser: {
          ...(studentDoc?.data || params.student || {}),
          matricule: canonicalMat,
          displayName: resolvedName,
          email: resolvedEmail,
          savedTickets: reconciled,
        },
      };
    }
    return {
      success: false,
      statusCode: 500,
      error: err?.message || "Erreur serveur lors de l'émission.",
    };
  }

  await Promise.allSettled([
    vaultPutDoc(env, orderCollection, claimId, {
      gateway: orderCollection === 'jeko_orders' ? 'jeko' : 'dexpay',
      paymentId: verificationKey,
      reference: String(params.reference || orderDoc?.data?.reference || verificationKey),
      studentMatricule: canonicalMat,
      firebaseUid: resolvedUid,
      studentName: resolvedName,
      amount: expectedAmt,
      items: resolvedItems,
      status: 'success',
      claimed: true,
      claimedAt: nowIso,
      issuedTicketNumbers: generatedTickets.map((t) => t.ticketNumber),
    }),
    generatedTickets.length > 0
      ? updateDailyLedgerOnSaleServer(env, oauthToken, generatedTickets.length, 200, {
          saleKey: `claim:${claimId}`,
          isAdminGrant: false,
        })
      : Promise.resolve(),
    emitLiveEvents(env, [
      {
        scope: 'student',
        matricule: canonicalMat,
        event: 'ticket:issued',
        payload: {
          count: generatedTickets.length,
          ticketNumbers: generatedTickets.map((t) => t.ticketNumber),
          source: orderCollection === 'jeko_orders' ? 'jeko_payment' : 'dexpay_payment',
        },
      },
      {
        scope: 'admin',
        event: 'sale:new',
        versionChannel: 'ledger',
        payload: {
          matricule: canonicalMat,
          studentName: resolvedName,
          count: generatedTickets.length,
          amount: expectedAmt,
        },
      },
      {
        scope: 'admin',
        event: 'students:updated',
        versionChannel: 'students',
        payload: { matricule: canonicalMat },
      },
    ]),
    generatedTickets.length > 0 && resolvedEmail
      ? sendPaymentReceiptEmail(env, {
          toEmail: resolvedEmail,
          toName: resolvedName,
          matricule: canonicalMat,
          ticketCount: generatedTickets.length,
          amountFcfa: expectedAmt,
          reference: String(params.reference || orderDoc?.data?.reference || verificationKey),
          ticketNumbers: generatedTickets.map((t) => String(t.ticketNumber || '')).filter(Boolean),
        })
      : Promise.resolve(),
  ]);

  const updatedUser: Record<string, any> = {
    ...(studentDoc?.data || params.student || {}),
    ...studentPatch,
  };
  delete updatedUser.passwordHash;

  return {
    success: true,
    generatedTickets,
    savedTickets: allTickets,
    updatedUser,
  };
}

export async function processDexPayWebhookServer(env: any, body: any): Promise<void> {
  try {
    if (!body || typeof body !== 'object') return;
    if (isPaymentPayloadFailed(body)) {
      return;
    }

    const sessionObj = extractDexPaySessionObject(body);
    const sessionId = String(
      sessionObj.id ||
        sessionObj.session_id ||
        sessionObj.checkout_session_id ||
        sessionObj.checkoutSessionId ||
        body.session_id ||
        body.checkout_session_id ||
        body.checkoutSessionId ||
        body.id ||
        body.data?.id ||
        ''
    ).trim();

    const reference = String(
      sessionObj.reference ||
        body.reference ||
        body.data?.reference ||
        body.metadata?.reference ||
        ''
    ).trim();

    if (!sessionId && !reference) return;

    await claimAndIssueTicketsServer(env, {
      paymentId: sessionId || reference,
      reference: reference || sessionId,
      isWebhookInternal: true,
    });
  } catch (err) {
    console.warn('processDexPayWebhookServer note:', err);
  }
}

export async function processJekoWebhookServer(env: any, body: any): Promise<void> {
  try {
    if (!body || typeof body !== 'object') return;
    const expectedStoreId = String(env?.JEKO_STORE_ID || '').trim();
    const incomingStoreId = String(body.storeId || body.data?.storeId || '').trim();
    if (expectedStoreId && incomingStoreId && incomingStoreId !== expectedStoreId) {
      console.warn('Webhook Jeko ignoré : storeId non correspondant.');
      return;
    }
    if (isPaymentPayloadFailed(body)) {
      return;
    }

    const paymentRequestId = String(
      body.paymentRequestId ||
        body.payment_request_id ||
        body.paymentRequest?.id ||
        body.data?.paymentRequestId ||
        body.data?.payment_request_id ||
        ''
    ).trim();
    const entityId = String(body.id || body.data?.id || '').trim();
    const reference = String(
      body.reference ||
        body.transactionDetails?.reference ||
        body.paymentRequest?.reference ||
        body.data?.reference ||
        body.data?.transactionDetails?.reference ||
        ''
    ).trim();

    const paymentId = paymentRequestId || entityId;
    if (!paymentId && !reference) return;

    await claimAndIssueTicketsServer(env, {
      paymentId: paymentId || reference,
      reference: reference || paymentId,
      isWebhookInternal: true,
    });
  } catch (err) {
    console.warn('processJekoWebhookServer note:', err);
  }
}

async function handleAdminLoginPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'login'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const cleanUser = String(body?.username || '').trim().toLowerCase();
    const cleanPass = String(body?.password || '').trim();

    const allowedUsers = String(env?.ADMIN_USERS || 'crouk_admin,admin')
      .split(',')
      .map((u: string) => u.trim().toLowerCase())
      .filter(Boolean);
    const isUserValid = allowedUsers.includes(cleanUser);

    const configuredSecrets = String(env?.ADMIN_PASSWORDS || env?.ADMIN_PASSWORD_HASH || '')
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean);

    if (configuredSecrets.length === 0) {
      return jsonResponse(
        { success: false, error: 'Authentification administrateur temporairement indisponible.' },
        503
      );
    }

    let isPassValid = false;
    for (const entry of configuredSecrets) {
      if (await verifySecretEntry(cleanPass, entry)) {
        isPassValid = true;
        break;
      }
    }

    if (!isUserValid || !isPassValid) {
      return jsonResponse(
        { success: false, error: 'Identifiant ou mot de passe administrateur incorrect.' },
        401
      );
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const pvState = await isPassvoice2faEnforced(env, oauthToken);
    if (pvState.enforced) {
      const pending2faToken = await signPendingPassvoiceToken(env, {
        username: cleanUser,
        email: 'crouk_admin@upgc.ci',
        uid: 'admin_crouk_korhogo',
        authMethod: 'password',
        externalUserId: pvState.externalUserId,
      });
      return jsonResponse({
        success: true,
        requiresPassvoice2fa: true,
        pending2faToken,
        externalUserId: pvState.externalUserId,
        authMethod: 'password',
        userPreview: {
          displayName: 'Direction CROU Korhogo (UPGC)',
          email: 'crouk_admin@upgc.ci',
        },
      });
    }

    const adminToken = await signAdminToken(env, cleanUser);
    return jsonResponse({
      success: true,
      adminToken,
      user: {
        uid: 'admin_crouk_korhogo',
        email: 'crouk_admin@upgc.ci',
        displayName: 'Direction CROU Korhogo (UPGC)',
        role: 'admin',
        balance: 100000,
        savedTickets: [],
        campus: 'Direction CROUK - UPGC Korhogo',
        university: 'Université Peleforo Gbon Coulibaly (UPGC)',
        createdAt: new Date().toISOString(),
      },
    });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur admin.' }, 500);
  }
}

async function handlePaymentsClaimPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'purchase');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const paymentId = String(body?.paymentId || '').trim();
    const reference = String(body?.reference || '').trim();
    const syncTokenInput = String(body?.syncToken || '').trim();
    const authHeader = request.headers.get('Authorization') || '';

    const oauthToken = await getServiceAccountTokenOptional(env);
    let callerFbUser: { uid: string; email: string; emailVerified: boolean; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
      if (isTrustedFbUser(fb)) callerFbUser = fb;
    }

    let callerSyncMatricule: string | null = null;
    if (syncTokenInput) {
      const activeSync = await verifyActiveSyncSession(env, oauthToken, syncTokenInput);
      if (activeSync) callerSyncMatricule = activeSync.matricule;
    }

    if (!callerFbUser && !callerSyncMatricule) {
      return jsonResponse({ success: false, error: 'Authentification requise pour valider ce paiement.' }, 401);
    }

    const res = await claimAndIssueTicketsServer(env, {
      paymentId,
      reference,
      expectedAmount: body?.expectedAmount,
      student: body?.student,
      items: body?.items,
      callerFbUser,
      callerSyncMatricule,
    });

    return jsonResponse(res, res.statusCode || (res.success ? 200 : 400));
  } catch (err: any) {
    console.error('handlePaymentsClaimPost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

function normalizeTicketSerialInput(rawInput: string, matricule?: string): {
  cleanTicketNo: string;
  qrMat: string;
} {
  let cleanTicketNo = (rawInput || '').trim();
  let cleanMat = (matricule || '').trim().toUpperCase();

  if (cleanTicketNo.startsWith('{') || cleanTicketNo.includes('"tkt"') || cleanTicketNo.includes('"app"')) {
    try {
      const parsed = JSON.parse(cleanTicketNo);
      if (parsed.tkt || parsed.ticketNumber) cleanTicketNo = String(parsed.tkt || parsed.ticketNumber);
      if (parsed.mat || parsed.studentMatricule) cleanMat = String(parsed.mat || parsed.studentMatricule).toUpperCase();
    } catch {
      const matchTkt = cleanTicketNo.match(/"tkt"\s*:\s*"([^"]+)"/);
      if (matchTkt) cleanTicketNo = matchTkt[1];
      const matchMat = cleanTicketNo.match(/"mat"\s*:\s*"([^"]+)"/);
      if (matchMat) cleanMat = matchMat[1].toUpperCase();
    }
  }

  if (cleanTicketNo.includes('tkt=')) {
    const matchTkt = cleanTicketNo.match(/tkt=([A-Za-z0-9-_]+)/);
    if (matchTkt) cleanTicketNo = matchTkt[1];
    const matchMat = cleanTicketNo.match(/mat=([A-Za-z0-9-_]+)/);
    if (matchMat && !cleanMat) cleanMat = matchMat[1].toUpperCase();
  }

  const serialMatch = cleanTicketNo.match(/CROUK-\d{4}-\d{6}/i);
  if (serialMatch) {
    cleanTicketNo = serialMatch[0].toUpperCase();
  } else if (/^\d{6}$/.test(cleanTicketNo)) {
    cleanTicketNo = `CROUK-2026-${cleanTicketNo}`;
  }

  return { cleanTicketNo: cleanTicketNo.trim(), qrMat: cleanMat };
}

async function handleTicketLiveQrPost(request: Request, env: any): Promise<Response> {
  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const ticketNumberInput = String(body?.ticketNumber || '').trim().toUpperCase();
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    const syncTokenInput = String(body?.syncToken || '').trim();

    if (!ticketNumberInput) {
      return jsonResponse({ success: false, error: 'Numéro de ticket manquant.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    let fbUser: { uid: string; email: string; emailVerified: boolean; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
      if (isTrustedFbUser(fb)) fbUser = fb;
    }
    const verifiedSync = syncTokenInput ? await verifyActiveSyncSession(env, oauthToken, syncTokenInput) : null;

    if (!fbUser && !verifiedSync) {
      return jsonResponse({ success: false, error: 'Connexion requise pour afficher le ticket.' }, 401);
    }

    let callerDoc: { docId: string; data: Record<string, any> } | null = null;

    if (fbUser) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
      if (byUid.length > 0) callerDoc = byUid[0];
      if (!callerDoc && fbUser.emailVerified && fbUser.email) {
        const byEmail = await findStudentByEmailAdmin(env, oauthToken, fbUser.email);
        if (byEmail && (!byEmail.data.firebaseUid || byEmail.data.firebaseUid === fbUser.uid)) {
          callerDoc = byEmail;
        }
      }
    }

    if (!callerDoc && verifiedSync) {
      callerDoc = verifiedSync.studentDoc;
    }

    const callerMat = String(
      callerDoc?.data?.matricule ||
        verifiedSync?.matricule ||
        (fbUser ? `FB-${fbUser.uid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}` : '')
    )
      .trim()
      .toUpperCase();

    if (!callerMat) {
      return jsonResponse({ success: false, error: 'Profil étudiant introuvable.' }, 404);
    }

    const blocked = await rateLimit(env, request, 'ticketView', callerMat);
    if (blocked) return blocked;

    if (callerDoc?.data?.isBlocked) {
      return jsonResponse({ success: false, error: 'Ce compte est bloqué.' }, 403);
    }

    const existingScan = await vaultGetDoc(env, oauthToken, 'ticket_scans', ticketNumberInput);
    if (existingScan) {
      return jsonResponse({ success: false, error: 'Ce ticket a déjà été scanné.' }, 409);
    }

    const savedTickets: any[] = Array.isArray(callerDoc?.data?.savedTickets) ? callerDoc!.data.savedTickets : [];
    let matchedTicket = savedTickets.find(
      (t) => String(t?.ticketNumber || '').trim().toUpperCase() === ticketNumberInput
    );

    if (!matchedTicket) {
      const serverTicketDoc = await vaultGetDoc(env, oauthToken, 'tickets', ticketNumberInput);
      if (serverTicketDoc) {
        const ownerMat = String(serverTicketDoc.data.studentMatricule || serverTicketDoc.data.studentId || '').toUpperCase();
        const sameUid = Boolean(fbUser?.uid && serverTicketDoc.data.firebaseUid && String(serverTicketDoc.data.firebaseUid) === fbUser.uid);
        if (sameUid || normMat(ownerMat) === normMat(callerMat)) {
          matchedTicket = serverTicketDoc.data;
        }
      }
    }

    if (!matchedTicket) {
      return jsonResponse({ success: false, error: 'Ticket non trouvé pour cet étudiant.' }, 404);
    }
    if (matchedTicket.status === 'used') {
      return jsonResponse({ success: false, error: 'Ticket déjà utilisé.' }, 409);
    }

    const live = await signLiveTicketQrPayload(env, {
      tkt: ticketNumberInput,
      mat: String(matchedTicket.studentMatricule || callerMat),
      cnt: String(matchedTicket.canteenId || 'resto-upgc-1'),
    });

    return jsonResponse({ success: true, ...live });
  } catch (err: any) {
    console.error('handleTicketLiveQrPost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur lors de la préparation du ticket.' }, 500);
  }
}

async function handleValidateTicketPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'validate');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse(
        { status: 'invalid', message: adminCheck.message || 'Accès réservé aux contrôleurs CROU.' },
        adminCheck.status || 401
      );
    }

    const body: any = await request.json().catch(() => null);
    let rawInput = String(body?.rawInput || body?.ticketNumber || '').trim();
    let matriculeInput = String(body?.matricule || '').trim();

    let badgeMat = String(body?.badgeMatricule || '').trim().toUpperCase();
    let nfcUid = String(body?.nfcUid || '').trim().toUpperCase().replace(/[^A-Z0-9:_-]/g, '');
    if (!nfcUid && /^NFCUID:/i.test(rawInput)) {
      nfcUid = rawInput.replace(/^NFCUID:/i, '').trim().toUpperCase().replace(/[^A-Z0-9:_-]/g, '');
    }
    if (!badgeMat && rawInput) {
      const matPrefixMatch = rawInput.match(/^(?:MAT|BADGE)\s*[:=]\s*([A-Z0-9-]{4,24})$/i);
      if (matPrefixMatch) {
        badgeMat = matPrefixMatch[1].toUpperCase();
      } else if (rawInput.startsWith('{') && rawInput.includes('"badge"')) {
        try {
          const parsed = JSON.parse(rawInput);
          if (parsed?.type === 'badge' && (parsed.mat || parsed.matricule)) {
            badgeMat = String(parsed.mat || parsed.matricule).trim().toUpperCase();
          }
        } catch {}
      } else if (rawInput.includes('badge_mat=')) {
        const m = rawInput.match(/badge_mat=([A-Za-z0-9-_]+)/);
        if (m) badgeMat = m[1].trim().toUpperCase();
      }
    }

    if (!badgeMat && nfcUid && !/CROUK-\d{4}-\d{6}/i.test(rawInput)) {
      const nfcMatches = await vaultQueryField(env, oauthToken, 'students', 'nfcTagId', nfcUid, 3);
      if (nfcMatches.length > 0 && nfcMatches[0]?.data?.matricule) {
        badgeMat = String(nfcMatches[0].data.matricule).trim().toUpperCase();
      } else {
        return jsonResponse({
          status: 'invalid',
          message: `Carte NFC non enregistrée (${nfcUid}). L’étudiant doit associer sa carte dans son Profil.`,
        });
      }
    }

    if (badgeMat && !/CROUK-\d{4}-\d{6}/i.test(rawInput)) {
      const badgeResolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, badgeMat);
      if (!badgeResolved.studentDoc) {
        return jsonResponse({
          status: 'invalid',
          message: `Badge NFC non reconnu (${badgeMat}). Aucun compte étudiant UPGC associé.`,
        });
      }

      const stData = badgeResolved.studentDoc.data || {};
      const stCoords = {
        displayName: String(stData.displayName || 'Étudiant UPGC'),
        matricule: String(stData.matricule || badgeMat),
        email: String(stData.email || ''),
        phone: String(stData.phone || ''),
        campus: String(stData.campus || badgeResolved.dirDoc?.data?.campus || 'Campus UPGC Korhogo'),
        university: String(stData.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
        photoURL: String(stData.photoURL || ''),
        authProvider: String(stData.authProvider || ''),
      };

      const waveCodeFromScan = String(body?.waveSessionCode || '').trim().toUpperCase();
      if (stData.isBlocked) {
        if (waveCodeFromScan) {
          await callLiveHubP2p(env, '/p2p/commit-entry', 'POST', {
            sessionCode: waveCodeFromScan,
            entry: {
              rank: 0,
              matricule: stCoords.matricule,
              displayName: stCoords.displayName,
              photoURL: stCoords.photoURL || undefined,
              status: 'blocked',
              message: 'Compte bloqué',
              source: 'nfc',
              gpsVerified: true,
              validatedAt: getAbidjanDisplayTime(),
            },
          }).catch(() => {});
        }
        await logFraudServer(env, {
          matricule: stCoords.matricule,
          studentName: stCoords.displayName,
          ticketNumber: 'BADGE-NFC',
          reason: 'Badge NFC présenté pour un compte bloqué (PIN)',
          severity: 'critical',
        });
        return jsonResponse({
          status: 'fraud_detected',
          studentCoordinates: stCoords,
          message: `Compte bloqué pour ${stCoords.displayName} (${stCoords.matricule}). Présentez-vous au guichet CROU.`,
        });
      }

      const savedList: any[] = Array.isArray(stData.savedTickets) ? stData.savedTickets : [];
      const activeCandidates = savedList.filter(
        (t) => t && t.status === 'valid' && typeof t.ticketNumber === 'string' && t.ticketNumber.trim()
      );
      let chosenTicketNo = '';
      for (const cand of activeCandidates) {
        const cleanCand = String(cand.ticketNumber).trim().toUpperCase();
        const alreadyScanned = await vaultGetDoc(env, oauthToken, 'ticket_scans', cleanCand);
        if (!alreadyScanned) {
          chosenTicketNo = cleanCand;
          break;
        }
      }

      if (!chosenTicketNo) {
        if (waveCodeFromScan) {
          await callLiveHubP2p(env, '/p2p/commit-entry', 'POST', {
            sessionCode: waveCodeFromScan,
            entry: {
              rank: 0,
              matricule: stCoords.matricule,
              displayName: stCoords.displayName,
              photoURL: stCoords.photoURL || undefined,
              status: 'no_ticket',
              message: 'Sans ticket',
              source: 'nfc',
              gpsVerified: true,
              validatedAt: getAbidjanDisplayTime(),
            },
          }).catch(() => {});
        }
        await emitLiveEvent(env, {
          scope: 'student',
          matricule: stCoords.matricule,
          event: 'turnstile:p2p-error',
          payload: {
            status: 'invalid',
            message: 'Aucun ticket repas actif disponible sur votre compte.',
          },
        }).catch(() => {});
        return jsonResponse({
          status: 'invalid',
          studentCoordinates: stCoords,
          message: `Pass reconnu (${stCoords.displayName} · ${stCoords.matricule}), mais aucun ticket repas actif disponible.`,
        });
      }

      rawInput = chosenTicketNo;
      matriculeInput = stCoords.matricule;
    }

    if (!rawInput) {
      return jsonResponse({ status: 'invalid', message: 'Numéro de ticket ou QR code manquant.' }, 400);
    }

    const qrCheck = await verifyTicketQrPayload(env, rawInput, matriculeInput);
    const { cleanTicketNo, qrMat } = qrCheck;

    // A0. Signature invalide / altérée -> Rejet immédiat
    if (qrCheck.tampered) {
      await logFraudServer(env, {
        matricule: qrMat || 'INCONNU',
        studentName: 'Tentative falsifiée',
        ticketNumber: cleanTicketNo || 'INCONNU',
        reason: 'QR code invalide ou modifié',
        severity: 'critical',
      });
      return jsonResponse(
        {
          status: 'fraud_detected',
          qrSigned: false,
          message: 'QR code invalide. Passage refusé.',
        },
        403
      );
    }

    // A0-bis. QR expiré
    if (qrCheck.expired) {
      await logFraudServer(env, {
        matricule: qrMat || 'INCONNU',
        studentName: 'QR expiré',
        ticketNumber: cleanTicketNo || 'INCONNU',
        reason: 'QR code expiré présenté au lecteur',
        severity: 'critical',
      });
      return jsonResponse(
        {
          status: 'fraud_detected',
          qrExpired: true,
          qrSigned: false,
          message:
            "Ce QR code a expiré. Demandez à l'étudiant de rouvrir son ticket dans l'application.",
        },
        403
      );
    }

    // A. Vérifier le verrou anti-double scan `ticket_scans/{cleanTicketNo}`
    const existingScan = await vaultGetDoc(env, oauthToken, 'ticket_scans', cleanTicketNo);
    if (existingScan) {
      const scanOwnerMat = String(existingScan.data.studentMatricule || qrMat || '');
      const ownerResolved = scanOwnerMat
        ? await resolveStudentDocByMatriculeAdmin(env, oauthToken, scanOwnerMat)
        : { studentDoc: null, dirDoc: null };
      const ownerData = ownerResolved.studentDoc?.data || {};
      const studentCoordinates = {
        displayName: String(ownerData.displayName || existingScan.data.studentName || 'Étudiant UPGC'),
        matricule: String(ownerData.matricule || scanOwnerMat || 'INCONNU'),
        email: String(ownerData.email || ''),
        phone: String(ownerData.phone || ''),
        campus: String(ownerData.campus || ownerResolved.dirDoc?.data?.campus || 'Campus UPGC Korhogo'),
        university: String(ownerData.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
        photoURL: String(ownerData.photoURL || ''),
        authProvider: String(ownerData.authProvider || ''),
      };

      await logFraudServer(env, {
        matricule: studentCoordinates.matricule,
        studentName: studentCoordinates.displayName,
        ticketNumber: cleanTicketNo,
        reason: `Double scan bloqué par verrou serveur (déjà scanné à ${existingScan.data.scannedTime || 'service précédent'})`,
        severity: 'critical',
      });

      return jsonResponse({
        status: 'used',
        ticket: {
          id: existingScan.data.ticketId || cleanTicketNo,
          ticketNumber: cleanTicketNo,
          studentId: studentCoordinates.matricule,
          studentMatricule: studentCoordinates.matricule,
          studentName: studentCoordinates.displayName,
          canteenId: 'resto-upgc-1',
          canteenName: 'Restaurant Universitaire UPGC',
          dishName: existingScan.data.dishName || 'Ticket Repas CROU',
          mealType: 'dejeuner',
          date: getAbidjanDisplayDate(),
          price: 200,
          status: 'used',
          qrCodeData: cleanTicketNo,
          purchaseTime: '',
          usedTime: existingScan.data.scannedTime || 'Déjà consommé',
        },
        studentCoordinates,
        message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${existingScan.data.scannedTime || 'service précédent'} par ${studentCoordinates.displayName} !`,
      });
    }

    // B. Rechercher le ticket dans `tickets/` et `students/`
    let serverTicketDoc = await vaultGetDoc(env, oauthToken, 'tickets', cleanTicketNo);
    if (!serverTicketDoc) {
      const byNum = await vaultQueryField(env, oauthToken, 'tickets', 'ticketNumber', cleanTicketNo, 2);
      if (byNum.length > 0) serverTicketDoc = byNum[0];
    }

    let serverTicket: Record<string, any> | null = serverTicketDoc?.data || null;
    let ownerResolved = qrMat
      ? await resolveStudentDocByMatriculeAdmin(env, oauthToken, qrMat)
      : { studentDoc: null, dirDoc: null };

    if (!serverTicket && ownerResolved.studentDoc && Array.isArray(ownerResolved.studentDoc.data.savedTickets)) {
      const found = ownerResolved.studentDoc.data.savedTickets.find(
        (t: any) =>
          String(t?.ticketNumber || '').toUpperCase() === cleanTicketNo ||
          String(t?.id || '') === cleanTicketNo
      );
      if (found) serverTicket = found;
    }

    // Fallback ciblé SQLite dans students si le ticket n'a pas encore son document miroir dans tickets/
    if (!serverTicket && cleanTicketNo) {
      const hit = await vaultFindStudentByTicketSerial(env, oauthToken, cleanTicketNo);
      if (hit.ticket && hit.doc) {
        serverTicket = hit.ticket;
        ownerResolved = { studentDoc: hit.doc, dirDoc: null };
      }
    }

    if (!serverTicket) {
      await logFraudServer(env, {
        matricule: qrMat || 'INCONNU',
        studentName: ownerResolved.studentDoc?.data?.displayName || 'Non répertorié',
        ticketNumber: cleanTicketNo,
        reason: 'Ticket inexistant ou introuvable',
        severity: 'critical',
      });
      return jsonResponse({
        status: 'invalid',
        message: `Ticket introuvable (${cleanTicketNo}). Aucune trace valide enregistrée.`,
      });
    }

    const canonicalSerial = String(serverTicket.ticketNumber || cleanTicketNo).toUpperCase();
    const ownerMat = String(serverTicket.studentMatricule || qrMat || '').trim().toUpperCase();

    if (
      !ownerResolved.studentDoc ||
      (ownerMat && normMat(ownerResolved.studentDoc.data.matricule || ownerResolved.studentDoc.docId) !== normMat(ownerMat))
    ) {
      if (ownerMat) {
        ownerResolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, ownerMat);
      } else if (serverTicket.firebaseUid && isRealFbUid(serverTicket.firebaseUid)) {
        const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', String(serverTicket.firebaseUid), 1);
        if (byUid.length > 0) ownerResolved = { studentDoc: byUid[0], dirDoc: null };
      }
    }

    const ownerData = ownerResolved.studentDoc?.data || {};
    const studentCoordinates = {
      displayName: String(ownerData.displayName || serverTicket.studentName || 'Étudiant UPGC'),
      matricule: String(ownerData.matricule || ownerMat || 'INCONNU'),
      email: String(ownerData.email || ''),
      phone: String(ownerData.phone || ''),
      campus: String(ownerData.campus || ownerResolved.dirDoc?.data?.campus || 'Campus UPGC Korhogo'),
      university: String(ownerData.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
      photoURL: String(ownerData.photoURL || ''),
      authProvider: String(ownerData.authProvider || ''),
    };

    if (qrCheck.isJsonPayload && !qrCheck.hasSignature && (serverTicket.qrVersion >= 2 || serverTicket.qrSignature)) {
      await logFraudServer(env, {
        matricule: qrMat || ownerMat || 'INCONNU',
        studentName: studentCoordinates.displayName,
        ticketNumber: canonicalSerial,
        reason: 'QR code incomplet présenté au lecteur',
        severity: 'critical',
      });
      return jsonResponse({
        status: 'fraud_detected',
        qrSigned: false,
        ticket: serverTicket,
        studentCoordinates,
        message: "QR code incomplet. Demandez à l'étudiant de rouvrir son ticket.",
      }, 403);
    }

    const ownerAliases = new Set(
      [
        ownerMat,
        String(ownerData.matricule || ''),
        String(ownerResolved.studentDoc?.docId || ''),
        ownerData.firebaseUid ? `FB-${String(ownerData.firebaseUid).slice(0, 12)}` : '',
        ownerData.firebaseUid ? String(ownerData.firebaseUid) : '',
      ]
        .filter(Boolean)
        .map((v) => normMat(v))
    );
    if (qrMat && ownerMat && !ownerAliases.has(normMat(qrMat))) {
      await logFraudServer(env, {
        matricule: qrMat,
        studentName: studentCoordinates.displayName,
        ticketNumber: canonicalSerial,
        reason: `Ticket transféré : appartient à ${ownerMat}`,
        severity: 'critical',
      });
      return jsonResponse({
        status: 'fraud_detected',
        ticket: serverTicket,
        studentCoordinates,
        message: `Ce ticket a été transféré à un autre compte (${ownerMat}).`,
      });
    }

    const ownerEntry = Array.isArray(ownerData.savedTickets)
      ? ownerData.savedTickets.find(
          (t: any) =>
            String(t?.ticketNumber || '').toUpperCase() === canonicalSerial ||
            (serverTicket?.id && t?.id === serverTicket.id)
        )
      : null;

    if (serverTicket.status === 'used' || ownerEntry?.status === 'used') {
      const usedTime = ownerEntry?.usedTime || serverTicket.usedTime || 'service précédent';
      await logFraudServer(env, {
        matricule: studentCoordinates.matricule,
        studentName: studentCoordinates.displayName,
        ticketNumber: canonicalSerial,
        reason: `Tentative de double passage (statut déjà consommé à ${usedTime})`,
        severity: 'critical',
      });
      return jsonResponse({
        status: 'used',
        ticket: { ...serverTicket, status: 'used', usedTime },
        studentCoordinates,
        message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${usedTime} par ${studentCoordinates.displayName} (${studentCoordinates.matricule}) !`,
      });
    }

    const nowTime = getAbidjanDisplayTime();
    const nowIso = new Date().toISOString();
    const usedTicket = sanitizeMealTicketForFirestore({
      ...serverTicket,
      ticketNumber: canonicalSerial,
      studentName: studentCoordinates.displayName,
      studentMatricule: studentCoordinates.matricule,
      status: 'used',
      usedTime: nowTime,
      usedAtIso: nowIso,
    });

    const scanLockPayload = {
      ticketNumber: canonicalSerial,
      ticketId: String(usedTicket.id || canonicalSerial),
      studentMatricule: studentCoordinates.matricule,
      studentName: studentCoordinates.displayName,
      dishName: String(usedTicket.dishName || 'Ticket Repas CROU'),
      scannedAt: nowIso,
      scannedTime: nowTime,
      scannedBy: adminCheck.email || adminCheck.username || 'admin',
    };

    const ops: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'ticket_scans',
        docId: canonicalSerial,
        data: scanLockPayload,
        ifNotExists: true,
      },
      {
        type: 'put',
        col: 'tickets',
        docId: canonicalSerial,
        data: usedTicket,
      },
    ];

    if (serverTicketDoc && serverTicketDoc.docId && serverTicketDoc.docId !== canonicalSerial) {
      ops.push({
        type: 'put',
        col: 'tickets',
        docId: serverTicketDoc.docId,
        data: usedTicket,
      });
    }

    if (ownerResolved.studentDoc) {
      const prevSaved = Array.isArray(ownerResolved.studentDoc.data.savedTickets)
        ? ownerResolved.studentDoc.data.savedTickets
        : [];
      const nextSaved = compactStudentProfileTickets(
        prevSaved.map((t: any) =>
          String(t?.ticketNumber || '').toUpperCase() === canonicalSerial ||
          (usedTicket.id && t?.id === usedTicket.id)
            ? usedTicket
            : t
        )
      );
      ops.push({
        type: 'put',
        col: 'students',
        docId: ownerResolved.studentDoc.docId,
        data: { savedTickets: nextSaved, lastSync: nowIso },
        merge: true,
      });
    }

    try {
      await vaultCommit(env, ops);
    } catch (commitErr: any) {
      if (commitErr instanceof ConflictError || commitErr?.alreadyExists || commitErr?.status === 409) {
        await logFraudServer(env, {
          matricule: studentCoordinates.matricule,
          studentName: studentCoordinates.displayName,
          ticketNumber: canonicalSerial,
          reason: 'Tentative de double scan simultanée bloquée par le serveur',
          severity: 'critical',
        });
        return jsonResponse({
          status: 'used',
          ticket: { ...serverTicket, status: 'used', usedTime: "À l'instant" },
          studentCoordinates,
          message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à l'instant !`,
        });
      }
      throw commitErr;
    }

    const updatedLedger = await updateDailyLedgerOnScanServer(env, oauthToken, usedTicket);
    await emitLiveEvents(env, [
      {
        scope: 'student',
        matricule: String(studentCoordinates.matricule || ''),
        event: 'ticket:used',
        payload: {
          ticketNumber: canonicalSerial,
          usedTime: usedTicket.usedTime,
          dishName: usedTicket.dishName,
        },
      },
      {
        scope: 'admin',
        event: 'scan:new',
        versionChannel: 'ledger',
        payload: {
          ticketNumber: canonicalSerial,
          matricule: studentCoordinates.matricule,
          studentName: studentCoordinates.displayName,
          dishName: usedTicket.dishName,
          mealsValidated: updatedLedger?.mealsValidated,
        },
      },
      {
        scope: 'admin',
        event: 'students:updated',
        versionChannel: 'students',
        payload: { matricule: studentCoordinates.matricule },
      },
    ]);

    const waveCodeValid = String(body?.waveSessionCode || '').trim().toUpperCase();
    if (waveCodeValid && badgeMat) {
      await callLiveHubP2p(env, '/p2p/commit-entry', 'POST', {
        sessionCode: waveCodeValid,
        entry: {
          rank: 0,
          matricule: studentCoordinates.matricule,
          displayName: studentCoordinates.displayName,
          photoURL: studentCoordinates.photoURL || undefined,
          status: 'valid',
          ticketNumber: canonicalSerial,
          dishName: usedTicket.dishName,
          message: 'Validé NFC',
          source: 'nfc',
          gpsVerified: true,
          validatedAt: nowTime,
        },
      }).catch(() => {});
    }

    return jsonResponse({
      status: 'valid',
      qrSigned: qrCheck.signatureValid,
      isLiveDynamicQr: qrCheck.isLiveDynamic,
      ticket: usedTicket,
      studentCoordinates,
      message: `✅ PASSAGE ACCORDÉ : Ticket valide pour "${usedTicket.dishName}" - ${studentCoordinates.displayName} (${studentCoordinates.matricule})`,
    });
  } catch (err: any) {
    console.error('handleValidateTicketPost error:', err);
    return jsonResponse({ status: 'invalid', message: err?.message || 'Erreur validation serveur.' }, 500);
  }
}

async function handleStudentLookupPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'ticketView');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const syncTokenInput = String(body?.syncToken || '').trim();
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();

    const oauthToken = await getServiceAccountTokenOptional(env);
    let callerOk = false;
    if (authHeader.startsWith('Bearer ')) {
      const fbUser = await lookupFirebaseUser(authHeader.slice(7).trim());
      if (isTrustedFbUser(fbUser)) callerOk = true;
    }
    if (!callerOk && syncTokenInput) {
      const verifiedSync = await verifyActiveSyncSession(env, oauthToken, syncTokenInput);
      if (verifiedSync) callerOk = true;
    }
    if (!callerOk) {
      const adminCheck = await verifyAdminAuth(request, env, oauthToken);
      if (adminCheck.ok) callerOk = true;
    }
    if (!callerOk) {
      return jsonResponse({ found: false, error: 'Authentification requise.' }, 401);
    }

    if (!matriculeInput || matriculeInput.length < 3) {
      return jsonResponse({ found: false, error: 'Matricule invalide.' }, 400);
    }
    const { studentDoc, dirDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, matriculeInput);

    if (!studentDoc && !dirDoc) {
      return jsonResponse({ found: false });
    }

    const resolvedMat = String(
      studentDoc?.data?.matricule || dirDoc?.data?.matricule || matriculeInput
    )
      .trim()
      .toUpperCase();
    const resolvedName = String(
      studentDoc?.data?.displayName || dirDoc?.data?.displayName || `Étudiant (${resolvedMat})`
    );
    const resolvedCampus = String(
      studentDoc?.data?.campus || dirDoc?.data?.campus || 'Campus UPGC Korhogo'
    );
    const resolvedPhoto = sanitizePhotoUrl(studentDoc?.data?.photoURL || dirDoc?.data?.photoURL);

    return jsonResponse({
      found: true,
      matricule: resolvedMat,
      displayName: resolvedName,
      campus: resolvedCampus,
      ...(resolvedPhoto ? { photoURL: resolvedPhoto } : {}),
    });
  } catch (err: any) {
    return jsonResponse({ found: false, error: err?.message || 'Erreur lookup.' }, 500);
  }
}

async function handleStudentUpdateProfilePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const syncTokenInput = String(body?.syncToken || '').trim();

    const oauthToken = await getServiceAccountTokenOptional(env);
    let fbUser: { uid: string; email: string; emailVerified: boolean; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
      if (isTrustedFbUser(fb)) fbUser = fb;
    }
    const verifiedSync = syncTokenInput ? await verifyActiveSyncSession(env, oauthToken, syncTokenInput) : null;

    if (!fbUser && !verifiedSync) {
      return jsonResponse({ success: false, error: 'Authentification requise.' }, 401);
    }

    let currentDoc: { docId: string; data: Record<string, any> } | null = null;

    if (fbUser) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
      if (byUid.length > 0) currentDoc = byUid[0];
      if (!currentDoc && fbUser.emailVerified && fbUser.email) {
        const emailDoc = await findStudentByEmailAdmin(env, oauthToken, fbUser.email);
        if (emailDoc) {
          const ownerFbUid = String(emailDoc.data?.firebaseUid || '');
          if (!isRealFbUid(ownerFbUid, String(emailDoc.data?.matricule || '')) || ownerFbUid === fbUser.uid) {
            currentDoc = emailDoc;
          }
        }
      }
    } else if (verifiedSync) {
      currentDoc = verifiedSync.studentDoc;
    }

    const oldMat = String(currentDoc?.data?.matricule || verifiedSync?.matricule || '').trim().toUpperCase();
    const newMat = String(body?.matricule || oldMat).trim().toUpperCase();
    const newName = String(body?.displayName || currentDoc?.data?.displayName || fbUser?.displayName || '').trim();
    const newPhone = String(body?.phone ?? currentDoc?.data?.phone ?? '').trim();
    const newCampus = String(body?.campus || currentDoc?.data?.campus || 'Campus UPGC Korhogo').trim();
    const hasNfcTagField = Object.prototype.hasOwnProperty.call(body || {}, 'nfcTagId');
    const hasNfcP2pField = Object.prototype.hasOwnProperty.call(body || {}, 'nfcP2pEnabled');
    const nextNfcP2pEnabled = hasNfcP2pField
      ? Boolean(body?.nfcP2pEnabled)
      : Boolean(currentDoc?.data?.nfcP2pEnabled);
    let nextNfcTagId = String(currentDoc?.data?.nfcTagId || '').trim().toUpperCase();
    if (hasNfcTagField) {
      nextNfcTagId = String(body?.nfcTagId || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9:_-]/g, '')
        .slice(0, 64);
    }
    const hasPhotoField =
      Object.prototype.hasOwnProperty.call(body || {}, 'photoURL') && typeof body?.photoURL === 'string';
    let nextPhotoURL = sanitizePhotoUrl(currentDoc?.data?.photoURL);
    if (hasPhotoField) {
      const rawPhotoInput = String(body.photoURL).trim();
      if (rawPhotoInput === '') {
        nextPhotoURL = '';
      } else {
        const sanitizedPhoto = sanitizePhotoUrl(rawPhotoInput);
        if (!sanitizedPhoto) {
          return jsonResponse(
            {
              success: false,
              error: 'Format ou taille de photo invalide (JPG, PNG ou WebP, max 120 Ko).',
            },
            400
          );
        }
        nextPhotoURL = sanitizedPhoto;
      }
    }

    if (!newMat || newMat.length < 4) {
      return jsonResponse({ success: false, error: 'Le matricule doit comporter au moins 4 caractères.' }, 400);
    }
    if (!newName || newName.length < 2) {
      return jsonResponse({ success: false, error: 'Veuillez saisir votre nom complet.' }, 400);
    }

    // Interdire de changer un matricule déjà définitivement lié (sauf première attribution sur profil Google FB-...)
    if (oldMat && !oldMat.startsWith('FB-') && normMat(newMat) !== normMat(oldMat)) {
      return jsonResponse(
        {
          success: false,
          error: 'Votre numéro de matricule est déjà enregistré et verrouillé. Adressez-vous à l’administration CROU en cas d’erreur.',
        },
        403
      );
    }

    // Empêcher la création d'un doublon e-mail si le profil courant n'a pas encore été retrouvé
    if (!currentDoc && fbUser?.emailVerified && fbUser?.email) {
      const emailOwner = await findStudentByEmailAdmin(env, oauthToken, fbUser.email);
      if (emailOwner) {
        const ownerFbUid = String(emailOwner.data?.firebaseUid || '');
        if (!isRealFbUid(ownerFbUid, String(emailOwner.data?.matricule || '')) || ownerFbUid === fbUser.uid) {
          currentDoc = emailOwner;
        } else {
          return jsonResponse(
            {
              success: false,
              error: 'Cette adresse e-mail est déjà associée à un autre compte étudiant.',
            },
            409
          );
        }
      }
    }

    if (!oldMat || normMat(newMat) !== normMat(oldMat)) {
      const conflict = await resolveStudentDocByMatriculeAdmin(env, oauthToken, newMat);
      const conflictOwnerUid = String(
        conflict.studentDoc?.data?.firebaseUid || conflict.dirDoc?.data?.firebaseUid || ''
      );
      if (
        (conflict.studentDoc || conflict.dirDoc) &&
        (!fbUser || !conflictOwnerUid || conflictOwnerUid !== fbUser.uid)
      ) {
        return jsonResponse(
          { success: false, error: `Le matricule ${newMat} est déjà utilisé par un autre compte.` },
          409
        );
      }
    }

    const targetDocId = currentDoc?.docId || sanitizeMatriculeId(newMat);
    if (hasNfcTagField && nextNfcTagId) {
      const nfcOwners = await vaultQueryField(env, oauthToken, 'students', 'nfcTagId', nextNfcTagId, 4);
      const foreignOwner = nfcOwners.find(
        (doc) =>
          doc.docId !== targetDocId &&
          normMat(String(doc.data?.matricule || '')) !== normMat(newMat)
      );
      if (foreignOwner) {
        return jsonResponse(
          {
            success: false,
            error: `Ce badge NFC (${nextNfcTagId}) est déjà associé à un autre compte étudiant.`,
          },
          409
        );
      }
    }
    const nowIso = new Date().toISOString();
    const activeUid = fbUser?.uid || currentDoc?.data?.firebaseUid || currentDoc?.data?.uid || newMat;

    const updatedTickets = Array.isArray(currentDoc?.data?.savedTickets)
      ? currentDoc!.data.savedTickets.map((t: any) =>
          t && t.status === 'valid'
            ? {
                ...t,
                studentMatricule: newMat,
                studentName: newName,
                ...(isRealFbUid(activeUid, newMat) ? { firebaseUid: activeUid, studentId: activeUid } : {}),
              }
            : t
        )
      : [];

    const studentPayload: Record<string, any> = {
      uid: currentDoc?.data?.uid || activeUid,
      ...(isRealFbUid(activeUid, newMat) ? { firebaseUid: activeUid } : {}),
      matricule: newMat,
      displayName: newName,
      email: currentDoc?.data?.email || fbUser?.email || `${newMat.toLowerCase()}@upgc.ci`,
      phone: newPhone,
      campus: newCampus,
      nfcTagId: nextNfcTagId,
      nfcP2pEnabled: nextNfcP2pEnabled,
      ...(hasNfcP2pField ? { nfcP2pUpdatedAt: nowIso } : currentDoc?.data?.nfcP2pUpdatedAt ? { nfcP2pUpdatedAt: currentDoc.data.nfcP2pUpdatedAt } : {}),
      ...(hasNfcTagField ? { nfcUpdatedAt: nowIso } : currentDoc?.data?.nfcUpdatedAt ? { nfcUpdatedAt: currentDoc.data.nfcUpdatedAt } : {}),
      photoURL: nextPhotoURL,
      university: currentDoc?.data?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
      role: currentDoc?.data?.role || 'student',
      savedTickets: updatedTickets,
      lastSync: nowIso,
      ...(currentDoc ? {} : { balance: 0, isBlocked: false, pinFails: 0, createdAt: nowIso }),
    };

    const ops: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'students',
        docId: targetDocId,
        data: studentPayload,
        merge: Boolean(currentDoc),
      },
      ...(oldMat && oldMat.startsWith('FB-') && normMat(newMat) !== normMat(oldMat)
        ? [{ type: 'delete' as const, col: 'student_directory', docId: sanitizeMatriculeId(oldMat) }]
        : []),
      {
        type: 'put',
        col: 'student_directory',
        docId: sanitizeMatriculeId(newMat),
        data: {
          matricule: newMat,
          displayName: newName,
          campus: newCampus,
          photoURL: nextPhotoURL,
          firebaseUid: activeUid,
          updatedAt: nowIso,
        },
        ...(oldMat && oldMat.startsWith('FB-') && normMat(newMat) !== normMat(oldMat)
          ? { ifNotExists: true }
          : {}),
      },
    ];
    const resolvedProfileEmail = String(studentPayload.email || '').trim().toLowerCase();
    if (resolvedProfileEmail && !resolvedProfileEmail.endsWith('@upgc.ci')) {
      const profileEmailKey = await computeEmailLockId(resolvedProfileEmail);
      if (profileEmailKey) {
        ops.push({
          type: 'put',
          col: 'email_directory',
          docId: profileEmailKey,
          data: {
            emailHash: profileEmailKey,
            canonicalEmail: canonicalizeEmail(resolvedProfileEmail),
            email: resolvedProfileEmail,
            matricule: newMat,
            studentDocId: targetDocId,
            firebaseUid: activeUid,
            updatedAt: nowIso,
          },
          merge: true,
        });
      }
    }

    for (const t of updatedTickets) {
      if (t && t.status === 'valid' && t.ticketNumber) {
        ops.push({
          type: 'put',
          col: 'tickets',
          docId: String(t.ticketNumber).toUpperCase(),
          data: {
            studentMatricule: newMat,
            studentName: newName,
          },
          merge: true,
        });
      }
    }

    await vaultCommit(env, ops.slice(0, 100));
    await emitLiveEvent(env, {
      scope: 'admin',
      event: 'students:updated',
      versionChannel: 'students',
      payload: { matricule: newMat },
    }).catch(() => {});

    const safeUser = {
      ...(currentDoc?.data || {}),
      ...studentPayload,
    };
    delete (safeUser as any).passwordHash;

    return jsonResponse({ success: true, user: safeUser });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}


function generateRandomBridgeCode(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function handleTurnstileWidgetPageGet(request: Request, env: any): Promise<Response> {
  const url = new URL(request.url);
  const rawAction = String(url.searchParams.get("action") || "login").trim();
  const action = ["login", "register", "recharge", "recovery"].includes(rawAction) ? rawAction : "login";
  const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
  const siteKey = String(env?.TURNSTILE_SITE_KEY || "0x4AAAAAAGAPY5g0Xyku92xS").trim();
  const bg = theme === "dark" ? "#1C1C1E" : "#FFFFFF";
  const fg = theme === "dark" ? "#F5F5F7" : "#1D1D1F";
  const muted = theme === "dark" ? "#A1A1AA" : "#6B7280";

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>Vérification Cloudflare Turnstile</title>
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: ${bg};
      color: ${fg};
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      overflow: hidden;
    }
    .wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 70px;
      padding: 4px 2px;
      box-sizing: border-box;
    }
    #status {
      font-size: 12px;
      font-weight: 600;
      color: ${muted};
      text-align: center;
      padding: 8px 4px;
    }
    #cf-box {
      width: 100%;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 66px;
    }
  </style>
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>
</head>
<body>
  <div class="wrap">
    <div id="status">Chargement Cloudflare Turnstile…</div>
    <div id="cf-box"></div>
  </div>
  <script>
    (function() {
      var siteKey = ${JSON.stringify(siteKey)};
      var action = ${JSON.stringify(action)};
      var theme = ${JSON.stringify(theme)};
      var statusEl = document.getElementById("status");
      var rendered = false;

      function emit(payload) {
        try {
          if (window.TurnstileBridge && typeof window.TurnstileBridge.postMessage === "function") {
            window.TurnstileBridge.postMessage(JSON.stringify(payload));
          }
        } catch (_) {}
      }

      function reportHeight() {
        var h = Math.max(72, document.body.scrollHeight || 74);
        emit({ type: "resize", height: h });
      }

      function tryRender() {
        if (rendered) return true;
        if (!window.turnstile || typeof window.turnstile.render !== "function") return false;
        rendered = true;
        try {
          window.turnstile.render("#cf-box", {
            sitekey: siteKey,
            action: action,
            theme: theme,
            language: "fr",
            size: "flexible",
            callback: function(token) {
              statusEl.style.display = "none";
              emit({ type: "token", token: token });
              reportHeight();
            },
            "expired-callback": function() {
              emit({ type: "expired" });
              reportHeight();
            },
            "error-callback": function(code) {
              emit({ type: "error", code: String(code || "") });
              reportHeight();
            },
            "timeout-callback": function() {
              emit({ type: "expired" });
              reportHeight();
            }
          });
          statusEl.style.display = "none";
          emit({ type: "ready" });
          setTimeout(reportHeight, 250);
          setTimeout(reportHeight, 900);
          return true;
        } catch (err) {
          emit({ type: "fallback_needed", reason: String((err && err.message) || "render_error") });
          return true;
        }
      }

      var tries = 0;
      var timer = setInterval(function() {
        tries++;
        if (tryRender()) {
          clearInterval(timer);
          return;
        }
        if (tries >= 24) {
          clearInterval(timer);
          statusEl.textContent = "Vérification locale prête";
          emit({ type: "fallback_needed", reason: "script_timeout" });
          reportHeight();
        }
      }, 250);
    })();
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache",
    },
  });
}

async function handleGoogleAppAuthPageGet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "admin" ? "admin" : "student";
  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Connexion Google • Programas CROU-K</title>
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#f5f5f7; color:#111827; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:20px; box-sizing:border-box; }
    .card { width:100%; max-width:390px; background:#fff; border:1px solid #e5e7eb; border-radius:24px; padding:28px 24px; text-align:center; box-shadow:0 12px 32px rgba(0,0,0,0.06); }
    .badge { display:inline-block; padding:6px 12px; border-radius:999px; background:#fff7ed; color:#ea580c; font-size:12px; font-weight:700; margin-bottom:14px; }
    h1 { font-size:20px; font-weight:800; margin:0 0 8px; }
    p { font-size:13.5px; color:#4b5563; line-height:1.45; margin:0 0 20px; }
    .btn { display:inline-flex; align-items:center; justify-content:center; gap:10px; width:100%; padding:14px 18px; border-radius:16px; border:none; background:#ea580c; color:#fff; font-size:14.5px; font-weight:800; cursor:pointer; text-decoration:none; box-sizing:border-box; }
    .btn:disabled { opacity:0.6; cursor:not-allowed; }
    .btn.secondary { background:#111827; margin-top:10px; font-size:13.5px; }
    .err { margin-top:14px; padding:10px 12px; border-radius:12px; background:#fef2f2; color:#b91c1c; font-size:12.5px; font-weight:600; display:none; text-align:left; }
  </style>
  <script src="https://www.gstatic.com/firebasejs/11.4.0/firebase-app-compat.js"></script>
  <script src="https://www.gstatic.com/firebasejs/11.4.0/firebase-auth-compat.js"></script>
</head>
<body>
  <div class="card">
    <div class="badge">${mode === "admin" ? "Administration CROU-K" : "Espace Étudiant"}</div>
    <h1 id="title">Connexion Google</h1>
    <p id="desc">Vérification de votre session en cours…</p>
    <button id="loginBtn" class="btn" type="button" style="display:none;">Continuer avec Google</button>
    <a id="returnBtn" class="btn" href="#" style="display:none;">Ouvrir Programas</a>
    <a id="cancelBtn" class="btn secondary" href="programas://auth/callback?cancel=1" style="display:none;">Retourner à l’application</a>
    <div id="errBox" class="err"></div>
  </div>
  <script>
    (function() {
      var mode = ${JSON.stringify(mode)};
      var FLAG = "pg_app_fb_redirect";
      var errBox = document.getElementById("errBox");
      var titleEl = document.getElementById("title");
      var descEl = document.getElementById("desc");
      var loginBtn = document.getElementById("loginBtn");
      var returnBtn = document.getElementById("returnBtn");
      var cancelBtn = document.getElementById("cancelBtn");

      function showPrompt(msg, isError) {
        if (isError && msg) {
          errBox.style.display = "block";
          errBox.textContent = msg;
        } else {
          errBox.style.display = "none";
        }
        loginBtn.disabled = false;
        loginBtn.style.display = "inline-flex";
        cancelBtn.style.display = "inline-flex";
      }

      firebase.initializeApp({
        apiKey: "AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ",
        authDomain: "gen-lang-client-0578572037.firebaseapp.com",
        projectId: "gen-lang-client-0578572037",
        storageBucket: "gen-lang-client-0578572037.firebasestorage.app",
        messagingSenderId: "648760950612",
        appId: "1:648760950612:web:a9bb135ea608b2d65e92c1"
      });
      var auth = firebase.auth();
      var provider = new firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });

      async function finishWithUser(user) {
        titleEl.textContent = "Validation en cours…";
        descEl.textContent = "Retour automatique vers l’application Programas.";
        loginBtn.style.display = "none";
        cancelBtn.style.display = "none";
        errBox.style.display = "none";
        var idToken = await user.getIdToken(true);
        var res = await fetch("/api/auth/google-bridge-code", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + idToken },
          body: JSON.stringify({ mode: mode })
        });
        var data = await res.json();
        if (!data || !data.success || !data.code) {
          throw new Error((data && data.error) || "Impossible de créer la session.");
        }
        var deepLink = "programas://auth/callback?code=" + encodeURIComponent(data.code) + "&mode=" + encodeURIComponent(mode);
        returnBtn.href = deepLink;
        returnBtn.style.display = "inline-flex";
        titleEl.textContent = "Compte vérifié";
        descEl.textContent = "Appuyez ci-dessous si l’application ne s’ouvre pas automatiquement.";
        window.location.href = deepLink;
      }

      loginBtn.addEventListener("click", async function() {
        errBox.style.display = "none";
        loginBtn.disabled = true;
        titleEl.textContent = "Fenêtre Google…";
        descEl.textContent = "Sélectionnez votre compte Gmail dans la fenêtre qui vient de s’ouvrir.";
        try {
          var pop = await auth.signInWithPopup(provider);
          if (pop && pop.user) {
            await finishWithUser(pop.user);
            return;
          }
          titleEl.textContent = "Connexion Google";
          descEl.textContent = "Appuyez ci-dessous pour réessayer avec votre compte Gmail.";
          showPrompt("Aucun compte sélectionné.", true);
        } catch (e) {
          var code = String((e && e.code) || "");
          if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-environment") {
            try {
              sessionStorage.setItem(FLAG, "1");
              await auth.signInWithRedirect(provider);
              return;
            } catch (e2) {
              sessionStorage.removeItem(FLAG);
              titleEl.textContent = "Connexion Google";
              showPrompt((e2 && e2.message) || "Connexion Google impossible.", true);
              return;
            }
          }
          titleEl.textContent = "Connexion Google";
          descEl.textContent = "Choisissez votre compte Gmail ou retournez utiliser le code par e-mail.";
          showPrompt(
            code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request"
              ? "Fenêtre Google fermée avant la fin. Appuyez sur Continuer avec Google pour réessayer."
              : ((e && e.message) || "Connexion Google interrompue."),
            true
          );
        }
      });

      (async function init() {
        try {
          var returned = sessionStorage.getItem(FLAG) === "1";
          if (returned) {
            sessionStorage.removeItem(FLAG);
            try { if (auth.authStateReady) await auth.authStateReady(); } catch (_) {}
            var res = await auth.getRedirectResult().catch(function() { return null; });
            var user = (res && res.user) || auth.currentUser;
            if (user) {
              await finishWithUser(user);
              return;
            }
            // IMPORTANT : Ne JAMAIS relancer signInWithRedirect automatiquement au retour (évite la boucle infinie)
            titleEl.textContent = "Finaliser la connexion";
            descEl.textContent = "Votre navigateur a isolé le retour automatique. Touchez le bouton orange ci-dessous pour ouvrir la fenêtre Google directe.";
            showPrompt(null, false);
            return;
          }

          await auth.signOut().catch(function(){});
          titleEl.textContent = "Connexion Google CROU-K";
          descEl.textContent = "Touchez le bouton ci-dessous pour choisir votre compte Gmail et revenir automatiquement dans Programas.";
          showPrompt(null, false);
        } catch (err) {
          sessionStorage.removeItem(FLAG);
          titleEl.textContent = "Connexion Google";
          descEl.textContent = "Touchez le bouton ci-dessous pour continuer avec Google.";
          showPrompt((err && err.message) || null, Boolean(err && err.message));
        }
      })();
    })();
  </script>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache",
    },
  });
}

async function handleGoogleBridgeCodePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "login");
  if (blocked) return blocked;
  try {
    const authHeader = request.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return jsonResponse({ success: false, error: "Jeton Firebase manquant." }, 401);
    }
    const idToken = authHeader.slice(7).trim();
    const fbUser = await lookupFirebaseUser(idToken);
    if (!fbUser || !fbUser.uid || !isTrustedFbUser(fbUser)) {
      return jsonResponse({ success: false, error: "Compte Google non vérifié." }, 401);
    }
    const code = generateRandomBridgeCode();
    await vaultPutDoc(env, "oauth_bridge_codes", code, {
      idToken,
      uid: fbUser.uid,
      email: fbUser.email || "",
      createdAtMs: Date.now(),
    });
    return jsonResponse({ success: true, code });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || "Erreur passerelle Google." }, 500);
  }
}

async function handleGoogleBridgeExchangePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, "login");
  if (blocked) return blocked;
  try {
    const body: any = await request.json().catch(() => null);
    const code = String(body?.code || "").trim().replace(/[^a-f0-9]/gi, "");
    if (!code || code.length < 16) {
      return jsonResponse({ success: false, error: "Code de retour Google invalide." }, 400);
    }
    const oauthToken = await getServiceAccountTokenOptional(env);
    const doc = await vaultGetDoc(env, oauthToken, "oauth_bridge_codes", code);
    await vaultDeleteDoc(env, "oauth_bridge_codes", code).catch(() => {});
    if (!doc || !doc.data?.idToken) {
      return jsonResponse({ success: false, error: "Lien Google expiré. Veuillez réessayer." }, 404);
    }
    const ageMs = Date.now() - Number(doc.data.createdAtMs || 0);
    if (ageMs > 180_000) {
      return jsonResponse({ success: false, error: "Session Google expirée. Veuillez réessayer." }, 410);
    }
    return jsonResponse({ success: true, idToken: String(doc.data.idToken) });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || "Erreur échange session Google." }, 500);
  }
}

async function handleStudentFirebaseSyncPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ success: false, error: 'Connexion requise.' }, 401);
    }
    const idToken = authHeader.slice(7).trim();
    const fbUser = await lookupFirebaseUser(idToken);
    if (!fbUser || !fbUser.uid) {
      return jsonResponse({ success: false, needsFirebaseAuth: true, error: 'Session expirée. Veuillez vous reconnecter.' }, 401);
    }
    if (!isTrustedFbUser(fbUser)) {
      return jsonResponse(
        {
          success: false,
          needsEmailConfirmation: true,
          error: "Veuillez confirmer votre adresse e-mail via le lien reçu avant de synchroniser ce compte.",
        },
        403
      );
    }

    const body: any = await request.json().catch(() => ({}));
    const rawMetaMat = String(body?.matricule || '').trim().toUpperCase();
    const overrideName = String(body?.displayName || '').trim();
    const overrideCampus = String(body?.campus || '').trim();
    const overridePhone = String(body?.phone || '').trim();
    const overridePhoto = String(body?.photoURL || '').trim();
    const overrideProvider = String(body?.authProvider || '').trim() || 'firebase_google';

    const oauthToken = await getServiceAccountTokenOptional(env);

    // 0. Vérifier statut Admin
    let isAdminAccount = fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL;
    if (!isAdminAccount) {
      const adminDoc = await vaultGetDoc(env, oauthToken, 'admins', fbUser.uid);
      if (adminDoc) isAdminAccount = true;
    }

    // 1. Chercher profil existant par firebaseUid
    let existingDoc: { docId: string; data: Record<string, any> } | null = null;
    const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
    if (byUid.length > 0) {
      existingDoc = byUid[0];
    }

    // 2. Sinon chercher par email canonique vérifié (réconcilie automatiquement le compte du même propriétaire Google vérifié)
    if (!existingDoc && fbUser.emailVerified && fbUser.email) {
      const byEmailDoc = await findStudentByEmailAdmin(env, oauthToken, fbUser.email);
      if (byEmailDoc) {
        const docCanon = canonicalizeEmail(byEmailDoc.data?.email);
        const fbCanon = canonicalizeEmail(fbUser.email);
        const ownerFbUid = String(byEmailDoc.data?.firebaseUid || '');
        if (
          isRealFbUid(ownerFbUid, String(byEmailDoc.data?.matricule || '')) &&
          ownerFbUid !== fbUser.uid &&
          !isAdminAccount &&
          docCanon !== fbCanon
        ) {
          return jsonResponse(
            {
              success: false,
              error: 'Cette adresse e-mail est déjà liée à un autre compte étudiant.',
            },
            409
          );
        }
        existingDoc = byEmailDoc;
      }
    }

    // 3. Sinon vérifier l'annuaire si un matricule a été saisi
    if (!existingDoc && rawMetaMat) {
      const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, rawMetaMat);
      const conflictOwnerUid = String(
        resolved.dirDoc?.data?.firebaseUid || resolved.studentDoc?.data?.firebaseUid || ''
      );
      const existingRealEmail = canonicalizeEmail(resolved.studentDoc?.data?.email);
      const incomingCanonEmail = canonicalizeEmail(fbUser.email);
      const emailMismatchOnClaim = Boolean(
        existingRealEmail &&
        incomingCanonEmail &&
        !existingRealEmail.endsWith('@upgc.ci') &&
        existingRealEmail !== incomingCanonEmail
      );
      if (
        ((conflictOwnerUid && conflictOwnerUid !== fbUser.uid) || emailMismatchOnClaim) &&
        !isAdminAccount
      ) {
        return jsonResponse(
          {
            success: false,
            error: `Le matricule ${rawMetaMat} appartient déjà à un autre compte étudiant. Connectez-vous avec le compte lié.`,
          },
          409
        );
      }
      if (resolved.studentDoc && (!conflictOwnerUid || conflictOwnerUid === fbUser.uid || isAdminAccount)) {
        existingDoc = resolved.studentDoc;
      }
    }

    const fallbackMat = `FB-${fbUser.uid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}`;
    const cleanMatricule = String(existingDoc?.data?.matricule || rawMetaMat || fallbackMat).trim().toUpperCase();

    if (existingDoc?.data?.isBlocked && !isAdminAccount) {
      return jsonResponse(
        {
          success: false,
          isBlocked: true,
          error:
            existingDoc.data.blockedReason ||
            '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.',
        },
        403
      );
    }

    const reconciledTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc: existingDoc,
      canonicalMatricule: cleanMatricule,
      fbUid: fbUser.uid,
    });

    const resolvedRole: 'student' | 'admin' = isAdminAccount
      ? 'admin'
      : existingDoc?.data?.role === 'admin' && fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL
      ? 'admin'
      : 'student';

    const displayName =
      overrideName ||
      fbUser.displayName ||
      existingDoc?.data?.displayName ||
      (fbUser.email ? fbUser.email.split('@')[0] : cleanMatricule);

    const campus = overrideCampus || existingDoc?.data?.campus || 'Campus UPGC Korhogo';
    const phone = overridePhone || existingDoc?.data?.phone || undefined;
    const existingPhoto = sanitizePhotoUrl(existingDoc?.data?.photoURL);
    const cleanedOverridePhoto = sanitizePhotoUrl(overridePhoto);
    const photoURL = existingPhoto || cleanedOverridePhoto || undefined;
    const nowIso = new Date().toISOString();
    const targetDocId = existingDoc?.docId || sanitizeMatriculeId(cleanMatricule);

    const studentWrite: Record<string, any> = {
      uid: existingDoc?.data?.uid || fbUser.uid,
      firebaseUid: fbUser.uid,
      matricule: cleanMatricule,
      email: fbUser.email || existingDoc?.data?.email || `${cleanMatricule.toLowerCase()}@upgc.ci`,
      displayName,
      ...(photoURL ? { photoURL } : {}),
      role: resolvedRole,
      balance: typeof existingDoc?.data?.balance === 'number' ? existingDoc.data.balance : 0,
      savedTickets: reconciledTickets,
      university: existingDoc?.data?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
      campus,
      ...(phone ? { phone } : {}),
      isBlocked: Boolean(existingDoc?.data?.isBlocked && !isAdminAccount),
      pinFails: typeof existingDoc?.data?.pinFails === 'number' ? existingDoc.data.pinFails : 0,
      ...(existingDoc?.data?.pinSalt ? { pinSalt: existingDoc.data.pinSalt } : {}),
      ...(existingDoc?.data?.pinHash ? { pinHash: existingDoc.data.pinHash } : {}),
      authProvider: overrideProvider,
      createdAt: existingDoc?.data?.createdAt || nowIso,
      lastLogin: nowIso,
      lastSync: nowIso,
    };

    const syncOps: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'students',
        docId: targetDocId,
        data: studentWrite,
        merge: Boolean(existingDoc),
      },
      {
        type: 'put',
        col: 'student_directory',
        docId: sanitizeMatriculeId(cleanMatricule),
        data: {
          matricule: cleanMatricule,
          displayName,
          campus,
          ...(photoURL ? { photoURL } : {}),
          firebaseUid: fbUser.uid,
          updatedAt: nowIso,
        },
      },
    ];
    if (fbUser.email) {
      const fbEmailKey = await computeEmailLockId(fbUser.email);
      if (fbEmailKey) {
        syncOps.push({
          type: 'put',
          col: 'email_directory',
          docId: fbEmailKey,
          data: {
            emailHash: fbEmailKey,
            canonicalEmail: canonicalizeEmail(fbUser.email),
            email: fbUser.email.trim().toLowerCase(),
            matricule: cleanMatricule,
            studentDocId: targetDocId,
            firebaseUid: fbUser.uid,
            updatedAt: nowIso,
          },
          merge: true,
        });
      }
    }
    await vaultCommit(env, syncOps);

    const vaultPass = String(body?.vaultPassword || '').trim();
    const hashedVaultPass = vaultPass.length >= 4 ? await hashPasswordPBKDF2(vaultPass) : '';
    const effectivePass = hashedVaultPass || String(existingDoc?.data?.passwordHash || '').trim();
    if (hashedVaultPass) {
      await vaultPutDoc(env, 'students', targetDocId, { passwordHash: hashedVaultPass }, { merge: true });
    }
    const syncToken = effectivePass
      ? await signSyncToken(env, cleanMatricule, await shortPassTag(effectivePass))
      : undefined;
    const safeUser = {
      ...(existingDoc?.data || {}),
      ...studentWrite,
    };
    delete (safeUser as any).passwordHash;

    if (resolvedRole === "admin") {
      const pvState = await isPassvoice2faEnforced(env, oauthToken);
      if (pvState.enforced) {
        const pending2faToken = await signPendingPassvoiceToken(env, {
          username: fbUser.email || fbUser.uid,
          email: fbUser.email || "crouk_admin@upgc.ci",
          uid: fbUser.uid,
          authMethod: "google",
          externalUserId: pvState.externalUserId,
        });
        return jsonResponse({
          success: true,
          requiresPassvoice2fa: true,
          pending2faToken,
          externalUserId: pvState.externalUserId,
          authMethod: "google",
          userPreview: {
            displayName: safeUser.displayName,
            email: safeUser.email,
          },
        });
      }
    }

    const adminToken =
      resolvedRole === "admin"
        ? await signAdminToken(env, fbUser.email || fbUser.uid)
        : undefined;

    return jsonResponse({
      success: true,
      ...(syncToken ? { syncToken } : {}),
      ...(adminToken ? { adminToken } : {}),
      user: safeUser,
    });
  } catch (err: any) {
    console.error('handleStudentFirebaseSyncPost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur synchronisation compte.' }, 500);
  }
}

async function handleStudentPinPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const action = String(body?.action || '').trim();
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    const syncTokenInput = String(body?.syncToken || '').trim();

    const oauthToken = await getServiceAccountTokenOptional(env);
    let fbUser: { uid: string; email: string; emailVerified: boolean; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
      if (isTrustedFbUser(fb)) fbUser = fb;
    }
    const verifiedSync = syncTokenInput ? await verifyActiveSyncSession(env, oauthToken, syncTokenInput) : null;

    if (!fbUser && !verifiedSync) {
      return jsonResponse({ success: false, error: 'Authentification requise.' }, 401);
    }

    let targetDoc: { docId: string; data: Record<string, any> } | null = null;

    if (fbUser) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
      if (byUid.length > 0) targetDoc = byUid[0];
      if (!targetDoc && fbUser.emailVerified && fbUser.email) {
        const byEmail = await findStudentByEmailAdmin(env, oauthToken, fbUser.email);
        if (byEmail) {
          const docFbUid = String(byEmail.data.firebaseUid || '');
          if (!docFbUid || docFbUid === fbUser.uid) {
            targetDoc = byEmail;
          }
        }
      }
    }
    if (!targetDoc && verifiedSync?.studentDoc) {
      targetDoc = verifiedSync.studentDoc;
    }
    if (targetDoc && matriculeInput && normMat(String(targetDoc.data.matricule || '')) !== normMat(matriculeInput)) {
      if (!verifiedSync && fbUser && String(targetDoc.data.firebaseUid || '') !== fbUser.uid) {
        return jsonResponse({ success: false, error: 'Action non autorisée sur ce compte.' }, 403);
      }
    }

    if (!targetDoc) {
      return jsonResponse({ success: false, error: 'Profil étudiant introuvable.' }, 404);
    }

    const nowIso = new Date().toISOString();
    let patch: Record<string, any> = {};

    if (action === 'save_pin') {
      const pinSalt = String(body?.pinSalt || '').trim();
      const pinHash = String(body?.pinHash || '').trim();
      if (!pinSalt || !pinHash) {
        return jsonResponse({ success: false, error: 'Données PIN invalides.' }, 400);
      }
      patch = { pinSalt, pinHash, pinFails: 0, lastSync: nowIso };
    } else if (action === 'update_fails') {
      const pinFails = Math.max(0, Math.min(10, Number(body?.pinFails || 0)));
      patch = { pinFails, lastSync: nowIso };
    } else if (action === 'block') {
      const reason = String(
        body?.reason || 'Compte bloqué suite à 5 tentatives de code PIN erronées.'
      ).slice(0, 300);
      patch = {
        isBlocked: true,
        blockedReason: reason,
        blockedAt: nowIso,
        pinFails: 5,
        lastSync: nowIso,
      };
    } else {
      return jsonResponse({ success: false, error: 'Action PIN inconnue.' }, 400);
    }

    await vaultPutDoc(env, 'students', targetDoc.docId, patch, { merge: true });
    if (action === 'block') {
      const matUpper = String(targetDoc.data.matricule || targetDoc.docId).toUpperCase();
      const stuName = String(targetDoc.data.displayName || 'Étudiant UPGC');
      const fraudId = `fraud_pin_${matUpper}_${Date.now()}`;
      await vaultPutDoc(env, 'fraud_logs', fraudId, {
        id: fraudId,
        matricule: matUpper,
        studentName: stuName,
        ticketNumber: 'PIN-LOCK-5-FAILS',
        reason: String(patch.blockedReason || 'Compte bloqué : 5 erreurs consécutives de code PIN.'),
        timestamp: new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' }),
        severity: 'critical',
      }).catch(() => {});
      if (targetDoc.data?.email) {
        await sendAccountBlockedAlertEmail(env, {
          toEmail: String(targetDoc.data.email),
          toName: stuName,
          matricule: matUpper,
          reason: String(patch.blockedReason || 'Compte verrouillé suite à 5 tentatives de code PIN erronées.'),
        }).catch(() => {});
      }
    }
    return jsonResponse({ success: true });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur mise à jour PIN.' }, 500);
  }
}

async function handleStudentEmailLoginPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'login'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const passwordInput = String(body?.password || '').trim();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ success: false, error: 'Veuillez saisir une adresse e-mail valide.' }, 400);
    }
    if (!passwordInput) {
      return jsonResponse({ success: false, error: 'Veuillez saisir votre mot de passe.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const studentDoc = await findStudentByEmailAdmin(env, oauthToken, cleanEmail);

    if (!studentDoc) {
      return jsonResponse(
        {
          success: false,
          notFoundInVault: true,
          error: `Aucun compte étudiant trouvé avec l'adresse ${cleanEmail}.`,
        },
        404
      );
    }

    if (studentDoc.data.isBlocked) {
      return jsonResponse(
        {
          success: false,
          isBlocked: true,
          error:
            studentDoc.data.blockedReason ||
            '⚠️ Compte verrouillé pour sécurité. Présentez votre carte d’étudiant à l’administration CROU Korhogo.',
        },
        403
      );
    }

    const targetPass = String(studentDoc.data.passwordHash || '').trim();
    if (!targetPass) {
      const rawName = String(studentDoc.data.displayName || 'Étudiant UPGC');
      const rawPhone = String(studentDoc.data.phone || '');
      const hasPhone = rawPhone.trim().length >= 8;
      return jsonResponse(
        {
          success: false,
          needsVaultPasswordSetup: true,
          account: {
            maskedName: maskStudentName(rawName),
            hasPhone,
            maskedPhone: hasPhone ? maskPhoneNumber(rawPhone) : undefined,
            campus: String(studentDoc.data.campus || 'Campus UPGC Korhogo'),
          },
          error:
            "Ce compte utilisait la connexion Google ou n'a pas encore de mot de passe direct Programas. Confirmez votre identité pour activer votre accès et retrouver vos tickets.",
        },
        401
      );
    }

    const verifyRes = await verifyPassword(passwordInput, targetPass);
    if (!verifyRes.matches) {
      return jsonResponse(
        {
          success: false,
          error: 'E-mail ou mot de passe incorrect.',
        },
        401
      );
    }

    let activePassHash = targetPass;
    if (verifyRes.needsRehash) {
      activePassHash = await hashPasswordPBKDF2(passwordInput);
      await vaultPutDoc(env, 'students', studentDoc.docId, { passwordHash: activePassHash }, { merge: true });
    }

    const canonicalMat = String(studentDoc.data.matricule || studentDoc.docId).trim().toUpperCase();
    const mergedTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(studentDoc.data.firebaseUid, canonicalMat)
        ? String(studentDoc.data.firebaseUid)
        : null,
    });

    const syncToken = await signSyncToken(env, canonicalMat, await shortPassTag(activePassHash));
    const safeUser: Record<string, any> = {
      ...studentDoc.data,
      matricule: canonicalMat,
      uid: studentDoc.data.uid || canonicalMat,
      role: studentDoc.data.role || 'student',
      savedTickets: mergedTickets,
    };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      user: safeUser,
    });
  } catch (err: any) {
    console.error('Email login API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleStudentEmailRegisterPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'register'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const cleanPass = String(body?.password || '').trim();
    const cleanName = String(body?.name || '').trim();
    const cleanMat = String(body?.matricule || '').trim().toUpperCase();
    const cleanPhone = String(body?.phone || '').trim();
    const cleanCampus = String(body?.campus || 'Campus UPGC Korhogo').trim();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ success: false, error: 'Veuillez saisir une adresse e-mail valide.' }, 400);
    }
    if (!cleanName || cleanName.length < 2) {
      return jsonResponse({ success: false, error: 'Veuillez renseigner votre nom complet.' }, 400);
    }
    if (!cleanMat || cleanMat.length < 4) {
      return jsonResponse({ success: false, error: 'Le numéro de matricule doit contenir au moins 4 caractères.' }, 400);
    }
    if (!cleanPass || cleanPass.length < 6) {
      return jsonResponse({ success: false, error: 'Le mot de passe doit contenir au moins 6 caractères.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const canonEmail = canonicalizeEmail(cleanEmail);
    const emailKey = await computeEmailLockId(canonEmail);

    const existingByEmail = await findStudentByEmailAdmin(env, oauthToken, cleanEmail);
    if (existingByEmail) {
      return jsonResponse(
        {
          success: false,
          error: "Cette adresse e-mail est déjà liée à un compte étudiant. Un seul matricule est autorisé par e-mail — connectez-vous dans l'onglet Connexion.",
        },
        409
      );
    }

    const existingByMat = await resolveStudentDocByMatriculeAdmin(env, oauthToken, cleanMat);
    if (existingByMat.studentDoc || existingByMat.dirDoc) {
      return jsonResponse(
        {
          success: false,
          error: `Le matricule ${cleanMat} appartient déjà à un autre compte étudiant.`,
        },
        409
      );
    }

    const targetAlphaMat = normMatAlphaNum(cleanMat);
    if (targetAlphaMat) {
      const alphaDup = await vaultFindStudentByAlphaMatricule(env, oauthToken, targetAlphaMat);
      if (alphaDup) {
        return jsonResponse(
          {
            success: false,
            error: `Le matricule ${cleanMat} appartient déjà à un autre compte étudiant.`,
          },
          409
        );
      }
    }

    const nowIso = new Date().toISOString();
    const docId = sanitizeMatriculeId(cleanMat);
    const uid = `vault_${docId}_${Date.now().toString(36)}`;
    const studentPayload: Record<string, any> = {
      uid,
      matricule: cleanMat,
      email: cleanEmail,
      displayName: cleanName,
      role: 'student',
      balance: 0,
      savedTickets: [],
      university: 'Université Peleforo Gbon Coulibaly (UPGC)',
      campus: cleanCampus,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      isBlocked: false,
      pinFails: 0,
      passwordHash: await hashPasswordPBKDF2(cleanPass),
      authProvider: 'vault_email',
      createdAt: nowIso,
      lastLogin: nowIso,
      lastSync: nowIso,
    };

    const registerOps: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'students',
        docId,
        data: studentPayload,
        merge: false,
        ifNotExists: true,
      },
      {
        type: 'put',
        col: 'student_directory',
        docId,
        data: {
          matricule: cleanMat,
          displayName: cleanName,
          campus: cleanCampus,
          firebaseUid: uid,
          updatedAt: nowIso,
        },
        ifNotExists: true,
      },
    ];
    if (emailKey) {
      registerOps.push({
        type: 'put',
        col: 'email_directory',
        docId: emailKey,
        data: {
          emailHash: emailKey,
          canonicalEmail: canonEmail,
          email: cleanEmail,
          matricule: cleanMat,
          studentDocId: docId,
          firebaseUid: uid,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        ifNotExists: true,
      });
    }

    try {
      await vaultCommit(env, registerOps);
    } catch (commitErr: any) {
      if (commitErr instanceof ConflictError || commitErr?.alreadyExists || commitErr?.status === 409) {
        return jsonResponse(
          {
            success: false,
            error: "Cette adresse e-mail ou ce matricule est déjà enregistré sur Programas. Connectez-vous avec votre compte existant.",
          },
          409
        );
      }
      throw commitErr;
    }

    // Envoi non-bloquant de l'e-mail de confirmation via Brevo
    await sendRegistrationConfirmationEmail(env, {
      toEmail: cleanEmail,
      toName: cleanName,
      matricule: cleanMat,
      campus: cleanCampus,
    }).catch(() => {});

    const syncToken = await signSyncToken(env, cleanMat, await shortPassTag(studentPayload.passwordHash));
    const safeUser = { ...studentPayload };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      user: safeUser,
    });
  } catch (err: any) {
    console.error('Email register API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur lors de la création du compte.' }, 500);
  }
}

async function resolveStudentByIdentifierAdmin(
  env: any,
  oauthToken: string,
  rawIdentifier: string
): Promise<{ studentDoc: { docId: string; data: Record<string, any> } | null; isEmail: boolean }> {
  const trimmed = String(rawIdentifier || '').trim();
  if (trimmed.includes('@')) {
    const doc = await findStudentByEmailAdmin(env, oauthToken, trimmed.toLowerCase());
    return { studentDoc: doc, isEmail: true };
  }
  const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, trimmed.toUpperCase());
  return { studentDoc, isEmail: false };
}

function toB64UrlBytes(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64UrlBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function signEmailOtpProofToken(env: any, canonEmail: string): Promise<string> {
  const secret = await getHmacSecret(env);
  const payloadB64 = toB64UrlBytes(
    JSON.stringify({ t: 'eotp_v1', e: canonEmail, exp: Date.now() + 10 * 60_000 })
  );
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${toB64UrlBytes(new Uint8Array(sig))}`;
}

async function verifyEmailOtpProofToken(env: any, token: string, canonEmail: string): Promise<boolean> {
  if (!token || !token.includes('.')) return false;
  const [payloadB64, sigB64] = token.split('.');
  if (!payloadB64 || !sigB64) return false;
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
      fromB64UrlBytes(sigB64),
      new TextEncoder().encode(payloadB64)
    );
    if (!ok) return false;
    const decoded = JSON.parse(new TextDecoder().decode(fromB64UrlBytes(payloadB64)));
    return (
      decoded?.t === 'eotp_v1' &&
      decoded?.e === canonEmail &&
      Boolean(decoded?.exp) &&
      Date.now() <= Number(decoded.exp)
    );
  } catch {
    return false;
  }
}

async function handleStudentEmailOtpSendPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'login'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ success: false, error: 'Veuillez saisir une adresse e-mail valide.' }, 400);
    }

    if (!String(env?.BREVO_API_KEY || '').trim()) {
      return jsonResponse(
        { success: false, error: "L'envoi de codes par e-mail est momentanément indisponible." },
        503
      );
    }

    const canonEmail = canonicalizeEmail(cleanEmail);
    const emailKey = await computeEmailLockId(canonEmail);
    if (!emailKey) {
      return jsonResponse({ success: false, error: 'Adresse e-mail invalide.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const existing = await findStudentByEmailAdmin(env, oauthToken, cleanEmail);
    if (existing?.data?.isBlocked) {
      return jsonResponse(
        {
          success: false,
          isBlocked: true,
          error:
            existing.data.blockedReason ||
            '⚠️ Compte verrouillé pour sécurité. Présentez votre carte d’étudiant à l’administration CROU Korhogo.',
        },
        403
      );
    }

    const prevOtpDoc = await vaultGetDoc(env, '', 'email_login_otps', emailKey);
    const nowMs = Date.now();
    const lastSentAt = Number(prevOtpDoc?.data?.sentAt || 0);

    if (nowMs - lastSentAt < 30_000 && prevOtpDoc?.data?.otpHash && Number(prevOtpDoc?.data?.expiresAt || 0) > nowMs) {
      return jsonResponse({
        success: true,
        accountExists: Boolean(existing),
        maskedEmail: maskEmailAddress(cleanEmail),
        message: `Un code vient déjà d'être envoyé à ${maskEmailAddress(cleanEmail)}.`,
      });
    }

    const otpCode = generate6DigitOtp();
    const otpHash = await hashPasswordPBKDF2(otpCode, 50000);
    const toName = String(existing?.data?.displayName || 'Étudiant UPGC');

    const mailRes = await sendEmailLoginOtpEmail(env, {
      toEmail: cleanEmail,
      toName,
      otpCode,
    });
    if (!mailRes.ok) {
      return jsonResponse(
        {
          success: false,
          error: "Impossible d'envoyer le code sur cette adresse e-mail pour le moment. Réessayez dans un instant.",
        },
        502
      );
    }

    await vaultPutDoc(env, 'email_login_otps', emailKey, {
      emailKey,
      canonicalEmail: canonEmail,
      email: cleanEmail,
      otpHash,
      expiresAt: nowMs + 10 * 60_000,
      fails: 0,
      sentAt: nowMs,
      existingDocId: existing?.docId || '',
    });

    return jsonResponse({
      success: true,
      accountExists: Boolean(existing),
      maskedEmail: maskEmailAddress(cleanEmail),
    });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur envoi code e-mail.' }, 500);
  }
}

async function handleStudentEmailOtpVerifyPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const otpInput = String(body?.otpCode || '').replace(/\D/g, '').trim();
    const proofToken = String(body?.otpProofToken || '').trim();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ success: false, error: 'Veuillez saisir une adresse e-mail valide.' }, 400);
    }

    const canonEmail = canonicalizeEmail(cleanEmail);
    const emailKey = await computeEmailLockId(canonEmail);
    if (!emailKey) {
      return jsonResponse({ success: false, error: 'Adresse e-mail invalide.' }, 400);
    }

    let otpVerified = false;
    if (proofToken) {
      otpVerified = await verifyEmailOtpProofToken(env, proofToken, canonEmail);
      if (!otpVerified) {
        return jsonResponse(
          { success: false, error: 'Session de vérification expirée. Demandez un nouveau code.' },
          400
        );
      }
    } else {
      const otpDoc = await vaultGetDoc(env, '', 'email_login_otps', emailKey);
      const expiresAt = Number(otpDoc?.data?.expiresAt || 0);
      const fails = Number(otpDoc?.data?.fails || 0);
      const storedHash = String(otpDoc?.data?.otpHash || '').trim();

      if (!storedHash || !expiresAt || Date.now() > expiresAt) {
        return jsonResponse(
          { success: false, error: 'Code expiré ou introuvable. Cliquez sur « Renvoyer le code ».' },
          400
        );
      }
      if (fails >= 5) {
        return jsonResponse(
          { success: false, error: 'Trop de tentatives incorrectes. Demandez un nouveau code par e-mail.' },
          429
        );
      }
      if (otpInput.length !== 6) {
        return jsonResponse({ success: false, error: 'Saisissez le code à 6 chiffres reçu par e-mail.' }, 400);
      }

      const check = await verifyPassword(otpInput, storedHash);
      if (!check.matches) {
        await vaultPutDoc(
          env,
          'email_login_otps',
          emailKey,
          { fails: fails + 1 },
          { merge: true }
        );
        return jsonResponse(
          {
            success: false,
            error: `Code incorrect (${Math.max(0, 4 - fails)} essai(s) restant(s)).`,
          },
          403
        );
      }
      otpVerified = true;
    }

    if (!otpVerified) {
      return jsonResponse({ success: false, error: 'Code e-mail non vérifié.' }, 403);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const existing = await findStudentByEmailAdmin(env, oauthToken, cleanEmail);

    if (existing) {
      await vaultDeleteDoc(env, 'email_login_otps', emailKey).catch(() => {});

      if (existing.data?.isBlocked) {
        return jsonResponse(
          {
            success: false,
            isBlocked: true,
            error:
              existing.data.blockedReason ||
              '⚠️ Compte verrouillé pour sécurité. Présentez votre carte d’étudiant à l’administration CROU Korhogo.',
          },
          403
        );
      }

      const canonicalMat = String(existing.data.matricule || existing.docId).trim().toUpperCase();
      const mergedTickets = await collectAndReconcileStudentTickets({
        env,
        oauthToken,
        studentDoc: existing,
        canonicalMatricule: canonicalMat,
        fbUid: isRealFbUid(existing.data.firebaseUid, canonicalMat)
          ? String(existing.data.firebaseUid)
          : null,
      });

      const currentPassHash = String(existing.data?.passwordHash || '').trim();
      const syncToken = await signSyncToken(env, canonicalMat, await shortPassTag(currentPassHash));
      const nowIso = new Date().toISOString();
      await vaultPutDoc(
        env,
        'students',
        existing.docId,
        { lastLogin: nowIso, lastSync: nowIso },
        { merge: true }
      ).catch(() => {});

      const safeUser: Record<string, any> = {
        ...existing.data,
        matricule: canonicalMat,
        uid: existing.data.uid || canonicalMat,
        role: existing.data.role || 'student',
        savedTickets: mergedTickets,
      };
      delete safeUser.passwordHash;

      return jsonResponse({
        success: true,
        syncToken,
        user: safeUser,
      });
    }

    // Nouvel utilisateur vérifié par e-mail OTP : demander Nom + Matricule si non encore fournis
    const cleanName = String(body?.name || '').trim();
    const cleanMat = String(body?.matricule || '').trim().toUpperCase();
    const cleanPhone = String(body?.phone || '').trim();
    const cleanCampus = String(body?.campus || 'Campus UPGC Korhogo').trim();

    if (!cleanName || !cleanMat) {
      await vaultDeleteDoc(env, 'email_login_otps', emailKey).catch(() => {});
      const otpProofToken = await signEmailOtpProofToken(env, canonEmail);
      return jsonResponse({
        success: true,
        needsProfileCompletion: true,
        otpProofToken,
        verifiedEmail: cleanEmail,
      });
    }

    if (cleanName.length < 2) {
      return jsonResponse({ success: false, error: 'Veuillez renseigner votre nom complet.' }, 400);
    }
    if (cleanMat.length < 4) {
      return jsonResponse({ success: false, error: 'Le numéro de matricule doit contenir au moins 4 caractères.' }, 400);
    }

    const existingByMat = await resolveStudentDocByMatriculeAdmin(env, oauthToken, cleanMat);
    if (existingByMat.studentDoc || existingByMat.dirDoc) {
      return jsonResponse(
        {
          success: false,
          error: `Le matricule ${cleanMat} appartient déjà à un autre compte étudiant.`,
        },
        409
      );
    }

    const targetAlphaMat = normMatAlphaNum(cleanMat);
    if (targetAlphaMat) {
      const alphaDup = await vaultFindStudentByAlphaMatricule(env, oauthToken, targetAlphaMat);
      if (alphaDup) {
        return jsonResponse(
          {
            success: false,
            error: `Le matricule ${cleanMat} appartient déjà à un autre compte étudiant.`,
          },
          409
        );
      }
    }

    const nowIso = new Date().toISOString();
    const docId = sanitizeMatriculeId(cleanMat);
    const uid = `vault_${docId}_${Date.now().toString(36)}`;
    const studentPayload: Record<string, any> = {
      uid,
      matricule: cleanMat,
      email: cleanEmail,
      displayName: cleanName,
      role: 'student',
      balance: 0,
      savedTickets: [],
      university: 'Université Peleforo Gbon Coulibaly (UPGC)',
      campus: cleanCampus,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      isBlocked: false,
      pinFails: 0,
      passwordHash: '',
      authProvider: 'vault_email_otp',
      createdAt: nowIso,
      lastLogin: nowIso,
      lastSync: nowIso,
    };

    const registerOps: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'students',
        docId,
        data: studentPayload,
        merge: false,
        ifNotExists: true,
      },
      {
        type: 'put',
        col: 'student_directory',
        docId,
        data: {
          matricule: cleanMat,
          displayName: cleanName,
          campus: cleanCampus,
          firebaseUid: uid,
          updatedAt: nowIso,
        },
        ifNotExists: true,
      },
      {
        type: 'put',
        col: 'email_directory',
        docId: emailKey,
        data: {
          emailHash: emailKey,
          canonicalEmail: canonEmail,
          email: cleanEmail,
          matricule: cleanMat,
          studentDocId: docId,
          firebaseUid: uid,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        ifNotExists: true,
      },
    ];

    try {
      await vaultCommit(env, registerOps);
    } catch (commitErr: any) {
      if (commitErr instanceof ConflictError || commitErr?.alreadyExists || commitErr?.status === 409) {
        return jsonResponse(
          {
            success: false,
            error: "Cette adresse e-mail ou ce matricule est déjà enregistré sur Programas.",
          },
          409
        );
      }
      throw commitErr;
    }

    await vaultDeleteDoc(env, 'email_login_otps', emailKey).catch(() => {});
    await sendRegistrationConfirmationEmail(env, {
      toEmail: cleanEmail,
      toName: cleanName,
      matricule: cleanMat,
      campus: cleanCampus,
    }).catch(() => {});

    const syncToken = await signSyncToken(env, cleanMat, await shortPassTag(''));
    const safeUser = { ...studentPayload };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      user: safeUser,
    });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur vérification code e-mail.' }, 500);
  }
}

async function handleStudentRecoveryLookupPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'login'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const rawId = String(body?.identifier || body?.email || body?.matricule || '').trim();
    if (!rawId || rawId.length < 3) {
      return jsonResponse(
        { success: false, message: 'Veuillez saisir votre adresse e-mail ou votre numéro de matricule.' },
        400
      );
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc, isEmail } = await resolveStudentByIdentifierAdmin(env, oauthToken, rawId);
    if (!studentDoc) {
      return jsonResponse(
        {
          success: false,
          message: `Aucun compte étudiant trouvé pour "${rawId}".`,
        },
        404
      );
    }

    const canonicalMat = String(studentDoc.data.matricule || studentDoc.docId).toUpperCase();
    const rawName = String(studentDoc.data.displayName || 'Étudiant UPGC');
    const rawPhone = String(studentDoc.data.phone || '');
    const hasPhone = rawPhone.trim().length >= 8;
    const studentEmail = String(studentDoc.data.email || '').trim().toLowerCase();
    const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail);
    const hasBrevo = Boolean(String(env?.BREVO_API_KEY || '').trim());

    let otpSent = false;
    let maskedEmail: string | undefined;

    if (hasValidEmail && hasBrevo) {
      maskedEmail = maskEmailAddress(studentEmail);
      const lastSentAt = Number(studentDoc.data.recoveryOtpSentAt || 0);
      const nowMs = Date.now();
      if (nowMs - lastSentAt >= 30_000 || !studentDoc.data.recoveryOtpHash) {
        const otpCode = generate6DigitOtp();
        const otpHash = await hashPasswordPBKDF2(otpCode, 50000);
        const mailRes = await sendRecoveryOtpEmail(env, {
          toEmail: studentEmail,
          toName: rawName,
          otpCode,
        });
        if (!mailRes.ok) {
          return jsonResponse(
            {
              success: false,
              message: "Impossible d'envoyer le code OTP par e-mail pour le moment. Réessayez dans un instant.",
            },
            502
          );
        }
        await vaultPutDoc(
          env,
          'students',
          studentDoc.docId,
          {
            recoveryOtpHash: otpHash,
            recoveryOtpExpiresAt: nowMs + 10 * 60_000,
            recoveryOtpFails: 0,
            recoveryOtpSentAt: nowMs,
          },
          { merge: true }
        );
      }
      otpSent = true;
    }

    return jsonResponse({
      success: true,
      otpSent,
      account: {
        matricule: isEmail ? maskMatriculeValue(canonicalMat) : canonicalMat,
        maskedName: maskStudentName(rawName),
        rawDisplayName: '',
        hasPhone,
        maskedPhone: hasPhone ? maskPhoneNumber(rawPhone) : undefined,
        maskedEmail,
        requiresEmailOtp: otpSent,
        campus: String(studentDoc.data.campus || 'Campus UPGC Korhogo'),
      },
    });
  } catch (err: any) {
    return jsonResponse({ success: false, message: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleStudentRecoveryResetPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const turnstileCheck = await verifyTurnstileToken(
      extractTurnstileToken(body, request),
      request,
      env,
      'login'
    );
    if (!turnstileCheck.ok) {
      return jsonResponse(
        {
          success: false,
          turnstileError: true,
          error: turnstileCheck.message,
          message: turnstileCheck.message,
        },
        turnstileCheck.status || 403
      );
    }

    const rawId = String(body?.identifier || body?.email || body?.matricule || '').trim();
    const phoneInput = String(body?.phoneInput || '').trim();
    const nameInput = String(body?.nameInput || '').trim();
    const newPass = String(body?.newPass || '').trim();

    if (!rawId || newPass.length < 4) {
      return jsonResponse({ success: false, message: 'Identifiant ou nouveau mot de passe invalide (min 4 caractères).' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc } = await resolveStudentByIdentifierAdmin(env, oauthToken, rawId);
    if (!studentDoc) {
      return jsonResponse({ success: false, message: 'Compte introuvable.' }, 404);
    }

    if (studentDoc.data.isBlocked) {
      return jsonResponse(
        {
          success: false,
          message:
            "⚠️ Compte verrouillé pour sécurité. Présentez votre carte d'étudiant à l'administration CROU Korhogo.",
        },
        403
      );
    }

    const regPhone = String(studentDoc.data.phone || '');
    const regName = String(studentDoc.data.displayName || '');
    const hasPhone = regPhone.trim().length >= 8;
    const studentEmail = String(studentDoc.data.email || '').trim().toLowerCase();
    const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail);
    const hasBrevo = Boolean(String(env?.BREVO_API_KEY || '').trim());
    const otpInput = String(body?.otpCode || '').replace(/\D/g, '').trim();

    if (hasValidEmail && hasBrevo) {
      const storedOtpHash = String(studentDoc.data.recoveryOtpHash || '').trim();
      const expiresAt = Number(studentDoc.data.recoveryOtpExpiresAt || 0);
      const fails = Number(studentDoc.data.recoveryOtpFails || 0);

      if (!storedOtpHash || !expiresAt || Date.now() > expiresAt) {
        return jsonResponse(
          {
            success: false,
            message: 'Le code OTP a expiré ou est absent. Cliquez sur « Renvoyer le code » pour recevoir un nouveau code par e-mail.',
          },
          400
        );
      }
      if (fails >= 5) {
        return jsonResponse(
          {
            success: false,
            message: 'Trop de tentatives incorrectes. Demandez un nouveau code OTP par e-mail.',
          },
          429
        );
      }
      if (otpInput.length !== 6) {
        return jsonResponse(
          {
            success: false,
            message: 'Veuillez saisir le code OTP à 6 chiffres reçu dans votre boîte e-mail.',
          },
          400
        );
      }

      const otpCheck = await verifyPassword(otpInput, storedOtpHash);
      if (!otpCheck.matches) {
        await vaultPutDoc(
          env,
          'students',
          studentDoc.docId,
          { recoveryOtpFails: fails + 1 },
          { merge: true }
        );
        return jsonResponse(
          {
            success: false,
            message: `Code OTP incorrect (${Math.max(0, 4 - fails)} essai(s) restant(s)).`,
          },
          403
        );
      }
    } else {
      const fails = Number(studentDoc.data.recoveryOtpFails || 0);
      if (fails >= 5) {
        return jsonResponse(
          {
            success: false,
            message: "Trop de tentatives échouées. Adressez-vous à l'administration CROU Korhogo avec votre carte d'étudiant.",
          },
          429
        );
      }
      if (!hasPhone) {
        return jsonResponse(
          {
            success: false,
            message: "Ce compte n'a ni e-mail ni numéro vérifié. Présentez votre carte d'étudiant à l'administration CROU Korhogo pour réinitialiser l'accès.",
          },
          403
        );
      }

      const regDigitsAll = regPhone.replace(/\D/g, '');
      const inDigitsAll = phoneInput.replace(/\D/g, '');
      const compareLen = regDigitsAll.length >= 10 && inDigitsAll.length >= 10 ? 10 : 8;
      const phoneOk =
        inDigitsAll.length >= 8 &&
        regDigitsAll.slice(-compareLen) === inDigitsAll.slice(-compareLen);

      const normalizeName = (str: string) =>
        str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
      const nameOk = Boolean(regName) && normalizeName(nameInput) === normalizeName(regName);

      if (!phoneOk || !nameOk) {
        await vaultPutDoc(
          env,
          'students',
          studentDoc.docId,
          { recoveryOtpFails: fails + 1 },
          { merge: true }
        );
        return jsonResponse(
          {
            success: false,
            message: 'Le numéro de téléphone et le nom complet exact sont tous deux requis pour vérifier votre identité.',
          },
          403
        );
      }
    }

    const nowIso = new Date().toISOString();
    const updatedPhone = phoneInput || regPhone || undefined;
    const hashedNewPass = await hashPasswordPBKDF2(newPass);
    await vaultPutDoc(
      env,
      'students',
      studentDoc.docId,
      {
        passwordHash: hashedNewPass,
        recoveryOtpHash: null,
        recoveryOtpExpiresAt: null,
        recoveryOtpFails: 0,
        ...(updatedPhone ? { phone: updatedPhone } : {}),
        lastPasswordReset: nowIso,
        lastSync: nowIso,
      },
      { merge: true }
    );

    const canonicalMat = String(studentDoc.data.matricule || studentDoc.docId).toUpperCase();
    const mergedTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(studentDoc.data.firebaseUid, canonicalMat)
        ? String(studentDoc.data.firebaseUid)
        : null,
    });

    if (studentEmail && hasValidEmail) {
      await sendPasswordChangedAlertEmail(env, {
        toEmail: studentEmail,
        toName: regName || 'Étudiant UPGC',
        matricule: canonicalMat,
        source: 'otp',
      }).catch(() => {});
    }

    const pTag = await shortPassTag(hashedNewPass);
    const syncToken = await signSyncToken(env, canonicalMat, pTag);

    const safeUser: Record<string, any> = {
      ...studentDoc.data,
      matricule: canonicalMat,
      uid: studentDoc.data.uid || canonicalMat,
      role: studentDoc.data.role || 'student',
      savedTickets: mergedTickets,
      ...(updatedPhone ? { phone: updatedPhone } : {}),
    };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      message: 'Accès activé et mot de passe sécurisé avec succès !',
      user: safeUser,
    });
  } catch (err: any) {
    return jsonResponse({ success: false, message: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleAdminStudentsGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const url = new URL(request.url);
    const searchQ = String(url.searchParams.get('q') || '').trim();
    const limitParam = Math.max(1, Math.min(25000, Number(url.searchParams.get('limit') || 25000)));
    const offsetParam = Math.max(0, Math.floor(Number(url.searchParams.get('offset') || 0)));

    const summary = await vaultListStudentsSummary(env, oauthToken, {
      limit: limitParam,
      offset: offsetParam,
      query: searchQ,
      includeTodayDateFr: getAbidjanDisplayDate(),
      includeTicketsMode: 'active',
    });

    return jsonResponse({
      success: true,
      students: summary.students,
      totalStudents: summary.totalStudents,
      matchedCount: summary.matchedCount,
      totalBlocked: summary.totalBlocked,
      totalValidTicketsInAccounts: summary.totalValidTicketsInAccounts,
    });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur lecture étudiants.' }, 500);
  }
}

async function handleAdminFraudLogsRequest(request: Request, env: any): Promise<Response> {
  if (request.method === 'GET') {
    const blocked = await rateLimit(env, request, 'admin');
    if (blocked) return blocked;

    try {
      const oauthToken = await getServiceAccountTokenOptional(env);
      const adminCheck = await verifyAdminAuth(request, env, oauthToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
      }

      const docs = await vaultListCollection(env, oauthToken, 'fraud_logs', 200);
      const logs = docs.map((d) => d.data);
      return jsonResponse({ success: true, logs });
    } catch (err: any) {
      return jsonResponse({ success: false, error: err?.message || 'Erreur lecture fraudes.' }, 500);
    }
  }

  if (request.method === 'POST') {
    const blocked = await rateLimit(env, request, 'admin');
    if (blocked) return blocked;

    try {
      const oauthToken = await getServiceAccountTokenOptional(env);
      const adminCheck = await verifyAdminAuth(request, env, oauthToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
      }
      const body: any = await request.json().catch(() => null);
      if (!body || !body.reason) {
        return jsonResponse({ success: false, error: 'Données log fraude invalides.' }, 400);
      }
      const id = String(body.id || `fraud_${Math.random().toString(36).substring(2, 9)}_${Date.now()}`);
      const payload = {
        id,
        matricule: String(body.matricule || 'INCONNU').slice(0, 60),
        studentName: String(body.studentName || 'Étudiant').slice(0, 120),
        ticketNumber: String(body.ticketNumber || 'INCONNU').slice(0, 80),
        reason: String(body.reason).slice(0, 350),
        timestamp: String(body.timestamp || new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' })),
        severity: ['low', 'medium', 'critical'].includes(String(body.severity)) ? String(body.severity) : 'medium',
      };
      await vaultPutDoc(env, 'fraud_logs', id, payload);
      return jsonResponse({ success: true, id });
    } catch (err: any) {
      return jsonResponse({ success: false, error: err?.message || 'Erreur enregistrement fraude.' }, 500);
    }
  }

  return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
}

async function handleAdminLedgerRequest(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const url = new URL(request.url);
    const todayStr = getAbidjanDateString();

    if (request.method === 'GET') {
      const includeArchives = url.searchParams.get('archives') === '1';
      const todayDoc = await vaultGetDoc(env, oauthToken, 'daily_ledgers', todayStr);
      const archiveDocs = includeArchives
        ? await vaultListCollection(env, oauthToken, 'daily_archives', 200)
        : [];
      const ledger = todayDoc?.data || {
        date: todayStr,
        formattedDate: getAbidjanLongDate(),
        totalTicketsSold: 0,
        mealsValidated: 0,
        ticketsInCirculation: 0,
        revenueCollected: 0,
        servedTickets: [],
      };
      const archives = archiveDocs
        .map((a) => a.data)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      return jsonResponse({ success: true, ledger, archives });
    }

    if (request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      if (body?.action === 'archive_today') {
        const archivedRes = await vaultLedgerArchiveAtomic(env, {
          dateStr: todayStr,
          formattedDate: getAbidjanLongDate(),
        });
        const fresh = archivedRes?.ledger || {
          date: todayStr,
          formattedDate: getAbidjanLongDate(),
          shiftOpenedAt: new Date().toISOString(),
          totalTicketsSold: 0,
          paidTicketsSold: 0,
          adminGrantedTickets: 0,
          mealsValidated: 0,
          ticketsInCirculation: 0,
          revenueCollected: 0,
          servedTickets: [],
        };
        await emitLiveEvent(env, {
          scope: 'admin',
          event: 'ledger:updated',
          versionChannel: 'ledger',
          payload: { action: 'archive_today' },
        });
        return jsonResponse({ success: true, ledger: fresh, archived: archivedRes?.archived });
      }

      if (body?.action === 'record_validation' && body?.ticket) {
        const updated = await updateDailyLedgerOnScanServer(env, oauthToken, body.ticket);
        await emitLiveEvent(env, {
          scope: 'admin',
          event: 'ledger:updated',
          versionChannel: 'ledger',
          payload: { action: 'record_validation' },
        });
        return jsonResponse({ success: true, ledger: updated });
      }

      if (body?.action === 'record_sale') {
        const qty = Math.max(1, Math.min(200, Number(body?.quantity || 1)));
        const price = Math.max(100, Number(body?.pricePerTicket || 200));
        const updated = await updateDailyLedgerOnSaleServer(env, oauthToken, qty, price, {
          isAdminGrant: Boolean(body?.isAdminGrant),
        });
        await emitLiveEvent(env, {
          scope: 'admin',
          event: 'ledger:updated',
          versionChannel: 'ledger',
          payload: { action: 'record_sale' },
        });
        return jsonResponse({ success: true, ledger: updated });
      }
    }

    return jsonResponse({ success: false, error: 'Action non supportée.' }, 400);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur registre.' }, 500);
  }
}

async function handleAdminStudentActionPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const body: any = await request.json().catch(() => null);
    const action = String(body?.action || '').trim();
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    if (!matriculeInput) {
      return jsonResponse({ success: false, error: 'Matricule manquant.' }, 400);
    }

    const { studentDoc, dirDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, matriculeInput);
    if (!studentDoc) {
      return jsonResponse({ success: false, error: `Compte étudiant ${matriculeInput} introuvable.` }, 404);
    }

    const canonicalMat = String(studentDoc.data.matricule || matriculeInput).toUpperCase();
    const nowIso = new Date().toISOString();

    if (action === 'grant_tickets') {
      const qty = Math.max(1, Math.min(50, Number(body?.quantity || 1)));
      const activeUid = String(studentDoc.data.firebaseUid || studentDoc.data.uid || canonicalMat);
      const claimId = `ADMIN_GRANT_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const newTickets = await buildGeneratedMealTicketsServer(env, {
        studentName: String(studentDoc.data.displayName || `Étudiant ${canonicalMat}`),
        canonicalMat,
        activeUid,
        items: [
          {
            dishId: 'crouk-admin-grant',
            dishName: 'Ticket Repas CROU (Attribution Admin)',
            quantity: qty,
            mealType: new Date().getHours() >= 15 ? 'diner' : 'dejeuner',
            canteenId: 'resto-upgc-1',
            canteenName: 'Restaurant Universitaire 1 - Campus UPGC',
          },
        ],
        claimId,
      });

      const prevTickets = Array.isArray(studentDoc.data.savedTickets) ? studentDoc.data.savedTickets : [];
      const merged = compactStudentProfileTickets([...newTickets, ...prevTickets]);

      const ops: VaultCommitOp[] = [
        ...newTickets.map((t): VaultCommitOp => ({
          type: 'put',
          col: 'tickets',
          docId: String(t.ticketNumber),
          data: sanitizeMealTicketForFirestore(t),
          ifNotExists: true,
        })),
        {
          type: 'put',
          col: 'students',
          docId: studentDoc.docId,
          data: { savedTickets: merged, lastOrder: nowIso, lastSync: nowIso },
          merge: true,
        },
      ];

      await vaultCommit(env, ops);
      await updateDailyLedgerOnSaleServer(env, oauthToken, qty, 200, {
        saleKey: `grant:${claimId}`,
        isAdminGrant: true,
      });
      await emitLiveEvents(env, [
        {
          scope: 'student',
          matricule: canonicalMat,
          event: 'ticket:issued',
          payload: {
            count: qty,
            ticketNumbers: newTickets.map((t) => t.ticketNumber),
            source: 'admin_grant',
          },
        },
        {
          scope: 'admin',
          event: 'ledger:updated',
          versionChannel: 'ledger',
          payload: { matricule: canonicalMat, count: qty, isAdminGrant: true },
        },
        {
          scope: 'admin',
          event: 'students:updated',
          versionChannel: 'students',
          payload: { matricule: canonicalMat },
        },
      ]);
      return jsonResponse({
        success: true,
        message: `${qty} ticket(s) attribué(s) avec succès à ${studentDoc.data.displayName} (${canonicalMat}) !`,
        generatedTickets: newTickets,
      });
    }

    if (action === 'unblock' || action === 'reset_pin') {
      const shouldResetPin = action === 'reset_pin' || body?.resetPin !== false;
      const patch: Record<string, any> = {
        isBlocked: false,
        blockedReason: '',
        blockedAt: '',
        pinFails: 0,
        lastSync: nowIso,
      };
      if (shouldResetPin) {
        patch.pinSalt = null;
        patch.pinHash = null;
      }
      await vaultPutDoc(env, 'students', studentDoc.docId, patch, { merge: true });
      await emitLiveEvents(env, [
        {
          scope: 'student',
          matricule: canonicalMat,
          event: 'profile:updated',
          payload: { isBlocked: false },
        },
        {
          scope: 'admin',
          event: 'students:updated',
          versionChannel: 'students',
          payload: { matricule: canonicalMat },
        },
      ]);
      return jsonResponse({
        success: true,
        message: shouldResetPin
          ? `Le compte ${canonicalMat} a été débloqué et son code PIN réinitialisé.`
          : `Le compte ${canonicalMat} a été débloqué.`,
      });
    }

    if (action === 'reset_password') {
      const newPassword = String(body?.newPassword || '').trim();
      if (newPassword.length < 4) {
        return jsonResponse({ success: false, error: 'Mot de passe trop court (min 4 caractères).' }, 400);
      }
      const hashedResetPass = await hashPasswordPBKDF2(newPassword);
      await vaultPutDoc(
        env,
        'students',
        studentDoc.docId,
        { passwordHash: hashedResetPass, lastPasswordReset: nowIso, lastSync: nowIso },
        { merge: true }
      );
      if (studentDoc.data?.email) {
        await sendPasswordChangedAlertEmail(env, {
          toEmail: String(studentDoc.data.email),
          toName: String(studentDoc.data.displayName || 'Étudiant UPGC'),
          matricule: canonicalMat,
          source: 'admin',
        }).catch(() => {});
      }
      return jsonResponse({
        success: true,
        message: `Mot de passe réinitialisé pour ${canonicalMat}.`,
      });
    }

    if (action === 'delete_student') {
      const tickets = Array.isArray(studentDoc.data?.savedTickets) ? studentDoc.data.savedTickets : [];
      const validTicketsCount = tickets.filter((t: any) => t && t.status === 'valid').length;
      if (validTicketsCount > 0 && body?.forceDelete !== true) {
        return jsonResponse(
          {
            success: false,
            requiresForce: true,
            validTicketsCount,
            error: `Ce compte possède encore ${validTicketsCount} ticket(s) valide(s). Confirmez la suppression forcée.`,
          },
          409
        );
      }

      const cleanId = studentDoc.docId;
      await vaultDeleteDoc(env, 'students', cleanId);
      const dirIds = new Set<string>([cleanId]);
      if (dirDoc?.docId) dirIds.add(String(dirDoc.docId));
      const matSanitized = sanitizeMatriculeId(canonicalMat);
      if (matSanitized) dirIds.add(matSanitized);
      for (const did of dirIds) {
        await vaultDeleteDoc(env, 'student_directory', did).catch(() => {});
      }
      const deletedEmail = String(studentDoc.data?.email || '').trim().toLowerCase();
      if (deletedEmail && deletedEmail.includes('@')) {
        const delEmailKey = await computeEmailLockId(deletedEmail);
        if (delEmailKey) {
          const delCanon = canonicalizeEmail(deletedEmail);
          const remainingOwner = await vaultFindStudentByCanonicalEmail(
            env,
            oauthToken,
            delCanon,
            cleanId
          ).catch(() => null);
          if (remainingOwner) {
            await vaultPutDoc(env, 'email_directory', delEmailKey, {
              emailHash: delEmailKey,
              canonicalEmail: delCanon,
              email: String(remainingOwner.data?.email || deletedEmail).trim().toLowerCase(),
              matricule: String(remainingOwner.data?.matricule || remainingOwner.docId).toUpperCase(),
              studentDocId: remainingOwner.docId,
              firebaseUid: String(remainingOwner.data?.firebaseUid || remainingOwner.data?.uid || remainingOwner.docId),
              updatedAt: new Date().toISOString(),
            }, { merge: true }).catch(() => {});
          } else {
            await vaultDeleteDoc(env, 'email_directory', delEmailKey).catch(() => {});
          }
        }
      }

      await emitLiveEvent(env, {
        scope: 'admin',
        event: 'students:updated',
        versionChannel: 'students',
        payload: { action: 'delete_student', matricule: canonicalMat },
      });

      return jsonResponse({
        success: true,
        message: `Compte ${canonicalMat} supprimé définitivement.`,
      });
    }

    return jsonResponse({ success: false, error: 'Action admin inconnue.' }, 400);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur action admin.' }, 500);
  }
}

async function handleAdminStorageStatusGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const status = await getVaultStorageStatus(env);
    return jsonResponse({ success: true, ...status });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur statut stockage.' }, 500);
  }
}

async function handleAdminMigrateFromFirestorePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    if (!oauthToken) {
      return jsonResponse(
        {
          success: false,
          error: 'Importation des archives indisponible pour le moment.',
        },
        400
      );
    }

    const body: any = await request.json().catch(() => ({}));
    const result = await migrateAllFirestoreCollectionsToVault(env, oauthToken, {
      force: Boolean(body?.force),
    });

    try {
      if (typeof caches !== 'undefined' && (caches as any).default) {
        await Promise.allSettled([
          (caches as any).default.delete(DISHES_CACHE_KEY),
          (caches as any).default.delete(PUSH_STATS_CACHE_KEY),
        ]);
      }
    } catch {}

    return jsonResponse(result, 200);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur migration.' }, 500);
  }
}

export async function handleBackendApiRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  const handledPaths = new Set([
    '/api/admin/login',
    '/api/admin/passkey/register/options',
    '/api/admin/passkey/register/verify',
    '/api/admin/passkey/login/options',
    '/api/admin/passkey/login/verify',
    '/api/admin/passkey/list',
    '/api/admin/passkey',
    '/api/admin/passvoice/login/challenge',
    '/api/admin/passvoice/login/verify',
    '/api/admin/passvoice/config',
    '/api/admin/passvoice/enroll',
    '/api/admin/passvoice/train',
    '/api/admin/passvoice/test/challenge',
    '/api/admin/passvoice/test/verify',
    '/api/admin/passvoice/settings',
    '/api/admin/students',
    '/api/admin/fraud-logs',
    '/api/admin/ledger',
    '/api/admin/student-action',
    '/api/admin/storage-status',
    '/api/admin/migrate-from-firestore',
    '/api/canteens',
    '/api/admin/canteens',
    '/api/payments/claim',
    '/api/tickets/validate',
    '/api/turnstile/p2p-session',
    '/api/turnstile/p2p-active',
    '/api/turnstile/p2p-send',
    '/api/tickets/live-qr',
    '/api/tickets/wallet-pass',
    '/api/student/lookup',
    '/api/student/receipts',
    '/api/student/update-profile',
    '/api/student/email-login',
    '/api/student/email-register',
    '/api/student/email-otp-send',
    '/api/student/email-otp-verify',
    '/api/student/firebase-sync',
    '/api/security/turnstile-widget',
    '/api/auth/google-app',
    '/api/auth/google-bridge-code',
    '/api/auth/google-bridge-exchange',
    '/api/student/pin',
    '/api/student/recovery-lookup',
    '/api/student/recovery-reset',
    '/api/dishes/rate',
    '/api/dishes/ratings',
    '/api/mystery-game/current',
    '/api/mystery-game/vote',
    '/api/admin/mystery-game',
    '/api/admin/mystery-game/launch',
    '/api/admin/mystery-game/reveal',
    '/api/admin/mystery-game/archive',
  ]);

  const isPasskeyPrefix = url.pathname.startsWith('/api/admin/passkey/');
  if (!handledPaths.has(url.pathname) && !isPasskeyPrefix) {
    return null;
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': 'https://programas-upgc.metroone110.workers.dev',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Sync-Token',
      },
    });
  }

  if (url.pathname === '/api/admin/login' && request.method === 'POST') {
    return handleAdminLoginPost(request, env);
  }
  if (url.pathname === '/api/admin/passkey/register/options' && request.method === 'POST') {
    return handlePasskeyRegisterOptions(request, env);
  }
  if (url.pathname === '/api/admin/passkey/register/verify' && request.method === 'POST') {
    return handlePasskeyRegisterVerify(request, env);
  }
  if (url.pathname === '/api/admin/passkey/login/options' && request.method === 'POST') {
    return handlePasskeyLoginOptions(request, env);
  }
  if (url.pathname === '/api/admin/passkey/login/verify' && request.method === 'POST') {
    return handlePasskeyLoginVerify(request, env);
  }
  if (url.pathname === '/api/admin/passkey/list' && request.method === 'GET') {
    return handlePasskeyListOrDelete(request, env);
  }
  if ((url.pathname === '/api/admin/passkey' || url.pathname.startsWith('/api/admin/passkey/')) && request.method === 'DELETE') {
    return handlePasskeyListOrDelete(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/login/challenge' && request.method === 'POST') {
    return handlePassvoiceLoginChallengePost(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/login/verify' && request.method === 'POST') {
    return handlePassvoiceLoginVerifyPost(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/config' && request.method === 'GET') {
    return handlePassvoiceAdminConfigGet(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/enroll' && request.method === 'POST') {
    return handlePassvoiceAdminEnrollPost(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/train' && request.method === 'POST') {
    return handlePassvoiceAdminTrainPost(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/test/challenge' && request.method === 'POST') {
    return handlePassvoiceAdminTestChallengePost(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/test/verify' && request.method === 'POST') {
    return handlePassvoiceAdminTestVerifyPost(request, env);
  }
  if (url.pathname === '/api/admin/passvoice/settings' && request.method === 'POST') {
    return handlePassvoiceAdminSettingsPost(request, env);
  }
  if (url.pathname === '/api/payments/claim' && request.method === 'POST') {
    return handlePaymentsClaimPost(request, env);
  }
  if (url.pathname === '/api/tickets/validate' && request.method === 'POST') {
    return handleValidateTicketPost(request, env);
  }
  if (url.pathname === '/api/tickets/live-qr' && request.method === 'POST') {
    return handleTicketLiveQrPost(request, env);
  }
  if (url.pathname === '/api/student/lookup' && request.method === 'POST') {
    return handleStudentLookupPost(request, env);
  }
  if (url.pathname === '/api/student/update-profile' && request.method === 'POST') {
    return handleStudentUpdateProfilePost(request, env);
  }
  if (url.pathname === '/api/student/email-login' && request.method === 'POST') {
    return handleStudentEmailLoginPost(request, env);
  }
  if (url.pathname === '/api/student/email-register' && request.method === 'POST') {
    return handleStudentEmailRegisterPost(request, env);
  }
  if (url.pathname === '/api/student/email-otp-send' && request.method === 'POST') {
    return handleStudentEmailOtpSendPost(request, env);
  }
  if (url.pathname === '/api/student/email-otp-verify' && request.method === 'POST') {
    return handleStudentEmailOtpVerifyPost(request, env);
  }
  if (url.pathname === '/api/student/firebase-sync' && request.method === 'POST') {
    return handleStudentFirebaseSyncPost(request, env);
  }
  if (url.pathname === '/api/security/turnstile-widget' && request.method === 'GET') {
    return handleTurnstileWidgetPageGet(request, env);
  }
  if (url.pathname === '/api/auth/google-app' && request.method === 'GET') {
    return handleGoogleAppAuthPageGet(request);
  }
  if (url.pathname === '/api/auth/google-bridge-code' && request.method === 'POST') {
    return handleGoogleBridgeCodePost(request, env);
  }
  if (url.pathname === '/api/auth/google-bridge-exchange' && request.method === 'POST') {
    return handleGoogleBridgeExchangePost(request, env);
  }
  if (url.pathname === '/api/student/pin' && request.method === 'POST') {
    return handleStudentPinPost(request, env);
  }
  if (url.pathname === '/api/student/recovery-lookup' && request.method === 'POST') {
    return handleStudentRecoveryLookupPost(request, env);
  }
  if (url.pathname === '/api/student/recovery-reset' && request.method === 'POST') {
    return handleStudentRecoveryResetPost(request, env);
  }
  if (url.pathname === '/api/admin/students' && request.method === 'GET') {
    return handleAdminStudentsGet(request, env);
  }
  if (url.pathname === '/api/admin/fraud-logs') {
    return handleAdminFraudLogsRequest(request, env);
  }
  if (url.pathname === '/api/admin/ledger') {
    return handleAdminLedgerRequest(request, env);
  }
  if (url.pathname === '/api/admin/student-action' && request.method === 'POST') {
    return handleAdminStudentActionPost(request, env);
  }
  if (url.pathname === '/api/admin/storage-status' && request.method === 'GET') {
    return handleAdminStorageStatusGet(request, env);
  }
  if (url.pathname === '/api/admin/migrate-from-firestore' && request.method === 'POST') {
    return handleAdminMigrateFromFirestorePost(request, env);
  }
  if (url.pathname.startsWith('/api/mystery-game/') || url.pathname.startsWith('/api/admin/mystery-game')) {
    const mysteryRes = await handleMysteryGameRequest(request, env);
    if (mysteryRes) return mysteryRes;
  }
  if (url.pathname === '/api/canteens' && request.method === 'GET') {
    const rows = await vaultListCollection(env, '', 'canteens', 50);
    return jsonResponse({
      success: true,
      canteens: rows.map((r) => ({ id: r.docId, ...(r.data || {}) })),
    });
  }
  if (url.pathname === '/api/admin/canteens' && request.method === 'POST') {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }
    const body: any = await request.json().catch(() => null);
    const canteenId = String(body?.id || '').trim();
    if (!canteenId) {
      return jsonResponse({ success: false, error: 'Identifiant restaurant manquant.' }, 400);
    }
    const cleanStatus =
      body.status === 'ferme' || body.status === 'bientot_ouvert' ? body.status : 'ouvert';
    const cleanCrowd =
      body.crowdLevel === 'moyen' || body.crowdLevel === 'eleve' ? body.crowdLevel : 'faible';
    const saved = {
      id: canteenId,
      name: String(body.name || canteenId),
      campus: String(body.campus || 'Campus UPGC Korhogo'),
      city: String(body.city || 'Korhogo'),
      status: cleanStatus,
      crowdLevel: cleanCrowd,
      waitingTimeMinutes: Math.max(0, Math.round(Number(body.waitingTimeMinutes ?? 5))),
      openingHoursDejeuner: String(body.openingHoursDejeuner || '11h30 - 14h30'),
      openingHoursDiner: String(body.openingHoursDiner || '18h30 - 21h30'),
      address: String(body.address || ''),
      lat: Number(body.lat || 9.4174875),
      lng: Number(body.lng || -5.6225469),
      updatedAt: new Date().toISOString(),
      updatedBy: String(adminCheck.email || adminCheck.username || 'admin'),
    };
    await vaultPutDoc(env, 'canteens', canteenId, saved);
    await emitLiveEvents(env, [
      {
        scope: 'public',
        event: 'canteens:updated',
        versionChannel: 'canteens',
        payload: { canteenId, status: cleanStatus, crowdLevel: cleanCrowd },
      },
      {
        scope: 'admin',
        event: 'canteens:updated',
        versionChannel: 'canteens',
        payload: { canteenId },
      },
    ]);
    return jsonResponse({ success: true, canteen: saved });
  }

  if (url.pathname === '/api/student/receipts' && request.method === 'POST') {
    return handleStudentReceiptsPost(request, env);
  }
  if (url.pathname === '/api/turnstile/p2p-session' && request.method === 'POST') {
    return handleTurnstileP2pSessionPost(request, env);
  }
  if (url.pathname === '/api/turnstile/p2p-active' && request.method === 'GET') {
    return handleTurnstileP2pActiveGet(request, env);
  }
  if (url.pathname === '/api/turnstile/p2p-send' && request.method === 'POST') {
    return handleTurnstileP2pSendPost(request, env);
  }
  if (url.pathname === '/api/tickets/wallet-pass' && request.method === 'POST') {
    return handleTicketWalletPassPost(request, env);
  }
  if (url.pathname === '/api/dishes/rate' && request.method === 'POST') {
    return handleDishRatePost(request, env);
  }
  if (url.pathname === '/api/dishes/ratings' && request.method === 'GET') {
    return handleDishRatingsGet(env);
  }

  return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
}

function getAbidjanMonthKey(d: Date = new Date()): string {
  return getAbidjanDateString(d).slice(0, 7);
}

function getAbidjanMonthLabel(d: Date = new Date()): string {
  const raw = d.toLocaleDateString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    month: 'long',
    year: 'numeric',
  });
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Ce mois';
}

function normalizeMethodLabel(raw?: string): string {
  const m = String(raw || '').trim().toLowerCase();
  if (!m) return 'DexPay Mobile Money';
  if (m === 'wave') return 'Wave';
  if (m === 'orange' || m.includes('orange')) return 'Orange Money';
  if (m === 'mtn' || m.includes('mtn')) return 'MTN MoMo';
  if (m === 'moov' || m.includes('moov')) return 'Moov Money';
  if (m === 'djamo') return 'Djamo';
  if (m === 'carte' || m.includes('card')) return 'Carte bancaire';
  if (m === 'transfer') return 'Transfert CROU';
  return raw ? String(raw).trim() : 'DexPay Mobile Money';
}

function parseFrDisplayDateToMonthKey(displayDate?: string): string {
  const clean = String(displayDate || '').trim();
  const m = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}`;
  return '';
}

function normalizeDishKey(rawName?: string, rawId?: string): string {
  const cleanId = String(rawId || '').trim();
  const cleanName = String(rawName || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return cleanName || cleanId || 'plat-crou';
}

async function resolveAuthenticatedStudentFromRequest(
  request: Request,
  env: any,
  body: any
): Promise<{
  studentDoc: { docId: string; data: Record<string, any> } | null;
  canonicalMat: string;
  studentName: string;
  fbUid: string | null;
} | null> {
  const authHeader = request.headers.get('Authorization') || '';
  const syncTokenInput = String(
    body?.syncToken || request.headers.get('X-Sync-Token') || ''
  ).trim();
  const oauthToken = await getServiceAccountTokenOptional(env);

  let fbUser: { uid: string; email: string; emailVerified: boolean; displayName: string } | null = null;
  if (authHeader.startsWith('Bearer ')) {
    const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
    if (isTrustedFbUser(fb)) fbUser = fb;
  }
  const verifiedSync = syncTokenInput
    ? await verifyActiveSyncSession(env, oauthToken, syncTokenInput)
    : null;

  if (!fbUser && !verifiedSync) return null;

  let studentDoc: { docId: string; data: Record<string, any> } | null = null;
  if (fbUser) {
    const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
    if (byUid.length > 0) studentDoc = byUid[0];
    if (!studentDoc && fbUser.emailVerified && fbUser.email) {
      const byEmail = await findStudentByEmailAdmin(env, oauthToken, fbUser.email);
      if (byEmail) {
        const ownerFbUid = String(byEmail.data?.firebaseUid || '');
        if (!ownerFbUid || ownerFbUid === fbUser.uid) {
          studentDoc = byEmail;
        }
      }
    }
  }
  if (!studentDoc && verifiedSync?.studentDoc) {
    studentDoc = verifiedSync.studentDoc;
  }

  const canonicalMat = String(
    studentDoc?.data?.matricule ||
      verifiedSync?.matricule ||
      (fbUser ? `FB-${fbUser.uid.slice(0, 8).toUpperCase()}` : '')
  )
    .trim()
    .toUpperCase();

  if (!canonicalMat) return null;
  const studentName = String(
    studentDoc?.data?.displayName || fbUser?.displayName || `Étudiant ${canonicalMat}`
  );
  return {
    studentDoc,
    canonicalMat,
    studentName,
    fbUid: fbUser?.uid || (isRealFbUid(studentDoc?.data?.firebaseUid, canonicalMat) ? String(studentDoc?.data?.firebaseUid) : null),
  };
}

async function handleStudentReceiptsPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'ticketView');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => ({}));
    const caller = await resolveAuthenticatedStudentFromRequest(request, env, body);
    if (!caller) {
      return jsonResponse({ success: false, error: 'Authentification requise.' }, 401);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc, canonicalMat, studentName, fbUid } = caller;

    const [claimsByMat, claimsByUid, tickets, dexOrdersByMat] = await Promise.all([
      vaultQueryField(env, oauthToken, 'payment_claims', 'studentMatricule', canonicalMat, 120),
      fbUid ? vaultQueryField(env, oauthToken, 'payment_claims', 'firebaseUid', fbUid, 120) : Promise.resolve([]),
      collectAndReconcileStudentTickets({
        env,
        oauthToken,
        studentDoc,
        canonicalMatricule: canonicalMat,
        fbUid,
      }),
      vaultQueryField(env, oauthToken, 'dexpay_orders', 'studentMatricule', canonicalMat, 120),
    ]);

    const orderMap = new Map<string, Record<string, any>>();
    for (const o of dexOrdersByMat) {
      if (o?.docId) orderMap.set(o.docId, o.data || {});
      if (o?.data?.paymentId) orderMap.set(sanitizeMatriculeId(String(o.data.paymentId)), o.data || {});
    }

    const claimMap = new Map<string, { docId: string; data: Record<string, any> }>();
    for (const c of [...claimsByMat, ...claimsByUid]) {
      if (c?.docId) claimMap.set(c.docId, c);
    }

    const receipts: Array<Record<string, any>> = [];

    for (const [claimId, claim] of claimMap.entries()) {
      const upperClaimId = String(claimId || '').toUpperCase();
      if (
        upperClaimId.startsWith('ADMIN_GRANT_') ||
        upperClaimId.startsWith('FREE_') ||
        upperClaimId.startsWith('GIFT_') ||
        upperClaimId.startsWith('MYSTERY_') ||
        upperClaimId.startsWith('TEST_') ||
        upperClaimId.startsWith('DEMO_')
      ) {
        continue;
      }

      const d = claim.data || {};
      const orderMeta = orderMap.get(claimId) || {};
      const hasOrderMatch = Boolean(orderMeta && (orderMeta.paymentId || orderMeta.reference || orderMeta.amount));
      const isWorkerServerClaim = String(d.source || '').trim() === 'worker_claim_server';
      const hasExplicitPayMethod = Boolean(String(d.paymentMethod || orderMeta.paymentMethod || '').trim());

      // Exclude legacy sandbox/test claims that were never backed by a real payment gateway order or paymentMethod
      if (!isWorkerServerClaim && !hasOrderMatch && !hasExplicitPayMethod) {
        continue;
      }

      const ticketNums: string[] = Array.isArray(d.issuedTicketNumbers)
        ? d.issuedTicketNumbers.map((n: any) => String(n)).filter(Boolean)
        : [];

      const matchingTickets = tickets.filter((t: any) =>
        ticketNums.includes(String(t?.ticketNumber || '')) || String(t?.paymentClaimId || '') === claimId
      );

      const rawItems =
        Array.isArray(d.items) && d.items.length > 0
          ? d.items
          : Array.isArray(orderMeta.items) && orderMeta.items.length > 0
          ? orderMeta.items
          : [];

      const itemsMap = new Map<string, number>();
      if (rawItems.length > 0) {
        for (const it of rawItems) {
          const name = String(it?.dishName || 'Ticket Repas CROU');
          const qty = Math.max(1, Number(it?.quantity || 1));
          itemsMap.set(name, (itemsMap.get(name) || 0) + qty);
        }
      } else if (matchingTickets.length > 0) {
        for (const t of matchingTickets) {
          const name = String(t?.dishName || 'Ticket Repas CROU');
          itemsMap.set(name, (itemsMap.get(name) || 0) + 1);
        }
      } else {
        const count = Math.max(1, ticketNums.length || Math.round(Number(d.amount || 200) / 207));
        itemsMap.set('Ticket Repas CROU', count);
      }

      const items = Array.from(itemsMap.entries()).map(([dishName, quantity]) => ({
        dishName,
        quantity,
        unitPriceFcfa: 200,
      }));

      const ticketCount = Math.max(
        ticketNums.length,
        items.reduce((s, it) => s + it.quantity, 0)
      );
      const rawPaidAmount = Number(d.amount || orderMeta.amount || 0);
      if (rawPaidAmount <= 0) continue;

      const baseAmountFcfa = ticketCount * 200;
      const amountFcfa = Math.max(baseAmountFcfa, rawPaidAmount);
      const feesAmountFcfa = Math.max(0, amountFcfa - baseAmountFcfa);
      const createdAtIso = String(d.claimedAt || orderMeta.claimedAt || new Date().toISOString());
      const dt = new Date(createdAtIso);
      const safeDt = isNaN(dt.getTime()) ? new Date() : dt;

      receipts.push({
        id: claimId,
        reference: String(d.reference || orderMeta.reference || d.paymentId || claimId),
        paymentId: String(d.paymentId || claimId),
        studentName: String(d.studentName || studentName),
        studentMatricule: canonicalMat,
        amountFcfa,
        baseAmountFcfa,
        feesAmountFcfa,
        ticketCount,
        paymentMethod: normalizeMethodLabel(d.paymentMethod || orderMeta.paymentMethod),
        canteenName: String(
          d.canteenName || matchingTickets[0]?.canteenName || 'Restaurant Universitaire 1 - Campus UPGC'
        ),
        items,
        ticketNumbers: ticketNums.length > 0 ? ticketNums : matchingTickets.map((t: any) => String(t.ticketNumber)),
        createdAtIso,
        displayDate: getAbidjanDisplayDate(safeDt),
        displayTime: getAbidjanDisplayTime(safeDt),
        status: 'paid',
      });
    }

    receipts.sort((a, b) => {
      const ta = new Date(a.createdAtIso).getTime() || 0;
      const tb = new Date(b.createdAtIso).getTime() || 0;
      return tb - ta;
    });

    const currentMonthKey = getAbidjanMonthKey();
    let totalSpentFcfa = 0;
    let ticketsBoughtCount = 0;
    let ordersCount = 0;
    for (const r of receipts) {
      const rDate = new Date(r.createdAtIso);
      const rMonth = !isNaN(rDate.getTime())
        ? getAbidjanMonthKey(rDate)
        : parseFrDisplayDateToMonthKey(r.displayDate);
      if (rMonth === currentMonthKey) {
        totalSpentFcfa += Number(r.amountFcfa || 0);
        ticketsBoughtCount += Number(r.ticketCount || 0);
        ordersCount += 1;
      }
    }

    let mealsTakenCount = 0;
    for (const t of tickets) {
      if (t?.status !== 'used') continue;
      const usedIso = String(t?.usedAtIso || '');
      const mKey = usedIso
        ? getAbidjanMonthKey(new Date(usedIso))
        : parseFrDisplayDateToMonthKey(t?.date);
      if (mKey === currentMonthKey) {
        mealsTakenCount += 1;
      }
    }

    return jsonResponse({
      success: true,
      receipts,
      summary: {
        monthKey: currentMonthKey,
        monthLabel: getAbidjanMonthLabel(),
        totalSpentFcfa,
        ticketsBoughtCount,
        mealsTakenCount,
        subsidiesSavedFcfa: ticketsBoughtCount * 300,
        ordersCount,
      },
    });
  } catch (err: any) {
    console.error('handleStudentReceiptsPost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur chargement reçus.' }, 500);
  }
}

async function handleDishRatePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => ({}));
    const caller = await resolveAuthenticatedStudentFromRequest(request, env, body);
    if (!caller) {
      return jsonResponse({ success: false, error: 'Connectez-vous pour noter un plat.' }, 401);
    }

    const vote = body?.vote === 'down' ? 'down' : body?.vote === 'up' ? 'up' : null;
    if (!vote) {
      return jsonResponse({ success: false, error: 'Vote invalide (up ou down requis).' }, 400);
    }

    const dishName = String(body?.dishName || '').trim().slice(0, 140) || 'Plat CROU';
    const dishId = String(body?.dishId || '').trim().slice(0, 80);
    const ticketNumber = String(body?.ticketNumber || '').trim().toUpperCase().slice(0, 40);
    const dishKey = normalizeDishKey(dishName, dishId);
    const todayKey = getAbidjanDateString();

    const voteDocId = ticketNumber
      ? `rate_${sanitizeMatriculeId(`${ticketNumber}_${caller.canonicalMat}`)}`
      : `rate_${sanitizeMatriculeId(`${todayKey}_${dishKey}_${caller.canonicalMat}`)}`;

    const nowIso = new Date().toISOString();
    await vaultPutDoc(env, 'dish_ratings', voteDocId, {
      dishKey,
      ...(dishId ? { dishId } : {}),
      dishName,
      vote,
      matricule: caller.canonicalMat,
      ...(ticketNumber ? { ticketNumber } : {}),
      createdAt: nowIso,
    });

    const oauthToken = await getServiceAccountTokenOptional(env);
    const allVotesForDish = await vaultQueryField(env, oauthToken, 'dish_ratings', 'dishKey', dishKey, 1500);
    let upCount = 0;
    let downCount = 0;
    for (const v of allVotesForDish) {
      if (v?.data?.vote === 'up') upCount += 1;
      else if (v?.data?.vote === 'down') downCount += 1;
    }
    const totalVotes = upCount + downCount;
    const satisfactionPercent = totalVotes > 0 ? Math.round((upCount / totalVotes) * 100) : 100;

    const summary = {
      dishKey,
      ...(dishId ? { dishId } : {}),
      dishName,
      upCount,
      downCount,
      totalVotes,
      satisfactionPercent,
      updatedAt: nowIso,
    };

    await vaultPutDoc(env, 'dish_rating_totals', dishKey, summary);
    await emitLiveEvent(env, {
      scope: 'public',
      event: 'dishes:rated',
      versionChannel: 'dishes',
      payload: summary,
    });

    return jsonResponse({ success: true, summary });
  } catch (err: any) {
    console.error('handleDishRatePost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur enregistrement avis.' }, 500);
  }
}

async function handleDishRatingsGet(env: any): Promise<Response> {
  try {
    const rows = await vaultListCollection(env, '', 'dish_rating_totals', 300);
    const ratings: Record<string, any> = {};
    for (const r of rows) {
      const d = r?.data || {};
      const key = String(d.dishKey || r.docId);
      const entry = {
        dishKey: key,
        ...(d.dishId ? { dishId: String(d.dishId) } : {}),
        dishName: String(d.dishName || key),
        upCount: Number(d.upCount || 0),
        downCount: Number(d.downCount || 0),
        totalVotes: Number(d.totalVotes || 0),
        satisfactionPercent: Number(d.satisfactionPercent ?? 100),
      };
      ratings[key] = entry;
      if (entry.dishId) {
        ratings[entry.dishId] = entry;
      }
    }
    return jsonResponse({ success: true, ratings });
  } catch (err: any) {
    return jsonResponse({ success: false, ratings: {}, error: err?.message || 'Erreur avis.' }, 500);
  }
}

async function handleTicketWalletPassPost(request: Request, env: any): Promise<Response> {
  try {
    const body: any = await request.json().catch(() => null);
    const ticketNumberInput = String(body?.ticketNumber || '').trim().toUpperCase();
    if (!ticketNumberInput) {
      return jsonResponse({ success: false, error: 'Numéro de ticket manquant.' }, 400);
    }

    const auth = await resolveAuthenticatedStudentFromRequest(request, env, body);
    if (!auth) {
      return jsonResponse({ success: false, error: 'Connexion requise pour générer le Pass Portefeuille.' }, 401);
    }

    const blocked = await rateLimit(env, request, 'ticketView', auth.canonicalMat);
    if (blocked) return blocked;

    if (auth.studentDoc?.data?.isBlocked) {
      return jsonResponse({ success: false, error: 'Ce compte est bloqué.' }, 403);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const existingScan = await vaultGetDoc(env, oauthToken, 'ticket_scans', ticketNumberInput);
    if (existingScan) {
      return jsonResponse({ success: false, error: 'Ce ticket a déjà été scanné.' }, 409);
    }

    const savedTickets: any[] = Array.isArray(auth.studentDoc?.data?.savedTickets)
      ? auth.studentDoc!.data.savedTickets
      : [];
    let matchedTicket = savedTickets.find(
      (t) => String(t?.ticketNumber || '').trim().toUpperCase() === ticketNumberInput
    );

    if (!matchedTicket) {
      const serverTicketDoc = await vaultGetDoc(env, oauthToken, 'tickets', ticketNumberInput);
      if (serverTicketDoc) {
        const ownerMat = String(
          serverTicketDoc.data.studentMatricule || serverTicketDoc.data.studentId || ''
        ).toUpperCase();
        const sameUid = Boolean(
          auth.fbUid &&
            serverTicketDoc.data.firebaseUid &&
            String(serverTicketDoc.data.firebaseUid) === auth.fbUid
        );
        if (sameUid || normMat(ownerMat) === normMat(auth.canonicalMat)) {
          matchedTicket = serverTicketDoc.data;
        }
      }
    }

    if (!matchedTicket) {
      return jsonResponse({ success: false, error: 'Ticket introuvable pour cet étudiant.' }, 404);
    }
    if (matchedTicket.status === 'used') {
      return jsonResponse({ success: false, error: 'Ticket déjà utilisé.' }, 409);
    }

    const signed = await signTicketQrPayload(env, {
      tkt: ticketNumberInput,
      mat: String(matchedTicket.studentMatricule || auth.canonicalMat),
      cnt: String(matchedTicket.canteenId || 'resto-upgc-1'),
      dish: String(matchedTicket.dishName || 'Ticket Repas CROU'),
      date: String(matchedTicket.date || getAbidjanDisplayDate()),
      prc: Number(matchedTicket.price || 200),
      ts: Number(matchedTicket.qrTimestamp || Date.now()),
    });

    const caps = getWalletPassCapabilities(env);
    const googleWalletUrl = caps.googleWalletConfigured
      ? await createGoogleWalletSaveUrl(env, {
          ticketNumber: ticketNumberInput,
          dishName: String(matchedTicket.dishName || 'Ticket Repas CROU'),
          canteenName: String(matchedTicket.canteenName || 'Restaurant Universitaire UPGC'),
          mealType: String(matchedTicket.mealType || 'dejeuner'),
          date: String(matchedTicket.date || getAbidjanDisplayDate()),
          studentName: auth.studentName,
          studentMatricule: auth.canonicalMat,
          qrCodeData: signed.qrCodeData,
        })
      : null;

    return jsonResponse({
      success: true,
      capabilities: {
        googleWalletConfigured: Boolean(googleWalletUrl),
        appleWalletConfigured: caps.appleWalletConfigured,
      },
      googleWalletUrl,
      applePassUrl: null,
      passData: {
        ticketNumber: ticketNumberInput,
        dishName: String(matchedTicket.dishName || 'Ticket Repas CROU'),
        canteenName: String(matchedTicket.canteenName || 'Restaurant Universitaire UPGC'),
        mealType: String(matchedTicket.mealType || 'dejeuner'),
        date: String(matchedTicket.date || getAbidjanDisplayDate()),
        studentName: auth.studentName,
        studentMatricule: auth.canonicalMat,
        priceFcfa: Number(matchedTicket.price || 200),
        qrCodeData: signed.qrCodeData,
        deepLinkUrl: `https://programas-upgc.metroone110.workers.dev/?ticket=${encodeURIComponent(ticketNumberInput)}`,
      },
    });
  } catch (err: any) {
    console.error('handleTicketWalletPassPost error:', err);
    return jsonResponse(
      { success: false, error: err?.message || 'Erreur préparation Pass Portefeuille.' },
      500
    );
  }
}


// #4 — Rapport journalier automatique pour la Direction CROU (Cron 21h00 GMT, Lun-Sam)
export async function handleScheduledDailyAdminReport(env: any): Promise<void> {
  try {
    if (!String(env?.BREVO_API_KEY || '').trim()) return;

    const todayIso = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (GMT = Korhogo)
    const metaDoc = await vaultGetDoc(env, '', 'app_settings', 'daily_report_meta');
    if (metaDoc?.data?.lastSentDate === todayIso) return;

    const todayFr = getAbidjanDisplayDate();
    const {
      totalStudents,
      ticketsSoldToday,
      revenueTodayFcfa,
      ticketsScannedToday,
      fraudAlertsToday,
    } = await vaultGetDailyReportMetrics(env, todayIso, todayFr);

    const displayDate = new Date().toLocaleDateString('fr-FR', {
      timeZone: 'Africa/Abidjan',
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });

    const res = await sendDailyAdminReportEmail(env, {
      dateStr: displayDate,
      ticketsSoldToday,
      revenueTodayFcfa,
      ticketsScannedToday,
      fraudAlertsToday,
      totalStudents,
    });

    // Nightly consolidated snapshot backup inside ProgramasVault SQLite
    await Promise.allSettled([
      vaultPutDoc(env, 'vault_backups', todayIso, {
        date: todayIso,
        ticketsSoldToday,
        revenueTodayFcfa,
        ticketsScannedToday,
        fraudAlertsToday,
        totalStudents,
        createdAt: new Date().toISOString(),
      }),
    ]);

    if (res.ok) {
      await vaultPutDoc(
        env,
        'app_settings',
        'daily_report_meta',
        {
          lastSentDate: todayIso,
          ticketsSoldToday,
          revenueTodayFcfa,
          ticketsScannedToday,
          fraudAlertsToday,
          sentAt: new Date().toISOString(),
        },
        { merge: true }
      ).catch(() => {});
    }
  } catch (err) {
    console.error('handleScheduledDailyAdminReport error:', err);
  }
}

async function resolveAuthenticatedStudentForP2p(
  request: Request,
  env: any,
  oauthToken: string,
  syncTokenBody?: string
): Promise<{ matricule: string; displayName: string; photoURL?: string; studentDoc: { docId: string; data: Record<string, any> } | null } | null> {
  const authHeader = request.headers.get('Authorization') || '';
  const syncTok = String(syncTokenBody || request.headers.get('X-Sync-Token') || '').trim();

  if (authHeader.startsWith('Bearer ')) {
    const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
    if (isTrustedFbUser(fb)) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fb!.uid, 2);
      let doc = byUid[0] || null;
      if (!doc && fb!.emailVerified && fb!.email) {
        doc = await findStudentByEmailAdmin(env, oauthToken, fb!.email);
      }
      const mat = String(doc?.data?.matricule || '').trim().toUpperCase();
      if (mat) {
        return {
          matricule: mat,
          displayName: String(doc?.data?.displayName || fb!.displayName || 'Étudiant UPGC'),
          photoURL: String(doc?.data?.photoURL || '') || undefined,
          studentDoc: doc,
        };
      }
    }
  }

  if (syncTok) {
    const verified = await verifyActiveSyncSession(env, oauthToken, syncTok);
    if (verified && verified.matricule) {
      return {
        matricule: String(verified.matricule).trim().toUpperCase(),
        displayName: String(verified.studentDoc?.data?.displayName || 'Étudiant UPGC'),
        photoURL: String(verified.studentDoc?.data?.photoURL || '') || undefined,
        studentDoc: verified.studentDoc,
      };
    }
  }

  return null;
}

async function consumeOneValidTicketForWave(
  env: any,
  oauthToken: string,
  studentDoc: { docId: string; data: Record<string, any> } | null,
  fallbackMat: string,
  fallbackName: string
): Promise<
  | { outcome: 'valid'; ticket: any; studentCoordinates: any }
  | { outcome: 'no_ticket' | 'blocked'; message: string; studentCoordinates: any }
> {
  const resolved = studentDoc
    ? { studentDoc, dirDoc: null }
    : await resolveStudentDocByMatriculeAdmin(env, oauthToken, fallbackMat);
  const stData = resolved.studentDoc?.data || {};
  const stCoords = {
    displayName: String(stData.displayName || fallbackName || 'Étudiant UPGC'),
    matricule: String(stData.matricule || fallbackMat).trim().toUpperCase(),
    email: String(stData.email || ''),
    phone: String(stData.phone || ''),
    campus: String(stData.campus || resolved.dirDoc?.data?.campus || 'Campus UPGC Korhogo'),
    university: String(stData.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
    photoURL: String(stData.photoURL || ''),
    authProvider: String(stData.authProvider || ''),
  };

  if (stData.isBlocked) {
    await logFraudServer(env, {
      matricule: stCoords.matricule,
      studentName: stCoords.displayName,
      ticketNumber: 'P2P-VAGUE',
      reason: 'Passage Peer-to-Peer tenté sur un compte bloqué',
      severity: 'critical',
    }).catch(() => {});
    return {
      outcome: 'blocked',
      message: 'Compte bloqué',
      studentCoordinates: stCoords,
    };
  }

  const savedList: any[] = Array.isArray(stData.savedTickets) ? stData.savedTickets : [];
  const activeCandidates = savedList.filter(
    (t) => t && t.status === 'valid' && typeof t.ticketNumber === 'string' && t.ticketNumber.trim()
  );

  for (const cand of activeCandidates) {
    const cleanSerial = String(cand.ticketNumber).trim().toUpperCase();
    const alreadyScanned = await vaultGetDoc(env, oauthToken, 'ticket_scans', cleanSerial);
    if (alreadyScanned) continue;

    let serverTicketDoc = await vaultGetDoc(env, oauthToken, 'tickets', cleanSerial);
    if (!serverTicketDoc) {
      const byNum = await vaultQueryField(env, oauthToken, 'tickets', 'ticketNumber', cleanSerial, 2);
      if (byNum.length > 0) serverTicketDoc = byNum[0];
    }
    const baseTicket = serverTicketDoc?.data || cand;
    if (baseTicket.status === 'used') continue;

    const nowTime = getAbidjanDisplayTime();
    const nowIso = new Date().toISOString();
    const usedTicket = sanitizeMealTicketForFirestore({
      ...baseTicket,
      ticketNumber: cleanSerial,
      studentName: stCoords.displayName,
      studentMatricule: stCoords.matricule,
      status: 'used',
      usedTime: nowTime,
      usedAtIso: nowIso,
    });

    const scanLockPayload = {
      ticketNumber: cleanSerial,
      ticketId: String(usedTicket.id || cleanSerial),
      studentMatricule: stCoords.matricule,
      studentName: stCoords.displayName,
      dishName: String(usedTicket.dishName || 'Ticket Repas CROU'),
      scannedAt: nowIso,
      scannedTime: nowTime,
      scannedBy: 'p2p-vague',
    };

    const ops: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'ticket_scans',
        docId: cleanSerial,
        data: scanLockPayload,
        ifNotExists: true,
      },
      {
        type: 'put',
        col: 'tickets',
        docId: cleanSerial,
        data: usedTicket,
      },
    ];
    if (serverTicketDoc && serverTicketDoc.docId && serverTicketDoc.docId !== cleanSerial) {
      ops.push({
        type: 'put',
        col: 'tickets',
        docId: serverTicketDoc.docId,
        data: usedTicket,
      });
    }
    if (resolved.studentDoc) {
      const nextSaved = compactStudentProfileTickets(
        savedList.map((t: any) =>
          String(t?.ticketNumber || '').toUpperCase() === cleanSerial ||
          (usedTicket.id && t?.id === usedTicket.id)
            ? usedTicket
            : t
        )
      );
      ops.push({
        type: 'put',
        col: 'students',
        docId: resolved.studentDoc.docId,
        data: { savedTickets: nextSaved, lastSync: nowIso },
        merge: true,
      });
    }

    try {
      await vaultCommit(env, ops);
    } catch (commitErr: any) {
      if (commitErr instanceof ConflictError || commitErr?.alreadyExists || commitErr?.status === 409) {
        continue;
      }
      throw commitErr;
    }

    const updatedLedger = await updateDailyLedgerOnScanServer(env, oauthToken, usedTicket);
    await emitLiveEvents(env, [
      {
        scope: 'student',
        matricule: stCoords.matricule,
        event: 'ticket:used',
        payload: {
          ticketNumber: cleanSerial,
          usedTime: usedTicket.usedTime,
          dishName: usedTicket.dishName,
        },
      },
      {
        scope: 'admin',
        event: 'scan:new',
        versionChannel: 'ledger',
        payload: {
          ticketNumber: cleanSerial,
          matricule: stCoords.matricule,
          studentName: stCoords.displayName,
          dishName: usedTicket.dishName,
          mealsValidated: updatedLedger?.mealsValidated,
        },
      },
      {
        scope: 'admin',
        event: 'students:updated',
        versionChannel: 'students',
        payload: { matricule: stCoords.matricule },
      },
    ]);

    return { outcome: 'valid', ticket: usedTicket, studentCoordinates: stCoords };
  }

  return {
    outcome: 'no_ticket',
    message: 'Aucun ticket actif',
    studentCoordinates: stCoords,
  };
}

async function handleTurnstileP2pSessionPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }
    const body: any = await request.json().catch(() => ({}));
    const active = body?.active !== false;
    const sessionCode = String(body?.sessionCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8);
    if (!sessionCode) {
      return jsonResponse({ success: false, error: 'Code session manquant.' }, 400);
    }

    if (!active) {
      await callLiveHubP2p(env, '/p2p/unregister', 'POST', { sessionCode });
      return jsonResponse({ success: true, active: false, sessionCode });
    }

    const res = await callLiveHubP2p(env, '/p2p/register', 'POST', {
      sessionCode,
      canteenId: String(body?.canteenId || 'resto-upgc-1'),
      canteenName: String(body?.canteenName || 'Resto U UPGC Korhogo'),
      targetCount: body?.targetCount,
      strictGeo: body?.strictGeo,
      adminLat: body?.adminLat,
      adminLng: body?.adminLng,
      reset: Boolean(body?.reset),
    });
    return jsonResponse({
      success: Boolean(res?.ok),
      active: true,
      sessionCode,
      session: res?.session || null,
    });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur session P2P.' }, 500);
  }
}

async function handleTurnstileP2pActiveGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'ticketView');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const student = await resolveAuthenticatedStudentForP2p(request, env, oauthToken);
    if (!student) {
      return jsonResponse({ success: false, error: 'Connexion requise.' }, 401);
    }
    const res = await callLiveHubP2p(env, '/p2p/active', 'GET');
    const sessions = Array.isArray(res?.sessions) ? res.sessions : [];
    return jsonResponse({ success: true, sessions });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur tourniquets.' }, 500);
  }
}

async function handleTurnstileP2pSendPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => ({}));
    const oauthToken = await getServiceAccountTokenOptional(env);
    const student = await resolveAuthenticatedStudentForP2p(request, env, oauthToken, body?.syncToken);
    if (!student) {
      return jsonResponse({ success: false, error: 'Connexion requise.' }, 401);
    }

    if (!student.matricule || student.matricule.startsWith('FB-')) {
      return jsonResponse(
        { success: false, error: 'Complétez votre matricule UPGC dans votre Profil.' },
        400
      );
    }

    const sessionCode = String(body?.sessionCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8);
    if (!sessionCode) {
      return jsonResponse({ success: false, error: 'Saisissez le code affiché au tourniquet.' }, 400);
    }

    const sessionLookup = await callLiveHubP2p(env, '/p2p/get', 'POST', { sessionCode });
    const session = sessionLookup?.session;
    if (!session) {
      return jsonResponse(
        { success: false, error: `Code ${sessionCode} inactif ou expiré.` },
        404
      );
    }

    // Anti-intrus : contrôle périmètre GPS strict (priorité position réelle du contrôleur <= 60 m)
    const lat = typeof body?.lat === 'number' && Number.isFinite(body.lat) ? body.lat : null;
    const lng = typeof body?.lng === 'number' && Number.isFinite(body.lng) ? body.lng : null;
    const accuracy = typeof body?.accuracy === 'number' && Number.isFinite(body.accuracy) ? body.accuracy : null;
    let gpsVerified = false;
    let distanceMeters: number | undefined;

    if (lat !== null && lng !== null) {
      if (session.strictGeo && accuracy !== null && accuracy > 150) {
        return jsonResponse(
          {
            success: false,
            error: `Signal GPS trop imprécis (±${Math.round(accuracy)} m). Activez la localisation précise.`,
          },
          403
        );
      }
      const hasAdminCoords = typeof session.adminLat === 'number' && typeof session.adminLng === 'number';
      if (hasAdminCoords) {
        distanceMeters = Math.round(haversineDistanceMeters(lat, lng, session.adminLat, session.adminLng));
        const maxAllowed = session.strictGeo ? 65 : 110;
        if (distanceMeters > maxAllowed) {
          return jsonResponse(
            {
              success: false,
              error: `Trop loin du contrôleur (${distanceMeters} m). Approchez-vous du tourniquet.`,
            },
            403
          );
        }
        gpsVerified = true;
      } else {
        const canteenGeo = CANTEENS_GEO[session.canteenId] || CANTEENS_GEO['resto-upgc-1'];
        if (canteenGeo) {
          distanceMeters = Math.round(haversineDistanceMeters(lat, lng, canteenGeo.lat, canteenGeo.lng));
          const maxAllowed = session.strictGeo ? 85 : 120;
          if (distanceMeters > maxAllowed) {
            return jsonResponse(
              {
                success: false,
                error: `Hors zone réfectoire (${distanceMeters} m). Approchez-vous du tourniquet.`,
              },
              403
            );
          }
          gpsVerified = true;
        }
      }
    } else if (session.strictGeo) {
      return jsonResponse(
        {
          success: false,
          error: 'Position GPS requise. Autorisez la localisation sur votre téléphone.',
        },
        403
      );
    }

    // Verrou atomique par vague (anti double-appui & limite de capacité)
    const claimRes = await callLiveHubP2p(env, '/p2p/claim', 'POST', {
      sessionCode,
      matricule: student.matricule,
    });

    if (claimRes?.alreadyInWave && claimRes?.entry) {
      const existing: WaveEntry = claimRes.entry;
      return jsonResponse({
        success: existing.status === 'valid',
        alreadyValidated: true,
        status: existing.status,
        entry: existing,
        message:
          existing.status === 'valid'
            ? `Déjà validé (#${existing.rank}/${session.targetCount}).`
            : `Déjà vérifié : ${existing.message}`,
      });
    }

    if (!claimRes?.ok) {
      return jsonResponse(
        { success: false, error: claimRes?.error || 'Impossible de rejoindre cette vague.' },
        claimRes?.waveFull ? 409 : 400
      );
    }

    try {
      const validation = await consumeOneValidTicketForWave(
        env,
        oauthToken,
        student.studentDoc,
        student.matricule,
        student.displayName
      );

      const nowTime = getAbidjanDisplayTime();
      const entryDraft: WaveEntry =
        validation.outcome === 'valid'
          ? {
              rank: 0,
              matricule: validation.studentCoordinates.matricule,
              displayName: validation.studentCoordinates.displayName,
              photoURL: validation.studentCoordinates.photoURL || undefined,
              status: 'valid',
              ticketNumber: validation.ticket.ticketNumber,
              dishName: validation.ticket.dishName,
              message: 'Validé',
              source: 'p2p',
              gpsVerified,
              ...(distanceMeters !== undefined ? { distanceMeters } : {}),
              validatedAt: nowTime,
            }
          : {
              rank: 0,
              matricule: validation.studentCoordinates.matricule,
              displayName: validation.studentCoordinates.displayName,
              photoURL: validation.studentCoordinates.photoURL || undefined,
              status: validation.outcome,
              message: validation.outcome === 'blocked' ? 'Compte bloqué' : 'Sans ticket',
              source: 'p2p',
              gpsVerified,
              ...(distanceMeters !== undefined ? { distanceMeters } : {}),
              validatedAt: nowTime,
            };

      const committed = await callLiveHubP2p(env, '/p2p/commit-entry', 'POST', {
        sessionCode,
        entry: entryDraft,
      });
      const finalEntry: WaveEntry = committed?.entry || entryDraft;

      if (validation.outcome === 'valid') {
        if (student.studentDoc && !student.studentDoc.data?.nfcP2pEnabled) {
          await vaultPutDoc(
            env,
            'students',
            student.studentDoc.docId,
            { nfcP2pEnabled: true, nfcP2pUpdatedAt: new Date().toISOString() },
            { merge: true }
          ).catch(() => {});
        }
        return jsonResponse({
          success: true,
          status: 'valid',
          entry: finalEntry,
          message: `Validé · #${finalEntry.rank}/${session.targetCount}`,
        });
      }

      return jsonResponse(
        {
          success: false,
          status: validation.outcome,
          entry: finalEntry,
          error: validation.outcome === 'blocked' ? 'Compte bloqué.' : 'Aucun ticket actif.',
        },
        400
      );
    } catch (innerErr) {
      await callLiveHubP2p(env, '/p2p/release-claim', 'POST', {
        sessionCode,
        matricule: student.matricule,
      }).catch(() => {});
      throw innerErr;
    }
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur validation.' }, 500);
  }
}
