import React, { useMemo, useState } from 'react';
import { X, Share2, Download, Receipt, Loader2 } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { PaymentReceipt } from '../types';
import { downloadReceiptPng, renderReceiptToPng } from '../utils/receiptGenerator';
import { shareNativeContent } from '../utils/nativeShare';
import { triggerHaptic } from '../utils/haptics';

interface Props {
  receipt: PaymentReceipt | null;
  isOpen: boolean;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

function buildBarcodeBars(seedText: string): number[] {
  const s = String(seedText || 'PROGRAMAS-UPGC-CROU');
  const bars: number[] = [2, 1, 2, 1, 1, 3];
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    bars.push((code % 3) + 1);
    bars.push(((code >> 2) % 2) + 1);
    bars.push(((code >> 4) % 3) + 1);
    if (bars.length >= 52) break;
  }
  bars.push(2, 1, 3, 1, 2);
  return bars;
}

const SawtoothEdge: React.FC<{ flip?: boolean }> = ({ flip = false }) => (
  <div
    aria-hidden="true"
    className={`w-full h-3 overflow-hidden ${flip ? 'rotate-180' : ''}`}
    style={{
      backgroundImage:
        'linear-gradient(135deg, #fbfaf4 50%, transparent 50%), linear-gradient(225deg, #fbfaf4 50%, transparent 50%)',
      backgroundPosition: '0 0',
      backgroundSize: '12px 12px',
      backgroundRepeat: 'repeat-x',
    }}
  />
);

