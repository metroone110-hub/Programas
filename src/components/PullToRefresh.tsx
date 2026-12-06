import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

export const PULL_REFRESH_EVENT = 'crou:pull-refresh';

export function dispatchPullRefreshEvent(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PULL_REFRESH_EVENT));
  }
}

interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}

type PullStatus = 'idle' | 'pulling' | 'refreshing' | 'done';

const PULL_THRESHOLD = 62;
const REFRESH_HOLD_PX = 60;
const MAX_PULL_PX = 112;
const MIN_SPIN_MS = 560;
const MAX_REFRESH_TIMEOUT_MS = 10000;

const CIRCLE_RADIUS = 8.5;
const CIRCLE_CIRCUMFERENCE = 2 * Math.PI * CIRCLE_RADIUS;

function getWindowScrollTop(): number {
  if (typeof window === 'undefined') return 0;
  return (
    window.scrollY ||
    document.documentElement?.scrollTop ||
    document.body?.scrollTop ||
    0
  );
}

function isTargetBlockedForPull(
  target: EventTarget | null,
  wrapperEl: HTMLElement | null
): boolean {
  if (!(target instanceof Element)) return false;

  const blockedSelector = [
    '[data-ptr-ignore]',
    '[role="dialog"]',
    '[aria-modal="true"]',
    '.gm-style',
    'input',
    'textarea',
    'select',
    '[contenteditable="true"]',
    'canvas',
  ].join(',');

  if (target.closest(blockedSelector)) {
    return true;
  }

  let cur: Element | null = target;
  while (cur && cur !== wrapperEl && cur !== document.body) {
    if (cur instanceof HTMLElement) {
      const style = window.getComputedStyle(cur);
      if (style.position === 'fixed') {
        return true;
      }
      const overflowY = style.overflowY;
      if (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        cur.scrollHeight > cur.clientHeight + 2 &&
        cur.scrollTop > 1
      ) {
        return true;
      }
    }
    cur = cur.parentElement;
  }

  return false;
}

