/**
 * DexPay Africa Payment Gateway Configuration (api.dexpay.africa)
 * All sensitive API keys (DEXPAY_API_KEY, DEXPAY_API_SECRET, DEXPAY_WEBHOOK_SECRET)
 * live strictly server-side in Cloudflare Workers Secrets.
 */

export interface DexPayConfig {
  environment: 'sandbox' | 'live';
  currency: 'XOF';
  proxyEndpoint: string;
}

const env = (import.meta as any).env || {};

export const dexpayConfig: DexPayConfig = {
  environment: (env.VITE_DEXPAY_ENVIRONMENT as 'sandbox' | 'live') || 'live',
  currency: 'XOF',
  proxyEndpoint: '/api/dexpay/checkout-sessions',
};

export function createDexPaySessionPayload(params: {
  amount: number;
  studentMatricule: string;
  studentName: string;
  dishName: string;
  ticketQuantity: number;
}) {
  const reference = `CROUK-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://programas-upgc.metroone110.workers.dev';

  return {
    reference,
    item_name: `Achat ${params.ticketQuantity} ticket(s) Resto U CROU Korhogo - ${params.dishName}`,
    amount: params.amount,
    currency: dexpayConfig.currency,
    success_url: `${origin}/payment/success?reference=${encodeURIComponent(reference)}&status=success`,
    failure_url: `${origin}/payment/error?reference=${encodeURIComponent(reference)}&status=error`,
  };
}
