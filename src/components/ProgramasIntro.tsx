// src/components/ProgramasIntro.tsx — intro de 10 secondes : logo officiel Programas + « programas » s'écrit, devient un ticket qu'on valide et qu'on déchire.
//
//  0,0 – 0,8 s   écran noir, halo orange et apparition du logo officiel Programas
//  0,8 – 5,4 s   le mot « programas » s'écrit d'un seul geste fluide (le trait chauffe en orange puis refroidit en blanc)
//  5,3 – 6,8 s   le contour d'un ticket se trace autour du logo et du mot, avec ses encoches et sa ligne de perforation
//  6,4 – 7,7 s   un laser passe sur le ticket et imprime le code-barres
//  7,7 – 8,4 s   le ticket est validé (cercle, coche) : « VALABLE POUR UN REPAS · 200 FCFA »
//  8,4 – 9,6 s   le ticket se déchire le long de la perforation : les deux moitiés s'écartent et révèlent l'app
//  9,6 – 10 s    l'app est seule à l'écran
import React, { useEffect, useRef, useState } from 'react';

const SESSION_KEY = 'programas_intro_seen';

/* ───────────────────────── Chronologie (secondes) ───────────────────────── */
const T = {
  glowIn: 0.25,
  logoIn: 0.25,
  logoEnd: 1.05,
  logoRingEnd: 1.35,
  writeStart: 0.8,
  writeEnd: 5.4,
  frame: [5.3, 6.5],
  brand: [5.7, 6.5],
  perf: [5.9, 6.8],
  scan: [6.4, 7.7],
  ring: [7.7, 8.1],
  check: [7.95, 8.3],
  caption: [8.0, 8.4],
  tearStart: 8.4,
  tearEnd: 9.6,
  end: 10,
} as const;

/* ───────────────────────── Lettres : écriture à fil unique dessinée à la main ─────────────────────────
   Ligne de base y = 0, hauteur des minuscules = 110, jambage (p, g) = 110. `lead` = premier trait d'une lettre. */
const GLYPHS: { x: number; d: string; lead: boolean }[] = [
  { x: 0, lead: true, d: 'M0,-110 L0,110' }, // p
  { x: 0, lead: false, d: 'M0,-55 A55,55 0 0 1 110,-55 A55,55 0 0 1 0,-55' },
  { x: 140, lead: true, d: 'M0,0 L0,-110' }, // r
  { x: 140, lead: false, d: 'M0,-60 C0,-98 26,-112 62,-104' },
  { x: 232, lead: true, d: 'M55,-110 A55,55 0 1 0 55,0 A55,55 0 1 0 55,-110' }, // o
  { x: 372, lead: true, d: 'M110,-55 A55,55 0 1 0 0,-55 A55,55 0 1 0 110,-55' }, // g
  { x: 372, lead: false, d: 'M110,-110 L110,28 C110,92 52,116 6,88' },
  { x: 512, lead: true, d: 'M0,0 L0,-110' }, // r
  { x: 512, lead: false, d: 'M0,-60 C0,-98 26,-112 62,-104' },
  { x: 604, lead: true, d: 'M55,-110 A55,55 0 1 0 55,0 A55,55 0 1 0 55,-110' }, // a
  { x: 604, lead: false, d: 'M110,-110 L110,0' },
  { x: 744, lead: true, d: 'M0,-110 L0,0' }, // m
  { x: 744, lead: false, d: 'M0,-70 C0,-116 75,-116 75,-70 L75,0' },
  { x: 744, lead: false, d: 'M75,-70 C75,-116 150,-116 150,-70 L150,0' },
  { x: 924, lead: true, d: 'M55,-110 A55,55 0 1 0 55,0 A55,55 0 1 0 55,-110' }, // a
  { x: 924, lead: false, d: 'M110,-110 L110,0' },
  { x: 1064, lead: true, d: 'M76,-92 C58,-114 6,-112 6,-80 C6,-48 78,-62 78,-28 C78,4 20,6 0,-18' }, // s
];
const WORD_W = 1144;
const X_H = 110;
const DESC = 110;

