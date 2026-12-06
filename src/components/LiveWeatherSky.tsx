import React, { useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Sun,
  Moon,
  CloudSun,
  Cloud,
  CloudFog,
  CloudRain,
  CloudLightning,
  Droplets
} from 'lucide-react';
import { Canteen } from '../types';
import {
  LiveWeatherData,
  WeatherConditionKind,
  HourlyForecastPoint
} from '../services/weatherService';
import { AnimatePresence, motion } from 'framer-motion';
import { AnimatedTitle } from './AnimatedTitle';
import { spring } from '../motion/kit';

interface Props {
  canteen: Canteen;
  weather: LiveWeatherData | null;
  isRefreshing?: boolean;
  onRefresh?: () => void;
}

interface CloudPuff {
  ox: number;
  oy: number;
  r: number;
  shade: number;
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
          skyTop: '#0b1936',
          skyMid: '#183366',
          skyHorizon: '#315794',
          sunColor: '#f8fafc',
          sunGlow: 'rgba(226, 238, 255, 0.42)',
          cloudLight: [232, 240, 255],
          cloudMid: [158, 178, 214],
          cloudShadow: [74, 96, 138],
          hazeRgba: 'rgba(49, 87, 148, 0.14)'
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

const cloudSpriteCache = new Map<string, HTMLCanvasElement[]>();

function buildCloudSprites(palette: SkyPalette): HTMLCanvasElement[] {
  const cacheKey = `${palette.cloudLight.join(',')}|${palette.cloudMid.join(',')}|${palette.cloudShadow.join(',')}`;
  const cached = cloudSpriteCache.get(cacheKey);
  if (cached) return cached;

  const spriteW = 360;
  const spriteH = 190;

  const sprites = CLOUD_TEMPLATES.map((puffs) => {
    const off = document.createElement('canvas');
    off.width = spriteW;
    off.height = spriteH;
    const octx = off.getContext('2d');
    if (!octx) return off;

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

  cloudSpriteCache.set(cacheKey, sprites);
  return sprites;
}

function createSeededRandom(seedInit: number): () => number {
  let s = seedInit % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const ConditionIcon: React.FC<{
  condition: WeatherConditionKind;
  isDay?: boolean;
  className?: string;
}> = ({ condition, isDay = true, className = 'w-4 h-4' }) => {
  switch (condition) {
    case 'storm':
      return <CloudLightning className={`${className} text-amber-200`} />;
    case 'rain':
      return <CloudRain className={`${className} text-sky-200`} />;
    case 'fog':
      return <CloudFog className={`${className} text-white/85`} />;
    case 'cloudy':
      return <Cloud className={`${className} text-white/90`} />;
    case 'partly_cloudy':
      return isDay ? (
        <CloudSun className={`${className} text-amber-200`} />
      ) : (
        <Cloud className={`${className} text-slate-200`} />
      );
    case 'clear':
    default:
      return isDay ? (
        <Sun className={`${className} text-amber-300`} />
      ) : (
        <Moon className={`${className} text-indigo-100`} />
      );
  }
};

export const LiveWeatherSky: React.FC<Props> = React.memo(({
  canteen,
  weather,
  isRefreshing = false,
  onRefresh
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [forecastExpanded, setForecastExpanded] = useState<boolean>(false);
  const [previewHourIdx, setPreviewHourIdx] = useState<number | null>(null);

  useEffect(() => {
    setPreviewHourIdx(null);
  }, [canteen.id, weather?.fetchedAt]);

  const previewHour: HourlyForecastPoint | null =
    previewHourIdx !== null && weather?.hourly?.[previewHourIdx]
      ? weather.hourly[previewHourIdx]
      : null;

  const hourNow = new Date().getHours();
  const fallbackDay = hourNow >= 6 && hourNow < 19;
  const effectiveCondition: WeatherConditionKind =
    previewHour?.condition ?? weather?.condition ?? 'partly_cloudy';
  const effectiveIsDay = previewHour ? previewHour.isDay : weather ? weather.isDay : fallbackDay;
  const effectiveCloudCover = previewHour?.cloudCoverPercent ?? weather?.cloudCoverPercent ?? 34;
  const effectiveWindKmh = previewHour?.windSpeedKmh ?? weather?.windSpeedKmh ?? 10;
  const effectivePrecip = previewHour?.precipitationMm ?? weather?.precipitationMm ?? 0;

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = getSkyPalette(effectiveCondition, effectiveIsDay);
    const sprites = buildCloudSprites(palette);
    const rand = createSeededRandom(
      Math.round((canteen.lat || 9.4) * 1000) + Math.round(effectiveCloudCover * 17)
    );

    let width = Math.max(320, container.clientWidth);
    let height = Math.max(196, container.clientHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resizeCanvas = () => {
      if (!container || !canvas) return;
      width = Math.max(320, container.clientWidth);
      height = Math.max(196, container.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resizeCanvas();

    const coverFactor =
      effectiveCondition === 'storm' || effectiveCondition === 'rain'
        ? Math.max(0.75, effectiveCloudCover / 100)
        : effectiveCondition === 'cloudy'
        ? Math.max(0.65, effectiveCloudCover / 100)
        : effectiveCondition === 'clear'
        ? Math.max(0.18, effectiveCloudCover / 100)
        : Math.max(0.38, effectiveCloudCover / 100);

    const widthScale = Math.max(1, width / 420);
    const totalClouds = Math.max(
      5,
      Math.min(18, Math.round((4 + coverFactor * 9) * Math.min(1.6, widthScale)))
    );
    const baseWindSpeed = Math.max(10, Math.min(48, 8 + effectiveWindKmh * 1.15));

    const clouds: CloudInstance[] = Array.from({ length: totalClouds }).map((_, idx) => {
      const layer = (idx % 3) as 0 | 1 | 2;
      const depthScale = layer === 0 ? 0.68 : layer === 1 ? 0.96 : 1.24;
      const cw = (175 + rand() * 115) * depthScale;
      const ch = cw * (0.48 + rand() * 0.08);
      const laneBand = layer === 0 ? 0.04 : layer === 1 ? 0.14 : 0.24;
      const yPos = Math.min(height * 0.56, height * (laneBand + rand() * 0.34)) - ch * 0.22;
      const spacing = (width + cw * 1.6) / totalClouds;
      const xPos = -cw * 0.8 + idx * spacing + (rand() - 0.5) * 70;

      const alphaBase =
        effectiveCondition === 'clear'
          ? 0.68 + layer * 0.1
          : effectiveCondition === 'fog'
          ? 0.7 + layer * 0.09
          : 0.74 + layer * 0.1;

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

    const hasRain =
      effectiveCondition === 'rain' || effectiveCondition === 'storm' || effectivePrecip >= 0.4;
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
    let isVisible = true;

    const renderFrame = (dt: number) => {
      elapsed += dt;
      ctx.save();
      ctx.scale(dpr, dpr);

      const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
      skyGrad.addColorStop(0, palette.skyTop);
      skyGrad.addColorStop(0.55, palette.skyMid);
      skyGrad.addColorStop(1, palette.skyHorizon);
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, width, height);

      if (
        !effectiveIsDay &&
        stars.length > 0 &&
        effectiveCondition !== 'storm' &&
        effectiveCondition !== 'fog'
      ) {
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

      if (effectiveCondition !== 'storm') {
        const orbX = width * 0.78;
        const orbY = Math.min(height * 0.26, 56);
        const haloR = Math.min(width, 220) * (effectiveIsDay ? 0.72 : 0.46);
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

      if (effectiveCondition === 'storm' && !prefersReducedMotion) {
        if (elapsed >= nextLightningAt) {
          lightningAlpha = 0.48;
          nextLightningAt = elapsed + 4.5 + Math.random() * 6.5;
        }
        if (lightningAlpha > 0.01) {
          const flashX = width * 0.64;
          const flashGrad = ctx.createRadialGradient(
            flashX,
            height * 0.28,
            10,
            flashX,
            height * 0.3,
            width * 0.55
          );
          flashGrad.addColorStop(0, `rgba(226, 240, 255, ${lightningAlpha.toFixed(2)})`);
          flashGrad.addColorStop(1, 'rgba(226, 240, 255, 0)');
          ctx.fillStyle = flashGrad;
          ctx.fillRect(0, 0, width, height);
          lightningAlpha *= Math.pow(0.05, dt);
        }
      }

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

      if (
        effectiveCondition === 'fog' ||
        effectiveCondition === 'rain' ||
        effectiveCondition === 'storm'
      ) {
        const hazeGrad = ctx.createLinearGradient(0, height * 0.35, 0, height);
        hazeGrad.addColorStop(0, 'rgba(255,255,255,0)');
        hazeGrad.addColorStop(1, palette.hazeRgba);
        ctx.fillStyle = hazeGrad;
        ctx.fillRect(0, height * 0.35, width, height * 0.65);
      }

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
      rafId = 0;
      if (document.hidden || !isVisible) return;
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      renderFrame(dt);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (!rafId && !document.hidden && isVisible) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              if (!entry) return;
              isVisible = entry.isIntersecting;
              if (isVisible) startLoop();
              else stopLoop();
            },
            { threshold: 0.01 }
          )
        : null;
    io?.observe(container);

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resizeCanvas) : null;
    ro?.observe(container);
    document.addEventListener('visibilitychange', handleVisibility);
    startLoop();

    return () => {
      stopLoop();
      io?.disconnect();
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

  const activeTemp = previewHour
    ? `${Math.round(previewHour.temperatureC)}°`
    : weather
    ? `${Math.round(weather.temperatureC)}°`
    : '--°';

  const activeLabel = previewHour
    ? `${previewHour.labelFr} · Prévu à ${previewHour.hourLabel}`
    : weather
    ? `${weather.labelFr} · ${weather.city}`
    : `${canteen.city || 'Korhogo'} · Météo campus`;

  const hourlyList = weather?.hourly || [];
  const dailyList = weather?.daily || [];
  const hasForecast = hourlyList.length > 0 || dailyList.length > 0;

  // Résumé rapide des prochains créneaux (+3h, +6h, +9h)
  const quickHorizon = hourlyList.filter((_, idx) => idx === 3 || idx === 6 || idx === 9);

  // Plage globale de températures sur les 3 jours pour la barre visuelle
  const weekMin = dailyList.length > 0 ? Math.min(...dailyList.map((d) => d.tempMinC)) : 20;
  const weekMax = dailyList.length > 0 ? Math.max(...dailyList.map((d) => d.tempMaxC)) : 36;
  const weekSpan = Math.max(1, weekMax - weekMin);

  return (
    <section
      ref={containerRef}
      aria-label="Météo et prévisions sur le campus"
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
          const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
          e.currentTarget.style.setProperty('--sky-px', `${x}%`);
          e.currentTarget.style.setProperty('--sky-py', `${y}%`);
        }
      }}
      className="group relative w-full overflow-hidden select-none min-h-[196px] sm:min-h-[212px]"
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="absolute inset-0 w-full h-full block pointer-events-none"
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
        style={{
          background:
            'radial-gradient(360px circle at var(--sky-px, 50%) var(--sky-py, 35%), rgba(255,255,255,0.14), transparent 70%)'
        }}
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(10, 18, 34, 0.28) 0%, rgba(10, 18, 34, 0.10) 64%, transparent 100%)'
        }}
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
        style={{
          background: 'linear-gradient(to bottom, transparent 0%, var(--ios-bg) 100%)'
        }}
      />

      <div className="relative z-10 max-w-5xl w-full mx-auto px-4 pt-5 pb-10 space-y-3">
        {/* En-tête principal Accueil + Météo campus */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0 pt-0.5">
            <AnimatedTitle
              text="Accueil"
              className="ios-large-title !text-white drop-shadow-[0_1px_10px_rgba(0,0,0,0.28)]"
            />
            <p className="text-[14px] sm:text-[15px] text-white/90 font-semibold mt-1 truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
              {canteen.name}
            </p>
          </div>

          <div className="flex flex-col items-end text-right flex-shrink-0">
            <div className="flex items-center gap-1">
              <span className="text-[32px] sm:text-[36px] leading-none font-extrabold tracking-tight text-white tabular-nums drop-shadow-[0_2px_10px_rgba(0,0,0,0.28)]">
                {activeTemp}
              </span>
              {onRefresh && (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewHourIdx(null);
                    onRefresh();
                  }}
                  disabled={isRefreshing}
                  aria-label="Actualiser la météo"
                  title="Actualiser la météo"
                  className="hidden sm:flex w-11 h-11 -mr-2 items-center justify-center rounded-full text-white/85 hover:text-white active:scale-95 transition-transform disabled:opacity-60"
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
              {activeLabel}
            </p>

            {weather && (
              <p className="text-[11.5px] font-medium text-white/85 mt-0.5 tabular-nums drop-shadow-[0_1px_3px_rgba(0,0,0,0.3)]">
                Nuages {effectiveCloudCover}% · Vent {effectiveWindKmh} km/h
                {effectivePrecip > 0 ? ` · Pluie ${effectivePrecip.toFixed(1)} mm` : ''}
                {previewHour && previewHour.precipitationProb > 0
                  ? ` · Risque ${previewHour.precipitationProb}%`
                  : ''}
              </p>
            )}
          </div>
        </div>

        {/* Barre compacte d'aperçu + bouton Prévisions */}
        {hasForecast && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                transition={spring.snappy}
                onClick={() => setForecastExpanded((v) => !v)}
                aria-expanded={forecastExpanded}
                className="min-h-[44px] w-full flex items-center justify-between gap-3 px-3.5 py-2 rounded-[16px] bg-black/20 hover:bg-black/28 backdrop-blur-md border border-white/15 text-left transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0 overflow-hidden">
                  <span className="text-[12px] font-extrabold uppercase tracking-wider text-white/90 flex-shrink-0">
                    Prévisions
                  </span>
                  {!forecastExpanded && quickHorizon.length > 0 && (
                    <div className="flex items-center gap-3 text-[12.5px] font-semibold text-white/90 tabular-nums truncate">
                      {quickHorizon.map((pt) => (
                        <span key={pt.timeIso} className="inline-flex items-center gap-1 flex-shrink-0">
                          <span className="text-white/70">{pt.hourLabel}</span>
                          <ConditionIcon condition={pt.condition} isDay={pt.isDay} className="w-3.5 h-3.5" />
                          <span>{Math.round(pt.temperatureC)}°</span>
                          {pt.precipitationProb >= 20 && (
                            <span className="text-sky-200 text-[11px]">
                              {pt.precipitationProb}%
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                  {forecastExpanded && (
                    <span className="text-[12px] font-medium text-white/75 truncate">
                      Touche une heure pour simuler le ciel
                    </span>
                  )}
                </div>

                <motion.span
                  animate={{ rotate: forecastExpanded ? 180 : 0 }}
                  transition={spring.snappy}
                  className="text-white/85 flex-shrink-0 flex items-center"
                >
                  <ChevronDown className="w-4 h-4" />
                </motion.span>
              </motion.button>
            </div>

            {/* Panneau déplié : Heure par heure (18h) + Tendance 3 jours */}
            <AnimatePresence initial={false}>
            {forecastExpanded && (
              <motion.div
                initial={{ opacity: 0, y: -8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.98 }}
                transition={spring.soft}
                className="rounded-[20px] bg-black/28 backdrop-blur-xl border border-white/15 p-3.5 space-y-3.5 text-white"
              >
                {previewHour && (
                  <div className="flex items-center justify-between text-[12px] border-b border-white/10 pb-2">
                    <span className="text-white/85 font-medium">
                      Aperçu du ciel à {previewHour.hourLabel} ({previewHour.labelFr})
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreviewHourIdx(null)}
                      className="font-bold text-amber-200 hover:text-amber-100 py-1 px-2"
                    >
                      Maintenant
                    </button>
                  </div>
                )}

                {/* Prévisions heure par heure (défilement horizontal) */}
                {hourlyList.length > 0 && (
                  <div
                    className="flex items-stretch gap-1.5 overflow-x-auto pb-1"
                    style={{ touchAction: 'pan-x', scrollbarWidth: 'none' }}
                  >
                    {hourlyList.map((pt, idx) => {
                      const isSelected =
                        previewHourIdx === idx || (previewHourIdx === null && idx === 0);
                      return (
                        <motion.button
                          key={pt.timeIso}
                          type="button"
                          whileTap={{ scale: 0.92 }}
                          transition={spring.snappy}
                          onClick={() => setPreviewHourIdx(idx === 0 ? null : idx)}
                          className={`min-w-[56px] min-h-[76px] flex flex-col items-center justify-between py-2 px-1.5 rounded-[14px] transition-colors flex-shrink-0 ${
                            isSelected
                              ? 'bg-white/25 border border-white/35 shadow-xs'
                              : 'hover:bg-white/10 border border-transparent'
                          }`}
                        >
                          <span className="text-[11.5px] font-semibold text-white/85 tabular-nums">
                            {pt.hourLabel}
                          </span>
                          <ConditionIcon
                            condition={pt.condition}
                            isDay={pt.isDay}
                            className="w-4 h-4 my-0.5"
                          />
                          {pt.precipitationProb >= 15 ? (
                            <span className="inline-flex items-center gap-0.5 text-[10.5px] font-bold text-sky-200 tabular-nums">
                              <Droplets className="w-2.5 h-2.5" />
                              {pt.precipitationProb}%
                            </span>
                          ) : (
                            <span className="text-[10px] text-white/40">—</span>
                          )}
                          <span className="text-[13px] font-bold tabular-nums">
                            {Math.round(pt.temperatureC)}°
                          </span>
                        </motion.button>
                      );
                    })}
                  </div>
                )}

                {/* Prévisions sur 3 jours */}
                {dailyList.length > 0 && (
                  <div className="border-t border-white/12 pt-2.5 space-y-2">
                    {dailyList.map((day) => {
                      const leftPct = Math.max(
                        0,
                        Math.min(100, ((day.tempMinC - weekMin) / weekSpan) * 100)
                      );
                      const widthPct = Math.max(
                        12,
                        Math.min(100 - leftPct, ((day.tempMaxC - day.tempMinC) / weekSpan) * 100)
                      );
                      return (
                        <div
                          key={day.dateIso}
                          className="grid grid-cols-12 items-center gap-2 text-[13px] min-h-[28px]"
                        >
                          <span className="col-span-4 font-semibold text-white/95 truncate">
                            {day.dayLabel}
                          </span>

                          <div className="col-span-3 flex items-center gap-1.5">
                            <ConditionIcon condition={day.condition} isDay className="w-4 h-4 flex-shrink-0" />
                            {day.precipitationProbMax >= 15 && (
                              <span className="text-[11px] font-bold text-sky-200 tabular-nums">
                                {day.precipitationProbMax}%
                              </span>
                            )}
                          </div>

                          <div className="col-span-5 flex items-center gap-2 tabular-nums">
                            <span className="w-7 text-right text-white/70 font-semibold">
                              {day.tempMinC}°
                            </span>
                            <div className="flex-1 h-1.5 rounded-full bg-white/15 relative overflow-hidden">
                              <div
                                className="absolute top-0 bottom-0 rounded-full"
                                style={{
                                  left: `${leftPct}%`,
                                  width: `${widthPct}%`,
                                  background:
                                    'linear-gradient(90deg, #7dd3fc 0%, #fbbf24 55%, #fb923c 100%)'
                                }}
                              />
                            </div>
                            <span className="w-7 text-right font-bold text-white">
                              {day.tempMaxC}°
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </motion.div>
            )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </section>
  );
});
LiveWeatherSky.displayName = 'LiveWeatherSky';
