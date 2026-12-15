import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { authService } from '../../services/authService.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

export function SignupPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [pendingVerification, setPendingVerification] = useState(false);
  const [resendMessage, setResendMessage] = useState('');

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setResendMessage('');

    if (!email.trim()) {
      setError('Email is required.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const data = await authService.signUp({ email, password });
      if (!data.session) {
        setPendingVerification(true);
      }
    } catch (err) {
      setError(err?.message || 'Unable to create account.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError('');
    setResendMessage('');
    try {
      await authService.resendVerificationEmail(email);
      setResendMessage('Verification email sent. Check your inbox.');
    } catch (err) {
      setError(err?.message || 'Could not resend verification email.');
    }
  };

  if (pendingVerification) {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]">
        <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]">
            <MailCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold">Verify your email</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            We sent a verification link to{' '}
            <span className="font-medium text-[var(--text-primary)]">{email}</span>.
            Confirm your email to complete profile onboarding.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-red-500/10 px-3 py-2 text-xs text-[var(--status-danger)]"
            >
              {error}
            </div>
          )}

          {resendMessage && (
            <div
              role="status"
              className="mt-4 rounded-xl border border-[var(--status-success)]/40 bg-green-500/10 px-3 py-2 text-xs text-[var(--status-success)]"
            >
              {resendMessage}
            </div>
          )}

          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              onClick={handleResend}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-sm font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
            >
              Resend Verification Email
            </button>
            <Link
              to={ROUTES.LOGIN}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--accent-hover)]"
            >
              Back to Sign In
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 shadow-xl">
        <div className="flex justify-center">
          <InfinityLogo />
        </div>

        <h1 className="mt-5 text-center text-xl font-bold">
          Create an Infinity Account
        </h1>
        <p className="mt-1 text-center text-sm text-[var(--text-secondary)]">
          Join the short-form video community
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-3.5" noValidate>
          <div>
            <label
              htmlFor="signup-email"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Email
            </label>
            <input
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60"
            />
          </div>

          <div>
            <label
              htmlFor="signup-password"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Password (min 8 characters)
            </label>
            <input
              id="signup-password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Create a strong password"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60"
            />
          </div>

          <div>
            <label
              htmlFor="signup-confirm"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Confirm Password
            </label>
            <input
              id="signup-confirm"
              type="password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {submitting ? 'Creating account...' : 'Sign Up'}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-[var(--text-secondary)]">
          Already have an account?{' '}
          <Link
            to={ROUTES.LOGIN}
            className="font-semibold text-[var(--accent-primary)] hover:underline"
          >
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
