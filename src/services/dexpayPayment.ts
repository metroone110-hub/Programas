import { auth } from './firebase';

/**
 * DexPay Africa Checkout Sessions Service (via sécurisé Cloudflare Worker Proxy /api/dexpay/*)
 * Toutes les clés API DexPay (x-api-key, x-api-secret, DEXPAY_WEBHOOK_SECRET)
 * sont stockées exclusivement côté serveur.
 */

export type DexPaySupportedMethod = 'wave' | 'orange' | 'mtn' | 'moov' | 'djamo' | 'carte';

export interface DexPayCheckoutSessionResponse {
  id: string;
  reference: string;
  status: string;
  amount?: number;
  currency?: string;
  redirectUrl?: string;
  checkout_url?: string;
  payment_url?: string;
  url?: string;
  message?: string;
}

export interface InitiatePaymentParams {
  amount: number; // In FCFA (XOF), e.g. 207, 413, 2062
  studentMatricule?: string;
  studentName?: string;
  firebaseUid?: string;
  studentPhone?: string;
  items?: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    mealType: 'dejeuner' | 'diner';
    canteenId: string;
    canteenName: string;
  }>;
  orderDescription?: string;
  ticketQuantity?: number;
  paymentMethod?: string;
  customReference?: string;
  turnstileToken?: string;
}

export interface DexPayTransactionResult {
  success: boolean;
  reference: string;
  transactionId?: string;
  redirectUrl?: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  message: string;
  amount: number;
  currency: 'XOF';
  paymentMethod: string;
  timestamp: string;
}

export const DEXPAY_CONFIG = {
  proxyEndpoint: '/api/dexpay/checkout-sessions',
  currency: 'XOF' as const,
};

