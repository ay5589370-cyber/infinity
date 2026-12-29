import { useContext, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { BottomNav } from './BottomNav.jsx';
import { CreateActionSheet } from './CreateActionSheet.jsx';
import { DesktopRail } from './DesktopRail.jsx';
import { TopHeader } from './TopHeader.jsx';
import { ROUTES } from '../../config/constants.js';
import { AuthContext } from '../../core/auth/useAuth.js';
import {
  useNotificationsRealtime,
  useUnreadNotificationCount,
} from '../../features/notifications/useNotificationsRealtime.js';

export function AppShell({
  showBottomNav = true,
  showDesktopRail = true,
  showTopHeader = true,
  showBackHeader = false,
  headerTitle = '',
  backFallback = ROUTES.HOME,
  isMediaSurface = false,
  maxWidthClass = 'max-w-[560px]',
}) {
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const auth = useContext(AuthContext);
  const userId = auth?.user?.id ?? null;

  useNotificationsRealtime({ userId, enabled: Boolean(userId) });
  const unreadQuery = useUnreadNotificationCount({
    userId,
    enabled: Boolean(userId),
  });
  const unreadNotificationCount = unreadQuery.data ?? 0;

  return (
    <div
      data-surface={isMediaSurface ? 'media-dark' : undefined}
      className="flex min-h-[100dvh] w-full bg-[var(--bg-primary)] text-[var(--text-primary)]"
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-[var(--accent-primary)] focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to content
      </a>

      {showDesktopRail && (
        <DesktopRail
          onOpenCreate={() => setIsCreateOpen(true)}
          unreadNotificationCount={unreadNotificationCount}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {showTopHeader && (
          <TopHeader
            title={headerTitle}
            showBack={showBackHeader}
            backFallback={backFallback}
            isMediaSurface={isMediaSurface}
            unreadNotificationCount={unreadNotificationCount}
          />
        )}

        <main
          id="main-content"
          className={`flex-1 ${showBottomNav ? 'main-bottom-pad md:pb-0' : ''}`}
        >
          <div className={`mx-auto w-full ${maxWidthClass}`}>
            <Outlet />
          </div>
        </main>
      </div>

      {showBottomNav && (
        <BottomNav
          onOpenCreate={() => setIsCreateOpen(true)}
          isMediaSurface={isMediaSurface}
        />
      )}

      <CreateActionSheet
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
      />
    </div>
  );
}
