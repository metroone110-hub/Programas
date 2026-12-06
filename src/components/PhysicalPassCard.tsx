import React, { useMemo } from 'react';
import { WalletPassRenderData } from '../utils/walletPassCanvas';
import { buildTicketQRCodeVector } from '../utils/qrcode';

interface PhysicalPassCardProps {
  passData: WalletPassRenderData;
  isUsed?: boolean;
}

export const PhysicalPassCard: React.FC<PhysicalPassCardProps> = ({ passData, isUsed = false }) => {
  const qrVector = useMemo(
    () => buildTicketQRCodeVector(passData.qrCodeData || passData.ticketNumber, 2),
    [passData.qrCodeData, passData.ticketNumber]
  );

  const slotLabel =
    passData.mealType === 'diner' ? 'Dîner · 18h30–21h00' : 'Déjeuner · 11h30–14h30';

  return (
    <div
      className="relative w-full rounded-[22px] overflow-hidden text-white select-none"
      style={{
        background:
          'radial-gradient(110% 85% at 12% 0%, rgba(234, 88, 12, 0.24) 0%, rgba(234, 88, 12, 0) 52%), radial-gradient(90% 80% at 95% 100%, rgba(255, 255, 255, 0.06) 0%, rgba(255, 255, 255, 0) 55%), linear-gradient(155deg, #212125 0%, #141417 52%, #0c0c0e 100%)',
        boxShadow:
          '0 22px 46px -12px rgba(0, 0, 0, 0.52), 0 4px 14px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.2), inset 0 -1px 0 rgba(255, 255, 255, 0.06)',
      }}
    >
      {/* Subtle satin diagonal weave */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.04]"
        style={{
          backgroundImage:
            'repeating-linear-gradient(125deg, rgba(255,255,255,0.7) 0px, rgba(255,255,255,0.7) 1px, transparent 1px, transparent 5px)',
        }}
      />

      {/* Top Official Pass Header */}
      <div className="relative z-10 px-5 pt-4 pb-3.5 border-b border-white/[0.09] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/pwa-192x192.png?v=3"
            alt="Programas"
            className="w-8 h-8 rounded-full object-cover ring-1 ring-white/25 shadow-sm flex-shrink-0"
          />
          <div className="min-w-0">
            <span className="text-[12px] font-extrabold tracking-[0.06em] uppercase text-white block leading-tight">
              CROU Korhogo
            </span>
            <span className="text-[11px] font-medium text-white/60 block truncate">
              {passData.canteenName || 'Restaurant Universitaire UPGC'}
            </span>
          </div>
        </div>

        <div className="text-right flex-shrink-0">
          <span className="text-[16px] font-black text-[#fb923c] tabular-nums block leading-tight">
            {passData.priceFcfa || 200} FCFA
          </span>
          <span className="text-[10px] font-semibold text-white/55 block">
            Tarif étudiant
          </span>
        </div>
      </div>

      {/* Middle Body: Meal, Holder & Service Details */}
      <div className="relative z-10 px-5 py-4 space-y-3.5">
        <div>
          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-white/50 block">
            PASS REPAS
          </span>
          <h4 className="text-[17px] font-extrabold text-white leading-snug mt-0.5">
            {passData.dishName || 'Ticket Repas CROU Korhogo'}
          </h4>
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12.5px]">
          <div className="min-w-0">
            <span className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-white/45 block">
              TITULAIRE
            </span>
            <span className="font-bold text-white/95 truncate block mt-0.5">
              {passData.studentName}
            </span>
          </div>

          <div className="min-w-0 text-right">
            <span className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-white/45 block">
              MATRICULE
            </span>
            <span className="font-mono font-bold text-white/95 block mt-0.5 tabular-nums">
              {passData.studentMatricule}
            </span>
          </div>

          <div className="min-w-0">
            <span className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-white/45 block">
              SERVICE
            </span>
            <span className="font-semibold text-white/90 block mt-0.5">
              {slotLabel}
            </span>
          </div>

          <div className="min-w-0 text-right">
            <span className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-white/45 block">
              DATE
            </span>
            <span className="font-mono font-semibold text-white/90 block mt-0.5 tabular-nums">
              {passData.date}
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Recessed Optical QR Panel */}
      <div className="relative z-10 px-5 pb-4 pt-1">
        <div className="rounded-[16px] bg-white px-4 py-3 flex items-center justify-between gap-4 shadow-[inset_0_1px_3px_rgba(0,0,0,0.18)]">
          <div className="min-w-0 space-y-1">
            <span className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-zinc-500 block">
              N° DE TICKET
            </span>
            <span className="font-mono text-[13.5px] font-extrabold text-zinc-900 block tabular-nums break-all">
              {passData.ticketNumber}
            </span>
            <span className="text-[11px] font-medium text-zinc-500 block leading-tight">
              {isUsed ? 'Ticket déjà consommé' : 'À présenter au tourniquet'}
            </span>
          </div>

          <div className="flex-shrink-0 p-1 bg-white rounded-[8px] border border-zinc-200">
            {qrVector && (
              <svg
                viewBox={`0 0 ${qrVector.viewBoxSize} ${qrVector.viewBoxSize}`}
                width={84}
                height={84}
                shapeRendering="crispEdges"
                className={`w-[82px] h-[82px] block ${isUsed ? 'opacity-25 grayscale' : ''}`}
                role="img"
                aria-label="QR Code du pass repas"
              >
                <rect x={0} y={0} width={qrVector.viewBoxSize} height={qrVector.viewBoxSize} fill="#ffffff" />
                <path d={qrVector.pathD} fill="#000000" />
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