export function formatIvorianPhone(rawPhone?: string): string {
  if (!rawPhone) return '';
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('225') && digits.length === 13) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+225${digits}`;
  }
  return rawPhone.trim().startsWith('+') ? rawPhone.trim() : `+${digits}`;
}

export function normalizePaymentMethod(method?: string): DexPaySupportedMethod {
  const m = (method || 'wave').toLowerCase();
  if (m.includes('wave')) return 'wave';
  if (m.includes('orange')) return 'orange';
  if (m.includes('mtn')) return 'mtn';
  if (m.includes('moov')) return 'moov';
  if (m.includes('djamo')) return 'djamo';
  if (m.includes('carte') || m.includes('card') || m.includes('cb') || m.includes('visa')) return 'carte';
  return 'wave';
}

export function generateCrouReference(baseOrderId?: string, attempt: number = 1): string {
  if (baseOrderId) {
    const cleanId = baseOrderId.replace(/[^a-zA-Z0-9_-]/g, '');
    return attempt > 1 ? `CROUK-${cleanId}-T${attempt}` : `CROUK-${cleanId}`;
  }
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `CROUK-${ts}-${rand}`;
}

function isLocalDevPreviewHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.run.app');
}

function hasLeadingZeroBits(bytes: Uint8Array, bits: number): boolean {
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (bytes[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((bytes[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

async function solvePowChallenge(challenge: string, difficulty: number): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const encoder = new TextEncoder();
  const batchSize = 64;
  for (let base = 0; base < 200_000; base += batchSize) {
    const candidates = Array.from({ length: batchSize }, (_, idx) => (base + idx).toString(36));
    const digests = await Promise.all(
      candidates.map((nonce) => crypto.subtle.digest('SHA-256', encoder.encode(`${challenge}:${nonce}`)))
    );
    for (let i = 0; i < digests.length; i++) {
      if (hasLeadingZeroBits(new Uint8Array(digests[i]), difficulty)) {
        return candidates[i];
      }
    }
  }
  return null;
}

export async function fetchServerSecurityChallenge(action: string = 'recharge'): Promise<string | null> {
  try {
    const initRes = await fetch(`/api/security/challenge?action=${encodeURIComponent(action)}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!initRes.ok) return null;
    const initData: any = await initRes.json().catch(() => null);
    if (!initData?.success) return null;

    if (typeof initData.token === 'string' && initData.token.startsWith('fbsec.')) {
      return initData.token;
    }

    if (typeof initData.challenge === 'string' && typeof initData.difficulty === 'number') {
      const powNonce = await solvePowChallenge(initData.challenge, initData.difficulty);
      if (!powNonce) return null;
      const solveRes = await fetch('/api/security/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          action: initData.action || action,
          challenge: initData.challenge,
          powNonce,
        }),
      });
      if (!solveRes.ok) return null;
      const solveData: any = await solveRes.json().catch(() => null);
      if (solveData?.success && typeof solveData?.token === 'string' && solveData.token.startsWith('fbsec.')) {
        return solveData.token;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function extractCheckoutUrl(data: any): string {
  if (!data || typeof data !== 'object') return '';
  const nested = data.data || data.session || data.checkout_session || {};
  return String(
    data.redirectUrl ||
      data.checkout_url ||
      data.payment_url ||
      data.redirect_url ||
      data.url ||
      data.link ||
      nested.checkout_url ||
      nested.payment_url ||
      nested.redirect_url ||
      nested.redirectUrl ||
      nested.url ||
      nested.link ||
      ''
  ).trim();
}

function extractSessionId(data: any, fallbackRef: string): string {
  if (!data || typeof data !== 'object') return fallbackRef;
  const nested = data.data || data.session || data.checkout_session || {};
  return String(
    data.id ||
      data.session_id ||
      data.sessionId ||
      data.checkout_session_id ||
      nested.id ||
      nested.session_id ||
      nested.sessionId ||
      fallbackRef
  ).trim();
}

function translateDexPayErrorMessage(errJson: any, status: number): string {
  const rawMsg = String(errJson?.message || errJson?.error || errJson?.errors?.[0]?.message || '');
  if (status === 401 || status === 403) {
    if (errJson?.turnstileError) {
      return rawMsg || 'Vérification de sécurité refusée. Veuillez réessayer.';
    }
    return rawMsg || 'Accès passerelle DexPay refusé. Vérifiez les clés API serveur.';
  }
  if (/invalid.*phone|payerphone/i.test(rawMsg)) {
    return 'Numéro de téléphone Mobile Money invalide. Vérifiez les 10 chiffres (ex : 07 00 00 00 00).';
  }
  if (status === 429) {
    return 'Trop de tentatives de paiement. Veuillez patienter quelques instants.';
  }
  if (status === 503) {
    return rawMsg || 'Passerelle DexPay non configurée côté serveur.';
  }
  if (rawMsg) return rawMsg;
  return "Impossible d'initialiser la session de paiement DexPay. Veuillez réessayer.";
}

export async function createCheckoutSession(
  orderId: string,
  amountFCFA: number,
  methodName: string = 'wave',
  payerPhone?: string,
  attempt: number = 1,
  turnstileToken?: string,
  metadata?: {
    studentMatricule?: string;
    studentName?: string;
    firebaseUid?: string;
    items?: InitiatePaymentParams['items'];
    ticketQuantity?: number;
    itemName?: string;
  }
): Promise<DexPayCheckoutSessionResponse> {
  const reference = generateCrouReference(orderId, attempt);
  const paymentMethod = normalizePaymentMethod(methodName);
  const formattedPhone = formatIvorianPhone(payerPhone);

  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const origin = isHttps ? window.location.origin : 'https://programas-upgc.metroone110.workers.dev';
  const successUrl = `${origin}/payment/success?reference=${encodeURIComponent(reference)}&order=${encodeURIComponent(orderId)}&status=success`;
  const failureUrl = `${origin}/payment/error?reference=${encodeURIComponent(reference)}&order=${encodeURIComponent(orderId)}&status=error`;

  const computedQty =
    metadata?.ticketQuantity ||
    (Array.isArray(metadata?.items)
      ? metadata.items.reduce((sum, it) => sum + Math.max(1, Number(it?.quantity || 1)), 0)
      : 1);

  const itemName =
    metadata?.itemName ||
    (metadata?.items && metadata.items.length === 1
      ? `${metadata.items[0].dishName} (${computedQty} ticket${computedQty > 1 ? 's' : ''})`
      : `Tickets Repas CROU Korhogo (${computedQty}x)`);

  const requestBody = {
    reference,
    item_name: itemName,
    amount: Math.round(amountFCFA),
    currency: DEXPAY_CONFIG.currency,
    success_url: successUrl,
    failure_url: failureUrl,
    orderId,
    quantity: computedQty,
    paymentMethod,
    ...(formattedPhone ? { payerPhone: formattedPhone } : {}),
    ...(metadata?.studentMatricule ? { studentMatricule: metadata.studentMatricule } : {}),
    ...(metadata?.studentName ? { studentName: metadata.studentName } : {}),
    ...(metadata?.firebaseUid ? { firebaseUid: metadata.firebaseUid } : {}),
    ...(metadata?.items && metadata.items.length > 0 ? { items: metadata.items } : {}),
    ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {}),
  };

  let proxyRejectedError: Error | null = null;
  let proxyAvailable = false;

  const proxyHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const tok = await auth.currentUser?.getIdToken().catch(() => null);
    if (tok) proxyHeaders['Authorization'] = `Bearer ${tok}`;
  } catch {}

  try {
    const proxyRes = await fetch(DEXPAY_CONFIG.proxyEndpoint, {
      method: 'POST',
      headers: proxyHeaders,
      body: JSON.stringify(requestBody),
    });

    if (proxyRes.ok) {
      proxyAvailable = true;
      const data = await proxyRes.json();
      const redirectUrl = extractCheckoutUrl(data);
      const id = extractSessionId(data, reference);
      if (redirectUrl || id) {
        return {
          ...data,
          id,
          reference: String(data?.reference || reference),
          status: String(data?.status || 'pending'),
          redirectUrl,
          checkout_url: redirectUrl,
        };
      }
    } else if (proxyRes.status !== 404) {
      proxyAvailable = true;
      let errJson = await proxyRes.json().catch(() => null);
      let effectiveStatus = proxyRes.status;
      if (
        proxyRes.status === 403 &&
        errJson?.turnstileError &&
        (!turnstileToken || !turnstileToken.startsWith('fbsec.'))
      ) {
        const fallbackTok = await fetchServerSecurityChallenge('recharge');
        if (fallbackTok) {
          const retryRes = await fetch(DEXPAY_CONFIG.proxyEndpoint, {
            method: 'POST',
            headers: proxyHeaders,
            body: JSON.stringify({ ...requestBody, 'cf-turnstile-response': fallbackTok }),
          });
          if (retryRes.ok) {
            const retryData = await retryRes.json();
            const redirectUrl = extractCheckoutUrl(retryData);
            const id = extractSessionId(retryData, reference);
            if (redirectUrl || id) {
              return {
                ...retryData,
                id,
                reference: String(retryData?.reference || reference),
                status: String(retryData?.status || 'pending'),
                redirectUrl,
                checkout_url: redirectUrl,
              };
            }
          } else {
            effectiveStatus = retryRes.status;
            errJson = await retryRes.json().catch(() => errJson);
          }
        }
      }
      console.warn('DexPay proxy response status:', effectiveStatus, errJson);
      proxyRejectedError = new Error(translateDexPayErrorMessage(errJson, effectiveStatus));
    }
  } catch (err) {
    console.warn('DexPay proxy attempt note:', err);
  }

  if (proxyRejectedError) {
    throw proxyRejectedError;
  }

  if (proxyAvailable || !isLocalDevPreviewHost()) {
    throw new Error('Impossible de joindre le serveur de paiement sécurisé. Vérifiez votre connexion et réessayez.');
  }

  throw new Error("Impossible d'initialiser le paiement DexPay. Veuillez réessayer.");
}

