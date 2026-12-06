import React, { useEffect, useState } from 'react';
import { X, Receipt, ChevronRight, Utensils, Loader2 } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { MonthlySpendingSummary, PaymentReceipt, UserProfile } from '../types';
import { buildLocalReceiptsFallback, fetchStudentReceiptsAndSummary } from '../services/receiptsService';
import { triggerHaptic } from '../utils/haptics';
import { ReceiptModal } from './ReceiptModal';

interface Props {
  user: UserProfile | null;
  isOpen: boolean;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

export const ReceiptsHistoryModal: React.FC<Props> = ({ user, isOpen, onClose, onToast }) => {
  const [receipts, setReceipts] = useState<PaymentReceipt[]>([]);
  const [summary, setSummary] = useState<MonthlySpendingSummary | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);

  useEffect(() => {
    if (!isOpen || !user) return;
    let cancelled = false;
    const local = buildLocalReceiptsFallback(user);
    setReceipts(local.receipts);
    setSummary(local.summary);
    setIsLoading(true);

    fetchStudentReceiptsAndSummary(user)
      .then((res) => {
        if (cancelled) return;
        setReceipts(res.receipts);
        setSummary(res.summary);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, user]);

  return (
    <>
      <AnimatePresence>
        {isOpen && user && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 overflow-hidden select-none">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={onClose}
              className="fixed inset-0 bg-black/60 backdrop-blur-[6px]"
            />

            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 32, stiffness: 360, mass: 0.9 }}
              className="relative z-10 w-full sm:max-w-lg bg-[var(--ios-surface)] text-[var(--ios-fg)] rounded-t-[30px] sm:rounded-[30px] shadow-2xl border-t sm:border border-[var(--ios-border)] flex flex-col max-h-[90dvh] overflow-hidden"
              style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 16px)' }}
            >
              <div className="sm:hidden pt-2.5 pb-1 flex justify-center flex-shrink-0">
                <div className="w-10 h-1.5 rounded-full bg-[var(--ios-fg-tertiary)] opacity-45" />
              </div>

              <div className="px-5 py-4 border-b border-[var(--ios-border)] flex items-center justify-between flex-shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-[14px] bg-[#ea580c] text-white flex items-center justify-center">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-[18px] font-extrabold leading-tight">Reçus & Dépenses</h3>
                    <p className="text-[12.5px] text-[var(--ios-fg-secondary)]">
                      {summary?.monthLabel || 'Historique DexPay & CROU'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Fermer l'historique des reçus"
                  className="ios-btn-spring w-10 h-10 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 overflow-y-auto flex-1 space-y-5">
                {/* Monthly Summary Strip — only shown once at least one real purchase exists */}
                {summary && receipts.length > 0 && (
                  <div className="p-4 sm:p-5 rounded-[22px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--ios-fg-secondary)]">
                        Bilan · {summary.monthLabel}
                      </span>
                      {isLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ea580c]" />}
                    </div>

                    <div className="grid grid-cols-3 gap-3 divide-x divide-[var(--ios-border)]">
                      <div>
                        <span className="text-[11.5px] text-[var(--ios-fg-secondary)] block">Dépensé</span>
                        <span className="text-[18px] font-extrabold text-[var(--ios-fg)] tabular-nums">
                          {summary.totalSpentFcfa.toLocaleString('fr-FR')} F
                        </span>
                      </div>
                      <div className="pl-3">
                        <span className="text-[11.5px] text-[var(--ios-fg-secondary)] block">Repas pris</span>
                        <span className="text-[18px] font-extrabold text-[#ea580c] tabular-nums">
                          {summary.mealsTakenCount}
                        </span>
                      </div>
                      <div className="pl-3">
                        <span className="text-[11.5px] text-[var(--ios-fg-secondary)] block">Subvention</span>
                        <span className="text-[18px] font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                          +{summary.subsidiesSavedFcfa.toLocaleString('fr-FR')} F
                        </span>
                      </div>
                    </div>

                    <p className="text-[12px] text-[var(--ios-fg-secondary)] leading-snug pt-2 border-t border-[var(--ios-border)]">
                      {summary.ordersCount} commande{summary.ordersCount > 1 ? 's' : ''} ce mois · tarif subventionné CROU 200 FCFA au lieu de 500 FCFA.
                    </p>
                  </div>
                )}

                {/* Receipts list */}
                <div className="space-y-2.5">
                  {receipts.length > 0 && (
                    <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--ios-fg-secondary)] block px-1">
                      Paiements ({receipts.length})
                    </span>
                  )}

                  {receipts.length === 0 && isLoading ? (
                    <div className="py-12 flex flex-col items-center justify-center gap-2.5 text-[var(--ios-fg-secondary)]">
                      <Loader2 className="w-6 h-6 animate-spin text-[#ea580c]" />
                      <span className="text-[13px] font-medium">Vérification des paiements...</span>
                    </div>
                  ) : receipts.length === 0 ? (
                    <div className="py-10 text-center space-y-2">
                      <Utensils className="w-8 h-8 mx-auto text-[#ea580c] opacity-70" />
                      <p className="text-[15px] font-bold">Aucun reçu enregistré</p>
                      <p className="text-[13px] text-[var(--ios-fg-secondary)] max-w-xs mx-auto">
                        Vos reçus Wave, Orange Money, MTN et Moov apparaissent automatiquement après chaque achat.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-[22px] border border-[var(--ios-border)] bg-[var(--ios-bg)] overflow-hidden divide-y divide-[var(--ios-border)]">
                      {receipts.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            triggerHaptic('light');
                            setSelectedReceipt(r);
                          }}
                          className="w-full min-h-[68px] px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors touch-manipulation"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[14.5px] font-extrabold text-[var(--ios-fg)] truncate">
                              <span className="truncate">
                                {r.ticketCount} ticket{r.ticketCount > 1 ? 's' : ''} · {r.items[0]?.dishName || 'Resto U'}
                              </span>
                            </div>
                            <p className="text-[12.5px] text-[var(--ios-fg-secondary)] mt-0.5 truncate">
                              {r.displayDate} · {r.displayTime} · {r.paymentMethod}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 flex-shrink-0">
                            <div className="text-right">
                              <span className="font-extrabold text-[15px] text-[#ea580c] tabular-nums block">
                                {r.amountFcfa.toLocaleString('fr-FR')} F
                              </span>
                              <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                                Payé
                              </span>
                            </div>
                            <ChevronRight className="w-4 h-4 text-[var(--ios-fg-tertiary)]" />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <ReceiptModal
        receipt={selectedReceipt}
        isOpen={Boolean(selectedReceipt)}
        onClose={() => setSelectedReceipt(null)}
        onToast={onToast}
      />
    </>
  );
};
