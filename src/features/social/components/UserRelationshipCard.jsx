import { Link } from 'react-router-dom';
import { profileService } from '../../../services/profileService.js';

/**
 * Reusable row card for user lists (Followers, Following, Search, Blocked Users).
 */
export function UserRelationshipCard({
  profile,
  subtitle = null,
  badgeText = null,
  action = null,
}) {
  if (!profile) return null;

  const avatarUrl = profileService.getAvatarUrl(
    profile.avatar_path,
    profile.avatar_bucket
  );
  const initial = (profile.username?.[0] || 'U').toUpperCase();
  const profilePath = `/u/${encodeURIComponent(profile.username)}`;

  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3">
      <Link
        to={profilePath}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
      >
        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-sm font-bold text-[var(--text-primary)]">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={`${profile.username} avatar`}
              className="h-full w-full object-cover"
            />
          ) : (
            <span>{initial}</span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
              @{profile.username}
            </span>
            {profile.is_verified && (
              <span
                aria-label="Verified"
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[10px] font-bold text-white"
              >
                ✓
              </span>
            )}
            {profile.is_private && (
              <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                Private
              </span>
            )}
            {badgeText && (
              <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                {badgeText}
              </span>
            )}
          </div>
          {(profile.full_name || subtitle) && (
            <p className="truncate text-xs text-[var(--text-secondary)]">
              {subtitle || profile.full_name}
            </p>
          )}
        </div>
      </Link>

      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/**
 * Skeleton placeholder while paginated social lists load.
 */
export function UserListSkeleton({ count = 4 }) {
  return (
    <div className="space-y-3" aria-label="Loading users">
      {Array.from({ length: count }).map((_, index) => (
        <div
          key={index}
          className="flex animate-pulse items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3"
        >
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-full bg-[var(--bg-elevated)]" />
            <div className="space-y-2">
              <div className="h-3.5 w-28 rounded bg-[var(--bg-elevated)]" />
              <div className="h-3 w-20 rounded bg-[var(--bg-elevated)]" />
            </div>
          </div>
          <div className="h-9 w-20 rounded-xl bg-[var(--bg-elevated)]" />
        </div>
      ))}
    </div>
  );
}
