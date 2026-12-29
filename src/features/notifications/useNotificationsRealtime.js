import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../config/supabase.js';
import { notificationService } from '../../services/notificationService.js';
import { notificationKeys } from './notificationUtils.js';

export function useUnreadNotificationCount({ userId, enabled = true }) {
  return useQuery({
    queryKey: notificationKeys.unreadCount(userId),
    enabled: Boolean(enabled && userId && supabase),
    staleTime: 60_000,
    queryFn: () => notificationService.getUnreadNotificationCount(),
  });
}

export function useNotificationsRealtime({ userId, enabled = true }) {
  const queryClient = useQueryClient();
  const hasSubscribedOnceRef = useRef(false);

  useEffect(() => {
    if (!enabled || !userId || !supabase) return undefined;

    hasSubscribedOnceRef.current = false;
    const channel = supabase
      .channel(`notifications:${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${userId}`,
        },
        () => {
          queryClient.invalidateQueries({
            queryKey: notificationKeys.unreadCount(userId),
          });
          queryClient.invalidateQueries({
            queryKey: notificationKeys.list(userId),
          });
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnceRef.current) {
            queryClient.invalidateQueries({
              queryKey: notificationKeys.unreadCount(userId),
            });
            queryClient.invalidateQueries({
              queryKey: notificationKeys.list(userId),
            });
          } else {
            hasSubscribedOnceRef.current = true;
          }
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [enabled, queryClient, userId]);
}
