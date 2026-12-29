import { useContext } from 'react';
import { NavLink } from 'react-router-dom';
import {
  Bell,
  Clapperboard,
  Compass,
  Home,
  MessageCircle,
  PlusSquare,
  Settings,
  Shield,
  User,
} from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { AuthContext } from '../../core/auth/useAuth.js';
import { formatUnreadBadgeCount } from '../../features/notifications/notificationUtils.js';
import { InfinityLogo } from '../ui/InfinityLogo.jsx';

const DESKTOP_ITEMS = [
  { label: 'Home', to: ROUTES.HOME, icon: Home, end: true },
  { label: 'Explore', to: ROUTES.EXPLORE, icon: Compass },
  { label: 'Reels', to: ROUTES.REELS, icon: Clapperboard },
  { label: 'Messages', to: ROUTES.MESSAGES, icon: MessageCircle },
  { label: 'Notifications', to: ROUTES.NOTIFICATIONS, icon: Bell },
  { label: 'Profile', to: ROUTES.PROFILE, icon: User },
];

export function DesktopRail({ onOpenCreate, unreadNotificationCount = 0 }) {
  const isAdmin = Boolean(useContext(AuthContext)?.isAdmin);
  const badgeText = formatUnreadBadgeCount(unreadNotificationCount);
  const linkClass = ({ isActive }) =>
    `flex min-h-[44px] items-center justify-center gap-3 rounded-xl px-3 transition-colors lg:justify-start ${
      isActive
        ? 'bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
    }`;

  return (
    <aside
      aria-label="Primary desktop navigation"
      className="sticky top-0 hidden h-[100dvh] w-[72px] shrink-0 flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-5 md:flex lg:w-[224px] lg:px-4"
    >
      <div className="space-y-6">
        <NavLink
          to={ROUTES.HOME}
          aria-label="Infinity Home"
          className="flex min-h-[44px] items-center justify-center rounded-xl px-2 lg:justify-start"
        >
          <span className="lg:hidden">
            <InfinityLogo compact />
          </span>
          <span className="hidden lg:inline-flex">
            <InfinityLogo />
          </span>
        </NavLink>

        <nav aria-label="Desktop navigation links" className="space-y-1.5">
          {DESKTOP_ITEMS.map((item) => {
            const Icon = item.icon;
            const showBadge = item.to === ROUTES.NOTIFICATIONS && Boolean(badgeText);
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                aria-label={item.label}
                className={linkClass}
              >
                <span className="relative inline-flex shrink-0">
                  <Icon className="h-6 w-6 shrink-0" aria-hidden="true" />
                  {showBadge && (
                    <span
                      aria-label={`${badgeText} unread notifications`}
                      className="absolute -right-2 -top-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-[var(--accent-primary)] px-1 text-[10px] font-bold leading-4 text-white"
                    >
                      {badgeText}
                    </span>
                  )}
                </span>
                <span className="hidden text-sm lg:inline">{item.label}</span>
              </NavLink>
            );
          })}

          <button
            type="button"
            onClick={onOpenCreate}
            aria-label="Create content"
            className="flex min-h-[44px] w-full items-center justify-center gap-3 rounded-xl px-3 text-[var(--accent-primary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--accent-hover)] lg:justify-start"
          >
            <PlusSquare className="h-6 w-6 shrink-0" aria-hidden="true" />
            <span className="hidden text-sm font-medium lg:inline">Create</span>
          </button>
        </nav>
      </div>

      <div className="space-y-1.5">
        {isAdmin && (
          <NavLink
            to={ROUTES.ADMIN}
            aria-label="Admin Console"
            className={linkClass}
          >
            <Shield
              className="h-6 w-6 shrink-0 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span className="hidden text-sm lg:inline">Admin</span>
          </NavLink>
        )}

        <NavLink
          to={ROUTES.SETTINGS}
          aria-label="Settings"
          className={linkClass}
        >
          <Settings className="h-6 w-6 shrink-0" aria-hidden="true" />
          <span className="hidden text-sm lg:inline">Settings</span>
        </NavLink>
      </div>
    </aside>
  );
}
