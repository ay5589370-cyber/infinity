import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ROUTES } from '../../config/constants.js';
import { authService } from '../../services/authService.js';
import { useAuth } from '../../core/auth/useAuth.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const { isAuthenticated, isLoading } = useAuth();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');

    if (password.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await authService.updatePassword(password);
      setSuccess(true);
      setTimeout(() => navigate(ROUTES.HOME, { replace: true }), 1000);
    } catch (err) {
      setError(err?.message || 'Could not update password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 shadow-xl">
        <div className="flex justify-center">
          <InfinityLogo />
        </div>
        <h1 className="mt-5 text-center text-xl font-bold">Reset Password</h1>
        <p className="mt-1 text-center text-sm text-[var(--text-secondary)]">
          Choose a new password for your Infinity account.
        </p>

        {!isLoading && !isAuthenticated && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-warning)]/40 bg-amber-500/10 p-3 text-center text-xs text-[var(--status-warning)]"
          >
            Open the recovery link sent to your email to verify your session, or{' '}
            <Link to={ROUTES.FORGOT_PASSWORD} className="underline">
              request a new link
            </Link>
            .
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        {success ? (
          <div
            role="status"
            className="mt-5 rounded-xl border border-[var(--status-success)]/40 bg-green-500/10 p-4 text-center text-xs text-[var(--status-success)]"
          >
            Password updated successfully. Redirecting...
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-3.5" noValidate>
            <div>
              <label
                htmlFor="reset-password"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                New Password
              </label>
              <input
                id="reset-password"
                type="password"
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label
                htmlFor="reset-confirm"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                Confirm New Password
              </label>
              <input
                id="reset-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)]"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || !isAuthenticated}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {submitting ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
