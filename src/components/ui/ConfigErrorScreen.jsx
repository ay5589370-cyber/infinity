import { AlertTriangle } from 'lucide-react';
import { InfinityLogo } from './InfinityLogo.jsx';

export function ConfigErrorScreen({ errors = [] }) {
  return (
    <main
      role="alert"
      className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 shadow-lg">
        <div className="flex items-center justify-between">
          <InfinityLogo />
          <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500/15 px-3 py-1 text-xs font-medium text-[var(--status-danger)]">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            Configuration Error
          </span>
        </div>

        <h1 className="mt-5 text-lg font-semibold">
          Supabase Environment Not Configured
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Infinity requires valid client environment variables before starting.
          Copy <code className="text-[var(--text-primary)]">.env.example</code>{' '}
          to <code className="text-[var(--text-primary)]">.env.local</code> and
          set your project URL and publishable key.
        </p>

        {errors.length > 0 && (
          <ul className="mt-4 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 text-xs text-[var(--status-danger)]">
            {errors.map((err) => (
              <li key={err}>• {err}</li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