/** Motif du code-barres : largeur de chaque barre, dans l'ordre. */
const BAR_PATTERN = [3, 1, 2, 4, 1, 1, 3, 2, 1, 4, 2, 1, 3, 1, 1, 2, 4, 1, 3, 2, 1, 1, 3, 4, 1, 2, 1, 3, 2, 1, 4, 1, 2, 3, 1, 1, 2, 4, 1, 3];

/* ───────────────────────── Outils de temps ───────────────────────── */
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, v: number) => a + (b - a) * v;
const easeInOutSine = (v: number) => -(Math.cos(Math.PI * v) - 1) / 2;
const easeInOutCubic = (v: number) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);
const easeOutCubic = (v: number) => 1 - Math.pow(1 - v, 3);

const ORANGE = '#ea580c';
const HOT = '#ff7a2e';
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, system-ui, sans-serif';

interface Pen {
  x: number;
  y: number;
  alpha: number;
}

interface Frame {
  t: number;
  p: number[];
  trail: number[];
  pen: Pen | null;
}

const EMPTY_FRAME: Frame = { t: 0, p: GLYPHS.map(() => 0), trail: GLYPHS.map(() => 0), pen: null };

/* ───────────────────────── Logo officiel vectoriel (sans clignotement au déchirement) ───────────────────────── */
interface LogoMarkProps {
  uid: string;
  cx: number;
  cy: number;
  size: number;
  reveal: number;
  ringReveal: number;
  laserBoost: number;
}

const ProgramasLogoMark: React.FC<LogoMarkProps> = ({ uid, cx, cy, size, reveal, ringReveal, laserBoost }) => {
  if (reveal <= 0 && ringReveal <= 0) return null;
  const scaleFactor = size / 512;
  const animScale = lerp(0.84, 1, reveal);
  const totalScale = scaleFactor * animScale;

  return (
    <g
      transform={`translate(${cx} ${cy}) scale(${totalScale}) translate(-256 -256)`}
      opacity={reveal}
    >
      {/* Halo ambiant orange derrière le logo */}
      <circle
        cx={256}
        cy={256}
        r={310}
        fill={`url(#${uid}-logo-aura)`}
        opacity={0.7 + 0.3 * laserBoost}
      />

      {/* Corps du logo officiel Programas */}
      <rect x="8" y="8" width="496" height="496" rx="108" fill={`url(#${uid}-logo-bg)`} stroke="#1a3b11" strokeWidth="3" />

      {/* Barre tricolore Côte d'Ivoire */}
      <g transform="translate(146, 38)">
        <g clipPath={`url(#${uid}-logo-flag)`}>
          <rect x="0" y="0" width="73.3" height="12" fill="#ff6a00" />
          <rect x="73.3" y="0" width="73.3" height="12" fill="#ffffff" />
          <rect x="146.6" y="0" width="73.4" height="12" fill="#16a34a" />
        </g>
        <rect x="0" y="0" width="220" height="12" rx="6" fill="none" stroke="#ffffff" strokeWidth="1" strokeOpacity="0.4" />
      </g>

      {/* Fourchette gauche */}
      <g transform="translate(90, 255) rotate(-14)">
        <path d="M 0,0 L 4,80 L 1,82 L -3,0 Z" fill="#ffffff" />
        <path d="M -12,-20 C -12,-8 10,-8 10,-20 L 10,-42 L 6,-42 L 6,-22 C 6,-14 -8,-14 -8,-22 L -8,-42 L -12,-42 Z" fill="#ffffff" />
        <rect x="-4" y="-42" width="3" height="24" rx="1.5" fill="#ffffff" />
        <rect x="2" y="-42" width="3" height="24" rx="1.5" fill="#ffffff" />
      </g>

      {/* Couteau droit */}
      <g transform="translate(416, 255) rotate(14)">
        <path d="M -1,0 L -3,80 L 1,82 L 3,0 Z" fill="#ffffff" />
        <path d="M -2,0 L -2,-48 C -2,-56 8,-44 8,-28 C 8,-12 4,0 -2,0 Z" fill="#ffffff" />
      </g>

      {/* Cloche gastronomique + P central */}
      <g>
        <g transform="translate(256, 172)">
          <rect x="-7" y="10" width="14" height="10" rx="3" fill="#d97706" />
          <line x1="-6" y1="13" x2="6" y2="13" stroke="#b45309" strokeWidth="1.5" />
          <line x1="-6" y1="16" x2="6" y2="16" stroke="#b45309" strokeWidth="1.5" />
          <circle cx="0" cy="0" r="22" fill={`url(#${uid}-logo-bulb)`} stroke="#f59e0b" strokeWidth="1" />
          <ellipse cx="-6" cy="-7" rx="5" ry="3" fill="#ffffff" opacity="0.6" transform="rotate(-30 -6 -7)" />
        </g>
        <path d="M 124,312 C 126,204 386,204 388,312 Z" fill="#ffffff" stroke="#f1f5f9" strokeWidth="1.5" />
        <g transform="translate(228, 218)">
          <path d="M 0,0 L 32,0 C 48,0 58,8 58,22 C 58,36 48,44 32,44 L 18,44 L 18,66 L 0,66 Z M 18,15 L 18,29 L 30,29 C 36,29 40,26 40,22 C 40,18 36,15 30,15 Z" fill="#e65100" />
        </g>
        <path d="M 98,322 L 126,308 L 386,308 L 414,322 C 418,336 94,336 98,322 Z" fill={`url(#${uid}-logo-rim)`} stroke="#d97706" strokeWidth="1.5" />
        <path d="M 124,310 L 388,310 C 370,314 142,314 124,310 Z" fill="#fef08a" opacity="0.8" />
      </g>

      {/* Cartouche PROGRAMAS + sous-titre */}
      <g transform="translate(142, 388)">
        <rect x="0" y="0" width="228" height="46" rx="23" fill="#ffffff" />
        <text
          x="114"
          y="30"
          fontFamily={FONT}
          fontSize="20"
          fontWeight="900"
          fill="#c2410c"
          textAnchor="middle"
          letterSpacing="3.5"
        >
          PROGRAMAS
        </text>
      </g>
      <text
        x="256"
        y="452"
        fontFamily={FONT}
        fontSize="13"
        fontWeight="800"
        fill="#ffffff"
        textAnchor="middle"
        letterSpacing="1.5"
        opacity="0.95"
      >
        UPGC KORHOGO - CROU-K
      </text>

      {/* Liseré lumineux tracé autour du logo à l'ouverture */}
      {ringReveal > 0 && (
        <rect
          x="4"
          y="4"
          width="504"
          height="504"
          rx="112"
          fill="none"
          stroke={HOT}
          strokeWidth="6"
          strokeOpacity={0.65 + 0.35 * laserBoost}
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={1 - ringReveal}
        />
      )}
    </g>
  );
};

