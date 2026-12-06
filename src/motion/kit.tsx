// src/motion/kit.tsx — Kit d'animation unifié de Programas (bibliothèque « framer-motion » déjà installée)
//
// Principes : des ressorts courts qui donnent du poids (pas de rebond cartoon), des courbes
// « iOS » pour les ouvertures, des mouvements qui expliquent un changement (pastille glissante layoutId,
// contenu qui glisse au changement d'onglet/service, compteurs animés, feuilles iOS glissables).
// Tout est automatiquement réduit si l'appareil a « Réduire les animations » (MotionConfig reducedMotion="user").
import React, { useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  MotionConfig,
  animate,
  motion,
  useDragControls,
  useInView,
  useMotionValue,
  useMotionValueEvent,
  useScroll,
  useSpring,
  type PanInfo,
  type Variants,
} from 'framer-motion';

/* ───────────────────────── Réglages communs ───────────────────────── */

export const spring = {
  snappy: { type: 'spring', stiffness: 560, damping: 36, mass: 0.65 }, // boutons, pastilles
  bouncy: { type: 'spring', stiffness: 500, damping: 30, mass: 0.75 }, // pastille glissante nette sans rebond mou
  soft: { type: 'spring', stiffness: 340, damping: 32, mass: 0.8 }, // feuilles, cartes
  gentle: { type: 'spring', stiffness: 260, damping: 28, mass: 0.9 }, // grands panneaux
} as const;

export const easeIOS = [0.32, 0.72, 0, 1] as const; // courbe iOS native

/** Vibration légère (Android). Sans effet sur iOS Safari. */
export const haptic = (ms = 8) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* ignoré */
  }
};

/** À placer tout en haut de l'app. Coupe les animations si « Réduire les animations » est activé. */
export const MotionRoot: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <MotionConfig reducedMotion="user" transition={spring.soft}>
    {children}
  </MotionConfig>
);

/* ───────────────────────── Barre de progression scroll ───────────────────────── */

/** Fine barre orange en haut de l'écran qui suit l'avancement du défilement. */
export const ScrollProgressBar: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 280,
    damping: 32,
    restDelta: 0.002,
  });

  return (
    <motion.div
      aria-hidden="true"
      style={{ scaleX, transformOrigin: '0% 50%' }}
      className={`fixed top-0 left-0 right-0 h-[2.5px] bg-gradient-to-r from-[#ea580c] via-amber-500 to-[#ea580c] z-[60] pointer-events-none ${className}`}
    />
  );
};

/* ───────────────────────── Écran de démarrage ───────────────────────── */

export const Splash: React.FC<{ label?: string }> = ({ label = 'Le menu du jour arrive' }) => (
  <div className="min-h-screen bg-[#0c0c0e] flex flex-col items-center justify-center p-4 text-white">
    <div className="relative w-20 h-20 mb-6">
      <motion.svg
        viewBox="0 0 80 80"
        className="absolute inset-0 w-full h-full"
        aria-hidden="true"
        animate={{ rotate: 360 }}
        transition={{ duration: 1.4, ease: 'linear', repeat: Infinity }}
      >
        <motion.circle
          cx="40"
          cy="40"
          r="36"
          fill="none"
          stroke="#ea580c"
          strokeWidth="3"
          strokeLinecap="round"
          initial={{ pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 0.72, opacity: 1 }}
          transition={{ duration: 0.9, ease: easeIOS }}
        />
      </motion.svg>
      <motion.div
        className="absolute inset-[10px] rounded-2xl bg-orange-600 flex items-center justify-center shadow-xl shadow-orange-600/25"
        initial={{ scale: 0.6, opacity: 0, y: 8 }}
        animate={{ scale: [1, 1.04, 1], opacity: 1, y: 0 }}
        transition={{
          scale: { duration: 2.2, repeat: Infinity, ease: 'easeInOut', delay: 0.5 },
          opacity: { duration: 0.35 },
          y: spring.soft,
        }}
      >
        <span className="font-black text-3xl text-white">P</span>
      </motion.div>
    </div>
    <motion.h2
      className="text-2xl font-black tracking-tight mb-1"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.15, ...spring.soft }}
    >
      Programas
    </motion.h2>
    <motion.p
      className="text-xs text-orange-300 font-bold mb-5"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: 0.3 }}
    >
      Resto U UPGC Korhogo • CROU-K
    </motion.p>
    <motion.p
      className="text-xs text-slate-400"
      initial={{ opacity: 0 }}
      animate={{ opacity: [0.35, 1, 0.35] }}
      transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut', delay: 0.6 }}
    >
      {label}…
    </motion.p>
  </div>
);

