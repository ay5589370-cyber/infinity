import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ROUTES } from './config/constants.js';
import { envConfig } from './config/env.js';
import { queryClient } from './core/query/queryClient.js';
import { ThemeProvider } from './core/theme/ThemeContext.jsx';
import { AuthProvider } from './core/auth/AuthContext.jsx';
import {
  AdminRoute,
  GuestOnlyRoute,
  OnboardingGuard,
  ProtectedRoute,
  StatusRouteGuard,
} from './core/auth/RouteGuards.jsx';
import { ErrorBoundary } from './components/ui/ErrorBoundary.jsx';
import { ConfigErrorScreen } from './components/ui/ConfigErrorScreen.jsx';
import { AppShell } from './components/layout/AppShell.jsx';
import { PlaceholderPage } from './components/ui/PlaceholderPage.jsx';
import { HomeFeedPage } from './features/posts/HomeFeedPage.jsx';
import { LoginPage } from './features/auth/LoginPage.jsx';
import { SignupPage } from './features/auth/SignupPage.jsx';

const lazyNamed = (loader, exportName) =>
  lazy(() => loader().then((m) => ({ default: m[exportName] })));

const PostDetailPage = lazyNamed(() => import('./features/posts/PostDetailPage.jsx'), 'PostDetailPage');
const CreatePostPage = lazyNamed(() => import('./features/posts/CreatePostPage.jsx'), 'CreatePostPage');
const ReelsFeedPage = lazyNamed(() => import('./features/reels/ReelsFeedPage.jsx'), 'ReelsFeedPage');
const CreateReelPage = lazyNamed(() => import('./features/reels/CreateReelPage.jsx'), 'CreateReelPage');
const CreateStoryPage = lazyNamed(() => import('./features/stories/CreateStoryPage.jsx'), 'CreateStoryPage');
const ForgotPasswordPage = lazyNamed(() => import('./features/auth/ForgotPasswordPage.jsx'), 'ForgotPasswordPage');
const ResetPasswordPage = lazyNamed(() => import('./features/auth/ResetPasswordPage.jsx'), 'ResetPasswordPage');
const OnboardingPage = lazyNamed(() => import('./features/auth/OnboardingPage.jsx'), 'OnboardingPage');
const SuspendedPage = lazyNamed(() => import('./features/auth/SuspendedPage.jsx'), 'SuspendedPage');
const ProfilePage = lazyNamed(() => import('./features/profile/ProfilePage.jsx'), 'ProfilePage');
const EditProfilePage = lazyNamed(() => import('./features/profile/EditProfilePage.jsx'), 'EditProfilePage');
const SettingsPage = lazyNamed(() => import('./features/settings/SettingsPage.jsx'), 'SettingsPage');
const ExplorePage = lazyNamed(() => import('./features/social/pages/ExplorePage.jsx'), 'ExplorePage');
const FollowersPage = lazyNamed(() => import('./features/social/pages/FollowListPage.jsx'), 'FollowersPage');
const FollowingPage = lazyNamed(() => import('./features/social/pages/FollowListPage.jsx'), 'FollowingPage');
const FollowRequestsPage = lazyNamed(() => import('./features/social/pages/FollowRequestsPage.jsx'), 'FollowRequestsPage');
const BlockedUsersPage = lazyNamed(() => import('./features/social/pages/BlockedUsersPage.jsx'), 'BlockedUsersPage');
const StatusPlaceholderPage = lazyNamed(() => import('./features/common/RoutePlaceholders.jsx'), 'StatusPlaceholderPage');
const NotificationsPage = lazyNamed(() => import('./features/notifications/NotificationsPage.jsx'), 'NotificationsPage');
const MessagesInboxPage = lazyNamed(() => import('./features/messaging/MessagesInboxPage.jsx'), 'MessagesInboxPage');
const ConversationPage = lazyNamed(() => import('./features/messaging/ConversationPage.jsx'), 'ConversationPage');

