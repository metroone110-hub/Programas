import React, { useState } from 'react';
import { ThumbsUp, ThumbsDown, X, CheckCircle2 } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { triggerHaptic } from '../utils/haptics';
import { spring } from '../motion/kit';

interface Props {
  promptData: {
    ticketNumber: string;
    dishName: string;
    dishId?: string;
  } | null;
  onRate: (vote: 'up' | 'down') => Promise<void>;
  onDismiss: () => void;
}

export const PostScanRatingCard: React.FC<Props> = ({ promptData, onRate, onDismiss }) => {
  const [submittingVote, setSubmittingVote] = useState<'up' | 'down' | null>(null);
  const [thanked, setThanked] = useState(false);

  const handleVote = async (vote: 'up' | 'down') => {
    if (!promptData || submittingVote || thanked) return;
    triggerHaptic('medium');
    setSubmittingVote(vote);
    try {
      await onRate(vote);
      triggerHaptic('success');
      setThanked(true);
      window.setTimeout(() => {
        setThanked(false);
        setSubmittingVote(null);
        onDismiss();
      }, 1400);
    } catch {
      setSubmittingVote(null);
    }
  };

  return (
    <AnimatePresence>
      {promptData && (
        <motion.div
          key={promptData.ticketNumber}
          initial={{ opacity: 0, y: 24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.96 }}
          transition={spring.snappy}
          className="fixed left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm bottom-[calc(env(safe-area-inset-bottom,0px)+84px)] z-40 rounded-[24px] bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-[var(--ios-border)] shadow-2xl p-4 select-none"
        >
          {thanked ? (
            <div className="flex items-center gap-3 py-1">
              <div className="w-10 h-10 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center flex-shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[14.5px] font-extrabold">Merci pour ton avis !</p>
                <p className="text-[12.5px] text-[var(--ios-fg-secondary)]">
                  Ta note aide le CROU Korhogo à améliorer la cuisine.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[11.5px] font-bold text-[#ea580c] uppercase tracking-wider block">
                    Bon appétit · Passage validé
                  </span>
                  <h4 className="text-[15px] font-extrabold leading-snug mt-0.5 line-clamp-2">
                    Comment était « {promptData.dishName} » ?
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    onDismiss();
                  }}
                  aria-label="Fermer l'avis rapide"
                  className="w-8 h-8 -mt-1 -mr-1 rounded-full bg-[var(--ios-bg)] text-[var(--ios-fg-secondary)] flex items-center justify-center flex-shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={submittingVote !== null}
                  onClick={() => handleVote('up')}
                  className="ios-btn-spring min-h-[46px] px-3 rounded-[15px] bg-emerald-500/12 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-bold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <ThumbsUp className="w-4 h-4" />
                  <span>C&apos;était bon</span>
                </button>

                <button
                  type="button"
                  disabled={submittingVote !== null}
                  onClick={() => handleVote('down')}
                  className="ios-btn-spring min-h-[46px] px-3 rounded-[15px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <ThumbsDown className="w-4 h-4 text-[var(--ios-fg-secondary)]" />
                  <span>À améliorer</span>
                </button>
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
