export const messagingKeys = {
  all: ['messaging'],
  inbox: () => ['messaging', 'inbox'],
  conversation: (conversationId) => ['messaging', 'conversation', conversationId],
  messages: (conversationId) => ['messaging', 'messages', conversationId],
};

function compareMessagesAsc(a, b) {
  const timeA = Date.parse(a?.created_at || 0);
  const timeB = Date.parse(b?.created_at || 0);
  if (timeA !== timeB) return timeA - timeB;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

export function flattenMessagesPages(infiniteData) {
  const pages = infiniteData?.pages ?? [];
  const seen = new Set();
  const merged = [];
  // Pages are fetched newest-first (page[0] = latest, page[n] = older), each page's items are ASC
  for (let i = pages.length - 1; i >= 0; i -= 1) {
    for (const msg of pages[i]?.items ?? []) {
      if (!msg?.id || seen.has(msg.id)) continue;
      seen.add(msg.id);
      merged.push(msg);
    }
  }
  merged.sort(compareMessagesAsc);
  return merged;
}

export function upsertMessageInInfiniteData(infiniteData, newMessage) {
  if (!newMessage?.id) return infiniteData;
  if (!infiniteData?.pages?.length) {
    return {
      pages: [{ items: [newMessage], hasMore: false, nextCursor: null }],
      pageParams: [null],
    };
  }

  for (const page of infiniteData.pages) {
    const exists = (page?.items ?? []).some(
      (item) =>
        item.id === newMessage.id ||
        (newMessage.client_msg_id && item.client_msg_id === newMessage.client_msg_id)
    );
    if (exists) {
      return infiniteData;
    }
  }

  const nextPages = [...infiniteData.pages];
  const latestPage = nextPages[0] ?? { items: [], hasMore: false, nextCursor: null };
  nextPages[0] = {
    ...latestPage,
    items: [...(latestPage.items ?? []), newMessage].sort(compareMessagesAsc),
  };

  return {
    ...infiniteData,
    pages: nextPages,
  };
}

export function formatMessageTimestamp(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatInboxTimestamp(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / 86_400_000);
  if (diffDays <= 0 && now.getDate() === date.getDate()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) {
    return date.toLocaleDateString([], { weekday: 'short' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatDateDivider(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
}
