import React, { useEffect, useRef, useState, useCallback } from 'react';
import { RefreshCw, ShieldCheck, CheckCircle2, Loader2, AlertCircle } from 'lucide-react';

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement | string, params: Record<string, unknown>) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
      getResponse: (widgetId?: string) => string | undefined;
    };
  }
}

const TURNSTILE_SITE_KEY = '0x4AAAAAAGAPY5g0Xyku92xS';
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function ensureTurnstileScriptLoaded(forceReload = false): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      reject(new Error('No DOM'));
      return;
    }
    if (!forceReload && window.turnstile?.render) {
      resolve();
      return;
    }

    const existingScripts = Array.from(
      document.querySelectorAll('script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]')
    ) as HTMLScriptElement[];

    if (forceReload) {
      existingScripts.forEach((s) => s.parentNode?.removeChild(s));
    } else if (existingScripts.length > 0) {
      let elapsed = 0;
      const checkTimer = window.setInterval(() => {
        if (window.turnstile?.render) {
          window.clearInterval(checkTimer);
          resolve();
          return;
        }
        elapsed += 120;
        if (elapsed >= 6000) {
          window.clearInterval(checkTimer);
          // Script tag present in head but didn't initialize -> re-inject cleanly
          ensureTurnstileScriptLoaded(true).then(resolve).catch(reject);
        }
      }, 120);
      return;
    }

    const script = document.createElement('script');
    script.src = forceReload ? `${TURNSTILE_SCRIPT_SRC}&t=${Date.now()}` : TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile?.render) {
        resolve();
        return;
      }
      let waitMs = 0;
      const waitReady = window.setInterval(() => {
        if (window.turnstile?.render) {
          window.clearInterval(waitReady);
          resolve();
        } else {
          waitMs += 80;
          if (waitMs >= 3000) {
            window.clearInterval(waitReady);
            reject(new Error('Cloudflare Turnstile non initialisé'));
          }
        }
      }, 80);
    };
    script.onerror = () => reject(new Error('Impossible de charger Cloudflare Turnstile'));
    document.head.appendChild(script);
  });
}

interface Props {
  onTokenChange: (token: string | null) => void;
  resetSignal?: number;
  action?: string;
  verifiedHint?: string;
}

