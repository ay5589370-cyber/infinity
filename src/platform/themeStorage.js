import { DEFAULT_THEME, THEME_STORAGE_KEY } from '../config/constants.js';

const VALID_MODES = new Set(['dark', 'light', 'system']);

/**
 * Platform-abstracted theme persistence.
 * Phase 1 uses localStorage on Web; Phase 12 bridges @capacitor/preferences on Android.
 */
export const themeStorage = {
  getThemePreference() {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      return saved && VALID_MODES.has(saved) ? saved : DEFAULT_THEME;
    } catch {
      return DEFAULT_THEME;
    }
  },

  setThemePreference(mode) {
    const next = VALID_MODES.has(mode) ? mode : DEFAULT_THEME;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota / private-mode write errors
    }
    return next;
  },

  resolveTheme(mode) {
    if (mode === 'system') {
      const prefersDark =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      return prefersDark ? 'dark' : 'light';
    }
    return mode === 'light' ? 'light' : 'dark';
  },
};
