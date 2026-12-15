import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AuthContext } from './useAuth.js';
import { sanitizeRedirectPath } from './redirectUtils.js';
import {
  AdminRoute,
  GuestOnlyRoute,
  OnboardingGuard,
  ProtectedRoute,
  StatusRouteGuard,
} from './RouteGuards.jsx';

function LocationDisplay({ prefix }) {
  const loc = useLocation();
  return (
    <div>
      {prefix}:{loc.pathname}
      {loc.search}
    </div>
  );
}

function buildAuthValue(overrides = {}) {
  return {
    session: null,
    user: null,
    profile: null,
    role: 'user',
    isLoading: false,
    authError: null,
    isAuthenticated: false,
    hasProfile: false,
    isAdmin: false,
    isSuspended: false,
    isDeactivated: false,
    isActiveAccount: false,
    refreshProfile: async () => null,
    signOut: async () => {},
    ...overrides,
  };
}

function renderGuarded(initialEntry, authOverrides) {
  return render(
    <AuthContext.Provider value={buildAuthValue(authOverrides)}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route element={<GuestOnlyRoute />}>
            <Route path="/login" element={<LocationDisplay prefix="LOGIN" />} />
          </Route>
          <Route element={<OnboardingGuard />}>
            <Route
              path="/onboarding"
              element={<LocationDisplay prefix="ONBOARDING" />}
            />
          </Route>
          <Route element={<StatusRouteGuard />}>
            <Route
              path="/suspended"
              element={<LocationDisplay prefix="SUSPENDED" />}
            />
          </Route>
          <Route element={<ProtectedRoute />}>
            <Route path="/" element={<LocationDisplay prefix="HOME" />} />
            <Route
              path="/profile"
              element={<LocationDisplay prefix="PROFILE" />}
            />
            <Route path="/reels/:id" element={<LocationDisplay prefix="REEL" />} />
            <Route element={<AdminRoute />}>
              <Route
                path="/admin"
                element={<LocationDisplay prefix="ADMIN" />}
              />
            </Route>
          </Route>
          <Route
            path="/unauthorized"
            element={<LocationDisplay prefix="UNAUTHORIZED" />}
          />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe('RouteGuards & redirect sanitization', () => {
  it('blocks open redirects in sanitizeRedirectPath', () => {
    expect(sanitizeRedirectPath('//evil.com')).toBe('/');
    expect(sanitizeRedirectPath('https://evil.com')).toBe('/');
    expect(sanitizeRedirectPath('')).toBe('/');
    expect(sanitizeRedirectPath('/reels/123?t=5')).toBe('/reels/123?t=5');
  });

  it('redirects unauthenticated users from protected route to /login?redirect=...', () => {
    renderGuarded('/profile', { isAuthenticated: false });
    expect(screen.getByText('LOGIN:/login?redirect=%2Fprofile')).toBeInTheDocument();
  });

  it('redirects authenticated users without a profile to /onboarding', () => {
    renderGuarded('/profile', {
      isAuthenticated: true,
      hasProfile: false,
    });
    expect(screen.getByText('ONBOARDING:/onboarding')).toBeInTheDocument();
  });

  it('redirects suspended or deactivated users to /suspended', () => {
    renderGuarded('/profile', {
      isAuthenticated: true,
      hasProfile: true,
      isSuspended: true,
    });
    expect(screen.getByText('SUSPENDED:/suspended')).toBeInTheDocument();
  });

  it('redirects authenticated guest route users to safe redirect query param', () => {
    renderGuarded('/login?redirect=%2Freels%2F42', {
      isAuthenticated: true,
      hasProfile: true,
      isActiveAccount: true,
    });
    expect(screen.getByText('REEL:/reels/42')).toBeInTheDocument();
  });

  it('redirects non-admin users from /admin to /unauthorized', () => {
    renderGuarded('/admin', {
      isAuthenticated: true,
      hasProfile: true,
      isActiveAccount: true,
      isAdmin: false,
      role: 'user',
    });
    expect(
      screen.getByText('UNAUTHORIZED:/unauthorized')
    ).toBeInTheDocument();
  });

  it('allows admin users into /admin', () => {
    renderGuarded('/admin', {
      isAuthenticated: true,
      hasProfile: true,
      isActiveAccount: true,
      isAdmin: true,
      role: 'admin',
    });
    expect(screen.getByText('ADMIN:/admin')).toBeInTheDocument();
  });
});
