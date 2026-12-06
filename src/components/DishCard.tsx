import React, { useState } from 'react';
import { Check, Heart, Plus, ThumbsUp } from 'lucide-react';
import { Dish, DishRatingSummary } from '../types';
import { ImageWithLoader } from './ImageWithLoader';
import { triggerHaptic } from '../utils/haptics';
import { AnimatePresence, motion } from 'framer-motion';
import { spring, staggerChild } from '../motion/kit';

interface Props {
  dish: Dish;
  ratingSummary?: DishRatingSummary | null;
  onSelectDetail?: (dish: Dish) => void;
  onQuickAdd?: (dish: Dish) => void;
}

export const DishCard: React.FC<Props> = React.memo(({ dish, ratingSummary, onSelectDetail, onQuickAdd }) => {
  const [isFavorite, setIsFavorite] = useState(false);
  const [justAdded, setJustAdded] = useState(false);

  const handleFavoriteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    triggerHaptic('light');
    setIsFavorite((prev) => !prev);
  };

  const handleQuickAddClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!dish.isAvailable || !onQuickAdd) return;
    triggerHaptic('medium');
    onQuickAdd(dish);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 900);
  };

  const getCategoryBadge = () => {
    switch (dish.category) {
      case 'plat_principal':
        return 'Plat chaud';
      case 'entree':
        return 'Entrée';
      case 'dessert':
        return 'Dessert';
      case 'boisson':
        return 'Boisson';
      default:
        return 'Plat chaud';
    }
  };

  const getTimeBadge = () => {
    if (dish.mealType === 'dejeuner') return '11h30 – 14h30';
    if (dish.mealType === 'diner') return '18h30 – 21h00';
    return '11h30 – 14h30';
  };

  const hasAdminPhoto = Boolean(
    dish.imageUrl &&
      dish.imageUrl.trim().length > 0 &&
      !dish.imageUrl.includes('placeholder') &&
      !dish.imageUrl.includes('unsplash.com')
  );

  return (
    <motion.div
      variants={staggerChild}
      data-no-press="true"
      whileHover={{ y: -3 }}
      whileTap={{ scale: 0.975 }}
      transition={spring.snappy}
      role="button"
      tabIndex={0}
      onClick={() => {
        triggerHaptic('light');
        onSelectDetail?.(dish);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectDetail?.(dish);
        }
      }}
      className={`cv-card group ios-card ios-card-interactive rounded-[24px] p-3.5 flex flex-col justify-between cursor-pointer select-none touch-manipulation ${
        dish.isAvailable ? '' : 'opacity-65'
      }`}
    >
      {/* Top Meta + Favorite */}
      <div className="flex items-center justify-between gap-1 mb-2.5">
        <div className="flex items-center gap-1.5 text-[12px] text-[var(--ios-fg-secondary)] font-medium truncate">
          <span className="text-[var(--ios-fg)] font-bold">
            {dish.mealType === 'dejeuner' ? 'Midi' : 'Soir'}
          </span>
          <span>·</span>
          <span className="truncate">{getCategoryBadge()}</span>
        </div>
        <motion.button
          type="button"
          data-no-press="true"
          whileTap={{ scale: 0.84 }}
          animate={isFavorite ? { scale: [1, 1.24, 1] } : { scale: 1 }}
          transition={spring.snappy}
          onClick={handleFavoriteClick}
          aria-label={isFavorite ? `Retirer ${dish.name} des favoris` : `Ajouter ${dish.name} aux favoris`}
          className="w-9 h-9 -mr-1 rounded-full flex items-center justify-center text-[var(--ios-fg-secondary)] hover:text-red-500 flex-shrink-0 touch-manipulation"
        >
          <Heart className={`w-4 h-4 transition-colors duration-150 ${isFavorite ? 'fill-red-500 text-red-500' : ''}`} />
        </motion.button>
      </div>

      {/* Dish Artwork */}
      <div className="relative w-full aspect-square rounded-[18px] overflow-hidden bg-[#161619] flex items-center justify-center">
        {hasAdminPhoto ? (
          <ImageWithLoader
            src={dish.imageUrl}
            alt={dish.name}
            loading="lazy"
            className="w-full h-full"
            imgClassName="group-hover:scale-105 transition-transform duration-300 object-cover"
            spiralLabel="Chargement..."
          />
        ) : (
          <div className="w-full h-full bg-[#161619] p-3.5 flex flex-col justify-between text-white">
            <div className="flex items-center justify-between text-[11px]">
              <span className="px-2 py-0.5 rounded-md font-bold bg-[#ea580c] text-white">
                {dish.mealType === 'dejeuner' ? 'Midi' : 'Soir'}
              </span>
              <span className="text-zinc-400 font-medium">CROU-K</span>
            </div>

            <div className="my-auto text-center space-y-1">
              <h5 className="font-bold text-[15px] text-white line-clamp-2 px-1 leading-snug">
                {dish.name}
              </h5>
              <span className="text-[11px] text-zinc-400 block">{getTimeBadge()}</span>
            </div>

            <span className="text-[11px] text-center text-zinc-400">Resto U UPGC</span>
          </div>
        )}
      </div>

      {/* Dish Title */}
      <div className="mt-3 space-y-1">
        <h4 className="font-bold text-[16px] text-[var(--ios-fg)] group-hover:text-[#ea580c] transition-colors line-clamp-1">
          {dish.name}
        </h4>
        <p className="text-[13px] text-[var(--ios-fg-secondary)] line-clamp-2 leading-snug">
          {dish.description || 'Plat cuisiné et servi au restaurant universitaire du CROU Korhogo.'}
        </p>
      </div>

      {/* Price + Quick Add */}
      <div className="mt-3 pt-2.5 border-t border-[var(--ios-border)] flex items-center justify-between gap-2">
        <div>
          <span className="font-extrabold text-[16px] text-[#ea580c] tabular-nums block leading-none">
            200 FCFA
          </span>
          <span className="text-[11px] text-[var(--ios-fg-secondary)] font-medium inline-flex items-center gap-1 mt-0.5 tabular-nums">
            <span>{dish.isAvailable ? '1 ticket' : 'Épuisé'}</span>
            {ratingSummary && ratingSummary.totalVotes > 0 && (
              <>
                <span>·</span>
                <ThumbsUp className="w-3 h-3 text-emerald-500" />
                <span className="font-bold text-[var(--ios-fg)]">
                  {ratingSummary.satisfactionPercent}%
                </span>
              </>
            )}
          </span>
        </div>

        {onQuickAdd && dish.isAvailable && (
          <motion.button
            type="button"
            data-no-press="true"
            whileTap={{ scale: 0.88 }}
            transition={spring.snappy}
            onClick={handleQuickAddClick}
            aria-label={`Ajouter ${dish.name} au panier`}
            className={`w-9 h-9 rounded-[12px] flex items-center justify-center flex-shrink-0 transition-colors shadow-xs ${
              justAdded
                ? 'bg-emerald-600 text-white'
                : 'bg-[#ea580c]/12 text-[#ea580c] hover:bg-[#ea580c] hover:text-white'
            }`}
          >
            <AnimatePresence mode="wait" initial={false}>
              {justAdded ? (
                <motion.span
                  key="added"
                  initial={{ scale: 0.5, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.5, opacity: 0 }}
                  transition={spring.snappy}
                  className="inline-flex"
                >
                  <Check className="w-4 h-4 stroke-[2.5]" />
                </motion.span>
              ) : (
                <motion.span
                  key="plus"
                  initial={{ scale: 0.5, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.5, opacity: 0 }}
                  transition={spring.snappy}
                  className="inline-flex"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        )}
      </div>
    </motion.div>
  );
});
DishCard.displayName = 'DishCard';
