import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Sparkles, Trophy, Flame, Utensils, Zap, X } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

export const CanteenSurpriseModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [selectedBonus, setSelectedBonus] = useState<string | null>(null);

  const bonuses = [
    { id: 'extra', title: 'Double Portion Gratuite', desc: 'Un rabiot surprise offert par le chef pour votre prochain repas !', icon: Utensils, color: 'from-amber-500 to-orange-600' },
    { id: 'priority', title: 'Accès VIP Anti-File', desc: 'Coupez la file d’attente prioritaire pendant 24h au resto U.', icon: Zap, color: 'from-emerald-500 to-teal-600' },
    { id: 'mystery', title: 'Menu Mystère Illimité', desc: 'Débloquez un dessert et une boisson spéciale offerts.', icon: Sparkles, color: 'from-purple-500 to-indigo-600' },
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 select-none">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-md"
          />
          <motion.div
            initial={{ scale: 0.9, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.9, opacity: 0, y: 20 }}
            className="relative z-10 w-full max-w-md bg-[var(--ios-surface)] text-[var(--ios-fg)] rounded-[32px] p-6 shadow-2xl border border-[var(--ios-border)] overflow-hidden"
          >
            <div className="absolute -top-12 -right-12 w-36 h-36 bg-[#ea580c]/20 rounded-full blur-2xl pointer-events-none" />

            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-amber-400 to-[#ea580c] text-white flex items-center justify-center shadow-lg shadow-orange-500/30">
                  <Trophy className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-[18px]">Bonus Secret CROU-K</h3>
                  <p className="text-[12.5px] text-[var(--ios-fg-secondary)]">Cadeau exclusif étudiant UPGC</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-9 h-9 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedBonus ? (
              <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="text-center py-6 space-y-4">
                <div className="w-16 h-16 mx-auto rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center border border-emerald-500/20">
                  <Sparkles className="w-8 h-8 animate-pulse" />
                </div>
                <h4 className="font-extrabold text-[20px] text-emerald-600 dark:text-emerald-400">Bonus Activé avec Succès !</h4>
                <p className="text-[14px] text-[var(--ios-fg-secondary)] leading-relaxed px-4">
                  Votre pass VIP a été enregistré. Présentez cet écran ou votre ticket au contrôleur du CROU Korhogo.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('success');
                    onClose();
                  }}
                  className="w-full h-12 rounded-[18px] bg-[#ea580c] text-white font-bold text-[15px] shadow-lg shadow-orange-500/25"
                >
                  Génial, merci Programas !
                </button>
              </motion.div>
            ) : (
              <div className="space-y-3">
                <p className="text-[14px] text-[var(--ios-fg-secondary)] mb-4">
                  Choisissez votre bonus magique du jour offert par la communauté Programas :
                </p>
                {bonuses.map((b) => {
                  const Icon = b.icon;
                  return (
                    <motion.button
                      key={b.id}
                      whileTap={{ scale: 0.98 }}
                      onClick={() => {
                        triggerHaptic('medium');
                        setSelectedBonus(b.id);
                      }}
                      className="w-full text-left p-4 rounded-[20px] bg-[var(--ios-bg)] border border-[var(--ios-border)] hover:border-[#ea580c] transition-all flex items-center gap-3 group"
                    >
                      <div className={`w-11 h-11 rounded-[14px] bg-gradient-to-br ${b.color} text-white flex items-center justify-center flex-shrink-0 shadow-md group-hover:scale-105 transition-transform`}>
                        <Icon className="w-5 h-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h4 className="font-extrabold text-[15px] text-[var(--ios-fg)]">{b.title}</h4>
                        <p className="text-[12.5px] text-[var(--ios-fg-secondary)] truncate">{b.desc}</p>
                      </div>
                      <Flame className="w-5 h-5 text-amber-500 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0" />
                    </motion.button>
                  );
                })}
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
