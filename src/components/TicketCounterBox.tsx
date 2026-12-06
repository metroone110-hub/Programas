import React, { useEffect, useState } from 'react';
import {
  Plus,
  Minus,
  QrCode,
  ChevronRight,
  Send,
  Ticket,
  LogIn
} from 'lucide-react';
import { UserProfile } from '../types';
import { AsyncButton } from './AsyncButton';
import { PaymentLogoBadge } from './PaymentLogoBadge';
import { triggerHaptic } from '../utils/haptics';
import { calculateTicketOrderPricing } from '../utils/pricing';
import { AnimatePresence, motion } from 'framer-motion';
import { AnimatedNumber, Reveal, TabPill, spring } from '../motion/kit';
import { AnimatedTitle } from './AnimatedTitle';

interface LiveServiceWindow {
  isOpen: boolean;
  label: string;
}

function getLiveCrouServiceWindow(now = new Date()): LiveServiceWindow {
  const day = now.getDay(); // 0 = Dimanche
  const mins = now.getHours() * 60 + now.getMinutes();

  if (day === 0) {
    return { isOpen: false, label: 'Fermé le dimanche · Reprise lundi 11h30' };
  }
  if (mins >= 11 * 60 + 30 && mins < 14 * 60 + 30) {
    return { isOpen: true, label: 'Service Midi ouvert · Jusqu’à 14h30' };
  }
  if (mins >= 18 * 60 + 30 && mins < 21 * 60) {
    return { isOpen: true, label: 'Service Soir ouvert · Jusqu’à 21h00' };
  }
  if (mins < 11 * 60 + 30) {
    return { isOpen: false, label: 'Prochain service · Midi à 11h30' };
  }
  if (mins < 18 * 60 + 30) {
    return { isOpen: false, label: 'Prochain service · Soir à 18h30' };
  }
  return { isOpen: false, label: 'Services terminés · Demain 11h30' };
}

export type QuickPaymentMethod = 'wave' | 'orange' | 'mtn' | 'moov' | 'djamo';

interface Props {
  user: UserProfile | null;
  onBuyTickets: (quantity: number, totalAmount: number, method?: QuickPaymentMethod) => void;
  onOpenAuth: () => void;
  onOpenMyTickets: () => void;
  onOpenTransfer?: () => void;
  canteenName?: string;
  hideHeader?: boolean;
}

const QUICK_METHODS: Array<{ id: QuickPaymentMethod; label: string }> = [
  { id: 'wave', label: 'Wave' },
  { id: 'orange', label: 'Orange' },
  { id: 'mtn', label: 'MTN' },
  { id: 'moov', label: 'Moov' },
  { id: 'djamo', label: 'Djamo' },
];

