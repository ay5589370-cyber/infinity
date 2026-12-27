import { useEffect, useState } from 'react';
import { Loader2, MessageSquarePlus, Search, X } from 'lucide-react';
import { socialService } from '../../../services/socialService.js';
import { profileService } from '../../../services/profileService.js';
import { messagingService } from '../../../services/messagingService.js';

export function NewMessageModal({ open, currentUserId, onClose, onConversationReady }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [startingId, setStartingId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      setError('');
      setStartingId(null);
      return undefined;
    }

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError('');

    const timer = setTimeout(async () => {
      try {
        const res = await socialService.searchProfiles(trimmed, { limit: 15 });
        if (!cancelled) {
          setResults((res.items ?? []).filter((p) => p.id !== currentUserId));
        }
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || 'Unable to search users.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, currentUserId]);

  if (!open) return null;

  const handleStart = async (profile) => {
    if (startingId) return;
    setStartingId(profile.id);
    setError('');
    try {
      const conversationId = await messagingService.getOrCreateConversation(profile.id);
      onConversationReady?.(conversationId);
    } catch (err) {
      setError(err?.message || 'Unable to start conversation.');
      setStartingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="New message"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            <MessageSquarePlus className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">New Message</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close new message dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-4">
          <label htmlFor="new-message-search" className="sr-only">
            Search users by username or name
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
              aria-hidden="true"
            />
            <input
              id="new-message-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search people by username or name..."
              autoFocus
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] py-2.5 pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-2 text-xs text-[var(--status-danger)]"
            >
              {error}
            </p>
          )}

          <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto">
            {loading && (
              <div className="flex items-center justify-center py-6 text-xs text-[var(--text-muted)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Searching...
              </div>
            )}

            {!loading && query.trim() && results.length === 0 && (
              <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                No matching active users found.
              </p>
            )}

            {!loading && !query.trim() && (
              <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                Type a username or display name to start a 1:1 chat.
              </p>
            )}

            {!loading &&
              results.map((person) => {
                const avatarUrl = profileService.getAvatarUrl(
                  person.avatar_path,
                  person.avatar_bucket
                );
                const initial = (person.username?.[0] || 'U').toUpperCase();
                const isStarting = startingId === person.id;

                return (
                  <button
                    key={person.id}
                    type="button"
                    disabled={Boolean(startingId)}
                    onClick={() => handleStart(person)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-[var(--bg-primary)] disabled:opacity-60"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {avatarUrl ? (
                        <img
                          src={avatarUrl}
                          alt={person.username}
                          className="h-10 w-10 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-xs font-semibold text-[var(--accent-primary)]">
                          {initial}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {person.full_name || person.username}
                        </p>
                        <p className="truncate text-xs text-[var(--text-muted)]">
                          @{person.username}
                        </p>
                      </div>
                    </div>
                    {isStarting ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-primary)]" />
                    ) : (
                      <span className="shrink-0 text-xs font-semibold text-[var(--accent-primary)]">
                        Message
                      </span>
                    )}
                  </button>
                );
              })}
          </div>
        </div>
      </div>
    </div>
  );
}
