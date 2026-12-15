import { Link, useParams } from 'react-router-dom';
import { ROUTES } from '../../config/constants.js';
import { PlaceholderPage } from '../../components/ui/PlaceholderPage.jsx';

export function ExplorePlaceholderPage() {
  return (
    <PlaceholderPage
      title="Explore & Search"
      description="Debounced user and #hashtag search, trending Reels, and popular content grid will be built in Phase 7."
    />
  );
}

export function NotificationsPlaceholderPage() {
  return (
    <PlaceholderPage
      title="Notifications"
      description="Realtime notifications for follows, requests, likes, comments, @mentions, and messages will be built in Phase 9."
    />
  );
}

export function PostDetailPlaceholderPage() {
  const { id } = useParams();
  return (
    <PlaceholderPage
      title={`Post Detail (${id})`}
      description="Single and carousel post view with likes, 1-level comments, save, and share arrives in Phase 4."
    />
  );
}

export function ProfilePlaceholderPage({ isOwn = false }) {
  const { username } = useParams();
  return (
    <PlaceholderPage
      title={isOwn ? 'Your Profile' : `@${username}`}
      description={
        isOwn
          ? 'Own profile, Posts/Reels/Saved tabs, Follow Requests, and Settings links will be connected in Phases 2–4.'
          : 'Public/private user profile, follow controls, and block/report actions will be implemented in Phase 3.'
      }
    >
      {isOwn && (
        <div className="flex flex-wrap gap-2">
          <Link
            to={ROUTES.PROFILE_EDIT}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
          >
            Edit Profile
          </Link>
          <Link
            to={ROUTES.SETTINGS}
            className="inline-flex min-h-[44px] items-center rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
          >
            Settings & Theme
          </Link>
        </div>
      )}
    </PlaceholderPage>
  );
}

export function EditProfilePlaceholderPage() {
  return (
    <PlaceholderPage
      title="Edit Profile"
      description="Username, full name, bio, website, and avatar upload will be implemented in Phase 2."
    />
  );
}

export function CreatePlaceholderPage({ kind }) {
  const descriptions = {
    post: 'Multi-image carousel creator (up to 5 photos) arrives in Phase 4.',
    story: '24-hour ephemeral story creator arrives in Phase 7.',
    reel: '4-stage video creator (Record/Pick → Edit → Preview → Publish) arrives in Phase 6.',
  };

  return (
    <PlaceholderPage
      title={`Create ${kind.charAt(0).toUpperCase() + kind.slice(1)}`}
      description={descriptions[kind]}
    />
  );
}

export function MessagesInboxPlaceholderPage() {
  return (
    <PlaceholderPage
      title="Messages"
      description="1:1 conversation inbox with unread counts and online presence arrives in Phase 8."
    >
      <Link
        to="/messages/demo-thread"
        className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
      >
        Preview Chat Thread (/messages/:conversationId)
      </Link>
    </PlaceholderPage>
  );
}

export function ChatThreadPlaceholderPage() {
  const { conversationId } = useParams();
  return (
    <div className="flex min-h-[calc(100dvh-56px)] flex-col justify-between md:min-h-[100dvh]">
      <PlaceholderPage
        title={`Chat Thread (${conversationId})`}
        description="Realtime messaging, private attachments, Reel/Post sharing, and keyboard-aware composer arrive in Phase 8."
      />
      <div className="safe-bottom border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3">
        <div className="flex min-h-[44px] items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 text-xs text-[var(--text-secondary)]">
          Message composer placeholder (keyboard-aware safe area)
        </div>
      </div>
    </div>
  );
}

export function StatusPlaceholderPage({ title, description }) {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg-primary)] px-4 text-center text-[var(--text-primary)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6">
        <h1 className="text-xl font-bold">{title}</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          {description}
        </p>
        <Link
          to={ROUTES.HOME}
          className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent-primary)] px-5 text-sm font-semibold text-white hover:bg-[var(--accent-hover)]"
        >
          Return Home
        </Link>
      </div>
    </main>
  );
}
