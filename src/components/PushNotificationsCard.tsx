import React, { useState, useEffect } from 'react';
import { Bell, BellRing, CheckCircle2, Loader2, Share, Send, BellOff, AlertCircle } from 'lucide-react';
import { UserProfile } from '../types';
import {
  getPushEnvironmentStatus,
  enableWebPushNotifications,
  disableWebPushNotifications,
  sendSelfTestPush,
  PushEnvironmentStatus,
} from '../services/pushMessaging';
import { triggerHaptic } from '../utils/haptics';

interface Props {
  user: UserProfile | null;
  onToast?: (msg: string) => void;
}

export const PushNotificationsCard: React.FC<Props> = ({ user, onToast }) => {
  const [status, setStatus] = useState<PushEnvironmentStatus>(() => getPushEnvironmentStatus());
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setStatus(getPushEnvironmentStatus());
  }, [user?.uid]);

  const isActive = status.permission === 'granted' && status.hasSavedToken;

  const handleEnable = async () => {
    triggerHaptic('medium');
    setErrorMsg(null);
    setLoading(true);
    const res = await enableWebPushNotifications(user, (title) => {
      onToast?.(title);
    });
    setLoading(false);
    setStatus(getPushEnvironmentStatus());

    if (res.ok) {
      triggerHaptic('success');
      onToast?.('Notifications activées sur cet appareil !');
    } else if (res.error) {
      setErrorMsg(res.error);
    }
  };

  const handleTest = async () => {
    triggerHaptic('light');
    setErrorMsg(null);
    setTesting(true);
    const res = await sendSelfTestPush(user);
    setTesting(false);
    setStatus(getPushEnvironmentStatus());

    if (res.ok) {
      triggerHaptic('success');
      onToast?.('Notification envoyée sur ton téléphone !');
    } else if (res.error) {
      setErrorMsg(res.error);
    }
  };

  const handleDisable = async () => {
    triggerHaptic('light');
    setErrorMsg(null);
    await disableWebPushNotifications();
    setStatus(getPushEnvironmentStatus());
    onToast?.('Notifications mises en pause sur cet appareil.');
  };

  return (
    <div className="ios-card p-5 space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`w-11 h-11 rounded-[14px] flex items-center justify-center flex-shrink-0 ${
              isActive
                ? 'bg-emerald-500/15 text-emerald-500'
                : 'bg-[#ea580c]/12 text-[#ea580c]'
            }`}
          >
            {isActive ? <BellRing className="w-5 h-5" /> : <Bell className="w-5 h-5" />}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-[16px] font-extrabold text-[var(--ios-fg)]">
                Alertes & Notifications
              </h3>
              {isActive && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-3 h-3" />
                  Activées
                </span>
              )}
            </div>
            <p className="text-[13px] text-[var(--ios-fg-secondary)] leading-snug mt-0.5">
              {isActive
                ? "Tu reçois les bons plans et rappels tickets même quand l'appli est fermée."
                : "Reçois les alertes Resto U et rappels tickets directement sur ton téléphone, même hors de l'app."}
            </p>
          </div>
        </div>
      </div>

      {status.requiresIosInstall && (
        <div className="p-3.5 rounded-[16px] bg-amber-500/10 border border-amber-500/30 text-[13px] text-[var(--ios-fg)] space-y-1.5">
          <div className="font-bold flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
            <Share className="w-4 h-4 flex-shrink-0" />
            <span>Action requise sur iPhone</span>
          </div>
          <p className="text-[var(--ios-fg-secondary)] leading-snug">
            Sur iPhone, touche <strong>Partager</strong> puis <strong>« Sur l&apos;écran d&apos;accueil »</strong> et ouvre l&apos;icône Programas pour activer les notifications hors application.
          </p>
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-[14px] bg-red-500/10 border border-red-500/30 text-[13px] text-red-600 dark:text-red-400 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {!status.requiresIosInstall && (
        <div className="flex flex-wrap items-center gap-2.5">
          {!isActive ? (
            <button
              type="button"
              onClick={handleEnable}
              disabled={loading}
              className="touch-manipulation cursor-pointer ios-btn-spring flex-1 min-h-[48px] px-4 rounded-[16px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[15px] flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bell className="w-4 h-4" />}
              <span>{loading ? 'Activation...' : 'Activer les notifications'}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleTest}
                disabled={testing}
                className="touch-manipulation cursor-pointer ios-btn-spring flex-1 min-h-[46px] px-4 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4 text-[#ea580c]" />}
                <span>{testing ? 'Envoi...' : 'Tester une notification'}</span>
              </button>
              <button
                type="button"
                onClick={handleDisable}
                aria-label="Désactiver les notifications"
                className="touch-manipulation cursor-pointer ios-btn-spring min-h-[46px] px-3.5 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg-secondary)] font-semibold text-[13px] flex items-center justify-center gap-1.5"
              >
                <BellOff className="w-4 h-4" />
                <span>Couper</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
