/**
 * Platform detection helpers (Phase 1 web baseline; Capacitor native wiring in Phase 12).
 */
export function isNativePlatform() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform()
  );
}

export function getPlatformName() {
  if (
    typeof window !== 'undefined' &&
    window.Capacitor &&
    typeof window.Capacitor.getPlatform === 'function'
  ) {
    return window.Capacitor.getPlatform();
  }
  return 'web';
}
