import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Ban,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Power,
  Sun,
  Trash2,
} from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import { useTheme } from '../../core/theme/useTheme.js';
import { authService } from '../../services/authService.js';
import { profileService } from '../../services/profileService.js';
import { NotificationPreferencesCard } from '../notifications/components/NotificationPreferencesCard.jsx';

const THEME_OPTIONS = [
  { id: 'dark', label: 'Dark (Default)', icon: Moon },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'system', label: 'System', icon: Monitor },
];

export function SettingsPage() {
  const navigate = useNavigate();
  const { themeMode, resolvedTheme, setThemeMode } = useTheme();
  const { user, profile, isAdmin, refreshProfile, signOut } = useAuth();

  const [busyAction, setBusyAction] = useState('');
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  const [showDeactivateModal, setShowDeactivateModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');

  const handleTogglePrivacy = async () => {
    if (!user?.id || !profile) return;
    setBusyAction('privacy');
    setFeedback({ type: '', message: '' });
    try {
      await profileService.updateProfile(user.id, {
        is_private: !profile.is_private,
      });
      await refreshProfile();
      setFeedback({
        type: 'success',
        message: !profile.is_private
          ? 'Your account is now private.'
          : 'Your account is now public.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to update privacy preference.',
      });
    } finally {
      setBusyAction('');
    }
  };

  const handleToggleActivity = async () => {
    if (!user?.id || !profile) return;
    setBusyAction('activity');
    setFeedback({ type: '', message: '' });
    try {
      await profileService.updateProfile(user.id, {
        show_activity_status: !profile.show_activity_status,
      });
      await refreshProfile();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to update activity status.',
      });
    } finally {
      setBusyAction('');
    }
  };

  const handleSendPasswordReset = async () => {
    if (!user?.email) return;
    setBusyAction('reset');
    setFeedback({ type: '', message: '' });
    try {
      await authService.requestPasswordReset(user.email);
      setFeedback({
        type: 'success',
        message: `Password reset email sent to ${user.email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to send password reset email.',
      });
    } finally {
      setBusyAction('');
    }
  };

  const handleSignOut = async () => {
    setBusyAction('signout');
    try {
      await signOut();
      navigate(ROUTES.LOGIN, { replace: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to sign out right now.',
      });
      setBusyAction('');
    }
  };

  const handleConfirmDeactivate = async () => {
    setBusyAction('deactivate');
    setFeedback({ type: '', message: '' });
    try {
      await profileService.deactivateOwnAccount();
      await refreshProfile();
      setShowDeactivateModal(false);
      navigate(ROUTES.SUSPENDED, { replace: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to deactivate account.',
      });
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmDelete = async (event) => {
    event.preventDefault();
    if (isAdmin) return;
    if (!user?.email) return;

    const expected = profile?.username ? `@${profile.username}` : 'DELETE';
    if (deleteConfirmText.trim() !== expected) {
      setFeedback({
        type: 'error',
        message: `Type "${expected}" to confirm permanent deletion.`,
      });
      return;
    }

    setBusyAction('delete');
    setFeedback({ type: '', message: '' });
    try {
      await authService.signIn({
        email: user.email,
        password: deletePassword,
      });
      await profileService.requestPermanentDeletion();
      await signOut();
      navigate(ROUTES.LOGIN, { replace: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err?.message ||
          'Account deletion verification or service failed. Please verify your password.',
      });
    } finally {
      setBusyAction('');
    }
  };

  const deleteConfirmExpected = profile?.username
    ? `@${profile.username}`
    : 'DELETE';

  return (
    <div className="space-y-5">
      <h1 className="text-lg font-bold text-[var(--text-primary)]">Settings</h1>

      {feedback.message && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`rounded-xl border px-4 py-3 text-xs ${
            feedback.type === 'error'
              ? 'border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 text-[var(--status-danger)]'
              : 'border-[var(--status-success)]/40 bg-[var(--status-success)]/10 text-[var(--status-success)]'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Appearance */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Appearance ({resolvedTheme})
        </h2>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {THEME_OPTIONS.map((option) => {
            const Icon = option.icon;
            const active = themeMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => setThemeMode(option.id)}
                aria-pressed={active}
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/15 text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Privacy & Activity */}
      <NotificationPreferencesCard />

      <section className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Privacy &amp; Activity
        </h2>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
              <span className="text-sm font-medium text-[var(--text-primary)]">
                Private Account
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Only approved followers can see your future posts and reels.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Private Account"
            aria-checked={Boolean(profile?.is_private)}
            disabled={busyAction === 'privacy'}
            onClick={handleTogglePrivacy}
            className={`min-h-[44px] min-w-[64px] rounded-xl px-3 text-xs font-semibold transition-colors ${
              profile?.is_private
                ? 'bg-[var(--accent-primary)] text-white'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)]'
            }`}
          >
            {profile?.is_private ? 'Private' : 'Public'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3">
          <div>
            <span className="text-sm font-medium text-[var(--text-primary)]">
              Show Activity Status
            </span>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Let people you message see when you are active.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Show Activity Status"
            aria-checked={Boolean(profile?.show_activity_status)}
            disabled={busyAction === 'activity'}
            onClick={handleToggleActivity}
            className={`min-h-[44px] min-w-[64px] rounded-xl px-3 text-xs font-semibold transition-colors ${
              profile?.show_activity_status
                ? 'bg-[var(--accent-primary)] text-white'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)]'
            }`}
          >
            {profile?.show_activity_status ? 'On' : 'Off'}
          </button>
        </div>

        <Link
          to={ROUTES.BLOCKED_USERS}
          className="flex min-h-[44px] items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 transition hover:border-[var(--accent-primary)]"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Ban className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
              <span className="text-sm font-medium text-[var(--text-primary)]">
                Blocked Users
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Review and unblock accounts you have blocked.
            </p>
          </div>
          <span className="text-xs font-semibold text-[var(--accent-primary)]">
            Manage
          </span>
        </Link>
      </section>

      {/* Security & Session */}
      <section className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Security &amp; Session
        </h2>
        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={busyAction === 'reset'}
            onClick={handleSendPasswordReset}
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] disabled:opacity-60"
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            <span>
              {busyAction === 'reset'
                ? 'Sending Reset...'
                : 'Send Password Reset Email'}
            </span>
          </button>

          <button
            type="button"
            disabled={busyAction === 'signout'}
            onClick={handleSignOut}
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>{busyAction === 'signout' ? 'Signing Out...' : 'Sign Out'}</span>
          </button>
        </div>
      </section>

      {/* Account Lifecycle */}
      <section className="space-y-3 rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--bg-secondary)] p-5">
        <h2 className="text-sm font-semibold text-[var(--status-danger)]">
          Account Lifecycle
        </h2>
        <p className="text-xs text-[var(--text-secondary)]">
          Temporarily hide your profile with deactivation, or permanently delete
          your account.
        </p>

        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setShowDeactivateModal(true)}
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--status-danger)]"
          >
            <Power className="h-4 w-4" aria-hidden="true" />
            <span>Deactivate Account</span>
          </button>

          <button
            type="button"
            onClick={() => setShowDeleteModal(true)}
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 px-4 text-xs font-semibold text-[var(--status-danger)]"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Delete Account</span>
          </button>
        </div>
      </section>

      {/* Deactivate Modal */}
      {showDeactivateModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="deactivate-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6">
            <div className="flex items-center gap-2 text-[var(--status-danger)]">
              <Power className="h-5 w-5" aria-hidden="true" />
              <h3 id="deactivate-title" className="text-base font-bold">
                Deactivate Account?
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              Your profile will be hidden while deactivated. You can reactivate
              anytime by signing back in.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowDeactivateModal(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-xs font-semibold text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction === 'deactivate'}
                onClick={handleConfirmDeactivate}
                className="min-h-[44px] flex-1 rounded-xl bg-[var(--status-danger)] text-xs font-semibold text-white disabled:opacity-60"
              >
                {busyAction === 'deactivate'
                  ? 'Deactivating...'
                  : 'Confirm Deactivate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Delete Modal */}
      {showDeleteModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--status-danger)]/40 bg-[var(--bg-secondary)] p-6">
            <div className="flex items-center gap-2 text-[var(--status-danger)]">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              <h3 id="delete-title" className="text-base font-bold">
                Delete Account Permanently
              </h3>
            </div>

            {isAdmin ? (
              <div className="space-y-4">
                <p className="rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 p-3 text-xs leading-relaxed text-[var(--status-danger)]">
                  Active Admin accounts must be demoted before permanent
                  deletion so audit history remains protected.
                </p>
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(false)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-xs font-semibold text-[var(--text-primary)]"
                >
                  Close
                </button>
              </div>
            ) : (
              <form onSubmit={handleConfirmDelete} className="space-y-3">
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  This action is permanent. Enter your password and type{' '}
                  <strong className="text-[var(--text-primary)]">
                    {deleteConfirmExpected}
                  </strong>{' '}
                  to confirm.
                </p>

                <div>
                  <label
                    htmlFor="delete-confirm-input"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Confirmation ({deleteConfirmExpected})
                  </label>
                  <input
                    id="delete-confirm-input"
                    type="text"
                    required
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder={deleteConfirmExpected}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-sm text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="delete-password-input"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Current Password
                  </label>
                  <input
                    id="delete-password-input"
                    type="password"
                    required
                    value={deletePassword}
                    onChange={(e) => setDeletePassword(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-sm text-[var(--text-primary)]"
                  />
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowDeleteModal(false)}
                    className="min-h-[44px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-xs font-semibold text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === 'delete'}
                    className="min-h-[44px] flex-1 rounded-xl bg-[var(--status-danger)] text-xs font-semibold text-white disabled:opacity-60"
                  >
                    {busyAction === 'delete'
                      ? 'Deleting...'
                      : 'Permanently Delete'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
