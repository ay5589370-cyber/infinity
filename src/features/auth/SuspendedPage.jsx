import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../../core/auth/useAuth.js';
import { profileService } from '../../services/profileService.js';

export function SuspendedPage() {
  const { isDeactivated, refreshProfile, signOut } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleReactivate = async () => {
    setError('');
    setSubmitting(true);
    try {
      await profileService.reactivateOwnAccount();
      await refreshProfile();
    } catch (err) {
      setError(err?.message || 'Unable to reactivate account.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 text-center text-[var(--text-primary)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 shadow-xl">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-500/15 text-[var(--status-danger)]">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </div>

        <h1 className="mt-4 text-xl font-bold">
          {isDeactivated ? 'Account Deactivated' : 'Account Suspended'}
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          {isDeactivated
            ? 'Your Infinity profile is currently deactivated and hidden from other users. You can reactivate it at any time.'
            : 'Your Infinity account has been suspended for violating community guidelines. Contact support if you believe this is a mistake.'}
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-red-500/10 px-3 py-2 text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        <div className="mt-6 space-y-2.5">
          {isDeactivated && (
            <button
              type="button"
              disabled={submitting}
              onClick={handleReactivate}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {submitting ? 'Reactivating...' : 'Reactivate Account'}
            </button>
          )}
          <button
            type="button"
            onClick={() => signOut()}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
          >
            Sign Out
          </button>
        </div>
      </div>
    </main>
  );
}
