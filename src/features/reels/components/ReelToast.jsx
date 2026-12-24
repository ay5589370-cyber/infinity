import { X } from 'lucide-react';

export function ReelToast({ toast, onDismiss }) {
  if (!toast?.message) return null;

  const toneClass =
    toast.type === 'error'
      ? 'border-red-500/40 bg-red-950/90 text-red-100'
      : 'border-emerald-500/40 bg-emerald-950/90 text-emerald-100';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed top-4 right-4 left-4 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium shadow-xl backdrop-blur-md ${toneClass}`}
    >
      <span>{toast.message}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-white/10"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
