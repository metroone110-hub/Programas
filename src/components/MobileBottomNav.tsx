import React from 'react';
import { createPortal } from 'react-dom';
import { Home, UtensilsCrossed, Radar, QrCode, User } from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { UserProfile } from '../types';
import { triggerHaptic } from '../utils/haptics';
import { TabPill, spring } from '../motion/kit';

export type BottomTabId = 'home' | 'menu' | 'radar' | 'tickets' | 'profile';

interface Props {
  activeTab: BottomTabId;
  onTabChange: (tab: BottomTabId) => void;
  validTicketsCount: number;
  user: UserProfile | null;
  radarActiveCount?: number;
}

export const MobileBottomNav: React.FC<Props> = React.memo(({
  activeTab,
  onTabChange,
  validTicketsCount,
  radarActiveCount,
}) => {
  const tabs: Array<{
    id: BottomTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    { id: 'home', label: 'Accueil', icon: Home },
    { id: 'menu', label: 'Menu', icon: UtensilsCrossed },
    {
      id: 'radar',
      label: 'Radar',
      icon: Radar,
      badge: radarActiveCount && radarActiveCount > 0 ? radarActiveCount : undefined,
    },
    { id: 'tickets', label: 'Tickets', icon: QrCode, badge: validTicketsCount },
    { id: 'profile', label: 'Profil', icon: User },
  ];

  const navBar = (
    <nav
      aria-label="Navigation principale"
      className="fixed bottom-0 left-0 right-0 z-40 glass-bottom pb-safe select-none overflow-visible"
      style={{
        bottom: 0,
        transform: 'translate3d(0, 0, 0)',
        WebkitTransform: 'translate3d(0, 0, 0)',
      }}
    >
      <LayoutGroup id="bottom-nav-group">
        <div className="max-w-lg mx-auto grid grid-cols-5 items-center px-1.5 pt-2 pb-1.5 overflow-visible">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <motion.button
                key={tab.id}
                type="button"
                data-no-press="true"
                whileTap={{ scale: 0.92 }}
                transition={spring.snappy}
                onClick={() => {
                  triggerHaptic('light');
                  onTabChange(tab.id);
                }}
                aria-label={tab.label}
                aria-current={isActive ? 'page' : undefined}
                className="relative flex flex-col items-center justify-center min-h-[52px] py-1 gap-0.5 rounded-[18px] overflow-visible focus:outline-none touch-manipulation"
              >
                {isActive && (
                  <TabPill
                    layoutId="bottom-nav-pill"
                    className="inset-x-1 inset-y-0.5 rounded-[16px] bg-[#ea580c] shadow-[0_6px_18px_rgba(234,88,12,0.34)] z-0"
                  />
                )}

                <motion.div
                  animate={{
                    scale: isActive ? 1.06 : 1,
                    y: isActive ? -1 : 0,
                  }}
                  transition={spring.snappy}
                  className="relative z-10 flex items-center justify-center"
                >
                  <Icon
                    className={`w-[21px] h-[21px] transition-colors duration-150 ${
                      isActive ? 'text-white' : 'text-[var(--ios-fg-secondary)]'
                    }`}
                  />
                  <AnimatePresence>
                    {tab.badge && tab.badge > 0 ? (
                      <motion.span
                        key={`badge-${tab.badge}`}
                        initial={{ scale: 0.6, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.6, opacity: 0 }}
                        transition={spring.snappy}
                        className={`absolute -top-1.5 -right-3 min-w-[18px] h-[18px] px-1 rounded-full text-[10.5px] font-extrabold flex items-center justify-center leading-none shadow-xs tabular-nums transition-colors ${
                          isActive
                            ? 'bg-white text-[#ea580c] ring-2 ring-[#ea580c]'
                            : 'bg-[#ea580c] text-white'
                        }`}
                      >
                        {tab.badge > 99 ? '99+' : tab.badge}
                      </motion.span>
                    ) : null}
                  </AnimatePresence>
                </motion.div>

                <span
                  className={`relative z-10 text-[10.5px] font-bold leading-none transition-colors duration-150 ${
                    isActive ? 'text-white' : 'text-[var(--ios-fg-secondary)]'
                  }`}
                >
                  {tab.label}
                </span>
              </motion.button>
            );
          })}
        </div>
      </LayoutGroup>
    </nav>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(navBar, document.body);
  }
  return navBar;
});
MobileBottomNav.displayName = 'MobileBottomNav';
