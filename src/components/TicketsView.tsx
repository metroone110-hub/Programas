import React, { useMemo, useState } from 'react';
import {
  QrCode,
  Ticket,
  Send,
  LogIn,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Receipt
} from 'lucide-react';
import { MealTicket, UserProfile } from '../types';
import { deduplicateTickets } from '../services/studentAuth';
import { triggerHaptic } from '../utils/haptics';
import { motion } from 'framer-motion';
import { AnimatedNumber, Reveal, SwapPresence, TabPill, spring, staggerChild, staggerParent } from '../motion/kit';
import { AnimatedTitle } from './AnimatedTitle';
import { UserAvatar } from './UserAvatar';
import { StudentNfcBadgeCard } from './StudentNfcBadgeCard';

interface Props {
  user: UserProfile | null;
  onSelectTicket: (ticket: MealTicket) => void;
  onOpenTransfer: (ticket?: MealTicket) => void;
  onOpenReceipts?: () => void;
  onOpenAuth: () => void;
  onGoToHomeBuy: () => void;
  onRefresh?: () => Promise<void>;
  onUpdateUser?: (user: UserProfile) => void;
  onToast?: (msg: string) => void;
}

export const TicketsView: React.FC<Props> = React.memo(({
  user,
  onSelectTicket,
  onOpenTransfer,
  onOpenReceipts,
  onOpenAuth,
  onGoToHomeBuy,
  onRefresh,
  onUpdateUser,
  onToast
}) => {
  const [filter, setFilter] = useState<'valid' | 'used' | 'all'>('valid');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const tickets = useMemo(
    () => deduplicateTickets(user?.savedTickets || []),
    [user?.savedTickets]
  );
  const validTickets = useMemo(() => tickets.filter(t => t.status === 'valid'), [tickets]);
  const usedTickets = useMemo(() => tickets.filter(t => t.status === 'used'), [tickets]);
  const filteredTickets = useMemo(() => {
    if (filter === 'valid') return validTickets;
    if (filter === 'used') return usedTickets;
    return tickets;
  }, [filter, tickets, validTickets, usedTickets]);

  const handleRefresh = async () => {
    if (!onRefresh || isRefreshing) return;
    triggerHaptic('light');
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  if (!user) {
    return (
      <section className="space-y-6 select-none">
        <div className="px-0.5">
          <AnimatedTitle text="Mes tickets" className="ios-large-title" />
          <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1">
            Vos pass QR pour le tourniquet du Resto U
          </p>
        </div>

        <div className="ios-card p-8 text-center space-y-5">
          <div className="w-16 h-16 rounded-[20px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center mx-auto">
            <Ticket className="w-8 h-8" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[22px] font-extrabold">Connectez-vous à votre pass</h2>
            <p className="text-[16px] text-[var(--ios-fg-secondary)] max-w-sm mx-auto leading-snug">
              Accédez à vos tickets repas à 200 FCFA, affichez votre QR code et offrez des repas par matricule.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onOpenAuth();
            }}
            className="ios-btn-spring w-full sm:w-auto min-h-[56px] px-8 bg-[#ea580c] text-white font-bold text-[17px] rounded-[20px] inline-flex items-center justify-center gap-2 shadow-md"
          >
            <LogIn className="w-5 h-5" />
            <span>Se connecter</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-5 select-none">
      {/* Large Header */}
      <div className="flex items-end justify-between gap-3 px-0.5">
        <div>
          <AnimatedTitle text="Mes tickets" className="ios-large-title" />
          <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1">
            <AnimatedNumber value={validTickets.length} /> ticket{validTickets.length > 1 ? 's' : ''} valide{validTickets.length > 1 ? 's' : ''} · 200 FCFA
          </p>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {onOpenReceipts && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenReceipts();
              }}
              className="ios-btn-spring min-h-[44px] px-3.5 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[13.5px] inline-flex items-center gap-1.5 shadow-xs"
            >
              <Receipt className="w-4 h-4 text-[#ea580c]" />
              <span>Reçus</span>
            </button>
          )}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              aria-label="Actualiser mes tickets"
              className="hidden sm:flex ios-btn-spring w-11 h-11 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] items-center justify-center shadow-xs disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[#ea580c]' : ''}`} />
            </button>
          )}
          {validTickets.length > 0 && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenTransfer(validTickets[0]);
              }}
              className="ios-btn-spring min-h-[44px] px-4 rounded-full bg-[#ea580c] text-white font-bold text-[14px] inline-flex items-center gap-1.5 shadow-sm"
            >
              <Send className="w-4 h-4" />
              <span>Offrir</span>
            </button>
          )}
        </div>
      </div>

      {/* iOS Segmented Filter Control */}
      <div className="grid grid-cols-3 gap-1 p-1 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[18px]">
        {[
          { id: 'valid', label: `Valides (${validTickets.length})` },
          { id: 'used', label: `Historique (${usedTickets.length})` },
          { id: 'all', label: `Tous (${tickets.length})` }
        ].map((tab) => {
          const active = filter === tab.id;
          return (
            <motion.button
              key={tab.id}
              type="button"
              data-no-press="true"
              whileTap={{ scale: 0.96 }}
              transition={spring.snappy}
              onClick={() => {
                triggerHaptic('light');
                setFilter(tab.id as any);
              }}
              className={`relative min-h-[44px] px-2 rounded-[14px] text-[14px] font-bold transition-colors ${
                active
                  ? 'text-white'
                  : 'text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)]'
              }`}
            >
              {active && (
                <TabPill layoutId="tickets-filter-pill" className="bg-[#ea580c] rounded-[14px] shadow-xs" />
              )}
              <span className="relative z-10">{tab.label}</span>
            </motion.button>
          );
        })}
      </div>

      <StudentNfcBadgeCard
        user={user}
        onUpdateUser={onUpdateUser}
        onToast={onToast}
        compact
      />

      {/* Perforated Tickets List */}
      <SwapPresence contentKey={`tickets-${filter}-${filteredTickets.length}`}>
      {filteredTickets.length === 0 ? (
        <Reveal className="ios-card p-8 text-center space-y-4">
          <div className="w-16 h-16 rounded-[20px] bg-[var(--ios-bg)] text-[#ea580c] flex items-center justify-center mx-auto">
            <QrCode className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <h2 className="text-[20px] font-extrabold">
              {filter === 'valid' ? 'Aucun ticket valide' : 'Aucun ticket dans cette section'}
            </h2>
            <p className="text-[15px] text-[var(--ios-fg-secondary)] max-w-xs mx-auto leading-snug">
              Commandez vos tickets repas subventionnés à 200 FCFA en quelques secondes.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onGoToHomeBuy();
            }}
            className="ios-btn-spring w-full sm:w-auto min-h-[56px] px-7 bg-[#ea580c] text-white font-bold text-[16px] rounded-[20px]"
          >
            Acheter des tickets
          </button>
        </Reveal>
      ) : (
        <motion.div variants={staggerParent} initial="hidden" animate="show" className="space-y-4">
          {filteredTickets.map((t) => {
            const isValid = t.status === 'valid';
            return (
              <motion.div
                key={t.id || t.ticketNumber}
                variants={staggerChild}
                data-no-press="true"
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.985 }}
                transition={spring.snappy}
                role="button"
                tabIndex={0}
                onClick={() => {
                  triggerHaptic('light');
                  onSelectTicket(t);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTicket(t);
                  }
                }}
                className={`cv-ticket rounded-[20px] bg-[#fcfaf3] text-[#18181b] overflow-hidden shadow-[0_10px_28px_rgba(0,0,0,0.08)] hover:shadow-[0_16px_34px_rgba(0,0,0,0.12)] transition-shadow cursor-pointer touch-manipulation ${
                  isValid ? 'border border-[#e3dcc7]' : 'border-2 border-red-700/70'
                }`}
              >
                {/* Thin Top Security Guilloche Strip */}
                <div
                  aria-hidden="true"
                  className={`h-1.5 w-full ${
                    !isValid ? 'bg-red-700' : t.mealType === 'diner' ? 'bg-zinc-900' : 'bg-[#c2410c]'
                  }`}
                  style={{
                    backgroundImage:
                      'repeating-linear-gradient(45deg, rgba(255,255,255,0.18) 0px, rgba(255,255,255,0.18) 2px, transparent 2px, transparent 6px)',
                  }}
                />

                {/* Gift Notice */}
                {t.transferredFrom && (
                  <div className="px-5 py-2 border-b border-[#e8e1cd] bg-[#f7f3e6] flex items-center justify-between gap-2 text-[12px] font-semibold text-[#c2410c]">
                    <div className="flex items-center gap-2 min-w-0">
                      <UserAvatar
                        src={t.transferredFromPhoto}
                        name={t.transferredFrom}
                        size="xs"
                      />
                      <span className="truncate">Offert par {t.transferredFrom}</span>
                    </div>
                    <span className="text-[#57534e] flex-shrink-0">Transfert étudiant</span>
                  </div>
                )}

                {/* Top Voucher Body */}
                <div className="p-5 pb-3.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[11.5px] font-bold tracking-wide uppercase">
                      <span className={isValid ? 'text-[#c2410c]' : 'text-red-700'}>
                        {t.mealType === 'dejeuner' ? 'Midi · 11h30–14h30' : 'Soir · 18h30–21h00'}
                      </span>
                      <span className="text-[#a8a29e]">·</span>
                      <span className="text-[#57534e] tabular-nums">{t.date}</span>
                    </div>
                    <h3 className="text-[18.5px] font-black text-[#18181b] truncate mt-1">
                      {t.dishName || 'Ticket Repas CROU Korhogo'}
                    </h3>
                    <p className="text-[13px] text-[#57534e] truncate">
                      {t.canteenName || 'Restaurant Universitaire UPGC'}
                    </p>
                  </div>

                  {/* Ink Stamp Price & Status */}
                  <div
                    className={`text-center flex-shrink-0 px-2.5 py-1 rounded-[6px] border-2 -rotate-2 ${
                      isValid
                        ? 'border-emerald-700/70 text-emerald-800 bg-emerald-50/50'
                        : 'border-red-700/75 text-red-700 bg-red-50/60'
                    }`}
                  >
                    <span className="text-[16px] font-black text-[#18181b] tabular-nums block leading-tight">
                      {t.price || 200} F
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider mt-0.5">
                      {isValid ? (
                        <>
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Valide</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-3 h-3" />
                          <span>Utilisé</span>
                        </>
                      )}
                    </span>
                  </div>
                </div>

                {/* Perforated Tear Line with Circular Notches */}
                <div className="relative h-5 flex items-center px-5 ticket-notch-left ticket-notch-right">
                  <div className="w-full border-t-2 border-dashed border-[#cbc2aa]" />
                </div>

                {/* Bottom Printed Stub */}
                <div className="px-5 pt-2.5 pb-4 bg-[#f7f3e6] flex items-center justify-between gap-3">
                  <div>
                    <span className="block text-[9.5px] font-bold uppercase tracking-[0.12em] text-[#78716c]">
                      SOUCHE N°
                    </span>
                    <span className="font-mono text-[13px] font-extrabold text-[#18181b] tabular-nums">
                      {t.ticketNumber}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {isValid && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerHaptic('light');
                          onOpenTransfer(t);
                        }}
                        className="ios-btn-spring min-h-[40px] px-3.5 rounded-[12px] bg-[#fcfaf3] border border-[#dad1b9] text-[#18181b] text-[13px] font-bold inline-flex items-center gap-1.5"
                      >
                        <Send className="w-3.5 h-3.5 text-[#c2410c]" />
                        <span>Offrir</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerHaptic('light');
                        onSelectTicket(t);
                      }}
                      className={`ios-btn-spring min-h-[40px] px-4 rounded-[12px] text-white text-[13px] font-bold inline-flex items-center gap-1.5 ${
                        isValid ? 'bg-[#18181b]' : 'bg-red-700'
                      }`}
                    >
                      <QrCode className="w-4 h-4 text-[#fb923c]" />
                      <span>Ouvrir</span>
                    </button>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </motion.div>
      )}
      </SwapPresence>
    </section>
  );
});
TicketsView.displayName = 'TicketsView';
