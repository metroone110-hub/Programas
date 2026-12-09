import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Mic,
  RefreshCw,
  ShieldCheck,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { UserProfile } from '../types';
import { triggerHaptic } from '../utils/haptics';
import {
  createPassvoiceRecorder,
  isMicrophoneSupported,
  PassvoiceChallenge,
  PassvoiceRecorderHandle,
  PendingPassvoice2faState,
  requestPassvoiceLoginChallenge,
  verifyPassvoiceLogin,
} from '../services/passvoiceAuth';

interface Props {
  pendingState: PendingPassvoice2faState;
  onSuccess: (user: UserProfile) => void;
  onCancel: () => void;
}

export const PassvoiceAdmin2faStep: React.FC<Props> = ({
  pendingState,
  onSuccess,
  onCancel,
}) => {
  const [challenge, setChallenge] = useState<PassvoiceChallenge | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(30);
  const [isLoadingChallenge, setIsLoadingChallenge] = useState<boolean>(false);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [recordElapsedMs, setRecordElapsedMs] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const recorderRef = useRef<PassvoiceRecorderHandle | null>(null);
  const recordStartedAtRef = useRef<number>(0);

  const fetchChallenge = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setIsLoadingChallenge(true);
    const res = await requestPassvoiceLoginChallenge(pendingState.pending2faToken);
    setIsLoadingChallenge(false);
    if (res.success && res.challenge) {
      setChallenge(res.challenge);
      setSecondsLeft(Math.max(10, res.challenge.expiresInSeconds || 30));
    } else {
      setErrorMsg(res.error || 'Impossible de générer un défi vocal PassVoice.');
    }
  };

  useEffect(() => {
    void fetchChallenge();
    return () => {
      if (recorderRef.current) {
        void recorderRef.current.cancel();
        recorderRef.current = null;
      }
    };
  }, [pendingState.pending2faToken]);

  useEffect(() => {
    if (!challenge || secondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [challenge?.challengeId, secondsLeft > 0]);

  useEffect(() => {
    if (!isRecording) {
      setRecordElapsedMs(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecordElapsedMs(Date.now() - recordStartedAtRef.current);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  const handleStartRecording = async () => {
    if (!challenge) {
      await fetchChallenge();
      return;
    }
    if (secondsLeft <= 0) {
      setErrorMsg('Le défi a expiré. Générez une nouvelle phrase avant de parler.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const rec = await createPassvoiceRecorder((lvl) => setMicLevel(lvl));
      recorderRef.current = rec;
      recordStartedAtRef.current = Date.now();
      setIsRecording(true);
      triggerHaptic('light');
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err?.message || 'Impossible d’accéder au microphone.');
    }
  };

  const handleStopAndVerify = async () => {
    const rec = recorderRef.current;
    if (!rec || !challenge) return;
    recorderRef.current = null;
    setIsRecording(false);
    setMicLevel(0);
    setIsVerifying(true);
    setErrorMsg(null);
    setStatusMsg('Analyse biométrique multi-tons et anti-deepfake en cours...');

    try {
      const { wavBlob, onsetLatencyMs } = await rec.stop();
      const res = await verifyPassvoiceLogin({
        pending2faToken: pendingState.pending2faToken,
        challengeId: challenge.challengeId,
        wavBlob,
        reactionLatencyMs: onsetLatencyMs,
      });

      if (res.success && res.verified && res.user) {
        triggerHaptic('success');
        setStatusMsg(
          typeof res.score === 'number'
            ? `Voix confirmée (${Math.round(res.score)}%) — ouverture de l’espace admin...`
            : 'Identité vocale confirmée — ouverture de l’espace admin...'
        );
        window.setTimeout(() => {
          onSuccess(res.user!);
        }, 450);
        return;
      }

      triggerHaptic('error');
      setStatusMsg(null);
      setErrorMsg(res.error || 'Vérification vocale refusée. Essayez avec une nouvelle phrase.');
      await fetchChallenge();
    } catch (err: any) {
      triggerHaptic('error');
      setStatusMsg(null);
      setErrorMsg(err?.message || 'Erreur lors de la vérification vocale.');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleCancelAll = async () => {
    if (recorderRef.current) {
      await recorderRef.current.cancel();
      recorderRef.current = null;
    }
    onCancel();
  };

  const micSupported = isMicrophoneSupported();
  const authLabel =
    pendingState.authMethod === 'google'
      ? 'Google Admin validé'
      : pendingState.authMethod === 'passkey'
      ? `Passkey validée${pendingState.deviceLabel ? ` (${pendingState.deviceLabel})` : ''}`
      : 'Identifiant & mot de passe validés';

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-[16px] bg-gradient-to-br from-[#ea580c] to-amber-500 text-white flex items-center justify-center shadow-md flex-shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-[20px] font-extrabold tracking-tight leading-tight">
              Vérification Vocale 2FA
            </h2>
            <p className="text-[13px] text-[var(--ios-fg-secondary)]">
              PassVoice · Étape 2/2 ({authLabel})
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleCancelAll()}
          aria-label="Annuler la double authentification"
          className="w-9 h-9 rounded-full bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-center text-[var(--ios-fg-secondary)]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {pendingState.userPreview?.email && (
        <div className="px-3.5 py-2.5 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[12px] flex items-center justify-between gap-2">
          <span className="font-semibold text-[var(--ios-fg-secondary)] truncate">
            Compte : <strong className="text-[var(--ios-fg)]">{pendingState.userPreview.email}</strong>
          </span>
          <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-bold text-[11px] flex-shrink-0">
            ID vocal : {pendingState.externalUserId}
          </span>
        </div>
      )}

      {!micSupported && (
        <div className="p-3.5 rounded-[16px] bg-red-500/10 border border-red-500/25 text-[13px] text-red-600 dark:text-red-400 font-medium flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>Votre navigateur ne permet pas la capture audio microphone requise pour PassVoice.</span>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-[16px] bg-red-500/10 border border-red-500/25 text-[13px] text-red-600 dark:text-red-400 font-medium flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-[16px] bg-emerald-500/10 border border-emerald-500/25 text-[13px] text-emerald-700 dark:text-emerald-300 font-semibold flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      <div className="p-4 rounded-[20px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--ios-fg-secondary)] flex items-center gap-1.5">
            <Volume2 className="w-3.5 h-3.5 text-[#ea580c]" />
            <span>Prononcez cette phrase à haute voix</span>
          </span>
          <span
            className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
              secondsLeft <= 5
                ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
            }`}
          >
            {isLoadingChallenge ? '...' : `${secondsLeft}s`}
          </span>
        </div>

        <div className="p-3.5 rounded-[14px] bg-[var(--ios-surface)] border border-[var(--ios-border)] font-mono text-[15px] font-bold leading-relaxed text-center select-text">
          {isLoadingChallenge
            ? 'Génération du défi vocal...'
            : challenge?.phrase || 'En attente du défi PassVoice...'}
        </div>

        {isRecording && (
          <div className="space-y-1.5">
            <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[#ea580c] to-amber-500 transition-all duration-75"
                style={{ width: `${Math.max(8, Math.round(micLevel * 100))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#ea580c]">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                Enregistrement en cours — lisez la phrase clairement
              </span>
              <span>{(recordElapsedMs / 1000).toFixed(1)}s</span>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2.5">
        {!isRecording ? (
          <button
            type="button"
            disabled={!micSupported || isLoadingChallenge || isVerifying || !challenge}
            onClick={() => void handleStartRecording()}
            className="ios-btn-spring w-full min-h-[56px] px-4 rounded-[20px] bg-gradient-to-r from-[#ea580c] to-amber-500 text-white font-bold text-[16px] shadow-md flex items-center justify-center gap-2.5 disabled:opacity-50"
          >
            <Mic className="w-5 h-5" />
            <span>{isVerifying ? 'Analyse en cours...' : 'Parler et enregistrer ma voix'}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleStopAndVerify()}
            className="ios-btn-spring w-full min-h-[56px] px-4 rounded-[20px] bg-red-600 hover:bg-red-700 text-white font-bold text-[16px] shadow-md flex items-center justify-center gap-2.5"
          >
            <Square className="w-4 h-4 fill-current" />
            <span>Terminer et valider l’accès</span>
          </button>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={isRecording || isLoadingChallenge || isVerifying}
            onClick={() => void fetchChallenge()}
            className="ios-btn-spring min-h-[44px] px-3 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[13px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isLoadingChallenge ? 'animate-spin' : ''}`} />
            <span>Nouvelle phrase</span>
          </button>
          <button
            type="button"
            disabled={isVerifying}
            onClick={() => void handleCancelAll()}
            className="ios-btn-spring min-h-[44px] px-3 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[13px] font-semibold text-[var(--ios-fg-secondary)]"
          >
            Annuler
          </button>
        </div>
      </div>
    </div>
  );
};
