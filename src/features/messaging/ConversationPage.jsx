import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ImagePlus,
  Loader2,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { useAuth } from '../../core/auth/useAuth.js';
import { ROUTES } from '../../config/constants.js';
import { profileService } from '../../services/profileService.js';
import { socialService } from '../../services/socialService.js';
import {
  getMessageAttachmentSignedUrls,
  invalidateMessageAttachmentUrl,
  MESSAGE_MAX_CHARS,
  MESSAGE_PAGE_SIZE,
  messagingService,
  validateMessageAttachmentFile,
} from '../../services/messagingService.js';
import {
  flattenMessagesPages,
  formatDateDivider,
  formatMessageTimestamp,
  messagingKeys,
  upsertMessageInInfiniteData,
} from './messagingQueries.js';
import { useConversationRealtime } from './useMessagingRealtime.js';

export function ConversationPage() {
  const { conversationId } = useParams();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [body, setBody] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedPreviewUrl, setSelectedPreviewUrl] = useState('');
  const [pendingRetry, setPendingRetry] = useState(null);
  const [composerError, setComposerError] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [signedUrls, setSignedUrls] = useState(() => new Map());
  const [failedAttachments, setFailedAttachments] = useState(() => new Set());

  const fileInputRef = useRef(null);
  const bottomRef = useRef(null);
  const lastMarkedIdRef = useRef(null);
  const prevLatestIdRef = useRef(null);
  const refreshedOnceRef = useRef(new Set());

  const conversationQuery = useQuery({
    queryKey: messagingKeys.conversation(conversationId),
    enabled: Boolean(conversationId && user?.id),
    queryFn: () => messagingService.getConversationDetails(conversationId, user.id),
  });

  const otherUserId = conversationQuery.data?.otherUser?.id ?? null;
  const isDeletedParticipant = Boolean(
    conversationQuery.data?.isDeletedParticipant ||
      (conversationQuery.isSuccess && !otherUserId)
  );

  const relationshipQuery = useQuery({
    queryKey: ['messaging', 'mutual-follow', conversationId, otherUserId],
    enabled: Boolean(conversationId && otherUserId && user?.id),
    staleTime: 30_000,
    queryFn: () => socialService.getRelationshipStatus(otherUserId),
  });

  const isMutualFollow = Boolean(
    relationshipQuery.data?.isFollowing && relationshipQuery.data?.isFollowedBy
  );
  const isReadOnlyConversation =
    isDeletedParticipant || (relationshipQuery.isSuccess && !isMutualFollow);
  const isComposerDisabled =
    isSending || (!isDeletedParticipant && relationshipQuery.isLoading) || isReadOnlyConversation;

  const messagesQuery = useInfiniteQuery({
    queryKey: messagingKeys.messages(conversationId),
    enabled: Boolean(conversationId && user?.id && conversationQuery.isSuccess),
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      messagingService.getMessagesPage({
        conversationId,
        limit: MESSAGE_PAGE_SIZE,
        beforeCreatedAt: pageParam?.beforeCreatedAt ?? null,
        beforeId: pageParam?.beforeId ?? null,
      }),
    getNextPageParam: (lastPage) =>
      lastPage?.hasMore ? lastPage.nextCursor : undefined,
  });

  const messages = useMemo(
    () => flattenMessagesPages(messagesQuery.data),
    [messagesQuery.data]
  );

  const latestMessage = messages[messages.length - 1] ?? null;

  const markLatestRead = useCallback(
    async (messageId) => {
      if (!conversationId || !messageId || !user?.id) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (lastMarkedIdRef.current === messageId) return;
      lastMarkedIdRef.current = messageId;
      try {
        await messagingService.markConversationRead({
          conversationId,
          lastReadMessageId: messageId,
        });
        queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });
      } catch {
        lastMarkedIdRef.current = null;
      }
    },
    [conversationId, queryClient, user?.id]
  );

  useConversationRealtime({
    conversationId,
    userId: user?.id,
    enabled: Boolean(conversationId && user?.id && conversationQuery.isSuccess),
    onIncomingMessage: (msg) => {
      if (msg?.id && msg.sender_id !== user?.id) {
        markLatestRead(msg.id);
      }
    },
  });

  useEffect(() => {
    lastMarkedIdRef.current = null;
    prevLatestIdRef.current = null;
    refreshedOnceRef.current.clear();
    setFailedAttachments(new Set());
  }, [conversationId]);

  useEffect(() => {
    if (!latestMessage?.id || latestMessage.sender_id === user?.id) return undefined;
    markLatestRead(latestMessage.id);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        markLatestRead(latestMessage.id);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [latestMessage?.id, latestMessage?.sender_id, markLatestRead, user?.id]);

  useEffect(() => {
    if (!latestMessage?.id) return;
    if (prevLatestIdRef.current !== latestMessage.id) {
      prevLatestIdRef.current = latestMessage.id;
      bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
    }
  }, [latestMessage?.id]);

  // Fetch signed URLs for message image attachments
  useEffect(() => {
    const paths = messages
      .map((m) => m.attachment_path)
      .filter(Boolean);
    if (paths.length === 0) return undefined;

    let cancelled = false;
    getMessageAttachmentSignedUrls(paths)
      .then((urlMap) => {
        if (cancelled) return;
        setSignedUrls(new Map(urlMap));
        setFailedAttachments((prev) => {
          const next = new Set(prev);
          for (const p of paths) {
            if (urlMap.has(p)) {
              next.delete(p);
            } else {
              next.add(p);
            }
          }
          return next;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setFailedAttachments((prev) => {
            const next = new Set(prev);
            for (const p of paths) next.add(p);
            return next;
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [messages]);

  useEffect(() => {
    return () => {
      if (selectedPreviewUrl) {
        URL.revokeObjectURL(selectedPreviewUrl);
      }
    };
  }, [selectedPreviewUrl]);

  const handleAttachmentError = useCallback(async (path, { manualRetry = false } = {}) => {
    if (!path) return;
    if (manualRetry) {
      refreshedOnceRef.current.delete(path);
      setFailedAttachments((prev) => {
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
    } else if (refreshedOnceRef.current.has(path)) {
      setFailedAttachments((prev) => new Set(prev).add(path));
      return;
    }

    refreshedOnceRef.current.add(path);
    invalidateMessageAttachmentUrl(path);
    try {
      const refreshed = await getMessageAttachmentSignedUrls([path]);
      const freshUrl = refreshed.get(path);
      if (!freshUrl) {
        setFailedAttachments((prev) => new Set(prev).add(path));
        return;
      }
      setSignedUrls((prev) => {
        const next = new Map(prev);
        next.set(path, freshUrl);
        return next;
      });
      setFailedAttachments((prev) => {
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
    } catch {
      setFailedAttachments((prev) => new Set(prev).add(path));
    }
  }, []);

  const clearSelectedAttachment = () => {
    if (selectedPreviewUrl) {
      URL.revokeObjectURL(selectedPreviewUrl);
    }
    setSelectedFile(null);
    setSelectedPreviewUrl('');
    setPendingRetry(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setComposerError('');
    try {
      validateMessageAttachmentFile(file);
      if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
      setSelectedFile(file);
      setSelectedPreviewUrl(URL.createObjectURL(file));
      setPendingRetry(null);
    } catch (err) {
      setComposerError(err?.message || 'Invalid image attachment.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSend = async (e) => {
    e.preventDefault();
    if (isComposerDisabled || !conversationId || !user?.id) return;

    const trimmed = body.trim();
    if (!trimmed && !selectedFile && !pendingRetry?.attachment) {
      setComposerError('Enter a message or attach an image before sending.');
      return;
    }
    if (body.length > MESSAGE_MAX_CHARS) {
      setComposerError('Message cannot exceed 2,000 characters.');
      return;
    }

    setComposerError('');
    setIsSending(true);

    const clientMsgId = pendingRetry?.clientMsgId || crypto.randomUUID();
    let uploadedAttachment = pendingRetry?.attachment || null;

    try {
      if (!uploadedAttachment && selectedFile) {
        uploadedAttachment = await messagingService.uploadMessageAttachment({
          conversationId,
          userId: user.id,
          file: selectedFile,
        });
      }

      const createdMessage = await messagingService.sendMessage({
        conversationId,
        body,
        clientMsgId,
        attachmentBucket: uploadedAttachment?.bucket ?? null,
        attachmentPath: uploadedAttachment?.path ?? null,
        attachmentMimeType: uploadedAttachment?.mimeType ?? null,
      });

      queryClient.setQueryData(
        messagingKeys.messages(conversationId),
        (old) => upsertMessageInInfiniteData(old, createdMessage)
      );
      queryClient.invalidateQueries({ queryKey: messagingKeys.inbox() });

      setBody('');
      clearSelectedAttachment();
      setPendingRetry(null);
    } catch (err) {
      // Preserve idempotency key & uploaded attachment so retries do not duplicate
      setPendingRetry({
        clientMsgId,
        attachment: uploadedAttachment,
      });
      if (String(err?.message || '').toLowerCase().includes('follow')) {
        queryClient.invalidateQueries({
          queryKey: ['messaging', 'mutual-follow', conversationId, otherUserId],
        });
      }
      setComposerError(err?.message || 'Failed to send message. Please retry.');
    } finally {
      setIsSending(false);
    }
  };

  if (conversationQuery.isLoading) {
    return (
      <div className="space-y-4" aria-label="Loading conversation">
        <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3.5">
          <div className="h-10 w-10 animate-pulse rounded-full bg-[var(--bg-primary)]" />
          <div className="space-y-1.5">
            <div className="h-3.5 w-32 animate-pulse rounded bg-[var(--bg-primary)]" />
            <div className="h-3 w-20 animate-pulse rounded bg-[var(--bg-primary)]" />
          </div>
        </div>
        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4">
          <div className="h-10 w-2/3 animate-pulse rounded-2xl bg-[var(--bg-primary)]" />
          <div className="ml-auto h-10 w-1/2 animate-pulse rounded-2xl bg-[var(--bg-primary)]" />
        </div>
      </div>
    );
  }

  if (conversationQuery.isError || !conversationQuery.data) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-6 text-center"
      >
        <AlertCircle
          className="mx-auto h-7 w-7 text-[var(--status-danger)]"
          aria-hidden="true"
        />
        <h1 className="mt-2 text-base font-semibold text-[var(--text-primary)]">
          Conversation unavailable
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          {conversationQuery.error?.message ||
            'You do not have access to this conversation.'}
        </p>
        <Link
          to={ROUTES.MESSAGES}
          className="mt-4 inline-flex min-h-[40px] items-center rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
        >
          Back to Messages
        </Link>
      </div>
    );
  }

  const otherUser = conversationQuery.data.otherUser;
  const otherAvatarUrl = profileService.getAvatarUrl(
    otherUser.avatar_path,
    otherUser.avatar_bucket
  );
  const otherInitial = (otherUser.username?.[0] || 'U').toUpperCase();
  const remainingChars = MESSAGE_MAX_CHARS - body.length;

  return (
    <div className="flex h-[calc(100dvh-8.5rem)] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
      {/* Conversation Header */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
        {isDeletedParticipant ? (
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-xs font-semibold text-[var(--accent-primary)]">
              D
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                Deleted user
              </h1>
              <p className="truncate text-xs text-[var(--text-muted)]">
                Account deleted
              </p>
            </div>
          </div>
        ) : (
          <Link
            to={`/u/${encodeURIComponent(otherUser.username)}`}
            className="flex min-w-0 items-center gap-3 hover:opacity-90"
          >
            {otherAvatarUrl ? (
              <img
                src={otherAvatarUrl}
                alt={otherUser.username}
                className="h-10 w-10 shrink-0 rounded-full object-cover"
              />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-xs font-semibold text-[var(--accent-primary)]">
                {otherInitial}
              </div>
            )}
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                {otherUser.full_name || otherUser.username}
              </h1>
              <p className="truncate text-xs text-[var(--text-muted)]">
                @{otherUser.username}
              </p>
            </div>
          </Link>
        )}
      </header>

      {/* Scrollable Message History */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messagesQuery.hasNextPage && (
          <div className="text-center">
            <button
              type="button"
              disabled={messagesQuery.isFetchingNextPage}
              onClick={() => messagesQuery.fetchNextPage()}
              className="inline-flex min-h-[36px] items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60"
            >
              {messagesQuery.isFetchingNextPage
                ? 'Loading older messages...'
                : 'Load older messages'}
            </button>
          </div>
        )}

        {messagesQuery.isLoading && (
          <div className="flex items-center justify-center py-8 text-xs text-[var(--text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            Loading messages...
          </div>
        )}

        {messagesQuery.isError && (
          <div className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-4 text-center">
            <p className="text-xs text-[var(--status-danger)]">
              {messagesQuery.error?.message || 'Unable to load messages.'}
            </p>
            <button
              type="button"
              onClick={() => messagesQuery.refetch()}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {!messagesQuery.isLoading && !messagesQuery.isError && messages.length === 0 && (
          <div className="py-12 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              No messages yet
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Say hello to @{otherUser.username} to start the conversation.
            </p>
          </div>
        )}

        {messages.map((msg, idx) => {
          const isMine = msg.sender_id === user?.id;
          const prevMsg = idx > 0 ? messages[idx - 1] : null;
          const dateLabel = formatDateDivider(msg.created_at);
          const prevDateLabel = prevMsg ? formatDateDivider(prevMsg.created_at) : '';
          const showDateDivider = dateLabel && dateLabel !== prevDateLabel;
          const attachmentUrl = msg.attachment_path
            ? signedUrls.get(msg.attachment_path)
            : null;
          const attachmentFailed = Boolean(
            msg.attachment_path && failedAttachments.has(msg.attachment_path)
          );

          return (
            <div key={msg.id} className="space-y-2">
              {showDateDivider && (
                <div className="flex justify-center py-1">
                  <span className="rounded-full bg-[var(--bg-primary)] px-3 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {dateLabel}
                  </span>
                </div>
              )}

              <div className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[82%] space-y-1.5 rounded-2xl px-3.5 py-2.5 text-sm sm:max-w-[72%] ${
                    isMine
                      ? 'rounded-br-md bg-[var(--accent-primary)] text-white'
                      : 'rounded-bl-md border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-primary)]'
                  }`}
                >
                  {msg.attachment_path && (
                    <div className="overflow-hidden rounded-xl bg-black/10">
                      {attachmentFailed ? (
                        <div className="flex h-36 w-48 flex-col items-center justify-center gap-2 px-3 text-center text-xs opacity-85">
                          <span>Image unavailable</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleAttachmentError(msg.attachment_path, {
                                manualRetry: true,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-current/25 px-2.5 py-1 text-[11px] font-medium hover:opacity-100"
                          >
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                            <span>Retry</span>
                          </button>
                        </div>
                      ) : attachmentUrl ? (
                        <img
                          src={attachmentUrl}
                          alt="Message attachment"
                          loading="lazy"
                          onError={() => handleAttachmentError(msg.attachment_path)}
                          className="max-h-72 w-full rounded-xl object-cover"
                        />
                      ) : (
                        <div className="flex h-36 w-48 items-center justify-center text-xs opacity-80">
                          Loading image...
                        </div>
                      )}
                    </div>
                  )}

                  {msg.body && (
                    <p className="whitespace-pre-wrap break-words leading-relaxed">
                      {msg.body}
                    </p>
                  )}

                  <p
                    className={`text-right text-[10px] ${
                      isMine ? 'text-white/75' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {formatMessageTimestamp(msg.created_at)}
                  </p>
                </div>
              </div>
            </div>
          );
        })}

        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={handleSend}
        className="shrink-0 space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3 py-3"
      >
        {isReadOnlyConversation && (
          <div
            role="status"
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-center text-xs text-[var(--text-secondary)]"
          >
            You can view this conversation, but messaging requires mutual follow.
          </div>
        )}

        {composerError && (
          <p
            role="alert"
            className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-1.5 text-xs text-[var(--status-danger)]"
          >
            {composerError}
          </p>
        )}

        {(selectedPreviewUrl || pendingRetry?.attachment) && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-2">
            <div className="flex items-center gap-2.5 overflow-hidden">
              {selectedPreviewUrl && (
                <img
                  src={selectedPreviewUrl}
                  alt="Selected attachment preview"
                  className="h-12 w-12 shrink-0 rounded-lg object-cover"
                />
              )}
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-[var(--text-primary)]">
                  {selectedFile?.name || 'Image attachment ready'}
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {pendingRetry?.attachment ? 'Uploaded — ready to retry send' : 'JPEG/PNG/WebP'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={clearSelectedAttachment}
              aria-label="Remove attachment"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleFileChange}
            aria-label="Attach image"
            className="hidden"
          />
          <button
            type="button"
            disabled={isComposerDisabled}
            onClick={() => fileInputRef.current?.click()}
            aria-label="Add image attachment"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <ImagePlus className="h-5 w-5" aria-hidden="true" />
          </button>

          <div className="relative flex-1">
            <label htmlFor="message-composer-input" className="sr-only">
              Message text
            </label>
            <textarea
              id="message-composer-input"
              rows={1}
              disabled={isComposerDisabled}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                if (composerError) setComposerError('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend(e);
                }
              }}
              placeholder={
                isReadOnlyConversation
                  ? 'Mutual follow required to send messages'
                  : 'Write a message...'
              }
              className="max-h-32 min-h-[44px] w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />
            {remainingChars <= 200 && (
              <span
                className={`mt-0.5 block text-right text-[10px] ${
                  remainingChars < 0
                    ? 'font-semibold text-[var(--status-danger)]'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {remainingChars} characters left
              </span>
            )}
          </div>

          <button
            type="submit"
            disabled={isComposerDisabled}
            aria-label={isSending ? 'Sending message' : 'Send message'}
            className="inline-flex h-11 min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {isSending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">Send</span>
          </button>
        </div>
      </form>
    </div>
  );
}
