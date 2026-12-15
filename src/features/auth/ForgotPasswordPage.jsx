import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ROUTES } from '../../config/constants.js';
import { authService } from '../../services/authService.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');

    if (!email.trim()) {
      setError('Please enter your account email.');
      return;
    }

    setSubmitting(true);
    try {
      await authService.requestPasswordReset(email);
      setSent(true);
    } catch (err) {
      setError(err?.message || 'Unable to send password reset email.');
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
        <h1 className="mt-5 text-center text-xl font-bold">Forgot Password</h1>
        <p className="mt-1 text-center text-sm text-[var(--text-secondary)]">
          We&apos;ll send a recovery link to your email.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        {sent ? (
          <div
            role="status"
            className="mt-5 rounded-xl border border-[var(--status-success)]/40 bg-green-500/10 p-4 text-center text-xs text-[var(--status-success)]"
          >
            If an account matches <strong>{email}</strong>, a password reset link
            has been sent.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-3.5" noValidate>
            <div>
              <label
                htmlFor="forgot-email"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)]"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {submitting ? 'Sending...' : 'Send Reset Link'}
            </button>
          </form>
        )}

        <p className="mt-5 text-center text-xs text-[var(--text-secondary)]">
          <Link
            to={ROUTES.LOGIN}
            className="font-semibold text-[var(--accent-primary)] hover:underline"
          >
            Back to Sign In
          </Link>
        </p>
      </div>
    </main>
  );
}
