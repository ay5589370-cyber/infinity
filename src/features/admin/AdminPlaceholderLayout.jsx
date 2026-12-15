import { Link, NavLink, Outlet } from 'react-router-dom';
import { ArrowLeft, Shield } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';

const ADMIN_TABS = [
  { label: 'Overview', to: ROUTES.ADMIN, end: true },
  { label: 'Users', to: ROUTES.ADMIN_USERS },
  { label: 'Reports', to: ROUTES.ADMIN_REPORTS },
  { label: 'Logs', to: ROUTES.ADMIN_LOGS },
  { label: 'Settings', to: ROUTES.ADMIN_SETTINGS },
];

export function AdminPlaceholderLayout() {
  return (
    <div className="min-h-[100dvh] bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <header className="safe-top border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Shield
              className="h-5 w-5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span className="text-sm font-bold">
              Infinity Admin Console (UI Placeholder)
            </span>
          </div>
          <Link
            to={ROUTES.HOME}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to App
          </Link>
        </div>
        <nav
          aria-label="Admin sections"
          className="mx-auto flex max-w-5xl gap-2 overflow-x-auto px-4 pb-3"
        >
          {ADMIN_TABS.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              className={({ isActive }) =>
                `inline-flex min-h-[44px] shrink-0 items-center rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                  isActive
                    ? 'bg-[var(--accent-primary)] text-white'
                    : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`
              }
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-4">
        <Outlet />
      </main>
    </div>
  );
}
