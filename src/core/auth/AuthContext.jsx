import { useCallback, useEffect, useMemo, useState } from 'react';
import { authService } from '../../services/authService.js';
import { profileService } from '../../services/profileService.js';
import { queryClient } from '../query/queryClient.js';
import { AuthContext } from './useAuth.js';

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [role, setRole] = useState('user');
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  const loadUserIdentity = useCallback(async (nextSession) => {
    if (!nextSession?.user?.id) {
      setProfile(null);
      setRole('user');
      setAuthError(null);
      setIsLoading(false);
      return;
    }

    try {
      const [userProfile, userRole] = await Promise.all([
        profileService.getMyProfile(nextSession.user.id),
        profileService.getMyRole(nextSession.user.id),
      ]);
      setProfile(userProfile);
      setRole(userRole || 'user');
      setAuthError(null);
    } catch (err) {
      setAuthError(err?.message || 'Failed to load user profile.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    authService
      .getSession()
      .then((initialSession) => {
        if (!active) return;
        setSession(initialSession);
        return loadUserIdentity(initialSession);
      })
      .catch((err) => {
        if (!active) return;
        setAuthError(err?.message || 'Unable to verify session.');
        setIsLoading(false);
      });

    const subscription = authService.onAuthStateChange(
      (event, updatedSession) => {
        if (!active) return;
        setSession(updatedSession);

        if (event === 'SIGNED_OUT') {
          queryClient.clear();
          setProfile(null);
          setRole('user');
          setIsLoading(false);
          return;
        }

        if (
          event === 'SIGNED_IN' ||
          event === 'TOKEN_REFRESHED' ||
          event === 'USER_UPDATED'
        ) {
          setIsLoading(true);
          loadUserIdentity(updatedSession);
        }
      }
    );

    return () => {
      active = false;
      subscription?.unsubscribe?.();
    };
  }, [loadUserIdentity]);

  const refreshProfile = useCallback(async () => {
    if (!session?.user?.id) return null;
    const [userProfile, userRole] = await Promise.all([
      profileService.getMyProfile(session.user.id),
      profileService.getMyRole(session.user.id),
    ]);
    setProfile(userProfile);
    setRole(userRole || 'user');
    return userProfile;
  }, [session]);

  const signOut = useCallback(async () => {
    await authService.signOut();
    setSession(null);
    setProfile(null);
    setRole('user');
  }, []);

  const value = useMemo(
    () => ({
      session,
      user: session?.user || null,
      profile,
      role,
      isLoading,
      authError,
      isAuthenticated: Boolean(session?.user),
      hasProfile: Boolean(profile),
      isAdmin: role === 'admin',
      isSuspended: profile?.account_status === 'suspended',
      isDeactivated: profile?.account_status === 'deactivated',
      isActiveAccount: profile?.account_status === 'active',
      refreshProfile,
      signOut,
    }),
    [session, profile, role, isLoading, authError, refreshProfile, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
