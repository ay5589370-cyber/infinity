import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { ROUTES } from '../../config/constants.js';
import { sanitizeRedirectPath } from './redirectUtils.js';
import { useAuth } from './useAuth.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

function AuthLoadingScreen() {
  return (
    <div
      role="status"
      aria-label="Loading Infinity session"
      className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[var(--bg-primary)] text-[var(--text-primary)]"
    >
      <InfinityLogo />
      <p className="text-xs text-[var(--text-secondary)]">
        Checking your session...
      </p>
    </div>
  );
}

export function ProtectedRoute() {
  const { isLoading, isAuthenticated, hasProfile, isSuspended, isDeactivated } =
    useAuth();
  const location = useLocation();

  if (isLoading) return <AuthLoadingScreen />;

  if (!isAuthenticated) {
    const requested = `${location.pathname}${location.search}`;
    const loginUrl =
      requested && requested !== ROUTES.HOME
        ? `${ROUTES.LOGIN}?redirect=${encodeURIComponent(requested)}`
        : ROUTES.LOGIN;
    return <Navigate to={loginUrl} replace />;
  }

  if (isSuspended || isDeactivated) {
    return <Navigate to={ROUTES.SUSPENDED} replace />;
  }

  if (!hasProfile) {
    return <Navigate to={ROUTES.ONBOARDING} replace />;
  }

  return <Outlet />;
}

export function GuestOnlyRoute() {
  const { isLoading, isAuthenticated, hasProfile, isSuspended, isDeactivated } =
    useAuth();
  const [searchParams] = useSearchParams();

  if (isLoading) return <AuthLoadingScreen />;

  if (isAuthenticated) {
    if (isSuspended || isDeactivated) {
      return <Navigate to={ROUTES.SUSPENDED} replace />;
    }
    if (!hasProfile) {
      return <Navigate to={ROUTES.ONBOARDING} replace />;
    }
    const target = sanitizeRedirectPath(searchParams.get('redirect'));
    return <Navigate to={target} replace />;
  }

  return <Outlet />;
}

export function OnboardingGuard() {
  const { isLoading, isAuthenticated, hasProfile, isSuspended, isDeactivated } =
    useAuth();

  if (isLoading) return <AuthLoadingScreen />;
  if (!isAuthenticated) return <Navigate to={ROUTES.LOGIN} replace />;
  if (isSuspended || isDeactivated) {
    return <Navigate to={ROUTES.SUSPENDED} replace />;
  }
  if (hasProfile) return <Navigate to={ROUTES.HOME} replace />;

  return <Outlet />;
}

export function StatusRouteGuard() {
  const { isLoading, isAuthenticated, hasProfile, isSuspended, isDeactivated } =
    useAuth();

  if (isLoading) return <AuthLoadingScreen />;
  if (!isAuthenticated) return <Navigate to={ROUTES.LOGIN} replace />;
  if (!hasProfile) return <Navigate to={ROUTES.ONBOARDING} replace />;
  if (!isSuspended && !isDeactivated) {
    return <Navigate to={ROUTES.HOME} replace />;
  }

  return <Outlet />;
}

/**
 * UI-only guard for /admin/* routes.
 * Never a security boundary; backend RLS and Edge Functions enforce Admin permissions.
 */
export function AdminRoute() {
  const { isLoading, isAuthenticated, hasProfile, isAdmin, isActiveAccount } =
    useAuth();

  if (isLoading) return <AuthLoadingScreen />;
  if (!isAuthenticated) return <Navigate to={ROUTES.LOGIN} replace />;
  if (!hasProfile) return <Navigate to={ROUTES.ONBOARDING} replace />;
  if (!isActiveAccount) return <Navigate to={ROUTES.SUSPENDED} replace />;
  if (!isAdmin) return <Navigate to={ROUTES.UNAUTHORIZED} replace />;

  return <Outlet />;
}
