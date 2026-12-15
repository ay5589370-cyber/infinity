import { Link } from 'react-router-dom';
import { ROUTES } from '../../config/constants.js';
import { PlaceholderPage } from '../../components/ui/PlaceholderPage.jsx';

export function HomePlaceholderPage() {
  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,560px)_280px] xl:justify-center xl:gap-8">
      <div>
        <div className="flex gap-3 overflow-x-auto border-b border-[var(--border-subtle)] px-4 py-3">
          {['Your Story', 'Creator 1', 'Creator 2', 'Creator 3', 'Creator 4'].map(
            (label) => (
              <div
                key={label}
                className="flex shrink-0 flex-col items-center gap-1.5"
              >
                <div className="h-14 w-14 rounded-full border-2 border-[var(--accent-primary)]/60 bg-[var(--bg-secondary)] p-0.5">
                  <div className="h-full w-full rounded-full bg-[var(--bg-elevated)]" />
                </div>
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {label}
                </span>
              </div>
            )
          )}
        </div>

        <PlaceholderPage
          title="Infinity Home Feed"
          description="Chronological and followed-account posts will render here in Phase 4, with Stories in Phase 7."
        >
          <div className="space-y-3">
            <div className="h-44 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)]" />
            <div className="flex flex-wrap gap-2 text-xs">
              <Link
                to="/post/demo-post"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
              >
                Preview /post/:id
              </Link>
              <Link
                to="/reels/demo-reel"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
              >
                Preview Deep-Link /reels/:id
              </Link>
              <Link
                to="/u/infinity"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3.5 font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
              >
                Preview /u/:username
              </Link>
            </div>
          </div>
        </PlaceholderPage>
      </div>

      <aside
        aria-label="Suggested accounts preview"
        className="hidden py-6 xl:block"
      >
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Suggested for you
          </h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Desktop wide-screen panel slot (Phase 3/4).
          </p>
          <div className="mt-3 space-y-2.5">
            {['@creator_one', '@creator_two', '@creator_three'].map((handle) => (
              <div
                key={handle}
                className="flex items-center justify-between rounded-xl bg-[var(--bg-primary)] px-3 py-2 text-xs"
              >
                <span className="text-[var(--text-primary)]">{handle}</span>
                <Link
                  to={ROUTES.EXPLORE}
                  className="font-medium text-[var(--accent-primary)]"
                >
                  Explore
                </Link>
              </div>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
