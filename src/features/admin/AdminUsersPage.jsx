import { useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Shield, ShieldOff, UserCheck, UserX, X } from 'lucide-react';
import { adminService } from '../../services/adminService.js';
import { useAuth } from '../../core/auth/useAuth.js';
import { adminKeys, formatAdminTimestamp } from './adminUtils.js';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingSkeleton,
  ConfirmActionModal,
  StatusBadge,
} from './components/AdminUiPrimitives.jsx';

const STATUS_OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'deactivated', label: 'Deactivated' },
];

const ROLE_OPTIONS = [
  { value: 'all', label: 'All roles' },
  { value: 'user', label: 'User' },
  { value: 'admin', label: 'Admin' },
];

export function AdminUsersPage() {
  const queryClient = useQueryClient();
  const { user: currentUser } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [role, setRole] = useState('all');
  const [selectedUserId, setSelectedUserId] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [actionError, setActionError] = useState('');

  const filters = useMemo(
    () => ({
      search: search.trim(),
      status: status === 'all' ? null : status,
      role: role === 'all' ? null : role,
    }),
    [search, status, role],
  );

  const usersQuery = useInfiniteQuery({
    queryKey: adminKeys.users(filters),
    queryFn: ({ pageParam }) =>
      adminService.listUsers({
        search: filters.search,
        status: filters.status,
        role: filters.role,
        limit: 25,
        cursorCreatedAt: pageParam?.cursorCreatedAt ?? null,
        cursorId: pageParam?.cursorId ?? null,
      }),
    initialPageParam: null,
    getNextPageParam: (lastPage) => (lastPage?.hasMore ? lastPage.nextCursor : undefined),
  });

  const users = useMemo(
    () => (usersQuery.data?.pages || []).flatMap((p) => p?.items || []),
    [usersQuery.data],
  );

  const detailQuery = useQuery({
    queryKey: adminKeys.userDetail(selectedUserId),
    queryFn: () => adminService.getUserDetails(selectedUserId),
    enabled: Boolean(selectedUserId),
  });

  const statusMutation = useMutation({
    mutationFn: ({ targetUserId, newStatus, reason }) =>
      adminService.setAccountStatus({ targetUserId, newStatus, reason }),
    onSuccess: (_data, variables) => {
      setPendingAction(null);
      setActionError('');
      queryClient.invalidateQueries({ queryKey: adminKeys.users() });
      queryClient.invalidateQueries({ queryKey: adminKeys.userDetail(variables.targetUserId) });
      queryClient.invalidateQueries({ queryKey: adminKeys.stats() });
      queryClient.invalidateQueries({ queryKey: adminKeys.logs() });
    },
    onError: (err) => {
      setActionError(err?.message || 'Unable to update account status.');
    },
  });

  const roleMutation = useMutation({
    mutationFn: ({ targetUserId, newRole, reason }) =>
      adminService.setUserRole({ targetUserId, newRole, reason }),
    onSuccess: (_data, variables) => {
      setPendingAction(null);
      setActionError('');
      queryClient.invalidateQueries({ queryKey: adminKeys.users() });
      queryClient.invalidateQueries({ queryKey: adminKeys.userDetail(variables.targetUserId) });
      queryClient.invalidateQueries({ queryKey: adminKeys.stats() });
      queryClient.invalidateQueries({ queryKey: adminKeys.logs() });
    },
    onError: (err) => {
      setActionError(err?.message || 'Unable to update user role.');
    },
  });

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setSearch(searchInput);
  };

  const detail = detailQuery.data;
  const detailProfile = detail?.profile || detail;
  const isSelf = Boolean(detailProfile?.id && currentUser?.id && detailProfile.id === currentUser.id);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-[var(--text-primary)]">Users</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Search accounts, inspect profile details, and manage account status or admin roles.
        </p>
      </div>

      <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              if (!e.target.value) setSearch('');
            }}
            placeholder="Search username or display name..."
            aria-label="Search users"
            className="min-h-[40px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Filter by account status"
          className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 text-xs font-medium text-[var(--text-primary)]"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value)}
          aria-label="Filter by role"
          className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 text-xs font-medium text-[var(--text-primary)]"
        >
          {ROLE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="min-h-[40px] rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:opacity-90"
        >
          Search
        </button>
      </form>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2.5 lg:col-span-7">
          {usersQuery.isLoading ? (
            <AdminLoadingSkeleton rows={5} label="Loading users" />
          ) : usersQuery.error ? (
            <AdminErrorState
              message={usersQuery.error.message || 'Unable to load users.'}
              onRetry={() => usersQuery.refetch()}
            />
          ) : users.length === 0 ? (
            <AdminEmptyState title="No matching users" description="Adjust your search query or filters." />
          ) : (
            <>
              {users.map((u) => {
                const isSelected = selectedUserId === u.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setSelectedUserId(u.id)}
                    className={`flex w-full items-center justify-between gap-3 rounded-2xl border p-3.5 text-left transition ${
                      isSelected
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/10'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)] hover:border-[var(--accent-primary)]/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          @{u.username}
                        </span>
                        <StatusBadge value={u.role} />
                        <StatusBadge value={u.account_status} />
                      </div>
                      <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                        {u.full_name || 'No name set'} · Joined {formatAdminTimestamp(u.created_at)}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-[var(--accent-primary)]">
                      Inspect
                    </span>
                  </button>
                );
              })}

              {usersQuery.hasNextPage && (
                <button
                  type="button"
                  onClick={() => usersQuery.fetchNextPage()}
                  disabled={usersQuery.isFetchingNextPage}
                  className="min-h-[40px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]/40 disabled:opacity-60"
                >
                  {usersQuery.isFetchingNextPage ? 'Loading more...' : 'Load more users'}
                </button>
              )}
            </>
          )}
        </div>

        <div className="lg:col-span-5">
          {!selectedUserId ? (
            <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50 p-6 text-center text-xs text-[var(--text-muted)]">
              Select a user from the list to inspect details and moderation actions.
            </div>
          ) : detailQuery.isLoading ? (
            <AdminLoadingSkeleton rows={2} label="Loading user details" />
          ) : detailQuery.error ? (
            <AdminErrorState
              message={detailQuery.error.message || 'Unable to load user details.'}
              onRetry={() => detailQuery.refetch()}
            />
          ) : detailProfile ? (
            <div className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-base font-bold text-[var(--text-primary)]">
                      @{detailProfile.username}
                    </h3>
                    <StatusBadge value={detailProfile.role} />
                    <StatusBadge value={detailProfile.account_status} />
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    {detailProfile.full_name || 'No name set'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedUserId(null)}
                  aria-label="Close user inspector"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {detailProfile.bio && (
                <p className="rounded-xl bg-[var(--bg-primary)] p-3 text-xs text-[var(--text-secondary)]">
                  {detailProfile.bio}
                </p>
              )}

              <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
                <div className="rounded-xl bg-[var(--bg-primary)] p-2">
                  <p className="text-sm font-bold text-[var(--text-primary)]">
                    {detail.posts_count ?? detailProfile.posts_count ?? 0}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">Posts</p>
                </div>
                <div className="rounded-xl bg-[var(--bg-primary)] p-2">
                  <p className="text-sm font-bold text-[var(--text-primary)]">
                    {detail.reels_count ?? detailProfile.reels_count ?? 0}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">Reels</p>
                </div>
                <div className="rounded-xl bg-[var(--bg-primary)] p-2">
                  <p className="text-sm font-bold text-[var(--text-primary)]">
                    {detail.open_reports_against ?? 0}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">Open Reports</p>
                </div>
                <div className="rounded-xl bg-[var(--bg-primary)] p-2">
                  <p className="text-sm font-bold text-[var(--text-primary)]">
                    {detail.total_reports_against ?? 0}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">Total Reports</p>
                </div>
              </div>

              <div className="space-y-1 text-xs text-[var(--text-muted)]">
                <p>User ID: <span className="font-mono text-[var(--text-secondary)]">{detailProfile.id}</span></p>
                <p>Created: {formatAdminTimestamp(detailProfile.created_at)}</p>
                {detailProfile.is_private != null && (
                  <p>Privacy: {detailProfile.is_private ? 'Private' : 'Public'}</p>
                )}
              </div>

              <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)] pt-3">
                {detailProfile.account_status !== 'suspended' ? (
                  <button
                    type="button"
                    disabled={isSelf}
                    onClick={() => {
                      setActionError('');
                      setPendingAction({
                        type: 'status',
                        targetUserId: detailProfile.id,
                        newStatus: 'suspended',
                        title: `Suspend @${detailProfile.username}?`,
                        description: 'Suspended users cannot log in or perform authenticated actions.',
                        confirmLabel: 'Suspend User',
                        danger: true,
                      });
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--status-danger)] px-3.5 text-xs font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                    Suspend
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setActionError('');
                      setPendingAction({
                        type: 'status',
                        targetUserId: detailProfile.id,
                        newStatus: 'active',
                        title: `Activate @${detailProfile.username}?`,
                        description: 'Restores active account access for this user.',
                        confirmLabel: 'Activate User',
                        danger: false,
                      });
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:opacity-90"
                  >
                    <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Activate
                  </button>
                )}

                {detailProfile.role !== 'admin' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setActionError('');
                      setPendingAction({
                        type: 'role',
                        targetUserId: detailProfile.id,
                        newRole: 'admin',
                        title: `Promote @${detailProfile.username} to Admin?`,
                        description: 'Grants full Admin Console and moderation privileges.',
                        confirmLabel: 'Promote to Admin',
                        danger: false,
                      });
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]/40"
                  >
                    <Shield className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                    Promote to Admin
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isSelf}
                    onClick={() => {
                      setActionError('');
                      setPendingAction({
                        type: 'role',
                        targetUserId: detailProfile.id,
                        newRole: 'user',
                        title: `Demote @${detailProfile.username} to User?`,
                        description: 'Revokes Admin Console privileges. Cannot demote the last active admin.',
                        confirmLabel: 'Demote to User',
                        danger: true,
                      });
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:border-rose-500/40 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ShieldOff className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
                    Demote to User
                  </button>
                )}
              </div>
              {isSelf && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  Self-suspension and self-demotion are disabled.
                </p>
              )}
            </div>
          ) : null}
        </div>
      </div>

      <ConfirmActionModal
        open={Boolean(pendingAction)}
        title={pendingAction?.title || ''}
        description={pendingAction?.description || ''}
        confirmLabel={pendingAction?.confirmLabel || 'Confirm'}
        danger={Boolean(pendingAction?.danger)}
        requireReason
        isPending={statusMutation.isPending || roleMutation.isPending}
        error={actionError}
        onCancel={() => {
          setPendingAction(null);
          setActionError('');
        }}
        onConfirm={(reason) => {
          if (!pendingAction) return;
          if (pendingAction.type === 'status') {
            statusMutation.mutate({
              targetUserId: pendingAction.targetUserId,
              newStatus: pendingAction.newStatus,
              reason,
            });
          } else if (pendingAction.type === 'role') {
            roleMutation.mutate({
              targetUserId: pendingAction.targetUserId,
              newRole: pendingAction.newRole,
              reason,
            });
          }
        }}
      />
    </div>
  );
}
