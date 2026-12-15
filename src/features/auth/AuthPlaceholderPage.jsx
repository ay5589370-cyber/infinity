import { Link, useSearchParams } from 'react-router-dom';
import { ROUTES } from '../../config/constants.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

export function AuthPlaceholderPage({ title, description }) {
  const [searchParams] = useSearchParams();
  const redirectTarget = searchParams.get('redirect');

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6">
        <div className="flex justify-center">
          <InfinityLogo />
        </div>
        <h1 className="mt-5 text-center text-xl font-bold">{title}</h1>
        <p className="mt-2 text-center text-sm text-[var(--text-secondary)]">
          {description}
        </p>
        {redirectTarget && (
          <p className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-center text-xs text-[var(--text-secondary)]">
            Redirect after login: <code>{redirectTarget}</code>
          </p>
        )}
        <div className="mt-6 flex flex-col gap-2">
          <Link
            to={ROUTES.HOME}
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent-hover)]"
          >
            Back to Infinity Shell
          </Link>
        </div>
      </div>
    </main>
  );
}
