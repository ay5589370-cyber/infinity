import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../core/auth/useAuth.js';
import { socialService } from '../../../services/socialService.js';

const EMPTY_RELATIONSHIP = {
  isSelf: false,
  isFollowing: false,
  isFollowedBy: false,
  hasOutgoingRequest: false,
  outgoingRequestId: null,
  hasIncomingRequest: false,
  incomingRequestId: null,
  isBlockedByMe: false,
};

const CONCURRENT_REFRESH_ERROR_CODES = new Set([
  'STALE_REQUEST',
  'DUPLICATE',
  'POLICY_DENIED',
  'REQUEST_UNAVAILABLE',
]);

/**
 * Manages the relationship state and mutations between the viewer and a target profile.
 */
export function useRelationship(targetProfile, { onMutated } = {}) {
  const { user, refreshProfile } = useAuth();
  const targetUserId = targetProfile?.id || null;
  const isPrivateTarget = Boolean(targetProfile?.is_private);
  const viewerId = user?.id || null;

  const [relationship, setRelationship] = useState(EMPTY_RELATIONSHIP);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const requestSeqRef = useRef(0);
  const targetUserIdRef = useRef(targetUserId);
  targetUserIdRef.current = targetUserId;

  const loadRelationship = useCallback(
    async ({ preserveError = false } = {}) => {
      const seq = ++requestSeqRef.current;
      const requestedTargetId = targetUserId;

      if (!viewerId || !requestedTargetId) {
        setRelationship(EMPTY_RELATIONSHIP);
        setIsLoading(false);
        if (!preserveError) setError('');
        return null;
      }

      if (viewerId === requestedTargetId) {
        const selfState = { ...EMPTY_RELATIONSHIP, isSelf: true };
        setRelationship(selfState);
        setIsLoading(false);
        if (!preserveError) setError('');
        return selfState;
      }

      setIsLoading(true);
      if (!preserveError) setError('');
      try {
        const status =
          await socialService.getRelationshipStatus(requestedTargetId);
        if (
          seq !== requestSeqRef.current ||
          requestedTargetId !== targetUserIdRef.current
        ) {
          return null;
        }
        setRelationship(status);
        return status;
      } catch (err) {
        if (
          seq !== requestSeqRef.current ||
          requestedTargetId !== targetUserIdRef.current
        ) {
          return null;
        }
        if (!preserveError) {
          setError(err.message || 'Unable to load relationship status.');
        }
        return null;
      } finally {
        if (
          seq === requestSeqRef.current &&
          requestedTargetId === targetUserIdRef.current
        ) {
          setIsLoading(false);
        }
      }
    },
    [viewerId, targetUserId]
  );

  useEffect(() => {
    setIsSubmitting(false);
    setError('');
    setRelationship(
      viewerId && targetUserId && viewerId === targetUserId
        ? { ...EMPTY_RELATIONSHIP, isSelf: true }
        : EMPTY_RELATIONSHIP
    );
    loadRelationship();
  }, [loadRelationship, viewerId, targetUserId]);

  const runMutation = useCallback(
    async (mutationFn, { refreshViewerProfile = true } = {}) => {
      const mutationTargetId = targetUserId;
      if (!mutationTargetId) return null;
      setIsSubmitting(true);
      setError('');
      try {
        const result = await mutationFn();
        if (mutationTargetId !== targetUserIdRef.current) return null;
        const tasks = [loadRelationship()];
        if (refreshViewerProfile && typeof refreshProfile === 'function') {
          tasks.push(refreshProfile());
        }
        if (typeof onMutated === 'function') {
          tasks.push(onMutated());
        }
        await Promise.allSettled(tasks);
        return result;
      } catch (err) {
        if (mutationTargetId !== targetUserIdRef.current) return null;
        setError(err.message || 'Action could not be completed.');
        if (CONCURRENT_REFRESH_ERROR_CODES.has(err?.code)) {
          const recoveryTasks = [loadRelationship({ preserveError: true })];
          if (typeof onMutated === 'function') {
            recoveryTasks.push(onMutated());
          }
          await Promise.allSettled(recoveryTasks);
        }
        return null;
      } finally {
        if (mutationTargetId === targetUserIdRef.current) {
          setIsSubmitting(false);
        }
      }
    },
    [targetUserId, loadRelationship, refreshProfile, onMutated]
  );

  const followOrRequest = useCallback(
    () =>
      runMutation(() =>
        isPrivateTarget
          ? socialService.requestFollow(targetUserId)
          : socialService.followUser(targetUserId)
      ),
    [runMutation, isPrivateTarget, targetUserId]
  );

  const unfollow = useCallback(
    () => runMutation(() => socialService.unfollowUser(targetUserId)),
    [runMutation, targetUserId]
  );

  const cancelRequest = useCallback(
    () =>
      runMutation(
        () =>
          socialService.cancelFollowRequest({
            requestId: relationship.outgoingRequestId,
            targetUserId,
          }),
        { refreshViewerProfile: false }
      ),
    [runMutation, relationship.outgoingRequestId, targetUserId]
  );

  const respondIncoming = useCallback(
    (action) =>
      runMutation(() =>
        socialService.respondToFollowRequest(
          relationship.incomingRequestId,
          action
        )
      ),
    [runMutation, relationship.incomingRequestId]
  );

  const block = useCallback(
    () => runMutation(() => socialService.blockUser(targetUserId)),
    [runMutation, targetUserId]
  );

  const unblock = useCallback(
    () =>
      runMutation(() => socialService.unblockUser(targetUserId), {
        refreshViewerProfile: false,
      }),
    [runMutation, targetUserId]
  );

  const clearError = useCallback(() => setError(''), []);

  return {
    relationship,
    isLoading,
    isSubmitting,
    error,
    clearError,
    reload: loadRelationship,
    followOrRequest,
    unfollow,
    cancelRequest,
    respondIncoming,
    block,
    unblock,
  };
}
