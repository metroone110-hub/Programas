/**
 * Jeko Partner API Payment Service (api.jeko.africa)
 * Production Configuration for CROU Korhogo (UPGC)
 *
 * Real Live Credentials:
 * - Store ID: 895f3110-845b-4d11-a291-f28dc954c0cd ("Programas")
 * - API Key ID: 32d9d6ef-d182-47bc-82ba-9c92c41510f3
 * - API Key: jeko_76053a559816e40d1db0edcf7976413a7aed85fdcc27cc6aadc0f0de9a9a85ec
 * - Webhook Secret: 2b685054e12f163038602111f54a7d4bc3b9dc3e64df899761f50088c1d1e6e0
 */

export type JekoSupportedMethod = 'wave' | 'orange' | 'mtn' | 'moov' | 'djamo' | 'jeko';

export interface JekoTransactionDetails {
  id?: string;
  amount?: {
    amount: number;
    currency: string;
  };
  fees?: {
    amount: number;
    currency: string;
  };
  status?: string;
  counterpartLabel?: string;
  counterpartIdentifier?: string;
  description?: string;
  executedAt?: string;
}

export interface JekoPaymentRequestResponse {
  id: string;
  storeId: string;
  reference: string;
  type: string;
  paymentMethod: string;
  status: 'pending' | 'success' | 'paid' | 'failed' | 'error';
  redirectUrl?: string;
  errorReason?: string | null;
  transaction?: JekoTransactionDetails;
}

export interface InitiatePaymentParams {
  amount: number; // In FCFA, e.g. 200, 400, 2000 FCFA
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

export interface JekoTransactionResult {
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

const env = (import.meta as any).env || {};

// Real Jeko Production Credentials
export const JEKO_CONFIG = {
  apiKey: env.VITE_JEKO_API_KEY || 'jeko_76053a559816e40d1db0edcf7976413a7aed85fdcc27cc6aadc0f0de9a9a85ec',
  apiKeyId: env.VITE_JEKO_API_KEY_ID || '32d9d6ef-d182-47bc-82ba-9c92c41510f3',
  storeId: env.VITE_JEKO_STORE_ID || '895f3110-845b-4d11-a291-f28dc954c0cd',
  webhookSecret: env.JEKO_WEBHOOK_SECRET || '2b685054e12f163038602111f54a7d4bc3b9dc3e64df899761f50088c1d1e6e0',
  partnerApiEndpoint: 'https://api.jeko.africa/partner_api/payment_requests',
  currency: 'XOF' as const
};

/**
 * Format phone number to international E.164 (+225XXXXXXXXXX)
 */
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

/**
 * Normalizes payment method name for Jeko Partner API enum
 * Enum choices supported by Jeko: ["orange", "wave", "mtn", "moov", "djamo", "jeko"]
 */
export function normalizeJekoMethod(method?: string): JekoSupportedMethod {
  const m = (method || 'wave').toLowerCase();
  if (m.includes('wave')) return 'wave';
  if (m.includes('orange')) return 'orange';
  if (m.includes('mtn')) return 'mtn';
  if (m.includes('moov')) return 'moov';
  if (m.includes('djamo')) return 'djamo';
  if (m.includes('carte') || m.includes('card') || m.includes('cb') || m.includes('visa')) return 'djamo';
  if (m.includes('jeko')) return 'jeko';
  return 'wave';
}

/**
 * Generates an auditable CROU transaction reference
 */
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

/**
 * Creates direct payment request using the official Jeko Partner API specification.
 * In production (.workers.dev), always goes through /api/jeko/payment_requests so Cloudflare
 * Turnstile & Rate Limiting cannot be bypassed.
 */
export async function createDirectPayment(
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
  }
): Promise<JekoPaymentRequestResponse> {
  const reference = generateCrouReference(orderId, attempt);
  const amountCents = Math.round(amountFCFA * 100);
  const paymentMethod = normalizeJekoMethod(methodName);
  const formattedPhone = formatIvorianPhone(payerPhone);

  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const origin = isHttps ? window.location.origin : 'https://crou.ci';
  const successUrl = `${origin}/payment/success?reference=${reference}&order=${orderId}&status=success`;
  const errorUrl = `${origin}/payment/error?reference=${reference}&order=${orderId}&status=error`;

  const requestBody = {
    storeId: JEKO_CONFIG.storeId,
    amountCents,
    amount: amountFCFA,
    currency: JEKO_CONFIG.currency,
    reference,
    orderId,
    paymentMethod,
    ...(metadata?.studentMatricule ? { studentMatricule: metadata.studentMatricule } : {}),
    ...(metadata?.studentName ? { studentName: metadata.studentName } : {}),
    ...(metadata?.firebaseUid ? { firebaseUid: metadata.firebaseUid } : {}),
    ...(metadata?.items && metadata.items.length > 0 ? { items: metadata.items } : {}),
    ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {}),
    paymentDetails: {
      type: 'redirect',
      data: {
        paymentMethod,
        ...(formattedPhone ? { payerPhone: formattedPhone } : {}),
        successUrl,
        errorUrl
      }
    }
  };

