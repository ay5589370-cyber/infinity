import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../../core/auth/useAuth.js';
import { authService } from '../../services/authService.js';
import { profileService } from '../../services/profileService.js';
import { LoginPage } from './LoginPage.jsx';
import { SignupPage } from './SignupPage.jsx';
import { OnboardingPage } from './OnboardingPage.jsx';
import { SuspendedPage } from './SuspendedPage.jsx';

vi.mock('../../services/authService.js', () => ({
  authService: {
    signIn: vi.fn(),
    signUp: vi.fn(),
    resendVerificationEmail: vi.fn(),
    requestPasswordReset: vi.fn(),
    updatePassword: vi.fn(),
    signOut: vi.fn(),
  },
}));

vi.mock('../../services/profileService.js', () => ({
  validateUsernameFormat: vi.fn((name) => {
    const clean = (name || '').trim();
    if (!/^[a-zA-Z0-9._]{3,30}$/.test(clean)) {
      return 'Username must be 3–30 characters using letters, numbers, dots, or underscores.';
    }
    return null;
  }),
  profileService: {
    isUsernameAvailable: vi.fn(),
    createProfile: vi.fn(),
    uploadAvatar: vi.fn(),
    reactivateOwnAccount: vi.fn(),
  },
}));

function buildAuth(overrides = {}) {
  return {
    session: { user: { id: 'user-1', email: 'u@example.com' } },
    user: { id: 'user-1', email: 'u@example.com' },
    profile: null,
    role: 'user',
    isLoading: false,
    authError: null,
    isAuthenticated: true,
    hasProfile: false,
    isAdmin: false,
    isSuspended: false,
    isDeactivated: false,
    isActiveAccount: false,
    refreshProfile: vi.fn().mockResolvedValue(null),
    signOut: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('Phase 2 Auth pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('validates login fields and submits credentials with redirect notice', async () => {
    const user = userEvent.setup();
    authService.signIn.mockResolvedValueOnce({ user: { id: 'u1' } });

    render(
      <MemoryRouter initialEntries={['/login?redirect=%2Freels%2F7']}>
        <LoginPage />
      </MemoryRouter>
    );

    expect(screen.getByText('/reels/7')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Please enter both your email and password.'
    );

    await user.type(screen.getByLabelText('Email'), 'alice@example.com');
    await user.type(screen.getByLabelText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(authService.signIn).toHaveBeenCalledWith({
        email: 'alice@example.com',
        password: 'password123',
      });
    });
  });

  it('shows email verification state after signup when confirmation is required', async () => {
    const user = userEvent.setup();
    authService.signUp.mockResolvedValueOnce({ user: { id: 'u2' }, session: null });
    authService.resendVerificationEmail.mockResolvedValueOnce();

    render(
      <MemoryRouter>
        <SignupPage />
      </MemoryRouter>
    );

    await user.type(screen.getByLabelText('Email'), 'bob@example.com');
    await user.type(screen.getByLabelText(/Password \(min 8/), 'strongpass1');
    await user.type(screen.getByLabelText('Confirm Password'), 'strongpass1');
    await user.click(screen.getByRole('button', { name: 'Sign Up' }));

    expect(
      await screen.findByRole('heading', { name: 'Verify your email' })
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Resend Verification Email' })
    );
    await waitFor(() => {
      expect(authService.resendVerificationEmail).toHaveBeenCalledWith(
        'bob@example.com'
      );
    });
  });

  it('checks username availability with debounce and creates profile during onboarding', async () => {
    const user = userEvent.setup();
    profileService.isUsernameAvailable.mockResolvedValueOnce(true);
    profileService.createProfile.mockResolvedValueOnce({ id: 'user-1' });
    const authValue = buildAuth();

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter>
          <OnboardingPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );

    await user.type(screen.getByLabelText(/Username/), 'infinity_creator');
    await user.type(screen.getByLabelText('Full Name'), 'Infinity Creator');

    expect(
      await screen.findByText('Username is available.')
    ).toBeInTheDocument();
    expect(profileService.isUsernameAvailable).toHaveBeenCalledWith(
      'infinity_creator'
    );

    await user.click(screen.getByRole('button', { name: 'Continue to Infinity' }));
    await waitFor(() => {
      expect(profileService.createProfile).toHaveBeenCalledWith({
        id: 'user-1',
        username: 'infinity_creator',
        fullName: 'Infinity Creator',
        bio: '',
        avatarPath: null,
      });
      expect(authValue.refreshProfile).toHaveBeenCalled();
    });
  });

  it('renders Reactivate button for deactivated accounts but not suspended accounts', async () => {
    const user = userEvent.setup();
    profileService.reactivateOwnAccount.mockResolvedValueOnce();
    const deactivatedAuth = buildAuth({ isDeactivated: true });

    const { unmount } = render(
      <AuthContext.Provider value={deactivatedAuth}>
        <MemoryRouter>
          <SuspendedPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );

    expect(
      screen.getByRole('heading', { name: 'Account Deactivated' })
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Reactivate Account' })
    );
    await waitFor(() => {
      expect(profileService.reactivateOwnAccount).toHaveBeenCalled();
      expect(deactivatedAuth.refreshProfile).toHaveBeenCalled();
    });
    unmount();

    render(
      <AuthContext.Provider value={buildAuth({ isSuspended: true })}>
        <MemoryRouter>
          <SuspendedPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    expect(
      screen.getByRole('heading', { name: 'Account Suspended' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Reactivate Account' })
    ).not.toBeInTheDocument();
  });
});
