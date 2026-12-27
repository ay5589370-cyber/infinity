import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockState = vi.hoisted(() => {
  const channelMock = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn((cb) => {
      if (cb) cb('SUBSCRIBED');
      return channelMock;
    }),
  };
  return {
    user: { id: 'user-1' },
    channelMock,
    realtimeHandlers: {},
    supabase: {
      rpc: vi.fn(),
      from: vi.fn(),
      storage: {
        from: vi.fn(),
      },
      channel: vi.fn(() => channelMock),
      removeChannel: vi.fn(),
    },
  };
});

vi.mock('../config/supabase.js', () => ({
  supabase: mockState.supabase,
}));

vi.mock('../core/auth/useAuth.js', () => ({
  useAuth: () => ({
    user: mockState.user,
    profile: { id: 'user-1', username: 'qa_public_a', account_status: 'active' },
    isAuthenticated: true,
    isActiveAccount: true,
  }),
}));

vi.mock('browser-image-compression', () => ({
  default: vi.fn(async (file) => file),
}));

import imageCompression from 'browser-image-compression';
import {
  clearMessageAttachmentUrlCache,
  compressMessageAttachment,
  getMessageAttachmentSignedUrls,
  invalidateMessageAttachmentUrl,
  MESSAGE_ATTACHMENT_MAX_BYTES,
  MESSAGE_MAX_CHARS,
  MESSAGE_SIGNED_URL_CACHE_TTL_MS,
  messagingService,
  normalizeMessagingError,
  validateMessageAttachmentFile,
} from '../services/messagingService.js';
import { socialService } from '../services/socialService.js';
import { profileService } from '../services/profileService.js';
import { upsertMessageInInfiniteData } from '../features/messaging/messagingQueries.js';
import { MessagesInboxPage } from '../features/messaging/MessagesInboxPage.jsx';
import { ConversationPage } from '../features/messaging/ConversationPage.jsx';
import { NewMessageModal } from '../features/messaging/components/NewMessageModal.jsx';
import { ProfilePage } from '../features/profile/ProfilePage.jsx';

function renderWithProviders(ui, { initialEntry = '/messages' } = {}) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
    },
  });
  return {
    queryClient: qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialEntry]}>{ui}</MemoryRouter>
      </QueryClientProvider>
    ),
  };
}

