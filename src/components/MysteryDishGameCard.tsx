import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Check, Lock, Award } from 'lucide-react';
import { MysterySeason, MysterySeasonVote, UserProfile } from '../types';
import { auth } from '../services/firebase';
import {
  subscribeToCurrentMysterySeason,
  subscribeToMySeasonalVote,
  castMysteryVote
} from '../services/mysteryGameService';
import { triggerHaptic } from '../utils/haptics';
import { soundSynthesizer } from '../utils/audioFeedback';

interface Props {
  user: UserProfile | null;
  onRequireAuth: () => void;
  onToast: (msg: string) => void;
}

const CARD_NUMBERS = ['01', '02', '03'] as const;

export const MysteryDishGameCard: React.FC<Props> = React.memo(({
  user,
  onRequireAuth,
  onToast
}) => {
  const [season, setSeason] = useState<MysterySeason | null>(null);
  const [myVote, setMyVote] = useState<MysterySeasonVote | null>(null);
  const [submittingSlot, setSubmittingSlot] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const effectiveUid = auth.currentUser?.uid || user?.uid || user?.matricule || '';

  useEffect(() => {
    const unsub = subscribeToCurrentMysterySeason((nextSeason) => {
      setSeason(nextSeason);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!season?.id || !effectiveUid) {
      setMyVote(null);
      return;
    }
    const unsub = subscribeToMySeasonalVote(
      season.id,
      effectiveUid,
      (vote) => {
        setMyVote(vote);
      },
      user?.matricule
    );
    return () => unsub();
  }, [season?.id, effectiveUid, user?.uid, user?.matricule]);

  // Temporaire : aucun affichage entre deux saisons
  if (!season || season.status === 'archived') {
    return null;
  }

  const isRevealed = season.status === 'revealed' && Array.isArray(season.revealedCards) && season.revealedCards.length === 3;
  const hasVoted = myVote !== null && typeof myVote.slotIndex === 'number';
  const maxVotes = isRevealed
    ? Math.max(...season.revealedCards.map((c) => c.votes), 0)
    : 0;

  const handlePickCard = async (slotIndex: number) => {
    if (isRevealed || hasVoted || submittingSlot !== null) return;

    setLocalError(null);
    triggerHaptic('medium');

    if (!user || !effectiveUid) {
      onToast('Connectez-vous pour choisir votre carte mystère.');
      onRequireAuth();
      return;
    }

    setSubmittingSlot(slotIndex);
    const res = await castMysteryVote({
      seasonId: season.id,
      voterUid: effectiveUid,
      studentMatricule: user.matricule,
      slotIndex
    });
    setSubmittingSlot(null);

    if (!res.success) {
      setLocalError(res.error || 'Impossible d’enregistrer votre choix.');
      return;
    }

    try {
      soundSynthesizer.playSuccessBeep();
    } catch {}
    triggerHaptic('success');
    onToast(`Carte ${CARD_NUMBERS[slotIndex]} choisie pour cette saison.`);
  };

  return (
    <section
      aria-label="Jeu saisonnier du plat mystère"
      className="mt-4 ios-card p-5 sm:p-6 space-y-4 select-none"
    >
      {/* Header éditorial sans pilules */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="space-y-1">
          <p className="text-[12.5px] font-semibold text-[var(--ios-fg-secondary)]">
            Édition saisonnière · {season.seasonLabel} · {season.mealType === 'dejeuner' ? 'Midi' : 'Soir'}
          </p>
          <h3 className="text-[19px] sm:text-[21px] font-extrabold text-[var(--ios-fg)] leading-tight">
            {isRevealed
              ? 'Les 3 plats mystères dévoilés'
              : 'Choisissez 1 carte mystère pour décider du plat'}
          </h3>
        </div>

        <span className="text-[12.5px] font-semibold text-[var(--ios-accent)]">
          {isRevealed
            ? 'Saison révélée'
            : hasVoted
            ? 'Choix enregistré'
            : '1 participation / saison'}
        </span>
      </div>

      {/* Grille des 3 cartes mystères */}
      <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5">
        {[0, 1, 2].map((slotIdx) => {
          const revealedCard = isRevealed
            ? season.revealedCards.find((c) => c.slotIndex === slotIdx) || season.revealedCards[slotIdx]
            : null;
          const isMyPick = hasVoted && myVote?.slotIndex === slotIdx;
          const isWinner = Boolean(
            isRevealed &&
              revealedCard &&
              (revealedCard.dishName === season.winningDishName ||
                (maxVotes > 0 && revealedCard.votes === maxVotes))
          );
          const isSubmittingThis = submittingSlot === slotIdx;

          if (isRevealed && revealedCard) {
            return (
              <motion.div
                key={`revealed-${slotIdx}`}
                initial={{ opacity: 0, rotateY: 90 }}
                animate={{ opacity: 1, rotateY: 0 }}
                transition={{ duration: 0.35, delay: slotIdx * 0.08 }}
                className={`min-h-[144px] rounded-[18px] p-3.5 sm:p-4 flex flex-col justify-between border transition-colors ${
                  isWinner
                    ? 'bg-[#181715] text-white border-[#181715] dark:bg-[#242429] dark:border-[#d94e0c]'
                    : 'bg-[var(--ios-grouped)] text-[var(--ios-fg)] border-[var(--ios-border)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] font-bold">
                  <span className={isWinner ? 'text-[#f97316]' : 'text-[var(--ios-fg-secondary)]'}>
                    Carte {CARD_NUMBERS[slotIdx]}
                  </span>
                  {isWinner && <Award className="w-3.5 h-3.5 text-[#f97316] flex-shrink-0" />}
                </div>

                <div className="my-auto py-2">
                  <p className="text-[13.5px] sm:text-[15px] font-extrabold leading-snug line-clamp-3">
                    {revealedCard.dishName}
                  </p>
                </div>

                <div className="pt-2 border-t border-current/10 flex flex-col gap-0.5 text-[11.5px]">
                  <span className="font-extrabold tabular-nums">
                    {revealedCard.percent}% · {revealedCard.votes} voix
                  </span>
                  {isWinner ? (
                    <span className="text-[11px] font-semibold text-emerald-400">
                      Plat du jour retenu
                    </span>
                  ) : isMyPick ? (
                    <span className="text-[11px] font-semibold text-[var(--ios-accent)]">
                      Votre choix
                    </span>
                  ) : null}
                </div>
              </motion.div>
            );
          }

          const isDisabled = hasVoted || submittingSlot !== null;
          return (
            <motion.button
              key={`hidden-${slotIdx}`}
              type="button"
              data-no-press="true"
              disabled={isDisabled}
              whileTap={!isDisabled ? { scale: 0.97 } : undefined}
              onClick={() => void handlePickCard(slotIdx)}
              aria-label={`Choisir la carte mystère ${CARD_NUMBERS[slotIdx]}`}
              className={`touch-manipulation min-h-[140px] rounded-[18px] p-3.5 sm:p-4 flex flex-col justify-between text-left border transition-colors ${
                isMyPick
                  ? 'bg-[#d94e0c] text-white border-[#d94e0c]'
                  : hasVoted
                  ? 'bg-[var(--ios-grouped)] text-[var(--ios-fg-secondary)] border-[var(--ios-border)] opacity-55 cursor-default'
                  : 'bg-[#181715] text-white border-[#181715] hover:border-[#d94e0c] cursor-pointer dark:bg-[#232327] dark:border-white/15'
              }`}
            >
              <div className="flex items-center justify-between text-[12px] font-bold">
                <span className={isMyPick ? 'text-white/90' : 'text-white/60'}>
                  {CARD_NUMBERS[slotIdx]}
                </span>
                {isMyPick ? (
                  <Check className="w-4 h-4 text-white" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-white/50" />
                )}
              </div>

              <div className="my-auto py-2">
                <p className="text-[14px] sm:text-[15px] font-extrabold leading-tight">
                  {isSubmittingThis ? 'Validation...' : isMyPick ? 'Carte choisie' : 'Plat caché'}
                </p>
                <p
                  className={`text-[11.5px] mt-1 leading-snug ${
                    isMyPick ? 'text-white/85' : 'text-white/60'
                  }`}
                >
                  {isMyPick ? 'En attente de révélation' : 'Touchez pour choisir'}
                </p>
              </div>

              <span
                className={`text-[11px] font-semibold ${
                  isMyPick ? 'text-white/90' : 'text-[#f97316]'
                }`}
              >
                {isMyPick ? 'Participé' : 'Mystère'}
              </span>
            </motion.button>
          );
        })}
      </div>

      {/* Pied d'information calme */}
      {localError ? (
        <p className="text-[12.5px] font-semibold text-red-600 dark:text-red-400">
          {localError}
        </p>
      ) : isRevealed && season.winningDishName ? (
        <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
          Décision de la saison : <strong className="text-[var(--ios-fg)]">{season.winningDishName}</strong> remporte le tirage avec <span className="tabular-nums font-semibold">{season.totalVotes || 0}</span> participation(s).
        </p>
      ) : hasVoted ? (
        <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug">
          Votre choix est enregistré. Les résultats et les 3 plats seront révélés prochainement.
        </p>
      ) : (
        <p className="text-[12.5px] text-[var(--ios-fg-secondary)] leading-snug">
          Les 3 plats sont mélangés au hasard. Personne ne connaît leur position avant la révélation.
        </p>
      )}
    </section>
  );
});
MysteryDishGameCard.displayName = 'MysteryDishGameCard';
