import { useContext } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Bell, Compass, Shield } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { AuthContext } from '../../core/auth/useAuth.js';
import { formatUnreadBadgeCount } from '../../features/notifications/notificationUtils.js';
import { InfinityLogo } from '../ui/InfinityLogo.jsx';

export function TopHeader({
  title,
  showBack = false,
  backFallback = ROUTES.HOME,
  isMediaSurface = false,
  unreadNotificationCount = 0,
}) {
  const navigate = useNavigate();
  const isAdmin = Boolean(useContext(AuthContext)?.isAdmin);
  const badgeText = formatUnreadBadgeCount(unreadNotificationCount);

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(backFallback);
    }
  };

  return (
    <header
      className={`safe-top sticky top-0 z-30 border-b md:hidden ${
        isMediaSurface
          ? 'border-white/10 bg-black/75 text-white backdrop-blur-md'
          : 'border-[var(--border-subtle)] bg-[var(--bg-primary)]/95 backdrop-blur-md'
      }`}
    >
      <div className="flex h-14 items-center justify-between px-3">
        <div className="flex items-center gap-2">
          {showBack ? (
            <>
              <button
                type="button"
                onClick={handleBack}
                aria-label="Go back"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
              >
                <ArrowLeft className="h-5 w-5" aria-hidden="true" />
              </button>
              <span className="text-base font-semibold text-[var(--text-primary)]">
                {title || 'Infinity'}
              </span>
            </>
          ) : (
            <Link
              to={ROUTES.HOME}
              aria-label="Infinity Home"
              className="inline-flex min-h-[44px] items-center px-1"
            >
              <InfinityLogo />
            </Link>
          )}
        </div>

        {!showBack && (
          <div className="flex items-center gap-1">
            {isAdmin && (
              <Link
                to={ROUTES.ADMIN}
                aria-label="Admin Console"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[var(--accent-primary)] hover:bg-[var(--bg-secondary)]"
              >
                <Shield className="h-5 w-5" aria-hidden="true" />
              </Link>
            )}
            <Link
              to={ROUTES.EXPLORE}
              aria-label="Explore"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
            >
              <Compass className="h-5 w-5" aria-hidden="true" />
            </Link>
            <Link
              to={ROUTES.NOTIFICATIONS}
              aria-label="Notifications"
              className="relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
            >
              <Bell className="h-5 w-5" aria-hidden="true" />
              {badgeText && (
                <span
                  aria-label={`${badgeText} unread notifications`}
                  className="absolute right-1.5 top-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full bg-[var(--accent-primary)] px-1 text-[10px] font-bold leading-4 text-white"
                >
                  {badgeText}
                </span>
              )}
            </Link>
          </div>
        )}
      </div>
    </header>
  );
}
