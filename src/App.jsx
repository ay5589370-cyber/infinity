import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ROUTES } from './config/constants.js';
import { envConfig } from './config/env.js';
import { queryClient } from './core/query/queryClient.js';
import { ThemeProvider } from './core/theme/ThemeContext.jsx';
import { ErrorBoundary } from './components/ui/ErrorBoundary.jsx';
import { ConfigErrorScreen } from './components/ui/ConfigErrorScreen.jsx';
import { AppShell } from './components/layout/AppShell.jsx';
import { PlaceholderPage } from './components/ui/PlaceholderPage.jsx';
import { HomePlaceholderPage } from './features/feed/HomePlaceholderPage.jsx';
import { ReelsPlaceholderPage } from './features/reels/ReelsPlaceholderPage.jsx';
import { SettingsPlaceholderPage } from './features/settings/SettingsPlaceholderPage.jsx';
import { AuthPlaceholderPage } from './features/auth/AuthPlaceholderPage.jsx';

const AdminPlaceholderLayout = lazy(() =>
  import('./features/admin/AdminPlaceholderLayout.jsx').then((m) => ({
    default: m.AdminPlaceholderLayout,
  }))
);
import {
  ChatThreadPlaceholderPage,
  CreatePlaceholderPage,
  EditProfilePlaceholderPage,
  ExplorePlaceholderPage,
  MessagesInboxPlaceholderPage,
  NotificationsPlaceholderPage,
  PostDetailPlaceholderPage,
  ProfilePlaceholderPage,
  StatusPlaceholderPage,
} from './features/common/RoutePlaceholders.jsx';

export function AppRoutes() {
  return (
    <Routes>
      {/* Auth & Onboarding placeholders (Phase 2) */}
      <Route
        path={ROUTES.LOGIN}
        element={
          <AuthPlaceholderPage
            title="Sign in to Infinity"
            description="Authentication flows will be implemented in Phase 2."
          />
        }
      />
      <Route
        path={ROUTES.SIGNUP}
        element={
          <AuthPlaceholderPage
            title="Create an Infinity Account"
            description="User registration and role initialization will be implemented in Phase 2."
          />
        }
      />
      <Route
        path={ROUTES.FORGOT_PASSWORD}
        element={
          <AuthPlaceholderPage
            title="Forgot Password"
            description="Password recovery request flow will be implemented in Phase 2."
          />
        }
      />
      <Route
        path={ROUTES.RESET_PASSWORD}
        element={
          <AuthPlaceholderPage
            title="Reset Password"
            description="Password update flow will be implemented in Phase 2."
          />
        }
      />
      <Route
        path={ROUTES.ONBOARDING}
        element={
          <AuthPlaceholderPage
            title="Complete Your Profile"
            description="Username and avatar onboarding will be implemented in Phase 2."
          />
        }
      />

      {/* Main 5-tab mobile + desktop rail shell */}
      <Route element={<AppShell maxWidthClass="max-w-[920px]" />}>
        <Route path={ROUTES.HOME} element={<HomePlaceholderPage />} />
      </Route>

      <Route element={<AppShell maxWidthClass="max-w-[640px]" />}>
        <Route path={ROUTES.EXPLORE} element={<ExplorePlaceholderPage />} />
        <Route
          path={ROUTES.NOTIFICATIONS}
          element={<NotificationsPlaceholderPage />}
        />
        <Route
          path={ROUTES.PROFILE}
          element={<ProfilePlaceholderPage isOwn />}
        />
        <Route
          path={ROUTES.MESSAGES}
          element={<MessagesInboxPlaceholderPage />}
        />
      </Route>

      {/* Nested detail views preserving mobile bottom nav */}
      <Route
        element={
          <AppShell showBackHeader headerTitle="Post" maxWidthClass="max-w-[640px]" />
        }
      >
        <Route
          path={ROUTES.POST_DETAIL}
          element={<PostDetailPlaceholderPage />}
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
        <Route
          path={ROUTES.USER_PROFILE}
          element={<ProfilePlaceholderPage />}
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
        <Route path={ROUTES.REELS} element={<ReelsPlaceholderPage />} />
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
          element={<ReelsPlaceholderPage deepLink />}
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
        <Route
          path={ROUTES.PROFILE_EDIT}
          element={<EditProfilePlaceholderPage />}
        />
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
        <Route path={ROUTES.SETTINGS} element={<SettingsPlaceholderPage />} />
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
          element={<ChatThreadPlaceholderPage />}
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
          element={<CreatePlaceholderPage kind="post" />}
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
          element={<CreatePlaceholderPage kind="story" />}
        />
        <Route
          path={ROUTES.CREATE_REEL}
          element={<CreatePlaceholderPage kind="reel" />}
        />
      </Route>

      {/* Protected Admin UI placeholders (Phase 10; lazy-loaded, single nested layout) */}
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

      {/* Account status & fallback routes */}
      <Route
        path={ROUTES.SUSPENDED}
        element={
          <StatusPlaceholderPage
            title="Account Suspended"
            description="Account status notices and appeal information will be connected in Phase 2."
          />
        }
      />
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
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
