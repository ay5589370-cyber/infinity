import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  BadgeCheck,
  Bookmark,
  Film,
  Flag,
  Grid3X3,
  Lock,
  MessageCircle,
  Settings,
  Shield,
  ShieldOff,
  UserPlus,
} from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import { profileService } from '../../services/profileService.js';
import { messagingService } from '../../services/messagingService.js';
import { ReportModal } from '../reports/ReportModal.jsx';
import { ConfirmActionDialog } from '../social/components/ConfirmActionDialog.jsx';
import { FollowButton } from '../social/components/FollowButton.jsx';
import { useRelationship } from '../social/hooks/useRelationship.js';
import { ProfileMediaGrid } from './components/ProfileMediaGrid.jsx';

function sanitizeWebsiteUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function ProfilePage({ isOwn = false }) {
  const { username } = useParams();
  const navigate = useNavigate();
  const { profile: ownProfile, isAdmin } = useAuth();
  const [viewedProfile, setViewedProfile] = useState(null);
  const [loading, setLoading] = useState(!isOwn);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('posts');
  const [showBlockConfirm, setShowBlockConfirm] = useState(false);
  const [justBlockedUsername, setJustBlockedUsername] = useState('');
  const [startingMessage, setStartingMessage] = useState(false);
  const [messageError, setMessageError] = useState('');
  const profileReqSeqRef = useRef(0);

  const isViewingSelf =
    isOwn ||
    (username &&
      ownProfile?.username &&
      username.trim().toLowerCase() === ownProfile.username.toLowerCase());

  const loadOtherProfile = useCallback(
    async ({ background = false } = {}) => {
      const seq = ++profileReqSeqRef.current;

      if (!username || isViewingSelf) {
        setViewedProfile(null);
        setLoading(false);
        setError('');
        return;
      }

      if (!background) {
        setViewedProfile(null);
        setLoading(true);
        setError('');
      }

      try {
        const result = await profileService.getProfileByUsername(username);
        if (seq !== profileReqSeqRef.current) return;
        setViewedProfile(result);
      } catch (err) {
        if (seq !== profileReqSeqRef.current) return;
        if (!background) {
          setError(err?.message || 'Unable to load profile.');
        }
      } finally {
        if (!background && seq === profileReqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [username, isViewingSelf]
  );

  const refreshViewedProfile = useCallback(
    () => loadOtherProfile({ background: true }),
    [loadOtherProfile]
  );

  const [showReportModal, setShowReportModal] = useState(false);

  useEffect(() => {
    setJustBlockedUsername('');
    setShowBlockConfirm(false);
    setShowReportModal(false);
    loadOtherProfile();
  }, [loadOtherProfile]);

  const targetProfile = isViewingSelf ? ownProfile : viewedProfile;
  const relationshipState = useRelationship(
    isViewingSelf ? null : targetProfile,
    { onMutated: refreshViewedProfile }
  );

  if (loading) {
    return (
      <div
        role="status"
        aria-label="Loading profile"
        className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5"
      >
        <div className="flex items-center gap-4">
          <div className="h-20 w-20 animate-pulse rounded-full bg-[var(--bg-elevated)]" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-36 animate-pulse rounded bg-[var(--bg-elevated)]" />
            <div className="h-3 w-24 animate-pulse rounded bg-[var(--bg-elevated)]" />
          </div>
        </div>
        <div className="h-3 w-2/3 animate-pulse rounded bg-[var(--bg-elevated)]" />
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-[var(--status-danger)]/40 bg-[var(--bg-secondary)] p-6 text-center"
      >
        <p className="text-sm font-medium text-[var(--status-danger)]">
          {error}
        </p>
        <button
          type="button"
          onClick={loadOtherProfile}
          className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
        >
          Try Again
        </button>
      </div>
    );
  }

  if (!targetProfile) {
    if (justBlockedUsername) {
      return (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-8 text-center">
          <h1 className="text-lg font-bold text-[var(--text-primary)]">
            You blocked @{justBlockedUsername}
          </h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            They can no longer find your profile, follow you, or view your content.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              to={ROUTES.BLOCKED_USERS}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-xs font-semibold text-[var(--text-primary)]"
            >
              Manage Blocked Users
            </Link>
            <Link
              to={ROUTES.EXPLORE}
              className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white"
            >
              Back to Explore
            </Link>
          </div>
        </div>
      );
    }

    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-8 text-center">
        <h1 className="text-lg font-bold text-[var(--text-primary)]">
          Profile Unavailable
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          This account may not exist or is currently unavailable.
        </p>
      </div>
    );
  }

  const avatarUrl = profileService.getAvatarUrl(
    targetProfile.avatar_path,
    targetProfile.avatar_bucket
  );
  const canViewSocialLists =
    isViewingSelf ||
    !targetProfile.is_private ||
    relationshipState.relationship.isFollowing;
  const safeWebsite = sanitizeWebsiteUrl(targetProfile.website);
  const initials = (
    targetProfile.full_name ||
    targetProfile.username ||
    'I'
  )
    .charAt(0)
    .toUpperCase();

  const tabs = isViewingSelf
    ? [
        { id: 'posts', label: 'Posts', icon: Grid3X3 },
        { id: 'reels', label: 'Reels', icon: Film },
        { id: 'saved', label: 'Saved', icon: Bookmark },
      ]
    : [
        { id: 'posts', label: 'Posts', icon: Grid3X3 },
        { id: 'reels', label: 'Reels', icon: Film },
      ];

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4">
            <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)]">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={`${targetProfile.username} avatar`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-2xl font-bold text-[var(--text-primary)]">
                  {initials}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-lg font-bold text-[var(--text-primary)] sm:text-xl">
                  @{targetProfile.username}
                </h1>
                {targetProfile.is_verified && (
                  <BadgeCheck
                    className="h-4 w-4 shrink-0 text-[var(--accent-primary)] sm:h-5 sm:w-5"
                    aria-label="Verified"
                  />
                )}
                {targetProfile.is_private && (
                  <Lock
                    className="h-4 w-4 shrink-0 text-[var(--text-secondary)]"
                    aria-label="Private account"
                  />
                )}
                {!isViewingSelf && relationshipState.relationship.isFollowedBy && (
                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                    Follows you
                  </span>
                )}
              </div>
              {targetProfile.full_name && (
                <p className="truncate text-sm text-[var(--text-secondary)] sm:hidden">
                  {targetProfile.full_name}
                </p>
              )}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="grid grid-cols-4 gap-2 text-center sm:text-left">
              <div>
                <p className="text-base font-bold text-[var(--text-primary)]">
                  {targetProfile.posts_count ?? 0}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">Posts</p>
              </div>
              <div>
                <p className="text-base font-bold text-[var(--text-primary)]">
                  {targetProfile.reels_count ?? 0}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">Reels</p>
              </div>
              {canViewSocialLists ? (
                <Link
                  to={`/u/${encodeURIComponent(targetProfile.username)}/followers`}
                  className="rounded-lg transition hover:opacity-80 focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                >
                  <p className="text-base font-bold text-[var(--text-primary)]">
                    {targetProfile.followers_count ?? 0}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Followers
                  </p>
                </Link>
              ) : (
                <div>
                  <p className="text-base font-bold text-[var(--text-primary)]">
                    {targetProfile.followers_count ?? 0}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Followers
                  </p>
                </div>
              )}
              {canViewSocialLists ? (
                <Link
                  to={`/u/${encodeURIComponent(targetProfile.username)}/following`}
                  className="rounded-lg transition hover:opacity-80 focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                >
                  <p className="text-base font-bold text-[var(--text-primary)]">
                    {targetProfile.following_count ?? 0}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Following
                  </p>
                </Link>
              ) : (
                <div>
                  <p className="text-base font-bold text-[var(--text-primary)]">
                    {targetProfile.following_count ?? 0}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Following
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {(targetProfile.full_name || targetProfile.bio || safeWebsite) && (
          <div className="mt-4 space-y-1 text-sm">
            {targetProfile.full_name && (
              <p className="hidden font-semibold text-[var(--text-primary)] sm:block">
                {targetProfile.full_name}
              </p>
            )}
            {targetProfile.bio && (
              <p className="whitespace-pre-line text-[var(--text-primary)]">
                {targetProfile.bio}
              </p>
            )}
            {safeWebsite && (
              <a
                href={safeWebsite}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block text-xs font-medium text-[var(--accent-primary)] hover:underline"
              >
                {safeWebsite}
              </a>
            )}
          </div>
        )}

        {!isViewingSelf && relationshipState.relationship.hasIncomingRequest && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3">
            <p className="text-xs font-medium text-[var(--text-primary)]">
              @{targetProfile.username} wants to follow you
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={relationshipState.isSubmitting}
                onClick={() => relationshipState.respondIncoming('accept')}
                className="min-h-[44px] rounded-xl bg-[var(--accent-primary)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                Confirm
              </button>
              <button
                type="button"
                disabled={relationshipState.isSubmitting}
                onClick={() => relationshipState.respondIncoming('reject')}
                className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-60"
              >
                Reject
              </button>
            </div>
          </div>
        )}

        {!isViewingSelf && relationshipState.error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 px-4 py-2.5 text-xs text-[var(--status-danger)]"
          >
            {relationshipState.error}
          </div>
        )}

        <div className="mt-5 flex flex-wrap gap-2">
          {isViewingSelf ? (
            <>
              <Link
                to={ROUTES.PROFILE_EDIT}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] sm:flex-initial"
              >
                Edit Profile
              </Link>
              <Link
                to={ROUTES.FOLLOW_REQUESTS}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span>Follow Requests</span>
              </Link>
              <Link
                to={ROUTES.SETTINGS}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] sm:flex-initial"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
                <span>Settings</span>
              </Link>
              {isAdmin && (
                <Link
                  to={ROUTES.ADMIN}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/10 px-4 text-xs font-semibold text-[var(--accent-primary)]"
                >
                  <Shield className="h-4 w-4" aria-hidden="true" />
                  <span>Admin</span>
                </Link>
              )}
            </>
          ) : (
            <>
              <FollowButton
                targetProfile={targetProfile}
                relationshipState={relationshipState}
              />
              {!relationshipState.relationship.isBlockedByMe && (
                <>
                  {relationshipState.relationship.isFollowing &&
                    relationshipState.relationship.isFollowedBy && (
                      <button
                        type="button"
                        disabled={startingMessage || relationshipState.isSubmitting}
                        onClick={async () => {
                          if (startingMessage) return;
                          setStartingMessage(true);
                          setMessageError('');
                          try {
                            const convId = await messagingService.getOrCreateConversation(
                              targetProfile.id
                            );
                            navigate(`${ROUTES.MESSAGES}/${encodeURIComponent(convId)}`);
                          } catch (err) {
                            setMessageError(
                              err?.message || 'Unable to start conversation.'
                            );
                            setStartingMessage(false);
                          }
                        }}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] disabled:opacity-60"
                      >
                        <MessageCircle className="h-4 w-4" aria-hidden="true" />
                        <span>{startingMessage ? 'Opening...' : 'Message'}</span>
                      </button>
                    )}
                  <button
                    type="button"
                    disabled={relationshipState.isSubmitting}
                    onClick={() => setShowBlockConfirm(true)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--status-danger)] hover:text-[var(--status-danger)] disabled:opacity-60"
                  >
                    <ShieldOff className="h-4 w-4" aria-hidden="true" />
                    <span>Block</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowReportModal(true)}
                    aria-label="Report user"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-amber-500/50 hover:text-amber-300"
                  >
                    <Flag className="h-4 w-4" aria-hidden="true" />
                    <span>Report</span>
                  </button>
                </>
              )}
              {messageError && (
                <p
                  role="alert"
                  className="w-full text-xs text-[var(--status-danger)]"
                >
                  {messageError}
                </p>
              )}
            </>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
        <div
          role="tablist"
          aria-label="Profile content sections"
          className="grid border-b border-[var(--border-subtle)]"
          style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`flex min-h-[44px] items-center justify-center gap-2 border-b-2 text-xs font-semibold transition-colors ${
                  selected
                    ? 'border-[var(--accent-primary)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {!canViewSocialLists ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              This Account Is Private
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Follow @{targetProfile.username} to see their posts and reels.
            </p>
          </div>
        ) : (
          <ProfileMediaGrid
            targetUserId={targetProfile.id}
            activeTab={activeTab}
            isOwn={Boolean(isViewingSelf)}
          />
        )}
      </section>

      <ConfirmActionDialog
        open={showBlockConfirm}
        title={`Block @${targetProfile.username}?`}
        description="They will be removed from your followers, you will unfollow them, and they won't be able to view your profile."
        confirmLabel="Block"
        confirmTone="danger"
        isBusy={relationshipState.isSubmitting}
        onCancel={() => setShowBlockConfirm(false)}
        onConfirm={async () => {
          const blockedUsername = targetProfile.username;
          const ok = await relationshipState.block();
          setShowBlockConfirm(false);
          if (ok) {
            setJustBlockedUsername(blockedUsername);
          }
        }}
      />

      <ReportModal
        open={showReportModal}
        targetType="user"
        targetId={targetProfile.id}
        targetLabel={`@${targetProfile.username}`}
        onClose={() => setShowReportModal(false)}
      />
    </div>
  );
}
