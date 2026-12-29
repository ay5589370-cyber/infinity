import { useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { adminService } from '../../services/adminService.js';
import { adminKeys, formatAdminTimestamp, formatEnumLabel } from './adminUtils.js';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingSkeleton,
  StatusBadge,
} from './components/AdminUiPrimitives.jsx';

const ACTION_FILTERS = [
  { value: 'all', label: 'All actions' },
  { value: 'suspend_user', label: 'Suspend user' },
  { value: 'reactivate_user', label: 'Reactivate user' },
  { value: 'grant_admin', label: 'Grant admin' },
  { value: 'revoke_admin', label: 'Revoke admin' },
  { value: 'remove_content', label: 'Remove content' },
  { value: 'restore_content', label: 'Restore content' },
  { value: 'review_report', label: 'Review report' },
  { value: 'resolve_report', label: 'Resolve report' },
  { value: 'dismiss_report', label: 'Dismiss report' },
  { value: 'update_platform_setting', label: 'Update platform setting' },
];

const TARGET_FILTERS = [
  { value: 'all', label: 'All targets' },
  { value: 'user', label: 'User' },
  { value: 'post', label: 'Post' },
  { value: 'reel', label: 'Reel' },
  { value: 'story', label: 'Story' },
  { value: 'comment', label: 'Comment' },
  { value: 'report', label: 'Report' },
  { value: 'platform_setting', label: 'Platform setting' },
];

export function AdminLogsPage() {
  const [actionFilter, setActionFilter] = useState('all');
  const [targetFilter, setTargetFilter] = useState('all');

  const filters = useMemo(
    () => ({
      action: actionFilter === 'all' ? null : actionFilter,
      targetType: targetFilter === 'all' ? null : targetFilter,
    }),
    [actionFilter, targetFilter],
  );

  const logsQuery = useInfiniteQuery({
    queryKey: adminKeys.logs(filters),
    queryFn: ({ pageParam }) =>
      adminService.listModerationLogs({
        action: filters.action,
        targetType: filters.targetType,
        limit: 30,
        cursorCreatedAt: pageParam?.cursorCreatedAt ?? null,
        cursorId: pageParam?.cursorId ?? null,
      }),
    initialPageParam: null,
    getNextPageParam: (lastPage) => (lastPage?.hasMore ? lastPage.nextCursor : undefined),
  });

  const logs = useMemo(
    () => (logsQuery.data?.pages || []).flatMap((p) => p?.items || []),
    [logsQuery.data],
  );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-[var(--text-primary)]">Moderation Logs</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Immutable, read-only audit trail of all administrative actions.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <select
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          aria-label="Filter logs by action"
          className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 text-xs font-medium text-[var(--text-primary)]"
        >
          {ACTION_FILTERS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          value={targetFilter}
          onChange={(e) => setTargetFilter(e.target.value)}
          aria-label="Filter logs by target type"
          className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 text-xs font-medium text-[var(--text-primary)]"
        >
          {TARGET_FILTERS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {logsQuery.isLoading ? (
        <AdminLoadingSkeleton rows={5} label="Loading moderation logs" />
      ) : logsQuery.error ? (
        <AdminErrorState
          message={logsQuery.error.message || 'Unable to load moderation logs.'}
          onRetry={() => logsQuery.refetch()}
        />
      ) : logs.length === 0 ? (
        <AdminEmptyState title="No moderation logs" description="No audit events match the selected filters." />
      ) : (
        <div className="space-y-2.5">
          {logs.map((log) => (
            <div
              key={log.id}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge value={log.action} />
                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-0.5 text-[11px] font-semibold uppercase text-[var(--text-secondary)]">
                    {log.target_type}
                  </span>
                  <span className="font-mono text-xs text-[var(--text-muted)]">{log.target_id}</span>
                </div>
                <span className="text-xs text-[var(--text-muted)]">
                  {formatAdminTimestamp(log.created_at)}
                </span>
              </div>

              <div className="mt-2 space-y-1 text-xs text-[var(--text-secondary)]">
                <p>
                  Admin:{' '}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {log.admin_username ? `@${log.admin_username}` : log.admin_id}
                  </span>
                </p>
                {log.reason && (
                  <p>
                    Reason: <span className="text-[var(--text-primary)]">{log.reason}</span>
                  </p>
                )}
                {log.metadata && Object.keys(log.metadata).length > 0 && (
                  <p className="font-mono text-[11px] text-[var(--text-muted)]">
                    {formatEnumLabel(log.action)} · {JSON.stringify(log.metadata)}
                  </p>
                )}
              </div>
            </div>
          ))}

          {logsQuery.hasNextPage && (
            <button
              type="button"
              onClick={() => logsQuery.fetchNextPage()}
              disabled={logsQuery.isFetchingNextPage}
              className="min-h-[40px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]/40 disabled:opacity-60"
            >
              {logsQuery.isFetchingNextPage ? 'Loading more...' : 'Load more logs'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
