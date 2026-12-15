import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, CheckCircle2, XCircle } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import {
  profileService,
  validateUsernameFormat,
} from '../../services/profileService.js';

export function EditProfilePage() {
  const navigate = useNavigate();
  const { user, profile, refreshProfile } = useAuth();

  const [username, setUsername] = useState(profile?.username || '');
  const [fullName, setFullName] = useState(profile?.full_name || '');
  const [bio, setBio] = useState(profile?.bio || '');
  const [website, setWebsite] = useState(profile?.website || '');
  const [showActivityStatus, setShowActivityStatus] = useState(
    profile?.show_activity_status ?? true
  );
  const [avatarFile, setAvatarFile] = useState(null);
  const [avatarPreview, setAvatarPreview] = useState(
    profileService.getAvatarUrl(profile?.avatar_path) || ''
  );
  const [usernameStatus, setUsernameStatus] = useState('unchanged');
  const [usernameFeedback, setUsernameFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const clean = username.trim();
    const original = (profile?.username || '').trim();
    if (!clean || clean.toLowerCase() === original.toLowerCase()) {
      setUsernameStatus('unchanged');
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
  }, [username, profile?.username]);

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
      setError('Please choose an available username.');
      return;
    }
    const cleanWebsite = website.trim();
    if (cleanWebsite && !/^https?:\/\//i.test(cleanWebsite)) {
      setError('Website must start with http:// or https://');
      return;
    }
    if (bio.trim().length > 160) {
      setError('Bio must be 160 characters or fewer.');
      return;
    }

    setSaving(true);
    try {
      let avatarPath = profile?.avatar_path || null;
      if (avatarFile) {
        avatarPath = await profileService.uploadAvatar(user.id, avatarFile);
      }

      await profileService.updateProfile(user.id, {
        username,
        full_name: fullName,
        bio,
        website: cleanWebsite || null,
        avatar_path: avatarPath,
        show_activity_status: showActivityStatus,
      });

      await refreshProfile();
      navigate(ROUTES.PROFILE, { replace: true });
    } catch (err) {
      setError(err?.message || 'Unable to update profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5"
    >
      <h1 className="text-lg font-bold text-[var(--text-primary)]">
        Edit Profile
      </h1>

      <div className="flex items-center gap-4">
        <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)]">
          {avatarPreview ? (
            <img
              src={avatarPreview}
              alt="Avatar preview"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-[var(--text-secondary)]">
              No photo
            </div>
          )}
        </div>
        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]">
          <Camera className="h-4 w-4" aria-hidden="true" />
          <span>Change Photo</span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleAvatarChange}
            className="sr-only"
          />
        </label>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
        >
          {error}
        </div>
      )}

      <div>
        <label
          htmlFor="edit-username"
          className="block text-xs font-medium text-[var(--text-secondary)]"
        >
          Username
        </label>
        <input
          id="edit-username"
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
          maxLength={30}
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
        />
        {usernameFeedback && (
          <p
            aria-live="polite"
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
          htmlFor="edit-fullname"
          className="block text-xs font-medium text-[var(--text-secondary)]"
        >
          Full Name
        </label>
        <input
          id="edit-fullname"
          type="text"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          maxLength={60}
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
        />
      </div>

      <div>
        <div className="flex items-center justify-between">
          <label
            htmlFor="edit-bio"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Bio
          </label>
          <span className="text-[11px] text-[var(--text-secondary)]">
            {bio.length}/160
          </span>
        </div>
        <textarea
          id="edit-bio"
          rows={3}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          maxLength={160}
          className="mt-1.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor="edit-website"
          className="block text-xs font-medium text-[var(--text-secondary)]"
        >
          Website
        </label>
        <input
          id="edit-website"
          type="url"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          placeholder="https://example.com"
          maxLength={200}
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
        />
      </div>

      <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-2">
        <div>
          <span className="block text-sm font-medium text-[var(--text-primary)]">
            Show Activity Status
          </span>
          <span className="block text-xs text-[var(--text-secondary)]">
            Allow contacts to see when you were active.
          </span>
        </div>
        <input
          type="checkbox"
          checked={showActivityStatus}
          onChange={(e) => setShowActivityStatus(e.target.checked)}
          className="h-5 w-5 accent-[var(--accent-primary)]"
        />
      </label>

      <div className="flex gap-3 pt-2">
        <button
          type="button"
          onClick={() => navigate(ROUTES.PROFILE)}
          className="min-h-[44px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-sm font-semibold text-[var(--text-primary)]"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || usernameStatus === 'checking'}
          className="min-h-[44px] flex-1 rounded-xl bg-[var(--accent-primary)] text-sm font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
        >
          {saving ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}
