import { UserRelationshipCard } from './UserRelationshipCard.jsx';

/**
 * Renders an incoming or outgoing follow request row with action controls.
 */
export function FollowRequestCard({
  request,
  isProcessing = false,
  onAccept,
  onReject,
  onCancel,
}) {
  if (!request?.profile) return null;

  const isIncoming = request.direction !== 'outgoing';

  const actionControls = isIncoming ? (
    <div className="flex items-center gap-2">
      <button
        type="button"
        disabled={isProcessing}
        onClick={() => onAccept(request.id)}
        className="min-h-[44px] rounded-xl bg-[var(--accent-primary)] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-60"
      >
        {isProcessing ? 'Working...' : 'Confirm'}
      </button>
      <button
        type="button"
        disabled={isProcessing}
        onClick={() => onReject(request.id)}
        className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--text-secondary)] disabled:opacity-60"
      >
        Reject
      </button>
    </div>
  ) : (
    <button
      type="button"
      disabled={isProcessing}
      onClick={() => onCancel(request.id, request.targetId)}
      className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60"
    >
      {isProcessing ? 'Cancelling...' : 'Cancel'}
    </button>
  );

  return (
    <UserRelationshipCard
      profile={request.profile}
      subtitle={
        request.profile.full_name ||
        (isIncoming ? 'Requested to follow you' : 'Pending approval')
      }
      action={actionControls}
    />
  );
}
