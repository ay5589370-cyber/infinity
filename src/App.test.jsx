import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { App, AppRoutes } from './App.jsx';
import { ThemeProvider } from './core/theme/ThemeContext.jsx';
import { queryClient } from './core/query/queryClient.js';

function renderAtRoute(route) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[route]}>
          <AppRoutes />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe('Infinity Phase 1 Shell & Routing', () => {
  it('renders clear configuration error screen when Supabase env is invalid', () => {
    render(
      <App
        envStatus={{
          isValid: false,
          errors: ['Missing VITE_SUPABASE_URL.'],
        }}
      />
    );

    expect(
      screen.getByText('Supabase Environment Not Configured')
    ).toBeInTheDocument();
    expect(screen.getByText(/Missing VITE_SUPABASE_URL\./)).toBeInTheDocument();
  });

  it('starts the Infinity application shell cleanly with valid Staging config', () => {
    render(
      <App
        envStatus={{
          isValid: true,
          appEnv: 'staging',
          keySource: 'publishable',
          errors: [],
        }}
      />
    );

    expect(
      screen.getByRole('heading', { name: 'Infinity Home Feed' })
    ).toBeInTheDocument();
  });

  it('renders 5 mobile bottom nav tabs and desktop rail with Explore and Notifications', () => {
    renderAtRoute('/');

    const mobileNav = screen.getByRole('navigation', {
      name: 'Primary mobile navigation',
    });
    expect(within(mobileNav).getByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Reels' })).toBeInTheDocument();
    expect(
      within(mobileNav).getByRole('button', { name: 'Create content' })
    ).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Messages' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Profile' })).toBeInTheDocument();

    const desktopRail = screen.getByRole('navigation', {
      name: 'Desktop navigation links',
    });
    expect(within(desktopRail).getByRole('link', { name: 'Explore' })).toBeInTheDocument();
    expect(
      within(desktopRail).getByRole('link', { name: 'Notifications' })
    ).toBeInTheDocument();
  });

  it('opens and closes Create action sheet with Escape key', async () => {
    const user = userEvent.setup();
    renderAtRoute('/');

    const mobileNav = screen.getByRole('navigation', {
      name: 'Primary mobile navigation',
    });
    await user.click(
      within(mobileNav).getByRole('button', { name: 'Create content' })
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Reel Video')).toBeInTheDocument();
    expect(screen.getByText('Photo Post')).toBeInTheDocument();
    expect(screen.getByText('Story')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('hides mobile bottom nav on deep-linked /reels/:id and /messages/:id', () => {
    const { unmount } = renderAtRoute('/reels/demo-1');
    expect(
      screen.queryByRole('navigation', { name: 'Primary mobile navigation' })
    ).not.toBeInTheDocument();
    expect(screen.getByText('Deep-Linked Reel (demo-1)')).toBeInTheDocument();
    unmount();

    renderAtRoute('/messages/thread-1');
    expect(
      screen.queryByRole('navigation', { name: 'Primary mobile navigation' })
    ).not.toBeInTheDocument();
    expect(screen.getByText('Chat Thread (thread-1)')).toBeInTheDocument();
  });

  it.each([
    ['/', 'Infinity Home Feed'],
    ['/explore', 'Explore & Search'],
    ['/notifications', 'Notifications'],
    ['/reels', 'Infinity Reels'],
    ['/post/abc', 'Post Detail (abc)'],
    ['/u/infinity', '@infinity'],
    ['/profile', 'Your Profile'],
    ['/profile/edit', 'Edit Profile'],
    ['/settings', 'Settings'],
    ['/create/post', 'Create Post'],
    ['/create/story', 'Create Story'],
    ['/create/reel', 'Create Reel'],
    ['/messages', 'Messages'],
    ['/admin', 'Admin Overview'],
    ['/admin/users', 'User Moderation'],
    ['/admin/reports', 'Reports Queue'],
    ['/admin/logs', 'Audit Logs'],
    ['/admin/settings', 'Platform Settings'],
    ['/login?redirect=%2Freels%2F1', 'Sign in to Infinity'],
    ['/signup', 'Create an Infinity Account'],
    ['/forgot-password', 'Forgot Password'],
    ['/reset-password', 'Reset Password'],
    ['/onboarding', 'Complete Your Profile'],
    ['/suspended', 'Account Suspended'],
    ['/unauthorized', 'Access Denied (403)'],
    ['/missing-route-404', 'Page Not Found'],
  ])('renders route %s cleanly', async (path, expectedHeading) => {
    const { unmount } = renderAtRoute(path);
    expect(
      await screen.findByRole('heading', { name: expectedHeading })
    ).toBeInTheDocument();
    unmount();
  });
});
