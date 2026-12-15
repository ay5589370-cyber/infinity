import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  BadgeCheck,
  Bookmark,
  Film,
  Grid3X3,
  Lock,
  Settings,
  Shield,
} from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import { profileService } from '../../services/profileService.js';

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
  const { profile: ownProfile, isAdmin } = useAuth();
  const [viewedProfile, setViewedProfile] = useState(null);
  const [loading, setLoading] = useState(!isOwn);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('posts');

  const isViewingSelf =
    isOwn ||
    (username &&
      ownProfile?.username &&
      username.trim().toLowerCase() === ownProfile.username.toLowerCase());

  const loadOtherProfile = useCallback(async () => {
    if (!username || isViewingSelf) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await profileService.getProfileByUsername(username);
      setViewedProfile(result);
    } catch (err) {
      setError(err?.message || 'Unable to load profile.');
    } finally {
      setLoading(false);
    }
  }, [username, isViewingSelf]);

  useEffect(() => {
    loadOtherProfile();
  }, [loadOtherProfile]);

  const targetProfile = isViewingSelf ? ownProfile : viewedProfile;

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

  const avatarUrl = profileService.getAvatarUrl(targetProfile.avatar_path);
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
              <div className="flex items-center gap-2">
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
              <div>
                <p className="text-base font-bold text-[var(--text-primary)]">
                  {targetProfile.followers_count ?? 0}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Followers
                </p>
              </div>
              <div>
                <p className="text-base font-bold text-[var(--text-primary)]">
                  {targetProfile.following_count ?? 0}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Following
                </p>
              </div>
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
            <p className="text-xs text-[var(--text-secondary)]">
              Follow, follow-request, and block controls will be activated in
              Phase 3.
            </p>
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

        <div className="p-8 text-center">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            No {activeTab} yet
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Photo posts and Reels publishing arrive in Phases 4 and 5.
          </p>
        </div>
      </section>
    </div>
  );
}