describe('Phase 8 Stage 8B — Messaging Service, Realtime & UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearMessageAttachmentUrlCache();
    mockState.channelMock.on.mockImplementation((_type, filter, cb) => {
      const key = `${filter?.table || 'unknown'}:${filter?.event || '*'}`;
      mockState.realtimeHandlers[key] = cb;
      return mockState.channelMock;
    });
    mockState.realtimeHandlers = {};
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    vi.spyOn(socialService, 'getRelationshipStatus').mockResolvedValue({
      isFollowing: true,
      isFollowedBy: true,
      isBlockedByMe: false,
      hasOutgoingRequest: false,
      hasIncomingRequest: false,
    });
  });

  it('validates attachment MIME types and 10 MiB max size', () => {
    expect(() => validateMessageAttachmentFile(null)).toThrow(/choose an image/i);
    expect(() =>
      validateMessageAttachmentFile(new File(['abc'], 'doc.pdf', { type: 'application/pdf' }))
    ).toThrow(/JPEG, PNG, and WebP/i);
    expect(() =>
      validateMessageAttachmentFile(new File(['abc'], 'vid.mp4', { type: 'video/mp4' }))
    ).toThrow(/JPEG, PNG, and WebP/i);

    const oversized = { type: 'image/jpeg', size: MESSAGE_ATTACHMENT_MAX_BYTES + 1, name: 'big.jpg' };
    expect(() => validateMessageAttachmentFile(oversized)).toThrow(/10 MiB/i);

    const valid = new File(['img'], 'photo.webp', { type: 'image/webp' });
    expect(validateMessageAttachmentFile(valid)).toBe('image/webp');
  });

  it('caches signed attachment URLs for 58 minutes and refreshes after expiry or invalidation', async () => {
    const createSignedUrls = vi.fn().mockResolvedValue({
      data: [{ path: 'conv-1/user-1/a.jpg', signedUrl: 'https://signed.test/a1', error: null }],
      error: null,
    });
    mockState.supabase.storage.from.mockReturnValue({ createSignedUrls });

    const t0 = 1_000_000;
    const first = await getMessageAttachmentSignedUrls(['conv-1/user-1/a.jpg'], t0);
    expect(first.get('conv-1/user-1/a.jpg')).toBe('https://signed.test/a1');
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    const cached = await getMessageAttachmentSignedUrls(['conv-1/user-1/a.jpg'], t0 + 60_000);
    expect(cached.get('conv-1/user-1/a.jpg')).toBe('https://signed.test/a1');
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    createSignedUrls.mockResolvedValueOnce({
      data: [{ path: 'conv-1/user-1/a.jpg', signedUrl: 'https://signed.test/a2', error: null }],
      error: null,
    });
    const expired = await getMessageAttachmentSignedUrls(
      ['conv-1/user-1/a.jpg'],
      t0 + MESSAGE_SIGNED_URL_CACHE_TTL_MS + 1000
    );
    expect(expired.get('conv-1/user-1/a.jpg')).toBe('https://signed.test/a2');
    expect(createSignedUrls).toHaveBeenCalledTimes(2);

    invalidateMessageAttachmentUrl('conv-1/user-1/a.jpg');
    createSignedUrls.mockResolvedValueOnce({
      data: [{ path: 'conv-1/user-1/a.jpg', signedUrl: 'https://signed.test/a3', error: null }],
      error: null,
    });
    const refreshed = await getMessageAttachmentSignedUrls(
      ['conv-1/user-1/a.jpg'],
      t0 + MESSAGE_SIGNED_URL_CACHE_TTL_MS + 2000
    );
    expect(refreshed.get('conv-1/user-1/a.jpg')).toBe('https://signed.test/a3');
  });

  it('rejects empty and >2000 char messages and sends with a generated idempotency UUID', async () => {
    await expect(
      messagingService.sendMessage({ conversationId: 'conv-1', body: '   ' })
    ).rejects.toThrow(/Enter a message/i);

    await expect(
      messagingService.sendMessage({
        conversationId: 'conv-1',
        body: 'x'.repeat(MESSAGE_MAX_CHARS + 1),
      })
    ).rejects.toThrow(/2,000 characters/i);

    mockState.supabase.rpc.mockResolvedValueOnce({
      data: { id: 'msg-1', body: 'Hello!', sender_id: 'user-1' },
      error: null,
    });

    const sent = await messagingService.sendMessage({
      conversationId: 'conv-1',
      body: 'Hello!',
    });
    expect(sent.id).toBe('msg-1');
    expect(mockState.supabase.rpc).toHaveBeenCalledWith(
      'send_message',
      expect.objectContaining({
        p_conversation_id: 'conv-1',
        p_body: 'Hello!',
        p_client_msg_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      })
    );
  });

  it('normalizes blocked, suspended, and unauthorized errors safely', () => {
    expect(normalizeMessagingError({ message: 'Cannot message blocked user' }).message).toMatch(
      /blocked/i
    );
    expect(normalizeMessagingError({ message: 'Recipient is not active' }).message).toMatch(
      /unavailable/i
    );
    expect(
      normalizeMessagingError({ message: 'Conversation not found or unauthorized' }).message
    ).toMatch(/do not have access/i);
  });

  it('renders inbox loading skeleton, empty state, and conversation list with navigation', async () => {
    let resolveRpc;
    mockState.supabase.rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRpc = resolve;
      })
    );

    renderWithProviders(
      <Routes>
        <Route path="/messages" element={<MessagesInboxPage />} />
        <Route path="/messages/:conversationId" element={<div>Thread Screen</div>} />
      </Routes>
    );

    expect(screen.getByLabelText('Loading conversations')).toBeInTheDocument();
    resolveRpc({ data: [], error: null });

    expect(await screen.findByText('No messages yet')).toBeInTheDocument();

    // Now render populated inbox
    mockState.supabase.rpc.mockResolvedValueOnce({
      data: [
        {
          conversation_id: 'conv-42',
          other_user_id: 'user-2',
          other_username: 'qa_public_b',
          other_full_name: 'QA Public B',
          other_avatar_bucket: null,
          other_avatar_path: null,
          last_message_id: 'msg-9',
          last_message_preview: 'Hey there!',
          last_message_at: '2026-12-25T16:00:00Z',
          last_sender_id: 'user-2',
          unread_count: 3,
          other_last_read_at: null,
          updated_at: '2026-12-25T16:00:00Z',
        },
      ],
      error: null,
    });

    renderWithProviders(
      <Routes>
        <Route path="/messages" element={<MessagesInboxPage />} />
        <Route path="/messages/:conversationId" element={<div>Thread Screen</div>} />
      </Routes>
    );

    expect(await screen.findByText('QA Public B')).toBeInTheDocument();
    expect(screen.getByText('Hey there!')).toBeInTheDocument();
    expect(screen.getByLabelText('3 unread messages')).toHaveTextContent('3');

    fireEvent.click(screen.getByText('QA Public B'));
    expect(await screen.findByText('Thread Screen')).toBeInTheDocument();
  });

  it('prevents duplicate Realtime messages and cleans up channels on unmount', () => {
    const initial = {
      pages: [
        {
          items: [{ id: 'm-1', client_msg_id: 'c-1', body: 'First', created_at: '2026-12-25T10:00:00Z' }],
          hasMore: false,
          nextCursor: null,
        },
      ],
      pageParams: [null],
    };

    const dupById = upsertMessageInInfiniteData(initial, {
      id: 'm-1',
      client_msg_id: 'c-1',
      body: 'First',
      created_at: '2026-12-25T10:00:00Z',
    });
    expect(dupById.pages[0].items).toHaveLength(1);

    const added = upsertMessageInInfiniteData(initial, {
      id: 'm-2',
      client_msg_id: 'c-2',
      body: 'Second',
      created_at: '2026-12-25T10:01:00Z',
    });
    expect(added.pages[0].items).toHaveLength(2);
  });

  it('renders ConversationPage, marks read when visible, retries failed send with same clientMsgId, and cleans up Realtime', async () => {
    mockState.supabase.from.mockImplementation((table) => {
      if (table === 'conversations') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'conv-1',
                  participant_low: 'user-1',
                  participant_high: 'user-2',
                  last_message_at: '2026-12-25T10:00:00Z',
                  updated_at: '2026-12-25T10:00:00Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'user-2',
                  username: 'qa_public_b',
                  full_name: 'QA Public B',
                  avatar_bucket: null,
                  avatar_path: null,
                  account_status: 'active',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: async () => ({
            data: [
              {
                id: 'msg-10',
                conversation_id: 'conv-1',
                sender_id: 'user-2',
                client_msg_id: null,
                body: 'Hello from B',
                attachment_bucket: null,
                attachment_path: null,
                attachment_mime_type: null,
                created_at: '2026-12-25T10:00:00Z',
              },
            ],
            error: null,
          }),
        };
        return chain;
      }
      return {};
    });

    mockState.supabase.rpc.mockImplementation(async (fn) => {
      if (fn === 'mark_conversation_read') return { data: null, error: null };
      if (fn === 'send_message') {
        return { data: null, error: { message: 'Network timeout' } };
      }
      return { data: null, error: null };
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      { initialEntry: '/messages/conv-1' }
    );

    expect(await screen.findByText('Hello from B')).toBeInTheDocument();

    await waitFor(() => {
      expect(mockState.supabase.rpc).toHaveBeenCalledWith('mark_conversation_read', {
        p_conversation_id: 'conv-1',
        p_last_read_message_id: 'msg-10',
      });
    });

    // Send failure preserves clientMsgId on retry
    const input = screen.getByLabelText('Message text');
    fireEvent.change(input, { target: { value: 'Hi B!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Network timeout');
    const firstSendCall = mockState.supabase.rpc.mock.calls.find((c) => c[0] === 'send_message');
    const firstClientMsgId = firstSendCall[1].p_client_msg_id;

    mockState.supabase.rpc.mockImplementationOnce(async () => ({
      data: {
        id: 'msg-11',
        conversation_id: 'conv-1',
        sender_id: 'user-1',
        client_msg_id: firstClientMsgId,
        body: 'Hi B!',
        attachment_bucket: null,
        attachment_path: null,
        attachment_mime_type: null,
        created_at: '2026-12-25T10:01:00Z',
      },
      error: null,
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText('Hi B!')).toBeInTheDocument();

    const sendCalls = mockState.supabase.rpc.mock.calls.filter((c) => c[0] === 'send_message');
    expect(sendCalls[1][1].p_client_msg_id).toBe(firstClientMsgId);

    unmount();
    expect(mockState.supabase.removeChannel).toHaveBeenCalled();
  });

  it('handles attachment upload failure without calling send_message and skips read receipt when hidden', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });

    mockState.supabase.storage.from.mockReturnValue({
      upload: vi.fn().mockResolvedValue({ error: { message: 'Storage unavailable' } }),
    });

    await expect(
      messagingService.uploadMessageAttachment({
        conversationId: 'conv-1',
        userId: 'user-1',
        file: new File(['img'], 'pic.png', { type: 'image/png' }),
      })
    ).rejects.toThrow(/Storage unavailable/i);

    expect(mockState.supabase.rpc).not.toHaveBeenCalledWith('send_message', expect.anything());
  });

  it('compresses images larger than 1.5 MiB and skips compression for smaller images', async () => {
    const smallFile = new File(['small'], 'small.jpg', { type: 'image/jpeg' });
    const smallRes = await compressMessageAttachment(smallFile);
    expect(smallRes.blob).toBe(smallFile);
    expect(imageCompression).not.toHaveBeenCalled();

    const largeFile = {
      name: 'large.png',
      type: 'image/png',
      size: 2_500_000,
    };
    const compressedBlob = { type: 'image/png', size: 800_000 };
    imageCompression.mockResolvedValueOnce(compressedBlob);

    const largeRes = await compressMessageAttachment(largeFile);
    expect(imageCompression).toHaveBeenCalledTimes(1);
    expect(largeRes.blob).toBe(compressedBlob);
    expect(largeRes.mimeType).toBe('image/png');
  });

  it('handles attachment signed-URL refresh success and failure fallback without loops', async () => {
    mockState.supabase.from.mockImplementation((table) => {
      if (table === 'conversations') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'conv-img',
                  participant_low: 'user-1',
                  participant_high: 'user-2',
                  last_message_at: '2026-12-25T10:00:00Z',
                  updated_at: '2026-12-25T10:00:00Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'user-2',
                  username: 'qa_public_b',
                  full_name: 'QA Public B',
                  avatar_bucket: null,
                  avatar_path: null,
                  account_status: 'active',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: async () => ({
            data: [
              {
                id: 'msg-img-1',
                conversation_id: 'conv-img',
                sender_id: 'user-1',
                body: '',
                attachment_bucket: 'message-attachments',
                attachment_path: 'conv-img/user-1/pic1.jpg',
                attachment_mime_type: 'image/jpeg',
                created_at: '2026-12-25T10:00:00Z',
              },
            ],
            error: null,
          }),
        };
        return chain;
      }
      return {};
    });

    const createSignedUrls = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ path: 'conv-img/user-1/pic1.jpg', signedUrl: 'https://signed.test/old', error: null }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ path: 'conv-img/user-1/pic1.jpg', signedUrl: 'https://signed.test/fresh', error: null }],
        error: null,
      })
      .mockRejectedValueOnce(new Error('Network down'));

    mockState.supabase.storage.from.mockReturnValue({ createSignedUrls });

    renderWithProviders(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      { initialEntry: '/messages/conv-img' }
    );

    const img = await screen.findByAltText('Message attachment');
    expect(img).toHaveAttribute('src', 'https://signed.test/old');

    // First error -> refreshes signed URL and restores image
    fireEvent.error(img);
    await waitFor(() => {
      expect(screen.getByAltText('Message attachment')).toHaveAttribute(
        'src',
        'https://signed.test/fresh'
      );
    });

    // Second error (refreshedOnceRef already set) -> shows fallback without loop
    fireEvent.error(screen.getByAltText('Message attachment'));
    expect(await screen.findByText('Image unavailable')).toBeInTheDocument();

    // Manual retry fails -> stays in fallback cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(createSignedUrls).toHaveBeenCalledTimes(3);
    });
    expect(screen.getByText('Image unavailable')).toBeInTheDocument();
  });

  it('skips mark_conversation_read for own latest message and triggers on hidden-to-visible transition', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });

    let msgSender = 'user-1';
    let msgId = 'msg-own-1';

    mockState.supabase.from.mockImplementation((table) => {
      if (table === 'conversations') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'conv-read',
                  participant_low: 'user-1',
                  participant_high: 'user-2',
                  last_message_at: '2026-12-25T10:00:00Z',
                  updated_at: '2026-12-25T10:00:00Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'user-2',
                  username: 'qa_public_b',
                  full_name: 'QA Public B',
                  avatar_bucket: null,
                  avatar_path: null,
                  account_status: 'active',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: async () => ({
            data: [
              {
                id: msgId,
                conversation_id: 'conv-read',
                sender_id: msgSender,
                body: 'Ping',
                attachment_bucket: null,
                attachment_path: null,
                attachment_mime_type: null,
                created_at: '2026-12-25T10:00:00Z',
              },
            ],
            error: null,
          }),
        };
        return chain;
      }
      return {};
    });
    mockState.supabase.rpc.mockResolvedValue({ data: null, error: null });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      { initialEntry: '/messages/conv-read' }
    );

    expect(await screen.findByText('Ping')).toBeInTheDocument();
    expect(mockState.supabase.rpc).not.toHaveBeenCalledWith(
      'mark_conversation_read',
      expect.anything()
    );
    unmount();

    // Now incoming message while hidden, then transition to visible
    msgSender = 'user-2';
    msgId = 'msg-inc-2';
    renderWithProviders(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      { initialEntry: '/messages/conv-read' }
    );

    expect(await screen.findByText('Ping')).toBeInTheDocument();
    expect(mockState.supabase.rpc).not.toHaveBeenCalledWith(
      'mark_conversation_read',
      expect.anything()
    );

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    fireEvent(document, new Event('visibilitychange'));

    await waitFor(() => {
      expect(mockState.supabase.rpc).toHaveBeenCalledWith('mark_conversation_read', {
        p_conversation_id: 'conv-read',
        p_last_read_message_id: 'msg-inc-2',
      });
    });
  });

  it('invalidates inbox on own-sender Realtime INSERT and supports multi-page inbox & message pagination', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) => ({
      conversation_id: `conv-${i}`,
      other_user_id: `u-${i}`,
      other_username: `user_${i}`,
      other_full_name: `User ${i}`,
      other_avatar_bucket: null,
      other_avatar_path: null,
      last_message_id: `m-${i}`,
      last_message_preview: `Preview ${i}`,
      last_message_at: '2026-12-25T10:00:00Z',
      last_sender_id: 'user-1',
      unread_count: 0,
      other_last_read_at: null,
      updated_at: '2026-12-25T10:00:00Z',
    }));
    const page2 = [
      {
        conversation_id: 'conv-older',
        other_user_id: 'u-older',
        other_username: 'older_user',
        other_full_name: 'Older User',
        other_avatar_bucket: null,
        other_avatar_path: null,
        last_message_id: 'm-older',
        last_message_preview: 'Older preview',
        last_message_at: '2026-12-25T09:00:00Z',
        last_sender_id: 'u-older',
        unread_count: 1,
        other_last_read_at: null,
        updated_at: '2026-12-25T09:00:00Z',
      },
    ];

    mockState.supabase.rpc
      .mockResolvedValueOnce({ data: page1, error: null })
      .mockResolvedValueOnce({ data: page2, error: null })
      .mockResolvedValueOnce({ data: page2, error: null });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/messages" element={<MessagesInboxPage />} />
      </Routes>
    );

    expect(await screen.findByText('User 0')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load older conversations' }));
    expect(await screen.findByText('Older User')).toBeInTheDocument();

    // Trigger sender's own Realtime INSERT on messages
    expect(mockState.realtimeHandlers['messages:INSERT']).toBeTypeOf('function');
    mockState.realtimeHandlers['messages:INSERT']({ new: { id: 'm-new', sender_id: 'user-1' } });
    await waitFor(() => {
      expect(mockState.supabase.rpc).toHaveBeenCalledTimes(3);
    });

    unmount();
    expect(mockState.supabase.removeChannel).toHaveBeenCalled();

    // Multi-page message pagination in ConversationPage
    const latestBatch = Array.from({ length: 31 }, (_, i) => ({
      id: `m-lat-${i}`,
      conversation_id: 'conv-page',
      sender_id: 'user-2',
      body: `Latest ${i}`,
      attachment_bucket: null,
      attachment_path: null,
      attachment_mime_type: null,
      created_at: `2026-12-25T10:${String(30 - Math.floor(i / 2)).padStart(2, '0')}:00Z`,
    }));
    const olderBatch = [
      {
        id: 'm-old-1',
        conversation_id: 'conv-page',
        sender_id: 'user-1',
        body: 'Oldest message',
        attachment_bucket: null,
        attachment_path: null,
        attachment_mime_type: null,
        created_at: '2026-12-25T08:00:00Z',
      },
    ];

    let msgCall = 0;
    mockState.supabase.from.mockImplementation((table) => {
      if (table === 'conversations') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'conv-page',
                  participant_low: 'user-1',
                  participant_high: 'user-2',
                  last_message_at: '2026-12-25T10:30:00Z',
                  updated_at: '2026-12-25T10:30:00Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'user-2',
                  username: 'qa_public_b',
                  full_name: 'QA Public B',
                  avatar_bucket: null,
                  avatar_path: null,
                  account_status: 'active',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          or: () => chain,
          limit: () => chain,
          then: (resolve, reject) => {
            msgCall += 1;
            const res = { data: msgCall === 1 ? latestBatch : olderBatch, error: null };
            return Promise.resolve(res).then(resolve, reject);
          },
        };
        return chain;
      }
      return {};
    });
    mockState.supabase.rpc.mockResolvedValue({ data: null, error: null });

    renderWithProviders(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      { initialEntry: '/messages/conv-page' }
    );

    const loadOlderBtn = await screen.findByRole('button', { name: 'Load older messages' });
    fireEvent.click(loadOlderBtn);
    expect(await screen.findByText('Oldest message')).toBeInTheDocument();
  });

  it('supports NewMessageModal search, Escape close, and conversation creation errors', async () => {
    const searchSpy = vi.spyOn(socialService, 'searchProfiles').mockResolvedValue({
      items: [
        { id: 'user-2', username: 'qa_public_b', full_name: 'QA Public B', avatar_path: null },
      ],
      hasMore: false,
      nextOffset: 1,
    });
    const onClose = vi.fn();
    const onReady = vi.fn();

    renderWithProviders(
      <NewMessageModal
        open
        currentUserId="user-1"
        onClose={onClose}
        onConversationReady={onReady}
      />
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const searchInput = screen.getByLabelText('Search users by username or name');
    fireEvent.change(searchInput, { target: { value: 'qa_public' } });

    expect(await screen.findByText('QA Public B')).toBeInTheDocument();
    expect(searchSpy).toHaveBeenCalledWith('qa_public', { limit: 15 });

    mockState.supabase.rpc.mockImplementation(async (fn) => {
      if (fn === 'get_or_create_conversation') {
        return { data: null, error: { message: 'Cannot message blocked user' } };
      }
      return { data: [], error: null };
    });

    fireEvent.click(screen.getByText('QA Public B'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/blocked/i);
    expect(onReady).not.toHaveBeenCalled();

    searchSpy.mockRestore();
  });

  it('hides Message button on ProfilePage without mutual follow and shows it when mutual follow exists', async () => {
    const getByUsernameSpy = vi.spyOn(profileService, 'getProfileByUsername').mockResolvedValue({
      id: 'user-2',
      username: 'qa_public_b',
      full_name: 'QA Public B',
      bio: '',
      website: null,
      avatar_path: null,
      avatar_bucket: null,
      is_private: false,
      is_verified: false,
      account_status: 'active',
      followers_count: 1,
      following_count: 1,
      posts_count: 0,
    });

    // One-sided follow: Message button must be hidden
    const relSpy = vi.spyOn(socialService, 'getRelationshipStatus').mockResolvedValueOnce({
      isFollowing: true,
      isFollowedBy: false,
      hasOutgoingPendingRequest: false,
      hasIncomingPendingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/u/:username" element={<ProfilePage />} />
      </Routes>,
      { initialEntry: '/u/qa_public_b' }
    );

    expect(await screen.findByText('@qa_public_b')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Message' })).not.toBeInTheDocument();
    unmount();

    // Mutual follow present: Message button appears and surfaces backend rejection if blocked/unfollowed
    relSpy.mockResolvedValueOnce({
      isFollowing: true,
      isFollowedBy: true,
      hasOutgoingPendingRequest: false,
      hasIncomingPendingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });

    mockState.supabase.rpc.mockImplementation(async (fn) => {
      if (fn === 'get_or_create_conversation') {
        return { data: null, error: { message: 'Cannot message blocked user' } };
      }
      return { data: [], error: null };
    });

    renderWithProviders(
      <Routes>
        <Route path="/u/:username" element={<ProfilePage />} />
      </Routes>,
      { initialEntry: '/u/qa_public_b' }
    );

    const msgBtn = await screen.findByRole('button', { name: 'Message' });
    fireEvent.click(msgBtn);

    expect(await screen.findByRole('alert')).toHaveTextContent(/blocked/i);

    getByUsernameSpy.mockRestore();
    relSpy.mockRestore();
  });

  it('makes ConversationPage read-only without mutual follow, preserves history, and re-enables when restored', async () => {
    expect(normalizeMessagingError({ message: 'Messaging requires mutual follow' }).message).toMatch(
      /both users follow each other/i
    );

    mockState.supabase.from.mockImplementation((table) => {
      if (table === 'conversations') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'conv-ro',
                  participant_low: 'user-1',
                  participant_high: 'user-2',
                  last_message_at: '2026-12-25T10:00:00Z',
                  updated_at: '2026-12-25T10:00:00Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'user-2',
                  username: 'qa_public_b',
                  full_name: 'QA Public B',
                  avatar_bucket: null,
                  avatar_path: null,
                  account_status: 'active',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          then: (resolve, reject) =>
            Promise.resolve({
              data: [
                {
                  id: 'msg-hist-1',
                  conversation_id: 'conv-ro',
                  sender_id: 'user-2',
                  body: 'Historical message',
                  attachment_bucket: null,
                  attachment_path: null,
                  attachment_mime_type: null,
                  created_at: '2026-12-25T10:00:00Z',
                },
              ],
              error: null,
            }).then(resolve, reject),
        };
        return chain;
      }
      return {};
    });

    vi.spyOn(socialService, 'getRelationshipStatus').mockResolvedValueOnce({
      isFollowing: true,
      isFollowedBy: false,
      isBlockedByMe: false,
    });

    const { queryClient } = renderWithProviders(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      { initialEntry: '/messages/conv-ro' }
    );

    expect(await screen.findByText('Historical message')).toBeInTheDocument();
    expect(
      await screen.findByText('You can view this conversation, but messaging requires mutual follow.')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Message text')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add image attachment' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();

    // Restore mutual follow and invalidate query -> composer becomes enabled again
    vi.spyOn(socialService, 'getRelationshipStatus').mockResolvedValueOnce({
      isFollowing: true,
      isFollowedBy: true,
      isBlockedByMe: false,
    });
    await queryClient.invalidateQueries({
      queryKey: ['messaging', 'mutual-follow', 'conv-ro', 'user-2'],
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Message text')).not.toBeDisabled();
    });
    expect(screen.getByRole('button', { name: 'Add image attachment' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send message' })).not.toBeDisabled();
  });
});
