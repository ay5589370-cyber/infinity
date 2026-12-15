import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Clapperboard } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';

export function ReelsPlaceholderPage({ deepLink = false }) {
  const { id } = useParams();
  const navigate = useNavigate();

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(ROUTES.REELS);
    }
  };

  return (
    <section
      aria-label="Reels viewport"
      className="relative flex min-h-[calc(100dvh-56px)] flex-col items-center justify-center px-4 py-6 md:min-h-[100dvh]"
    >
      {deepLink && (
        <div className="safe-top fixed inset-x-0 top-0 z-30 flex items-center gap-2 px-3 py-2">
          <button
            type="button"
            onClick={handleBack}
            aria-label="Back from Reel"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md hover:bg-black/80"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <span className="rounded-full bg-black/60 px-3 py-1 text-xs font-medium text-white backdrop-blur-md">
            Reel · {id}
          </span>
        </div>
      )}

      <div className="flex aspect-[9/16] max-h-[82dvh] w-full max-w-[380px] flex-col items-center justify-center rounded-2xl border border-white/15 bg-[#121215] p-6 text-center text-white shadow-2xl">
        <Clapperboard
          className="h-10 w-10 text-[var(--accent-primary)]"
          aria-hidden="true"
        />
        <h1 className="mt-4 text-lg font-bold">
          {deepLink ? `Deep-Linked Reel (${id})` : 'Infinity Reels'}
        </h1>
        <p className="mt-2 text-xs text-zinc-300">
          {deepLink
            ? 'Mobile bottom navigation is hidden on /reels/:id and restored on back navigation.'
            : 'Vertical short-form video playback engine will be implemented in Phase 5.'}
        </p>
      </div>
    </section>
  );
}
