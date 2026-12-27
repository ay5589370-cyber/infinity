import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../config/supabase.js';
import { messagingKeys, upsertMessageInInfiniteData } from './messagingQueries.js';

export function useInboxRealtime({ userId, enabled = true }) {
  const queryClient = useQueryClient();
  const hasSubscribedOnceRef = useRef(false);

  useEffect(() => {
    if (!enabled || !userId || !supabase) return undefined;

    hasSubscribedOnceRef.current = false;
    const channel = supabase
      .channel(`inbox:${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversation_participants',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `sender_id=eq.${userId}`,
        },
        () => {
          queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnceRef.current) {
            queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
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

export function useConversationRealtime({
  conversationId,
  userId,
  enabled = true,
  onIncomingMessage,
}) {
  const queryClient = useQueryClient();
  const hasSubscribedOnceRef = useRef(false);
  const onIncomingRef = useRef(onIncomingMessage);
  onIncomingRef.current = onIncomingMessage;

  useEffect(() => {
    if (!enabled || !conversationId || !userId || !supabase) return undefined;

    hasSubscribedOnceRef.current = false;
    const channel = supabase
      .channel(`conversation:${conversationId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const newMsg = payload?.new;
          if (!newMsg?.id) return;
          queryClient.setQueryData(
            messagingKeys.messages(conversationId),
            (old) => upsertMessageInInfiniteData(old, newMsg)
          );
          queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
          onIncomingRef.current?.(newMsg);
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversation_participants',
          filter: `conversation_id=eq.${conversationId}`,
        },
        () => {
          queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnceRef.current) {
            queryClient.invalidateQueries({
              queryKey: messagingKeys.messages(conversationId),
            });
            queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
          } else {
            hasSubscribedOnceRef.current = true;
          }
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId, enabled, queryClient, userId]);
}
