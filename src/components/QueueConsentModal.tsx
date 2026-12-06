import React from 'react';
import ReactDOM from 'react-dom';
import { MapPin, X } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

interface Props {
  isOpen: boolean;
  canteenName: string;
  onAccept: () => void;
  onDecline: () => void;
}

export const QueueConsentModal: React.FC<Props> = ({
  isOpen,
  canteenName,
  onAccept,
  onDecline,
}) => {
  if (!isOpen || typeof document === 'undefined') return null;

  return ReactDOM.createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="radar-consent-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          triggerHaptic('light');
          onDecline();
        }
      }}
      className="fixed inset-0 z-[99990] flex items-center justify-center p-5 bg-black/70 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-[var(--ios-border)] rounded-[28px] p-6 shadow-2xl text-center space-y-4 relative"
      >
        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            onDecline();
          }}
          aria-label="Fermer"
          className="cursor-pointer touch-manipulation absolute top-4 right-4 w-9 h-9 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center text-[var(--ios-fg-secondary)]"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="w-14 h-14 rounded-[20px] bg-[#ea580c]/15 text-[#ea580c] flex items-center justify-center mx-auto">
          <MapPin className="w-7 h-7" />
        </div>

        <div className="space-y-1.5">
          <h2 id="radar-consent-title" className="text-[19px] font-extrabold leading-tight">
            Partager votre position ?
          </h2>
          <p className="text-[12.5px] font-semibold text-[#ea580c] truncate px-3">
            {canteenName}
          </p>
          <p className="text-[13.5px] text-[var(--ios-fg-secondary)] leading-relaxed pt-1">
            Voyez s’il y a du monde en file au Resto U et signalez votre présence dans le cercle de 65 m. C’est 100 % anonyme et désactivable à tout moment.
          </p>
        </div>

        <div className="pt-1 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('medium');
              onAccept();
            }}
            className="cursor-pointer touch-manipulation ios-btn-spring w-full min-h-[50px] px-4 rounded-[18px] bg-[#ea580c] text-white font-extrabold text-[15px] shadow-lg shadow-[#ea580c]/25"
          >
            Autoriser ma position
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onDecline();
            }}
            className="cursor-pointer touch-manipulation ios-btn-spring w-full min-h-[44px] px-4 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg-secondary)] font-bold text-[14px]"
          >
            Plus tard
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
