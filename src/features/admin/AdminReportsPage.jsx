import { useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Eye, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { adminService } from '../../services/adminService.js';
import { adminKeys, formatAdminTimestamp, formatEnumLabel } from './adminUtils.js';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingSkeleton,
  ConfirmActionModal,
  StatusBadge,
} from './components/AdminUiPrimitives.jsx';

const REPORT_STATUS_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'under_review', label: 'Under review' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'dismissed', label: 'Dismissed' },
];

const TARGET_TYPE_FILTERS = [
  { value: 'all', label: 'All targets' },
  { value: 'user', label: 'User' },
  { value: 'post', label: 'Post' },
  { value: 'reel', label: 'Reel' },
  { value: 'story', label: 'Story' },
  { value: 'comment', label: 'Comment' },
];

const RESOLUTION_ACTIONS = [
  { value: 'none', label: 'No report-level action (none)' },
];

const CONTENT_TARGET_TYPES = new Set(['post', 'reel', 'story', 'comment']);

export function AdminReportsPage() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState('all');
  const [targetTypeFilter, setTargetTypeFilter] = useState('all');
  const [resolveModal, setResolveModal] = useState(null);
  const [resolutionAction, setResolutionAction] = useState('none');
  const [moderatorNotes, setModeratorNotes] = useState('');
  const [resolveError, setResolveError] = useState('');
  const [contentModal, setContentModal] = useState(null);
  const [contentError, setContentError] = useState('');

  const filters = useMemo(
    () => ({
      status: statusFilter === 'all' ? null : statusFilter,
      targetType: targetTypeFilter === 'all' ? null : targetTypeFilter,
    }),
    [statusFilter, targetTypeFilter],
  );

  const reportsQuery = useInfiniteQuery({
    queryKey: adminKeys.reports(filters),
    queryFn: ({ pageParam }) =>
      adminService.listReports({
        status: filters.status,
        targetType: filters.targetType,
        limit: 25,
        cursorCreatedAt: pageParam?.cursorCreatedAt ?? null,
        cursorId: pageParam?.cursorId ?? null,
      }),
    initialPageParam: null,
    getNextPageParam: (lastPage) => (lastPage?.hasMore ? lastPage.nextCursor : undefined),
  });

  const reports = useMemo(
    () => (reportsQuery.data?.pages || []).flatMap((p) => p?.items || []),
    [reportsQuery.data],
  );

  const resolveMutation = useMutation({
    mutationFn: ({ reportId, status, action, notes }) =>
      adminService.resolveReport({
        reportId,
        status,
        resolutionAction: action,
        moderatorNotes: notes,
      }),
    onSuccess: () => {
      setResolveModal(null);
      setModeratorNotes('');
      setResolveError('');
      queryClient.invalidateQueries({ queryKey: adminKeys.reports() });
      queryClient.invalidateQueries({ queryKey: adminKeys.stats() });
      queryClient.invalidateQueries({ queryKey: adminKeys.logs() });
    },
    onError: (err) => {
      setResolveError(err?.message || 'Unable to update report.');
    },
  });

  const contentMutation = useMutation({
    mutationFn: ({ targetType, targetId, action, reason }) =>
      adminService.moderateContent({ targetType, targetId, action, reason }),
    onSuccess: () => {
      setContentModal(null);
      setContentError('');
      queryClient.invalidateQueries({ queryKey: adminKeys.reports() });
      queryClient.invalidateQueries({ queryKey: adminKeys.logs() });
      queryClient.invalidateQueries({ queryKey: adminKeys.stats() });
    },
    onError: (err) => {
      setContentError(err?.message || 'Unable to moderate content.');
    },
  });

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-[var(--text-primary)]">Reports & Moderation</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Triage user reports and remove or restore reported posts, reels, stories, and comments.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter reports by status"
          className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 text-xs font-medium text-[var(--text-primary)]"
        >
          {REPORT_STATUS_FILTERS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          value={targetTypeFilter}
          onChange={(e) => setTargetTypeFilter(e.target.value)}
          aria-label="Filter reports by target type"
          className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 text-xs font-medium text-[var(--text-primary)]"
        >
          {TARGET_TYPE_FILTERS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {reportsQuery.isLoading ? (
        <AdminLoadingSkeleton rows={4} label="Loading reports" />
      ) : reportsQuery.error ? (
        <AdminErrorState
          message={reportsQuery.error.message || 'Unable to load reports.'}
          onRetry={() => reportsQuery.refetch()}
        />
      ) : reports.length === 0 ? (
        <AdminEmptyState title="No reports found" description="No reports match the selected filters." />
      ) : (
        <div className="space-y-3">
          {reports.map((report) => {
            const isContentTarget = CONTENT_TARGET_TYPES.has(report.target_type);
            const canReview = report.status === 'pending';
            const canFinalize = report.status === 'pending' || report.status === 'under_review';
            return (
              <div
                key={report.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge value={report.status} />
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-0.5 text-[11px] font-semibold uppercase text-[var(--text-secondary)]">
                      {report.target_type}
                    </span>
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {formatEnumLabel(report.reason)}
                    </span>
                  </div>
                  <span className="text-xs text-[var(--text-muted)]">
                    {formatAdminTimestamp(report.created_at)}
                  </span>
                </div>

                <div className="mt-2 space-y-1 text-xs text-[var(--text-secondary)]">
                  <p>
                    Target ID: <span className="font-mono">{report.target_id}</span>
                  </p>
                  <p>
                    Reporter:{' '}
                    <span className="font-medium text-[var(--text-primary)]">
                      {report.reporter_username
                        ? report.reporter_id
                          ? `@${report.reporter_username}`
                          : report.reporter_username
                        : report.reporter_id || 'Deleted user'}
                    </span>
                  </p>
                  {report.details && (
                    <p className="rounded-xl bg-[var(--bg-primary)] p-2.5 text-[var(--text-secondary)]">
                      {report.details}
                    </p>
                  )}
                  {report.moderator_notes && (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      Moderator notes: {report.moderator_notes}
                    </p>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap gap-2 border-t border-[var(--border-subtle)] pt-3">
                  {canReview && (
                    <button
                      type="button"
                      disabled={resolveMutation.isPending}
                      onClick={() => {
                        setResolveError('');
                        resolveMutation.mutate({
                          reportId: report.id,
                          status: 'under_review',
                          action: 'none',
                          notes: null,
                        });
                      }}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-60"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      Mark Under Review
                    </button>
                  )}

                  {canFinalize && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setResolveError('');
                          setResolutionAction('none');
                          setModeratorNotes('');
                          setResolveModal({ report, nextStatus: 'resolved' });
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white hover:opacity-90"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Resolve
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResolveError('');
                          setResolutionAction('none');
                          setModeratorNotes('');
                          setResolveModal({ report, nextStatus: 'dismissed' });
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Dismiss
                      </button>
                    </>
                  )}

                  {isContentTarget && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setContentError('');
                          setContentModal({
                            targetType: report.target_type,
                            targetId: report.target_id,
                            action: 'remove',
                            title: `Remove ${report.target_type}?`,
                            description: 'Hides this content from users via admin moderation.',
                            confirmLabel: 'Remove Content',
                            danger: true,
                          });
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--status-danger)] px-3 text-xs font-semibold text-white hover:opacity-90"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Remove Content
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setContentError('');
                          setContentModal({
                            targetType: report.target_type,
                            targetId: report.target_id,
                            action: 'restore',
                            title: `Restore ${report.target_type}?`,
                            description: 'Restores previously admin-removed content.',
                            confirmLabel: 'Restore Content',
                            danger: false,
                          });
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]/40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        Restore Content
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {reportsQuery.hasNextPage && (
            <button
              type="button"
              onClick={() => reportsQuery.fetchNextPage()}
              disabled={reportsQuery.isFetchingNextPage}
              className="min-h-[40px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]/40 disabled:opacity-60"
            >
              {reportsQuery.isFetchingNextPage ? 'Loading more...' : 'Load more reports'}
            </button>
          )}
        </div>
      )}

      {resolveModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="resolve-report-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 shadow-2xl">
            <h3 id="resolve-report-title" className="text-base font-bold text-[var(--text-primary)]">
              {resolveModal.nextStatus === 'resolved' ? 'Resolve Report' : 'Dismiss Report'}
            </h3>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Target: {resolveModal.report.target_type} ({resolveModal.report.target_id})
            </p>

            <div className="mt-4 space-y-3">
              {resolveModal.nextStatus === 'resolved' && (
                <div>
                  <label
                    htmlFor="resolution-action-select"
                    className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Resolution action
                  </label>
                  <select
                    id="resolution-action-select"
                    value={resolutionAction}
                    onChange={(e) => setResolutionAction(e.target.value)}
                    className="min-h-[40px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-xs text-[var(--text-primary)]"
                  >
                    {RESOLUTION_ACTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label
                  htmlFor="moderator-notes-input"
                  className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Moderator notes (optional)
                </label>
                <textarea
                  id="moderator-notes-input"
                  rows={3}
                  value={moderatorNotes}
                  onChange={(e) => setModeratorNotes(e.target.value)}
                  placeholder="Add context for the audit log..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>

              {resolveError && (
                <p role="alert" className="text-xs font-medium text-[var(--status-danger)]">
                  {resolveError}
                </p>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={resolveMutation.isPending}
                onClick={() => {
                  setResolveModal(null);
                  setResolveError('');
                }}
                className="min-h-[38px] rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resolveMutation.isPending}
                onClick={() => {
                  resolveMutation.mutate({
                    reportId: resolveModal.report.id,
                    status: resolveModal.nextStatus,
                    action: resolveModal.nextStatus === 'dismissed' ? 'dismissed' : resolutionAction,
                    notes: moderatorNotes.trim() || null,
                  });
                }}
                className="min-h-[38px] rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {resolveMutation.isPending
                  ? 'Saving...'
                  : resolveModal.nextStatus === 'resolved'
                    ? 'Confirm Resolve'
                    : 'Confirm Dismiss'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(contentModal)}
        title={contentModal?.title || ''}
        description={contentModal?.description || ''}
        confirmLabel={contentModal?.confirmLabel || 'Confirm'}
        danger={Boolean(contentModal?.danger)}
        requireReason
        isPending={contentMutation.isPending}
        error={contentError}
        onCancel={() => {
          setContentModal(null);
          setContentError('');
        }}
        onConfirm={(reason) => {
          if (!contentModal) return;
          contentMutation.mutate({
            targetType: contentModal.targetType,
            targetId: contentModal.targetId,
            action: contentModal.action,
            reason,
          });
        }}
      />
    </div>
  );
}