  // 1. Try backend proxy first (verifies Cloudflare Turnstile + Rate Limiting + handles CORS)
  let proxyRejectedError: Error | null = null;
  let proxyAvailable = false;

  try {
    const proxyRes = await fetch('/api/jeko/payment_requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': JEKO_CONFIG.apiKey,
        'X-API-KEY-ID': JEKO_CONFIG.apiKeyId
      },
      body: JSON.stringify(requestBody)
    });

    if (proxyRes.ok) {
      proxyAvailable = true;
      const data = await proxyRes.json();
      if (data && (data.redirectUrl || data.id)) {
        return data as JekoPaymentRequestResponse;
      }
    } else if (proxyRes.status !== 404) {
      proxyAvailable = true;
      const errJson = await proxyRes.json().catch(() => null);
      console.warn('Proxy response status:', proxyRes.status, errJson);
      proxyRejectedError = new Error(
        errJson?.message ||
          errJson?.errors?.[0]?.message ||
          (proxyRes.status === 429
            ? 'Trop de tentatives de paiement. Veuillez patienter quelques instants.'
            : 'Vérification de sécurité Turnstile refusée. Veuillez réessayer.')
      );
    }
  } catch (err) {
    console.warn('Local proxy attempt note:', err);
  }

  if (proxyRejectedError) {
    throw proxyRejectedError;
  }

  // Never allow client-side direct fallback in production when backend proxy exists
  if (proxyAvailable || !isLocalDevPreviewHost()) {
    throw new Error('Impossible de joindre le serveur de paiement sécurisé. Vérifiez votre connexion et réessayez.');
  }

  // 2. Local dev fallback ONLY (Vite dev without Worker proxy)
  try {
    const response = await fetch(JEKO_CONFIG.partnerApiEndpoint, {
      method: 'POST',
      headers: {
        'X-API-KEY': JEKO_CONFIG.apiKey,
        'X-API-KEY-ID': JEKO_CONFIG.apiKeyId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });

    if (response.ok) {
      const data = await response.json();
      return data as JekoPaymentRequestResponse;
    }

    const errJson = await response.json().catch(() => null);
    const errMsg = errJson?.message || errJson?.errors?.[0]?.message || `Erreur Jeko (${response.status})`;

    if (attempt < 3 && errMsg.includes('reference') && !turnstileToken) {
      console.warn(`Jeko payment request retry attempt ${attempt + 1} with fresh reference...`);
      return createDirectPayment(orderId, amountFCFA, methodName, payerPhone, attempt + 1);
    }

    throw new Error(errMsg);
  } catch (err: any) {
    console.error('Jeko Partner API error:', err);
    throw new Error(err.message || 'Impossible d\'initialiser le paiement Jeko. Veuillez vérifier votre connexion.');
  }
}

/**
 * Checks payment status via official GET /partner_api/payment_requests/{paymentRequestId}
 */
