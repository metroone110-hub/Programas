import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { MealTicket } from '../types';
import {
  MapPin,
  Share2,
  XCircle,
  QrCode,
  Check,
  Copy,
  Send,
  ShieldCheck,
  AlertOctagon,
  Eye,
  EyeOff,
  Maximize2,
  Wallet,
} from 'lucide-react';
import { ImageWithLoader } from './ImageWithLoader';
import { UserAvatar } from './UserAvatar';
import { triggerHaptic } from '../utils/haptics';
import { buildTicketQRCodeVector } from '../utils/qrcode';
import { shareNativeContent } from '../utils/nativeShare';
import { buildTicketDeepLink } from '../utils/deepLinks';
import { fetchLiveTicketQrToken } from '../services/studentAuth';
import { motion } from 'framer-motion';

interface TicketVisualProps {
  ticket: MealTicket;
  onMarkAsUsed?: (ticketId: string) => void;
  onShowQrInfo?: () => void;
  onTransferTicket?: (ticket: MealTicket) => void;
  onOpenWallet?: (ticket: MealTicket) => void;
  showActions?: boolean;
}

const OFFICIAL_CROU_TICKET_IMG = '/official-ticket.jpg';
const LIVE_QR_REFRESH_MS = 25_000;

function isSignedQrString(raw: string): boolean {
  const s = (raw || '').trim();
  if (!s) return false;
  if (s.startsWith('P3|')) return true;
  if (s.startsWith('{')) {
    try {
      const parsed = JSON.parse(s);
      return Boolean(parsed && Number(parsed.v || 0) >= 2 && typeof parsed.sig === 'string' && parsed.sig.length >= 16);
    } catch {
      return false;
    }
  }
  return false;
}

