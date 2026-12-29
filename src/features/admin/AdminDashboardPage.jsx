import { createElement } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Flag,
  RefreshCw,
  ShieldCheck,
  Sliders,
  UserCheck,
  Users,
  UserX,
} from 'lucide-react';
import { adminService } from '../../services/adminService.js';
import { adminKeys } from './adminUtils.js';
import { AdminErrorState, AdminLoadingSkeleton } from './components/AdminUiPrimitives.jsx';

const STAT_CARDS = [
  { key: 'total_users', label: 'Total Users', icon: Users, accent: 'text-[var(--text-primary)]' },
  { key: 'active_users', label: 'Active Users', icon: UserCheck, accent: 'text-emerald-300' },
  { key: 'suspended_users', label: 'Suspended Users', icon: UserX, accent: 'text-rose-300' },
  { key: 'active_admins', label: 'Active Admins', icon: ShieldCheck, accent: 'text-[var(--accent-primary)]' },
  { key: 'pending_reports', label: 'Pending Reports', icon: Flag, accent: 'text-amber-300' },
  { key: 'under_review_reports', label: 'Under Review', icon: AlertTriangle, accent: 'text-sky-300' },
  { key: 'moderation_actions_24h', label: 'Actions (24h)', icon: Activity, accent: 'text-purple-300' },
];

const QUICK_LINKS = [
  { to: '/admin/users', title: 'Manage Users', description: 'Search accounts, inspect profiles, suspend/activate, or manage admin roles.', icon: Users },
  { to: '/admin/reports', title: 'Review Reports', description: 'Triage pending abuse reports and moderate reported posts, reels, stories, or comments.', icon: Flag },
  { to: '/admin/logs', title: 'Moderation Logs', description: 'Inspect the immutable audit trail of admin actions.', icon: Activity },
  { to: '/admin/settings', title: 'Platform Settings', description: 'Update active post image limits and rate-limit thresholds.', icon: Sliders },
];

export function AdminDashboardPage() {
  const {
    data: stats,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: adminKeys.stats(),
    queryFn: () => adminService.getDashboardStats(),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-primary)]">Overview</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Live platform user, moderation queue, and 24-hour audit metrics.
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3.5 text-xs font-semibold text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/40 hover:text-[var(--text-primary)] disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {isLoading ? (
        <AdminLoadingSkeleton rows={3} label="Loading dashboard stats" />
      ) : error ? (
        <AdminErrorState message={error.message || 'Failed to load dashboard stats.'} onRetry={() => refetch()} />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {STAT_CARDS.map(({ key, label, icon, accent }) => (
            <div
              key={key}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">{label}</span>
                {createElement(icon, { className: `h-4 w-4 ${accent}`, 'aria-hidden': 'true' })}
              </div>
              <p className={`mt-2 text-2xl font-bold tabular-nums ${accent}`}>
                {stats?.[key] ?? 0}
              </p>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {QUICK_LINKS.map(({ to, title, description, icon }) => (
          <Link
            key={to}
            to={to}
            className="group flex items-start gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4 transition hover:border-[var(--accent-primary)]/40"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-primary)] text-[var(--accent-primary)]">
              {createElement(icon, { className: 'h-4 w-4', 'aria-hidden': 'true' })}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent-primary)]">
                {title}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{description}</p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
