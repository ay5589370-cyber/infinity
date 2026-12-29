import { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { formatEnumLabel } from '../adminUtils.js';

const BADGE_TONES = {
  active: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  resolved: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  suspended: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  removed_by_admin: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  deleted_by_admin: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  pending: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  under_review: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  admin: 'border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]',
  dismissed: 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-muted)]',
  deactivated: 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-muted)]',
  user: 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)]',
};

export function StatusBadge({ value }) {
  const tone = BADGE_TONES[value] || 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)]';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize ${tone}`}
    >
      {formatEnumLabel(value)}
    </span>
  );
}

export function AdminLoadingSkeleton({ rows = 4, label = 'Loading admin data' }) {
  return (
    <div className="space-y-2.5" aria-label={label}>
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="h-16 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]"
        />
      ))}
    </div>
  );
}

export function AdminEmptyState({ title = 'No items found', description = 'Try adjusting your filters.' }) {
  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center">
      <p className="text-sm font-semibold text-[var(--text-primary)]">{title}</p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">{description}</p>
    </div>
  );
}

export function AdminErrorState({ message = 'Unable to load data.', onRetry }) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-3 rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-5 text-center"
    >
      <p className="text-xs font-medium text-[var(--status-danger)]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]/40"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry
        </button>
      )}
    </div>
  );
}

export function ConfirmActionModal({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  danger = false,
  requireReason = true,
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Enter moderation reason...',
  initialReason = '',
  isPending = false,
  error = '',
  onCancel,
  onConfirm,
}) {
  const [reason, setReason] = useState(initialReason);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (open) {
      setReason(initialReason);
      setLocalError('');
    }
  }, [open, initialReason]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !isPending) onCancel?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isPending, onCancel]);

  if (!open) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmed = reason.trim();
    if (requireReason && !trimmed) {
      setLocalError(`${reasonLabel} is required.`);
      return;
    }
    if (trimmed.length > 1000) {
      setLocalError(`${reasonLabel} must be 1000 characters or fewer.`);
      return;
    }
    setLocalError('');
    onConfirm?.(trimmed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 shadow-xl"
      >
        <div className="flex items-start gap-2.5">
          {danger && (
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--status-danger)]"
              aria-hidden="true"
            />
          )}
          <div>
            <h2 className="text-base font-bold text-[var(--text-primary)]">{title}</h2>
            {description && (
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{description}</p>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="admin-confirm-reason"
            className="block text-xs font-semibold text-[var(--text-secondary)]"
          >
            {reasonLabel} {requireReason ? '(required)' : '(optional)'}
          </label>
          <textarea
            id="admin-confirm-reason"
            rows={3}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={reasonPlaceholder}
            disabled={isPending}
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>

        {(localError || error) && (
          <p role="alert" className="text-xs text-[var(--status-danger)]">
            {localError || error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={isPending}
            onClick={onCancel}
            className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending}
            className={`min-h-[40px] rounded-xl px-4 text-xs font-semibold text-white disabled:opacity-50 ${
              danger
                ? 'bg-[var(--status-danger)] hover:opacity-90'
                : 'bg-[var(--accent-primary)] hover:opacity-90'
            }`}
          >
            {isPending ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