const AdminLayout = lazy(() =>
  import('./features/admin/AdminPlaceholderLayout.jsx').then((m) => ({
    default: m.AdminLayout || m.AdminPlaceholderLayout,
  }))
);
const AdminDashboardPage = lazy(() =>
  import('./features/admin/AdminDashboardPage.jsx').then((m) => ({
    default: m.AdminDashboardPage,
  }))
);
const AdminUsersPage = lazy(() =>
  import('./features/admin/AdminUsersPage.jsx').then((m) => ({
    default: m.AdminUsersPage,
  }))
);
const AdminReportsPage = lazy(() =>
  import('./features/admin/AdminReportsPage.jsx').then((m) => ({
    default: m.AdminReportsPage,
  }))
);
const AdminLogsPage = lazy(() =>
  import('./features/admin/AdminLogsPage.jsx').then((m) => ({
    default: m.AdminLogsPage,
  }))
);
const AdminSettingsPage = lazy(() =>
  import('./features/admin/AdminSettingsPage.jsx').then((m) => ({
    default: m.AdminSettingsPage,
  }))
);

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[50dvh] items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-sm text-[var(--text-secondary)]"
    >
      <div className="flex items-center gap-2.5">
        <span
          className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--border-subtle)] border-t-[var(--accent-primary)]"
          aria-hidden="true"
        />
        <span>Loading...</span>
      </div>
    </div>
  );
}

