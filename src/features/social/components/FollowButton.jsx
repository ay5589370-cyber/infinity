import { useRelationship } from '../hooks/useRelationship.js';

function ControlledFollowButton({
  targetProfile,
  relationshipState,
  size = 'md',
}) {
  const {
    relationship,
    isLoading,
    isSubmitting,
    followOrRequest,
    unfollow,
    cancelRequest,
    unblock,
  } = relationshipState;

  if (!targetProfile || relationship.isSelf) {
    return null;
  }

  const sizeClass =
    size === 'sm'
      ? 'min-h-[44px] px-3.5 py-2 text-xs'
      : 'min-h-[44px] px-4 py-2 text-sm';

  if (isLoading) {
    return (
      <button
        type="button"
        disabled
        className={`${sizeClass} rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-semibold text-[var(--text-secondary)] opacity-70`}
      >
        Loading...
      </button>
    );
  }

  if (relationship.isBlockedByMe) {
    return (
      <button
        type="button"
        disabled={isSubmitting}
        onClick={unblock}
        className={`${sizeClass} rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 font-semibold text-[var(--status-danger)] transition hover:bg-[var(--status-danger)]/20 disabled:opacity-60`}
      >
        {isSubmitting ? 'Updating...' : 'Unblock'}
      </button>
    );
  }

  if (relationship.isFollowing) {
    return (
      <button
        type="button"
        disabled={isSubmitting}
        onClick={unfollow}
        className={`${sizeClass} rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)] transition hover:border-[var(--text-secondary)] disabled:opacity-60`}
      >
        {isSubmitting ? 'Updating...' : 'Following'}
      </button>
    );
  }

  if (relationship.hasOutgoingRequest) {
    return (
      <button
        type="button"
        disabled={isSubmitting}
        onClick={cancelRequest}
        className={`${sizeClass} rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60`}
      >
        {isSubmitting ? 'Cancelling...' : 'Requested'}
      </button>
    );
  }

  const label = relationship.isFollowedBy ? 'Follow back' : 'Follow';

  return (
    <button
      type="button"
      disabled={isSubmitting}
      onClick={followOrRequest}
      className={`${sizeClass} rounded-xl bg-[var(--accent-primary)] font-semibold text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-60`}
    >
      {isSubmitting ? 'Sending...' : label}
    </button>
  );
}

function SelfContainedFollowButton({ targetProfile, size, onMutated }) {
  const relationshipState = useRelationship(targetProfile, { onMutated });
  return (
    <div className="flex flex-col items-end gap-1">
      <ControlledFollowButton
        targetProfile={targetProfile}
        relationshipState={relationshipState}
        size={size}
      />
      {relationshipState.error && (
        <span role="alert" className="text-[11px] text-[var(--status-danger)]">
          {relationshipState.error}
        </span>
      )}
    </div>
  );
}

/**
 * Displays and manages Follow, Follow back, Requested, Following, and Unblock actions.
 */
export function FollowButton({
  targetProfile,
  relationshipState = null,
  size = 'md',
  onMutated,
}) {
  if (relationshipState) {
    return (
      <ControlledFollowButton
        targetProfile={targetProfile}
        relationshipState={relationshipState}
        size={size}
      />
    );
  }

  return (
    <SelfContainedFollowButton
      targetProfile={targetProfile}
      size={size}
      onMutated={onMutated}
    />
  );
}