export async function checkPaymentStatus(
  sessionIdOrReference: string,
  referenceHint?: string
): Promise<'success' | 'pending' | 'failed' | 'error'> {
  if (!sessionIdOrReference) return 'error';

  const isConfirmedPaid = (data: any): boolean => {
    if (!data || typeof data !== 'object') return false;
    const nested = data.data || data.session || {};
    if (data.paid === true || data.is_paid === true || nested.paid === true || nested.is_paid === true) {
      return true;
    }
    const paidSet = new Set(['success', 'succeeded', 'paid', 'completed', 'complete', 'approved', 'confirmed', 'captured']);
    return [data.status, data.payment_status, data.state, nested.status, nested.payment_status, data.transaction?.status]
      .some((v) => paidSet.has(String(v || '').trim().toLowerCase()));
  };

  const isConfirmedFailed = (data: any): boolean => {
    if (!data || typeof data !== 'object') return false;
    const nested = data.data || data.session || {};
    const failSet = new Set(['failed', 'fail', 'error', 'cancelled', 'canceled', 'expired', 'declined', 'rejected', 'abandoned']);
    return [data.status, data.payment_status, data.state, nested.status, nested.payment_status, data.transaction?.status]
      .some((v) => failSet.has(String(v || '').trim().toLowerCase()));
  };

  try {
    const querySuffix = referenceHint ? `?reference=${encodeURIComponent(referenceHint)}` : '';
    const proxyRes = await fetch(
      `/api/dexpay/checkout-sessions/${encodeURIComponent(sessionIdOrReference)}${querySuffix}`,
      { cache: 'no-store' }
    );
    if (proxyRes.ok) {
      const data = await proxyRes.json();
      if (isConfirmedPaid(data)) return 'success';
      if (isConfirmedFailed(data)) return 'failed';
      return 'pending';
    }
    if (proxyRes.status >= 400) {
      return 'error';
    }
  } catch (err) {
    console.warn('checkPaymentStatus DexPay proxy error:', err);
    return 'error';
  }

  return 'pending';
}