/* ───────────────────────── La scène ───────────────────────── */
interface SceneProps {
  uid: string;
  frame: Frame;
  W: number;
  H: number;
  registerPath?: (index: number, el: SVGPathElement | null) => void;
}

function layout(H: number) {
  const U = Math.min(1, H / 1100);
  const S = 0.66 * U;
  const baselineY = H * 0.4;
  const wordTop = baselineY - X_H * S;
  const brandY = 34 + (H < 900 ? 52 * U : 86 * U);
  const availTop = brandY + 22 * U;
  const availBot = wordTop - 20 * U;
  const availH = Math.max(40, availBot - availTop);
  const logoSize = Math.min(184 * U, availH * 0.82);
  const logoCy = Math.max(availTop + logoSize / 2, availBot - logoSize / 2 - 22 * U);
  const py = baselineY + DESC * S + 64 * U;
  const barTop = py + 54 * U;
  const barH = 150 * U;
  const checkCy = barTop + barH + 78 * U;
  const capY = checkCy + 78 * U;
  return { U, S, baselineY, brandY, logoSize, logoCy, py, barTop, barH, checkCy, capY };
}

const Scene: React.FC<SceneProps> = ({ uid, frame, W, H, registerPath }) => {
  const { t, p, trail, pen } = frame;
  const L = layout(H);
  const { U, S, baselineY, brandY, logoSize, logoCy, py, barTop, barH, checkCy, capY } = L;

  // contour du ticket : rectangle arrondi avec une encoche de chaque côté, à hauteur de la perforation
  const m = 34;
  const x0 = m, x1 = W - m, y0 = m, y1 = H - m;
  const r = 44 * Math.max(U, 0.7);
  const n = 34 * Math.max(U, 0.7);
  const outline =
    `M${x0 + r},${y0} H${x1 - r} A${r},${r} 0 0 1 ${x1},${y0 + r} V${py - n} A${n},${n} 0 0 0 ${x1},${py + n} ` +
    `V${y1 - r} A${r},${r} 0 0 1 ${x1 - r},${y1} H${x0 + r} A${r},${r} 0 0 1 ${x0},${y1 - r} ` +
    `V${py + n} A${n},${n} 0 0 0 ${x0},${py - n} V${y0 + r} A${r},${r} 0 0 1 ${x0 + r},${y0} Z`;
  const frameP = easeInOutCubic(seg(t, T.frame[0], T.frame[1]));

  // logo Programas
  const logoReveal = easeOutCubic(seg(t, T.logoIn, T.logoEnd));
  const logoRingReveal = easeInOutCubic(seg(t, T.logoIn + 0.1, T.logoRingEnd));

  // perforation : petits tirets qui apparaissent de gauche à droite
  const dashA = x0 + n + 18;
  const dashB = x1 - n - 18;
  const dashCount = Math.max(8, Math.floor((dashB - dashA + 12) / 26));
  const dashes = Array.from({ length: dashCount }, (_, i) => {
    const ta = lerp(T.perf[0], T.perf[1], i / dashCount);
    return { x: dashA + i * 26, o: easeOutCubic(seg(t, ta, ta + 0.18)) };
  });

  // code-barres imprimé par le laser
  const barW = 600;
  const barX0 = W / 2 - barW / 2;
  const unit = barW / (BAR_PATTERN.reduce((a, b) => a + b, 0) + BAR_PATTERN.length * 1.1);
  const scanU = easeInOutCubic(seg(t, T.scan[0], T.scan[1]));
  const laserX = lerp(60, 940, scanU);
  let cursor = barX0;
  const bars = BAR_PATTERN.map((w) => {
    const x = cursor;
    cursor += w * unit + unit * 1.1;
    return { x, w: w * unit, o: easeOutCubic(clamp01((laserX - x) / 16)) };
  });
  const laserOpacity =
    t < T.scan[0] || t > T.scan[1] + 0.05
      ? 0
      : Math.min(seg(t, T.scan[0], T.scan[0] + 0.12), 1 - seg(t, T.scan[1] - 0.15, T.scan[1] + 0.05));
  const laserTop = Math.min(baselineY - X_H * S - 46 * U, logoCy - logoSize / 2 - 14 * U);
  const laserBottom = barTop + barH + 34 * U;
  const laserOverLogo = laserOpacity * clamp01(1 - Math.abs(laserX - W / 2) / (logoSize * 0.7 + 40));

  // validation
  const ringP = easeInOutCubic(seg(t, T.ring[0], T.ring[1]));
  const checkP = easeOutCubic(seg(t, T.check[0], T.check[1]));
  const capO = easeOutCubic(seg(t, T.caption[0], T.caption[1]));
  const brandO = easeOutCubic(seg(t, T.brand[0], T.brand[1]));
  const cr = 36 * Math.max(U, 0.8);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid slice"
      style={{ display: 'block' }}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={`${uid}-pen`}>
          <stop offset="0" stopColor={HOT} stopOpacity="0.65" />
          <stop offset="0.45" stopColor={ORANGE} stopOpacity="0.22" />
          <stop offset="1" stopColor={ORANGE} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-logo-aura`}>
          <stop offset="0" stopColor={HOT} stopOpacity="0.34" />
          <stop offset="0.55" stopColor={ORANGE} stopOpacity="0.12" />
          <stop offset="1" stopColor={ORANGE} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${uid}-laser`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor={ORANGE} stopOpacity="0" />
          <stop offset="0.7" stopColor={ORANGE} stopOpacity="0.22" />
          <stop offset="1" stopColor={HOT} stopOpacity="0.5" />
        </linearGradient>
        {/* Dégradés du logo Programas scopés par uid */}
        <linearGradient id={`${uid}-logo-bg`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#ff6a00" />
          <stop offset="48%" stopColor="#f57c00" />
          <stop offset="78%" stopColor="#4c7c1a" />
          <stop offset="100%" stopColor="#1b5e20" />
        </linearGradient>
        <linearGradient id={`${uid}-logo-rim`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#f59e0b" />
          <stop offset="50%" stopColor="#fde047" />
          <stop offset="100%" stopColor="#d97706" />
        </linearGradient>
        <radialGradient id={`${uid}-logo-bulb`} cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="60%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#b45309" />
        </radialGradient>
        <clipPath id={`${uid}-logo-flag`}>
          <rect x="0" y="0" width="220" height="12" rx="6" />
        </clipPath>
      </defs>

      {/* contour du ticket */}
      {frameP > 0 && (
        <path
          d={outline}
          fill="none"
          stroke="rgba(255,255,255,0.36)"
          strokeWidth={3}
          strokeLinejoin="round"
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={1 - frameP}
        />
      )}

      {/* mention discrète en haut du ticket */}
      <text
        x={W / 2}
        y={brandY}
        textAnchor="middle"
        fill="#fff"
        fillOpacity={0.48 * brandO}
        fontFamily={FONT}
        fontWeight={500}
        fontSize={28 * U}
        letterSpacing={7 * U}
      >
        CROU KORHOGO · RESTO U UPGC
      </text>

      {/* logo officiel Programas */}
      <ProgramasLogoMark
        uid={uid}
        cx={W / 2}
        cy={logoCy}
        size={logoSize}
        reveal={logoReveal}
        ringReveal={logoRingReveal}
        laserBoost={laserOverLogo}
      />

      {/* le mot « programas », écrit d'un seul geste */}
      <g transform={`translate(${W / 2 - (WORD_W * S) / 2} ${baselineY}) scale(${S})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
        {GLYPHS.map((g, i) => (
          <g key={i} transform={`translate(${g.x} 0)`}>
            {p[i] > 0 && (
              <path
                ref={(el) => registerPath?.(i, el)}
                d={g.d}
                stroke="#fff"
                strokeWidth={8}
                pathLength={1}
                strokeDasharray="1 1"
                strokeDashoffset={1 - p[i]}
              />
            )}
            {!registerPath ? null : p[i] <= 0 && (
              <path ref={(el) => registerPath(i, el)} d={g.d} stroke="none" />
            )}
            {trail[i] > 0 && trail[i] < 1.2 && (
              <path
                d={g.d}
                stroke={HOT}
                strokeOpacity={0.95}
                strokeWidth={8.6}
                pathLength={1}
                strokeDasharray="0.16 3"
                strokeDashoffset={-(Math.min(trail[i], 1.2) - 0.16)}
              />
            )}
          </g>
        ))}
        {/* pointe de l'encre */}
        {pen && pen.alpha > 0.01 && (
          <g transform={`translate(${pen.x} ${pen.y}) scale(${1 / S})`} opacity={pen.alpha}>
            <circle r={42} fill={`url(#${uid}-pen)`} />
            <circle r={5.5} fill="#fff" />
          </g>
        )}
      </g>

      {/* perforation */}
      {dashes.map((d, i) => (
        <line
          key={i}
          x1={d.x}
          x2={d.x + 14}
          y1={py}
          y2={py}
          stroke="#fff"
          strokeOpacity={0.55 * d.o}
          strokeWidth={3}
          strokeLinecap="round"
        />
      ))}

      {/* code-barres */}
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={barTop} width={b.w} height={barH * b.o} fill="#fff" fillOpacity={0.92} rx={0.6} />
      ))}

      {/* laser de lecture */}
      {laserOpacity > 0.01 && (
        <g opacity={laserOpacity}>
          <rect x={laserX - 70} y={laserTop} width={70} height={laserBottom - laserTop} fill={`url(#${uid}-laser)`} />
          <line x1={laserX} x2={laserX} y1={laserTop} y2={laserBottom} stroke={HOT} strokeWidth={3} strokeLinecap="round" />
          <circle cx={laserX} cy={laserTop} r={5} fill={HOT} />
          <circle cx={laserX} cy={laserBottom} r={5} fill={HOT} />
        </g>
      )}

      {/* validation */}
      {ringP > 0 && (
        <g>
          <circle
            cx={W / 2}
            cy={checkCy}
            r={cr}
            fill="none"
            stroke={ORANGE}
            strokeWidth={3.6}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray="1 1"
            strokeDashoffset={1 - ringP}
            transform={`rotate(-90 ${W / 2} ${checkCy})`}
          />
          {checkP > 0 && (
            <path
              d={`M${W / 2 - cr * 0.42},${checkCy + cr * 0.04} L${W / 2 - cr * 0.1},${checkCy + cr * 0.38} L${W / 2 + cr * 0.46},${checkCy - cr * 0.34}`}
              fill="none"
              stroke="#fff"
              strokeWidth={4.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
              strokeDasharray="1 1"
              strokeDashoffset={1 - checkP}
            />
          )}
        </g>
      )}
      <text
        x={W / 2}
        y={capY + (1 - capO) * 10 * U}
        textAnchor="middle"
        fill="#fff"
        fillOpacity={0.72 * capO}
        fontFamily={FONT}
        fontWeight={500}
        fontSize={29 * U}
        letterSpacing={6 * U}
      >
        VALABLE POUR UN REPAS · 200 FCFA
      </text>
    </svg>
  );
};