export function AppRoutes() {
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
      {/* Guest-only auth routes */}
      <Route element={<GuestOnlyRoute />}>
        <Route path={ROUTES.LOGIN} element={<LoginPage />} />
        <Route path={ROUTES.SIGNUP} element={<SignupPage />} />
        <Route
          path={ROUTES.FORGOT_PASSWORD}
          element={<ForgotPasswordPage />}
        />
      </Route>

      {/* Password reset route (receives authenticated recovery session) */}
      <Route path={ROUTES.RESET_PASSWORD} element={<ResetPasswordPage />} />

      {/* Onboarding route for authenticated users missing a profile row */}
      <Route element={<OnboardingGuard />}>
        <Route path={ROUTES.ONBOARDING} element={<OnboardingPage />} />
      </Route>

      {/* Account status route for suspended / deactivated users */}
      <Route element={<StatusRouteGuard />}>
        <Route path={ROUTES.SUSPENDED} element={<SuspendedPage />} />
      </Route>

      {/* Protected main application shell */}
      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell maxWidthClass="max-w-[920px]" />}>
          <Route path={ROUTES.HOME} element={<HomeFeedPage />} />
        </Route>

        <Route element={<AppShell maxWidthClass="max-w-[640px]" />}>
          <Route path={ROUTES.EXPLORE} element={<ExplorePage />} />
          <Route
            path={ROUTES.NOTIFICATIONS}
            element={<NotificationsPage />}
          />
          <Route path={ROUTES.PROFILE} element={<ProfilePage isOwn />} />
          <Route
            path={ROUTES.MESSAGES}
            element={<MessagesInboxPage />}
          />
        </Route>

        {/* Nested detail views preserving mobile bottom nav */}
        <Route
          element={
            <AppShell
              showBackHeader
              headerTitle="Post"
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route
            path={ROUTES.POST_DETAIL}
            element={<PostDetailPage />}
          />
        </Route>

        <Route
          element={
            <AppShell
              showBackHeader
              headerTitle="Profile"
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route path={ROUTES.USER_PROFILE} element={<ProfilePage />} />
          <Route path={ROUTES.USER_FOLLOWERS} element={<FollowersPage />} />
          <Route path={ROUTES.USER_FOLLOWING} element={<FollowingPage />} />
          <Route
            path={ROUTES.FOLLOW_REQUESTS}
            element={<FollowRequestsPage />}
          />
        </Route>

        {/* Reels feed (Media Dark surface) */}
        <Route
          element={
            <AppShell
              isMediaSurface
              showTopHeader={false}
              maxWidthClass="max-w-[560px]"
            />
          }
        >
          <Route path={ROUTES.REELS} element={<ReelsFeedPage />} />
        </Route>

        {/* Deep-linked /reels/:id hides mobile bottom nav & restores on back (DEC-11) */}
        <Route
          element={
            <AppShell
              isMediaSurface
              showBottomNav={false}
              showTopHeader={false}
              maxWidthClass="max-w-[560px]"
            />
          }
        >
          <Route
            path={ROUTES.REEL_DETAIL}
            element={<ReelsFeedPage deepLink />}
          />
        </Route>

        {/* Detail & Chat screens hiding mobile bottom nav */}
        <Route
          element={
            <AppShell
              showBottomNav={false}
              showBackHeader
              headerTitle="Edit Profile"
              backFallback={ROUTES.PROFILE}
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route path={ROUTES.PROFILE_EDIT} element={<EditProfilePage />} />
        </Route>

        <Route
          element={
            <AppShell
              showBottomNav={false}
              showBackHeader
              headerTitle="Settings"
              backFallback={ROUTES.PROFILE}
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route path={ROUTES.SETTINGS} element={<SettingsPage />} />
        </Route>

        <Route
          element={
            <AppShell
              showBottomNav={false}
              showBackHeader
              headerTitle="Blocked Users"
              backFallback={ROUTES.SETTINGS}
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route path={ROUTES.BLOCKED_USERS} element={<BlockedUsersPage />} />
        </Route>

        <Route
          element={
            <AppShell
              showBottomNav={false}
              showBackHeader
              headerTitle="Messages"
              backFallback={ROUTES.MESSAGES}
              maxWidthClass="max-w-[680px]"
            />
          }
        >
          <Route
            path={ROUTES.MESSAGE_THREAD}
            element={<ConversationPage />}
          />
        </Route>

        {/* Fullscreen Creator routes hiding mobile bottom nav & desktop rail */}
        <Route
          element={
            <AppShell
              showBottomNav={false}
              showDesktopRail={false}
              showBackHeader
              headerTitle="New Post"
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route
            path={ROUTES.CREATE_POST}
            element={<CreatePostPage />}
          />
        </Route>

        <Route
          element={
            <AppShell
              isMediaSurface
              showBottomNav={false}
              showDesktopRail={false}
              showBackHeader
              headerTitle="Create"
              maxWidthClass="max-w-[640px]"
            />
          }
        >
          <Route
            path={ROUTES.CREATE_STORY}
            element={<CreateStoryPage />}
          />
          <Route
            path={ROUTES.CREATE_REEL}
            element={<CreateReelPage />}
          />
        </Route>

        {/* Protected Admin UI routes (UI convenience only; DB/Edge verifies real Admin role) */}
        <Route element={<AdminRoute />}>
          <Route
            path={ROUTES.ADMIN}
            element={
              <Suspense
                fallback={
                  <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-primary)] text-sm text-[var(--text-secondary)]">
                    Loading Admin Console...
                  </div>
                }
              >
                <AdminLayout />
              </Suspense>
            }
          >
            <Route index element={<AdminDashboardPage />} />
            <Route path="users" element={<AdminUsersPage />} />
            <Route path="reports" element={<AdminReportsPage />} />
            <Route path="logs" element={<AdminLogsPage />} />
            <Route path="settings" element={<AdminSettingsPage />} />
          </Route>
        </Route>
      </Route>

      {/* Fallback & error routes */}
      <Route
        path={ROUTES.UNAUTHORIZED}
        element={
          <StatusPlaceholderPage
            title="Access Denied (403)"
            description="You do not have permission to view this area."
          />
        }
      />
      <Route
        path="*"
        element={
          <StatusPlaceholderPage
            title="Page Not Found"
            description="The page you requested does not exist in Infinity."
          />
        }
      />
      </Routes>
    </Suspense>
  );
}

export function App({ envStatus = envConfig }) {
  if (!envStatus.isValid) {
    return (
      <ThemeProvider>
        <ConfigErrorScreen errors={envStatus.errors} />
      </ThemeProvider>
    );
  }

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
