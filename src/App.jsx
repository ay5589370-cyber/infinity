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
import { PostDetailPage } from './features/posts/PostDetailPage.jsx';
import { CreatePostPage } from './features/posts/CreatePostPage.jsx';
import { ReelsFeedPage } from './features/reels/ReelsFeedPage.jsx';
import { CreateReelPage } from './features/reels/CreateReelPage.jsx';
import { CreateStoryPage } from './features/stories/CreateStoryPage.jsx';
import { LoginPage } from './features/auth/LoginPage.jsx';
import { SignupPage } from './features/auth/SignupPage.jsx';
import { ForgotPasswordPage } from './features/auth/ForgotPasswordPage.jsx';
import { ResetPasswordPage } from './features/auth/ResetPasswordPage.jsx';
import { OnboardingPage } from './features/auth/OnboardingPage.jsx';
import { SuspendedPage } from './features/auth/SuspendedPage.jsx';
import { ProfilePage } from './features/profile/ProfilePage.jsx';
import { EditProfilePage } from './features/profile/EditProfilePage.jsx';
import { SettingsPage } from './features/settings/SettingsPage.jsx';
import { ExplorePage } from './features/social/pages/ExplorePage.jsx';
import {
  FollowersPage,
  FollowingPage,
} from './features/social/pages/FollowListPage.jsx';
import { FollowRequestsPage } from './features/social/pages/FollowRequestsPage.jsx';
import { BlockedUsersPage } from './features/social/pages/BlockedUsersPage.jsx';
import { StatusPlaceholderPage } from './features/common/RoutePlaceholders.jsx';
import { NotificationsPage } from './features/notifications/NotificationsPage.jsx';
import { MessagesInboxPage } from './features/messaging/MessagesInboxPage.jsx';
import { ConversationPage } from './features/messaging/ConversationPage.jsx';

const AdminPlaceholderLayout = lazy(() =>
  import('./features/admin/AdminPlaceholderLayout.jsx').then((m) => ({
    default: m.AdminPlaceholderLayout,
  }))
);

export function AppRoutes() {
  return (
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
                <AdminPlaceholderLayout />
              </Suspense>
            }
          >
            <Route
              index
              element={
                <PlaceholderPage
                  title="Admin Overview"
                  badge="Admin UI Shell"
                  description="Platform KPIs and moderation queues will be implemented in Phase 10."
                />
              }
            />
            <Route
              path="users"
              element={
                <PlaceholderPage
                  title="User Moderation"
                  badge="Admin UI Shell"
                  description="User search, suspension, and Admin demotion controls arrive in Phase 10."
                />
              }
            />
            <Route
              path="reports"
              element={
                <PlaceholderPage
                  title="Reports Queue"
                  badge="Admin UI Shell"
                  description="Reported content review and moderation actions arrive in Phase 10."
                />
              }
            />
            <Route
              path="logs"
              element={
                <PlaceholderPage
                  title="Audit Logs"
                  badge="Admin UI Shell"
                  description="Immutable moderation_logs viewer arrives in Phase 10."
                />
              }
            />
            <Route
              path="settings"
              element={
                <PlaceholderPage
                  title="Platform Settings"
                  badge="Admin UI Shell"
                  description="Configurable platform quotas and rate limits arrive in Phase 10."
                />
              }
            />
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
