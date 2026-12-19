import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../core/auth/useAuth.js';
import { socialService } from '../../../services/socialService.js';

/**
 * Manages incoming and outgoing follow requests with cursor pagination.
 */
export function useFollowRequests({ direction = 'incoming', pageSize = 20 } = {}) {
  const { user, refreshProfile } = useAuth();
  const userId = user?.id || null;

  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [processingId, setProcessingId] = useState(null);
  const [error, setError] = useState('');
  const [loadMoreError, setLoadMoreError] = useState('');
  const [actionError, setActionError] = useState('');
  const requestSeqRef = useRef(0);

  const loadInitial = useCallback(async () => {
    const seq = ++requestSeqRef.current;

    if (!userId) {
      setItems([]);
      setNextCursor(null);
      setHasMore(false);
      setIsLoading(false);
      setLoadMoreError('');
      return;
    }

    setIsLoading(true);
    setError('');
    setLoadMoreError('');
    try {
      const page = await socialService.getFollowRequests({
        direction,
        limit: pageSize,
        cursor: null,
      });
      if (seq !== requestSeqRef.current) return;
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err.message || 'Unable to load follow requests.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [userId, direction, pageSize]);

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    setHasMore(false);
    setActionError('');
    setLoadMoreError('');
    loadInitial();
  }, [loadInitial]);

  const loadMore = useCallback(async () => {
    if (!userId || !hasMore || !nextCursor || isLoadingMore) return;
    const seq = requestSeqRef.current;
    setIsLoadingMore(true);
    setLoadMoreError('');
    try {
      const page = await socialService.getFollowRequests({
        direction,
        limit: pageSize,
        cursor: nextCursor,
      });
      if (seq !== requestSeqRef.current) return;
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setLoadMoreError(err.message || 'Unable to load more follow requests.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  }, [userId, direction, pageSize, hasMore, nextCursor, isLoadingMore]);

  const respond = useCallback(
    async (requestId, action) => {
      setProcessingId(requestId);
      setActionError('');
      try {
        await socialService.respondToFollowRequest(requestId, action);
        setItems((prev) => prev.filter((item) => item.id !== requestId));
        if (action === 'accept' && typeof refreshProfile === 'function') {
          await refreshProfile();
        }
        return true;
      } catch (err) {
        setActionError(err.message || 'Unable to process follow request.');
        if (err.code === 'STALE_REQUEST') {
          setItems((prev) => prev.filter((item) => item.id !== requestId));
        }
        return false;
      } finally {
        setProcessingId(null);
      }
    },
    [refreshProfile]
  );

  const cancelOutgoing = useCallback(async (requestId, targetUserId) => {
    setProcessingId(requestId);
    setActionError('');
    try {
      await socialService.cancelFollowRequest({ requestId, targetUserId });
      setItems((prev) => prev.filter((item) => item.id !== requestId));
      return true;
    } catch (err) {
      setActionError(err.message || 'Unable to cancel follow request.');
      return false;
    } finally {
      setProcessingId(null);
    }
  }, []);

  return {
    items,
    hasMore,
    isLoading,
    isLoadingMore,
    processingId,
    error,
    loadMoreError,
    actionError,
    reload: loadInitial,
    loadMore,
    acceptRequest: (id) => respond(id, 'accept'),
    rejectRequest: (id) => respond(id, 'reject'),
    cancelRequest: cancelOutgoing,
  };
}