export async function checkPaymentStatus(
  paymentRequestIdOrReference: string
): Promise<'success' | 'pending' | 'failed' | 'error'> {
  if (!paymentRequestIdOrReference) return 'error';

  const isConfirmedPaid = (data: any): boolean => {
    if (!data || typeof data !== 'object') return false;
    const topStatus = String(data.status || '').toLowerCase();
    const txStatus = String(data.transaction?.status || '').toLowerCase();
    return (
      topStatus === 'success' ||
      topStatus === 'paid' ||
      txStatus === 'success' ||
      txStatus === 'paid'
    );
  };

  // 1. Try local proxy first
  try {
    const proxyRes = await fetch(`/api/jeko/payment_requests/${encodeURIComponent(paymentRequestIdOrReference)}`, {
      headers: {
        'X-API-KEY': JEKO_CONFIG.apiKey,
        'X-API-KEY-ID': JEKO_CONFIG.apiKeyId
      },
      cache: 'no-store'
    });
    if (proxyRes.ok) {
      const data = await proxyRes.json();
      if (isConfirmedPaid(data)) return 'success';
      const st = String(data?.status || '').toLowerCase();
      if (st === 'failed' || st === 'cancelled' || st === 'canceled' || st === 'expired') return 'failed';
      if (st === 'pending' || st === 'created' || st === 'processing') return 'pending';
    }
  } catch {
    // Proceed to direct call
  }

  // 2. Direct call to Jeko Partner API with real keys
  try {
    const response = await fetch(
      `https://api.jeko.africa/partner_api/payment_requests/${encodeURIComponent(paymentRequestIdOrReference)}`,
      {
        method: 'GET',
        headers: {
          'X-API-KEY': JEKO_CONFIG.apiKey,
          'X-API-KEY-ID': JEKO_CONFIG.apiKeyId
        },
        cache: 'no-store'
      }
    );

    if (response.ok) {
      const data: JekoPaymentRequestResponse = await response.json();
      if (isConfirmedPaid(data)) return 'success';
      const st = String(data?.status || '').toLowerCase();
      if (st === 'failed' || st === 'cancelled' || st === 'canceled' || st === 'expired') return 'failed';
      return 'pending';
    }

    if (response.status === 404 || response.status >= 400) {
      return 'error';
    }
  } catch (err) {
    console.warn('checkPaymentStatus direct error:', err);
    return 'error';
  }

  return 'pending';
}

/**
 * Polling helper: checks payment status every intervalMs until success, error, or timeout
 * Exactly as in the official Jeko documentation snippet provided
 */
export function pollPaymentStatus(
  paymentRequestId: string,
  onStatusChange: (status: 'success' | 'pending' | 'failed' | 'error') => void,
  intervalMs: number = 6000,
  timeoutMs: number = 300000
): () => void {
  let isCancelled = false;

  const intervalId = setInterval(async () => {
    if (isCancelled) {
      clearInterval(intervalId);
      return;
    }

    const status = await checkPaymentStatus(paymentRequestId);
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

/**
 * Main payment initiation wrapper for CROU app
 */
export async function initiateJekoPayment(
  params: InitiatePaymentParams
): Promise<JekoTransactionResult> {
  const orderId = params.customReference || `${Date.now()}`;

  const res = await createDirectPayment(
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
      items: params.items
    }
  );

  return {
    success: true,
    reference: res.reference,
    transactionId: res.id,
    redirectUrl: res.redirectUrl,
    status: res.status === 'paid' || res.status === 'success' ? 'SUCCESS' : 'PENDING',
    message: 'Demande de paiement Jeko initialisée.',
    amount: params.amount,
    currency: 'XOF',
    paymentMethod: params.paymentMethod || 'wave',
    timestamp: new Date().toISOString()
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

const PENDING_PAYMENT_KEY = 'crouk_pending_jeko_payment';

export function savePendingPayment(data: PendingPaymentData): void {
  try {
    localStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn('Unable to save pending payment to localStorage:', err);
  }
}

export function getPendingPayment(): PendingPaymentData | null {
  try {
    const raw = localStorage.getItem(PENDING_PAYMENT_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function clearPendingPayment(): void {
  try {
    localStorage.removeItem(PENDING_PAYMENT_KEY);
  } catch {}
}
