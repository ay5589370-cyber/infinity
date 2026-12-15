/**
 * Status bar & theme-color synchronization abstraction (Phase 1 Web meta tag; Phase 12 @capacitor/status-bar).
 */
export function syncStatusBarTheme(resolvedTheme, isMediaSurface = false) {
  if (typeof document === 'undefined') {
    return;
  }

  const effectiveColor = isMediaSurface
    ? '#000000'
    : resolvedTheme === 'light'
      ? '#FFFFFF'
      : '#09090B';

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', effectiveColor);
  }
}
