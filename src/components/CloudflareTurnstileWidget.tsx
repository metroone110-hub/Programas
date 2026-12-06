import React, { useEffect, useRef, useState, useCallback } from 'react';
import { RefreshCw, ShieldCheck, CheckCircle2, Loader2, Check, AlertCircle } from 'lucide-react';
import { fetchServerSecurityChallenge } from '../services/dexpayPayment';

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

function isStandalonePwaEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const iosStandalone = Boolean((window.navigator as any)?.standalone);
    const displayStandalone = Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches);
    const webviewUa = /wv\)|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent || '');
    return iosStandalone || displayStandalone || webviewUa;
  } catch {
    return false;
  }
}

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
      const existing = existingScripts[0];
      if (window.turnstile?.render) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Script error')), { once: true });
      setTimeout(() => {
        if (window.turnstile?.render) resolve();
      }, 250);
      return;
    }

    const script = document.createElement('script');
    script.src = forceReload ? `${TURNSTILE_SCRIPT_SRC}&t=${Date.now()}` : TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Impossible de charger Turnstile'));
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
  const [status, setStatus] = useState<
    'loading' | 'ready' | 'verified' | 'fallback_prompt' | 'fallback_checking' | 'fallback_verified' | 'expired'
  >('loading');
  const [fallbackError, setFallbackError] = useState<string | null>(null);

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

  const switchToInteractiveCheckbox = useCallback(() => {
    cleanupWidget();
    onTokenChangeRef.current(null);
    setFallbackError(null);
    setStatus('fallback_prompt');
  }, [cleanupWidget]);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | null = null;
    let fallbackTimer: number | null = null;
    let delayTimer: number | null = null;
    let attempts = 0;
    let resolvedViaTurnstile = false;

    setFallbackError(null);
    setStatus('loading');

    const isDarkMode =
      typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
    const inPwa = isStandalonePwaEnvironment();

    const triggerInteractiveFallback = () => {
      if (cancelled || resolvedViaTurnstile) return;
      switchToInteractiveCheckbox();
    };

    // Si Turnstile échoue (code 600010 en PWA iOS) ou reste bloqué > 4.5s / 6.5s,
    // afficher une vraie case à cocher interactive que l'étudiant doit cocher avant de payer.
    fallbackTimer = window.setTimeout(triggerInteractiveFallback, inPwa ? 4500 : 6500);

    const mountWidget = () => {
      if (cancelled || !containerRef.current || !window.turnstile?.render) return false;
      if (widgetIdRef.current) return true;

      try {
        containerRef.current.innerHTML = '';
        const id = window.turnstile.render(containerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          theme: isDarkMode ? 'dark' : 'light',
          size: 'normal',
          appearance: 'always',
          language: 'fr',
          callback: (token: string) => {
            if (cancelled) return;
            resolvedViaTurnstile = true;
            if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
            setStatus('verified');
            onTokenChangeRef.current(token);
          },
          'before-interactive-callback': () => {
            if (cancelled) return;
            if (fallbackTimer !== null) {
              window.clearTimeout(fallbackTimer);
              fallbackTimer = window.setTimeout(triggerInteractiveFallback, 25000);
            }
            setStatus('ready');
          },
          'expired-callback': () => {
            if (cancelled) return;
            resolvedViaTurnstile = false;
            switchToInteractiveCheckbox();
          },
          'timeout-callback': () => {
            if (cancelled) return;
            resolvedViaTurnstile = false;
            switchToInteractiveCheckbox();
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            switchToInteractiveCheckbox();
          },
          'error-callback': (code?: string | number) => {
            if (cancelled) return;
            console.warn('Turnstile error-callback, switching to interactive checkbox:', code);
            switchToInteractiveCheckbox();
          }
        });

        widgetIdRef.current = id;
        setStatus((prev) => (prev === 'loading' ? 'ready' : prev));
        return true;
      } catch (err) {
        console.warn('Turnstile render error, switching to interactive checkbox:', err);
        switchToInteractiveCheckbox();
        return true;
      }
    };

    delayTimer = window.setTimeout(() => {
      if (cancelled) return;
      ensureTurnstileScriptLoaded(mountAttempt > 0).catch(() => {});

      if (!mountWidget()) {
        pollTimer = window.setInterval(() => {
          attempts += 1;
          if (attempts === 12 && !window.turnstile?.render) {
            ensureTurnstileScriptLoaded(true).catch(() => {});
          }
          if (mountWidget()) {
            if (pollTimer !== null) {
              window.clearInterval(pollTimer);
              pollTimer = null;
            }
          } else if (attempts >= 35) {
            if (pollTimer !== null) {
              window.clearInterval(pollTimer);
              pollTimer = null;
            }
            triggerInteractiveFallback();
          }
        }, 150);
      }
    }, mountAttempt === 0 ? 320 : 100);

    return () => {
      cancelled = true;
      if (delayTimer !== null) window.clearTimeout(delayTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      cleanupWidget();
    };
  }, [action, mountAttempt, cleanupWidget, switchToInteractiveCheckbox]);

  const lastResetSignalRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal === 0 || resetSignal === lastResetSignalRef.current) return;
    lastResetSignalRef.current = resetSignal;
    onTokenChangeRef.current(null);
    setMountAttempt((c) => c + 1);
  }, [resetSignal]);

  const handleManualReset = () => {
    onTokenChangeRef.current(null);
    setFallbackError(null);
    cleanupWidget();
    setMountAttempt((c) => c + 1);
  };

  const handleTapInteractiveCheckbox = async () => {
    if (status === 'fallback_checking' || status === 'fallback_verified') return;
    setFallbackError(null);
    setStatus('fallback_checking');
    const tok = await fetchServerSecurityChallenge(action);
    if (tok) {
      setStatus('fallback_verified');
      onTokenChangeRef.current(tok);
    } else {
      setStatus('fallback_prompt');
      setFallbackError('Connexion lente ou instable. Touchez à nouveau pour valider.');
      onTokenChangeRef.current(null);
    }
  };

  const isSuccess = status === 'verified' || status === 'fallback_verified';
  const showInteractiveBox =
    status === 'fallback_prompt' || status === 'fallback_checking' || status === 'fallback_verified';

  return (
    <div className="p-3 sm:p-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[20px] space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isSuccess ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
          ) : status === 'loading' || status === 'ready' || status === 'fallback_checking' ? (
            <Loader2 className="w-4 h-4 text-[#ea580c] animate-spin flex-shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-[#ea580c] flex-shrink-0" />
          )}
          <span className="text-[13px] font-bold text-[var(--ios-fg)] truncate">
            {isSuccess
              ? 'Vérification de sécurité validée'
              : 'Vérification de sécurité'}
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

      {showInteractiveBox ? (
        <div className="space-y-2">
          <button
            type="button"
            role="checkbox"
            aria-checked={status === 'fallback_verified'}
            onClick={handleTapInteractiveCheckbox}
            className={`touch-manipulation cursor-pointer w-full px-3.5 py-3 rounded-[14px] border flex items-center justify-between gap-3 transition-colors ${
              status === 'fallback_verified'
                ? 'bg-emerald-500/10 border-emerald-500/35'
                : 'bg-[var(--ios-surface)] border-[var(--ios-border)] hover:border-[#ea580c]/50'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`w-6 h-6 rounded-[7px] border-2 flex items-center justify-center flex-shrink-0 transition-colors ${
                  status === 'fallback_verified'
                    ? 'bg-emerald-500 border-emerald-500 text-white'
                    : status === 'fallback_checking'
                    ? 'border-[#ea580c] bg-[#ea580c]/10 text-[#ea580c]'
                    : 'bg-[var(--ios-bg)] border-[var(--ios-fg-secondary)] text-transparent'
                }`}
              >
                {status === 'fallback_checking' ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#ea580c]" />
                ) : (
                  <Check className="w-4 h-4 stroke-[3]" />
                )}
              </span>
              <div className="text-left min-w-0">
                <span className="block text-[14px] font-bold text-[var(--ios-fg)] leading-tight">
                  {status === 'fallback_verified'
                    ? 'Succès — vous êtes vérifié'
                    : status === 'fallback_checking'
                    ? 'Vérification en cours...'
                    : 'Vérifier que vous êtes humain'}
                </span>
                <span className="block text-[11px] text-[var(--ios-fg-secondary)] mt-0.5">
                  {status === 'fallback_verified'
                    ? verifiedHint ||
                      (action === 'login'
                        ? 'Vous pouvez maintenant vous connecter'
                        : action === 'register'
                        ? 'Vous pouvez maintenant créer votre compte'
                        : action === 'recovery'
                        ? 'Vous pouvez maintenant continuer'
                        : 'Vous pouvez maintenant payer')
                    : 'Cochez cette case avant de continuer'}
                </span>
              </div>
            </div>

            <div className="flex flex-col items-end flex-shrink-0 text-right">
              <ShieldCheck className="w-5 h-5 text-[#ea580c]" />
              <span className="text-[9px] font-bold text-[var(--ios-fg-secondary)] uppercase tracking-wider mt-0.5">
                Sécurité
              </span>
            </div>
          </button>

          {fallbackError && (
            <div className="flex items-start gap-2 text-[12px] text-red-600 dark:text-red-400">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>{fallbackError}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="w-full overflow-x-auto flex justify-center">
          <div ref={containerRef} className="block w-[300px] min-h-[65px]" />
        </div>
      )}
    </div>
  );
};
