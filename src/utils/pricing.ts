export const TICKET_UNIT_PRICE = 200;
export const DEXPAY_COLLECTION_FEE_RATE = 0.015; // Ajustement frais d'encaissement DexPay
export const DEXPAY_PAYOUT_FEE_RATE = 0.015; // Ajustement frais de transfert Wave / Mobile Money
export const DEXPAY_COMBINED_RETENTION =
  (1 - DEXPAY_COLLECTION_FEE_RATE) * (1 - DEXPAY_PAYOUT_FEE_RATE); // 0.970225

export interface TicketOrderPricing {
  ticketCount: number;
  baseAmount: number;
  feesAmount: number;
  grandTotal: number;
  netReceivedEstimate: number;
  effectiveUnitLabel: string;
}

/**
 * Adapte équitablement le montant payé par commande via DexPay afin que
 * l'établissement perçoive au minimum 200 FCFA net par ticket repas.
 */
export function calculateTicketOrderPricing(ticketCount: number): TicketOrderPricing {
  const safeCount = Math.max(1, Math.floor(Number(ticketCount) || 1));
  const baseAmount = safeCount * TICKET_UNIT_PRICE;
  const grandTotal = Math.ceil(baseAmount / DEXPAY_COMBINED_RETENTION);
  const feesAmount = grandTotal - baseAmount;
  const netReceivedEstimate = Math.round(grandTotal * DEXPAY_COMBINED_RETENTION);
  const unitAvg = grandTotal / safeCount;
  const effectiveUnitLabel = unitAvg.toLocaleString('fr-FR', {
    minimumFractionDigits: Number.isInteger(unitAvg) ? 0 : 1,
    maximumFractionDigits: 1
  });

  return {
    ticketCount: safeCount,
    baseAmount,
    feesAmount,
    grandTotal,
    netReceivedEstimate,
    effectiveUnitLabel
  };
}
