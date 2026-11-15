import React from 'react';
import { MapPin, ShieldCheck, Radio, Lock, X } from 'lucide-react';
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
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="radar-consent-title"
      className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-md animate-fadeIn"
    >
      <div className="w-full sm:max-w-md bg-[var(--ios-surface)] text-[var(--ios-fg)] border border-[var(--ios-border)] rounded-t-[28px] sm:rounded-[28px] p-5 sm:p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-[16px] bg-[#ea580c]/15 text-[#ea580c] flex items-center justify-center flex-shrink-0">
              <Radio className="w-5 h-5" />
            </div>
            <div>
              <h2 id="radar-consent-title" className="text-[18px] font-extrabold leading-tight">
                Activer votre position sur le radar ?
              </h2>
              <p className="text-[12.5px] text-[var(--ios-fg-secondary)] mt-0.5 truncate max-w-[240px]">
                {canteenName} · Périmètre 65 m
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onDecline();
            }}
            aria-label="Fermer"
            className="w-9 h-9 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center text-[var(--ios-fg-secondary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[14px] text-[var(--ios-fg-secondary)] leading-relaxed">
          Avant d’activer le GPS, confirmez si vous acceptez d’être repéré(e) anonymement sur la carte Google Maps pour aider les autres étudiants à voir l’affluence réelle en rang au Resto U.
        </p>

        <div className="space-y-2.5">
          <div className="p-3 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-start gap-3">
            <MapPin className="w-4 h-4 text-[#ea580c] mt-0.5 flex-shrink-0" />
            <div className="text-[13px] leading-snug">
              <p className="font-bold text-[var(--ios-fg)]">Cercle strict de 65 mètres</p>
              <p className="text-[var(--ios-fg-secondary)] mt-0.5">
                Votre point n’apparaît sur le radar public que si vous êtes sur place (≤ 65 m du Resto U). À la maison ou en amphi, vous voyez uniquement votre distance et votre itinéraire privé.
              </p>
            </div>
          </div>

          <div className="p-3 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-start gap-3">
            <ShieldCheck className="w-4 h-4 text-emerald-500 mt-0.5 flex-shrink-0" />
            <div className="text-[13px] leading-snug">
              <p className="font-bold text-[var(--ios-fg)]">100 % Anonyme · Expiration 45 s</p>
              <p className="text-[var(--ios-fg-secondary)] mt-0.5">
                Ni votre nom, ni votre matricule, ni votre e-mail ne sont affichés aux autres étudiants. Votre présence disparaît automatiquement après 45 secondes d’inactivité.
              </p>
            </div>
          </div>

          <div className="p-3 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-start gap-3">
            <Lock className="w-4 h-4 text-[#ea580c] mt-0.5 flex-shrink-0" />
            <div className="text-[13px] leading-snug">
              <p className="font-bold text-[var(--ios-fg)]">Révocable en 1 geste</p>
              <p className="text-[var(--ios-fg-secondary)] mt-0.5">
                Vous pouvez stopper le partage à tout instant, ou simplement consulter la carte sans partager votre position.
              </p>
            </div>
          </div>
        </div>

        <div className="pt-1 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('medium');
              onAccept();
            }}
            className="ios-btn-spring w-full min-h-[50px] px-4 rounded-[18px] bg-[#ea580c] text-white font-extrabold text-[15px] shadow-lg shadow-[#ea580c]/25"
          >
            Autoriser et afficher ma position
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onDecline();
            }}
            className="ios-btn-spring w-full min-h-[46px] px-4 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[14px]"
          >
            Consulter la carte sans partager ma position
          </button>
        </div>
      </div>
    </div>
  );
};