/* ───────────────────────── Le composant ───────────────────────── */
const shouldPlay = (always: boolean): boolean => {
  try {
    if (typeof window === 'undefined') return false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (!always && sessionStorage.getItem(SESSION_KEY)) return false;
  } catch {
    /* stockage indisponible : on joue l'intro */
  }
  return true;
};

const vibrate = (pattern: number | number[]) => {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* ignoré */
  }
};

interface Props {
  onDone?: () => void;
  /** Rejoue l'intro à chaque ouverture, pas seulement la première fois de la session. */
  always?: boolean;
}

export const ProgramasIntro: React.FC<Props> = ({ onDone, always = false }) => {
  const [visible, setVisible] = useState<boolean>(() => shouldPlay(always));
  const [size, setSize] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth || 390 : 390,
    h: typeof window !== 'undefined' ? window.innerHeight || 844 : 844,
  }));
  const [frame, setFrame] = useState<Frame>(EMPTY_FRAME);

  const paths = useRef<(SVGPathElement | null)[]>([]);
  const geo = useRef<{
    lens: number[];
    starts: number[];
    total: number;
    gaps: number[];
    ends: { x: number; y: number }[];
    begins: { x: number; y: number }[];
  } | null>(null);
  const jump = useRef(0);
  const nowT = useRef(0);
  const buzzed = useRef({ check: false, tear: false });
  const finished = useRef(false);

  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    try {
      sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      /* ignoré */
    }
    setVisible(false);
    onDone?.();
  };

  useEffect(() => {
    if (!visible) onDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth || 390, h: window.innerHeight || 844 });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [visible]);

  const measure = () => {
    if (geo.current) return geo.current;
    const els = paths.current;
    if (els.length < GLYPHS.length || els.some((e) => !e)) return null;
    const lens = els.map((e) => e!.getTotalLength());
    const gaps = GLYPHS.map((g, i) => (i === 0 ? 0 : g.lead ? 70 : 26));
    let acc = 0;
    const starts: number[] = [];
    lens.forEach((len, i) => {
      acc += gaps[i];
      starts.push(acc);
      acc += len;
    });
    const at = (i: number, len: number) => {
      const pt = els[i]!.getPointAtLength(len);
      return { x: GLYPHS[i].x + pt.x, y: pt.y };
    };
    geo.current = {
      lens,
      starts,
      total: acc,
      gaps,
      begins: lens.map((_, i) => at(i, 0)),
      ends: lens.map((len, i) => at(i, len)),
    };
    return geo.current;
  };

  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    const t0 = performance.now();

    const tick = (now: number) => {
      const t = Math.min(T.end, (now - t0) / 1000 + jump.current);
      nowT.current = t;
      const g = measure();

      const p = GLYPHS.map(() => 0);
      const trail = GLYPHS.map(() => 0);
      let pen: Pen | null = null;

      if (g) {
        const u = seg(t, T.writeStart, T.writeEnd);
        const dist = easeInOutSine(u) * g.total;
        const distTrail = dist + Math.max(0, t - T.writeEnd) * 260;
        let penPos = g.begins[0];
        let penAlpha = 1;
        GLYPHS.forEach((glyph, i) => {
          const pu = (dist - g.starts[i]) / g.lens[i];
          p[i] = clamp01(pu);
          trail[i] = (distTrail - g.starts[i]) / g.lens[i];
          if (pu > 0 && pu < 1) {
            const pt = paths.current[i]?.getPointAtLength(pu * g.lens[i]);
            if (pt) penPos = { x: glyph.x + pt.x, y: pt.y };
          } else if (pu >= 1) {
            penPos = g.ends[i];
          }
          if (i > 0) {
            const gapStart = g.starts[i] - g.gaps[i];
            if (dist > gapStart && dist < g.starts[i]) {
              const k = (dist - gapStart) / g.gaps[i];
              penPos = { x: lerp(g.ends[i - 1].x, g.begins[i].x, k), y: lerp(g.ends[i - 1].y, g.begins[i].y, k) };
              penAlpha = 0.3;
            }
          }
        });
        const fadeIn = seg(t, T.glowIn, T.glowIn + 0.5);
        const fadeOut = 1 - seg(t, T.writeEnd, T.writeEnd + 0.45);
        pen = { x: penPos.x, y: penPos.y, alpha: fadeIn * fadeOut * penAlpha };
      }

      if (!buzzed.current.check && t >= T.check[0]) {
        buzzed.current.check = true;
        vibrate(14);
      }
      if (!buzzed.current.tear && t >= T.tearStart) {
        buzzed.current.tear = true;
        vibrate([10, 30, 22]);
      }

      setFrame({ t, p, trail, pen });
      if (t >= T.end) {
        finish();
        return;
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!visible) return null;

  const { t } = frame;
  const W = 1000;
  const H = (W * size.h) / Math.max(1, size.w);
  const L = layout(H);
  const pyPct = (L.py / H) * 100;
  const tearing = t >= T.tearStart;
  const tearP = seg(t, T.tearStart, T.tearEnd);
  const eIn = tearP * tearP * tearP;
  const shake = !tearing && t > T.tearStart - 0.18 ? Math.sin(t * 150) * 2.2 * ((t - (T.tearStart - 0.18)) / 0.18) : 0;
  const sceneFrame: Frame = tearing ? { ...frame, t: T.tearStart, pen: null } : frame;

  const half: React.CSSProperties = { position: 'absolute', inset: 0, background: '#000', willChange: 'transform' };

  const skip = () => {
    if (nowT.current < T.tearStart - 0.05) jump.current += T.tearStart - nowT.current;
  };

  return (
    <div
      role="img"
      aria-label="Programas"
      data-t={t.toFixed(2)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        overflow: 'hidden',
        pointerEvents: tearP >= 1 ? 'none' : 'auto',
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      {!tearing ? (
        <div style={{ ...half, transform: shake ? `translateX(${shake}px)` : undefined }}>
          <Scene uid="a" frame={sceneFrame} W={W} H={H} registerPath={(i, el) => (paths.current[i] = el)} />
        </div>
      ) : (
        <>
          <div
            style={{
              ...half,
              clipPath: `inset(0 0 ${100 - pyPct}% 0)`,
              transformOrigin: `0% ${pyPct}%`,
              transform: `translate3d(0, ${-eIn * 108}%, 0) rotate(${-eIn * 3.2}deg)`,
            }}
          >
            <Scene uid="b" frame={sceneFrame} W={W} H={H} />
          </div>
          <div
            style={{
              ...half,
              clipPath: `inset(${pyPct}% 0 0 0)`,
              transformOrigin: `100% ${pyPct}%`,
              transform: `translate3d(0, ${eIn * 108}%, 0) rotate(${eIn * 4.2}deg)`,
            }}
          >
            <Scene uid="c" frame={sceneFrame} W={W} H={H} />
          </div>
        </>
      )}

      {t > 1.2 && t < T.tearStart - 0.2 && (
        <button
          type="button"
          onClick={skip}
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 'max(26px, env(safe-area-inset-bottom))',
            transform: 'translateX(-50%)',
            padding: '10px 18px',
            background: 'transparent',
            border: 0,
            color: 'rgba(255,255,255,0.55)',
            font: `500 14px ${FONT}`,
            letterSpacing: '0.04em',
            opacity: seg(t, 1.2, 1.8),
            cursor: 'pointer',
          }}
        >
          Passer
        </button>
      )}
    </div>
  );
};

export default ProgramasIntro;
