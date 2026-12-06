import React, { useEffect, useState } from 'react';
import { Bell, CheckCheck, Trash2, X, ExternalLink, Sparkles } from 'lucide-react';
import { motion } from 'framer-motion';
import { Sheet, spring } from '../motion/kit';
import {
  AppNotification,
  getStoredNotifications,
  markAllNotificationsRead,
  clearAllNotifications,
  subscribeToNotificationsChange,
} from '../utils/notifications';
import { getPushEnvironmentStatus } from '../services/pushMessaging';
import { triggerHaptic } from '../utils/haptics';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onNavigateUrl?: (url: string) => void;
}

export const NotificationsModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onNavigateUrl,
}) => {
  const [items, setItems] = useState<AppNotification[]>(() => getStoredNotifications());
  const [justCheckedIds, setJustCheckedIds] = useState<Set<string>>(() => new Set());
  const env = getPushEnvironmentStatus();

  useEffect(() => {
    if (!isOpen) return;

    const current = getStoredNotifications();
    setItems(current);

    const unreadIds = new Set(current.filter((n) => !n.read).map((n) => n.id));
    setJustCheckedIds(unreadIds);

    // Dès que l'utilisateur ouvre la boîte de notifications pour vérifier,
    // le badge rouge sur l'icône d'accueil (type CapCut/Instagram) disparaît comme une vraie app.
    if (unreadIds.size > 0) {
      void markAllNotificationsRead();
    }

    const unsub = subscribeToNotificationsChange((_unread, updatedItems) => {
      setItems(updatedItems);
    });
    return unsub;
  }, [isOpen]);

  const handleClear = async () => {
    triggerHaptic('light');
    setJustCheckedIds(new Set());
    await clearAllNotifications();
    setItems([]);
  };

  const handleOpenItem = (item: AppNotification) => {
    if (!item.url || !onNavigateUrl) return;
    triggerHaptic('light');
    onClose();
    onNavigateUrl(item.url);
  };

  return (
    <Sheet open={isOpen} onClose={onClose} maxWidthClass="sm:max-w-lg">
      {/* Header */}
      <div className="px-5 pt-4 pb-3 border-b border-[var(--ios-border)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-[14px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
            <Bell className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[19px] font-extrabold text-[var(--ios-fg)] leading-tight truncate">
              Notifications
            </h2>
            <p className="text-[12.5px] font-medium text-[var(--ios-fg-secondary)] truncate">
              {justCheckedIds.size > 0
                ? `${justCheckedIds.size} nouvelle${justCheckedIds.size > 1 ? 's' : ''} · Badge effacé`
                : 'Alertes & rappels Resto U CROU'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {items.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Tout effacer"
              title="Tout effacer"
              className="ios-btn-spring h-9 px-3 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[12px] font-bold text-[var(--ios-fg-secondary)] hover:text-red-500 inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Effacer</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="ios-btn-spring w-9 h-9 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2.5">
        {items.length === 0 ? (
          <div className="py-12 px-4 text-center space-y-3">
            <div className="w-14 h-14 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg-secondary)] flex items-center justify-center mx-auto">
              <CheckCheck className="w-7 h-7 text-[#ea580c]" />
            </div>
            <div className="space-y-1">
              <p className="text-[16px] font-extrabold text-[var(--ios-fg)]">
                Tout est à jour
              </p>
              <p className="text-[13.5px] text-[var(--ios-fg-secondary)] max-w-xs mx-auto leading-snug">
                Aucune notification en attente. Les prochains messages du Resto U s’afficheront ici avec un badge sur l’icône.
              </p>
            </div>
          </div>
        ) : (
          items.map((item, idx) => {
            const wasJustNew = justCheckedIds.has(item.id);
            const hasLink = Boolean(item.url && item.url !== '/');
            return (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring.soft, delay: Math.min(idx, 5) * 0.025 }}
                onClick={hasLink ? () => handleOpenItem(item) : undefined}
                className={`p-3.5 rounded-[18px] border transition-colors ${
                  hasLink ? 'cursor-pointer hover:border-[#ea580c]/45 active:scale-[0.99]' : ''
                } ${
                  wasJustNew
                    ? 'bg-[#ea580c]/[0.07] border-[#ea580c]/30'
                    : 'bg-[var(--ios-bg)] border-[var(--ios-border)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span
                      className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
                        wasJustNew ? 'bg-[#ef4444]' : 'bg-[var(--ios-fg-tertiary)]/50'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-[14.5px] font-extrabold text-[var(--ios-fg)] leading-snug">
                          {item.title}
                        </p>
                        {wasJustNew && (
                          <span className="px-1.5 py-0.5 rounded-[6px] bg-[#ef4444] text-white text-[10px] font-black uppercase tracking-wide">
                            Nouveau
                          </span>
                        )}
                      </div>
                      <p className="text-[13.5px] text-[var(--ios-fg-secondary)] mt-1 leading-relaxed">
                        {item.message}
                      </p>
                      {hasLink && (
                        <span className="inline-flex items-center gap-1 mt-2 text-[12px] font-bold text-[#ea580c]">
                          <span>Ouvrir dans Programas</span>
                          <ExternalLink className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="text-[11.5px] font-semibold text-[var(--ios-fg-tertiary)] whitespace-nowrap flex-shrink-0 tabular-nums">
                    {item.timestamp}
                  </span>
                </div>
              </motion.div>
            );
          })
        )}

        <div className="pt-2">
          <div className="p-3 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-start gap-2.5 text-[12px] text-[var(--ios-fg-secondary)] leading-snug">
            <Sparkles className="w-4 h-4 text-[#ea580c] flex-shrink-0 mt-0.5" />
            <span>
              {env.isIOS && !env.isStandalone
                ? "Sur iPhone, ouvre Programas depuis l'icône de l'écran d'accueil pour recevoir la pastille rouge sur l'icône."
                : "La pastille rouge sur l'icône Programas s'actualise automatiquement à chaque alerte et s'efface dès que tu vérifies ici."}
            </span>
          </div>
        </div>
      </div>
    </Sheet>
  );
};