/* ───────────────────────── Transition entre écrans ───────────────────────── */

/** Étudiant ↔ Gestionnaire : glissement directionnel fluide. Note : les barres fixes doivent être portalisées. */
export const ScreenTransition: React.FC<{
  screenKey: string;
  direction?: 1 | -1;
  children: React.ReactNode;
}> = ({ screenKey, direction = 1, children }) => (
  <AnimatePresence mode="wait" initial={false} custom={direction}>
    <motion.div
      key={screenKey}
      custom={direction}
      variants={{
        enter: (d: number) => ({ x: d * 18, opacity: 0 }),
        center: { x: 0, opacity: 1 },
        exit: (d: number) => ({ x: d * -14, opacity: 0 }),
      }}
      initial="enter"
      animate="center"
      exit="exit"
      transition={{ duration: 0.18, ease: easeIOS }}
    >
      {children}
    </motion.div>
  </AnimatePresence>
);

/* ───────────────────────── Apparition des blocs au défilement ───────────────────────── */

/** Apparition rapide quand le bloc entre à l'écran lors du défilement. */
export const Reveal: React.FC<{
  index?: number;
  as?: 'div' | 'section' | 'li' | 'footer';
  className?: string;
  children: React.ReactNode;
}> = ({ index = 0, as = 'div', className, children }) => {
  const MotionTag = (
    {
      div: motion.div,
      section: motion.section,
      li: motion.li,
      footer: motion.footer,
    }[as]
  ) as typeof motion.div;

  return (
    <MotionTag
      className={className}
      initial={{ opacity: 0, y: 10 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 'some' }}
      transition={{ duration: 0.22, ease: easeIOS, delay: Math.min(index, 3) * 0.03 }}
    >
      {children}
    </MotionTag>
  );
};

/** Même apparition que <Reveal>, à étaler sur n'importe quel composant <motion.*>. */
export const revealProps = (index = 0) => ({
  initial: { opacity: 0, y: 10 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, amount: 'some' as const },
  transition: { duration: 0.22, ease: easeIOS, delay: Math.min(index, 3) * 0.03 },
});

/** Changement d'onglet : le nouveau contenu monte légèrement, l'ancien s'efface. */
export const tabAnim = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.16, ease: easeIOS },
} as const;

/** Liste dont les lignes/cartes arrivent vite en cascade. */
export const staggerParent: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.018, delayChildren: 0 } },
};

export const staggerChild: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.18, ease: easeIOS },
  },
};

/** Remplace le contenu instantanément sans attente bloquante quand `contentKey` change (Midi ↔ Soir, filtre, onglet). */
export const SwapPresence: React.FC<{
  contentKey: string;
  className?: string;
  children: React.ReactNode;
}> = ({ contentKey, className, children }) => (
  <motion.div
    key={contentKey}
    className={className}
    initial={{ opacity: 0, y: 6 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.16, ease: easeIOS }}
  >
    {children}
  </motion.div>
);

/* ───────────────────────── Boutons & Pastilles ───────────────────────── */

/** Bouton ressort tactile natif. */
export const Tap = React.forwardRef<HTMLButtonElement, React.ComponentProps<typeof motion.button>>(
  ({ onClick, type = 'button', ...props }, ref) => (
    <motion.button
      ref={ref}
      type={type}
      whileTap={{ scale: 0.96 }}
      transition={spring.snappy}
      onClick={(e) => {
        haptic(6);
        onClick?.(e);
      }}
      {...props}
    />
  )
);
Tap.displayName = 'Tap';

/** Pastille de fond qui glisse d'un onglet/filtre à l'autre grâce à `layoutId`. */
export const TabPill: React.FC<{
  layoutId: string;
  className?: string;
}> = ({ layoutId, className = 'bg-[#ea580c] rounded-[14px]' }) => (
  <motion.span
    layoutId={layoutId}
    aria-hidden="true"
    transition={spring.snappy}
    className={`absolute inset-0 ${className}`}
  />
);

/* ───────────────────────── Nombres animés ───────────────────────── */

/** Fait défiler un nombre vers sa nouvelle valeur (compteur de tickets, prix FCFA, KPIs admin). */
export const AnimatedNumber: React.FC<{
  value: number;
  format?: (n: number) => string;
  suffix?: string;
  className?: string;
}> = ({ value, format = (n) => Math.round(n).toString(), suffix = '', className }) => {
  const mv = useMotionValue(value);
  const [text, setText] = useState(() => `${format(value)}${suffix}`);
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      mv.set(value);
      setText(`${format(value)}${suffix}`);
      return;
    }
    const controls = animate(mv, value, {
      duration: 0.28,
      ease: easeIOS,
      onUpdate: (latest) => setText(`${format(latest)}${suffix}`),
    });
    return () => controls.stop();
  }, [value, suffix]);

  return <span className={`tabular-nums ${className || ''}`}>{text}</span>;
};

