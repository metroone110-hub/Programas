import React from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  Headphones,
  Lock,
  User,
  ShieldCheck,
  Smartphone,
  ShoppingBag,
  Sun,
  Moon,
  Bell
} from 'lucide-react';
import { Canteen, UserProfile } from '../types';
import { lockAppNow } from './PinLock';
import { triggerHaptic } from '../utils/haptics';
import { ThemeMode } from '../utils/theme';
import { AnimatePresence, motion } from 'framer-motion';
import { spring, useHeaderScroll } from '../motion/kit';

interface Props {
  canteens: Canteen[];
  selectedCanteen: Canteen;
  onSelectCanteen: (canteen: Canteen) => void;
  user: UserProfile | null;
  onOpenAuth: () => void;
  onOpenMyTickets?: () => void;
  onOpenAdmin: () => void;
  onLogout?: () => void;
  cartCount?: number;
  onOpenCart?: () => void;
  searchQuery?: string;
  onSearchChange?: (val: string) => void;
  onOpenNotifications?: () => void;
  unreadNotificationsCount?: number;
  onOpenGemini?: () => void;
  onOpenSupport?: () => void;
  onOpenApkModal?: () => void;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
  onGoHome?: () => void;
}

export const Navbar: React.FC<Props> = React.memo(({
  canteens,
  selectedCanteen,
  onSelectCanteen,
  user,
  onOpenAuth,
  onOpenAdmin,
  cartCount = 0,
  onOpenCart,
  onOpenNotifications,
  unreadNotificationsCount = 0,
  onOpenGemini,
  onOpenSupport,
  onOpenApkModal,
  theme = 'light',
  onToggleTheme,
  onGoHome
}) => {
  const handleOpenSupport = onOpenSupport || onOpenGemini;
  const isScrolled = useHeaderScroll(12);

  const headerEl = (
    <header
      className={`fixed top-0 left-0 right-0 z-40 glass pt-safe select-none transition-shadow duration-300 ${isScrolled ? 'shadow-[0_6px_24px_rgba(0,0,0,0.08)] dark:shadow-[0_8px_28px_rgba(0,0,0,0.45)]' : ''}`}
      style={{
        top: 0,
        transform: 'translate3d(0, 0, 0)',
        WebkitTransform: 'translate3d(0, 0, 0)',
      }}
    >
      <div className="max-w-5xl w-full mx-auto px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3">
        {/* Left: Brand App Icon + Programas + Canteen selector */}
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <motion.button
            type="button"
            whileHover={{ scale: 1.06 }}
            whileTap={{ scale: 0.92 }}
            transition={spring.snappy}
            onClick={() => {
              triggerHaptic('light');
              onGoHome?.();
            }}
            aria-label="Accueil Programas"
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-[12px] overflow-hidden shadow-sm flex-shrink-0 border border-black/5 dark:border-white/10 focus:outline-none"
          >
            <img src="/icon.svg" alt="Programas" className="w-full h-full object-cover" />
          </motion.button>

          <div className="min-w-0">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onGoHome?.();
              }}
              className="block font-extrabold text-[16px] sm:text-[17px] text-[var(--ios-fg)] hover:text-[#ea580c] transition-colors leading-tight tracking-tight whitespace-nowrap text-left"
            >
              Programas
            </button>

            <div className="relative max-w-[128px] sm:max-w-xs">
              <select
                aria-label="Choisir le restaurant universitaire"
                value={selectedCanteen.id}
                onChange={(e) => {
                  const found = canteens.find(c => c.id === e.target.value);
                  if (found) onSelectCanteen(found);
                }}
                className="appearance-none bg-transparent pr-5 text-[13px] sm:text-[14px] font-medium text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)] cursor-pointer focus:outline-none truncate w-full"
              >
                {canteens.map(c => (
                  <option key={c.id} value={c.id} className="text-[#1d1d1f] bg-white">
                    {c.name}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--ios-fg-secondary)] absolute right-0 top-1 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Right: Concise icon controls with aria-labels */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
          {onOpenApkModal && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenApkModal();
              }}
              aria-label="Télécharger l'application Android APK"
              className="hidden sm:inline-flex ios-btn-spring px-3 min-h-[40px] rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[13px] font-semibold text-[var(--ios-fg)] items-center gap-1.5"
            >
              <Smartphone className="w-4 h-4 text-[#ea580c]" />
              <span>App Android</span>
            </button>
          )}

          {user?.role === 'admin' && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenAdmin();
              }}
              aria-label="Administration CROU"
              className="hidden sm:inline-flex ios-btn-spring px-3 min-h-[40px] rounded-full bg-[#1d1d1f] text-white text-[13px] font-semibold items-center gap-1.5"
            >
              <ShieldCheck className="w-4 h-4 text-[#ea580c]" />
              <span>Admin</span>
            </button>
          )}

          {onToggleTheme && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onToggleTheme();
              }}
              aria-label={theme === 'dark' ? 'Passer en mode blanc (clair)' : 'Passer en mode noir (sombre)'}
              title={theme === 'dark' ? 'Mode Blanc (Clair)' : 'Mode Noir (Sombre)'}
              className="ios-btn-spring w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] flex items-center justify-center shadow-2xs"
            >
              <AnimatePresence mode="wait" initial={false}>
                {theme === 'dark' ? (
                  <motion.span
                    key="sun"
                    initial={{ rotate: -60, opacity: 0, scale: 0.7 }}
                    animate={{ rotate: 0, opacity: 1, scale: 1 }}
                    exit={{ rotate: 60, opacity: 0, scale: 0.7 }}
                    transition={spring.snappy}
                    className="inline-flex"
                  >
                    <Sun className="w-[18px] h-[18px] text-amber-400" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="moon"
                    initial={{ rotate: 60, opacity: 0, scale: 0.7 }}
                    animate={{ rotate: 0, opacity: 1, scale: 1 }}
                    exit={{ rotate: -60, opacity: 0, scale: 0.7 }}
                    transition={spring.snappy}
                    className="inline-flex"
                  >
                    <Moon className="w-[18px] h-[18px] text-[var(--ios-fg)]" />
                  </motion.span>
                )}
              </AnimatePresence>
            </button>
          )}

          {onOpenNotifications && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenNotifications();
              }}
              aria-label={
                unreadNotificationsCount > 0
                  ? `Notifications (${unreadNotificationsCount} non lues)`
                  : 'Notifications'
              }
              className="relative ios-btn-spring w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] flex items-center justify-center shadow-2xs"
            >
              <Bell className="w-[18px] h-[18px]" />
              <AnimatePresence>
                {unreadNotificationsCount > 0 && (
                  <motion.span
                    key="nav-notif-badge"
                    initial={{ scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.4, opacity: 0 }}
                    transition={spring.snappy}
                    className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#ef4444] text-white text-[10.5px] font-extrabold flex items-center justify-center tabular-nums ring-2 ring-[var(--ios-surface)] shadow-xs"
                  >
                    {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
                  </motion.span>
                )}
              </AnimatePresence>
            </button>
          )}

          <AnimatePresence>
            {onOpenCart && cartCount > 0 && (
              <motion.button
                key="nav-cart-btn"
                type="button"
                initial={{ scale: 0.7, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.7, opacity: 0 }}
                whileTap={{ scale: 0.92 }}
                transition={spring.snappy}
                onClick={() => {
                  triggerHaptic('light');
                  onOpenCart();
                }}
                aria-label={`Ouvrir le panier (${cartCount})`}
                className="relative w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#ea580c] text-white flex items-center justify-center shadow-sm"
              >
                <ShoppingBag className="w-[18px] h-[18px]" />
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#1d1d1f] text-white text-[10px] font-extrabold flex items-center justify-center tabular-nums ring-2 ring-[var(--ios-surface)]">
                  {cartCount > 99 ? '99+' : cartCount}
                </span>
              </motion.button>
            )}
          </AnimatePresence>

          {handleOpenSupport && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                handleOpenSupport();
              }}
              aria-label="Contacter l'assistance CROU"
              className="ios-btn-spring w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[#ea580c] flex items-center justify-center shadow-2xs"
            >
              <Headphones className="w-[18px] h-[18px] sm:w-5 sm:h-5" />
            </button>
          )}

          {user ? (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                lockAppNow();
              }}
              aria-label="Verrouiller l'application par code PIN"
              className="ios-btn-spring w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] flex items-center justify-center shadow-2xs"
            >
              <Lock className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenAuth();
              }}
              aria-label="Se connecter"
              className="ios-btn-spring w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#ea580c] text-white flex items-center justify-center shadow-sm"
            >
              <User className="w-[18px] h-[18px] sm:w-5 sm:h-5" />
            </button>
          )}
        </div>
      </div>
    </header>
  );

  return (
    <>
      {typeof document !== 'undefined' && document.body ? createPortal(headerEl, document.body) : headerEl}
      <div
        aria-hidden="true"
        className="w-full flex-shrink-0"
        style={{ height: 'calc(62px + env(safe-area-inset-top, 0px))' }}
      />
    </>
  );
});
Navbar.displayName = 'Navbar';