export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  onRefresh,
  disabled = false,
  className = '',
  children,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pullSvgRef = useRef<SVGSVGElement | null>(null);
  const pullArcRef = useRef<SVGCircleElement | null>(null);
  const pullArrowRef = useRef<SVGPathElement | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const [status, setStatus] = useState<PullStatus>('idle');

  const statusRef = useRef<PullStatus>('idle');
  const pullPxRef = useRef<number>(0);
  const disabledRef = useRef<boolean>(disabled);
  disabledRef.current = disabled;

  const gestureRef = useRef<{
    active: boolean;
    mode: 'pending' | 'pulling' | 'ignored';
    startX: number;
    startY: number;
    crossedThreshold: boolean;
  }>({
    active: false,
    mode: 'ignored',
    startX: 0,
    startY: 0,
    crossedThreshold: false,
  });

  const settleTimerRef = useRef<number | null>(null);
  const rafPendingRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);

  const applyPullToDom = (nextPull: number, dragging: boolean, currentStatus: PullStatus) => {
    pullPxRef.current = nextPull;

    const contentEl = contentRef.current;
    if (contentEl) {
      contentEl.style.transition = dragging
        ? 'none'
        : 'transform 0.32s cubic-bezier(0.32, 0.72, 0, 1)';
      contentEl.style.transform = nextPull > 0 ? `translate3d(0, ${nextPull}px, 0)` : 'none';
    }

    const indEl = indicatorRef.current;
    if (indEl) {
      const progress = Math.min(1, nextPull / PULL_THRESHOLD);
      const isVisible = nextPull > 2 || currentStatus === 'refreshing' || currentStatus === 'done';
      const indicatorY = Math.max(-24, Math.min(nextPull * 0.52 - 14, 18));
      const readyToRelease = progress >= 1;
      const indicatorScale =
        currentStatus === 'refreshing' || currentStatus === 'done'
          ? 1
          : readyToRelease
          ? 1.06
          : 0.78 + 0.22 * progress;
      const indicatorOpacity =
        currentStatus === 'refreshing' || currentStatus === 'done' ? 1 : Math.min(1, nextPull / 26);

      indEl.style.transition = dragging
        ? 'opacity 0.06s linear'
        : 'transform 0.28s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.18s ease';
      indEl.style.opacity = isVisible ? String(indicatorOpacity) : '0';
      indEl.style.transform = `translate3d(-50%, ${indicatorY}px, 0) scale(${indicatorScale})`;

      if (pullSvgRef.current) {
        pullSvgRef.current.style.transition = dragging ? 'none' : 'transform 0.2s ease';
        pullSvgRef.current.style.transform = `rotate(${Math.round(progress * 270)}deg)`;
      }
      if (pullArcRef.current) {
        const pullArcLength = (0.18 + 0.62 * progress) * CIRCLE_CIRCUMFERENCE;
        pullArcRef.current.setAttribute('stroke-dasharray', `${pullArcLength} ${CIRCLE_CIRCUMFERENCE}`);
      }
      if (pullArrowRef.current) {
        pullArrowRef.current.style.opacity = readyToRelease ? '1' : '0.72';
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      if (rafPendingRef.current) {
        cancelAnimationFrame(rafPendingRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const schedulePullDom = (nextPull: number, dragging: boolean) => {
      pullPxRef.current = nextPull;
      if (rafPendingRef.current) return;
      rafPendingRef.current = requestAnimationFrame(() => {
        rafPendingRef.current = 0;
        applyPullToDom(pullPxRef.current, dragging, statusRef.current);
      });
    };

    const updateStatus = (nextStatus: PullStatus) => {
      statusRef.current = nextStatus;
      setStatus(nextStatus);
    };

    const runRefreshCycle = async () => {
      updateStatus('refreshing');
      applyPullToDom(REFRESH_HOLD_PX, false, 'refreshing');

      const startedAt = Date.now();
      try {
        dispatchPullRefreshEvent();
        await Promise.race([
          Promise.resolve(onRefreshRef.current()),
          new Promise<void>((resolve) => window.setTimeout(resolve, MAX_REFRESH_TIMEOUT_MS)),
        ]);
      } catch (err) {
        console.warn('Pull-to-refresh error notice:', err);
      }

      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_SPIN_MS) {
        await new Promise<void>((resolve) =>
          window.setTimeout(resolve, MIN_SPIN_MS - elapsed)
        );
      }

      if (!mountedRef.current) return;

      triggerHaptic('light');
      updateStatus('done');
      applyPullToDom(REFRESH_HOLD_PX, false, 'done');

      settleTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        updateStatus('idle');
        applyPullToDom(0, false, 'idle');
      }, 240);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (
        disabledRef.current ||
        statusRef.current === 'refreshing' ||
        statusRef.current === 'done'
      ) {
        return;
      }
      if (e.touches.length !== 1) return;
      if (getWindowScrollTop() > 1) return;
      if (isTargetBlockedForPull(e.target, el)) return;

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }

      gestureRef.current = {
        active: true,
        mode: 'pending',
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        crossedThreshold: false,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const g = gestureRef.current;
      if (!g.active || g.mode === 'ignored') return;
      if (e.touches.length !== 1) {
        g.mode = 'ignored';
        updateStatus('idle');
        applyPullToDom(0, false, 'idle');
        return;
      }

      const dx = e.touches[0].clientX - g.startX;
      const dy = e.touches[0].clientY - g.startY;

      if (g.mode === 'pending') {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) {
          return;
        }
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) * 0.9 || getWindowScrollTop() > 1) {
          g.mode = 'ignored';
          return;
        }
        g.mode = 'pulling';
        updateStatus('pulling');
      }

      if (dy <= 0) {
        schedulePullDom(0, true);
        return;
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      const damped = MAX_PULL_PX * (1 - Math.exp(-dy / (MAX_PULL_PX * 1.45)));
      const clamped = Math.max(0, Math.min(MAX_PULL_PX, damped));

      if (clamped >= PULL_THRESHOLD && !g.crossedThreshold) {
        g.crossedThreshold = true;
        triggerHaptic('medium');
      } else if (clamped < PULL_THRESHOLD && g.crossedThreshold) {
        g.crossedThreshold = false;
      }

      schedulePullDom(clamped, true);
    };

    const onTouchEnd = () => {
      const g = gestureRef.current;
      if (!g.active) return;
      g.active = false;

      if (g.mode !== 'pulling') {
        g.mode = 'ignored';
        return;
      }

      g.mode = 'ignored';

      if (pullPxRef.current >= PULL_THRESHOLD) {
        void runRefreshCycle();
      } else {
        updateStatus('idle');
        applyPullToDom(0, false, 'idle');
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  return (
    <div ref={wrapperRef} className={`relative w-full ${className}`}>
      {/* Native floating looping refresh indicator */}
      <div
        ref={indicatorRef}
        aria-live="polite"
        role={status === 'refreshing' ? 'status' : undefined}
        aria-label={
          status === 'refreshing'
            ? 'Actualisation en cours'
            : status === 'done'
            ? 'Actualisé'
            : undefined
        }
        className="pointer-events-none absolute top-0 left-1/2 z-20 will-change-transform"
        style={{
          opacity: 0,
          transform: 'translate3d(-50%, -24px, 0) scale(0.78)',
        }}
      >
        <div className="w-11 h-11 rounded-full bg-[var(--ios-surface-elevated,#ffffff)] border border-[var(--ios-border,rgba(24,23,21,0.10))] shadow-[0_10px_28px_rgba(0,0,0,0.16)] flex items-center justify-center">
          {status === 'done' ? (
            <Check className="w-5 h-5 text-emerald-500 stroke-[2.75]" />
          ) : status === 'refreshing' ? (
            <svg
              viewBox="0 0 24 24"
              className="w-6 h-6 animate-spin"
              style={{ animationDuration: '0.78s' }}
              aria-hidden="true"
            >
              <circle
                cx="12"
                cy="12"
                r={CIRCLE_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                className="text-[var(--ios-fg-tertiary,rgba(24,23,21,0.22))] opacity-35"
              />
              <circle
                cx="12"
                cy="12"
                r={CIRCLE_RADIUS}
                fill="none"
                stroke="#ea580c"
                strokeWidth="2.75"
                strokeLinecap="round"
                className="ptr-loop-arc"
              />
            </svg>
          ) : (
            <svg
              ref={pullSvgRef}
              viewBox="0 0 24 24"
              className="w-6 h-6"
              aria-hidden="true"
            >
              <circle
                cx="12"
                cy="12"
                r={CIRCLE_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                className="text-[var(--ios-fg-tertiary,rgba(24,23,21,0.22))] opacity-30"
              />
              <circle
                ref={pullArcRef}
                cx="12"
                cy="12"
                r={CIRCLE_RADIUS}
                fill="none"
                stroke="#ea580c"
                strokeWidth="2.75"
                strokeLinecap="round"
                strokeDasharray={`${0.18 * CIRCLE_CIRCUMFERENCE} ${CIRCLE_CIRCUMFERENCE}`}
                transform="rotate(-90 12 12)"
              />
              <path
                ref={pullArrowRef}
                d="M12 1.8 L14.7 4.2 L12 6.4 Z"
                fill="#ea580c"
                style={{ opacity: 0.72 }}
              />
            </svg>
          )}
        </div>
      </div>

      {/* Rubber-band pullable content container */}
      <div
        ref={contentRef}
        className="flex-1 flex flex-col will-change-transform"
      >
        {children}
      </div>
    </div>
  );
};
