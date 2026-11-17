import React, { useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { Canteen } from '../types';
import { LiveWeatherData, WeatherConditionKind } from '../services/weatherService';

interface Props {
  canteen: Canteen;
  weather: LiveWeatherData | null;
  isRefreshing?: boolean;
  onRefresh?: () => void;
}

interface CloudPuff {
  ox: number; // normalized [-0.5, 0.5]
  oy: number; // normalized [-0.4, 0.4]
  r: number;  // normalized radius relative to sprite width
  shade: number; // 0 = shadowed bottom, 1 = sunlit crown
}

interface CloudInstance {
  x: number;
  y: number;
  width: number;
  height: number;
  speed: number;
  layer: 0 | 1 | 2;
  spriteIdx: number;
  alpha: number;
  bobPhase: number;
  bobAmp: number;
}

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

interface StarDot {
  xFrac: number;
  yFrac: number;
  size: number;
  phase: number;
  speed: number;
}

interface SkyPalette {
  skyTop: string;
  skyMid: string;
  skyHorizon: string;
  sunColor: string;
  sunGlow: string;
  cloudLight: [number, number, number];
  cloudMid: [number, number, number];
  cloudShadow: [number, number, number];
  hazeRgba: string;
}

function getSkyPalette(condition: WeatherConditionKind, isDay: boolean): SkyPalette {
  if (!isDay) {
    switch (condition) {
      case 'storm':
        return {
          skyTop: '#070b18',
          skyMid: '#131b31',
          skyHorizon: '#232f48',
          sunColor: '#cbd5e1',
          sunGlow: 'rgba(148, 163, 184, 0.14)',
          cloudLight: [108, 120, 146],
          cloudMid: [66, 77, 102],
          cloudShadow: [28, 35, 52],
          hazeRgba: 'rgba(20, 28, 46, 0.25)'
        };
      case 'rain':
        return {
          skyTop: '#0b1224',
          skyMid: '#1a2742',
          skyHorizon: '#2e3f5c',
          sunColor: '#cbd5e1',
          sunGlow: 'rgba(148, 163, 184, 0.16)',
          cloudLight: [122, 136, 162],
          cloudMid: [78, 91, 118],
          cloudShadow: [38, 47, 68],
          hazeRgba: 'rgba(30, 42, 66, 0.22)'
        };
      case 'fog':
        return {
          skyTop: '#131d2f',
          skyMid: '#24344d',
          skyHorizon: '#425570',
          sunColor: '#e2e8f0',
          sunGlow: 'rgba(226, 232, 240, 0.2)',
          cloudLight: [176, 190, 208],
          cloudMid: [124, 140, 162],
          cloudShadow: [72, 86, 108],
          hazeRgba: 'rgba(148, 163, 184, 0.24)'
        };
      case 'cloudy':
        return {
          skyTop: '#0e172a',
          skyMid: '#1d2d4b',
          skyHorizon: '#354b6e',
          sunColor: '#e2e8f0',
          sunGlow: 'rgba(203, 213, 225, 0.22)',
          cloudLight: [152, 168, 194],
          cloudMid: [96, 112, 140],
          cloudShadow: [48, 60, 84],
          hazeRgba: 'rgba(35, 52, 80, 0.16)'
        };
      default:
        return {
          skyTop: '#09142b',
          skyMid: '#142952',
          skyHorizon: '#2a4a7f',
          sunColor: '#f8fafc',
          sunGlow: 'rgba(226, 238, 255, 0.34)',
          cloudLight: [204, 218, 238],
          cloudMid: [132, 152, 186],
          cloudShadow: [64, 82, 118],
          hazeRgba: 'rgba(42, 74, 127, 0.12)'
        };
    }
  }

  switch (condition) {
    case 'storm':
      return {
        skyTop: '#1e293b',
        skyMid: '#334155',
        skyHorizon: '#475569',
        sunColor: '#cbd5e1',
        sunGlow: 'rgba(203, 213, 225, 0.12)',
        cloudLight: [156, 168, 186],
        cloudMid: [100, 112, 132],
        cloudShadow: [52, 62, 78],
        hazeRgba: 'rgba(51, 65, 85, 0.22)'
      };
    case 'rain':
      return {
        skyTop: '#2b4562',
        skyMid: '#446384',
        skyHorizon: '#6b88a6',
        sunColor: '#e2e8f0',
        sunGlow: 'rgba(226, 232, 240, 0.18)',
        cloudLight: [194, 206, 220],
        cloudMid: [132, 146, 166],
        cloudShadow: [78, 92, 114],
        hazeRgba: 'rgba(71, 95, 122, 0.18)'
      };
    case 'fog':
      return {
        skyTop: '#567593',
        skyMid: '#7c99b4',
        skyHorizon: '#aebfd1',
        sunColor: '#fef9c3',
        sunGlow: 'rgba(254, 249, 195, 0.28)',
        cloudLight: [242, 246, 250],
        cloudMid: [210, 220, 230],
        cloudShadow: [164, 178, 194],
        hazeRgba: 'rgba(216, 226, 236, 0.28)'
      };
    case 'cloudy':
      return {
        skyTop: '#326395',
        skyMid: '#5688ba',
        skyHorizon: '#8db4d8',
        sunColor: '#fffbeb',
        sunGlow: 'rgba(255, 244, 214, 0.3)',
        cloudLight: [248, 250, 252],
        cloudMid: [212, 222, 236],
        cloudShadow: [148, 166, 190],
        hazeRgba: 'rgba(141, 180, 216, 0.15)'
      };
    case 'partly_cloudy':
      return {
        skyTop: '#1668c4',
        skyMid: '#378ee0',
        skyHorizon: '#85bef0',
        sunColor: '#fff7d6',
        sunGlow: 'rgba(255, 226, 150, 0.45)',
        cloudLight: [255, 255, 255],
        cloudMid: [232, 241, 252],
        cloudShadow: [176, 198, 224],
        hazeRgba: 'rgba(133, 190, 240, 0.1)'
      };
    case 'clear':
    default:
      return {
        skyTop: '#0f5ec2',
        skyMid: '#2684de',
        skyHorizon: '#7ec0f5',
        sunColor: '#fff6cc',
        sunGlow: 'rgba(255, 218, 128, 0.56)',
        cloudLight: [255, 255, 255],
        cloudMid: [240, 247, 255],
        cloudShadow: [194, 214, 238],
        hazeRgba: 'rgba(126, 192, 245, 0.08)'
      };
  }
}

// 5 silhouettes organiques de cumulus / stratocumulus avec volume 3D
const CLOUD_TEMPLATES: CloudPuff[][] = [
  [
    { ox: -0.30, oy: 0.10, r: 0.15, shade: 0.28 },
    { ox: -0.18, oy: 0.02, r: 0.19, shade: 0.58 },
    { ox: -0.04, oy: -0.09, r: 0.23, shade: 0.92 },
    { ox: 0.11, oy: -0.04, r: 0.20, shade: 0.85 },
    { ox: 0.24, oy: 0.06, r: 0.16, shade: 0.54 },
    { ox: 0.34, oy: 0.12, r: 0.12, shade: 0.30 },
    { ox: -0.11, oy: 0.12, r: 0.17, shade: 0.18 },
    { ox: 0.05, oy: 0.13, r: 0.18, shade: 0.15 },
    { ox: 0.20, oy: 0.14, r: 0.15, shade: 0.18 },
    { ox: -0.02, oy: -0.15, r: 0.15, shade: 1.0 },
    { ox: 0.08, oy: -0.12, r: 0.13, shade: 0.96 }
  ],
  [
    { ox: -0.34, oy: 0.11, r: 0.14, shade: 0.26 },
    { ox: -0.22, oy: 0.05, r: 0.18, shade: 0.52 },
    { ox: -0.08, oy: -0.05, r: 0.21, shade: 0.86 },
    { ox: 0.08, oy: -0.11, r: 0.22, shade: 0.96 },
    { ox: 0.22, oy: -0.01, r: 0.18, shade: 0.72 },
    { ox: 0.33, oy: 0.10, r: 0.14, shade: 0.34 },
    { ox: -0.15, oy: 0.14, r: 0.16, shade: 0.15 },
    { ox: 0.02, oy: 0.14, r: 0.18, shade: 0.12 },
    { ox: 0.18, oy: 0.13, r: 0.16, shade: 0.20 },
    { ox: 0.10, oy: -0.17, r: 0.14, shade: 1.0 }
  ],
  [
    { ox: -0.28, oy: 0.08, r: 0.16, shade: 0.38 },
    { ox: -0.12, oy: -0.03, r: 0.21, shade: 0.84 },
    { ox: 0.04, oy: -0.06, r: 0.20, shade: 0.90 },
    { ox: 0.20, oy: 0.03, r: 0.17, shade: 0.62 },
    { ox: 0.31, oy: 0.11, r: 0.12, shade: 0.32 },
    { ox: -0.18, oy: 0.12, r: 0.16, shade: 0.18 },
    { ox: -0.02, oy: 0.12, r: 0.17, shade: 0.14 },
    { ox: 0.14, oy: 0.12, r: 0.16, shade: 0.18 },
    { ox: -0.08, oy: -0.11, r: 0.14, shade: 1.0 }
  ],
  [
    { ox: -0.36, oy: 0.09, r: 0.13, shade: 0.30 },
    { ox: -0.23, oy: 0.01, r: 0.17, shade: 0.64 },
    { ox: -0.09, oy: -0.08, r: 0.20, shade: 0.92 },
    { ox: 0.07, oy: -0.04, r: 0.19, shade: 0.82 },
    { ox: 0.21, oy: 0.03, r: 0.17, shade: 0.56 },
    { ox: 0.34, oy: 0.09, r: 0.13, shade: 0.30 },
    { ox: -0.16, oy: 0.12, r: 0.16, shade: 0.16 },
    { ox: 0.00, oy: 0.13, r: 0.17, shade: 0.14 },
    { ox: 0.16, oy: 0.12, r: 0.16, shade: 0.18 },
    { ox: -0.07, oy: -0.14, r: 0.13, shade: 1.0 }
  ],
  [
    { ox: -0.25, oy: 0.06, r: 0.15, shade: 0.44 },
    { ox: -0.09, oy: -0.05, r: 0.19, shade: 0.88 },
    { ox: 0.08, oy: -0.04, r: 0.19, shade: 0.84 },
    { ox: 0.23, oy: 0.06, r: 0.15, shade: 0.48 },
    { ox: -0.12, oy: 0.11, r: 0.15, shade: 0.18 },
    { ox: 0.04, oy: 0.12, r: 0.16, shade: 0.16 },
    { ox: 0.18, oy: 0.11, r: 0.14, shade: 0.20 },
    { ox: 0.00, oy: -0.11, r: 0.14, shade: 1.0 }
  ]
];

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function mixRgb(c1: [number, number, number], c2: [number, number, number], t: number): string {
  return `${lerpChannel(c1[0], c2[0], t)}, ${lerpChannel(c1[1], c2[1], t)}, ${lerpChannel(c1[2], c2[2], t)}`;
}

function buildCloudSprites(palette: SkyPalette): HTMLCanvasElement[] {
  const spriteW = 360;
  const spriteH = 190;

  return CLOUD_TEMPLATES.map((puffs) => {
    const off = document.createElement('canvas');
    off.width = spriteW;
    off.height = spriteH;
    const octx = off.getContext('2d');
    if (!octx) return off;

    // Paint shadow puffs first, then upper sunlit puffs for genuine 3D volumetric depth
    const ordered = [...puffs].sort((a, b) => a.shade - b.shade);

    for (const puff of ordered) {
      const cx = spriteW * (0.5 + puff.ox);
      const cy = spriteH * (0.54 + puff.oy);
      const radius = spriteW * puff.r;

      const baseRgb =
        puff.shade < 0.45
          ? mixRgb(palette.cloudShadow, palette.cloudMid, puff.shade / 0.45)
          : mixRgb(palette.cloudMid, palette.cloudLight, (puff.shade - 0.45) / 0.55);

      const coreAlpha = 0.72 + puff.shade * 0.24;
      const grad = octx.createRadialGradient(
        cx - radius * 0.14,
        cy - radius * 0.24,
        radius * 0.08,
        cx,
        cy,
        radius
      );
      grad.addColorStop(0, `rgba(${baseRgb}, ${coreAlpha.toFixed(2)})`);
      grad.addColorStop(0.56, `rgba(${baseRgb}, ${(coreAlpha * 0.72).toFixed(2)})`);
      grad.addColorStop(0.84, `rgba(${baseRgb}, ${(coreAlpha * 0.24).toFixed(2)})`);
      grad.addColorStop(1, `rgba(${baseRgb}, 0)`);

      octx.fillStyle = grad;
      octx.beginPath();
      octx.arc(cx, cy, radius, 0, Math.PI * 2);
      octx.fill();
    }

    return off;
  });
}

function createSeededRandom(seedInit: number): () => number {
  let s = seedInit % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export const LiveWeatherSky: React.FC<Props> = ({
  canteen,
  weather,
  isRefreshing = false,
  onRefresh
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const hourNow = new Date().getHours();
  const fallbackDay = hourNow >= 6 && hourNow < 19;
  const effectiveCondition: WeatherConditionKind = weather?.condition ?? 'partly_cloudy';
  const effectiveIsDay = weather ? weather.isDay : fallbackDay;
  const effectiveCloudCover = weather?.cloudCoverPercent ?? 34;
  const effectiveWindKmh = weather?.windSpeedKmh ?? 10;
  const effectivePrecip = weather?.precipitationMm ?? 0;

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = getSkyPalette(effectiveCondition, effectiveIsDay);
    const sprites = buildCloudSprites(palette);
    const rand = createSeededRandom(Math.round((canteen.lat || 9.4) * 1000) + Math.round(effectiveCloudCover * 17));

    let width = Math.max(320, container.clientWidth);
    let height = Math.max(176, container.clientHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resizeCanvas = () => {
      if (!container || !canvas) return;
      width = Math.max(320, container.clientWidth);
      height = Math.max(176, container.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resizeCanvas();

    // Cloud count scales cleanly with viewport width & actual cloud cover API value
    const coverFactor =
      effectiveCondition === 'storm' || effectiveCondition === 'rain'
        ? Math.max(0.75, effectiveCloudCover / 100)
        : effectiveCondition === 'cloudy'
        ? Math.max(0.65, effectiveCloudCover / 100)
        : effectiveCondition === 'clear'
        ? Math.max(0.18, effectiveCloudCover / 100)
        : Math.max(0.38, effectiveCloudCover / 100);

    const widthScale = Math.max(1, width / 420);
    const totalClouds = Math.max(3, Math.min(18, Math.round((3 + coverFactor * 9) * Math.min(1.6, widthScale))));
    const baseWindSpeed = Math.max(8, Math.min(46, 7 + effectiveWindKmh * 1.15)); // px per sec

    const clouds: CloudInstance[] = Array.from({ length: totalClouds }).map((_, idx) => {
      const layer = (idx % 3) as 0 | 1 | 2; // 0 = far, 1 = mid, 2 = near
      const depthScale = layer === 0 ? 0.68 : layer === 1 ? 0.96 : 1.24;
      const cw = (175 + rand() * 115) * depthScale;
      const ch = cw * (0.48 + rand() * 0.08);
      const laneBand = layer === 0 ? 0.04 : layer === 1 ? 0.14 : 0.24;
      const yPos = height * (laneBand + rand() * 0.34) - ch * 0.22;
      const spacing = (width + cw * 1.6) / totalClouds;
      const xPos = -cw * 0.8 + idx * spacing + (rand() - 0.5) * 70;

      const alphaBase =
        effectiveCondition === 'clear'
          ? 0.52 + layer * 0.11
          : effectiveCondition === 'fog'
          ? 0.62 + layer * 0.1
          : 0.68 + layer * 0.12;

      return {
        x: xPos,
        y: yPos,
        width: cw,
        height: ch,
        speed: baseWindSpeed * (0.48 + layer * 0.36) * (0.85 + rand() * 0.3),
        layer,
        spriteIdx: idx % sprites.length,
        alpha: Math.min(0.95, alphaBase),
        bobPhase: rand() * Math.PI * 2,
        bobAmp: 1.2 + layer * 1.1
      };
    });
    clouds.sort((a, b) => a.layer - b.layer);

    const stars: StarDot[] = !effectiveIsDay
      ? Array.from({ length: 34 }).map(() => ({
          xFrac: rand(),
          yFrac: 0.05 + rand() * 0.62,
          size: 0.8 + rand() * 1.5,
          phase: rand() * Math.PI * 2,
          speed: 0.8 + rand() * 1.8
        }))
      : [];

    const hasRain = effectiveCondition === 'rain' || effectiveCondition === 'storm' || effectivePrecip >= 0.4;
    const rainCount = !hasRain
      ? 0
      : effectiveCondition === 'storm' || effectivePrecip >= 3
      ? Math.round(70 * widthScale)
      : Math.round(38 * widthScale);

    const rainDrops: RainDrop[] = Array.from({ length: rainCount }).map(() => ({
      x: rand() * width,
      y: rand() * height,
      len: 10 + rand() * 14,
      speed: (effectiveCondition === 'storm' ? 420 : 300) + rand() * 140,
      alpha: 0.16 + rand() * 0.24
    }));

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let lightningAlpha = 0;
    let nextLightningAt = 3.5 + rand() * 5;

    const renderFrame = (dt: number) => {
      elapsed += dt;
      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Sky atmospheric gradient
      const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
      skyGrad.addColorStop(0, palette.skyTop);
      skyGrad.addColorStop(0.55, palette.skyMid);
      skyGrad.addColorStop(1, palette.skyHorizon);
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, width, height);

      // 2. Night stars (when clear / partly cloudy at night)
      if (!effectiveIsDay && stars.length > 0 && effectiveCondition !== 'storm' && effectiveCondition !== 'fog') {
        const starVisibility =
          effectiveCondition === 'clear'
            ? 0.9
            : effectiveCondition === 'partly_cloudy'
            ? 0.62
            : 0.25;
        for (const s of stars) {
          const twinkle = 0.45 + 0.55 * Math.sin(elapsed * s.speed + s.phase);
          ctx.fillStyle = `rgba(255, 255, 255, ${(starVisibility * twinkle).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(s.xFrac * width, s.yFrac * height, s.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 3. Sun or Moon luminous halo
      if (effectiveCondition !== 'storm') {
        const orbX = width * 0.78;
        const orbY = height * 0.26;
        const haloR = Math.min(width, height) * (effectiveIsDay ? 0.72 : 0.46);
        const halo = ctx.createRadialGradient(orbX, orbY, 4, orbX, orbY, haloR);
        halo.addColorStop(0, palette.sunGlow);
        halo.addColorStop(0.45, palette.sunGlow.replace(/[\d.]+\)$/, '0.14)'));
        halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, width, height);

        if (effectiveCondition === 'clear' || effectiveCondition === 'partly_cloudy') {
          ctx.fillStyle = palette.sunColor;
          ctx.globalAlpha = effectiveIsDay ? 0.88 : 0.76;
          ctx.beginPath();
          ctx.arc(orbX, orbY, effectiveIsDay ? 15 : 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // 4. Subtle storm sheet lightning inside cloud bank
      if (effectiveCondition === 'storm' && !prefersReducedMotion) {
        if (elapsed >= nextLightningAt) {
          lightningAlpha = 0.48;
          nextLightningAt = elapsed + 4.5 + Math.random() * 6.5;
        }
        if (lightningAlpha > 0.01) {
          const flashX = width * 0.64;
          const flashGrad = ctx.createRadialGradient(flashX, height * 0.28, 10, flashX, height * 0.3, width * 0.55);
          flashGrad.addColorStop(0, `rgba(226, 240, 255, ${lightningAlpha.toFixed(2)})`);
          flashGrad.addColorStop(1, 'rgba(226, 240, 255, 0)');
          ctx.fillStyle = flashGrad;
          ctx.fillRect(0, 0, width, height);
          lightningAlpha *= Math.pow(0.05, dt);
        }
      }

      // 5. Parallax volumetric drifting clouds
      for (const c of clouds) {
        if (dt > 0) {
          c.x += c.speed * dt;
          if (c.x > width + c.width * 0.35) {
            c.x = -c.width * 1.15;
          }
        }
        const bobY = dt > 0 ? Math.sin(elapsed * 0.7 + c.bobPhase) * c.bobAmp : 0;
        const sprite = sprites[c.spriteIdx];
        ctx.globalAlpha = c.alpha;
        ctx.drawImage(sprite, c.x, c.y + bobY, c.width, c.height);
      }
      ctx.globalAlpha = 1;

      // 6. Soft mist / fog layer
      if (effectiveCondition === 'fog' || effectiveCondition === 'rain' || effectiveCondition === 'storm') {
        const hazeGrad = ctx.createLinearGradient(0, height * 0.35, 0, height);
        hazeGrad.addColorStop(0, 'rgba(255,255,255,0)');
        hazeGrad.addColorStop(1, palette.hazeRgba);
        ctx.fillStyle = hazeGrad;
        ctx.fillRect(0, height * 0.35, width, height * 0.65);
      }

      // 7. Diagonal atmospheric rain streaks
      if (rainDrops.length > 0) {
        ctx.lineWidth = 1.1;
        ctx.lineCap = 'round';
        const windDrift = effectiveCondition === 'storm' ? 0.28 : 0.16;
        for (const r of rainDrops) {
          if (dt > 0) {
            r.y += r.speed * dt;
            r.x -= r.speed * windDrift * dt;
            if (r.y > height + 20) {
              r.y = -20;
              r.x = Math.random() * (width + 80);
            }
            if (r.x < -30) {
              r.x = width + 20;
            }
          }
          ctx.strokeStyle = `rgba(226, 240, 255, ${r.alpha.toFixed(2)})`;
          ctx.beginPath();
          ctx.moveTo(r.x, r.y);
          ctx.lineTo(r.x - r.len * windDrift, r.y + r.len);
          ctx.stroke();
        }
      }

      ctx.restore();
    };

    renderFrame(0);
    if (prefersReducedMotion) {
      return;
    }

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      if (!document.hidden) {
        renderFrame(dt);
      }
      rafId = requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (!document.hidden) {
        lastTime = performance.now();
      }
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resizeCanvas) : null;
    ro?.observe(container);
    document.addEventListener('visibilitychange', handleVisibility);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [
    canteen.lat,
    effectiveCondition,
    effectiveIsDay,
    effectiveCloudCover,
    effectiveWindKmh,
    effectivePrecip
  ]);

  const displayTemp = weather ? `${Math.round(weather.temperatureC)}°` : '--°';
  const conditionText = weather
    ? `${weather.labelFr} · ${weather.city}`
    : `${canteen.city || 'Korhogo'} · Météo en direct`;

  return (
    <section
      ref={containerRef}
      aria-label="Météo en direct sur le campus"
      className="relative w-full overflow-hidden select-none min-h-[172px] sm:min-h-[192px]"
    >
      {/* Canvas météo temps réel avec vrais nuages volumétriques en mouvement */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="absolute inset-0 w-full h-full block pointer-events-none"
      />

      {/* Voile léger de lisibilité derrière la typographie */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(10, 18, 34, 0.24) 0%, rgba(10, 18, 34, 0.08) 58%, transparent 100%)'
        }}
      />

      {/* Fondu progressif de l'horizon vers le fond iOS clair ou sombre */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
        style={{
          background: 'linear-gradient(to bottom, transparent 0%, var(--ios-bg) 100%)'
        }}
      />

      {/* Contenu typographique de l'en-tête Accueil */}
      <div className="relative z-10 max-w-5xl w-full mx-auto px-4 pt-5 pb-11 flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0 pt-0.5">
          <h1 className="ios-large-title !text-white drop-shadow-[0_1px_10px_rgba(0,0,0,0.28)]">
            Accueil
          </h1>
          <p className="text-[14px] sm:text-[15px] text-white/90 font-semibold mt-1 truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
            {canteen.name}
          </p>
        </div>

        <div className="flex flex-col items-end text-right flex-shrink-0">
          <div className="flex items-center gap-1">
            <span className="text-[32px] sm:text-[36px] leading-none font-extrabold tracking-tight text-white tabular-nums drop-shadow-[0_2px_10px_rgba(0,0,0,0.28)]">
              {displayTemp}
            </span>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                aria-label="Actualiser la météo"
                title="Actualiser la météo"
                className="w-11 h-11 -mr-2 flex items-center justify-center rounded-full text-white/85 hover:text-white active:scale-95 transition-transform disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-4 h-4 drop-shadow-[0_1px_3px_rgba(0,0,0,0.3)] ${
                    isRefreshing ? 'animate-spin' : ''
                  }`}
                />
              </button>
            )}
          </div>

          <p className="text-[13.5px] font-semibold text-white/95 leading-snug drop-shadow-[0_1px_4px_rgba(0,0,0,0.3)]">
            {conditionText}
          </p>

          {weather && (
            <p className="text-[11.5px] font-medium text-white/80 mt-0.5 tabular-nums drop-shadow-[0_1px_3px_rgba(0,0,0,0.3)]">
              Nuages {weather.cloudCoverPercent}% · Vent {weather.windSpeedKmh} km/h
              {weather.precipitationMm > 0
                ? ` · Pluie ${weather.precipitationMm.toFixed(1)} mm`
                : ''}
            </p>
          )}
        </div>
      </div>
    </section>
  );
};