export const ReceiptModal: React.FC<Props> = ({ receipt, isOpen, onClose, onToast }) => {
  const [isBusy, setIsBusy] = useState<'share' | 'download' | null>(null);

  const barcodeBars = useMemo(
    () => buildBarcodeBars(receipt?.reference || receipt?.id || 'CROU'),
    [receipt?.reference, receipt?.id]
  );

  const handleShareImage = async () => {
    if (!receipt || isBusy) return;
    triggerHaptic('light');
    setIsBusy('share');
    try {
      const { file } = await renderReceiptToPng(receipt);
      const res = await shareNativeContent({
        title: `Reçu Programas · ${receipt.amountFcfa.toLocaleString('fr-FR')} F CFA`,
        text: `Reçu officiel CROU Korhogo — ${receipt.ticketCount} ticket(s) réglé(s) via ${receipt.paymentMethod} (${receipt.reference}).`,
        files: [file],
      });
      if (res.outcome === 'copied') {
        onToast?.('Détails du reçu copiés dans le presse-papiers.');
      } else if (res.outcome === 'shared') {
        onToast?.('Reçu partagé !');
      }
    } catch {
      onToast?.('Impossible de partager le reçu pour le moment.');
    } finally {
      setIsBusy(null);
    }
  };

  const handleDownloadPng = async () => {
    if (!receipt || isBusy) return;
    triggerHaptic('medium');
    setIsBusy('download');
    try {
      await downloadReceiptPng(receipt);
      onToast?.('Reçu téléchargé en image PNG.');
    } catch {
      onToast?.('Erreur lors du téléchargement du reçu.');
    } finally {
      setIsBusy(null);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && receipt && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4 overflow-hidden select-none">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-[6px]"
          />

          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 32, stiffness: 360, mass: 0.9 }}
            className="relative z-10 w-full sm:max-w-md bg-[var(--ios-surface)] text-[var(--ios-fg)] rounded-t-[30px] sm:rounded-[30px] shadow-2xl border-t sm:border border-[var(--ios-border)] flex flex-col max-h-[92dvh] overflow-hidden"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 16px)' }}
          >
            <div className="sm:hidden pt-2.5 pb-1 flex justify-center flex-shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-[var(--ios-fg-tertiary)] opacity-45" />
            </div>

            <div className="px-5 py-3.5 border-b border-[var(--ios-border)] flex items-center justify-between flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-[12px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-[17px] font-extrabold leading-tight">Reçu de caisse</h3>
                  <p className="text-[12px] text-[var(--ios-fg-secondary)]">
                    CROU Korhogo · Justificatif officiel
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Fermer le reçu"
                className="ios-btn-spring w-10 h-10 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Desk surface cradling the physical thermal paper receipt */}
            <div className="p-4 sm:p-5 overflow-y-auto flex-1 bg-[#1e1e22]/10 dark:bg-black/35">
              <div className="max-w-[360px] mx-auto drop-shadow-[0_18px_28px_rgba(0,0,0,0.22)]">
                {/* Top Sawtooth Paper Edge */}
                <SawtoothEdge flip />

                {/* Authentic Thermal Paper Sheet */}
                <div className="bg-[#fbfaf4] text-[#18181b] px-5 py-4 space-y-4 font-mono">
                  {/* Merchant Thermal Masthead */}
                  <div className="text-center space-y-0.5 pb-3 border-b border-dashed border-[#c7c0ad]">
                    <div className="text-[14px] font-black tracking-[0.14em] uppercase">
                      PROGRAMAS · CROU KORHOGO
                    </div>
                    <div className="text-[11px] font-semibold text-[#57534e]">
                      {receipt.canteenName}
                    </div>
                    <div className="text-[10.5px] text-[#78716c] tabular-nums">
                      {receipt.displayDate} · {receipt.displayTime} · {receipt.paymentMethod}
                    </div>
                  </div>

                  {/* Amount & Official Rubber Ink Stamp */}
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-dashed border-[#c7c0ad]">
                    <div>
                      <span className="text-[10px] font-bold tracking-[0.12em] text-[#78716c] uppercase block">
                        MONTANT ENCAISSÉ
                      </span>
                      <div className="text-[25px] font-black tracking-tight tabular-nums text-[#18181b] leading-tight">
                        {receipt.amountFcfa.toLocaleString('fr-FR')} F CFA
                      </div>
                    </div>

                    <div className="border-2 border-emerald-700/80 text-emerald-800 px-2.5 py-1 rounded-[5px] text-center -rotate-3 bg-emerald-50/40 flex-shrink-0">
                      <span className="block text-[10px] font-black tracking-[0.16em] uppercase leading-none">
                        PAYÉ
                      </span>
                      <span className="block text-[8.5px] font-bold tracking-wider uppercase mt-0.5">
                        CONFORME
                      </span>
                    </div>
                  </div>

                  {/* Student & Transaction Ledger */}
                  <div className="space-y-1.5 text-[12px]">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#78716c]">ÉTUDIANT</span>
                      <span className="font-bold text-right truncate">{receipt.studentName}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#78716c]">MATRICULE</span>
                      <span className="font-bold tabular-nums">{receipt.studentMatricule}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#78716c]">RÉF. DEXPAY</span>
                      <span data-selectable="true" className="font-bold select-text truncate text-[11px]">
                        {receipt.reference}
                      </span>
                    </div>
                  </div>

                  {/* Itemized Breakdown */}
                  <div className="border-t border-dashed border-[#c7c0ad] pt-3 space-y-1.5 text-[12px]">
                    <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#78716c] block mb-1">
                      DÉTAIL PRESTATION
                    </span>
                    {receipt.items.map((item, idx) => (
                      <div key={idx} className="flex justify-between gap-2">
                        <span className="font-semibold truncate font-sans">
                          {item.quantity} × {item.dishName}
                        </span>
                        <span className="font-bold tabular-nums flex-shrink-0">
                          {(item.quantity * item.unitPriceFcfa).toLocaleString('fr-FR')} F
                        </span>
                      </div>
                    ))}
                    <div className="flex justify-between text-[#78716c]">
                      <span className="font-sans">Frais passerelle DexPay</span>
                      <span className="tabular-nums">+{receipt.feesAmountFcfa.toLocaleString('fr-FR')} F</span>
                    </div>
                    <div className="flex justify-between font-black text-[14px] pt-2 mt-1 border-t border-[#18181b]/20">
                      <span>TOTAL RÉGLÉ</span>
                      <span className="text-[#c2410c] tabular-nums">
                        {receipt.amountFcfa.toLocaleString('fr-FR')} F CFA
                      </span>
                    </div>
                  </div>

                  {/* Serial Numbers */}
                  {receipt.ticketNumbers.length > 0 && (
                    <div className="border-t border-dashed border-[#c7c0ad] pt-3 space-y-1 text-[11.5px]">
                      <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#78716c] block">
                        SOUCHES ÉMISES ({receipt.ticketNumbers.length})
                      </span>
                      {receipt.ticketNumbers.map((num) => (
                        <div key={num} className="font-bold text-[#18181b] tabular-nums">
                          * {num}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Deterministic Thermal Barcode Footer */}
                  <div className="border-t border-dashed border-[#c7c0ad] pt-3.5 text-center space-y-1.5">
                    <div
                      className="h-9 flex items-stretch justify-center gap-[1.5px] mx-auto px-4"
                      aria-hidden="true"
                    >
                      {barcodeBars.map((w, idx) => (
                        <span
                          key={idx}
                          className={idx % 2 === 0 ? 'bg-[#18181b]' : 'bg-transparent'}
                          style={{ width: `${w * 1.6}px` }}
                        />
                      ))}
                    </div>
                    <div className="text-[10px] tracking-[0.18em] text-[#57534e] uppercase truncate">
                      {receipt.reference}
                    </div>
                    <div className="text-[9.5px] text-[#78716c] font-sans">
                      Document comptable électronique · Programas UPGC
                    </div>
                  </div>
                </div>

                {/* Bottom Sawtooth Paper Edge */}
                <SawtoothEdge />
              </div>
            </div>

            <div className="px-5 pt-3 flex items-center gap-2.5 border-t border-[var(--ios-border)] flex-shrink-0">
              <button
                type="button"
                disabled={isBusy !== null}
                onClick={handleDownloadPng}
                className="ios-btn-spring min-h-[52px] px-4 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {isBusy === 'download' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>PNG</span>
              </button>

              <button
                type="button"
                disabled={isBusy !== null}
                onClick={handleShareImage}
                className="ios-btn-spring flex-1 min-h-[52px] px-5 rounded-[18px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[15px] shadow-md flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {isBusy === 'share' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Share2 className="w-4 h-4" />
                )}
                <span>Partager le reçu</span>
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