/* ───────────────────────── Feuilles & Modales iOS ───────────────────────── */

/** Tiroir qui glisse depuis le bas sur mobile (poignée glissable sans bloquer le scroll interne). */
export const Sheet: React.FC<{
  open: boolean;
  onClose: () => void;
  maxWidthClass?: string;
  zIndexClass?: string;
  swipeToDismiss?: boolean;
  children: React.ReactNode;
}> = ({
  open,
  onClose,
  maxWidthClass = 'sm:max-w-lg',
  zIndexClass = 'z-50',
  swipeToDismiss = true,
  children,
}) => {
  const dragControls = useDragControls();
  const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (swipeToDismiss && (info.offset.y > 95 || info.velocity.y > 550)) {
      haptic(8);
      onClose();
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <div
          className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center sm:p-4 overflow-hidden`}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: easeIOS }}
            onClick={onClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-[6px]"
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            initial={{ opacity: 0, y: 36 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 28 }}
            transition={{ duration: 0.24, ease: easeIOS }}
            drag={swipeToDismiss ? 'y' : false}
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.45 }}
            onDragEnd={handleDragEnd}
            onClick={(e) => e.stopPropagation()}
            className={`relative z-10 w-full ${maxWidthClass} max-h-[92dvh] flex flex-col bg-[var(--ios-surface)] text-[var(--ios-fg)] rounded-t-[30px] sm:rounded-[30px] border-t sm:border border-[var(--ios-border)] shadow-2xl overflow-hidden will-change-transform`}
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 14px)' }}
          >
            <div
              onPointerDown={(e) => {
                if (swipeToDismiss) dragControls.start(e);
              }}
              className="sm:hidden pt-3 pb-1.5 flex justify-center flex-shrink-0 touch-none cursor-grab active:cursor-grabbing"
            >
              <div className="w-10 h-1.5 rounded-full bg-[var(--ios-fg-tertiary)] opacity-45" />
            </div>
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

/* ───────────────────────── Barre de navigation au défilement ───────────────────────── */

/** Indique si la page a été défilée au-delà de `threshold` px pour renforcer l'élévation du header. */
export const useHeaderScroll = (threshold = 12): boolean => {
  const { scrollY } = useScroll();
  const [scrolled, setScrolled] = useState(false);
  useMotionValueEvent(scrollY, 'change', (y) => {
    const next = y > threshold;
    setScrolled((prev) => (prev === next ? prev : next));
  });
  return scrolled;
};

/* ───────────────────────── Squelettes de chargement (Shimmer) ───────────────────────── */

/** Fausse carte animée par un reflet lumineux compatible Mode Clair & Mode Noir. */
export const Shimmer: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div
    className={`relative overflow-hidden bg-[var(--ios-grouped)] ${className}`}
    aria-hidden="true"
  >
    <motion.div
      className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/35 dark:via-white/10 to-transparent"
      animate={{ x: ['-100%', '200%'] }}
      transition={{ duration: 1.4, repeat: Infinity, ease: 'linear' }}
    />
  </div>
);

/* ───────────────────────── Révélation sur ref personnalisée ───────────────────────── */

export const useOnceInView = (
  ref: React.RefObject<Element | null>,
  margin: `${number}px` = '-40px'
) => useInView(ref, { once: true, margin });

/* ───────────────────────── Signal temps réel (Live Telemetry) ───────────────────────── */

/** Anneau concentrique vivant réservé aux flux temps réel (tourniquet, service ouvert, radar file). */
export const LiveSignal: React.FC<{
  colorClass?: string;
  sizeClass?: string;
  active?: boolean;
}> = ({
  colorClass = 'bg-emerald-500',
  sizeClass = 'w-2 h-2',
  active = true,
}) => (
  <span className={`relative inline-flex items-center justify-center flex-shrink-0 ${sizeClass}`} aria-hidden="true">
    {active && (
      <motion.span
        className={`absolute inset-0 rounded-full ${colorClass}`}
        initial={{ scale: 1, opacity: 0.65 }}
        animate={{ scale: 2.35, opacity: 0 }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut' }}
      />
    )}
    <span className={`relative rounded-full ${sizeClass} ${colorClass}`} />
  </span>
);