export const CloudflareTurnstileWidget: React.FC<Props> = ({
  onTokenChange,
  resetSignal = 0,
  action = 'recharge',
  verifiedHint
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  onTokenChangeRef.current = onTokenChange;

  const [mountAttempt, setMountAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'verified' | 'error'>('loading');
  const [errorText, setErrorText] = useState<string | null>(null);

  const cleanupWidget = useCallback(() => {
    if (widgetIdRef.current && window.turnstile?.remove) {
      try {
        window.turnstile.remove(widgetIdRef.current);
      } catch {
        // Ignore cleanup errors
      }
    }
    widgetIdRef.current = null;
    if (containerRef.current) {
      containerRef.current.innerHTML = '';
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;
    let initTimer: number | null = null;
    let errorRetries = 0;

    setErrorText(null);
    setStatus('loading');

    const isDarkMode =
      typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

    const renderRealTurnstile = () => {
      if (cancelled || !containerRef.current || !window.turnstile?.render) return;
      if (widgetIdRef.current) return;

      try {
        containerRef.current.innerHTML = '';
        const id = window.turnstile.render(containerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          theme: isDarkMode ? 'dark' : 'light',
          size: 'flexible',
          appearance: 'always',
          language: 'fr',
          retry: 'auto',
          'retry-interval': 4000,
          callback: (token: string) => {
            if (cancelled) return;
            setErrorText(null);
            setStatus('verified');
            onTokenChangeRef.current(token);
          },
          'before-interactive-callback': () => {
            if (cancelled) return;
            setStatus('ready');
          },
          'expired-callback': () => {
            if (cancelled) return;
            onTokenChangeRef.current(null);
            setStatus('ready');
            if (widgetIdRef.current && window.turnstile?.reset) {
              try {
                window.turnstile.reset(widgetIdRef.current);
              } catch {
                // Ignore reset error
              }
            }
          },
          'timeout-callback': () => {
            if (cancelled) return;
            onTokenChangeRef.current(null);
            setStatus('ready');
            if (widgetIdRef.current && window.turnstile?.reset) {
              try {
                window.turnstile.reset(widgetIdRef.current);
              } catch {
                // Ignore reset error
              }
            }
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            onTokenChangeRef.current(null);
            setStatus('error');
            setErrorText('Navigateur incompatible avec Cloudflare Turnstile. Ouvrez dans Safari ou Chrome.');
          },
          'error-callback': (code?: string | number) => {
            if (cancelled) return;
            onTokenChangeRef.current(null);
            const codeStr = String(code || '');
            if (errorRetries < 2 && widgetIdRef.current && window.turnstile?.reset) {
              errorRetries += 1;
              window.setTimeout(() => {
                if (cancelled || !widgetIdRef.current || !window.turnstile?.reset) return;
                try {
                  window.turnstile.reset(widgetIdRef.current);
                } catch {
                  // Ignore retry reset error
                }
              }, 800);
              return;
            }
            setStatus('error');
            setErrorText(
              codeStr === '110200'
                ? 'Domaine non autorisé pour ce widget Turnstile.'
                : `Vérification Cloudflare Turnstile interrompue${codeStr ? ` (code ${codeStr})` : ''}. Touchez Actualiser.`
            );
          }
        });

        widgetIdRef.current = id;
        setStatus((prev) => (prev === 'loading' ? 'ready' : prev));
      } catch (err) {
        console.warn('Turnstile render error:', err);
        setStatus('error');
        setErrorText('Impossible d’afficher le widget Cloudflare Turnstile. Touchez Actualiser.');
      }
    };

    initTimer = window.setTimeout(() => {
      if (cancelled) return;
      ensureTurnstileScriptLoaded(mountAttempt > 0)
        .then(() => {
          if (cancelled) return;
          rafId = window.requestAnimationFrame(() => {
            renderRealTurnstile();
          });
        })
        .catch(() => {
          if (cancelled) return;
          setStatus('error');
          setErrorText('Connexion à Cloudflare Turnstile impossible. Vérifiez internet et touchez Actualiser.');
        });
    }, mountAttempt === 0 ? 180 : 80);

    return () => {
      cancelled = true;
      if (initTimer !== null) window.clearTimeout(initTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      cleanupWidget();
    };
  }, [action, mountAttempt, cleanupWidget]);

  const lastResetSignalRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal === 0 || resetSignal === lastResetSignalRef.current) return;
    lastResetSignalRef.current = resetSignal;
    onTokenChangeRef.current(null);
    if (widgetIdRef.current && window.turnstile?.reset) {
      try {
        setStatus('ready');
        setErrorText(null);
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {
        // Fallback to clean remount
      }
    }
    cleanupWidget();
    setMountAttempt((c) => c + 1);
  }, [resetSignal, cleanupWidget]);

  const handleManualReset = () => {
    onTokenChangeRef.current(null);
    setErrorText(null);
    cleanupWidget();
    setMountAttempt((c) => c + 1);
  };

  return (
    <div className="p-2.5 sm:p-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[20px] space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {status === 'verified' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
          ) : status === 'loading' ? (
            <Loader2 className="w-4 h-4 text-[#ea580c] animate-spin flex-shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-[#ea580c] flex-shrink-0" />
          )}
          <span className="text-[13px] font-bold text-[var(--ios-fg)] truncate">
            {status === 'verified'
              ? verifiedHint || 'Sécurité Cloudflare validée'
              : 'Sécurité Cloudflare'}
          </span>
        </div>

        <button
          type="button"
          onClick={handleManualReset}
          className="touch-manipulation cursor-pointer ios-btn-spring inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[10px] bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[12px] font-semibold text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)] flex-shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Actualiser</span>
        </button>
      </div>

      {/* Vrai widget officiel Cloudflare Turnstile */}
      <div className="w-full min-h-[66px] flex items-center justify-center">
        <div ref={containerRef} className="w-full min-h-[65px]" />
      </div>

      {status === 'error' && errorText && (
        <div className="flex items-start gap-2 text-[12px] text-red-600 dark:text-red-400 px-1">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{errorText}</span>
        </div>
      )}
    </div>
  );
};
