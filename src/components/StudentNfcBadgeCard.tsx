import React, { useEffect, useState } from 'react';
import {
  SmartphoneNfc,
  CreditCard,
  Check,
  Loader2,
  Trash2,
  ScanLine,
  ChevronDown,
  ChevronUp,
  Info,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { UserProfile } from '../types';
import {
  isIosDevice,
  isWebNfcSupported,
  normalizeNfcTagId,
  readSingleNfcCard,
  writeNfcBadgeOrTicket,
} from '../utils/webNfc';
import { updateStudentCoordinatesOnServer } from '../services/studentAuth';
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
    const nfcSupported = isWebNfcSupported();
    const iosDevice = isIosDevice();
    const cleanMat = (user.matricule || '').trim().toUpperCase();
    const needsRealMatricule = !cleanMat || cleanMat.startsWith('FB-');

    const [expanded, setExpanded] = useState(!compact);
    const [uidInput, setUidInput] = useState(user.nfcTagId || '');
    const [isWritingMat, setIsWritingMat] = useState(false);
    const [isReadingUid, setIsReadingUid] = useState(false);
    const [isSavingUid, setIsSavingUid] = useState(false);
    const [statusNotice, setStatusNotice] = useState<{
      type: 'ok' | 'info' | 'err';
      text: string;
    } | null>(null);

    useEffect(() => {
      setUidInput(user.nfcTagId || '');
    }, [user.nfcTagId]);

    const saveNfcUidToProfile = async (nextUid: string, customSuccessMsg?: string) => {
      if (isSavingUid) return;
      const cleaned = normalizeNfcTagId(nextUid);
      setIsSavingUid(true);
      try {
        const res = await updateStudentCoordinatesOnServer({
          displayName: user.displayName,
          matricule: user.matricule,
          phone: user.phone,
          campus: user.campus,
          nfcTagId: cleaned,
          currentProfile: user,
        });
        if (res.success && res.user) {
          triggerHaptic('success');
          onUpdateUser?.(res.user);
          const msg =
            customSuccessMsg ||
            (cleaned
              ? `Carte NFC (${cleaned}) associée à votre compte !`
              : 'Association de carte NFC retirée.');
          setStatusNotice({ type: 'ok', text: msg });
          onToast?.(msg);
        } else {
          triggerHaptic('error');
          setStatusNotice({
            type: 'err',
            text: res.error || "Impossible d'enregistrer votre badge NFC.",
          });
        }
      } catch (err: any) {
        triggerHaptic('error');
        setStatusNotice({
          type: 'err',
          text: err?.message || 'Erreur réseau lors de la sauvegarde NFC.',
        });
      } finally {
        setIsSavingUid(false);
      }
    };

    const handleWriteMatriculeToNfc = async () => {
      if (isWritingMat || isReadingUid) return;
      if (needsRealMatricule) {
        triggerHaptic('error');
        setStatusNotice({
          type: 'err',
          text: 'Complétez d’abord votre vrai matricule UPGC dans vos coordonnées avant d’encoder votre badge NFC.',
        });
        return;
      }
      if (!nfcSupported) {
        triggerHaptic('light');
        setStatusNotice({
          type: 'info',
          text: iosDevice
            ? `Sur iPhone/iPad, Apple bloque l’écriture NFC Web. Demandez à l’agent CROU d’encoder MAT:${cleanMat} sur votre carte, ou saisissez son UID ci-dessous.`
            : `L’écriture NFC directe nécessite Android avec Google Chrome (HTTPS). Vous pouvez aussi associer l’UID de votre carte ci-dessous.`,
        });
        return;
      }

      setIsWritingMat(true);
      setStatusNotice({
        type: 'info',
        text: `Approchez votre badge ou carte NFC vierge (NTAG213) du dos du téléphone pour y enregistrer MAT:${cleanMat}...`,
      });
      triggerHaptic('light');
      try {
        const res = await writeNfcBadgeOrTicket({
          mode: 'badge',
          matricule: cleanMat,
        });
        if (res.ok) {
          triggerHaptic('success');
          setStatusNotice({ type: 'ok', text: res.message });
          onToast?.(res.message);
        } else {
          triggerHaptic('error');
          setStatusNotice({ type: 'err', text: res.message });
        }
      } finally {
        setIsWritingMat(false);
      }
    };

    const handleScanAndLinkExistingCard = async () => {
      if (isReadingUid || isWritingMat) return;
      if (!nfcSupported) {
        triggerHaptic('light');
        setStatusNotice({
          type: 'info',
          text: iosDevice
            ? 'La lecture directe de carte NFC requiert Android Chrome. Saisissez manuellement l’UID de la carte ci-dessous si vous le connaissez.'
            : 'Utilisez Android Chrome (HTTPS) pour scanner une carte NFC automatiquement, ou saisissez son UID ci-dessous.',
        });
        return;
      }

      setIsReadingUid(true);
      setStatusNotice({
        type: 'info',
        text: 'Approchez votre carte NFC étudiante du dos de ce téléphone...',
      });
      triggerHaptic('light');
      try {
        const res = await readSingleNfcCard();
        if (!res.ok) {
          triggerHaptic('error');
          setStatusNotice({ type: 'err', text: res.message });
          return;
        }
        if (res.serialNumber) {
          setUidInput(res.serialNumber);
          await saveNfcUidToProfile(
            res.serialNumber,
            `Carte NFC lue et liée (${res.serialNumber}). Vous pouvez passer au tourniquet avec cette carte !`
          );
        } else if (res.badgeMatricule) {
          const msg =
            res.badgeMatricule === cleanMat
              ? `Ce badge contient déjà votre matricule MAT:${cleanMat} et est prêt pour le tourniquet !`
              : `Ce badge est actuellement programmé pour le matricule ${res.badgeMatricule}.`;
          setStatusNotice({
            type: res.badgeMatricule === cleanMat ? 'ok' : 'info',
            text: msg,
          });
        } else {
          setStatusNotice({
            type: 'info',
            text: res.message,
          });
        }
      } finally {
        setIsReadingUid(false);
      }
    };

    const handleSubmitManualUid = async (e: React.FormEvent) => {
      e.preventDefault();
      const cleaned = normalizeNfcTagId(uidInput);
      if (!cleaned) {
        setStatusNotice({
          type: 'err',
          text: 'Saisissez un identifiant UID valide (ex : 04:A1:B2:C3:D4).',
        });
        return;
      }
      await saveNfcUidToProfile(cleaned);
    };

    const bodyContent = (
      <div className="space-y-3 pt-1">
        <div className="p-3 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--ios-fg-secondary)]">
              Identifiant badge NFC (.mat)
            </span>
            <span className="font-mono text-[14px] font-extrabold text-[var(--ios-fg)] truncate block">
              {needsRealMatricule ? 'Matricule UPGC requis' : `MAT:${cleanMat}`}
            </span>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold flex-shrink-0 ${
              user.nfcTagId
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                : 'bg-[#ea580c]/12 text-[#ea580c] border border-[#ea580c]/25'
            }`}
          >
            {user.nfcTagId ? 'Carte liée' : 'Prêt NFC'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={isWritingMat || isReadingUid || isSavingUid}
            onClick={() => void handleWriteMatriculeToNfc()}
            className="ios-btn-spring min-h-[46px] px-3.5 rounded-[14px] bg-[#ea580c] text-white font-bold text-[13px] flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
          >
            {isWritingMat ? (
              <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
            ) : (
              <SmartphoneNfc className="w-4 h-4 flex-shrink-0" />
            )}
            <span className="truncate">
              {isWritingMat ? 'Approchez la carte...' : 'Écrire MAT sur ma carte'}
            </span>
          </button>

          <button
            type="button"
            disabled={isReadingUid || isWritingMat || isSavingUid}
            onClick={() => void handleScanAndLinkExistingCard()}
            className="ios-btn-spring min-h-[46px] px-3.5 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[13px] flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {isReadingUid ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#ea580c] flex-shrink-0" />
            ) : (
              <ScanLine className="w-4 h-4 text-[#ea580c] flex-shrink-0" />
            )}
            <span className="truncate">
              {isReadingUid ? 'Lecture en cours...' : 'Associer une carte (UID)'}
            </span>
          </button>
        </div>

        <form onSubmit={handleSubmitManualUid} className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <CreditCard className="w-4 h-4 text-[var(--ios-fg-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={uidInput}
              onChange={(e) => setUidInput(e.target.value.toUpperCase())}
              placeholder="UID carte (ex : 04:A1:B2:C3:D4)"
              aria-label="UID de la carte NFC"
              className="w-full min-h-[42px] pl-9 pr-3 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[12px] text-[13px] font-mono uppercase text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
            />
          </div>
          <button
            type="submit"
            disabled={isSavingUid}
            className="ios-btn-spring min-h-[42px] px-3.5 rounded-[12px] bg-[#18181b] dark:bg-white text-white dark:text-[#18181b] font-bold text-[12.5px] inline-flex items-center gap-1.5 flex-shrink-0 disabled:opacity-50"
          >
            {isSavingUid ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>Lier</span>
          </button>
          {user.nfcTagId && (
            <button
              type="button"
              disabled={isSavingUid}
              onClick={() => void saveNfcUidToProfile('')}
              aria-label="Retirer la carte NFC"
              title="Dissocier cette carte NFC"
              className="ios-btn-spring min-h-[42px] w-[42px] rounded-[12px] bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 flex items-center justify-center flex-shrink-0 disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </form>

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
                  Badge NFC étudiant (MAT)
                </span>
                <span className="block text-[12px] text-[var(--ios-fg-secondary)] truncate">
                  {user.nfcTagId
                    ? `Carte liée : ${user.nfcTagId}`
                    : needsRealMatricule
                    ? 'Enregistrez votre carte sans contact'
                    : `Enregistrer MAT:${cleanMat} sur votre carte`}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                  user.nfcTagId
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-[#ea580c]/12 text-[#ea580c]'
                }`}
              >
                {user.nfcTagId ? 'Actif' : 'NFC'}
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
                Mon Badge NFC (Tourniquet)
              </h3>
              <p className="text-[12px] text-[var(--ios-fg-secondary)] leading-snug">
                Programmez votre carte NFC avec votre matricule ou liez son UID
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