export const TicketVisual: React.FC<TicketVisualProps> = ({ ticket, onTransferTicket, onOpenWallet }) => {
  const [viewMode, setViewMode] = useState<'qrcode' | 'photo'>('qrcode');
  const [copied, setCopied] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);

  // Protection discrète contre la capture / mise en arrière-plan
  const [isScreenShielded, setIsScreenShielded] = useState(false);
  const [liveQrData, setLiveQrData] = useState<string>('');
  const hasLiveQrRef = useRef(false);

  const isUsed = ticket.status === 'used';
  const rawQr = typeof ticket.qrCodeData === 'string' ? ticket.qrCodeData.trim() : '';

  const refreshDynamicQr = useCallback(async () => {
    if (isUsed || !ticket.ticketNumber) return;
    try {
      const res = await fetchLiveTicketQrToken(ticket.ticketNumber, ticket.studentMatricule);
      if (res.success && res.qrCodeData) {
        hasLiveQrRef.current = true;
        setLiveQrData(res.qrCodeData);
      } else if (!hasLiveQrRef.current) {
        setLiveQrData('');
      }
    } catch {
      // Conservation du QR actif en cas de micro-coupure réseau
    }
  }, [isUsed, ticket.ticketNumber, ticket.studentMatricule]);

  // Verrouillage discret lors de la mise en arrière-plan ou raccourci capture (jamais sur window.blur pour préserver le réglage de luminosité au tourniquet)
  useEffect(() => {
    if (isUsed) return;

    const triggerShield = () => {
      setIsScreenShielded(true);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        triggerShield();
      }
    };

    const onPageHide = () => {
      triggerShield();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key || '';
      const isPrintScreen = key === 'PrintScreen';
      const isMacShot = (e.metaKey || e.ctrlKey) && e.shiftKey && ['3', '4', '5', 's', 'S'].includes(key);
      const isPrint = (e.metaKey || e.ctrlKey) && key.toLowerCase() === 'p';
      if (isPrintScreen || isMacShot || isPrint) {
        if (isPrint) e.preventDefault();
        triggerShield();
        triggerHaptic('warning');
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isUsed]);

  // Renouvellement silencieux en arrière-plan
  useEffect(() => {
    if (isUsed || isScreenShielded || viewMode !== 'qrcode') return;
    refreshDynamicQr();
    const refreshId = window.setInterval(() => {
      if (!document.hidden) {
        refreshDynamicQr();
      }
    }, LIVE_QR_REFRESH_MS);
    return () => window.clearInterval(refreshId);
  }, [isUsed, isScreenShielded, viewMode, refreshDynamicQr]);

  const qrPayload = useMemo(
    () => liveQrData || (isSignedQrString(rawQr) ? rawQr : ticket.ticketNumber),
    [liveQrData, rawQr, ticket.ticketNumber]
  );

  const qrVector = useMemo(() => {
    if (viewMode !== 'qrcode' || isScreenShielded) return null;
    return buildTicketQRCodeVector(qrPayload, 2);
  }, [qrPayload, viewMode, isScreenShielded]);

  const handleCopyTicketNumber = () => {
    triggerHaptic('light');
    navigator.clipboard.writeText(ticket.ticketNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleUnlockShield = () => {
    triggerHaptic('light');
    setIsScreenShielded(false);
    hasLiveQrRef.current = false;
    setLiveQrData('');
  };

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }}
      className="relative w-full max-w-md mx-auto select-none print:hidden"
    >
      {/* Zoom overlay for authentic paper ticket photo */}
      {isZoomed && !isScreenShielded && (
        <div
          onClick={() => setIsZoomed(false)}
          className="fixed inset-0 z-50 bg-black/95 flex flex-col items-center justify-center p-4 cursor-pointer animate-fadeIn"
        >
          <div className="bg-zinc-900 border border-white/15 p-4 rounded-[28px] shadow-2xl text-center max-w-lg w-full">
            <div className="flex items-center justify-between mb-3 text-white">
              <span className="text-[12px] font-bold uppercase tracking-wider text-amber-400">
                Ticket Officiel CROU Korhogo
              </span>
              <span className="text-[12px] text-zinc-400 font-mono">{ticket.ticketNumber}</span>
            </div>

            <div className="relative rounded-[20px] overflow-hidden border border-white/15 bg-black pointer-events-none">
              <ImageWithLoader
                src={OFFICIAL_CROU_TICKET_IMG}
                alt="Ticket officiel CROU Korhogo"
                className="w-full max-h-[70vh] object-contain"
                imgClassName="object-contain"
                spiralLabel="Chargement du ticket..."
              />
            </div>

            <p className="mt-3 text-[13px] text-zinc-300">
              Touchez l'écran pour fermer
            </p>
          </div>
        </div>
      )}

      {/* Authentic Physical Ivory Security-Paper Ticket */}
      <div
        className={`relative bg-[#fcfaf3] text-[#18181b] rounded-[22px] overflow-hidden transition-colors ${
          isUsed
            ? 'ring-2 ring-red-700/75 shadow-[0_24px_50px_rgba(0,0,0,0.45)]'
            : 'border border-[#e4decb] shadow-[0_24px_50px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.9)]'
        }`}
      >
        {/* Top Guilloche Security Strip */}
        <div
          aria-hidden="true"
          className={`h-2.5 w-full ${
            isUsed
              ? 'bg-red-700'
              : ticket.mealType === 'diner'
              ? 'bg-zinc-900'
              : 'bg-[#c2410c]'
          }`}
          style={{
            backgroundImage:
              'repeating-linear-gradient(45deg, rgba(255,255,255,0.16) 0px, rgba(255,255,255,0.16) 3px, transparent 3px, transparent 8px)',
          }}
        />

        {/* Printed Official Voucher Masthead */}
        <div className="px-5 pt-4 pb-3.5 border-b border-[#e5dec9]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-[10px] font-bold tracking-[0.14em] uppercase text-[#78716c] block">
                CROU KORHOGO · RESTAURANT UPGC
              </span>
              <h3 className="text-[18px] font-black tracking-tight text-[#18181b] leading-tight mt-0.5 flex items-center gap-1.5">
                {isUsed ? (
                  <>
                    <XCircle className="w-5 h-5 text-red-700 flex-shrink-0" />
                    <span className="text-red-800">SOUCHE CONSOMMÉE</span>
                  </>
                ) : (
                  <span>BON DE REPAS OFFICIEL</span>
                )}
              </h3>
              <p className="text-[12px] font-semibold text-[#57534e] mt-0.5 tabular-nums">
                {ticket.mealType === 'dejeuner' ? 'Service Midi · 11h30–14h30' : 'Service Soir · 18h30–21h00'} · {ticket.date}
              </p>
            </div>

            {/* Official Rubber Ink Stamp */}
            <div
              className={`flex-shrink-0 px-2.5 py-1.5 rounded-[6px] border-2 text-center -rotate-3 ${
                isUsed
                  ? 'border-red-700/80 text-red-700 bg-red-50/70'
                  : 'border-[#c2410c]/85 text-[#c2410c] bg-[#ea580c]/[0.04]'
              }`}
            >
              <span className="block text-[9px] font-black tracking-[0.16em] uppercase leading-none">
                {isUsed ? 'ANNULÉ' : 'SUBVENTIONNÉ'}
              </span>
              <span className="block text-[15px] font-black tabular-nums leading-tight mt-0.5">
                {ticket.price || 200} F
              </span>
            </div>
          </div>

          {/* Paper Mode Switcher: QR Optique vs Volet Papier */}
          <div className="mt-3.5 grid grid-cols-2 gap-1 p-1 bg-[#efeadd] rounded-[12px] border border-[#e2dac3]">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setViewMode('qrcode');
              }}
              className={`ios-btn-spring min-h-[38px] px-3 rounded-[9px] text-[13px] font-bold flex items-center justify-center gap-1.5 ${
                viewMode === 'qrcode'
                  ? 'bg-[#fcfaf3] text-[#18181b] shadow-xs border border-[#ded5bc]'
                  : 'text-[#57534e]'
              }`}
            >
              <QrCode className="w-4 h-4 text-[#c2410c]" />
              <span>QR Optique</span>
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setViewMode('photo');
              }}
              className={`ios-btn-spring min-h-[38px] px-3 rounded-[9px] text-[13px] font-bold flex items-center justify-center gap-1.5 ${
                viewMode === 'photo'
                  ? 'bg-[#fcfaf3] text-[#18181b] shadow-xs border border-[#ded5bc]'
                  : 'text-[#57534e]'
              }`}
            >
              <Eye className="w-4 h-4 text-[#c2410c]" />
              <span>Volet papier</span>
            </button>
          </div>
        </div>

        {/* View 1: Optical Scan Window on Crisp White Insert */}
        {viewMode === 'qrcode' && (
          <div className="px-6 py-5 text-center space-y-3 bg-[#fcfaf3]">
            {isScreenShielded && !isUsed ? (
              <div className="mx-auto max-w-[270px] rounded-[18px] bg-[#141416] text-white p-6 border border-black/20 shadow-lg space-y-3.5">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-[#ea580c]/20 border border-[#ea580c]/40 flex items-center justify-center text-[#fb923c]">
                  <EyeOff className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <div className="text-[15px] font-extrabold">QR code masqué</div>
                  <p className="text-[12px] text-zinc-400 leading-snug">
                    Appuyez ci-dessous pour afficher votre ticket au tourniquet.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleUnlockShield}
                  className="ios-btn-spring w-full min-h-[44px] px-4 rounded-[14px] bg-[#ea580c] text-white text-[13px] font-bold flex items-center justify-center gap-2 shadow-md"
                >
                  <span>Afficher le QR code</span>
                </button>
              </div>
            ) : (
              <>
                <div
                  className="relative inline-block bg-white p-4 rounded-[14px] border border-[#dcd4be] shadow-[inset_0_1px_3px_rgba(0,0,0,0.06)]"
                  onContextMenu={(e) => e.preventDefault()}
                  style={{ WebkitTouchCallout: 'none', touchAction: 'none', backgroundColor: '#ffffff' }}
                >
                  {/* Corner Optical Reticle Marks */}
                  <span aria-hidden="true" className="absolute top-1.5 left-1.5 w-3 h-3 border-t-2 border-l-2 border-[#18181b]/40 rounded-tl-[3px]" />
                  <span aria-hidden="true" className="absolute top-1.5 right-1.5 w-3 h-3 border-t-2 border-r-2 border-[#18181b]/40 rounded-tr-[3px]" />
                  <span aria-hidden="true" className="absolute bottom-1.5 left-1.5 w-3 h-3 border-b-2 border-l-2 border-[#18181b]/40 rounded-bl-[3px]" />
                  <span aria-hidden="true" className="absolute bottom-1.5 right-1.5 w-3 h-3 border-b-2 border-r-2 border-[#18181b]/40 rounded-br-[3px]" />

                  {qrVector ? (
                    <svg
                      viewBox={`0 0 ${qrVector.viewBoxSize} ${qrVector.viewBoxSize}`}
                      width={204}
                      height={204}
                      shapeRendering="crispEdges"
                      role="img"
                      aria-label="QR Code du ticket repas"
                      style={{
                        width: '204px',
                        height: '204px',
                        maxWidth: '100%',
                        display: 'block',
                        backgroundColor: '#ffffff',
                      }}
                      className={`w-[204px] h-[204px] mx-auto pointer-events-none select-none transition-opacity ${
                        isUsed ? 'opacity-20 grayscale' : 'opacity-100'
                      }`}
                    >
                      <rect
                        x={0}
                        y={0}
                        width={qrVector.viewBoxSize}
                        height={qrVector.viewBoxSize}
                        fill="#ffffff"
                      />
                      <path d={qrVector.pathD} fill="#000000" />
                    </svg>
                  ) : (
                    <div className="w-[204px] h-[204px] mx-auto bg-slate-100 flex items-center justify-center rounded-[8px]">
                      <QrCode className="w-10 h-10 text-slate-400 opacity-50" />
                    </div>
                  )}

                  {isUsed && (
                    <div className="absolute inset-0 bg-white/80 rounded-[14px] flex flex-col items-center justify-center p-4 text-center">
                      <div className="border-4 border-red-700 text-red-700 px-4 py-1.5 rounded-[8px] font-black text-[15px] uppercase tracking-[0.16em] -rotate-12 bg-white/95 shadow-md">
                        UTILISÉ
                      </div>
                      <p className="text-red-800 text-[12px] font-bold mt-2.5">
                        Scanné à {ticket.usedTime || 'ce service'}
                      </p>
                    </div>
                  )}
                </div>

                <p className="text-[12.5px] text-[#57534e] max-w-xs mx-auto leading-snug font-medium">
                  Présentez cette fenêtre optique au lecteur du tourniquet.
                </p>

                {!isUsed && liveQrData && (
                  <div className="max-w-[204px] mx-auto space-y-1.5 pt-0.5">
                    <div className="flex items-center justify-center gap-1.5 text-[11px] font-bold text-[#57534e]">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#c2410c]" />
                      <span>Signature cryptographique active</span>
                    </div>
                    <div className="h-1 w-full rounded-full bg-black/[0.08] overflow-hidden">
                      <motion.div
                        key={liveQrData}
                        initial={{ scaleX: 1 }}
                        animate={{ scaleX: 0 }}
                        transition={{ duration: LIVE_QR_REFRESH_MS / 1000, ease: 'linear' }}
                        style={{ transformOrigin: '0% 50%' }}
                        className="h-full w-full bg-[#c2410c] rounded-full"
                      />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* View 2: Authentic Physical Ticket Scan */}
        {viewMode === 'photo' && (
          <div className="p-4 space-y-3 bg-[#1c1917] text-white">
            <div className="relative rounded-[14px] overflow-hidden border border-white/15 bg-black">
              <div className="pointer-events-none">
                <ImageWithLoader
                  src={OFFICIAL_CROU_TICKET_IMG}
                  alt="Vrai Ticket CROU Korhogo"
                  className="w-full aspect-[16/10]"
                  imgClassName="object-cover"
                  spiralLabel="Chargement..."
                />
              </div>

              <button
                type="button"
                onClick={() => setIsZoomed(true)}
                aria-label="Agrandir le ticket"
                className="absolute top-2.5 right-2.5 px-3 py-1.5 bg-black/75 text-white rounded-[10px] text-[12px] font-bold flex items-center gap-1"
              >
                <Maximize2 className="w-3.5 h-3.5 text-[#ea580c]" />
                <span>Agrandir</span>
              </button>

              {isUsed && (
                <div className="absolute inset-0 bg-red-950/85 flex flex-col items-center justify-center p-4 text-center">
                  <div className="border-4 border-white text-white px-5 py-2 rounded-[10px] font-black text-[14px] uppercase -rotate-6">
                    TICKET DÉJÀ UTILISÉ
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Perforated Tear Line with Circular Side Notches */}
        <div className="relative h-6 bg-[#fcfaf3] flex items-center px-5 ticket-notch-left ticket-notch-right">
          <div className="w-full border-t-2 border-dashed border-[#c7bfa8]" />
        </div>

        {/* Printed Stub Metadata & Actions */}
        <div className="px-5 pt-2 pb-5 space-y-3.5 bg-[#f7f3e6]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              {ticket.transferredFrom && (
                <div className="mb-1.5 inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#c2410c]">
                  <UserAvatar
                    src={ticket.transferredFromPhoto}
                    name={ticket.transferredFrom}
                    size="xs"
                  />
                  <span>Offert par {ticket.transferredFrom} · Transfert étudiant</span>
                </div>
              )}
              <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#78716c] block">
                MENU SÉLECTIONNÉ
              </span>
              <h4 className="font-extrabold text-[#18181b] text-[17px] leading-snug">
                {ticket.dishName || 'Ticket Repas CROU Korhogo'}
              </h4>
              <p className="text-[13px] text-[#57534e] flex items-center gap-1.5 mt-0.5">
                <MapPin className="w-3.5 h-3.5 text-[#c2410c] flex-shrink-0" />
                <span className="truncate">{ticket.canteenName || 'Restaurant Universitaire UPGC'}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 bg-[#fcfaf3] border border-[#ded6bf] rounded-[12px] text-[13px]">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#78716c] block">
                N° DE SOUCHE
              </span>
              <span data-selectable="true" className="font-mono font-extrabold text-[#18181b] select-text">
                {ticket.ticketNumber}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopyTicketNumber}
              aria-label="Copier le numéro de série"
              className="p-2 rounded-lg hover:bg-black/5 text-[#57534e]"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {isUsed ? (
              <div className="flex-1 min-h-[46px] px-4 bg-red-700 text-white text-[13px] font-extrabold rounded-[14px] flex items-center justify-center gap-2">
                <AlertOctagon className="w-4 h-4 flex-shrink-0" />
                <span>Consommé à {ticket.usedTime || 'ce service'}</span>
              </div>
            ) : (
              <div className="flex-1 min-h-[46px] px-3 bg-emerald-50 border border-emerald-300/80 text-emerald-900 text-[12.5px] font-bold rounded-[14px] flex items-center justify-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-700 flex-shrink-0" />
                <span>Valide au tourniquet</span>
              </div>
            )}

            {!isUsed && onTransferTicket && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onTransferTicket(ticket);
                }}
                className="ios-btn-spring min-h-[46px] px-4 bg-[#ea580c] text-white text-[14px] font-bold rounded-[14px] flex items-center gap-1.5 shadow-sm"
              >
                <Send className="w-4 h-4" />
                <span>Offrir</span>
              </button>
            )}

            {!isUsed && onOpenWallet && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onOpenWallet(ticket);
                }}
                aria-label="Ajouter au Portefeuille"
                className="ios-btn-spring min-h-[46px] px-3.5 bg-[#18181b] text-white text-[13.5px] font-bold rounded-[14px] flex items-center gap-1.5 shadow-sm"
              >
                <Wallet className="w-4 h-4 text-[#fb923c]" />
                <span>Carte</span>
              </button>
            )}

            <button
              type="button"
              onClick={async () => {
                triggerHaptic('light');
                const res = await shareNativeContent({
                  title: `Ticket Repas CROU - ${ticket.ticketNumber}`,
                  text: `Ticket repas ${ticket.dishName} (${ticket.mealType === 'dejeuner' ? 'Midi' : 'Soir'}) - N° ${ticket.ticketNumber}`,
                  url: buildTicketDeepLink(ticket.ticketNumber),
                });
                if (res.outcome === 'copied') {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }
              }}
              aria-label="Partager le ticket"
              className="ios-btn-spring w-11 h-11 bg-[#fcfaf3] border border-[#ded6bf] text-[#18181b] rounded-[14px] flex items-center justify-center"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
