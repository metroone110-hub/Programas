import React, { useEffect, useState } from 'react';
import {
  X,
  Wallet,
  Download,
  Share2,
  ExternalLink,
  Check,
  Loader2,
  Info,
  SmartphoneNfc,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { MealTicket, UserProfile } from '../types';
import { getFirebaseIdToken } from '../services/firebaseAuthClient';
import { generateWalletPassPngBlob, WalletPassRenderData } from '../utils/walletPassCanvas';
import { shareNativeContent } from '../utils/nativeShare';
import { triggerHaptic } from '../utils/haptics';
import { isWebNfcSupported, writeNfcBadgeOrTicket } from '../utils/webNfc';
import { PhysicalPassCard } from './PhysicalPassCard';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  ticket: MealTicket | null;
  user: UserProfile | null;
  onToast?: (msg: string) => void;
}

interface WalletEndpointPayload {
  capabilities?: {
    googleWalletConfigured: boolean;
    appleWalletConfigured: boolean;
  };
  googleWalletUrl?: string | null;
  applePassUrl?: string | null;
  passData?: WalletPassRenderData;
}

export const WalletPassModal: React.FC<Props> = ({
  isOpen,
  onClose,
  ticket,
  user,
  onToast,
}) => {
  const [loading, setLoading] = useState(false);
  const [savingImage, setSavingImage] = useState(false);
  const [sharingImage, setSharingImage] = useState(false);
  const [savedDone, setSavedDone] = useState(false);
  const [serverData, setServerData] = useState<WalletEndpointPayload | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [isWritingNfc, setIsWritingNfc] = useState(false);
  const nfcSupported = isWebNfcSupported();

  useEffect(() => {
    if (!isOpen || !ticket) return;
    setSavedDone(false);
    setInfoNotice(null);
    setServerError(null);
    setServerData(null);
    let cancelled = false;

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 8000);

    const loadPass = async () => {
      setLoading(true);
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const fbToken = await getFirebaseIdToken().catch(() => null);
        if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;
        const mat = (user?.matricule || ticket.studentMatricule || '').trim().toUpperCase();
        const syncToken = mat ? localStorage.getItem(`crou_sync_token_${mat}`) || '' : '';

        const res = await fetch('/api/tickets/wallet-pass', {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            ticketNumber: ticket.ticketNumber,
            syncToken,
          }),
        });
        const data: any = await res.json().catch(() => null);
        if (!cancelled) {
          if (res.ok && data?.success) {
            setServerData(data);
          } else if (data?.error) {
            setServerError(String(data.error));
          }
        }
      } catch {
        // Offline fallback handled automatically via local ticket QR payload
      } finally {
        window.clearTimeout(timeoutId);
        if (!cancelled) setLoading(false);
      }
    };

    void loadPass();
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [isOpen, ticket?.ticketNumber, user?.matricule]);

  if (!ticket) return null;

  const passData: WalletPassRenderData = serverData?.passData || {
    ticketNumber: ticket.ticketNumber,
    dishName: ticket.dishName || 'Ticket Repas CROU Korhogo',
    canteenName: ticket.canteenName || 'Restaurant Universitaire UPGC',
    mealType: ticket.mealType || 'dejeuner',
    date: ticket.date || new Date().toLocaleDateString('fr-FR'),
    studentName: user?.displayName || ticket.studentName || 'Étudiant UPGC',
    studentMatricule: user?.matricule || ticket.studentMatricule || 'UPGC',
    priceFcfa: ticket.price || 200,
    qrCodeData: ticket.qrCodeData || ticket.ticketNumber,
  };

  const handleSavePassImage = async () => {
    setSavingImage(true);
    triggerHaptic('medium');
    try {
      const blob = await generateWalletPassPngBlob(passData);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Pass-CROU-${passData.ticketNumber}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setSavedDone(true);
      onToast?.('Pass Portefeuille enregistré !');
    } catch {
      onToast?.('Impossible de créer le Pass HD.');
    } finally {
      setSavingImage(false);
    }
  };

  const handleSharePassImage = async () => {
    setSharingImage(true);
    triggerHaptic('light');
    try {
      const blob = await generateWalletPassPngBlob(passData);
      const file = new File([blob], `Pass-CROU-${passData.ticketNumber}.png`, {
        type: 'image/png',
      });
      const res = await shareNativeContent({
        title: `Pass CROU Korhogo · ${passData.ticketNumber}`,
        text: `Pass Repas CROU (${passData.dishName}) - ${passData.ticketNumber}`,
        files: [file],
      });
      if (res.outcome === 'shared' || res.outcome === 'copied') {
        onToast?.('Pass partagé !');
      } else {
        await handleSavePassImage();
      }
    } catch {
      await handleSavePassImage();
    } finally {
      setSharingImage(false);
    }
  };

  const handleGoogleWallet = () => {
    triggerHaptic('light');
    if (serverData?.googleWalletUrl) {
      const a = document.createElement('a');
      a.href = serverData.googleWalletUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
      return;
    }
    if (serverError) {
      setInfoNotice(serverError);
      return;
    }
    setInfoNotice(
      'Impossible de générer le lien Google Wallet hors-ligne. Reconnectez-vous à internet ou utilisez « Enregistrer le Pass Portefeuille (HD) » ci-dessus.'
    );
  };

  const handleAppleWallet = () => {
    triggerHaptic('light');
    if (serverData?.applePassUrl) {
      const a = document.createElement('a');
      a.href = serverData.applePassUrl;
      a.download = `CROU-${passData.ticketNumber}.pkpass`;
      a.click();
      return;
    }
    setInfoNotice(
      'Le format .pkpass Apple Wallet exige un certificat Apple Developer Pass Type ID signé côté serveur. En attendant, enregistrez ou partagez le Pass HD dans Photos / Écran verrouillé.'
    );
  };

  const handleWriteNfcTag = async () => {
    if (isWritingNfc || !ticket) return;
    if (!nfcSupported) {
      triggerHaptic('light');
      setInfoNotice(
        'L’écriture NFC directe nécessite un téléphone Android avec Google Chrome (HTTPS). Vous pouvez aussi associer l’UID d’une carte NFC depuis votre Profil.'
      );
      return;
    }
    setIsWritingNfc(true);
    setInfoNotice('Approchez votre badge ou carte NFC (NTAG213) du dos de ce téléphone Android...');
    triggerHaptic('light');
    try {
      const res = await writeNfcBadgeOrTicket({
        mode: 'badge',
        matricule: passData.studentMatricule,
      });
      setInfoNotice(res.message);
      if (res.ok) {
        triggerHaptic('success');
        onToast?.(res.message);
      } else {
        triggerHaptic('error');
      }
    } finally {
      setIsWritingNfc(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4 overflow-hidden select-none">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/75 backdrop-blur-[6px]"
          />

          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 34, stiffness: 420, mass: 0.78 }}
            className="relative z-10 w-full sm:max-w-md bg-[var(--ios-surface)] text-[var(--ios-fg)] rounded-t-[30px] sm:rounded-[30px] shadow-2xl border-t sm:border border-[var(--ios-border)] overflow-hidden flex flex-col max-h-[92dvh]"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 18px)' }}
          >
            {/* Header */}
            <div className="px-5 pt-4 pb-3 border-b border-[var(--ios-border)] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-[12px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center">
                  <Wallet className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-[16px] font-extrabold leading-tight">
                    Pass Portefeuille
                  </h3>
                  <p className="text-[12px] text-[var(--ios-fg-secondary)]">
                    Accès rapide sur votre téléphone
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onClose();
                }}
                aria-label="Fermer"
                className="ios-btn-spring w-9 h-9 rounded-full bg-[var(--ios-bg)] text-[var(--ios-fg)] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              {/* Realistic 3D Flippable Physical Bank-Style Pass Card */}
              <PhysicalPassCard passData={passData} isUsed={ticket.status === 'used'} />

              {loading && (
                <div className="flex items-center justify-center gap-2 text-[12.5px] text-[var(--ios-fg-secondary)] py-0.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ea580c]" />
                  <span>Préparation du Pass officiel...</span>
                </div>
              )}

              {/* Primary instant Wallet Pass Save & Share */}
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={savingImage}
                  onClick={handleSavePassImage}
                  className="ios-btn-spring w-full min-h-[52px] px-4 rounded-[18px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[15px] flex items-center justify-center gap-2 shadow-md"
                >
                  {savingImage ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : savedDone ? (
                    <Check className="w-4 h-4" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>
                    {savedDone
                      ? 'Pass enregistré dans vos fichiers'
                      : 'Enregistrer le Pass Portefeuille (HD)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={sharingImage}
                  onClick={handleSharePassImage}
                  className="ios-btn-spring w-full min-h-[48px] px-4 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[var(--ios-fg)] font-bold text-[14px] flex items-center justify-center gap-2"
                >
                  {sharingImage ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Share2 className="w-4 h-4 text-[#ea580c]" />
                  )}
                  <span>Enregistrer dans Photos / Partager</span>
                </button>
              </div>

              {/* Apple Wallet & Google Wallet Buttons */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleAppleWallet}
                  className="ios-btn-spring min-h-[46px] px-3 rounded-[15px] bg-black text-white border border-white/15 font-bold text-[13px] flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  <Wallet className="w-4 h-4" />
                  <span>Apple Wallet</span>
                  {serverData?.capabilities?.appleWalletConfigured && (
                    <ExternalLink className="w-3 h-3 opacity-75" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={loading}
                  onClick={handleGoogleWallet}
                  className={`ios-btn-spring min-h-[46px] px-3 rounded-[15px] text-white border font-bold text-[13px] flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                    serverData?.googleWalletUrl
                      ? 'bg-[#1a73e8] border-[#1a73e8] shadow-md'
                      : 'bg-[#1f1f1f] border-white/15'
                  }`}
                >
                  {loading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Wallet className={`w-4 h-4 ${serverData?.googleWalletUrl ? 'text-white' : 'text-[#fb923c]'}`} />
                  )}
                  <span>Google Wallet</span>
                  {serverData?.capabilities?.googleWalletConfigured && (
                    <ExternalLink className="w-3 h-3 opacity-85" />
                  )}
                </button>
              </div>

              <button
                type="button"
                disabled={isWritingNfc}
                onClick={handleWriteNfcTag}
                className="ios-btn-spring w-full min-h-[46px] px-4 rounded-[15px] bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[13.5px] flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
              >
                {isWritingNfc ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <SmartphoneNfc className="w-4 h-4" />
                )}
                <span>
                  {isWritingNfc
                    ? 'Approchez la carte NFC du téléphone...'
                    : 'Programmer ma carte / badge NFC'}
                </span>
              </button>

              {infoNotice && (
                <div className="p-3.5 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex items-start gap-2.5 text-[12.5px] text-[var(--ios-fg-secondary)] leading-snug">
                  <Info className="w-4 h-4 text-[#ea580c] flex-shrink-0 mt-0.5" />
                  <span>{infoNotice}</span>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
