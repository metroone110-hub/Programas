import React, { useCallback, useEffect, useState } from 'react';
import {
  SmartphoneNfc,
  Check,
  Loader2,
  Send,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Info,
  CheckCircle2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { UserProfile } from '../types';
import { isWebNfcSupported } from '../utils/webNfc';
import {
  fetchActiveTurnstileP2pSessions,
  sendStudentTurnstileP2pTap,
  TurnstileP2pSessionInfo,
  updateStudentCoordinatesOnServer,
} from '../services/studentAuth';
import { subscribeLiveEvents } from '../services/liveSync';
import { triggerHaptic } from '../utils/haptics';
import { easeIOS } from '../motion/kit';

interface Props {
  user: UserProfile;
  onUpdateUser?: (user: UserProfile) => void;
  onToast?: (msg: string) => void;
  compact?: boolean;
}

export const StudentNfcBadgeCard: React.FC<Props> = React.memo(
  ({ user, onUpdateUser, onToast, compact = false }) => {
    const webNfcSupported = isWebNfcSupported();
    const cleanMat = (user.matricule || '').trim().toUpperCase();
    const needsRealMatricule = !cleanMat || cleanMat.startsWith('FB-');
    const isP2pRegistered = Boolean(user.nfcP2pEnabled) && !needsRealMatricule;

    const [expanded, setExpanded] = useState(!compact);
    const [isActivating, setIsActivating] = useState(false);
    const [isLoadingTurnstiles, setIsLoadingTurnstiles] = useState(false);
    const [isSendingTap, setIsSendingTap] = useState(false);
    const [sessions, setSessions] = useState<TurnstileP2pSessionInfo[]>([]);
    const [codeInput, setCodeInput] = useState('');
    const [statusNotice, setStatusNotice] = useState<{
      type: 'ok' | 'info' | 'err';
      text: string;
    } | null>(null);

    const loadActiveTurnstiles = useCallback(async () => {
      if (needsRealMatricule) return;
      setIsLoadingTurnstiles(true);
      try {
        const res = await fetchActiveTurnstileP2pSessions(user);
        if (res.success) {
          setSessions(res.sessions);
          if (res.sessions.length === 1 && !codeInput) {
            setCodeInput(res.sessions[0].sessionCode);
          }
        }
      } finally {
        setIsLoadingTurnstiles(false);
      }
    }, [user, needsRealMatricule, codeInput]);

    useEffect(() => {
      if (expanded && !needsRealMatricule) {
        void loadActiveTurnstiles();
      }
    }, [expanded, needsRealMatricule, loadActiveTurnstiles]);

    // Écoute temps réel de la validation ou du refus retourné par le tourniquet
    useEffect(() => {
      if (needsRealMatricule) return;
      const unsubUsed = subscribeLiveEvents(['ticket:used'], (msg) => {
        const dish = msg.payload?.dishName ? ` (${msg.payload.dishName})` : '';
        triggerHaptic('success');
        setStatusNotice({
          type: 'ok',
          text: `Passage validé au tourniquet${dish} ! Bon appétit !`,
        });
      });
      const unsubErr = subscribeLiveEvents(['turnstile:p2p-error'], (msg) => {
        const errText = String(msg.payload?.message || 'Aucun ticket actif disponible.');
        triggerHaptic('error');
        setStatusNotice({ type: 'err', text: errText });
      });
      return () => {
        unsubUsed();
        unsubErr();
      };
    }, [needsRealMatricule]);

    const handleRegisterP2pPass = async () => {
      if (isActivating) return;
      if (needsRealMatricule) {
        triggerHaptic('error');
        setStatusNotice({
          type: 'err',
          text: 'Complétez d’abord votre vrai matricule UPGC dans vos coordonnées pour activer votre pass MAT.',
        });
        return;
      }
      setIsActivating(true);
      triggerHaptic('light');
      try {
        const nextEnabled = !user.nfcP2pEnabled;
        const res = await updateStudentCoordinatesOnServer({
          displayName: user.displayName,
          matricule: user.matricule,
          phone: user.phone,
          campus: user.campus,
          nfcP2pEnabled: nextEnabled,
          currentProfile: user,
        });
        if (res.success && res.user) {
          triggerHaptic('success');
          onUpdateUser?.(res.user);
          const msg = nextEnabled
            ? `Pass Peer-to-Peer activé pour MAT:${cleanMat} (sans carte) !`
            : 'Pass Peer-to-Peer désactivé.';
          setStatusNotice({ type: 'ok', text: msg });
          onToast?.(msg);
          if (nextEnabled) {
            void loadActiveTurnstiles();
          }
        } else {
          triggerHaptic('error');
          setStatusNotice({
            type: 'err',
            text: res.error || "Impossible d'enregistrer votre pass Peer-to-Peer.",
          });
        }
      } finally {
        setIsActivating(false);
      }
    };

    const handleSendPeerTap = async (explicitCode?: string) => {
      if (isSendingTap) return;
      if (needsRealMatricule) {
        triggerHaptic('error');
        setStatusNotice({
          type: 'err',
          text: 'Complétez d’abord votre matricule UPGC dans votre Profil.',
        });
        return;
      }
      const targetCode = (explicitCode || codeInput).trim().toUpperCase();
      if (!targetCode) {
        triggerHaptic('error');
        setStatusNotice({
          type: 'err',
          text: 'Saisissez le code P2P à 4 chiffres affiché sur le téléphone du contrôleur.',
        });
        return;
      }

      setIsSendingTap(true);
      setStatusNotice({
        type: 'info',
        text: `Envoi Peer-to-Peer de MAT:${cleanMat} vers le tourniquet ${targetCode}...`,
      });
      triggerHaptic('light');
      try {
        const res = await sendStudentTurnstileP2pTap({
          sessionCode: targetCode,
          currentProfile: user,
        });
        if (res.success) {
          triggerHaptic('success');
          if (!user.nfcP2pEnabled) {
            onUpdateUser?.({ ...user, nfcP2pEnabled: true });
          }
          setStatusNotice({
            type: 'ok',
            text: res.message || `Signal Peer-to-Peer envoyé (${cleanMat}). Validation en cours...`,
          });
          onToast?.(res.message || 'Signal Peer-to-Peer envoyé au tourniquet !');
        } else {
          triggerHaptic('error');
          setStatusNotice({
            type: 'err',
            text: res.error || 'Tourniquet introuvable. Vérifiez le code P2P.',
          });
        }
      } finally {
        setIsSendingTap(false);
      }
    };

    const bodyContent = (
      <div className="space-y-3 pt-1">
        {/* Identifiant MAT Peer-to-Peer */}
        <div className="p-3 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--ios-fg-secondary)]">
              Pass Peer-to-Peer (.mat · Sans carte)
            </span>
            <span className="font-mono text-[14px] font-extrabold text-[var(--ios-fg)] truncate block">
              {needsRealMatricule ? 'Matricule UPGC requis' : `MAT:${cleanMat}`}
            </span>
          </div>
          <button
            type="button"
            disabled={isActivating}
            onClick={() => void handleRegisterP2pPass()}
            className={`ios-btn-spring px-3 py-1.5 rounded-full text-[11.5px] font-bold flex items-center gap-1.5 flex-shrink-0 transition-colors ${
              isP2pRegistered
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                : 'bg-[#ea580c] text-white shadow-xs'
            }`}
          >
            {isActivating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : isP2pRegistered ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>{isP2pRegistered ? 'Activé' : 'S’enregistrer'}</span>
          </button>
        </div>

        {/* Envoi Peer-to-Peer vers le téléphone contrôleur */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-bold text-[var(--ios-fg-secondary)]">
              Passer au tourniquet (téléphone à téléphone)
            </span>
            <button
              type="button"
              onClick={() => void loadActiveTurnstiles()}
              disabled={isLoadingTurnstiles}
              className="text-[11.5px] font-bold text-[#ea580c] inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${isLoadingTurnstiles ? 'animate-spin' : ''}`} />
              <span>Actualiser</span>
            </button>
          </div>

          {sessions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {sessions.map((sess) => {
                const selected = codeInput.trim().toUpperCase() === sess.sessionCode;
                return (
                  <button
                    key={sess.sessionCode}
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setCodeInput(sess.sessionCode);
                    }}
                    className={`px-3 py-1.5 rounded-[12px] text-[12px] font-bold border transition-all ${
                      selected
                        ? 'bg-[#ea580c] text-white border-[#ea580c]'
                        : 'bg-[var(--ios-bg)] text-[var(--ios-fg)] border-[var(--ios-border)]'
                    }`}
                  >
                    {sess.canteenName} · #{sess.sessionCode}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              maxLength={8}
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
              placeholder="Code P2P (4 chiffres)"
              aria-label="Code Peer-to-Peer du tourniquet"
              className="w-40 sm:w-44 min-h-[44px] px-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[14px] text-[14px] font-mono font-bold tracking-widest text-center uppercase text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
            />
            <button
              type="button"
              disabled={isSendingTap || needsRealMatricule}
              onClick={() => void handleSendPeerTap()}
              className="ios-btn-spring flex-1 min-h-[44px] px-4 rounded-[14px] bg-[#ea580c] text-white font-bold text-[13.5px] inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-55"
            >
              {isSendingTap ? (
                <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
              ) : (
                <Send className="w-4 h-4 flex-shrink-0" />
              )}
              <span className="truncate">
                {isSendingTap ? 'Envoi...' : 'Passer en Peer-to-Peer'}
              </span>
            </button>
          </div>
        </div>

        <p className="text-[11.5px] text-[var(--ios-fg-secondary)] leading-snug">
          {webNfcSupported
            ? 'Aucune carte requise : utilisez le code P2P ci-dessus, ou touchez directement votre téléphone avec l’app Android Programas (NFC HCE).'
            : 'Aucune carte requise : envoyez directement votre matricule MAT au téléphone du contrôleur via le code P2P.'}
        </p>

        {statusNotice && (
          <div
            className={`p-3 rounded-[13px] border text-[12.5px] leading-snug flex items-start gap-2 ${
              statusNotice.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : statusNotice.type === 'err'
                ? 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                : 'bg-[var(--ios-bg)] border-[var(--ios-border)] text-[var(--ios-fg-secondary)]'
            }`}
          >
            <Info className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{statusNotice.text}</span>
          </div>
        )}
      </div>
    );

    if (compact) {
      return (
        <div className="ios-card p-3.5 sm:p-4 space-y-2.5">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setExpanded((v) => !v);
            }}
            className="w-full flex items-center justify-between gap-3 text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-[11px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
                <SmartphoneNfc className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <span className="block text-[14.5px] font-extrabold text-[var(--ios-fg)] truncate">
                  Pass Peer-to-Peer NFC (.mat)
                </span>
                <span className="block text-[12px] text-[var(--ios-fg-secondary)] truncate">
                  {needsRealMatricule
                    ? 'Activez votre passage téléphone à téléphone'
                    : `MAT:${cleanMat} · Sans carte plastique`}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                  isP2pRegistered
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-[#ea580c]/12 text-[#ea580c]'
                }`}
              >
                {isP2pRegistered ? 'Actif' : 'P2P'}
              </span>
              {expanded ? (
                <ChevronUp className="w-4 h-4 text-[var(--ios-fg-secondary)]" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[var(--ios-fg-secondary)]" />
              )}
            </div>
          </button>

          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.24, ease: easeIOS }}
                className="overflow-hidden"
              >
                {bodyContent}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      );
    }

    return (
      <div className="ios-card p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-[12px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
              <SmartphoneNfc className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[15.5px] font-extrabold text-[var(--ios-fg)] truncate">
                Pass Peer-to-Peer NFC (Sans carte)
              </h3>
              <p className="text-[12px] text-[var(--ios-fg-secondary)] leading-snug">
                Enregistrez votre matricule MAT en mode téléphone à téléphone pour passer au tourniquet
              </p>
            </div>
          </div>
        </div>
        {bodyContent}
      </div>
    );
  }
);

StudentNfcBadgeCard.displayName = 'StudentNfcBadgeCard';