export function pollPaymentStatus(
  sessionId: string,
  onStatusChange: (status: 'success' | 'pending' | 'failed' | 'error') => void,
  intervalMs: number = 5000,
  timeoutMs: number = 300000,
  referenceHint?: string
): () => void {
  let isCancelled = false;

  const intervalId = setInterval(async () => {
    if (isCancelled) {
      clearInterval(intervalId);
      return;
    }

    const status = await checkPaymentStatus(sessionId, referenceHint);
    onStatusChange(status);

    if (status === 'success' || status === 'failed') {
      clearInterval(intervalId);
    }
  }, intervalMs);

  const timeoutId = setTimeout(() => {
    clearInterval(intervalId);
    if (!isCancelled) {
      onStatusChange('error');
    }
  }, timeoutMs);

  return () => {
    isCancelled = true;
    clearInterval(intervalId);
    clearTimeout(timeoutId);
  };
}

export async function initiateDexPayPayment(
  params: InitiatePaymentParams
): Promise<DexPayTransactionResult> {
  const orderId = params.customReference || `${Date.now()}`;

  const res = await createCheckoutSession(
    orderId,
    params.amount,
    params.paymentMethod,
    params.studentPhone,
    1,
    params.turnstileToken,
    {
      studentMatricule: params.studentMatricule,
      studentName: params.studentName,
      firebaseUid: params.firebaseUid,
      items: params.items,
      ticketQuantity: params.ticketQuantity,
      itemName: params.orderDescription,
    }
  );

  const resolvedUrl = extractCheckoutUrl(res);
  const statusLower = String(res.status || '').toLowerCase();

  return {
    success: true,
    reference: res.reference,
    transactionId: res.id,
    redirectUrl: resolvedUrl,
    status: statusLower === 'paid' || statusLower === 'success' || statusLower === 'completed' ? 'SUCCESS' : 'PENDING',
    message: 'Session de paiement DexPay initialisée.',
    amount: params.amount,
    currency: 'XOF',
    paymentMethod: params.paymentMethod || 'wave',
    timestamp: new Date().toISOString(),
  };
}

export interface PendingPaymentData {
  transactionId?: string;
  reference: string;
  orderId: string;
  amount: number;
  studentMatricule?: string;
  items?: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    mealType: 'dejeuner' | 'diner';
    canteenId: string;
    canteenName: string;
  }>;
  paymentMethod: string;
  timestamp: number;
}

const PENDING_PAYMENT_KEY = 'crouk_pending_dexpay_payment';
const LEGACY_PENDING_PAYMENT_KEY = 'crouk_pending_jeko_payment';

export function savePendingPayment(data: PendingPaymentData): void {
  try {
    localStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn('Unable to save pending payment to localStorage:', err);
  }
}

export function getPendingPayment(): PendingPaymentData | null {
  try {
    const raw = localStorage.getItem(PENDING_PAYMENT_KEY) || localStorage.getItem(LEGACY_PENDING_PAYMENT_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function clearPendingPayment(): void {
  try {
    localStorage.removeItem(PENDING_PAYMENT_KEY);
    localStorage.removeItem(LEGACY_PENDING_PAYMENT_KEY);
  } catch {}
}
