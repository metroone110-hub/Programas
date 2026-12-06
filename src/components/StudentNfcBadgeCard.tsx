import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Loader2,
  Send,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Smartphone,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { UserProfile } from '../types';
import {
  fetchActiveTurnstileP2pSessions,
  sendStudentTurnstileP2pTap,
  TurnstileP2pSessionInfo,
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

let cachedGeoCoords: { lat: number; lng: number; accuracy: number; at: number } | null = null;

function readGeolocationOnce(highAccuracy: boolean, timeoutMs: number): Promise<{ lat: number; lng: number; accuracy: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs + 200);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const coords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy || 0),
        };
        cachedGeoCoords = { ...coords, at: Date.now() };
        resolve(coords);
      },
      () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: highAccuracy, timeout: timeoutMs, maximumAge: 15000 }
    );
  });
}

async function getFastPosition(): Promise<{ lat: number; lng: number; accuracy: number } | null> {
  if (cachedGeoCoords && Date.now() - cachedGeoCoords.at < 15000) {
    return { lat: cachedGeoCoords.lat, lng: cachedGeoCoords.lng, accuracy: cachedGeoCoords.accuracy };
  }
  const precise = await readGeolocationOnce(true, 4500);
  if (precise) return precise;
  return await readGeolocationOnce(false, 2500);
}

export const StudentNfcBadgeCard: React.FC<Props> = React.memo(
  ({ user, onUpdateUser, onToast, compact = false }) => {
    const cleanMat = (user.matricule || '').trim().toUpperCase();
    const needsRealMatricule = !cleanMat || cleanMat.startsWith('FB-');

    const [expanded, setExpanded] = useState(!compact);
    const [isLoadingTurnstiles, setIsLoadingTurnstiles] = useState(false);
    const [isSendingTap, setIsSendingTap] = useState(false);
    const [sessions, setSessions] = useState<TurnstileP2pSessionInfo[]>([]);
    const [codeInput, setCodeInput] = useState('');
    const [statusNotice, setStatusNotice] = useState<{
      type: 'ok' | 'err';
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
      if (!expanded || needsRealMatricule) return;
      void getFastPosition();
      void loadActiveTurnstiles();
      const iv = window.setInterval(() => {
        void loadActiveTurnstiles();
      }, 6000);
      return () => window.clearInterval(iv);
    }, [expanded, needsRealMatricule, loadActiveTurnstiles]);

    useEffect(() => {
      if (needsRealMatricule) return;
      const unsubUsed = subscribeLiveEvents(['ticket:used'], () => {
        triggerHaptic('success');
        setStatusNotice({ type: 'ok', text: 'Passage validé.' });
      });
      return () => unsubUsed();
    }, [needsRealMatricule]);

    const handleValidatePassage = async (explicitCode?: string) => {
      if (isSendingTap) return;
      if (needsRealMatricule) {
        triggerHaptic('error');
        setStatusNotice({ type: 'err', text: 'Matricule requis.' });
        return;
      }
      const targetCode = (explicitCode || codeInput).trim().toUpperCase();
      if (!targetCode) {
        triggerHaptic('error');
        setStatusNotice({ type: 'err', text: 'Entrez le code du tourniquet.' });
        return;
      }

      setIsSendingTap(true);
      setStatusNotice(null);
      triggerHaptic('light');
      try {
        const coords = await getFastPosition();
        const res = await sendStudentTurnstileP2pTap({
          sessionCode: targetCode,
          ...(coords ? { lat: coords.lat, lng: coords.lng, accuracy: coords.accuracy } : {}),
          currentProfile: user,
        });
        if (res.success) {
          triggerHaptic('success');
          if (!user.nfcP2pEnabled) {
            onUpdateUser?.({ ...user, nfcP2pEnabled: true });
          }
          const msg = res.message || 'Validé.';
          setStatusNotice({ type: 'ok', text: msg });
          onToast?.(msg);
        } else {
          triggerHaptic('error');
          setStatusNotice({
            type: 'err',
            text: res.error || 'Refusé.',
          });
        }
      } finally {
        setIsSendingTap(false);
      }
    };

    const bodyContent = (
      <div className="space-y-2.5 pt-1">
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
                  className={`px-2.5 py-1 rounded-[10px] text-[12px] font-bold border ${
                    selected
                      ? 'bg-[#ea580c] text-white border-[#ea580c]'
                      : 'bg-[var(--ios-bg)] text-[var(--ios-fg)] border-[var(--ios-border)]'
                  }`}
                >
                  #{sess.sessionCode} ({sess.validCount ?? 0}/{sess.targetCount ?? 10})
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
            placeholder="Code"
            aria-label="Code du tourniquet"
            className="w-28 min-h-[44px] px-3 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[14px] text-[15px] font-mono font-bold tracking-widest text-center uppercase text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
          />
          <button
            type="button"
            disabled={isSendingTap || needsRealMatricule}
            onClick={() => void handleValidatePassage()}
            className="ios-btn-spring flex-1 min-h-[44px] px-4 rounded-[14px] bg-[#ea580c] text-white font-bold text-[14px] inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-55"
          >
            {isSendingTap ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            <span>{isSendingTap ? 'Envoi...' : 'Valider'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadActiveTurnstiles()}
            disabled={isLoadingTurnstiles}
            aria-label="Actualiser"
            className="w-11 h-11 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg-secondary)] flex items-center justify-center flex-shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${isLoadingTurnstiles ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {statusNotice && (
          <div
            className={`px-3 py-2 rounded-[12px] text-[12.5px] font-bold flex items-center gap-2 ${
              statusNotice.type === 'ok'
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/12 text-red-700 dark:text-red-300'
            }`}
          >
            <Check className="w-4 h-4 flex-shrink-0" />
            <span>{statusNotice.text}</span>
          </div>
        )}
      </div>
    );

    if (compact) {
      return (
        <div className="ios-card p-3.5 space-y-2">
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
                <Smartphone className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <span className="block text-[14.5px] font-extrabold text-[var(--ios-fg)] truncate">
                  Passage Tourniquet
                </span>
                <span className="block text-[12px] font-mono text-[var(--ios-fg-secondary)] truncate">
                  {needsRealMatricule ? 'Matricule requis' : `MAT:${cleanMat}`}
                </span>
              </div>
            </div>
            {expanded ? (
              <ChevronUp className="w-4 h-4 text-[var(--ios-fg-secondary)]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[var(--ios-fg-secondary)]" />
            )}
          </button>

          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.22, ease: easeIOS }}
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
      <div className="ios-card p-4 sm:p-5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-[11px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
              <Smartphone className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[15px] font-extrabold text-[var(--ios-fg)] truncate">
                Passage Tourniquet
              </h3>
              <p className="text-[12px] font-mono text-[var(--ios-fg-secondary)] truncate">
                {needsRealMatricule ? 'Matricule requis' : `MAT:${cleanMat}`}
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
