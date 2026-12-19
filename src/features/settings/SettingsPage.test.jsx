import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../../core/theme/ThemeContext.jsx';
import { AuthContext } from '../../core/auth/useAuth.js';
import { authService } from '../../services/authService.js';
import { profileService } from '../../services/profileService.js';
import { SettingsPage } from './SettingsPage.jsx';

vi.mock('../../services/authService.js', () => ({
  authService: {
    signIn: vi.fn(),
    requestPasswordReset: vi.fn(),
  },
}));

vi.mock('../../services/profileService.js', () => ({
  profileService: {
    updateProfile: vi.fn(),
    deactivateOwnAccount: vi.fn(),
    requestPermanentDeletion: vi.fn(),
  },
}));

function renderSettings(authOverrides = {}) {
  const authValue = {
    session: { user: { id: 'u1', email: 'user@example.com' } },
    user: { id: 'u1', email: 'user@example.com' },
    profile: {
      id: 'u1',
      username: 'tester',
      is_private: false,
      show_activity_status: true,
    },
    role: 'user',
    isLoading: false,
    authError: null,
    isAuthenticated: true,
    hasProfile: true,
    isAdmin: false,
    isSuspended: false,
    isDeactivated: false,
    isActiveAccount: true,
    refreshProfile: vi.fn().mockResolvedValue(null),
    signOut: vi.fn().mockResolvedValue(undefined),
    ...authOverrides,
  };

  return {
    authValue,
    ...render(
      <ThemeProvider>
        <AuthContext.Provider value={authValue}>
          <MemoryRouter>
            <SettingsPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    ),
  };
}

describe('SettingsPage lifecycle and preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('toggles theme and account privacy', async () => {
    const user = userEvent.setup();
    profileService.updateProfile.mockResolvedValueOnce({ is_private: true });
    const { authValue } = renderSettings();

    const lightBtn = screen.getByRole('button', { name: 'Light' });
    await user.click(lightBtn);
    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('switch', { name: 'Private Account' }));
    await waitFor(() => {
      expect(profileService.updateProfile).toHaveBeenCalledWith('u1', {
        is_private: true,
      });
      expect(authValue.refreshProfile).toHaveBeenCalled();
    });
  });

  it('deactivates own account after modal confirmation', async () => {
    const user = userEvent.setup();
    profileService.deactivateOwnAccount.mockResolvedValueOnce();
    const { authValue } = renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Deactivate Account' })
    );
    expect(
      screen.getByRole('dialog', { name: 'Deactivate Account?' })
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Confirm Deactivate' })
    );
    await waitFor(() => {
      expect(profileService.deactivateOwnAccount).toHaveBeenCalled();
      expect(authValue.refreshProfile).toHaveBeenCalled();
    });
  });

  it('prevents active admin permanent self-deletion without prior demotion', async () => {
    const user = userEvent.setup();
    renderSettings({ isAdmin: true, role: 'admin' });

    await user.click(screen.getByRole('button', { name: 'Delete Account' }));
    expect(
      screen.getByText(/Active Admin accounts must be demoted before permanent deletion/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Permanently Delete' })
    ).not.toBeInTheDocument();
  });

  it('re-authenticates before requesting permanent account deletion', async () => {
    const user = userEvent.setup();
    authService.signIn.mockResolvedValueOnce({ user: { id: 'u1' } });
    profileService.requestPermanentDeletion.mockResolvedValueOnce({ ok: true });
    const { authValue } = renderSettings();

    await user.click(screen.getByRole('button', { name: 'Delete Account' }));
    await user.type(screen.getByLabelText(/Confirmation/), '@tester');
    await user.type(screen.getByLabelText('Current Password'), 'secret123');
    await user.click(
      screen.getByRole('button', { name: 'Permanently Delete' })
    );

    await waitFor(() => {
      expect(authService.signIn).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'secret123',
      });
      expect(profileService.requestPermanentDeletion).toHaveBeenCalled();
      expect(authValue.signOut).toHaveBeenCalled();
    });
  });

  it('links to the Blocked Users management screen from Privacy & Activity', () => {
    renderSettings();
    const link = screen.getByRole('link', { name: /Blocked Users/i });
    expect(link).toHaveAttribute('href', '/settings/blocked-users');
  });
});
