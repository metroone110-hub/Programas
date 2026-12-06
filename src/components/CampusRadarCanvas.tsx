import React, { useEffect, useRef } from 'react';
import { Canteen } from '../types';
import { RadarMarker } from '../services/queueRadar';
import { UserGpsCoords } from '../hooks/useQueueLocation';

interface Props {
  canteen: Canteen;
  crowdLevel: 'faible' | 'moyen' | 'eleve';
  activeCount: number;
  markers: RadarMarker[];
  userCoords: UserGpsCoords | null;
  sharingActive: boolean;
  insideCircle: boolean;
  distanceMeters: number | null;
  mapMode?: 'plan' | 'satellite';
}

export const CampusRadarCanvas: React.FC<Props> = ({
  canteen,
  crowdLevel,
  activeCount,
  markers,
  userCoords,
  sharingActive,
  insideCircle,
  distanceMeters,
  mapMode = 'plan',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let animId = 0;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let pulseT = 0;

    const render = () => {
      pulseT = (pulseT + 0.008) % 1;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const isSatellite = mapMode === 'satellite';
      const isDark = document.documentElement.classList.contains('dark');

      // 1. Campus ground
      ctx.fillStyle = isSatellite
        ? '#19281e'
        : isDark
        ? '#131720'
        : '#ebe8e1';
      ctx.fillRect(0, 0, w, h);

      // Center of Resto U 1 CROU-K
      const cx = w * 0.5;
      const cy = h * 0.48;
      const r65 = Math.min(w, h) * 0.32; // represents 65 meters

      // 2. Lawns / Espaces verts
      ctx.fillStyle = isSatellite
        ? '#243828'
        : isDark
        ? '#192325'
        : '#dce6d8';

      // NW Lawn behind Amphi
      ctx.beginPath();
      ctx.roundRect(w * 0.05, h * 0.08, w * 0.35, h * 0.22, 12);
      ctx.fill();

      // NE Lawn near Library
      ctx.beginPath();
      ctx.roundRect(w * 0.60, h * 0.08, w * 0.35, h * 0.22, 12);
      ctx.fill();

      // South Lawn
      ctx.beginPath();
      ctx.roundRect(w * 0.12, h * 0.72, w * 0.76, h * 0.20, 12);
      ctx.fill();

      // 3. Roads (Avenue Peleforo Gon Coulibaly & Allée Centrale)
      const roadColor = isSatellite
        ? 'rgba(255, 255, 255, 0.22)'
        : isDark
        ? '#252d3d'
        : 'rgba(255, 255, 255, 0.95)';

      // Avenue Peleforo Gon Coulibaly
      ctx.lineWidth = 14;
      ctx.strokeStyle = roadColor;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, h * 0.38);
      ctx.quadraticCurveTo(w * 0.45, h * 0.35, w, h * 0.32);
      ctx.stroke();

      // Allée Centrale Piétonne
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(w * 0.48, h);
      ctx.lineTo(w * 0.50, 0);
      ctx.stroke();

      // Link to Amphi
      ctx.lineWidth = 5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(w * 0.25, h * 0.26);
      ctx.lineTo(cx, cy);
      ctx.stroke();
      ctx.setLineDash([]);

      // 4. UPGC Campus Buildings & Named Corners
      const bldFill = isSatellite
        ? '#384b3d'
        : isDark
        ? '#283142'
        : '#d5d0c3';
      const bldStroke = isSatellite
        ? 'rgba(255, 255, 255, 0.25)'
        : isDark
        ? '#3b465c'
        : '#b5ada0';
      const labelColor = isDark || isSatellite ? '#f1f5f9' : '#334155';

      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Coin 1: Amphi 500 (Nord-Ouest)
      ctx.fillStyle = bldFill;
      ctx.strokeStyle = bldStroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(w * 0.08, h * 0.12, 80, 44, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = labelColor;
      ctx.fillText('Amphi 500', w * 0.08 + 40, h * 0.12 + 22);

      // Coin 2: Bibliothèque Centrale (Nord-Est)
      ctx.fillStyle = bldFill;
      ctx.beginPath();
      ctx.roundRect(w * 0.68, h * 0.11, 88, 48, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = labelColor;
      ctx.fillText('Bibliothèque', w * 0.68 + 44, h * 0.11 + 24);

      // Coin 3: Cité U / Résidences (Sud-Ouest)
      ctx.fillStyle = bldFill;
      ctx.beginPath();
      ctx.roundRect(w * 0.06, h * 0.76, 56, 30, 6);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(w * 0.06, h * 0.85, 56, 30, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = labelColor;
      ctx.fillText('Cité U', w * 0.06 + 28, h * 0.76 + 15);

      // Coin 4: Administration CROU-K (Sud / Sud-Est)
      ctx.fillStyle = bldFill;
      ctx.beginPath();
      ctx.roundRect(w * 0.64, h * 0.78, 92, 40, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = labelColor;
      ctx.fillText('Admin CROU-K', w * 0.64 + 46, h * 0.78 + 20);

      // Bâtiment Central : Resto U
      ctx.fillStyle = bldFill;
      ctx.strokeStyle = '#ea580c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(cx - 46, cy - 25, 92, 50, 10);
      ctx.fill();
      ctx.stroke();

      // 5. Geofence 65m
      const crowdColorHex =
        crowdLevel === 'eleve'
          ? '#ef4444'
          : crowdLevel === 'moyen'
          ? '#f59e0b'
          : '#10b981';

      // Pulse ring
      const pulseR = r65 * (0.35 + 0.65 * pulseT);
      ctx.lineWidth = 2;
      ctx.strokeStyle = crowdColorHex;
      ctx.globalAlpha = (1 - pulseT) * 0.45;
      ctx.beginPath();
      ctx.arc(cx, cy, pulseR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1.0;

      // Geofence Circle
      ctx.fillStyle = crowdColorHex;
      ctx.globalAlpha = 0.14;
      ctx.beginPath();
      ctx.arc(cx, cy, r65, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.88;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.globalAlpha = 1.0;

      // Geofence label
      ctx.font = '700 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = crowdColorHex;
      ctx.fillText('Périmètre 65 m', cx, cy + r65 - 14);

      // 6. Queue student pins
      const count = markers.length > 0 ? markers.length : Math.min(12, activeCount);
      for (let i = 0; i < count; i++) {
        const angle = i * 2.39996 + pulseT * 0.2;
        const distFrac = 0.22 + ((i * 37) % 65) / 100;
        const sx = cx + Math.cos(angle) * r65 * distFrac;
        const sy = cy + Math.sin(angle) * r65 * distFrac;

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(sx, sy, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ea580c';
        ctx.beginPath();
        ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Resto U center badge
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx, cy, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ea580c';
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 11px sans-serif';
      ctx.fillText('U', cx, cy + 0.5);

      // 7. Student User Position (ACCURATE: Inside vs Outside 65m)
      if (sharingActive && userCoords) {
        let ux = cx;
        let uy = cy;
        const dLat = userCoords.lat - canteen.lat;
        const dLng = userCoords.lng - canteen.lng;
        const angle = Math.atan2(dLat, dLng);

        if (insideCircle) {
          // Inside 65m
          const dist = typeof distanceMeters === 'number' ? distanceMeters : 25;
          const frac = Math.min(0.85, Math.max(0.15, dist / 65));
          ux = cx + Math.cos(angle) * r65 * frac;
          uy = cy - Math.sin(angle) * r65 * frac;

          // Glow halo
          ctx.fillStyle = 'rgba(16, 185, 129, 0.35)';
          ctx.beginPath();
          ctx.arc(ux, uy, 12, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(ux, uy, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#10b981';
          ctx.beginPath();
          ctx.arc(ux, uy, 5.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Outside 65m
          const outRadius = r65 * 1.35;
          ux = cx + Math.cos(angle) * outRadius;
          uy = cy - Math.sin(angle) * outRadius;

          // Trajectory dashed guide line to Resto U
          ctx.lineWidth = 1.8;
          ctx.strokeStyle = 'rgba(14, 165, 233, 0.65)';
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(ux, uy);
          ctx.lineTo(cx + Math.cos(angle) * r65, cy - Math.sin(angle) * r65);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = 'rgba(14, 165, 233, 0.35)';
          ctx.beginPath();
          ctx.arc(ux, uy, 12, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(ux, uy, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0ea5e9';
          ctx.beginPath();
          ctx.arc(ux, uy, 5.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 8. Scale & North compass
      ctx.font = '700 9px sans-serif';
      ctx.fillStyle = isDark || isSatellite ? '#cbd5e1' : '#475569';
      ctx.textAlign = 'left';
      ctx.fillText('0 ── 50 m', 16, h - 14);

      // North needle
      const compX = w - 24;
      const compY = 24;
      ctx.fillStyle = isDark || isSatellite ? 'rgba(26,26,29,0.85)' : 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.arc(compX, compY, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ef4444';
      ctx.font = '900 8px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('N', compX, compY + 2);

      ctx.restore();
      animId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animId);
    };
  }, [
    canteen,
    crowdLevel,
    activeCount,
    markers,
    userCoords,
    sharingActive,
    insideCircle,
    distanceMeters,
    mapMode,
  ]);

  return (
    <canvas
      ref={canvasRef}
      className="w-full h-full block"
      style={{ touchAction: 'none' }}
    />
  );
};
