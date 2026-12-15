import { useEffect, useMemo, useState } from 'react';
import { themeStorage } from '../../platform/themeStorage.js';
import { syncStatusBarTheme } from '../../platform/statusBar.js';
import { ThemeContext } from './useTheme.js';

export function ThemeProvider({ children }) {
  const [themeMode, setThemeModeState] = useState(() =>
    themeStorage.getThemePreference()
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => themeStorage.resolveTheme('system') === 'dark'
  );

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return undefined;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event) => {
      setSystemPrefersDark(event.matches);
    };

    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  const resolvedTheme = useMemo(() => {
    if (themeMode === 'system') {
      return systemPrefersDark ? 'dark' : 'light';
    }
    return themeMode === 'light' ? 'light' : 'dark';
  }, [themeMode, systemPrefersDark]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.style.colorScheme = resolvedTheme;
    syncStatusBarTheme(resolvedTheme, false);
  }, [resolvedTheme]);

  const setThemeMode = (nextMode) => {
    const saved = themeStorage.setThemePreference(nextMode);
    setThemeModeState(saved);
  };

  const value = useMemo(
    () => ({
      themeMode,
      resolvedTheme,
      setThemeMode,
      toggleTheme: () =>
        setThemeMode(resolvedTheme === 'dark' ? 'light' : 'dark'),
    }),
    [themeMode, resolvedTheme]
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}
