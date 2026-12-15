import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { authService } from '../../services/authService.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

export function LoginPage() {
  const [searchParams] = useSearchParams();
  const redirectTarget = searchParams.get('redirect');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');

    if (!email.trim() || !password) {
      setError('Please enter both your email and password.');
      return;
    }

    setSubmitting(true);
    try {
      await authService.signIn({ email, password });
    } catch (err) {
      setError(err?.message || 'Unable to sign in. Please check your credentials.');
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

        <h1 className="mt-5 text-center text-xl font-bold">
          Sign in to Infinity
        </h1>
        <p className="mt-1 text-center text-sm text-[var(--text-secondary)]">
          Welcome back
        </p>

        {redirectTarget && (
          <p className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-center text-xs text-[var(--text-secondary)]">
            Sign in to Infinity to view <code className="text-[var(--text-primary)]">{redirectTarget}</code>
          </p>
        )}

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
              htmlFor="login-email"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Email
            </label>
            <input
              id="login-email"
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
            <div className="flex items-center justify-between">
              <label
                htmlFor="login-password"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                Password
              </label>
              <Link
                to={ROUTES.FORGOT_PASSWORD}
                className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <div className="relative mt-1">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] pr-11 pl-3.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute inset-y-0 right-0 inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-[var(--text-secondary)]">
          Don&apos;t have an account?{' '}
          <Link
            to={ROUTES.SIGNUP}
            className="font-semibold text-[var(--accent-primary)] hover:underline"
          >
            Sign up
          </Link>
        </p>
      </div>
    </main>
  );
}
