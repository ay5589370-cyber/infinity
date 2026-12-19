import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../core/auth/useAuth.js';
import { socialService } from '../../../services/socialService.js';

function usePaginatedFollowList(fetcher, targetUserId, { enabled = true, pageSize = 20 } = {}) {
  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [loadMoreError, setLoadMoreError] = useState('');
  const requestSeqRef = useRef(0);

  const loadInitial = useCallback(async () => {
    const seq = ++requestSeqRef.current;

    if (!enabled || !targetUserId) {
      setItems([]);
      setNextCursor(null);
      setHasMore(false);
      setIsLoading(false);
      setError('');
      setLoadMoreError('');
      return;
    }

    setIsLoading(true);
    setError('');
    setLoadMoreError('');
    try {
      const page = await fetcher(targetUserId, { limit: pageSize, cursor: null });
      if (seq !== requestSeqRef.current) return;
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err.message || 'Unable to load users.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [fetcher, targetUserId, enabled, pageSize]);

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    setHasMore(false);
    setLoadMoreError('');
    loadInitial();
  }, [loadInitial]);

  const loadMore = useCallback(async () => {
    if (!enabled || !targetUserId || !hasMore || !nextCursor || isLoadingMore) {
      return;
    }
    const seq = requestSeqRef.current;
    setIsLoadingMore(true);
    setLoadMoreError('');
    try {
      const page = await fetcher(targetUserId, {
        limit: pageSize,
        cursor: nextCursor,
      });
      if (seq !== requestSeqRef.current) return;
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setLoadMoreError(err.message || 'Unable to load more users.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  }, [fetcher, targetUserId, enabled, hasMore, nextCursor, isLoadingMore, pageSize]);

  return {
    items,
    setItems,
    hasMore,
    isLoading,
    isLoadingMore,
    error,
    loadMoreError,
    reload: loadInitial,
    loadMore,
  };
}

/**
 * Loads paginated followers for a profile and supports removing followers on own profile.
 */
export function useFollowers(targetUserId, options = {}) {
  const { refreshProfile } = useAuth();
  const list = usePaginatedFollowList(
    socialService.getFollowers,
    targetUserId,
    options
  );
  const [removingUserId, setRemovingUserId] = useState(null);
  const [actionError, setActionError] = useState('');

  const removeFollower = useCallback(
    async (followerUserId) => {
      setRemovingUserId(followerUserId);
      setActionError('');
      try {
        await socialService.removeFollower(followerUserId);
        list.setItems((prev) =>
          prev.filter((entry) => entry.profile?.id !== followerUserId)
        );
        if (typeof refreshProfile === 'function') {
          await refreshProfile();
        }
        return true;
      } catch (err) {
        setActionError(err.message || 'Unable to remove follower.');
        return false;
      } finally {
        setRemovingUserId(null);
      }
    },
    [list, refreshProfile]
  );

  return {
    ...list,
    removingUserId,
    actionError,
    removeFollower,
  };
}

/**
 * Loads paginated following list for a profile.
 */
export function useFollowing(targetUserId, options = {}) {
  return usePaginatedFollowList(
    socialService.getFollowing,
    targetUserId,
    options
  );
}
