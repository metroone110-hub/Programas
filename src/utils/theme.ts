export type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'programas_theme_mode';
export const THEME_CHANGE_EVENT = 'programas:theme-change';

export function getSystemPreferredTheme(): ThemeMode {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getSavedTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // Ignore storage error
  }
  return getSystemPreferredTheme();
}

export function applyTheme(mode: ThemeMode, persist = true): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (mode === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.setAttribute('data-theme', mode);
    root.style.colorScheme = mode;

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', mode === 'dark' ? '#000000' : '#f2f2f7');
    }
  }

  if (persist && typeof window !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore storage error
    }
    window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_CHANGE_EVENT, { detail: mode }));
  }
}

export function toggleThemeMode(current?: ThemeMode): ThemeMode {
  const base = current || getSavedTheme();
  const next: ThemeMode = base === 'dark' ? 'light' : 'dark';
  applyTheme(next, true);
  return next;
}