export const TicketCounterBox: React.FC<Props> = React.memo(({
  user,
  onBuyTickets,
  onOpenAuth,
  onOpenMyTickets,
  onOpenTransfer,
  canteenName,
  hideHeader = false
}) => {
  const [quantity, setQuantity] = useState<number>(1);
  const [selectedMethod, setSelectedMethod] = useState<QuickPaymentMethod>('wave');
  const [serviceWindow, setServiceWindow] = useState<LiveServiceWindow>(() => getLiveCrouServiceWindow());

  useEffect(() => {
    const id = window.setInterval(() => {
      setServiceWindow(getLiveCrouServiceWindow());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const pricing = calculateTicketOrderPricing(quantity);
  const totalAmount = pricing.baseAmount;
  const feesAmount = pricing.feesAmount;
  const grandTotal = pricing.grandTotal;

  const validTicketsCount = user?.savedTickets?.filter(t => t.status === 'valid').length || 0;

  const quickPacks = [
    { qty: 1 },
    { qty: 2 },
    { qty: 5 },
    { qty: 10 },
    { qty: 20 }
  ];

  const activeMethodLabel =
    QUICK_METHODS.find(m => m.id === selectedMethod)?.label || 'Wave';

  const handleBuy = () => {
    triggerHaptic('medium');
    if (!user) {
      onOpenAuth();
      return;
    }
    onBuyTickets(quantity, totalAmount, selectedMethod);
  };

  return (
    <section className="space-y-5 select-none">
      {/* Apple Large Title Header */}
      {!hideHeader && (
        <div className="px-0.5">
          <AnimatedTitle text="Accueil" className="ios-large-title" />
          {canteenName && (
            <p className="text-[15px] text-[var(--ios-fg-secondary)] font-medium mt-1 truncate">
              {canteenName}
            </p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* 1. CARTE TICKET SOLDE — BLANCHE, PERFORÉE, INTERACTIVE */}
        <Reveal index={0} className="lg:col-span-5 flex flex-col">
          <motion.div
            whileHover={{ y: -2 }}
            transition={spring.snappy}
            className="bg-white text-[#1d1d1f] rounded-[28px] border border-black/[0.08] shadow-[0_10px_32px_rgba(0,0,0,0.08)] overflow-hidden flex-1 flex flex-col justify-between"
          >
            {/* Upper Perforated Ticket Body */}
            <div className="p-6 pb-5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] sm:text-xs font-extrabold uppercase tracking-[0.04em] text-[#ea580c] whitespace-nowrap overflow-hidden text-ellipsis">
                  CROU KORHOGO · PASS RESTAU U
                </p>
                <span
                  className={`text-[11px] font-bold flex-shrink-0 ${
                    serviceWindow.isOpen ? 'text-emerald-700' : 'text-[#71717a]'
                  }`}
                >
                  {serviceWindow.isOpen ? 'Ouvert' : 'Fermé'}
                </span>
              </div>

              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    if (validTicketsCount > 0) {
                      onOpenMyTickets();
                    }
                  }}
                  className={`block w-full text-left rounded-[16px] -mx-1 px-1 py-0.5 transition-colors ${
                    validTicketsCount > 0 ? 'hover:bg-[#f5f5f7] cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <div className="text-[38px] leading-[1.08] font-extrabold tracking-tight text-[#1d1d1f] tabular-nums">
                    <AnimatedNumber value={validTicketsCount} /> ticket{validTicketsCount > 1 ? 's' : ''}
                  </div>
                  <p className="text-[15px] text-[#52525b] font-medium leading-snug mt-1">
                    {serviceWindow.label}
                  </p>
                </button>
              ) : (
                <>
                  <div className="text-[34px] leading-[1.1] font-extrabold tracking-tight text-[#1d1d1f]">
                    Pass Restau U
                  </div>
                  <p className="text-[15px] text-[#52525b] font-medium leading-snug">
                    {serviceWindow.label} · Repas subventionné à 200 FCFA
                  </p>
                </>
              )}
            </div>

            {/* Perforation Notch Divider */}
            <div className="relative h-6 flex items-center px-5 ticket-notch-left ticket-notch-right">
              <div className="w-full border-t-2 border-dashed border-black/15" />
            </div>

            {/* Lower Ticket Stub */}
            <div className="px-6 pt-3 pb-6 space-y-4">
              {user ? (
                <>
                  <div>
                    <span className="block text-[13px] font-medium text-[#6e6e73] tabular-nums">
                      Matricule · {user.matricule}
                    </span>
                    <span className="block text-[18px] font-bold text-[#1d1d1f] truncate mt-0.5">
                      {user.displayName}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        onOpenMyTickets();
                      }}
                      className="ios-btn-spring flex-1 min-h-[48px] px-4 rounded-[16px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[15px] inline-flex items-center justify-center gap-2 shadow-sm whitespace-nowrap"
                    >
                      <QrCode className="w-4 h-4 flex-shrink-0" />
                      <span>Ouvrir QR</span>
                    </button>

                    {onOpenTransfer && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          onOpenTransfer();
                        }}
                        className="ios-btn-spring min-h-[48px] px-4 rounded-[16px] bg-[#f2f2f7] hover:bg-[#e5e5ea] text-[#1d1d1f] font-bold text-[15px] inline-flex items-center justify-center gap-2 border border-black/5 whitespace-nowrap"
                      >
                        <Send className="w-4 h-4 text-[#ea580c] flex-shrink-0" />
                        <span>Offrir</span>
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    onOpenAuth();
                  }}
                  className="ios-btn-spring w-full min-h-[56px] px-5 rounded-[18px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[16px] inline-flex items-center justify-center gap-2 shadow-sm"
                >
                  <LogIn className="w-5 h-5" />
                  <span>Se connecter avec mon matricule</span>
                </button>
              )}
            </div>
          </motion.div>
        </Reveal>

        {/* 2. CARTE COMMANDER DES TICKETS + VRAIS LOGOS DE PAIEMENT */}
        <Reveal index={1} className="lg:col-span-7 ios-card p-5 sm:p-6 flex flex-col justify-between space-y-5 shadow-[0_6px_24px_rgba(0,0,0,0.06)]">
          {/* Header & Stepper */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[22px] sm:text-[24px] font-extrabold tracking-tight text-[var(--ios-fg)] leading-tight">
                Commander des tickets
              </h2>
              <p className="text-[14px] sm:text-[15px] text-[var(--ios-fg-secondary)] mt-1 leading-snug">
                Choisissez une formule rapide ou ajustez la quantité
              </p>
            </div>

            {/* Stepper */}
            <div className="flex items-center gap-1 p-1 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setQuantity(q => Math.max(1, q - 1));
                }}
                aria-label="Diminuer la quantité"
                className="ios-btn-spring w-10 h-10 rounded-[12px] bg-[var(--ios-surface)] text-[var(--ios-fg)] flex items-center justify-center font-bold border border-[var(--ios-border)]"
              >
                <Minus className="w-4 h-4" />
              </button>
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={quantity}
                  initial={{ scale: 0.78, opacity: 0, y: 4 }}
                  animate={{ scale: 1, opacity: 1, y: 0 }}
                  exit={{ scale: 0.78, opacity: 0, y: -4 }}
                  transition={spring.snappy}
                  className="w-9 text-center font-extrabold text-[18px] text-[var(--ios-fg)] tabular-nums inline-block"
                >
                  {quantity}
                </motion.span>
              </AnimatePresence>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setQuantity(q => q + 1);
                }}
                aria-label="Augmenter la quantité"
                className="ios-btn-spring w-10 h-10 rounded-[12px] bg-[#ea580c] text-white flex items-center justify-center font-bold shadow-xs"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Formules rapides : 1 / 2 / 5 / 10 / 20 repas (prix sur une seule ligne) */}
          <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
            {quickPacks.map((pack) => {
              const active = quantity === pack.qty;
              return (
                <motion.button
                  key={pack.qty}
                  type="button"
                  data-no-press="true"
                  whileTap={{ scale: 0.94 }}
                  transition={spring.snappy}
                  onClick={() => {
                    triggerHaptic('light');
                    setQuantity(pack.qty);
                  }}
                  className={`relative py-2.5 px-1 rounded-[18px] border text-center flex flex-col items-center justify-center min-h-[78px] transition-colors ${
                    active
                      ? 'border-[#ea580c]'
                      : 'border-[var(--ios-border)] bg-[var(--ios-bg)]/60 hover:border-[#ea580c]/40'
                  }`}
                >
                  {active && (
                    <TabPill
                      layoutId="quick-pack-pill"
                      className="rounded-[17px] bg-[#ea580c]/12 ring-1 ring-[#ea580c]"
                    />
                  )}
                  <span className={`relative z-10 text-[18px] font-extrabold leading-none tabular-nums ${active ? 'text-[#ea580c]' : 'text-[var(--ios-fg)]'}`}>
                    {pack.qty}
                  </span>
                  <span className="relative z-10 text-[11px] text-[var(--ios-fg-secondary)] font-medium mt-1 leading-none">
                    repas
                  </span>
                  <span className={`relative z-10 text-[11px] font-bold mt-1.5 leading-none whitespace-nowrap tabular-nums ${active ? 'text-[#ea580c]' : 'text-[var(--ios-fg)]'}`}>
                    {(pack.qty * 200).toLocaleString('fr-FR')} F
                  </span>
                </motion.button>
              );
            })}
          </div>

          {/* Récapitulatif Total avec Frais passerelle DexPay */}
          <div className="p-4 rounded-[20px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-2">
            <div className="flex items-center justify-between text-[14px] text-[var(--ios-fg-secondary)]">
              <span>{quantity} ticket{quantity > 1 ? 's' : ''} × 200 F</span>
              <AnimatedNumber
                value={totalAmount}
                format={(n) => Math.round(n).toLocaleString('fr-FR')}
                suffix=" FCFA"
                className="font-semibold text-[var(--ios-fg)] whitespace-nowrap"
              />
            </div>
            <div className="flex items-center justify-between text-[14px] text-[var(--ios-fg-secondary)]">
              <span>Frais passerelle DexPay</span>
              <span className="font-semibold text-[var(--ios-fg)] tabular-nums whitespace-nowrap">
                +<AnimatedNumber value={feesAmount} format={(n) => Math.round(n).toLocaleString('fr-FR')} suffix=" FCFA" />
              </span>
            </div>
            <div className="pt-2.5 border-t border-[var(--ios-border)] flex items-center justify-between gap-2">
              <div>
                <span className="block text-[16px] font-bold text-[var(--ios-fg)]">
                  Total à payer
                </span>
                <span className="block text-[12px] text-[var(--ios-fg-secondary)]">
                  Soit {pricing.effectiveUnitLabel} FCFA / repas
                </span>
              </div>
              <AnimatedNumber
                value={grandTotal}
                format={(n) => Math.round(n).toLocaleString('fr-FR')}
                suffix=" FCFA"
                className="text-[24px] font-extrabold text-[#ea580c] tracking-tight whitespace-nowrap"
              />
            </div>
          </div>

          {/* Choix du moyen de paiement — VRAIS LOGOS OFFICIELS */}
          <div className="space-y-2.5">
            <span className="block text-[15px] font-bold text-[var(--ios-fg)]">
              Moyen de paiement
            </span>
            <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
              {QUICK_METHODS.map((method) => {
                const active = selectedMethod === method.id;
                return (
                  <motion.button
                    key={method.id}
                    type="button"
                    data-no-press="true"
                    whileTap={{ scale: 0.94 }}
                    transition={spring.snappy}
                    onClick={() => {
                      triggerHaptic('light');
                      setSelectedMethod(method.id);
                    }}
                    className={`relative py-2.5 px-0.5 rounded-[18px] border flex flex-col items-center justify-center gap-1.5 min-h-[76px] transition-colors ${
                      active
                        ? 'border-[#ea580c]'
                        : 'border-[var(--ios-border)] bg-[var(--ios-bg)]/60 hover:border-[#ea580c]/40'
                    }`}
                  >
                    {active && (
                      <TabPill
                        layoutId="quick-pay-method-pill"
                        className="rounded-[17px] bg-[#ea580c]/12 ring-1 ring-[#ea580c]"
                      />
                    )}
                    <div className="relative z-10">
                      <PaymentLogoBadge brand={method.id} size="sm" />
                    </div>
                    <span
                      className={`relative z-10 text-[11px] font-bold tracking-tight whitespace-nowrap leading-none ${
                        active ? 'text-[#ea580c]' : 'text-[var(--ios-fg)]'
                      }`}
                    >
                      {method.label}
                    </span>
                  </motion.button>
                );
              })}
            </div>
          </div>

          {/* CTA Principal 56 px */}
          <AsyncButton
            onAction={handleBuy}
            successLabel="Ouverture..."
            className="ios-btn-spring btn-live-sheen w-full min-h-[56px] px-5 bg-[#ea580c] hover:bg-[#dc4a07] text-white font-bold text-[17px] rounded-[20px] shadow-md shadow-orange-600/25 flex items-center justify-center gap-2.5"
          >
            <Ticket className="w-5 h-5 flex-shrink-0" />
            <span className="truncate tabular-nums">
              Payer {grandTotal.toLocaleString('fr-FR')} FCFA ({activeMethodLabel})
            </span>
            <ChevronRight className="w-5 h-5 text-white/85 flex-shrink-0" />
          </AsyncButton>
        </Reveal>
      </div>
    </section>
  );
});
TicketCounterBox.displayName = 'TicketCounterBox';
