import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../core/auth/useAuth.js';
import { socialService } from '../../../services/socialService.js';

/**
 * Loads the current user's blocked accounts with cursor pagination and unblock actions.
 */
export function useBlockedUsers({ pageSize = 20 } = {}) {
  const { user } = useAuth();
  const userId = user?.id || null;

  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [unblockingUserId, setUnblockingUserId] = useState(null);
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
      const page = await socialService.getBlockedUsers({
        limit: pageSize,
        cursor: null,
      });
      if (seq !== requestSeqRef.current) return;
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err.message || 'Unable to load blocked accounts.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [userId, pageSize]);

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
      const page = await socialService.getBlockedUsers({
        limit: pageSize,
        cursor: nextCursor,
      });
      if (seq !== requestSeqRef.current) return;
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setLoadMoreError(err.message || 'Unable to load more blocked accounts.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  }, [userId, pageSize, hasMore, nextCursor, isLoadingMore]);

  const unblock = useCallback(async (targetUserId) => {
    setUnblockingUserId(targetUserId);
    setActionError('');
    try {
      await socialService.unblockUser(targetUserId);
      setItems((prev) =>
        prev.filter((entry) => entry.profile?.id !== targetUserId)
      );
      return true;
    } catch (err) {
      setActionError(err.message || 'Unable to unblock account.');
      return false;
    } finally {
      setUnblockingUserId(null);
    }
  }, []);

  return {
    items,
    hasMore,
    isLoading,
    isLoadingMore,
    unblockingUserId,
    error,
    loadMoreError,
    actionError,
    reload: loadInitial,
    loadMore,
    unblock,
  };
}
