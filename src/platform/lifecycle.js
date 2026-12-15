/**
 * Platform lifecycle & back-navigation abstraction stub (Phase 1 Web baseline; Phase 12 Capacitor App hooks).
 */
export function registerBackHandler(handler) {
  if (typeof window === 'undefined' || typeof handler !== 'function') {
    return () => {};
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      handler();
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
