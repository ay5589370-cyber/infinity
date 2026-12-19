import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../../core/auth/useAuth.js';
import { profileService } from '../../../services/profileService.js';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog.jsx';
import { FollowButton } from '../components/FollowButton.jsx';
import {
  UserListSkeleton,
  UserRelationshipCard,
} from '../components/UserRelationshipCard.jsx';
import { useFollowers, useFollowing } from '../hooks/useFollowLists.js';
import { useRelationship } from '../hooks/useRelationship.js';

function FollowListView({ mode }) {
  const { username } = useParams();
  const { user, profile: viewerProfile } = useAuth();
  const isFollowersMode = mode === 'followers';

  const [targetProfile, setTargetProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState('');
  const [confirmTarget, setConfirmTarget] = useState(null);
  const profileReqSeqRef = useRef(0);

  const loadTargetProfile = useCallback(async () => {
    const seq = ++profileReqSeqRef.current;
    setTargetProfile(null);
    setProfileLoading(true);
    setProfileError('');
    try {
      const clean = (username || '').trim().toLowerCase();
      if (
        viewerProfile &&
        viewerProfile.username?.toLowerCase() === clean
      ) {
        if (seq !== profileReqSeqRef.current) return;
        setTargetProfile(viewerProfile);
        return;
      }
      const data = await profileService.getProfileByUsername(clean);
      if (seq !== profileReqSeqRef.current) return;
      setTargetProfile(data);
    } catch (err) {
      if (seq !== profileReqSeqRef.current) return;
      setProfileError(err.message || 'Unable to load profile.');
      setTargetProfile(null);
    } finally {
      if (seq === profileReqSeqRef.current) {
        setProfileLoading(false);
      }
    }
  }, [username, viewerProfile]);

  useEffect(() => {
    loadTargetProfile();
  }, [loadTargetProfile]);

  const isOwnList = Boolean(
    targetProfile?.id && user?.id && targetProfile.id === user.id
  );
  const { relationship, isLoading: relationshipLoading } =
    useRelationship(targetProfile);

  const canViewList = Boolean(
    targetProfile &&
      (isOwnList || !targetProfile.is_private || relationship.isFollowing)
  );

  const followersList = useFollowers(targetProfile?.id, {
    enabled: isFollowersMode && canViewList,
  });
  const followingList = useFollowing(targetProfile?.id, {
    enabled: !isFollowersMode && canViewList,
  });
  const activeList = isFollowersMode ? followersList : followingList;

  const pageTitle = isFollowersMode ? 'Followers' : 'Following';

  if (profileLoading) {
    return (
      <section className="space-y-4">
        <div className="h-7 w-40 animate-pulse rounded bg-[var(--bg-elevated)]" />
        <UserListSkeleton count={4} />
      </section>
    );
  }

  if (profileError) {
    return (
      <section className="rounded-2xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 p-6 text-center">
        <h1 className="text-lg font-semibold text-[var(--text-primary)]">
          Could Not Load {pageTitle}
        </h1>
        <p className="mt-2 text-sm text-[var(--status-danger)]">
          {profileError}
        </p>
        <button
          type="button"
          onClick={loadTargetProfile}
          className="mt-4 min-h-[44px] rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white"
        >
          Retry
        </button>
      </section>
    );
  }

  if (!targetProfile) {
    return (
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center">
        <h1 className="text-lg font-semibold text-[var(--text-primary)]">
          Profile Unavailable
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          This account may not exist, may be deactivated, or is unavailable to you.
        </p>
      </section>
    );
  }

  const showPrivacyGate =
    !isOwnList &&
    targetProfile.is_private &&
    !relationshipLoading &&
    !relationship.isFollowing;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)]">
            {pageTitle}
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            <Link
              to={`/u/${encodeURIComponent(targetProfile.username)}`}
              className="font-medium text-[var(--accent-primary)] hover:underline"
            >
              @{targetProfile.username}
            </Link>
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            to={`/u/${encodeURIComponent(targetProfile.username)}/followers`}
            className={`min-h-[44px] rounded-xl px-3.5 py-2.5 text-xs font-semibold transition ${
              isFollowersMode
                ? 'bg-[var(--accent-primary)] text-white'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            }`}
          >
            Followers
          </Link>
          <Link
            to={`/u/${encodeURIComponent(targetProfile.username)}/following`}
            className={`min-h-[44px] rounded-xl px-3.5 py-2.5 text-xs font-semibold transition ${
              !isFollowersMode
                ? 'bg-[var(--accent-primary)] text-white'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            }`}
          >
            Following
          </Link>
        </div>
      </header>

      {isFollowersMode && followersList.actionError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 px-4 py-3 text-sm text-[var(--status-danger)]"
        >
          {followersList.actionError}
        </div>
      )}

      {showPrivacyGate ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            This Account Is Private
          </h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
            Follow @{targetProfile.username} and get approved to view their{' '}
            {pageTitle.toLowerCase()}.
          </p>
          <Link
            to={`/u/${encodeURIComponent(targetProfile.username)}`}
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white"
          >
            Back to Profile
          </Link>
        </div>
      ) : activeList.isLoading || (targetProfile.is_private && relationshipLoading) ? (
        <UserListSkeleton count={4} />
      ) : activeList.error ? (
        <div className="rounded-2xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 p-5 text-center">
          <p className="text-sm text-[var(--status-danger)]">
            {activeList.error}
          </p>
          <button
            type="button"
            onClick={activeList.reload}
            className="mt-3 min-h-[44px] rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : activeList.items.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-8 text-center">
          <p className="text-base font-semibold text-[var(--text-primary)]">
            {isFollowersMode ? 'No followers yet' : 'Not following anyone yet'}
          </p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {isFollowersMode
              ? `Accounts that follow @${targetProfile.username} will appear here.`
              : `Accounts followed by @${targetProfile.username} will appear here.`}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {activeList.items.map((entry) => {
            const canRemoveFollower =
              isFollowersMode && isOwnList && entry.profile?.id !== user?.id;

            return (
              <UserRelationshipCard
                key={entry.followId || entry.profile.id}
                profile={entry.profile}
                action={
                  canRemoveFollower ? (
                    <button
                      type="button"
                      disabled={followersList.removingUserId === entry.profile.id}
                      onClick={() => setConfirmTarget(entry.profile)}
                      className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--status-danger)] hover:text-[var(--status-danger)] disabled:opacity-60"
                    >
                      {followersList.removingUserId === entry.profile.id
                        ? 'Removing...'
                        : 'Remove'}
                    </button>
                  ) : (
                    <FollowButton targetProfile={entry.profile} size="sm" />
                  )
                }
              />
            );
          })}

          {(activeList.hasMore || activeList.loadMoreError) && (
            <div className="space-y-2 pt-2 text-center">
              {activeList.loadMoreError && (
                <p role="alert" className="text-xs text-[var(--status-danger)]">
                  {activeList.loadMoreError}
                </p>
              )}
              {activeList.hasMore && (
                <button
                  type="button"
                  disabled={activeList.isLoadingMore}
                  onClick={activeList.loadMore}
                  className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-5 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition hover:border-[var(--text-secondary)] disabled:opacity-60"
                >
                  {activeList.isLoadingMore ? 'Loading more...' : 'Load more'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(confirmTarget)}
        title={
          confirmTarget
            ? `Remove @${confirmTarget.username}?`
            : 'Remove follower?'
        }
        description="Infinity won't notify them that they were removed from your followers."
        confirmLabel="Remove"
        confirmTone="danger"
        isBusy={
          Boolean(confirmTarget) &&
          followersList.removingUserId === confirmTarget.id
        }
        onCancel={() => setConfirmTarget(null)}
        onConfirm={async () => {
          if (!confirmTarget) return;
          const ok = await followersList.removeFollower(confirmTarget.id);
          if (ok) {
            setConfirmTarget(null);
          }
        }}
      />
    </section>
  );
}

/**
 * Displays a profile's paginated followers list.
 */
export function FollowersPage() {
  return <FollowListView mode="followers" />;
}

/**
 * Displays a profile's paginated following list.
 */
export function FollowingPage() {
  return <FollowListView mode="following" />;
}
