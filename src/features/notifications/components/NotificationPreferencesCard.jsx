import { useContext } from 'react';
import {
  QueryClientContext,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useAuth } from '../../../core/auth/useAuth.js';
import { notificationService } from '../../../services/notificationService.js';
import { notificationKeys } from '../notificationUtils.js';

const PREFERENCE_ITEMS = [
  {
    key: 'likes_enabled',
    label: 'Likes',
    description: 'Notify when someone likes your post or reel.',
  },
  {
    key: 'comments_enabled',
    label: 'Comments & Replies',
    description: 'Notify when someone comments on your content or replies to you.',
  },
  {
    key: 'follows_enabled',
    label: 'Follows & Requests',
    description: 'Notify on new followers and follow requests.',
  },
  {
    key: 'mentions_enabled',
    label: 'Mentions',
    description: 'Notify when someone mentions your @username.',
  },
  {
    key: 'messages_enabled',
    label: 'In-App Messages',
    description: 'Show in-app notifications for new direct messages.',
  },
  {
    key: 'push_enabled',
    label: 'Push Notifications',
    description: 'Allow push notifications on registered devices.',
  },
  {
    key: 'push_messages_enabled',
    label: 'Push Messages',
    description: 'Allow push alerts for new direct messages.',
  },
];

export function NotificationPreferencesCard() {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) return null;
  return <NotificationPreferencesCardInner />;
}

function NotificationPreferencesCardInner() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const prefsQuery = useQuery({
    queryKey: notificationKeys.preferences(user?.id),
    enabled: Boolean(user?.id),
    queryFn: () => notificationService.getNotificationPreferences(),
  });

  const updateMutation = useMutation({
    mutationFn: (patch) => notificationService.updateNotificationPreferences(patch),
    onSuccess: (updated) => {
      queryClient.setQueryData(notificationKeys.preferences(user?.id), updated);
    },
  });

  const prefs = prefsQuery.data;

  return (
    <section className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
      <div className="flex items-center gap-2">
        <Bell className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Notification Preferences
        </h2>
      </div>

      {prefsQuery.isLoading && (
        <p className="text-xs text-[var(--text-muted)]">
          Loading notification preferences...
        </p>
      )}

      {(prefsQuery.isError || updateMutation.isError) && (
        <p
          role="alert"
          className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-2 text-xs text-[var(--status-danger)]"
        >
          {updateMutation.error?.message ||
            prefsQuery.error?.message ||
            'Unable to load notification preferences.'}
        </p>
      )}

      {prefs && (
        <div className="space-y-2.5">
          {PREFERENCE_ITEMS.map((item) => {
            const enabled = Boolean(prefs[item.key]);
            return (
              <div
                key={item.key}
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3"
              >
                <div className="min-w-0">
                  <span className="text-sm font-medium text-[var(--text-primary)]">
                    {item.label}
                  </span>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    {item.description}
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-label={item.label}
                  aria-checked={enabled}
                  disabled={updateMutation.isPending}
                  onClick={() =>
                    updateMutation.mutate({ [item.key]: !enabled })
                  }
                  className={`min-h-[40px] min-w-[60px] shrink-0 rounded-xl px-3 text-xs font-semibold transition-colors disabled:opacity-60 ${
                    enabled
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)]'
                  }`}
                >
                  {enabled ? 'On' : 'Off'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
