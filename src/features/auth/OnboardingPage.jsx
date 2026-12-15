import { useEffect, useState } from 'react';
import { Camera, CheckCircle2, LogOut, XCircle } from 'lucide-react';
import { useAuth } from '../../core/auth/useAuth.js';
import {
  profileService,
  validateUsernameFormat,
} from '../../services/profileService.js';
import { InfinityLogo } from '../../components/ui/InfinityLogo.jsx';

export function OnboardingPage() {
  const { user, refreshProfile, signOut } = useAuth();
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [bio, setBio] = useState('');
  const [avatarFile, setAvatarFile] = useState(null);
  const [avatarPreview, setAvatarPreview] = useState('');
  const [usernameStatus, setUsernameStatus] = useState('idle'); // idle | checking | available | taken | invalid
  const [usernameFeedback, setUsernameFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const clean = username.trim();
    if (!clean) {
      setUsernameStatus('idle');
      setUsernameFeedback('');
      return undefined;
    }

    const formatErr = validateUsernameFormat(clean);
    if (formatErr) {
      setUsernameStatus('invalid');
      setUsernameFeedback(formatErr);
      return undefined;
    }

    setUsernameStatus('checking');
    setUsernameFeedback('Checking availability...');
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const available = await profileService.isUsernameAvailable(clean);
        if (cancelled) return;
        setUsernameStatus(available ? 'available' : 'taken');
        setUsernameFeedback(
          available ? 'Username is available.' : 'Username is already taken.'
        );
      } catch {
        if (cancelled) return;
        setUsernameStatus('invalid');
        setUsernameFeedback('Could not check username right now.');
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [username]);

  const handleAvatarChange = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setAvatarFile(file);
    setAvatarPreview(URL.createObjectURL(file));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');

    const formatErr = validateUsernameFormat(username);
    if (formatErr) {
      setError(formatErr);
      return;
    }
    if (usernameStatus === 'taken') {
      setError('Please choose another username.');
      return;
    }

    setSubmitting(true);
    try {
      let avatarPath = null;
      if (avatarFile) {
        avatarPath = await profileService.uploadAvatar(user.id, avatarFile);
      }
      await profileService.createProfile({
        id: user.id,
        username,
        fullName,
        bio,
        avatarPath,
      });
      await refreshProfile();
    } catch (err) {
      setError(err?.message || 'Could not complete onboarding.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 py-8 text-[var(--text-primary)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <InfinityLogo />
          <button
            type="button"
            onClick={() => signOut()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </div>

        <h1 className="mt-4 text-xl font-bold">Complete Your Profile</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Pick a unique handle to get started on Infinity.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-[var(--status-danger)]/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
          <div className="flex items-center gap-4">
            <label
              htmlFor="onboarding-avatar"
              className="relative flex h-16 w-16 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)]"
            >
              {avatarPreview ? (
                <img
                  src={avatarPreview}
                  alt="Avatar preview"
                  className="h-full w-full object-cover"
                />
              ) : (
                <Camera
                  className="h-6 w-6 text-[var(--text-secondary)]"
                  aria-hidden="true"
                />
              )}
              <input
                id="onboarding-avatar"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleAvatarChange}
                className="sr-only"
              />
            </label>
            <div className="text-xs text-[var(--text-secondary)]">
              <p className="font-semibold text-[var(--text-primary)]">
                Profile photo (optional)
              </p>
              <p>JPEG, PNG, or WebP up to 2 MB</p>
            </div>
          </div>

          <div>
            <label
              htmlFor="onboarding-username"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Username *
            </label>
            <input
              id="onboarding-username"
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. alex.creates"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)]"
            />
            {usernameFeedback && (
              <p
                role="status"
                className={`mt-1.5 flex items-center gap-1.5 text-xs ${
                  usernameStatus === 'available'
                    ? 'text-[var(--status-success)]'
                    : usernameStatus === 'checking'
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--status-danger)]'
                }`}
              >
                {usernameStatus === 'available' && (
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {(usernameStatus === 'taken' || usernameStatus === 'invalid') && (
                  <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{usernameFeedback}</span>
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="onboarding-fullname"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Full Name
            </label>
            <input
              id="onboarding-fullname"
              type="text"
              maxLength={60}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Your display name"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-base text-[var(--text-primary)]"
            />
          </div>

          <div>
            <label
              htmlFor="onboarding-bio"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Bio
            </label>
            <textarea
              id="onboarding-bio"
              rows={2}
              maxLength={160}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Tell people about yourself"
              className="mt-1 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 text-base text-[var(--text-primary)]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || usernameStatus === 'checking'}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {submitting ? 'Saving profile...' : 'Continue to Infinity'}
          </button>
        </form>
      </div>
    </main>
  );
}
