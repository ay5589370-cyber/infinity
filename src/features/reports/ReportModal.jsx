import { useEffect, useState } from 'react';
import { Flag, X } from 'lucide-react';
import { adminService } from '../../services/adminService.js';
import { REPORT_REASONS } from '../admin/adminUtils.js';

export function ReportModal({
  open,
  targetType,
  targetId,
  targetLabel = 'content',
  onClose,
  onSubmitted,
}) {
  const [reason, setReason] = useState('spam');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('spam');
      setDetails('');
      setError('');
      setSubmitted(false);
    }
  }, [open, targetType, targetId]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === 'Escape' && !submitting) onClose?.();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, submitting, onClose]);

  if (!open || !targetType || !targetId) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (details.trim().length > 1000) {
      setError('Details must be 1000 characters or fewer.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const reportId = await adminService.submitReport({
        targetType,
        targetId,
        reason,
        details: details.trim(),
      });
      setSubmitted(true);
      onSubmitted?.(reportId);
    } catch (err) {
      setError(err?.message || 'Unable to submit report.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Report ${targetLabel}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 text-[var(--text-primary)] shadow-xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <h2 className="text-base font-bold">Report {targetLabel}</h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close report dialog"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {submitted ? (
          <div className="space-y-4">
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-300">
              Thank you. Your report has been submitted for review.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="report-reason-select"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                Reason
              </label>
              <select
                id="report-reason-select"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={submitting}
                className="min-h-[42px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {REPORT_REASONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="report-details-input"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                Additional details (optional)
              </label>
              <textarea
                id="report-details-input"
                rows={3}
                maxLength={1000}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                disabled={submitting}
                placeholder="Provide context for moderators..."
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>

            {error && (
              <p role="alert" className="text-xs text-[var(--status-danger)]">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-[40px] rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white disabled:opacity-50"
              >
                {submitting ? 'Submitting...' : 'Submit Report'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
