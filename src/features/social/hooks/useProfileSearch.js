import { useCallback, useEffect, useRef, useState } from 'react';
import { socialService } from '../../../services/socialService.js';

/**
 * Debounced, paginated active user profile search hook.
 */
export function useProfileSearch({ debounceMs = 300, pageSize = 20 } = {}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [loadMoreError, setLoadMoreError] = useState('');
  const [hasSearched, setHasSearched] = useState(false);
  const requestSeqRef = useRef(0);

  const trimmedQuery = query.trim();

  const executeSearch = useCallback(
    async (searchText) => {
      const seq = ++requestSeqRef.current;

      if (!searchText) {
        setItems([]);
        setNextOffset(0);
        setHasMore(false);
        setIsLoading(false);
        setError('');
        setLoadMoreError('');
        setHasSearched(false);
        return;
      }

      setIsLoading(true);
      setError('');
      setLoadMoreError('');
      try {
        const result = await socialService.searchProfiles(searchText, {
          limit: pageSize,
          offset: 0,
        });
        if (seq !== requestSeqRef.current) return;
        setItems(result.items);
        setNextOffset(result.nextOffset);
        setHasMore(result.hasMore);
        setHasSearched(true);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err.message || 'Unable to search users right now.');
        setHasSearched(true);
      } finally {
        if (seq === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    },
    [pageSize]
  );

  useEffect(() => {
    if (!trimmedQuery) {
      ++requestSeqRef.current;
      setItems([]);
      setNextOffset(0);
      setHasMore(false);
      setIsLoading(false);
      setError('');
      setLoadMoreError('');
      setHasSearched(false);
      return undefined;
    }

    const timer = setTimeout(() => {
      executeSearch(trimmedQuery);
    }, debounceMs);

    return () => clearTimeout(timer);
  }, [trimmedQuery, debounceMs, executeSearch]);

  const loadMore = useCallback(async () => {
    if (!trimmedQuery || !hasMore || isLoadingMore) return;
    const seq = requestSeqRef.current;
    setIsLoadingMore(true);
    setLoadMoreError('');
    try {
      const result = await socialService.searchProfiles(trimmedQuery, {
        limit: pageSize,
        offset: nextOffset,
      });
      if (seq !== requestSeqRef.current) return;
      setItems((prev) => [...prev, ...result.items]);
      setNextOffset(result.nextOffset);
      setHasMore(result.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setLoadMoreError(err.message || 'Unable to load more search results.');
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  }, [trimmedQuery, hasMore, isLoadingMore, pageSize, nextOffset]);

  const retry = useCallback(() => {
    executeSearch(trimmedQuery);
  }, [executeSearch, trimmedQuery]);

  const clear = useCallback(() => {
    setQuery('');
  }, []);

  return {
    query,
    trimmedQuery,
    setQuery,
    items,
    hasMore,
    hasSearched,
    isLoading,
    isLoadingMore,
    error,
    loadMoreError,
    loadMore,
    retry,
    clear,
  };
}
