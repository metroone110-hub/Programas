export const TICKET_UNIT_PRICE = 200;
export const JEKO_COLLECTION_FEE_RATE = 0.015; // 1,5 % prélèvement Jeko à l'encaissement
export const JEKO_PAYOUT_FEE_RATE = 0.015; // 1,5 % prélèvement Jeko au transfert Wave / Mobile Money
export const JEKO_COMBINED_RETENTION =
  (1 - JEKO_COLLECTION_FEE_RATE) * (1 - JEKO_PAYOUT_FEE_RATE); // 0.970225

export interface TicketOrderPricing {
  ticketCount: number;
  baseAmount: number;
  feesAmount: number;
  grandTotal: number;
  netReceivedEstimate: number;
  effectiveUnitLabel: string;
}

/**
 * Adapte équitablement le montant payé par commande afin qu'après les deux
 * commissions Jeko (1,5 % paiement + 1,5 % transfert vers Wave / Mobile Money),
 * l'établissement perçoive au minimum 200 FCFA net juste par ticket, sans aucun
 * surcoût fixe supplémentaire de 7 F.
 */
export function calculateTicketOrderPricing(ticketCount: number): TicketOrderPricing {
  const safeCount = Math.max(1, Math.floor(Number(ticketCount) || 1));
  const baseAmount = safeCount * TICKET_UNIT_PRICE;
  const grandTotal = Math.ceil(baseAmount / JEKO_COMBINED_RETENTION);
  const feesAmount = grandTotal - baseAmount;
  const netReceivedEstimate = Math.round(grandTotal * JEKO_COMBINED_RETENTION);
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
